import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { BoundGoCDClient } from "@/client/gocd-client.js";
import {
    formatJsonResponse,
    formatSuccessResponse,
    formatToolError,
    formatUnknownToolError,
    ToolResult,
} from "@/utils/responses.js";

export const getStageInstanceSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    pipelineCounter: z.number().describe("Pipeline run counter"),
    stageName: z.string().describe("Name of the stage"),
    stageCounter: z.number().describe("Stage run counter (usually 1, higher for reruns)"),
});

export const triggerStageSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    pipelineCounter: z.number().describe("Pipeline run counter"),
    stageName: z.string().describe("Name of the stage to trigger"),
});

export const cancelStageSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    pipelineCounter: z.number().describe("Pipeline run counter"),
    stageName: z.string().describe("Name of the stage"),
    stageCounter: z.number().describe("Stage run counter"),
});

export const getStageHistorySchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    stageName: z.string().describe("Name of the stage"),
    pageSize: z
        .number()
        .int()
        .min(10)
        .max(100)
        .optional()
        .describe("Number of results per page, between 10 and 100 (default: 10)"),
    after: z.number().optional().describe("Cursor from a previous response's nextCursor, for older runs"),
    before: z.number().optional().describe("Cursor from a previous response's previousCursor, for newer runs"),
});

export const runFailedJobsSchema = z.object({
    pipelineName: z.string().describe("Name of the pipeline"),
    pipelineCounter: z.number().describe("Pipeline run counter"),
    stageName: z.string().describe("Name of the completed stage"),
    stageCounter: z.number().describe("Stage run counter"),
});

export const runSelectedJobsSchema = runFailedJobsSchema.extend({
    jobs: z.array(z.string()).min(1).describe("Names of the jobs to rerun"),
});

export const stageTools: Tool[] = [
    {
        name: "get_stage_instance",
        description:
            "Get details of a specific stage run including all jobs, their states (Scheduled, Building, Completed), results (Passed, Failed), and approval information. Use this to see which jobs failed in a stage, check stage status, or understand the overall stage execution. Essential for identifying which job to investigate when a stage fails.",
        inputSchema: {
            type: "object" as const,
            properties: {
                pipelineName: { type: "string", description: "Name of the pipeline" },
                pipelineCounter: { type: "number", description: "Pipeline run counter" },
                stageName: { type: "string", description: "Name of the stage" },
                stageCounter: {
                    type: "number",
                    description: "Stage run counter (usually 1, higher for reruns)",
                },
            },
            required: ["pipelineName", "pipelineCounter", "stageName", "stageCounter"],
        },
    },
    {
        name: "trigger_stage",
        description:
            "Manually trigger or rerun a specific stage in a pipeline. Use this to retry a failed stage, run a manual approval stage, or trigger a stage that requires manual intervention. Common for deployment stages or stages with manual approval gates.",
        inputSchema: {
            type: "object" as const,
            properties: {
                pipelineName: { type: "string", description: "Name of the pipeline" },
                pipelineCounter: { type: "number", description: "Pipeline run counter" },
                stageName: { type: "string", description: "Name of the stage to trigger" },
            },
            required: ["pipelineName", "pipelineCounter", "stageName"],
        },
    },
    {
        name: "cancel_stage",
        description:
            "Cancel a running stage and all its jobs immediately. Use this to stop a long-running stage, abort a deployment that's going wrong, or cancel jobs that are stuck or no longer needed. All running jobs in the stage will be terminated.",
        inputSchema: {
            type: "object" as const,
            properties: {
                pipelineName: { type: "string", description: "Name of the pipeline" },
                pipelineCounter: { type: "number", description: "Pipeline run counter" },
                stageName: { type: "string", description: "Name of the stage" },
                stageCounter: { type: "number", description: "Stage run counter" },
            },
            required: ["pipelineName", "pipelineCounter", "stageName", "stageCounter"],
        },
    },
    {
        name: "get_stage_history",
        description:
            "Get past runs of one stage across pipeline runs, newest first, with each run's result, approver, and job results. Use for 'how often does this stage fail', 'when did deploy last pass', or 'is this stage flaky'. Paginate with the nextCursor value as `after`. For one job's history use get_job_history; for the whole pipeline use get_pipeline_history.",
        inputSchema: {
            type: "object" as const,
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
        },
    },
    {
        name: "run_failed_jobs",
        description:
            "Rerun only the failed jobs of a completed stage, keeping passed jobs as they are. Use for 'rerun the failures', 'retry failed jobs', or 'rerun just the broken tests'. Prefer this over trigger_stage when only some jobs failed. The stage must be completed; cancel it first with cancel_stage if it is still running.",
        inputSchema: {
            type: "object" as const,
            properties: {
                pipelineName: { type: "string", description: "Name of the pipeline" },
                pipelineCounter: { type: "number", description: "Pipeline run counter" },
                stageName: { type: "string", description: "Name of the completed stage" },
                stageCounter: { type: "number", description: "Stage run counter" },
            },
            required: ["pipelineName", "pipelineCounter", "stageName", "stageCounter"],
        },
    },
    {
        name: "run_selected_jobs",
        description:
            "Rerun specific named jobs of a completed stage. Use for 'rerun job X', 'retry the checkout and payments jobs', or to rerun a job that passed but needs another run. To rerun every failed job use run_failed_jobs; to rerun the whole stage use trigger_stage.",
        inputSchema: {
            type: "object" as const,
            properties: {
                pipelineName: { type: "string", description: "Name of the pipeline" },
                pipelineCounter: { type: "number", description: "Pipeline run counter" },
                stageName: { type: "string", description: "Name of the completed stage" },
                stageCounter: { type: "number", description: "Stage run counter" },
                jobs: {
                    type: "array",
                    items: { type: "string" },
                    minItems: 1,
                    description: "Names of the jobs to rerun",
                },
            },
            required: ["pipelineName", "pipelineCounter", "stageName", "stageCounter", "jobs"],
        },
    },
];

export async function handleStageTool(
    client: BoundGoCDClient,
    toolName: string,
    args: Record<string, unknown>,
): Promise<ToolResult> {
    try {
        switch (toolName) {
            case "get_stage_instance": {
                const { pipelineName, pipelineCounter, stageName, stageCounter } = getStageInstanceSchema.parse(args);
                const instance = await client.getStageInstance(pipelineName, pipelineCounter, stageName, stageCounter);
                return formatJsonResponse(instance);
            }

            case "trigger_stage": {
                const { pipelineName, pipelineCounter, stageName } = triggerStageSchema.parse(args);
                await client.triggerStage(pipelineName, pipelineCounter, stageName);
                return formatSuccessResponse(`Stage ${stageName} triggered in ${pipelineName}/${pipelineCounter}`);
            }

            case "cancel_stage": {
                const { pipelineName, pipelineCounter, stageName, stageCounter } = cancelStageSchema.parse(args);
                await client.cancelStage(pipelineName, pipelineCounter, stageName, stageCounter);
                const message = `Stage ${stageName}/${stageCounter} cancelled in ${pipelineName}/${pipelineCounter}`;
                return formatSuccessResponse(message);
            }

            case "get_stage_history": {
                const { pipelineName, stageName, pageSize, after, before } = getStageHistorySchema.parse(args);
                const history = await client.getStageHistory(pipelineName, stageName, pageSize, after, before);
                return formatJsonResponse(history);
            }

            case "run_failed_jobs": {
                const { pipelineName, pipelineCounter, stageName, stageCounter } = runFailedJobsSchema.parse(args);
                await client.runFailedJobs(pipelineName, pipelineCounter, stageName, stageCounter);
                const message = `Failed jobs of ${stageName}/${stageCounter} rerun in ${pipelineName}/${pipelineCounter}`;
                return formatSuccessResponse(message);
            }

            case "run_selected_jobs": {
                const { pipelineName, pipelineCounter, stageName, stageCounter, jobs } =
                    runSelectedJobsSchema.parse(args);
                await client.runSelectedJobs(pipelineName, pipelineCounter, stageName, stageCounter, jobs);
                const jobNames = jobs.join(", ");
                const message = `Jobs ${jobNames} of ${stageName}/${stageCounter} rerun in ${pipelineName}/${pipelineCounter}`;
                return formatSuccessResponse(message);
            }

            default:
                return formatUnknownToolError(toolName, "stage");
        }
    } catch (error) {
        return formatToolError(error);
    }
}
