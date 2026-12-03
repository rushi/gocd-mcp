# Deployment

## Docker

1. Create `.env` using [Configuration](configuration.md).
2. Build the image with the latest Node 24 base available from Docker Hub.

    ```bash
    docker build --pull -t gocd-mcp .
    ```

3. Run the container.

    ```bash
    docker run -d --name gocd-mcp --env-file=.env -p 3000:3000 gocd-mcp
    ```

4. Verify the server.

    ```bash
    curl http://localhost:3000/health
    ```

To enable debug logging:

```bash
docker run -d --name gocd-mcp -e DEBUG=gocd-mcp:* --env-file=.env -p 3000:3000 gocd-mcp
```

To mount a private CA certificate, see [Self-signed certificates](configuration.md#self-signed-certificates).

## AWS Lambda

Build the Lambda target from the same Dockerfile:

```bash
docker build --pull --provenance=false --sbom=false --target lambda --platform linux/amd64 -t gocd-mcp-lambda .
```

The Lambda handler returns stateless JSON responses and creates no MCP sessions. See the [Lambda deployment guide](lambda-deployment.md) for ECR, Function URLs, environment variables, CA certificates, VPC connectivity, and security updates.
