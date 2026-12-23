import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { omit } from "es-toolkit";
import { z } from "zod";
import { BoundGoCDClient, GoCDClient } from "@/client/gocd-client.js";
import { formatUnknownToolError, ToolResult } from "@/utils/responses.js";
import { ToolDefinition } from "./tool-definition.js";
import { debug } from "@/utils/debug.js";
import { pipelineTools, handlePipelineTool } from "./pipelines.js";
import { stageTools, handleStageTool } from "./stages.js";
import { jobTools, handleJobTool } from "./jobs.js";
import { materialTools, handleMaterialTool } from "./materials.js";
import { agentTools, handleAgentTool } from "./agents.js";
import { elasticAgentTools, handleElasticAgentTool } from "./elastic-agents.js";
import { artifactTools, handleArtifactTool } from "./artifacts.js";
import { serverTools, handleServerTool } from "./server.js";

interface ToolArea {
    area: string;
    tools: ToolDefinition[];
    handle: (client: BoundGoCDClient, toolName: string, args: Record<string, unknown>) => Promise<ToolResult>;
}

const toolAreas: ToolArea[] = [
    { area: "pipeline", tools: pipelineTools, handle: handlePipelineTool },
    { area: "stage", tools: stageTools, handle: handleStageTool },
    { area: "job", tools: jobTools, handle: handleJobTool },
    { area: "material", tools: materialTools, handle: handleMaterialTool },
    { area: "agent", tools: agentTools, handle: handleAgentTool },
    { area: "elastic agent", tools: elasticAgentTools, handle: handleElasticAgentTool },
    { area: "artifact", tools: artifactTools, handle: handleArtifactTool },
    { area: "server", tools: serverTools, handle: handleServerTool },
];

/** The Zod schema that parses a tool's arguments is also the JSON Schema clients see, so the two cannot drift. */
function buildMcpTool({ name, description, schema }: ToolDefinition): Tool {
    const inputSchema = omit(z.toJSONSchema(schema), ["$schema"]) as Tool["inputSchema"];
    return { name, description, inputSchema };
}

export const allTools = toolAreas.flatMap(({ tools }) => tools.map(buildMcpTool));

export async function handleToolCall(
    client: GoCDClient,
    token: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
): Promise<ToolResult> {
    const toolArea = toolAreas.find(({ tools }) => tools.some((tool) => tool.name === toolName));
    if (!toolArea) {
        debug.tools("Unknown tool requested: %s", toolName);
        return formatUnknownToolError(toolName);
    }

    debug.tools("Dispatching to %s handler: %s", toolArea.area, toolName);
    return toolArea.handle(client.withToken(token, signal), toolName, args);
}
