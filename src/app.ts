import Fastify, { FastifyReply, FastifyRequest } from "fastify";
import compress from "@fastify/compress";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { castArray } from "es-toolkit/compat";
import { randomUUID } from "crypto";
import { ServerResponse } from "node:http";
import { GoCDClient } from "@/client/gocd-client.js";
import { createServer } from "@/server.js";
import { loadSkillCatalog, SkillCatalog } from "@/skills/catalog.js";
import { runWithRequestToken } from "@/request-context.js";
import { debug } from "@/utils/debug.js";
import packageJson from "../package.json" with { type: "json" };

const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;

interface AppOptions {
    stateless?: boolean;
    sessionTtlMs?: number;
}

interface McpSession {
    server: Server;
    transport: StreamableHTTPServerTransport;
    activeRequests: number;
    timeout?: NodeJS.Timeout;
}

async function handleTransportRequest(
    transport: StreamableHTTPServerTransport,
    request: FastifyRequest,
    reply: FastifyReply,
) {
    await transport.handleRequest(request.raw, reply.raw, request.body);
    debug.http("MCP request completed: %s %s", request.method, request.url);
}

async function handleStatelessRequest(
    client: GoCDClient,
    skills: SkillCatalog,
    request: FastifyRequest,
    reply: FastifyReply,
) {
    if (request.method !== "POST") {
        reply
            .code(405)
            .header("Allow", "POST")
            .send({
                jsonrpc: "2.0",
                error: { code: -32000, message: "Method not allowed. Stateless MCP supports POST only." },
                id: null,
            });
        return;
    }

    const mcpServer = createServer(client, {}, skills);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });

    try {
        await mcpServer.connect(transport);
        await handleTransportRequest(transport, request, reply);
    } finally {
        await mcpServer.close();
    }
}

export async function createApp(client: GoCDClient, options: AppOptions = {}) {
    const { stateless = false, sessionTtlMs = DEFAULT_SESSION_TTL_MS } = options;
    const skills = await loadSkillCatalog();
    const fastify = Fastify({ logger: false });
    const sessions = new Map<string, McpSession>();

    await fastify.register(compress, { encodings: ["gzip", "deflate"] });

    const expireSession = async (id: string) => {
        const session = sessions.get(id);
        if (!session) {
            return;
        }

        sessions.delete(id);
        clearTimeout(session.timeout);
        await session.server.close();
    };
    const scheduleExpiration = (id: string) => {
        const session = sessions.get(id);
        if (!session) {
            return;
        }

        if (session.activeRequests > 0) {
            return;
        }

        clearTimeout(session.timeout);
        session.timeout = setTimeout(() => {
            void expireSession(id).catch((error) => console.error("Failed to expire MCP session:", error));
        }, sessionTtlMs);
        session.timeout.unref();
    };
    const beginSessionActivity = (session: McpSession) => {
        session.activeRequests++;
        clearTimeout(session.timeout);
    };
    const endSessionActivity = (id: string, session: McpSession) => {
        session.activeRequests--;
        scheduleExpiration(id);
    };
    const trackSessionRequest = (id: string, session: McpSession, method: string, response: ServerResponse) => {
        beginSessionActivity(session);
        let isComplete = false;
        const complete = () => {
            if (isComplete) {
                return;
            }

            isComplete = true;
            endSessionActivity(id, session);
            response.removeListener("finish", complete);
            response.removeListener("close", complete);
        };
        if (method === "GET") {
            response.once("finish", complete);
            response.once("close", complete);
        }

        return complete;
    };

    const handleSessionRequest = async (
        request: FastifyRequest,
        reply: FastifyReply,
        sessionId: string | undefined,
    ) => {
        let completeRequest: (() => void) | undefined;
        let transport: StreamableHTTPServerTransport | undefined;
        const scheduleInitialExpiration = () => {
            if (!sessionId && transport?.sessionId) {
                scheduleExpiration(transport.sessionId);
            }
        };
        reply.raw.once("finish", scheduleInitialExpiration);
        reply.raw.once("close", scheduleInitialExpiration);
        try {
            const session = sessionId ? sessions.get(sessionId) : undefined;
            transport = session?.transport;
            if (sessionId && session) {
                completeRequest = trackSessionRequest(sessionId, session, request.method, reply.raw);
            }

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

                let sessionIdForServer: string | undefined;
                let sessionForServer: McpSession | undefined;
                const lifecycle = {
                    onToolStart: () => {
                        if (!sessionForServer) {
                            return;
                        }

                        beginSessionActivity(sessionForServer);
                    },
                    onToolEnd: () => {
                        if (!sessionForServer || !sessionIdForServer) {
                            return;
                        }

                        endSessionActivity(sessionIdForServer, sessionForServer);
                    },
                };
                const mcpServer = createServer(client, lifecycle, skills);
                const newTransport = new StreamableHTTPServerTransport({
                    sessionIdGenerator: () => randomUUID(),
                    onsessioninitialized: (id) => {
                        debug.session("Session initialized: %s", id);
                        console.error(`MCP session initialized: ${id}`);
                        const session = { server: mcpServer, transport: newTransport, activeRequests: 0 };
                        sessionIdForServer = id;
                        sessionForServer = session;
                        sessions.set(id, session);
                    },
                    onsessionclosed: async (id) => {
                        debug.session("Session closed: %s", id);
                        console.error(`MCP session closed: ${id}`);
                        await expireSession(id);
                    },
                });
                transport = newTransport;

                await mcpServer.connect(newTransport);
                debug.session("New transport created and connected");
            }

            await handleTransportRequest(transport, request, reply);
        } catch (error) {
            completeRequest?.();
            throw error;
        } finally {
            if (request.method !== "GET") {
                completeRequest?.();
            }
        }
    };

    fastify.addHook("onSend", async (_request, reply) => {
        reply.removeHeader("X-Powered-By");
    });

    fastify.all("/mcp", async (request, reply) => {
        const authHeader = request.headers.authorization;
        const token = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1];
        const sessionId = request.headers["mcp-session-id"] as string | undefined;

        if (!token) {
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
        return runWithRequestToken(token, async () => {
            if (stateless) {
                await handleStatelessRequest(client, skills, request, reply);
                return;
            }

            await handleSessionRequest(request, reply, sessionId);
        });
    });

    fastify.addHook("onClose", () => Promise.all([...sessions.keys()].map(expireSession)));

    fastify.get("/health", () => ({ status: "ok", service: "gocd-mcp", version: packageJson.version }));

    return fastify;
}
