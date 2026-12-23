import { z } from "zod";
import { BoundGoCDClient } from "@/client/gocd-client.js";
import { AGENT_JOB_SORT_COLUMNS, AGENT_JOB_SORT_ORDERS } from "@/client/types.js";
import { formatJsonResponse, formatToolError, formatUnknownToolError, ToolResult } from "@/utils/responses.js";
import { noArgsSchema, ToolDefinition } from "./tool-definition.js";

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

export const agentTools: ToolDefinition[] = [
    {
        name: "list_agents",
        description:
            "List the full record of every build agent, static and elastic: hostname, IP address, sandbox, operating system, agent versions, enabled/disabled state, idle/building/lost status, free disk space, resources, environments, elastic agent and plugin ids, and the job each building agent is running. Use for 'which agents are idle', 'why is my job stuck in Scheduled', 'are any agents lost or disabled', or 'what is running right now'.",
        schema: noArgsSchema,
    },
    {
        name: "get_agent",
        description:
            "Get the full record of one agent by UUID, the same fields list_agents returns. Use when the UUID is already known, such as a job instance that names an agentUuid.",
        schema: getAgentSchema,
    },
    {
        name: "get_agent_job_run_history",
        description:
            "List the jobs an agent has run, newest completed first, with pipeline, stage, job, result, and state transitions. Use for 'is this agent failing everything', 'what ran on this agent before it broke', or to tie flaky failures to one machine. Elastic agents are short-lived, so their history is usually one job.",
        schema: getAgentJobRunHistorySchema,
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
