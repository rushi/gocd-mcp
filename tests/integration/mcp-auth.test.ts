import { afterEach, describe, expect, it } from "vitest";
import { FastifyInstance } from "fastify";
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

async function createTestApp() {
    const app = await createApp({} as GoCDClient);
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
});
