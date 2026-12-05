import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
    ErrorCode,
    ListResourcesRequestSchema,
    McpError,
    ReadResourceRequestSchema,
    Resource,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { SKILL_FILE, SkillCatalog, SkillEntry } from "./catalog.js";
import { debug } from "@/utils/debug.js";

export const SKILLS_EXTENSION_ID = "io.modelcontextprotocol/skills";

/** SEP-2640: a server serving skills declares the extension and the resources capability its files ride on. */
export const skillCapabilities = { resources: {}, extensions: { [SKILLS_EXTENSION_ID]: {} } };

/** The cursor is accepted and ignored: the catalog is small enough to return in one page. */
const SkillsListRequestSchema = z.object({
    method: z.literal("skills/list"),
    params: z.looseObject({ cursor: z.string().optional() }).optional(),
});

const SkillsGetRequestSchema = z.object({
    method: z.literal("skills/get"),
    params: z.looseObject({ uri: z.string() }),
});

function createUnknownUriError(kind: string, uri: string): McpError {
    return new McpError(ErrorCode.InvalidParams, `Unknown ${kind}: ${uri}`);
}

function listSkillResources(catalog: SkillCatalog, { uri: skillUri, frontmatter, resources }: SkillEntry): Resource[] {
    const skillRoot = skillUri.slice(0, -SKILL_FILE.length);

    return resources.map(({ uri }) => {
        const mimeType = catalog.findContent(uri)?.mimeType;
        const isSkillFile = uri === skillUri;
        return isSkillFile
            ? { uri, name: frontmatter.name, description: frontmatter.description, mimeType }
            : { uri, name: decodeURIComponent(uri.slice(skillRoot.length)), mimeType };
    });
}

export function registerSkillHandlers(server: Server, catalog: SkillCatalog): void {
    server.setRequestHandler(SkillsListRequestSchema, async () => {
        debug.skills("Listing %d skills", catalog.entries.length);
        return { skills: catalog.entries };
    });

    server.setRequestHandler(SkillsGetRequestSchema, async ({ params: { uri } }) => {
        const entry = catalog.findEntry(uri);
        if (!entry) {
            throw createUnknownUriError("skill", uri);
        }

        return { skill: entry };
    });

    server.setRequestHandler(ReadResourceRequestSchema, async ({ params: { uri } }) => {
        const content = catalog.findContent(uri);
        if (!content) {
            throw createUnknownUriError("resource", uri);
        }

        debug.skills("Reading %s", uri);
        return { contents: [content] };
    });

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
        resources: catalog.entries.flatMap((entry) => listSkillResources(catalog, entry)),
    }));
}
