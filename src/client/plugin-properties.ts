import { isNil, isPlainObject, partition } from "es-toolkit";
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

/**
 * Keys the plugin explicitly marks not secure, read from every settings block of every extension. A key without a
 * `secure` flag, or marked secure in any block, is not public.
 */
export function getPublicKeys({ extensions = [] }: PluginInfoResponse): Set<string> {
    const configurations = extensions.flatMap((extension) => Object.values(extension).flatMap(getConfigurations));
    const [publicConfigurations, otherConfigurations] = partition(
        configurations,
        ({ metadata }) => metadata?.secure === false,
    );
    const otherKeys = new Set(otherConfigurations.map(({ key }) => key));

    return new Set(publicConfigurations.map(({ key }) => key).filter((key) => !otherKeys.has(key)));
}

/**
 * GoCD can return a secure property as plain `value` instead of `encrypted_value`, so a value is shown only when the
 * plugin marks its key public and the name does not look sensitive. `publicKeys` undefined means the metadata could
 * not be read, so every property is masked. The sanitizer has already dropped `encrypted_value`, so a non-public key
 * without a value is reported as masked: set and unset look the same here.
 */
export function maskProperties(
    properties: PluginPropertyResponse[] = [],
    publicKeys?: ReadonlySet<string>,
): PluginProperty[] {
    return properties.flatMap(({ key, value }): PluginProperty[] => {
        const isPublic = publicKeys?.has(key) ?? false;
        if (!isPublic) {
            return [{ key, isMasked: true }];
        }

        if (isNil(value)) {
            return [];
        }

        return SENSITIVE_KEY.test(key) ? [{ key, isMasked: true }] : [{ key, value }];
    });
}
