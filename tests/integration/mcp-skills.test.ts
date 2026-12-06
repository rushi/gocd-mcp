import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { FastifyInstance, LightMyRequestResponse } from "fastify";
import { GoCDClient } from "@/client/gocd-client.js";
import { createApp } from "@/app.js";
import { SkillEntry } from "@/skills/catalog.js";

const apps: FastifyInstance[] = [];
const initializeBody = {
    id: 1,
    jsonrpc: "2.0",
    method: "initialize",
    params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "skills-test", version: "1.0.0" },
    },
};

interface JsonRpcResponse<T> {
    result?: T;
    error?: { code: number; message: string };
}

interface InitializeResult {
    capabilities: { extensions?: Record<string, object> };
}

interface SkillsListResult {
    skills: SkillEntry[];
}

interface ReadResourceResult {
    contents: { text: string }[];
}

function getMcpHeaders(token?: string, sessionId?: string) {
    return {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    };
}

/** Stateful sessions answer as an SSE stream, stateless requests as plain JSON. */
function parseJsonRpc<T>(response: LightMyRequestResponse): JsonRpcResponse<T> {
    const isEventStream = String(response.headers["content-type"]).includes("text/event-stream");
    if (!isEventStream) {
        return response.json();
    }

    const dataLine = response.body.split("\n").find((line) => line.startsWith("data: "));
    return JSON.parse(dataLine?.slice("data: ".length) ?? "{}");
}

/** Opens an MCP connection: a session in stateful mode, nothing to keep in stateless mode. */
async function connect(stateless: boolean) {
    const app = await createApp({} as GoCDClient, { stateless });
    apps.push(app);
    const initialized = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: getMcpHeaders("token-a"),
        payload: initializeBody,
    });
    const sessionId = initialized.headers["mcp-session-id"] as string | undefined;
    if (sessionId) {
        await app.inject({
            method: "POST",
            url: "/mcp",
            headers: getMcpHeaders("token-a", sessionId),
            payload: { jsonrpc: "2.0", method: "notifications/initialized" },
        });
    }

    const send = async (method: string, params: Record<string, string>, isAuthenticated = true) => {
        return app.inject({
            method: "POST",
            url: "/mcp",
            headers: getMcpHeaders(isAuthenticated ? "token-a" : undefined, sessionId),
            payload: { jsonrpc: "2.0", id: 2, method, params },
        });
    };

    return { initialized, send };
}

afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe.each([{ stateless: true }, { stateless: false }])("MCP skills (stateless: $stateless)", ({ stateless }) => {
    it("advertises the skills extension on initialize", async () => {
        const { initialized } = await connect(stateless);

        const { result } = parseJsonRpc<InitializeResult>(initialized);

        expect(result?.capabilities.extensions?.["io.modelcontextprotocol/skills"]).toEqual({});
    });

    it("lists the bundled skills", async () => {
        const { send } = await connect(stateless);

        const { result } = parseJsonRpc<SkillsListResult>(await send("skills/list", {}));

        expect(result?.skills.map(({ frontmatter }) => frontmatter.name)).toEqual([
            "gocd-safe-operations",
            "gocd-triage-failure",
        ]);
    });

    it("reads a SKILL.md whose digest matches the listing", async () => {
        const uri = "skill://gocd-triage-failure/SKILL.md";
        const { send } = await connect(stateless);

        const { result: listResult } = parseJsonRpc<SkillsListResult>(await send("skills/list", {}));
        const { result: readResult } = parseJsonRpc<ReadResourceResult>(await send("resources/read", { uri }));

        const entry = listResult?.skills.find((skill) => skill.uri === uri);
        const digest = `sha256:${createHash("sha256")
            .update(readResult?.contents[0].text ?? "")
            .digest("hex")}`;
        expect(digest).toBe(entry?.resources[0].digest);
    });

    it("rejects skills/list without a Bearer token", async () => {
        const { send } = await connect(stateless);

        const response = await send("skills/list", {}, false);

        expect(response.statusCode).toBe(401);
    });
});
