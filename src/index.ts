#!/usr/bin/env node

import { loadConfig } from "@/config.js";
import { GoCDClient } from "@/client/gocd-client.js";
import { createApp } from "@/app.js";
import { debug } from "@/utils/debug.js";

async function main(): Promise<void> {
    debug.server("Starting GoCD MCP server");
    const config = loadConfig();
    debug.server("Config loaded: %O", { host: config.mcp.host, port: config.mcp.port, gocdUrl: config.gocd.serverUrl });

    const client = new GoCDClient(config.gocd);
    debug.client("GoCD client initialized for %s", config.gocd.serverUrl);

    const fastify = await createApp(client);
    debug.server("MCP server initialized (stateful mode with per-session transports)");

    const closeGracefully = async (signal: string) => {
        debug.server("Received %s signal, initiating graceful shutdown", signal);
        console.error(`${signal} received, shutting down gracefully`);
        await fastify.close();
        debug.server("Server closed");
        console.error("Server closed");
        process.exit(0);
    };

    process.on("SIGTERM", () => closeGracefully("SIGTERM"));
    process.on("SIGINT", () => closeGracefully("SIGINT"));

    try {
        await fastify.listen({ port: config.mcp.port, host: config.mcp.host });

        console.error(`GoCD MCP server listening on http://${config.mcp.host}:${config.mcp.port}`);
        console.error(`MCP endpoint: http://${config.mcp.host}:${config.mcp.port}/mcp`);
        console.error(`Health check: http://${config.mcp.host}:${config.mcp.port}/health`);
    } catch (err) {
        fastify.log.error(err);
        process.exit(1);
    }
}

main().catch((error) => {
    console.error("Fatal error:", error);
    process.exit(1);
});
