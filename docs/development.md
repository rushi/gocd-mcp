# Development

## Commands

| Command           | Purpose                               |
| ----------------- | ------------------------------------- |
| `npm run dev`     | Start the server with tsx and `.env`. |
| `npm test`        | Run the Vitest suite.                 |
| `npm run build`   | Compile TypeScript to `dist/`.        |
| `npm run format`  | Format source files with Prettier.    |
| `npm run inspect` | Open the MCP inspector.               |

The default server address is `http://0.0.0.0:3000`.

## MCP Inspector

1. Start the server with `npm run dev`.
2. Open the inspector with `npm run inspect`.
3. Connect to `http://localhost:3000/mcp`.
4. Add `Authorization: Bearer YOUR_GOCD_API_TOKEN`.

See [Debug logging](configuration.md#debug-logging) for namespace options.

## GoCD API compatibility

The server supports GoCD 19.8.0 and later through the [GoCD REST API](https://api.gocd.org/current/).

| API version | Endpoints                                     |
| ----------- | --------------------------------------------- |
| v1          | Pipeline status, history, instances, and jobs |
| v2          | Stage triggering                              |
| v3          | Stage instances and cancellation              |
| v4          | Dashboard and pipeline groups                 |
