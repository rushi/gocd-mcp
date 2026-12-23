import { z } from "zod";
import { BoundGoCDClient } from "@/client/gocd-client.js";
import { formatJsonResponse, formatToolError, formatUnknownToolError, ToolResult } from "@/utils/responses.js";
import { noArgsSchema, ToolDefinition } from "./tool-definition.js";

export const getElasticAgentProfileSchema = z.object({
    profileId: z
        .string()
        .describe(
            "Elastic agent profile id, from list_elastic_agent_profiles or a job's elastic_profile_id in get_pipeline_config",
        ),
});

export const getClusterProfileSchema = z.object({
    clusterId: z.string().describe("Cluster profile id, from list_cluster_profiles"),
});

export const elasticAgentTools: ToolDefinition[] = [
    {
        name: "list_elastic_agent_profiles",
        description:
            "List elastic agent profiles with their cluster and settings (image, CPU, memory, spot use). Use for 'which elastic profiles exist' or 'which profiles use this image'. For agents running now use list_agents. Secret-looking values are masked. Values are also masked when the plugin metadata or cluster cannot be read, so a masked value is not always a secret.",
        schema: noArgsSchema,
    },
    {
        name: "get_elastic_agent_profile",
        description:
            "Get one elastic agent profile with its settings and the pipelines whose jobs use it, with job counts. Use for 'what image or memory does this profile use' or 'which pipelines use this profile'. A job's profile id is elastic_profile_id in get_pipeline_config, except when the pipeline uses a template: then find the pipeline in each profile's usages. Secret-looking values are masked. Values are also masked when the plugin metadata or cluster cannot be read, so a masked value is not always a secret.",
        schema: getElasticAgentProfileSchema,
    },
    {
        name: "list_cluster_profiles",
        description:
            "List elastic agent clusters with their plugin and settings. Use for 'which clusters are configured' or 'how many instances can the cluster start'. Shows configuration, not running instances. Secret-looking values are masked. Values are also masked when the plugin metadata or cluster cannot be read, so a masked value is not always a secret.",
        schema: noArgsSchema,
    },
    {
        name: "get_cluster_profile",
        description:
            "Get one cluster profile with its settings and the ids of its elastic agent profiles. Use for 'which AMI or instance type does the cluster use' or 'when are idle instances terminated'. Shows configuration, not running instances. Secret-looking values are masked. Values are also masked when the plugin metadata or cluster cannot be read, so a masked value is not always a secret.",
        schema: getClusterProfileSchema,
    },
];

export async function handleElasticAgentTool(
    client: BoundGoCDClient,
    toolName: string,
    args: Record<string, unknown>,
): Promise<ToolResult> {
    try {
        switch (toolName) {
            case "list_elastic_agent_profiles": {
                const profiles = await client.listElasticAgentProfiles();
                return formatJsonResponse(profiles);
            }

            case "get_elastic_agent_profile": {
                const { profileId } = getElasticAgentProfileSchema.parse(args);
                const profile = await client.getElasticAgentProfile(profileId);
                return formatJsonResponse(profile);
            }

            case "list_cluster_profiles": {
                const clusters = await client.listClusterProfiles();
                return formatJsonResponse(clusters);
            }

            case "get_cluster_profile": {
                const { clusterId } = getClusterProfileSchema.parse(args);
                const cluster = await client.getClusterProfile(clusterId);
                return formatJsonResponse(cluster);
            }

            default:
                return formatUnknownToolError(toolName, "elastic agent");
        }
    } catch (error) {
        return formatToolError(error);
    }
}
