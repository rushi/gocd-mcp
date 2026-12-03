import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { BoundGoCDClient } from "@/client/gocd-client.js";
import { formatJsonResponse, formatToolError, formatUnknownToolError, ToolResult } from "@/utils/responses.js";

export const getArtifactStoreSchema = z.object({
    storeId: z.string().describe("Artifact store id, from list_artifact_stores"),
});

export const artifactTools: Tool[] = [
    {
        name: "list_artifact_stores",
        description:
            "List external artifact stores (S3, Docker registry, and other artifact plugins) with their plugin id and settings. Use for 'where are external artifacts published' or 'which artifact plugins are configured'. Admin only. For a job's own artifacts use list_job_artifacts.",
        inputSchema: {
            type: "object" as const,
            properties: {},
            required: [],
        },
    },
    {
        name: "get_artifact_store",
        description:
            "Get one external artifact store's plugin id and settings. Use after list_artifact_stores. Admin only. Encrypted property values are redacted.",
        inputSchema: {
            type: "object" as const,
            properties: {
                storeId: { type: "string", description: "Artifact store id, from list_artifact_stores" },
            },
            required: ["storeId"],
        },
    },
    {
        name: "get_artifact_config",
        description:
            "Get the server's artifact directory and purge thresholds (start and stop disk space in GB). Use for 'why did old artifacts disappear', 'when does GoCD purge artifacts', or 'where are artifacts stored on the server'. Admin only.",
        inputSchema: {
            type: "object" as const,
            properties: {},
            required: [],
        },
    },
];

export async function handleArtifactTool(
    client: BoundGoCDClient,
    toolName: string,
    args: Record<string, unknown>,
): Promise<ToolResult> {
    try {
        switch (toolName) {
            case "list_artifact_stores": {
                const stores = await client.listArtifactStores();
                return formatJsonResponse(stores);
            }

            case "get_artifact_store": {
                const { storeId } = getArtifactStoreSchema.parse(args);
                const store = await client.getArtifactStore(storeId);
                return formatJsonResponse(store);
            }

            case "get_artifact_config": {
                const config = await client.getArtifactConfig();
                return formatJsonResponse(config);
            }

            default:
                return formatUnknownToolError(toolName, "artifact");
        }
    } catch (error) {
        return formatToolError(error);
    }
}
