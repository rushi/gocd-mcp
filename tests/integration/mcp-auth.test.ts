import { afterEach, describe, expect, it, vi } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ServerResponse } from "node:http";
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

async function createTestApp(client: GoCDClient = {} as GoCDClient, sessionTtlMs?: number) {
    const app = await createApp(client, sessionTtlMs);
    apps.push(app);

    return app;
}

function getMcpHeaders(token?: string) {
    return {
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
}

function initializeSession(app: FastifyInstance, token: string) {
    return app.inject({
        method: "POST",
        url: "/mcp",
        headers: { ...getMcpHeaders(token), "content-type": "application/json" },
        payload: initializeBody,
    });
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
        const initialized = await initializeSession(app, "test-token");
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
        const initialized = await initializeSession(app, "token-a");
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

    it("supports independent MCP sessions", async () => {
        const app = await createTestApp();
        const [first, second] = await Promise.all([
            initializeSession(app, "token-a"),
            initializeSession(app, "token-b"),
        ]);

        expect(first.statusCode).toBe(200);
        expect(second.statusCode).toBe(200);
        expect(first.headers["mcp-session-id"]).toBeDefined();
        expect(second.headers["mcp-session-id"]).toBeDefined();
        expect(first.headers["mcp-session-id"]).not.toBe(second.headers["mcp-session-id"]);
    });

    it("expires an idle MCP session", async () => {
        const app = await createTestApp({} as GoCDClient, 25);
        const initialized = await initializeSession(app, "token-a");
        const sessionId = initialized.headers["mcp-session-id"];

        await new Promise((resolve) => setTimeout(resolve, 60));
        const response = await app.inject({
            method: "POST",
            url: "/mcp",
            headers: { ...getMcpHeaders("token-a"), "content-type": "application/json", "mcp-session-id": sessionId },
            payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        });

        expect(response.statusCode).toBe(404);
    });

    it("does not expire a session during an active tool call", async () => {
        const client = new GoCDClient({ serverUrl: "https://gocd.example.com", rejectUnauthorized: true });
        const app = await createTestApp(client, 25);
        const initialized = await initializeSession(app, "token-a");
        const sessionId = initialized.headers["mcp-session-id"];
        const scope = nock("https://gocd.example.com")
            .get("/go/api/dashboard")
            .matchHeader("authorization", "Bearer token-a")
            .delay(60)
            .reply(200, { pipeline_groups: [] });

        const response = await app.inject({
            method: "POST",
            url: "/mcp",
            headers: { ...getMcpHeaders("token-a"), "content-type": "application/json", "mcp-session-id": sessionId },
            payload: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_pipelines", arguments: {} } },
        });

        expect(response.statusCode).toBe(200);
        expect(response.body).toContain('"result"');
        expect(scope.isDone()).toBe(true);
    });

    it("does not expire on client disconnect while the tool call is running", async () => {
        const client = new GoCDClient({ serverUrl: "https://gocd.example.com", rejectUnauthorized: true });
        const app = await createTestApp(client, 100);
        let toolResponse: ServerResponse | undefined;
        app.addHook("preHandler", async (request, reply) => {
            if ((request.body as { method?: string })?.method === "tools/call") {
                toolResponse = reply.raw;
            }
        });
        const initialized = await initializeSession(app, "token-a");
        const sessionId = initialized.headers["mcp-session-id"];
        const scope = nock("https://gocd.example.com")
            .get("/go/api/dashboard")
            .matchHeader("authorization", "Bearer token-a")
            .delay(60)
            .reply(200, { pipeline_groups: [] });
        const close = vi.spyOn(Server.prototype, "close");

        try {
            const request = app
                .inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        ...getMcpHeaders("token-a"),
                        "content-type": "application/json",
                        "mcp-session-id": sessionId,
                    },
                    payload: {
                        jsonrpc: "2.0",
                        id: 2,
                        method: "tools/call",
                        params: { name: "list_pipelines", arguments: {} },
                    },
                })
                .catch((error) => error);
            await vi.waitFor(() => expect(toolResponse).toBeDefined());
            await new Promise((resolve) => setTimeout(resolve, 10));
            toolResponse.emit("close");
            await new Promise((resolve) => setTimeout(resolve, 40));

            expect(close).not.toHaveBeenCalled();
            await request;
            expect(scope.isDone()).toBe(true);
        } finally {
            close.mockRestore();
        }
    });

    it("closes the per-session server when the client deletes the session", async () => {
        const app = await createTestApp();
        const initialized = await initializeSession(app, "token-a");
        const sessionId = initialized.headers["mcp-session-id"];
        const close = vi.spyOn(Server.prototype, "close");

        try {
            const response = await app.inject({
                method: "DELETE",
                url: "/mcp",
                headers: { ...getMcpHeaders("token-a"), "mcp-session-id": sessionId },
            });

            expect(response.statusCode).toBe(200);
            expect(close).toHaveBeenCalledTimes(1);
        } finally {
            close.mockRestore();
        }
    });
});
