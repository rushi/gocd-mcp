# Client setup

Connect your MCP client to the server's `/mcp` endpoint. Authenticate with your personal GoCD API token as a Bearer token.

Generate a token in GoCD under User Menu > Personal Access Tokens. See [GoCD access tokens](https://docs.gocd.org/current/configuration/access_tokens.html).

## Claude Code

```bash
claude mcp add --transport http gocd-mcp https://api.example.com/mcp --header "Authorization: Bearer YOUR_GOCD_API_TOKEN"
```

Replace `https://api.example.com` with your server URL. For local development, use `http://localhost:3000/mcp`.

## Codex

Export the token before starting Codex, then add the server:

```bash
export GOCD_API_TOKEN=YOUR_GOCD_API_TOKEN
codex mcp add gocd-mcp --url https://api.example.com/mcp --bearer-token-env-var GOCD_API_TOKEN
```

Codex reads the Bearer token from `GOCD_API_TOKEN`, so the token stays out of `config.toml`. Replace the URL with your server URL. For local development, use `http://localhost:3000/mcp`.

Verify the configuration:

```bash
codex mcp list
```

## GitHub Copilot in VS Code

1. Open VS Code Settings (JSON).
2. Add the MCP server configuration.

```json
{
    "github.copilot.chat.mcp.servers": {
        "gocd": {
            "url": "https://your-mcp-server-domain.com/mcp",
            "headers": {
                "Authorization": "Bearer YOUR_GOCD_API_TOKEN"
            }
        }
    }
}
```

Replace the URL and token with your values. For local development, use `http://localhost:3000/mcp`.
