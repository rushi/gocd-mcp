import { z } from "zod";
import { BoundGoCDClient } from "@/client/gocd-client.js";
import {
    formatJsonResponse,
    formatSuccessResponse,
    formatToolError,
    formatUnknownToolError,
    GocdApiError,
    ToolResult,
} from "@/utils/responses.js";
import { noArgsSchema, ToolDefinition } from "./tool-definition.js";

export const getPipelineStatusSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
});

export const getPipelineHistorySchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    pageSize: z
        .number()
        .int()
        .min(10)
        .max(100)
        .optional()
        .describe("Number of results per page, between 10 and 100 (default: 10)"),
    after: z.number().optional().describe("Cursor from a previous response's nextCursor, for older runs"),
});

export const getPipelineInstanceSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    pipelineCounter: z.number().describe("Pipeline run counter/number"),
});

export const triggerPipelineSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline to trigger"),
    environmentVariables: z
        .record(z.string(), z.string())
        .optional()
        .describe("Environment variables to set for this run"),
    updateMaterials: z.boolean().optional().describe("Whether to update materials before running (default: true)"),
});

export const pausePipelineSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline to pause"),
    pauseCause: z.string().optional().describe("Reason for pausing the pipeline"),
});

export const unpausePipelineSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline to unpause"),
});

export const comparePipelineInstancesSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    fromCounter: z.number().describe("Earlier pipeline run counter"),
    toCounter: z.number().describe("Later pipeline run counter"),
});

export const getPipelineConfigSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
});

export const getPipelineGroupSchema = z.object({
    groupName: z.string().describe("Name of the pipeline group"),
});

export const searchPipelinesSchema = z.object({
    query: z
        .string()
        .optional()
        .describe(
            "Substring matched against pipeline names, case-insensitive, e.g. 'deploy' or a ticket key like 'XS-1915'",
        ),
    group: z
        .string()
        .optional()
        .describe("Substring matched against pipeline group names, case-insensitive, e.g. 'ansible'"),
});

export const pipelineTools: ToolDefinition[] = [
    {
        name: "list_pipelines",
        description:
            "List all pipelines in the GoCD server with their groups and pause status. Use this to discover available pipelines, check which pipelines are paused, or browse the pipeline catalog. Good starting point when you don't know the exact pipeline name.",
        schema: noArgsSchema,
    },
    {
        name: "search_pipelines",
        description:
            "Search pipelines by name substring, optionally narrowing by pipeline group. Use for 'find the deploy pipeline', 'is there a pipeline for XS-1915', or when you only know part of a pipeline name. Matches are case-insensitive substrings. Covers every pipeline on the server via the admin API, falling back to the pipelines visible to your token when admin access is denied. Returns name and group only: use get_pipeline_status for pause and lock state, and get_pipeline_history or get_pipeline_instance for runs. With no filters, returns every pipeline.",
        schema: searchPipelinesSchema,
    },
    {
        name: "get_pipeline_status",
        description:
            "Get the current status of a pipeline including pause state (paused or not), lock status (locked by another run), and schedulability (can it run now). Use this to check if a pipeline is currently running, why it's not running, or if it's paused. Quick status check without full history.",
        schema: getPipelineStatusSchema,
    },
    {
        name: "get_pipeline_history",
        description:
            "Get the run history of a pipeline with pagination support. Use this to see recent pipeline runs, find the latest run, check historical results, or identify patterns in failures. Shows run numbers (counters), results, and stage information for each run. Essential for finding a specific pipeline run to investigate. Paginate with the nextCursor value as `after`.",
        schema: getPipelineHistorySchema,
    },
    {
        name: "get_pipeline_instance",
        description:
            "Get comprehensive details of a specific pipeline run including build cause (what triggered it), materials (git commits, dependencies), and all stages with their status. Use this to understand why a pipeline ran, what code was built, or see the full pipeline execution details. Essential for investigating a specific run.",
        schema: getPipelineInstanceSchema,
    },
    {
        name: "trigger_pipeline",
        description:
            "Schedule and trigger a new pipeline run immediately, optionally with custom environment variables. Use this to manually start a pipeline, trigger a deployment, or run a pipeline with specific configuration. Can pass environment variables to customize the run behavior. Note: Pipeline must not be paused.",
        schema: triggerPipelineSchema,
    },
    {
        name: "pause_pipeline",
        description:
            "Pause a pipeline to prevent automatic scheduling and triggering. Use this to temporarily disable a pipeline during maintenance, stop automatic deployments, or prevent a problematic pipeline from running. Paused pipelines won't run automatically but can still be manually triggered. Can include a reason for the pause.",
        schema: pausePipelineSchema,
    },
    {
        name: "unpause_pipeline",
        description:
            "Unpause a previously paused pipeline to resume automatic scheduling and triggering. Use this to re-enable a pipeline after maintenance, restore normal operations, or allow automatic runs to resume. The pipeline will immediately become eligible for automatic triggering based on its material changes.",
        schema: unpausePipelineSchema,
    },
    {
        name: "compare_pipeline_instances",
        description:
            "List the material changes (commits, upstream pipeline runs) between two runs of a pipeline. Use for 'what changed between run 10 and 12', 'which commits broke this', or 'what went into this deploy since the last one'. For the materials of a single run use get_pipeline_instance.",
        schema: comparePipelineInstancesSchema,
    },
    {
        name: "get_pipeline_config",
        description:
            "Get a pipeline's configuration: materials, stages, jobs, tasks, environment variables, timer, and template. Use for 'how is this pipeline set up', 'what command does this job run', 'which branch does it build', or 'what env vars does it set'. Needs admin or pipeline-group admin rights. Credentials in material URLs and secure variable values are redacted.",
        schema: getPipelineConfigSchema,
    },
    {
        name: "list_pipeline_groups",
        description:
            "List every pipeline group with its pipeline names and view/operate/admin authorization. Use for 'what groups exist', 'which pipelines are in group X', or 'who can operate these pipelines'. For pause and lock state use list_pipelines.",
        schema: noArgsSchema,
    },
    {
        name: "get_pipeline_group",
        description:
            "Get one pipeline group's pipeline names and view/operate/admin authorization. Use for 'what pipelines are in group X' or 'who has access to group X'.",
        schema: getPipelineGroupSchema,
    },
];

async function listSearchablePipelines(client: BoundGoCDClient) {
    try {
        const groups = await client.listPipelineGroups();
        const pipelines = groups.flatMap(({ name, pipelines }) =>
            pipelines.map((pipeline) => ({ name: pipeline, group: name })),
        );
        return { pipelines, source: "all pipelines" };
    } catch (error) {
        const isPermissionError = error instanceof GocdApiError && [401, 403].includes(error.statusCode);
        if (!isPermissionError) {
            throw error;
        }
        const pipelines = await client.listPipelines();
        return {
            pipelines: pipelines.map(({ name, group }) => ({ name, group })),
            source: "pipelines visible to your token (admin access denied)",
        };
    }
}

export async function handlePipelineTool(
    client: BoundGoCDClient,
    toolName: string,
    args: Record<string, unknown>,
): Promise<ToolResult> {
    try {
        switch (toolName) {
            case "list_pipelines": {
                const pipelines = await client.listPipelines();
                return formatJsonResponse(pipelines);
            }

            case "search_pipelines": {
                const { query, group } = searchPipelinesSchema.parse(args);
                const { pipelines, source } = await listSearchablePipelines(client);
                const nameNeedle = query?.toLowerCase();
                const groupNeedle = group?.toLowerCase();
                const matches = pipelines.filter(
                    ({ name, group: groupName }) =>
                        (!nameNeedle || name.toLowerCase().includes(nameNeedle)) &&
                        (!groupNeedle || groupName.toLowerCase().includes(groupNeedle)),
                );
                return formatJsonResponse({ matches, source });
            }

            case "get_pipeline_status": {
                const { pipelineName } = getPipelineStatusSchema.parse(args);
                const status = await client.getPipelineStatus(pipelineName);
                return formatJsonResponse(status);
            }

            case "get_pipeline_history": {
                const { pipelineName, pageSize, after } = getPipelineHistorySchema.parse(args);
                const history = await client.getPipelineHistory(pipelineName, pageSize, after);
                return formatJsonResponse(history);
            }

            case "get_pipeline_instance": {
                const { pipelineName, pipelineCounter } = getPipelineInstanceSchema.parse(args);
                const instance = await client.getPipelineInstance(pipelineName, pipelineCounter);
                return formatJsonResponse(instance);
            }

            case "trigger_pipeline": {
                const { pipelineName, environmentVariables, updateMaterials } = triggerPipelineSchema.parse(args);
                await client.triggerPipeline(pipelineName, { environmentVariables, updateMaterials });
                return formatSuccessResponse(`Pipeline ${pipelineName} triggered`);
            }

            case "pause_pipeline": {
                const { pipelineName, pauseCause } = pausePipelineSchema.parse(args);
                await client.pausePipeline(pipelineName, pauseCause);
                return formatSuccessResponse(`Pipeline ${pipelineName} paused`);
            }

            case "unpause_pipeline": {
                const { pipelineName } = unpausePipelineSchema.parse(args);
                await client.unpausePipeline(pipelineName);
                return formatSuccessResponse(`Pipeline ${pipelineName} unpaused`);
            }

            case "compare_pipeline_instances": {
                const { pipelineName, fromCounter, toCounter } = comparePipelineInstancesSchema.parse(args);
                const comparison = await client.comparePipelineInstances(pipelineName, fromCounter, toCounter);
                return formatJsonResponse(comparison);
            }

            case "get_pipeline_config": {
                const { pipelineName } = getPipelineConfigSchema.parse(args);
                const config = await client.getPipelineConfig(pipelineName);
                return formatJsonResponse(config);
            }

            case "list_pipeline_groups": {
                const groups = await client.listPipelineGroups();
                return formatJsonResponse(groups);
            }

            case "get_pipeline_group": {
                const { groupName } = getPipelineGroupSchema.parse(args);
                const group = await client.getPipelineGroup(groupName);
                return formatJsonResponse(group);
            }

            default:
                return formatUnknownToolError(toolName, "pipeline");
        }
    } catch (error) {
        return formatToolError(error);
    }
}
