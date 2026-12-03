import { afterEach, describe, expect, it } from "vitest";
import { FastifyInstance } from "fastify";
import nock from "nock";
import { GoCDClient } from "@/client/gocd-client.js";
import { createApp } from "@/app.js";

const apps: FastifyInstance[] = [];
const initializeBody = {
    id: 1,
    jsonrpc: "2.0",
    method: "initialize",
    params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "auth-test", version: "1.0.0" },
    },
};

async function createTestApp(client: GoCDClient = {} as GoCDClient) {
    const app = await createApp(client);
    apps.push(app);

    return app;
}

function getMcpHeaders(token?: string) {
    return {
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
}

afterEach(async () => {
    await Promise.all(apps.map((app) => app.close()));
    apps.length = 0;
});

describe("MCP Bearer authentication", () => {
    it.each(["POST", "GET", "DELETE"] as const)("rejects %s /mcp without a token", async (method) => {
        const app = await createTestApp();

        const response = await app.inject({ method, url: "/mcp", headers: getMcpHeaders() });

        expect(response.statusCode).toBe(401);
        expect(response.headers["www-authenticate"]).toContain("Bearer");
    });

    it("keeps the health endpoint public", async () => {
        const app = await createTestApp();

        const response = await app.inject({ method: "GET", url: "/health" });

        expect(response.statusCode).toBe(200);
    });

    it("rejects tools/list without a token after an authenticated initialization", async () => {
        const app = await createTestApp();
        const initialized = await app.inject({
            method: "POST",
            url: "/mcp",
            headers: { ...getMcpHeaders("test-token"), "content-type": "application/json" },
            payload: initializeBody,
        });
        const sessionId = initialized.headers["mcp-session-id"];

        const response = await app.inject({
            method: "POST",
            url: "/mcp",
            headers: { ...getMcpHeaders(), "content-type": "application/json", "mcp-session-id": sessionId },
            payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        });

        expect(initialized.statusCode).toBe(200);
        expect(sessionId).toBeDefined();
        expect(response.statusCode).toBe(401);
    });

    it("keeps tokens isolated across concurrent tool calls", async () => {
        const client = new GoCDClient({ serverUrl: "https://gocd.example.com", rejectUnauthorized: true });
        const app = await createTestApp(client);
        const initialized = await app.inject({
            method: "POST",
            url: "/mcp",
            headers: { ...getMcpHeaders("token-a"), "content-type": "application/json" },
            payload: initializeBody,
        });
        const sessionId = initialized.headers["mcp-session-id"];
        await app.inject({
            method: "POST",
            url: "/mcp",
            headers: { ...getMcpHeaders("token-a"), "content-type": "application/json", "mcp-session-id": sessionId },
            payload: { jsonrpc: "2.0", method: "notifications/initialized" },
        });
        const scopeA = nock("https://gocd.example.com")
            .get("/go/api/dashboard")
            .matchHeader("authorization", "Bearer token-a")
            .delay(20)
            .reply(200, { pipeline_groups: [] });
        const scopeB = nock("https://gocd.example.com")
            .get("/go/api/dashboard")
            .matchHeader("authorization", "Bearer token-b")
            .delay(20)
            .reply(200, { pipeline_groups: [] });
        const call = (id: number, token: string) => {
            return app.inject({
                method: "POST",
                url: "/mcp",
                headers: { ...getMcpHeaders(token), "content-type": "application/json", "mcp-session-id": sessionId },
                payload: {
                    jsonrpc: "2.0",
                    id,
                    method: "tools/call",
                    params: { name: "list_pipelines", arguments: {} },
                },
            });
        };

        const [responseA, responseB] = await Promise.all([call(2, "token-a"), call(3, "token-b")]);

        expect(responseA.statusCode).toBe(200);
        expect(responseB.statusCode).toBe(200);
        expect(scopeA.isDone()).toBe(true);
        expect(scopeB.isDone()).toBe(true);
    });
});
