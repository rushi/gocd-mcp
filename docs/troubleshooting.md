# Troubleshooting

## Server not initialized

The client has not established an MCP session.

1. Check that the server is running with `npm run dev`.
2. Disconnect and reconnect the MCP client.
3. Confirm the endpoint is `http://localhost:3000/mcp` or your deployed `/mcp` URL.
4. Include `Authorization: Bearer YOUR_GOCD_API_TOKEN`.

The Lambda target is stateless and does not create MCP sessions. Do not send a session ID to Lambda.

## Authentication failed

For an `UNAUTHORIZED` error:

1. Check that the GoCD API token is valid.
2. Check that the token has the required GoCD permissions.
3. Use the header format `Authorization: Bearer YOUR_GOCD_API_TOKEN`.
4. Generate a new token under GoCD User Menu > Personal Access Tokens if needed.

## Connection refused

1. Check the health endpoint with `curl http://localhost:3000/health`.
2. Check `MCP_HOST` and `MCP_PORT` in `.env`.
3. Check that the port is free.
4. For a remote server, check firewall and security-group rules.

## GoCD API errors

1. Check `GOCD_SERVER_URL` in `.env` or the deployment environment.
2. Check network access from the MCP server to GoCD.
3. Confirm GoCD is version 19.8.0 or later.
4. Check the pipeline, stage, and job names.
5. For TLS errors, see [Self-signed certificates](configuration.md#self-signed-certificates).

## Lambda returns 502 for a large response

Buffered Lambda responses are limited to 6 MB. `get_job_console` and `get_job_artifact` return full content, and JSON encoding can push a response over the limit.

1. Use a smaller artifact or `analyze_job_failures` for failure analysis with a capped console-log tail.
2. Use the Fastify deployment when you need full large logs or artifacts.
