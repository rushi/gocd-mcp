import { describe, it, expect } from "vitest";
import { getSecureKeys, maskProperties } from "@/client/plugin-properties.js";

const NO_SECURE_KEYS = new Set<string>();
const masked = (key: string) => ({ key, isMasked: true });

describe("maskProperties()", () => {
    it("masks a key the plugin marks secure even when GoCD sends it as plain value", () => {
        expect(maskProperties([{ key: "Pin", value: "fake" }], new Set(["Pin"]))).toEqual([masked("Pin")]);
    });

    it.each([
        "AWSAccessKeyId",
        "AWSSecretAccessKey",
        "PrivateDockerRegistryAuthToken",
        "PrivateDockerRegistryPassword",
        "passphrase",
        "aws_credentials",
        "api_key",
        "privateKey",
        "Environment",
        "EnvironmentVariables",
        "LinuxUserdataScript",
        "LogOptions",
        "Command",
        "PodConfiguration",
        "db_passwd",
        "sshKey",
    ])("masks %s by name", (key) => {
        expect(maskProperties([{ key, value: "fake" }], NO_SECURE_KEYS)).toEqual([masked(key)]);
    });

    it.each([
        "KeyPairName",
        "PrivateDockerRegistryAuthType",
        "PrivateDockerRegistryUrl",
        "Image",
        "MaxMemory",
        "LinuxAmi",
    ])("keeps %s readable", (key) => {
        expect(maskProperties([{ key, value: "x" }], NO_SECURE_KEYS)).toEqual([{ key, value: "x" }]);
    });

    it("omits an unset key, but reports an unset secure key as masked", () => {
        const properties = [{ key: "AMI" }, { key: "Command" }, { key: "Pin" }];

        expect(maskProperties(properties, new Set(["Pin"]))).toEqual([masked("Pin")]);
    });

    it("masks every key when secure keys are unknown", () => {
        const properties = [{ key: "Image", value: "x" }, { key: "AMI" }];

        expect(maskProperties(properties)).toEqual([masked("Image"), masked("AMI")]);
    });

    it("returns an empty list when GoCD sends no properties", () => {
        expect(maskProperties(undefined, NO_SECURE_KEYS)).toEqual([]);
    });
});

describe("getSecureKeys()", () => {
    it("collects secure keys from every settings block of every extension", () => {
        const configuration = (key: string, secure: boolean) => ({ key, metadata: { secure, required: false } });
        const clusterSettings = { configurations: [configuration("A", true), configuration("B", false)] };
        const storeSettings = { configurations: [configuration("C", true)] };
        const extensions = [
            { type: "elastic-agent", cluster_profile_settings: clusterSettings },
            { type: "artifact", store_config_settings: storeSettings, capabilities: {} },
        ];

        expect(getSecureKeys({ id: "p", extensions })).toEqual(new Set(["A", "C"]));
    });

    it("returns no keys for a plugin without extensions", () => {
        expect(getSecureKeys({ id: "p" })).toEqual(new Set());
    });
});
