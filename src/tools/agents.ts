import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { BoundGoCDClient } from "@/client/gocd-client.js";
import { AGENT_JOB_SORT_COLUMNS, AGENT_JOB_SORT_ORDERS } from "@/client/types.js";
import { formatJsonResponse, formatToolError, formatUnknownToolError, ToolResult } from "@/utils/responses.js";

export const getAgentSchema = z.object({
    uuid: z.string().describe("Agent UUID, from list_agents"),
});

export const getAgentJobRunHistorySchema = z.object({
    uuid: z.string().describe("Agent UUID, from list_agents"),
    offset: z.number().int().min(0).optional().describe("Number of records to skip"),
    pageSize: z
        .number()
        .int()
        .min(10)
        .max(100)
        .optional()
        .describe("Number of results per page, between 10 and 100 (default: 50)"),
    sortColumn: z.enum(AGENT_JOB_SORT_COLUMNS).optional().describe("Column to sort by (default: completed)"),
    sortOrder: z.enum(AGENT_JOB_SORT_ORDERS).optional().describe("Sort order (default: DESC)"),
});

export const agentTools: Tool[] = [
    {
        name: "list_agents",
        description:
            "List all build agents with hostname, enabled/disabled state, idle/building/lost status, free disk space, resources, environments, and the job each building agent is running. Use for 'which agents are idle', 'why is my job stuck in Scheduled', 'are any agents lost or disabled', or 'what is running right now'.",
        inputSchema: {
            type: "object" as const,
            properties: {},
            required: [],
        },
    },
    {
        name: "get_agent",
        description:
            "Get full details of one agent by UUID, including versions, elastic agent ids, and current build. Use after list_agents when one agent needs a closer look, or when a job instance names an agentUuid.",
        inputSchema: {
            type: "object" as const,
            properties: {
                uuid: { type: "string", description: "Agent UUID, from list_agents" },
            },
            required: ["uuid"],
        },
    },
    {
        name: "get_agent_job_run_history",
        description:
            "List the jobs an agent has run, newest completed first, with pipeline, stage, job, result, and state transitions. Use for 'is this agent failing everything', 'what ran on this agent before it broke', or to tie flaky failures to one machine. Elastic agents are short-lived, so their history is usually one job.",
        inputSchema: {
            type: "object" as const,
            properties: {
                uuid: { type: "string", description: "Agent UUID, from list_agents" },
                offset: { type: "integer", minimum: 0, description: "Number of records to skip" },
                pageSize: {
                    type: "integer",
                    minimum: 10,
                    maximum: 100,
                    description: "Number of results per page, between 10 and 100 (default: 50)",
                },
                sortColumn: {
                    type: "string",
                    enum: [...AGENT_JOB_SORT_COLUMNS],
                    description: "Column to sort by (default: completed)",
                },
                sortOrder: {
                    type: "string",
                    enum: [...AGENT_JOB_SORT_ORDERS],
                    description: "Sort order (default: DESC)",
                },
            },
            required: ["uuid"],
        },
    },
];

export async function handleAgentTool(
    client: BoundGoCDClient,
    toolName: string,
    args: Record<string, unknown>,
): Promise<ToolResult> {
    try {
        switch (toolName) {
            case "list_agents": {
                const agents = await client.listAgents();
                return formatJsonResponse(agents);
            }

            case "get_agent": {
                const { uuid } = getAgentSchema.parse(args);
                const agent = await client.getAgent(uuid);
                return formatJsonResponse(agent);
            }

            case "get_agent_job_run_history": {
                const { uuid, ...options } = getAgentJobRunHistorySchema.parse(args);
                const history = await client.getAgentJobRunHistory(uuid, options);
                return formatJsonResponse(history);
            }

            default:
                return formatUnknownToolError(toolName, "agent");
        }
    } catch (error) {
        return formatToolError(error);
    }
}
