import { describe, it, expect } from "vitest";
import { getPublicKeys, maskProperties } from "@/client/plugin-properties.js";

const masked = (key: string) => ({ key, isMasked: true });

describe("maskProperties()", () => {
    it("masks a key that is not public even when GoCD sends it as plain value", () => {
        const properties = [
            { key: "Pin", value: "fake" },
            { key: "Image", value: "x" },
        ];

        expect(maskProperties(properties, new Set(["Image"]))).toEqual([masked("Pin"), { key: "Image", value: "x" }]);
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
    ])("masks %s by name even when the plugin calls it public", (key) => {
        expect(maskProperties([{ key, value: "fake" }], new Set([key]))).toEqual([masked(key)]);
    });

    it.each([
        "KeyPairName",
        "PrivateDockerRegistryAuthType",
        "PrivateDockerRegistryUrl",
        "Image",
        "MaxMemory",
        "LinuxAmi",
    ])("keeps %s readable", (key) => {
        expect(maskProperties([{ key, value: "x" }], new Set([key]))).toEqual([{ key, value: "x" }]);
    });

    it("omits an unset public key, but reports any other unset key as masked", () => {
        const properties = [{ key: "AMI" }, { key: "Command" }, { key: "Pin" }];

        expect(maskProperties(properties, new Set(["AMI", "Command"]))).toEqual([masked("Pin")]);
    });

    it("masks every key when public keys are unknown", () => {
        const properties = [{ key: "Image", value: "x" }, { key: "AMI" }];

        expect(maskProperties(properties)).toEqual([masked("Image"), masked("AMI")]);
    });

    it("returns an empty list when GoCD sends no properties", () => {
        expect(maskProperties(undefined, new Set())).toEqual([]);
    });
});

describe("getPublicKeys()", () => {
    const configuration = (key: string, secure: boolean) => ({ key, metadata: { secure, required: false } });

    it("reads every settings block of every extension", () => {
        const elasticExtension = {
            type: "elastic-agent",
            cluster_profile_settings: { configurations: [configuration("Region", false), configuration("Pin", true)] },
            elastic_agent_profile_settings: { configurations: [configuration("Image", false)] },
        };
        const storeSettings = { configurations: [configuration("Bucket", false)] };
        const extensions = [elasticExtension, { store_config_settings: storeSettings, capabilities: {} }];

        expect(getPublicKeys({ id: "p", extensions })).toEqual(new Set(["Region", "Image", "Bucket"]));
    });

    it("excludes a key that is public in one block and secure in another", () => {
        const cluster_profile_settings = { configurations: [configuration("Pin", false)] };
        const elastic_agent_profile_settings = { configurations: [configuration("Pin", true)] };
        const extensions = [{ cluster_profile_settings, elastic_agent_profile_settings }];

        expect(getPublicKeys({ id: "p", extensions })).toEqual(new Set());
    });

    it.each([
        { name: "no extensions", plugin: { id: "p" } },
        { name: "no settings block", plugin: { id: "p", extensions: [{ type: "elastic-agent" }] } },
        { name: "no metadata", plugin: { id: "p", extensions: [{ settings: { configurations: [{ key: "Pin" }] } }] } },
        {
            name: "no secure flag",
            plugin: { id: "p", extensions: [{ settings: { configurations: [{ key: "Pin", metadata: {} }] } }] },
        },
    ])("treats no key as public with $name", ({ plugin }) => {
        expect(getPublicKeys(plugin)).toEqual(new Set());
    });
});
