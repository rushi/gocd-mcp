import { describe, it, expect, beforeEach, vi } from "vitest";
import nock from "nock";
import { BoundGoCDClient, GoCDClient } from "@/client/gocd-client.js";

const BASE = "https://gocd.example.com";
const LINKS = { _links: { self: { href: `${BASE}/go/api/x` } } };
const RERUN_ACCEPTED = { message: "Request to rerun jobs accepted" };

const TOKEN = "test-token";

const mockGet = (path: string, version: string) => {
    return nock(BASE).get(path).matchHeader("Accept", `application/vnd.go.cd.${version}+json`);
};

const mockConfirmedPost = (path: string, body?: { jobs: string[] }) => {
    const scope = nock(BASE).post(path, body).matchHeader("Accept", "application/vnd.go.cd.v3+json");
    return scope.matchHeader("X-GoCD-Confirm", "true");
};

describe("GoCDClient stage, material, agent, group, and artifact endpoints", () => {
    let client: GoCDClient;
    let bound: BoundGoCDClient;

    beforeEach(() => {
        client = new GoCDClient({ serverUrl: BASE, rejectUnauthorized: true });
        bound = client.withToken(TOKEN);
    });

    describe("getStageHistory()", () => {
        it("sends v3 with paging params and returns cursors parsed from _links", async () => {
            const stage = { name: "test", counter: "1", pipeline_counter: 9, jobs: [] };
            mockGet("/go/api/stages/my%20pipe/test/history", "v3")
                .query({ page_size: "20", after: "100" })
                .reply(200, {
                    _links: {
                        next: { href: `${BASE}/go/api/stages/my%20pipe/test/history?after=80` },
                        previous: { href: `${BASE}/go/api/stages/my%20pipe/test/history?before=99` },
                    },
                    stages: [stage],
                });

            const history = await bound.getStageHistory("my pipe", "test", 20, 100);

            expect(history).toEqual({ stages: [stage], nextCursor: 80, previousCursor: 99 });
        });

        it("leaves cursors undefined on the last page", async () => {
            nock(BASE).get("/go/api/stages/p/s/history").reply(200, { _links: {}, stages: [] });

            const history = await bound.getStageHistory("p", "s");

            expect(history).toEqual({ stages: [], nextCursor: undefined, previousCursor: undefined });
        });

        it("parses cursors from relative _links hrefs", async () => {
            const next = { href: "/go/api/stages/p/s/history?after=80" };
            nock(BASE).get("/go/api/stages/p/s/history").reply(200, { _links: { next }, stages: [] });

            const history = await bound.getStageHistory("p", "s");

            expect(history.nextCursor).toBe(80);
        });
    });

    describe("runFailedJobs() and runSelectedJobs()", () => {
        it("posts run-failed-jobs with v3 and the confirm header", async () => {
            const scope = mockConfirmedPost("/go/api/stages/p/4/s/2/run-failed-jobs").reply(202, RERUN_ACCEPTED);

            const result = await bound.runFailedJobs("p", 4, "s", 2);

            expect(result).toEqual({ success: true });
            expect(scope.isDone()).toBe(true);
        });

        it("posts the job names to run-selected-jobs", async () => {
            const body = { jobs: ["a", "b"] };
            const scope = mockConfirmedPost("/go/api/stages/p/4/s/2/run-selected-jobs", body).reply(
                202,
                RERUN_ACCEPTED,
            );

            const result = await bound.runSelectedJobs("p", 4, "s", 2, ["a", "b"]);

            expect(result).toEqual({ success: true });
            expect(scope.isDone()).toBe(true);
        });
    });

    describe("pipeline endpoints", () => {
        it("compares instances with v2 and drops _links", async () => {
            mockGet("/go/api/pipelines/p/compare/3/5", "v2").reply(200, {
                ...LINKS,
                pipeline_name: "p",
                changes: [{ material: { ...LINKS, type: "git" } }],
            });

            const comparison = await bound.comparePipelineInstances("p", 3, 5);

            expect(comparison).toEqual({ pipeline_name: "p", changes: [{ material: { type: "git" } }] });
        });

        it("fetches pipeline config with v11", async () => {
            mockGet("/go/api/admin/pipelines/p", "v11").reply(200, { ...LINKS, name: "p", stages: [] });

            const pipelineConfig = await bound.getPipelineConfig("p");

            expect(pipelineConfig).toEqual({ name: "p", stages: [] });
        });

        it("lists pipeline groups as names plus authorization", async () => {
            const authorization = { view: { users: [], roles: ["Developer"] } };
            mockGet("/go/api/admin/pipeline_groups", "v1").reply(200, {
                ...LINKS,
                _embedded: {
                    groups: [{ ...LINKS, name: "g", authorization, pipelines: [{ ...LINKS, name: "p" }] }],
                },
            });

            const groups = await bound.listPipelineGroups();

            expect(groups).toEqual([{ name: "g", pipelines: ["p"], authorization }]);
        });

        it("fetches one pipeline group", async () => {
            mockGet("/go/api/admin/pipeline_groups/my%20group", "v1").reply(200, {
                ...LINKS,
                name: "my group",
                authorization: {},
                pipelines: [],
            });

            const group = await bound.getPipelineGroup("my group");

            expect(group).toEqual({ name: "my group", pipelines: [], authorization: {} });
        });
    });

    describe("material endpoints", () => {
        it("summarizes git and dependency materials with v2", async () => {
            const git = {
                type: "git",
                fingerprint: "abc",
                attributes: { url: "https://github.com/x/y", branch: "main", name: null, shallow_clone: true },
            };
            const dependency = {
                type: "dependency",
                fingerprint: "def",
                attributes: { pipeline: "up", stage: "build", name: "up_material", auto_update: true },
            };
            mockGet("/go/api/config/materials", "v2").reply(200, {
                ...LINKS,
                _embedded: { materials: [git, dependency] },
            });

            const materials = await bound.listMaterials();

            expect(materials).toEqual([
                { type: "git", fingerprint: "abc", url: "https://github.com/x/y", branch: "main" },
                { type: "dependency", fingerprint: "def", name: "up_material", pipeline: "up", stage: "build" },
            ]);
        });

        it("returns modifications and pagination", async () => {
            const modification = { id: 1, revision: "sha", modified_time: 1, user_name: "a", comment: "c" };
            const pagination = { offset: 0, total: 1, page_size: 10 };
            mockGet("/go/api/materials/abc/modifications", "v2").reply(200, {
                ...LINKS,
                _embedded: { modifications: [modification], pagination },
            });

            const result = await bound.getMaterialModifications("abc");

            expect(result).toEqual({ modifications: [modification], pagination });
        });
    });

    describe("agent endpoints", () => {
        it("returns every agent field with v7 and drops _links", async () => {
            const buildDetails = { pipeline_name: "p", stage_name: "s", job_name: "j" };
            const agent = {
                uuid: "u1",
                hostname: "h1",
                ip_address: "10.0.0.1",
                sandbox: "/var/lib/go-agent",
                operating_system: "Linux",
                agent_version: "25.1.0",
                agent_bootstrapper_version: "25.1.0",
                agent_config_state: "Enabled",
                agent_state: "Building",
                build_state: "Building",
                free_space: 100,
                resources: [],
                environments: [{ name: "prod", origin: { type: "gocd" } }],
                elastic_plugin_id: "ecs",
                elastic_agent_id: "e1",
                build_details: buildDetails,
            };
            const agentWithLinks = { ...LINKS, ...agent, build_details: { ...LINKS, ...buildDetails } };
            mockGet("/go/api/agents", "v7").reply(200, { _embedded: { agents: [agentWithLinks] } });

            expect(await bound.listAgents()).toEqual([agent]);
        });

        it("fetches one agent with v7 and drops _links", async () => {
            mockGet("/go/api/agents/u1", "v7").reply(200, { ...LINKS, uuid: "u1" });

            const agent = await bound.getAgent("u1");

            expect(agent).toEqual({ uuid: "u1" });
        });

        it("sends job run history paging and sort params with v1", async () => {
            const pagination = { offset: 10, total: 30, page_size: 10 };
            mockGet("/go/api/agents/u1/job_run_history", "v1")
                .query({ offset: "10", page_size: "10", sort_column: "result", sort_order: "ASC" })
                .reply(200, { ...LINKS, uuid: "u1", jobs: [{ job_name: "j" }], pagination });

            const options = { offset: 10, pageSize: 10, sortColumn: "result", sortOrder: "ASC" } as const;
            const history = await bound.getAgentJobRunHistory("u1", options);

            expect(history).toEqual({ jobs: [{ job_name: "j" }], pagination });
        });
    });

    describe("artifact admin endpoints", () => {
        const PROPERTIES = [
            { key: "Bucket", value: "b" },
            { key: "Pin", value: "fake" },
        ];
        const STORE = { ...LINKS, id: "s3", plugin_id: "p", properties: PROPERTIES };
        const PLUGIN = {
            id: "p",
            extensions: [
                {
                    store_config_settings: {
                        configurations: [
                            { key: "Bucket", metadata: { secure: false } },
                            { key: "Pin", metadata: { secure: true } },
                        ],
                    },
                },
            ],
        };

        it("lists artifact stores with v1", async () => {
            mockGet("/go/api/admin/artifact_stores", "v1").reply(200, {
                ...LINKS,
                _embedded: { artifact_stores: [{ ...LINKS, id: "s3", plugin_id: "p" }] },
            });
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(200, { id: "p" });

            const stores = await bound.listArtifactStores();

            expect(stores).toEqual([{ id: "s3", plugin_id: "p", properties: [] }]);
        });

        it("fetches one artifact store", async () => {
            mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, { ...LINKS, id: "s3" });

            const store = await bound.getArtifactStore("s3");

            expect(store).toEqual({ id: "s3", properties: [] });
        });

        it("masks secure store properties and reads plugin info once for stores sharing a plugin", async () => {
            const stores = [STORE, { ...STORE, id: "s4" }];
            mockGet("/go/api/admin/artifact_stores", "v1").reply(200, { _embedded: { artifact_stores: stores } });
            const sendPlugin = vi.fn(() => [200, PLUGIN] as const);
            mockGet("/go/api/admin/plugin_info/p", "v7").times(2).reply(sendPlugin);

            const properties = [
                { key: "Bucket", value: "b" },
                { key: "Pin", isMasked: true },
            ];
            expect(await bound.listArtifactStores()).toEqual([
                { id: "s3", plugin_id: "p", properties },
                { id: "s4", plugin_id: "p", properties },
            ]);
            expect(sendPlugin).toHaveBeenCalledTimes(1);
        });

        it.each([403, 404, 406])("masks every store property when plugin info returns %i", async (status) => {
            mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, STORE);
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(status, {});

            const store = await bound.getArtifactStore("s3");

            expect(store.properties).toEqual([
                { key: "Bucket", isMasked: true },
                { key: "Pin", isMasked: true },
            ]);
        });

        it.each([
            { id: "p" },
            { id: "p", extensions: [] },
            { id: "p", extensions: [{ type: "artifact" }] },
            { id: "p", extensions: [null] },
        ])("masks every store property when plugin info has no usable metadata: %j", async (plugin) => {
            mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, STORE);
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(200, plugin);

            const store = await bound.getArtifactStore("s3");

            expect(store.properties).toEqual([
                { key: "Bucket", isMasked: true },
                { key: "Pin", isMasked: true },
            ]);
        });

        it("encodes the plugin id as one path segment", async () => {
            mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, { ...STORE, plugin_id: "a b/c" });
            mockGet("/go/api/admin/plugin_info/a%20b%2Fc", "v7").reply(200, PLUGIN);

            const store = await bound.getArtifactStore("s3");

            expect(store.properties).toEqual([
                { key: "Bucket", value: "b" },
                { key: "Pin", isMasked: true },
            ]);
        });

        it("returns masked properties when plugin info outlasts its 10 second budget", async () => {
            const budget = new AbortController();
            const createTimeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(budget.signal);
            mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, STORE);
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(() => {
                budget.abort();
                return [200, PLUGIN];
            });

            const store = await bound.getArtifactStore("s3");
            const timeoutCalls = [...createTimeout.mock.calls];
            createTimeout.mockRestore();

            expect(timeoutCalls).toEqual([[10_000]]);
            expect(store).toMatchObject({ id: "s3", properties: [{ isMasked: true }, { isMasked: true }] });
        });

        it("keeps each plugin's metadata to its own stores", async () => {
            const stores = [STORE, { ...STORE, id: "s4", plugin_id: "q" }, { ...STORE, id: "s5", plugin_id: "r" }];
            const configurations = [
                { key: "Bucket", metadata: { secure: true } },
                { key: "Pin", metadata: { secure: false } },
            ];
            mockGet("/go/api/admin/artifact_stores", "v1").reply(200, { _embedded: { artifact_stores: stores } });
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(200, PLUGIN);
            mockGet("/go/api/admin/plugin_info/q", "v7").reply(200, {
                id: "q",
                extensions: [{ s: { configurations } }],
            });
            mockGet("/go/api/admin/plugin_info/r", "v7").reply(403, {});

            const [first, second, third] = await bound.listArtifactStores();

            const [maskedBucket, maskedPin] = ["Bucket", "Pin"].map((key) => ({ key, isMasked: true }));
            expect(first.properties).toEqual([{ key: "Bucket", value: "b" }, maskedPin]);
            expect(second.properties).toEqual([maskedBucket, { key: "Pin", value: "fake" }]);
            expect(third.properties).toEqual([maskedBucket, maskedPin]);
        });

        it("rejects when the caller aborts while plugin info loads", async () => {
            const controller = new AbortController();
            const abortable = client.withToken(TOKEN, controller.signal);
            mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, STORE);
            mockGet("/go/api/admin/plugin_info/p", "v7").reply(() => {
                controller.abort();
                return [200, PLUGIN];
            });

            await expect(abortable.getArtifactStore("s3")).rejects.toThrow();
        });

        it("fetches artifact config", async () => {
            const purgeSettings = { purge_start_disk_space: 20, purge_upto_disk_space: 40 };
            mockGet("/go/api/admin/config/server/artifact_config", "v1").reply(200, {
                ...LINKS,
                artifacts_dir: "artifacts",
                purge_settings: purgeSettings,
            });

            const artifactConfig = await bound.getArtifactConfig();

            expect(artifactConfig).toEqual({ artifacts_dir: "artifacts", purge_settings: purgeSettings });
        });
    });
});
