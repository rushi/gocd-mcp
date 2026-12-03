import Fastify from "fastify";
import compress from "@fastify/compress";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { castArray } from "lodash-es";
import { randomUUID } from "crypto";
import { GoCDClient } from "@/client/gocd-client.js";
import { createServer } from "@/server.js";
import { setCurrentToken } from "@/request-context.js";
import { debug } from "@/utils/debug.js";

export async function createApp(client: GoCDClient) {
    const mcpServer = createServer(client);
    const fastify = Fastify({ logger: false });
    const transports = new Map<string, StreamableHTTPServerTransport>();

    await fastify.register(compress, { encodings: ["gzip", "deflate"] });

    fastify.addHook("onSend", async (_request, reply) => {
        reply.removeHeader("X-Powered-By");
    });

    fastify.all("/mcp", async (request, reply) => {
        const authHeader = request.headers.authorization;
        const match = authHeader?.match(/^Bearer\s+(.+)$/i);
        const sessionId = request.headers["mcp-session-id"] as string | undefined;

        if (!match) {
            reply
                .code(401)
                .header("WWW-Authenticate", 'Bearer realm="gocd-mcp"')
                .send({
                    jsonrpc: "2.0",
                    error: { code: -32001, message: "Bearer token required" },
                    id: null,
                });
            return;
        }

        debug.http("MCP request received: %s %s (sessionId: %s)", request.method, request.url, sessionId ?? "none");
        setCurrentToken(match[1]);

        try {
            let transport = sessionId ? transports.get(sessionId) : undefined;

            if (!transport) {
                const isInitRequest = request.method === "POST" && castArray(request.body).some(isInitializeRequest);

                if (!isInitRequest && sessionId) {
                    debug.session("Session not found: %s - client should reinitialize", sessionId);
                    reply.code(404).send({
                        jsonrpc: "2.0",
                        error: { code: -32000, message: "Session not found. Please reinitialize." },
                        id: null,
                    });
                    return;
                }

                transport = new StreamableHTTPServerTransport({
                    sessionIdGenerator: () => randomUUID(),
                    onsessioninitialized: (id) => {
                        debug.session("Session initialized: %s", id);
                        console.error(`MCP session initialized: ${id}`);
                        transports.set(id, transport!);
                    },
                    onsessionclosed: (id) => {
                        debug.session("Session closed: %s", id);
                        console.error(`MCP session closed: ${id}`);
                        transports.delete(id);
                    },
                });

                await mcpServer.connect(transport);
                debug.session("New transport created and connected");
            }

            await transport.handleRequest(request.raw, reply.raw, request.body);
            debug.http("MCP request completed: %s %s", request.method, request.url);
        } finally {
            setCurrentToken(undefined);
        }
    });

    fastify.get("/health", async () => {
        return { status: "ok", service: "gocd-mcp" };
    });

    return fastify;
}
