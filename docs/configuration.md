# Configuration

Create a `.env` file in the project root or set these variables in your deployment environment.

| Variable                   | Default   | Description                                                                 |
| -------------------------- | --------- | --------------------------------------------------------------------------- |
| `GOCD_SERVER_URL`          | None      | Required GoCD server URL, including a non-standard port.                    |
| `MCP_HOST`                 | `0.0.0.0` | Host for the Fastify server. Lambda does not use this value.                |
| `MCP_PORT`                 | `3000`    | Port for the Fastify server. Lambda does not open a listening socket.       |
| `GOCD_CA_CERT`             | None      | Path to a PEM trust anchor for the GoCD server certificate.                 |
| `GOCD_REJECT_UNAUTHORIZED` | `true`    | Set to `false` to disable GoCD TLS certificate verification.                |
| `DEBUG`                    | None      | Comma-separated debug namespaces, such as `gocd-mcp:tools,gocd-mcp:client`. |

```env
GOCD_SERVER_URL=https://your-gocd-server.com
MCP_HOST=0.0.0.0
MCP_PORT=3000
```

Each user provides a GoCD API token when connecting. The server holds no shared token.

## Self-signed certificates

A self-signed or private-CA GoCD certificate can fail with `unable to verify the first certificate` or `self-signed certificate in certificate chain`.

For a self-signed server certificate, set `GOCD_CA_CERT` to that certificate. For a private CA, use the private root or a PEM bundle containing the root and required intermediates.

```env
GOCD_CA_CERT=/etc/ssl/certs/homelab-ca.pem
```

For Docker, mount the certificate and use its container path:

```bash
docker run -d --name gocd-mcp --env-file=.env -v /etc/ssl/certs/homelab-ca.pem:/certs/ca.pem:ro -e GOCD_CA_CERT=/certs/ca.pem -p 3000:3000 gocd-mcp
```

For Lambda, see [CA certificates](lambda-deployment.md#ca-certificates).

`GOCD_REJECT_UNAUTHORIZED=false` disables verification and logs a startup warning. Anyone able to intercept the connection can impersonate GoCD and read API tokens. Use this setting only on a network you control.

## Debug logging

Enable all debug logs:

```bash
DEBUG=gocd-mcp:* LOG_LEVEL=debug npm run dev
```

`DEBUG` controls the `gocd-mcp:*` namespaces. The GoCD client logs through Pino at `LOG_LEVEL`, which defaults to `info`, so its request, response, and dashboard entries appear only with `LOG_LEVEL=debug`.

Enable selected namespaces:

```bash
DEBUG=gocd-mcp:tools,gocd-mcp:client npm run dev
```

| Namespace          | Events                  |
| ------------------ | ----------------------- |
| `gocd-mcp:server`  | Startup and shutdown    |
| `gocd-mcp:http`    | MCP HTTP requests       |
| `gocd-mcp:session` | Session lifecycle       |
| `gocd-mcp:tools`   | Tool calls and dispatch |
| `gocd-mcp:client`  | GoCD API requests       |
