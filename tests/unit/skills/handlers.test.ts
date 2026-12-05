import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { GoCDClient } from "@/client/gocd-client.js";
import { loadSkillCatalog, SkillCatalog } from "@/skills/catalog.js";
import { createServer } from "@/server.js";
import { removeSkillTrees, writeSkillTree } from "./write-skill-tree.js";

vi.mock("@/request-context.js", () => ({ getCurrentToken: () => undefined }));

const alphaDescription = "Alpha skill.";
const alphaMd = `---\nname: alpha\ndescription: ${alphaDescription}\n---\n# Alpha\n`;
const anyResultSchema = z.looseObject({});
const clients: Client[] = [];

async function loadAlphaCatalog(): Promise<SkillCatalog> {
    const dir = await writeSkillTree({ "alpha/SKILL.md": alphaMd, "alpha/references/guide.md": "# Guide\n" });
    return loadSkillCatalog(dir);
}

async function connectClient(skills?: SkillCatalog): Promise<Client> {
    const server = createServer({} as GoCDClient, {}, skills);
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "skills-test", version: "1.0.0" });
    clients.push(client);
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    return client;
}

afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    await removeSkillTrees();
});

describe("skill handlers", () => {
    it("declares resources and the skills extension in initialize", async () => {
        const client = await connectClient(await loadAlphaCatalog());

        expect(client.getServerCapabilities()).toMatchObject({
            tools: {},
            resources: {},
            extensions: { "io.modelcontextprotocol/skills": {} },
        });
    });

    it("omits skill capabilities when no catalog is passed", async () => {
        const client = await connectClient();

        const capabilities = client.getServerCapabilities();

        expect(capabilities?.resources).toBeUndefined();
        expect(capabilities?.extensions).toBeUndefined();
    });

    it("skills/list returns every entry", async () => {
        const catalog = await loadAlphaCatalog();
        const client = await connectClient(catalog);

        const result = await client.request({ method: "skills/list", params: {} }, anyResultSchema);

        expect(result).toEqual({ skills: catalog.entries });
    });

    it("ignores a cursor and returns every entry", async () => {
        const catalog = await loadAlphaCatalog();
        const client = await connectClient(catalog);

        const result = await client.request({ method: "skills/list", params: { cursor: "abc" } }, anyResultSchema);

        expect(result).toEqual({ skills: catalog.entries });
        expect(result).not.toHaveProperty("nextCursor");
    });

    it("skills/get returns the entry under skill", async () => {
        const catalog = await loadAlphaCatalog();
        const client = await connectClient(catalog);

        const result = await client.request(
            { method: "skills/get", params: { uri: "skill://alpha/SKILL.md" } },
            anyResultSchema,
        );

        expect(result).toEqual({ skill: catalog.entries[0] });
    });

    it("skills/get rejects an unknown uri with -32602", async () => {
        const client = await connectClient(await loadAlphaCatalog());

        const request = client.request(
            { method: "skills/get", params: { uri: "skill://nope/SKILL.md" } },
            anyResultSchema,
        );

        await expect(request).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    });

    it("resources/read returns content matching the published digest", async () => {
        const catalog = await loadAlphaCatalog();
        const client = await connectClient(catalog);

        const { contents } = await client.readResource({ uri: "skill://alpha/SKILL.md" });

        expect(contents).toEqual([{ uri: "skill://alpha/SKILL.md", mimeType: "text/markdown", text: alphaMd }]);
        const [{ text }] = contents as { text: string }[];
        const digest = `sha256:${createHash("sha256").update(text).digest("hex")}`;
        expect(digest).toBe(catalog.entries[0].resources[0].digest);
    });

    it.each(["skill://nope/SKILL.md", "skill://alpha", "skill://alpha/references"])(
        "resources/read rejects %s with -32602",
        async (uri) => {
            const client = await connectClient(await loadAlphaCatalog());

            await expect(client.readResource({ uri })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
        },
    );

    it("resources/list lists every skill file", async () => {
        const client = await connectClient(await loadAlphaCatalog());

        const { resources } = await client.listResources();

        expect(resources).toEqual([
            {
                uri: "skill://alpha/SKILL.md",
                name: "alpha",
                description: alphaDescription,
                mimeType: "text/markdown",
            },
            { uri: "skill://alpha/references/guide.md", name: "references/guide.md", mimeType: "text/markdown" },
        ]);
    });

    it("publishes resolvable encoded resource URIs with readable names", async () => {
        const files = [
            { name: "nested folder/space name.md", uri: "nested%20folder/space%20name.md", text: "space" },
            { name: "nested folder/hash#name.md", uri: "nested%20folder/hash%23name.md", text: "hash" },
            { name: "nested folder/query?name.md", uri: "nested%20folder/query%3Fname.md", text: "query" },
            { name: "nested folder/percent%name.md", uri: "nested%20folder/percent%25name.md", text: "percent" },
            { name: "nested folder/café.md", uri: "nested%20folder/caf%C3%A9.md", text: "café" },
        ];
        const dir = await writeSkillTree({
            "alpha/SKILL.md": alphaMd,
            ...Object.fromEntries(files.map(({ name, text }) => [`alpha/${name}`, text])),
        });
        const client = await connectClient(await loadSkillCatalog(dir));
        const { resources } = await client.listResources();

        for (const { name, uri, text } of files) {
            const resolvedUri = new URL(uri, "skill://alpha/SKILL.md").href;
            expect(resources).toContainEqual({ uri: resolvedUri, name, mimeType: "text/markdown" });
            expect(await client.readResource({ uri: resolvedUri })).toEqual({
                contents: [{ uri: resolvedUri, mimeType: "text/markdown", text }],
            });
        }
    });
});
