import { afterEach, describe, expect, it, vi } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { BoundGoCDClient, GoCDClient } from "@/client/gocd-client.js";
import { createServer } from "@/server.js";

vi.mock("@/request-context.js", () => ({ getCurrentToken: () => "test-token" }));

const servers: Server[] = [];

function createTransport(): Transport {
    return { start: vi.fn(), send: vi.fn(), close: vi.fn() };
}

function createPendingClient() {
    let signal: AbortSignal | undefined;
    const listPipelines = vi.fn(
        () =>
            new Promise<never>((_resolve, reject) => {
                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
    );
    const withToken = vi.fn((_token: string, requestSignal?: AbortSignal) => {
        signal = requestSignal;
        return { listPipelines } as unknown as BoundGoCDClient;
    });
    const client = { withToken } as unknown as GoCDClient;
    const getSignal = () => signal;

    return { client, getSignal, listPipelines };
}

function sendToolCall(transport: Transport) {
    transport.onmessage?.({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_pipelines", arguments: {} },
    });
}

afterEach(async () => {
    await Promise.all(servers.map((server) => server.close()));
    servers.length = 0;
});

describe("MCP tool timeouts", () => {
    it("aborts the GoCD request when the MCP client cancels", async () => {
        const { client, getSignal } = createPendingClient();
        const server = createServer(client);
        const transport = createTransport();
        servers.push(server);
        await server.connect(transport);

        sendToolCall(transport);
        await vi.waitFor(() => expect(getSignal()).toBeDefined());
        transport.onmessage?.({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: 1, reason: "Client cancelled" },
        });

        await vi.waitFor(() => expect(getSignal()?.aborted).toBe(true));
    });

    it("aborts the GoCD request at the overall tool deadline", async () => {
        vi.useFakeTimers();
        try {
            const { client, getSignal } = createPendingClient();
            const server = createServer(client);
            const transport = createTransport();
            servers.push(server);
            await server.connect(transport);

            sendToolCall(transport);
            await vi.advanceTimersByTimeAsync(55_000);

            expect(getSignal()?.aborted).toBe(true);
            expect(transport.send).toHaveBeenCalledWith(
                expect.objectContaining({ id: 1, error: expect.objectContaining({ message: "Tool call timed out" }) }),
            );
        } finally {
            vi.useRealTimers();
        }
    });
});
