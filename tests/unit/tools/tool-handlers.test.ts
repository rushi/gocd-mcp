import { describe, it, expect, vi, beforeEach } from "vitest";
import { BoundGoCDClient, GoCDClient } from "@/client/gocd-client.js";
import type { ServerHealthMessage } from "@/client/types.js";
import { GocdApiError } from "@/utils/responses.js";
import { handleStageTool } from "@/tools/stages.js";
import { handlePipelineTool } from "@/tools/pipelines.js";
import { handleMaterialTool } from "@/tools/materials.js";
import { handleAgentTool } from "@/tools/agents.js";
import { elasticAgentTools, handleElasticAgentTool } from "@/tools/elastic-agents.js";
import { handleArtifactTool } from "@/tools/artifacts.js";
import { allTools, handleToolCall } from "@/tools/index.js";

const STAGE_RUN = { pipelineName: "p", pipelineCounter: 4, stageName: "s", stageCounter: 2 };

describe("Tool handlers", () => {
    let client: BoundGoCDClient;

    beforeEach(() => {
        client = {
            getStageHistory: vi.fn().mockResolvedValue({ stages: [], nextCursor: 5 }),
            runFailedJobs: vi.fn().mockResolvedValue({ success: true }),
            runSelectedJobs: vi.fn().mockResolvedValue({ success: true }),
            listPipelines: vi.fn().mockResolvedValue([]),
            comparePipelineInstances: vi.fn().mockResolvedValue({ changes: [] }),
            getPipelineConfig: vi.fn().mockResolvedValue({ name: "p" }),
            listPipelineGroups: vi.fn().mockResolvedValue([]),
            getPipelineGroup: vi.fn().mockResolvedValue({ name: "g" }),
            listMaterials: vi.fn().mockResolvedValue([]),
            getMaterialModifications: vi.fn().mockResolvedValue({ modifications: [] }),
            listAgents: vi.fn().mockResolvedValue([]),
            getAgent: vi.fn().mockResolvedValue({ uuid: "u1" }),
            getAgentJobRunHistory: vi.fn().mockResolvedValue({ jobs: [] }),
            listElasticAgentProfiles: vi.fn().mockResolvedValue([{ id: "js" }]),
            getElasticAgentProfile: vi.fn().mockResolvedValue({ id: "js", usagesError: "e" }),
            listClusterProfiles: vi.fn().mockResolvedValue([{ id: "CI" }]),
            getClusterProfile: vi.fn().mockResolvedValue({ id: "CI", profilesError: "e" }),
            listArtifactStores: vi.fn().mockResolvedValue([]),
            getArtifactStore: vi.fn().mockResolvedValue({ id: "s3" }),
            getArtifactConfig: vi.fn().mockResolvedValue({ artifacts_dir: "artifacts" }),
            getServerHealthMessages: vi.fn().mockResolvedValue([]),
        } as unknown as BoundGoCDClient;
    });

    describe("stage tools", () => {
        it("passes stage history paging args through", async () => {
            const args = { pipelineName: "p", stageName: "s", pageSize: 20, after: 9 };
            const result = await handleStageTool(client, "get_stage_history", args);

            expect(result.isError).toBeUndefined();
            expect(client.getStageHistory).toHaveBeenCalledWith("p", "s", 20, 9, undefined);
        });

        it("rejects a stage history pageSize outside 10-100", async () => {
            const args = { pipelineName: "p", stageName: "s", pageSize: 5 };
            const result = await handleStageTool(client, "get_stage_history", args);

            expect(result.isError).toBe(true);
            expect(client.getStageHistory).not.toHaveBeenCalled();
        });

        it("reruns failed jobs", async () => {
            const result = await handleStageTool(client, "run_failed_jobs", STAGE_RUN);

            expect(JSON.parse(result.content[0].text).message).toBe("Failed jobs of s/2 rerun in p/4");
            expect(client.runFailedJobs).toHaveBeenCalledTimes(1);
            expect(client.runFailedJobs).toHaveBeenCalledWith("p", 4, "s", 2);
        });

        it("reruns selected jobs", async () => {
            const result = await handleStageTool(client, "run_selected_jobs", { ...STAGE_RUN, jobs: ["a", "b"] });

            expect(JSON.parse(result.content[0].text).message).toBe("Jobs a, b of s/2 rerun in p/4");
            expect(client.runSelectedJobs).toHaveBeenCalledTimes(1);
            expect(client.runSelectedJobs).toHaveBeenCalledWith("p", 4, "s", 2, ["a", "b"]);
        });

        it("rejects run_selected_jobs with no jobs", async () => {
            const result = await handleStageTool(client, "run_selected_jobs", { ...STAGE_RUN, jobs: [] });

            expect(result.isError).toBe(true);
            expect(client.runSelectedJobs).not.toHaveBeenCalled();
        });
    });

    describe("pipeline tools", () => {
        it("compares two runs", async () => {
            const args = { pipelineName: "p", fromCounter: 3, toCounter: 5 };
            await handlePipelineTool(client, "compare_pipeline_instances", args);

            expect(client.comparePipelineInstances).toHaveBeenCalledWith("p", 3, 5);
        });

        it("lists and gets pipeline groups", async () => {
            await handlePipelineTool(client, "list_pipeline_groups", {});
            await handlePipelineTool(client, "get_pipeline_group", { groupName: "g" });

            expect(client.listPipelineGroups).toHaveBeenCalled();
            expect(client.getPipelineGroup).toHaveBeenCalledWith("g");
        });

        it("searches pipeline names case-insensitively across all groups", async () => {
            vi.mocked(client.listPipelineGroups).mockResolvedValue([
                { name: "Deployment", pipelines: ["deploy-x2-staging-api-worker", "deploy-m01-migrator"] },
                { name: "X2-API", pipelines: ["feat-XS-2029-sms-billing.rushi.x2-api"] },
            ]);

            const result = await handlePipelineTool(client, "search_pipelines", { query: "DEPLOY" });
            const body = JSON.parse(result.content[0].text);

            expect(body).toEqual({
                matches: [
                    { name: "deploy-x2-staging-api-worker", group: "Deployment" },
                    { name: "deploy-m01-migrator", group: "Deployment" },
                ],
                source: "all pipelines",
            });
        });

        it("narrows search by group substring", async () => {
            vi.mocked(client.listPipelineGroups).mockResolvedValue([
                { name: "Ansible-Build", pipelines: ["build-base-ami-ubuntu24"] },
                { name: "master", pipelines: ["x2-staging"] },
            ]);

            const result = await handlePipelineTool(client, "search_pipelines", { group: "ansible" });

            expect(JSON.parse(result.content[0].text).matches).toEqual([
                { name: "build-base-ami-ubuntu24", group: "Ansible-Build" },
            ]);
        });

        it("returns no matches when nothing fits", async () => {
            vi.mocked(client.listPipelineGroups).mockResolvedValue([{ name: "master", pipelines: ["x2-staging"] }]);

            const result = await handlePipelineTool(client, "search_pipelines", { query: "nonexistent" });

            expect(JSON.parse(result.content[0].text)).toEqual({ matches: [], source: "all pipelines" });
        });

        it("falls back to the dashboard when the admin API denies access", async () => {
            vi.mocked(client.listPipelineGroups).mockRejectedValue(
                new GocdApiError(403, "Forbidden", "/api/admin/pipeline_groups"),
            );
            vi.mocked(client.listPipelines).mockResolvedValue([
                { name: "x2-seller-development", group: "master", locked: false, pauseInfo: null },
            ]);

            const result = await handlePipelineTool(client, "search_pipelines", { query: "seller" });
            const body = JSON.parse(result.content[0].text);

            expect(body.matches).toEqual([{ name: "x2-seller-development", group: "master" }]);
            expect(body.source).toBe("pipelines visible to your token (admin access denied)");
        });

        it("propagates admin API failures other than permission errors", async () => {
            vi.mocked(client.listPipelineGroups).mockRejectedValue(
                new GocdApiError(500, "Internal Server Error", "/api/admin/pipeline_groups"),
            );

            const result = await handlePipelineTool(client, "search_pipelines", { query: "x" });

            expect(result.isError).toBe(true);
            expect(client.listPipelines).not.toHaveBeenCalled();
        });
    });

    describe("material tools", () => {
        it("lists materials and fetches modifications", async () => {
            await handleMaterialTool(client, "list_materials", {});
            await handleMaterialTool(client, "get_material_modifications", { fingerprint: "abc" });

            expect(client.listMaterials).toHaveBeenCalled();
            expect(client.getMaterialModifications).toHaveBeenCalledWith("abc");
        });

        it("requires a fingerprint", async () => {
            const result = await handleMaterialTool(client, "get_material_modifications", {});

            expect(result.isError).toBe(true);
            expect(result.content[0].text).toContain("fingerprint");
        });
    });

    describe("agent tools", () => {
        it("passes job run history options through", async () => {
            const args = { uuid: "u1", offset: 10, pageSize: 20, sortColumn: "result", sortOrder: "ASC" };
            await handleAgentTool(client, "get_agent_job_run_history", args);

            const options = { offset: 10, pageSize: 20, sortColumn: "result", sortOrder: "ASC" };
            expect(client.getAgentJobRunHistory).toHaveBeenCalledWith("u1", options);
        });

        it("rejects an unknown sort column", async () => {
            const args = { uuid: "u1", sortColumn: "agent" };
            const result = await handleAgentTool(client, "get_agent_job_run_history", args);

            expect(result.isError).toBe(true);
        });

        it("maps a missing agent to NOT_FOUND", async () => {
            vi.mocked(client.getAgent).mockRejectedValue(new GocdApiError(404, "Not Found", "agents/u9"));

            const result = await handleAgentTool(client, "get_agent", { uuid: "u9" });

            expect(result.isError).toBe(true);
            expect(result.content[0].text).toContain("NOT_FOUND");
        });

        it("lists agents", async () => {
            await handleAgentTool(client, "list_agents", {});

            expect(client.listAgents).toHaveBeenCalled();
        });
    });

    describe("elastic agent tools", () => {
        it.each([
            ["list_elastic_agent_profiles", {}, "listElasticAgentProfiles", [], [{ id: "js" }]],
            [
                "get_elastic_agent_profile",
                { profileId: "js" },
                "getElasticAgentProfile",
                ["js"],
                { id: "js", usagesError: "e" },
            ],
            ["list_cluster_profiles", {}, "listClusterProfiles", [], [{ id: "CI" }]],
            ["get_cluster_profile", { clusterId: "CI" }, "getClusterProfile", ["CI"], { id: "CI", profilesError: "e" }],
        ] as const)("%s returns what the client fetched", async (name, args, method, clientArgs, expected) => {
            const result = await handleElasticAgentTool(client, name, args);

            expect(result.isError).toBeUndefined();
            expect(client[method]).toHaveBeenCalledWith(...clientArgs);
            expect(JSON.parse(result.content[0].text)).toEqual(expected);
        });

        it.each(elasticAgentTools)("$name says a masked value is not always a secret", ({ description }) => {
            expect(description).toContain("so a masked value is not always a secret");
        });

        it("maps a forbidden cluster to FORBIDDEN", async () => {
            vi.mocked(client.getClusterProfile).mockRejectedValue(new GocdApiError(403, "Forbidden", "x"));

            const result = await handleElasticAgentTool(client, "get_cluster_profile", { clusterId: "CI" });

            expect(result.content[0].text).toContain("FORBIDDEN");
        });
    });

    describe("artifact tools", () => {
        it("lists stores, gets one store, and gets config", async () => {
            await handleArtifactTool(client, "list_artifact_stores", {});
            await handleArtifactTool(client, "get_artifact_store", { storeId: "s3" });
            await handleArtifactTool(client, "get_artifact_config", {});

            expect(client.listArtifactStores).toHaveBeenCalled();
            expect(client.getArtifactStore).toHaveBeenCalledWith("s3");
            expect(client.getArtifactConfig).toHaveBeenCalled();
        });

        it("returns an unknown tool error with the area name", async () => {
            const result = await handleArtifactTool(client, "nope", {});

            expect(result.content[0].text).toBe("Unknown artifact tool: nope");
        });
    });

    describe("server tools", () => {
        it("returns the health messages the client fetched", async () => {
            const gocdClient = { withToken: vi.fn().mockReturnValue(client) } as unknown as GoCDClient;
            const health: ServerHealthMessage[] = [{ message: "m", detail: "d", level: "ERROR", time: "t" }];
            vi.mocked(client.getServerHealthMessages).mockResolvedValue(health);

            const result = await handleToolCall(gocdClient, "t", "get_server_health_messages", {});

            expect(result.isError).toBeUndefined();
            expect(JSON.parse(result.content[0].text)).toEqual(health);
        });
    });

    describe("generated input schemas", () => {
        const findInputSchema = (name: string) => allTools.find((tool) => tool.name === name)?.inputSchema;

        it("derives each tool's JSON Schema from its Zod schema", () => {
            expect(findInputSchema("get_stage_history")).toEqual({
                type: "object",
                properties: {
                    pipelineName: { type: "string", description: "Name of the pipeline" },
                    stageName: { type: "string", description: "Name of the stage" },
                    pageSize: {
                        type: "integer",
                        minimum: 10,
                        maximum: 100,
                        description: "Number of results per page, between 10 and 100 (default: 10)",
                    },
                    after: {
                        type: "number",
                        description: "Cursor from a previous response's nextCursor, for older runs",
                    },
                    before: {
                        type: "number",
                        description: "Cursor from a previous response's previousCursor, for newer runs",
                    },
                },
                required: ["pipelineName", "stageName"],
                additionalProperties: false,
            });
        });

        it("carries array, enum, and record constraints through", () => {
            const runSelected = findInputSchema("run_selected_jobs");
            const agentHistory = findInputSchema("get_agent_job_run_history");
            const trigger = findInputSchema("trigger_pipeline");

            expect(runSelected?.properties?.jobs).toMatchObject({
                type: "array",
                minItems: 1,
                items: { type: "string" },
            });
            expect(agentHistory?.properties?.sortOrder).toMatchObject({ enum: ["ASC", "DESC"] });
            expect(trigger?.properties?.environmentVariables).toMatchObject({
                additionalProperties: { type: "string" },
            });
        });

        it("gives every tool an object schema without a $schema key", () => {
            for (const { inputSchema } of allTools) {
                expect(inputSchema.type).toBe("object");
                expect(inputSchema).not.toHaveProperty("$schema");
            }
        });

        it("routes every listed tool to a handler", async () => {
            const gocdClient = { withToken: vi.fn().mockReturnValue(client) } as unknown as GoCDClient;

            for (const { name } of allTools) {
                const result = await handleToolCall(gocdClient, "t", name, {});
                expect(result.content[0].text).not.toContain("Unknown");
            }
        });
    });

    describe("registry", () => {
        it("registers each tool name once", () => {
            const names = allTools.map(({ name }) => name);

            expect(new Set(names).size).toBe(names.length);
            expect(names).toEqual(
                expect.arrayContaining([
                    "list_agents",
                    "list_elastic_agent_profiles",
                    "get_elastic_agent_profile",
                    "list_cluster_profiles",
                    "get_cluster_profile",
                    "list_materials",
                    "get_artifact_config",
                    "get_server_health_messages",
                ]),
            );
        });

        it("routes to the handler that owns the tool", async () => {
            const gocdClient = { withToken: vi.fn().mockReturnValue(client) } as unknown as GoCDClient;

            await handleToolCall(gocdClient, "t", "get_agent", { uuid: "u1" });

            expect(gocdClient.withToken).toHaveBeenCalledWith("t", undefined);
            expect(client.getAgent).toHaveBeenCalledWith("u1");
        });

        it("rejects an unregistered tool", async () => {
            const gocdClient = { withToken: vi.fn() } as unknown as GoCDClient;

            const result = await handleToolCall(gocdClient, "t", "missing_tool", {});

            expect(result).toEqual({ content: [{ type: "text", text: "Unknown tool: missing_tool" }], isError: true });
        });
    });
});
