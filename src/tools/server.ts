import { BoundGoCDClient } from "@/client/gocd-client.js";
import { formatJsonResponse, formatToolError, formatUnknownToolError, ToolResult } from "@/utils/responses.js";
import { noArgsSchema, ToolDefinition } from "./tool-definition.js";

export const serverTools: ToolDefinition[] = [
    {
        name: "get_server_health_messages",
        description:
            "Get the server-wide errors and warnings GoCD shows in its 'Error and warning messages' modal: failed material checks (e.g. a configured git branch no longer exists upstream), hung jobs, and other background-routine problems, each with level (WARNING or ERROR), UTC time, and affected pipelines. Use for 'server warnings', 'show warnings', 'why is the warning icon showing', 'is the server healthy', or 'did material polling fail'. Server-wide only; for failures of one specific job run prefer analyze_job_failures.",
        schema: noArgsSchema,
    },
];

export async function handleServerTool(client: BoundGoCDClient, toolName: string): Promise<ToolResult> {
    try {
        switch (toolName) {
            case "get_server_health_messages": {
                const messages = await client.getServerHealthMessages();
                return formatJsonResponse(messages);
            }

            default:
                return formatUnknownToolError(toolName, "server");
        }
    } catch (error) {
        return formatToolError(error);
    }
}
