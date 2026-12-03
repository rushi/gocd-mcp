import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { BoundGoCDClient } from "@/client/gocd-client.js";
import { formatJsonResponse, formatToolError, formatUnknownToolError, ToolResult } from "@/utils/responses.js";

export const getMaterialModificationsSchema = z.object({
    fingerprint: z.string().describe("Material fingerprint, from list_materials"),
});

export const materialTools: Tool[] = [
    {
        name: "list_materials",
        description:
            "List every material (git repos, upstream pipeline dependencies) configured on the server, with its fingerprint, URL, and branch. Use for 'which repos does GoCD watch', 'what branch is configured', or to find the fingerprint get_material_modifications needs. Credentials in URLs are redacted. Large on big servers; for one pipeline's materials prefer get_pipeline_config.",
        inputSchema: {
            type: "object" as const,
            properties: {},
            required: [],
        },
    },
    {
        name: "get_material_modifications",
        description:
            "Get the 10 most recent modifications (commits) GoCD has seen for one material, with revision, author, time, and message. Use for 'latest commits GoCD picked up', 'did GoCD see my push', or 'when was this repo last polled with a change'. Needs a fingerprint from list_materials. Returns only the first page.",
        inputSchema: {
            type: "object" as const,
            properties: {
                fingerprint: { type: "string", description: "Material fingerprint, from list_materials" },
            },
            required: ["fingerprint"],
        },
    },
];

export async function handleMaterialTool(
    client: BoundGoCDClient,
    toolName: string,
    args: Record<string, unknown>,
): Promise<ToolResult> {
    try {
        switch (toolName) {
            case "list_materials": {
                const materials = await client.listMaterials();
                return formatJsonResponse(materials);
            }

            case "get_material_modifications": {
                const { fingerprint } = getMaterialModificationsSchema.parse(args);
                const modifications = await client.getMaterialModifications(fingerprint);
                return formatJsonResponse(modifications);
            }

            default:
                return formatUnknownToolError(toolName, "material");
        }
    } catch (error) {
        return formatToolError(error);
    }
}
