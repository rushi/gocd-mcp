import { describe, it, expect, beforeEach, vi } from "vitest";
import { setTimeout } from "node:timers/promises";
import nock from "nock";
import { BoundGoCDClient, GoCDClient } from "@/client/gocd-client.js";

const BASE = "https://gocd.example.com";
const TOKEN = "test-token";
const LINKS = { _links: { self: { href: `${BASE}/go/api/x` } } };

const PROFILES_PATH = "/go/api/elastic/profiles";
const CLUSTERS_PATH = "/go/api/admin/elastic/cluster_profiles";
const USAGES_PATH = "/go/api/internal/elastic/profiles/js/usages";

const IMAGE = { key: "Image", value: "img" };
const MASKED_IMAGE = { key: "Image", isMasked: true };
const REGION = { key: "Region", value: "r" };
const MASKED_REGION = { key: "Region", isMasked: true };
const PLAIN_PIN = { key: "Pin", value: "fake" };
const MASKED_PIN = { key: "Pin", isMasked: true };

const CLUSTER = { ...LINKS, id: "CI", plugin_id: "p", properties: [REGION, PLAIN_PIN] };
const PROFILE = { ...LINKS, id: "js", cluster_profile_id: "CI", properties: [IMAGE, PLAIN_PIN] };

const configure = (key: string, secure: boolean) => ({ key, metadata: { secure } });
const PLUGIN = {
    id: "p",
    extensions: [
        {
            cluster_profile_settings: { configurations: [configure("Region", false), configure("Pin", true)] },
            elastic_agent_profile_settings: { configurations: [configure("Image", false), configure("Pin", true)] },
        },
    ],
};

const mockGet = (path: string, version: string) => {
    return nock(BASE).get(path).matchHeader("Accept", `application/vnd.go.cd.${version}+json`);
};

const mockPlugin = () => mockGet("/go/api/admin/plugin_info/p", "v7").reply(200, PLUGIN);
const mockCluster = () => mockGet(`${CLUSTERS_PATH}/CI`, "v1").reply(200, CLUSTER);
const mockProfile = () => mockGet(`${PROFILES_PATH}/js`, "v2").reply(200, PROFILE);
const mockUsages = () => mockGet(USAGES_PATH, "v1");
const mockClusters = (clusters: object[]) => {
    return mockGet(CLUSTERS_PATH, "v1").reply(200, { ...LINKS, _embedded: { cluster_profiles: clusters } });
};
const mockProfiles = (profiles: object[]) => {
    return mockGet(PROFILES_PATH, "v2").reply(200, { ...LINKS, _embedded: { profiles } });
};

const buildUsage = (job: string, extra: object = {}) => {
    const [pipeline_name, stage_name, job_name] = job.split("/");
    return { pipeline_name, stage_name, job_name, pipeline_config_origin: "gocd", ...extra };
};

describe("GoCDClient elastic agent endpoints", () => {
    let client: GoCDClient;
    let bound: BoundGoCDClient;

    beforeEach(() => {
        client = new GoCDClient({ serverUrl: BASE, rejectUnauthorized: true });
        bound = client.withToken(TOKEN);
    });

    describe.each([403, 404, 406])("when the cluster is readable but plugin info returns %i", (status) => {
        beforeEach(() => {
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(status, {});
        });

        it("masks every property in both lists", async () => {
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(status, {});
            mockClusters([CLUSTER]).persist();
            mockProfiles([PROFILE]);

            const [profile] = await bound.listElasticAgentProfiles();
            const [cluster] = await bound.listClusterProfiles();

            expect(profile.properties).toEqual([MASKED_IMAGE, MASKED_PIN]);
            expect(cluster.properties).toEqual([MASKED_REGION, MASKED_PIN]);
        });

        it("masks every property of one profile", async () => {
            mockProfile();
            mockCluster();
            mockUsages().reply(200, []);

            const { properties } = await bound.getElasticAgentProfile("js");

            expect(properties).toEqual([MASKED_IMAGE, MASKED_PIN]);
        });

        it("masks every property of one cluster", async () => {
            mockCluster();
            mockProfiles([PROFILE]);

            const { properties } = await bound.getClusterProfile("CI");

            expect(properties).toEqual([MASKED_REGION, MASKED_PIN]);
        });
    });

    describe("listClusterProfiles()", () => {
        it("lists clusters from _embedded.cluster_profiles with secrets masked", async () => {
            mockClusters([CLUSTER]);
            mockPlugin();

            const clusters = await bound.listClusterProfiles();

            expect(clusters).toEqual([{ id: "CI", pluginId: "p", properties: [REGION, MASKED_PIN] }]);
        });

        it("returns an empty list when GoCD sends no _embedded", async () => {
            mockGet(CLUSTERS_PATH, "v1").reply(200, LINKS);

            expect(await bound.listClusterProfiles()).toEqual([]);
        });

        it("returns empty properties for a cluster without any", async () => {
            mockClusters([{ id: "CI", plugin_id: "p" }]);
            mockPlugin();

            expect(await bound.listClusterProfiles()).toEqual([{ id: "CI", pluginId: "p", properties: [] }]);
        });
    });

    describe("listElasticAgentProfiles()", () => {
        it("lists profiles from _embedded.profiles", async () => {
            mockProfiles([PROFILE]);
            mockClusters([CLUSTER]);
            mockPlugin();

            const profiles = await bound.listElasticAgentProfiles();

            expect(profiles).toEqual([{ id: "js", clusterProfileId: "CI", properties: [IMAGE, MASKED_PIN] }]);
        });

        it("masks only the profile whose cluster is not visible", async () => {
            mockProfiles([PROFILE, { ...PROFILE, id: "x", cluster_profile_id: "hidden" }]);
            mockClusters([CLUSTER]);
            mockPlugin();

            const profiles = await bound.listElasticAgentProfiles();

            expect(profiles.map(({ properties }) => properties)).toEqual([
                [IMAGE, MASKED_PIN],
                [MASKED_IMAGE, MASKED_PIN],
            ]);
        });

        it("masks each profile by its own cluster's plugin", async () => {
            const configurations = [configure("Image", true), configure("Pin", false)];
            mockProfiles([PROFILE, { ...PROFILE, id: "x", cluster_profile_id: "other" }]);
            mockClusters([CLUSTER, { ...CLUSTER, id: "other", plugin_id: "q" }]);
            mockPlugin();
            mockGet("/go/api/admin/plugin_info/q", "v7").reply(200, {
                id: "q",
                extensions: [{ s: { configurations } }],
            });

            const profiles = await bound.listElasticAgentProfiles();

            expect(profiles.map(({ properties }) => properties)).toEqual([
                [IMAGE, MASKED_PIN],
                [MASKED_IMAGE, PLAIN_PIN],
            ]);
        });

        it("masks all profiles when the cluster list fails", async () => {
            mockProfiles([PROFILE]);
            mockGet(CLUSTERS_PATH, "v1").reply(403, {});

            const [profile] = await bound.listElasticAgentProfiles();

            expect(profile.properties).toEqual([MASKED_IMAGE, MASKED_PIN]);
        });

        it("returns an empty list when GoCD sends no _embedded", async () => {
            mockGet(PROFILES_PATH, "v2").reply(200, LINKS);
            mockClusters([]);

            expect(await bound.listElasticAgentProfiles()).toEqual([]);
        });
    });

    describe("getElasticAgentProfile()", () => {
        it.each([
            {
                jobs: ["a/build/unit", "a/build/lint", "b/test/e2e"],
                totalJobCount: 3,
                usages: [
                    { pipeline: "a", jobCount: 2 },
                    { pipeline: "b", jobCount: 1 },
                ],
            },
            { jobs: ["a/s1/unit", "a/s2/unit"], totalJobCount: 2, usages: [{ pipeline: "a", jobCount: 2 }] },
            { jobs: [], totalJobCount: 0, usages: [] },
        ])("counts jobs per pipeline for $jobs", async ({ jobs, usages, totalJobCount }) => {
            mockProfile();
            mockCluster();
            mockPlugin();
            const usageRows = jobs.map((job) => buildUsage(job));
            mockUsages().reply(200, usageRows);

            const profile = await bound.getElasticAgentProfile("js");

            const properties = [IMAGE, MASKED_PIN];
            expect(profile).toEqual({ id: "js", clusterProfileId: "CI", properties, usages, totalJobCount });
        });

        it("carries the template name", async () => {
            mockProfile();
            mockCluster();
            mockPlugin();
            mockUsages().reply(200, [buildUsage("a/s/j", { template_name: "t" })]);

            const { usages } = await bound.getElasticAgentProfile("js");

            expect(usages).toEqual([{ pipeline: "a", template: "t", jobCount: 1 }]);
        });

        it("gives usages, cluster, and plugin info a 10 second budget each, and the profile none", async () => {
            const createTimeout = vi.spyOn(AbortSignal, "timeout");
            mockProfile();
            mockCluster();
            mockPlugin();
            mockUsages().reply(200, []);

            await bound.getElasticAgentProfile("js");
            const timeoutCalls = [...createTimeout.mock.calls];
            createTimeout.mockRestore();

            expect(timeoutCalls).toEqual([[10_000], [10_000], [10_000]]);
        });

        it("keeps the profile when usages fail", async () => {
            mockProfile();
            mockCluster();
            mockPlugin();
            mockUsages().reply(403, {});

            const profile = await bound.getElasticAgentProfile("js");

            expect(profile.properties).toEqual([IMAGE, MASKED_PIN]);
            expect(profile.usagesError).toContain("403");
            expect(profile.usages).toBeUndefined();
            expect(profile.totalJobCount).toBeUndefined();
        });

        it("masks every property when its cluster cannot be read", async () => {
            mockProfile();
            mockGet(`${CLUSTERS_PATH}/CI`, "v1").reply(403, {});
            mockUsages().reply(200, []);

            const { properties } = await bound.getElasticAgentProfile("js");

            expect(properties).toEqual([MASKED_IMAGE, MASKED_PIN]);
        });

        it("encodes the profile id as one path segment", async () => {
            mockGet(`${PROFILES_PATH}/a%20b%2Fc`, "v2").reply(200, { ...PROFILE, id: "a b/c" });
            mockGet("/go/api/internal/elastic/profiles/a%20b%2Fc/usages", "v1").reply(200, []);
            mockCluster();
            mockPlugin();

            const profile = await bound.getElasticAgentProfile("a b/c");

            expect(profile).toMatchObject({ id: "a b/c", usages: [] });
        });

        it("rejects when the profile is missing", async () => {
            mockGet(`${PROFILES_PATH}/js`, "v2").reply(404, {});
            mockUsages().reply(404, {});

            await expect(bound.getElasticAgentProfile("js")).rejects.toMatchObject({ statusCode: 404 });
        });

        it("rejects when the caller aborts while usages load, after the profile arrived", async () => {
            const controller = new AbortController();
            mockProfile();
            mockCluster();
            mockPlugin();
            mockUsages().reply(async () => {
                await setTimeout(50);
                controller.abort();
                return [200, []];
            });

            await expect(client.withToken(TOKEN, controller.signal).getElasticAgentProfile("js")).rejects.toThrow();
        });

        it("rejects when the caller aborts while the cluster loads", async () => {
            const controller = new AbortController();
            mockProfile();
            mockPlugin();
            mockUsages().reply(200, []);
            mockGet(`${CLUSTERS_PATH}/CI`, "v1").reply(() => {
                controller.abort();
                return [200, CLUSTER];
            });

            await expect(client.withToken(TOKEN, controller.signal).getElasticAgentProfile("js")).rejects.toThrow();
        });
    });

    describe("getClusterProfile()", () => {
        it("gets a cluster with the ids of its own profiles", async () => {
            mockCluster();
            mockPlugin();
            mockProfiles([PROFILE, { ...PROFILE, id: "x", cluster_profile_id: "other" }]);

            const cluster = await bound.getClusterProfile("CI");

            const properties = [REGION, MASKED_PIN];
            expect(cluster).toEqual({ id: "CI", pluginId: "p", properties, elasticAgentProfileIds: ["js"] });
        });

        it("keeps the cluster when the profile list fails", async () => {
            mockCluster();
            mockPlugin();
            mockGet(PROFILES_PATH, "v2").reply(403, {});

            const cluster = await bound.getClusterProfile("CI");

            expect(cluster.properties).toEqual([REGION, MASKED_PIN]);
            expect(cluster.profilesError).toContain("403");
            expect(cluster.elasticAgentProfileIds).toBeUndefined();
        });

        it("encodes the cluster id as one path segment", async () => {
            mockGet(`${CLUSTERS_PATH}/a%20b%2Fc`, "v1").reply(200, { ...CLUSTER, id: "a b/c" });
            mockProfiles([]);
            mockPlugin();

            expect(await bound.getClusterProfile("a b/c")).toMatchObject({ id: "a b/c" });
        });

        it("rejects when the cluster is missing", async () => {
            mockGet(`${CLUSTERS_PATH}/CI`, "v1").reply(404, {});
            mockProfiles([]);

            await expect(bound.getClusterProfile("CI")).rejects.toMatchObject({ statusCode: 404 });
        });
    });
});
