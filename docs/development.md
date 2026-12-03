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

The server supports GoCD 19.8.0 and later through the [GoCD REST API](https://api.gocd.org/current/). Tools on a newer API version need a newer server; an older one answers 404 for them.

| API version | Endpoints                                                        | Minimum GoCD                       |
| ----------- | ---------------------------------------------------------------- | ---------------------------------- |
| v1          | Pipeline status, history, instances, pause, trigger; jobs        | 19.8.0                             |
| v1          | Agent job run history                                            | 19.12.0                            |
| v1          | Pipeline groups, artifact stores                                 | 19.8.0                             |
| v1          | Artifact config                                                  | 19.11.0                            |
| v2          | Stage triggering                                                 | 20.1.0                             |
| v2          | Compare pipeline instances                                       | 20.2.0                             |
| v2          | Materials and material modifications                             | 19.10.0                            |
| v3          | Stage instances, history, cancellation, run failed/selected jobs | 20.9.0                             |
| v4          | Dashboard                                                        | 19.8.0                             |
| v7          | Agents                                                           | Not documented, verified on 25.1.0 |
| v11         | Pipeline config                                                  | 20.8.0                             |
