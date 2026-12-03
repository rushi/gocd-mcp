import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { BoundGoCDClient, GoCDClient } from "@/client/gocd-client.js";
import { formatUnknownToolError, ToolResult } from "@/utils/responses.js";
import { debug } from "@/utils/debug.js";
import { pipelineTools, handlePipelineTool } from "./pipelines.js";
import { stageTools, handleStageTool } from "./stages.js";
import { jobTools, handleJobTool } from "./jobs.js";
import { materialTools, handleMaterialTool } from "./materials.js";
import { agentTools, handleAgentTool } from "./agents.js";
import { artifactTools, handleArtifactTool } from "./artifacts.js";

interface ToolArea {
    area: string;
    tools: Tool[];
    handle: (client: BoundGoCDClient, toolName: string, args: Record<string, unknown>) => Promise<ToolResult>;
}

const toolAreas: ToolArea[] = [
    { area: "pipeline", tools: pipelineTools, handle: handlePipelineTool },
    { area: "stage", tools: stageTools, handle: handleStageTool },
    { area: "job", tools: jobTools, handle: handleJobTool },
    { area: "material", tools: materialTools, handle: handleMaterialTool },
    { area: "agent", tools: agentTools, handle: handleAgentTool },
    { area: "artifact", tools: artifactTools, handle: handleArtifactTool },
];

export const allTools = toolAreas.flatMap(({ tools }) => tools);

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
