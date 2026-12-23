import { isNil, isPlainObject } from "es-toolkit";
import { PluginInfoResponse, PluginProperty, PluginPropertyResponse } from "./types.js";

/** Names that hold credentials, or free text (environment, userdata, log options, command, pod YAML) that can contain them. */
const SENSITIVE_KEY =
    /secret|token|password|passwd|passphrase|credential|(access|api|private|ssh)[-_]?key|environment|user[-_]?data|log[-_]?options|command|^pod[-_]?configuration/i;

interface PluginConfiguration {
    key: string;
    metadata?: { secure?: boolean };
}

function getConfigurations(settings: unknown): PluginConfiguration[] {
    const { configurations } = isPlainObject(settings) ? settings : {};
    return Array.isArray(configurations) ? configurations : [];
}

/** Reads every settings block of every extension, so settings names GoCD adds later are covered. */
export function getSecureKeys({ extensions = [] }: PluginInfoResponse): Set<string> {
    const configurations = extensions.flatMap((extension) => Object.values(extension).flatMap(getConfigurations));
    const secureConfigurations = configurations.filter(({ metadata }) => metadata?.secure);

    return new Set(secureConfigurations.map(({ key }) => key));
}

/**
 * GoCD can return a secure property as plain `value` instead of `encrypted_value`, so masking goes by the plugin's
 * metadata and the key name, never by which field GoCD used. `secureKeys` undefined means the metadata could not be
 * read, so every property is masked. The sanitizer has already dropped `encrypted_value`, so a secure key without a
 * value is reported as masked: set and unset look the same here.
 */
export function maskProperties(
    properties: PluginPropertyResponse[] = [],
    secureKeys?: ReadonlySet<string>,
): PluginProperty[] {
    return properties.flatMap(({ key, value }): PluginProperty[] => {
        const isSecure = !secureKeys || secureKeys.has(key);
        if (isSecure) {
            return [{ key, isMasked: true }];
        }

        if (isNil(value)) {
            return [];
        }

        return SENSITIVE_KEY.test(key) ? [{ key, isMasked: true }] : [{ key, value }];
    });
}
