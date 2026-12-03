# Deploy GoCD MCP to AWS Lambda

The Lambda target runs the existing Fastify app through `@fastify/aws-lambda`. Each request creates its own MCP server and transport, returns JSON, and closes both before the invocation completes. The server does not create MCP sessions or store GoCD tokens.

## Build and deploy

1. Build the image for the function's architecture. Use `--pull` to fetch the latest patched Node 24 base images.

    ```bash
    docker build --pull --provenance=false --sbom=false --target lambda --platform linux/amd64 -t gocd-mcp-lambda .
    ```

    `--provenance=false --sbom=false` stops buildx from attaching attestation manifests. Lambda rejects an image index that carries them with `The image manifest, config or layer media type ... is not supported`.

    Use `linux/arm64` instead of `linux/amd64` for an ARM function.

2. Create an ECR repository once, authenticate Docker, and push the image.

    ```bash
    export AWS_REGION=us-east-1
    export AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
    aws ecr create-repository --repository-name gocd-mcp --region "$AWS_REGION"
    aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"
    docker tag gocd-mcp-lambda:latest "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/gocd-mcp:latest"
    docker push "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/gocd-mcp:latest"
    ```

3. Create the execution role once. Lambda assumes it to run the function, and `AWSLambdaBasicExecutionRole` lets it write CloudWatch logs. To reuse an existing role, skip this and pass its ARN to `--role` below.

    ```bash
    aws iam create-role \
      --role-name gocd-mcp-lambda \
      --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'

    aws iam attach-role-policy \
      --role-name gocd-mcp-lambda \
      --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
    ```

    A new role can take a few seconds to become assumable. If the next command fails with `The role defined for the function cannot be assumed by Lambda`, wait and rerun it.

4. Create a container-image function. Set the timeout to at least 60 seconds so the server's 55-second tool timeout can finish first.

    ```bash
    aws lambda create-function \
      --function-name gocd-mcp \
      --package-type Image \
      --code "ImageUri=$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/gocd-mcp:latest" \
      --role "arn:aws:iam::$AWS_ACCOUNT_ID:role/gocd-mcp-lambda" \
      --environment "Variables={GOCD_SERVER_URL=https://gocd.example.com}" \
      --architectures x86_64 \
      --timeout 60 \
      --memory-size 256
    aws lambda wait function-active-v2 --function-name gocd-mcp
    ```

    The function stays `Pending` while Lambda prepares the image and rejects changes until it is `Active`. The waiter blocks until then.

    For ARM, build `linux/arm64` and set `--architectures arm64` in the create command.

5. Create a buffered Function URL. Response streaming is not supported by this deployment.

    ```bash
    aws lambda create-function-url-config \
      --function-name gocd-mcp \
      --auth-type NONE \
      --invoke-mode BUFFERED
    ```

    `NONE` makes the URL public. The app still requires every `/mcp` request to supply `Authorization: Bearer YOUR_GOCD_API_TOKEN`. Add both public Function URL permissions when using this mode:

    ```bash
    aws lambda add-permission \
      --function-name gocd-mcp \
      --statement-id public-function-url \
      --action lambda:InvokeFunctionUrl \
      --principal '*' \
      --function-url-auth-type NONE

    aws lambda add-permission \
      --function-name gocd-mcp \
      --statement-id public-function-url-invoke \
      --action lambda:InvokeFunction \
      --principal '*' \
      --invoked-via-function-url
    ```

    Do not configure a shared GoCD token on the function.

    Buffered Lambda responses are limited to 6 MB. `get_job_console` and `get_job_artifact` return full content without a cap. Large logs or artifacts can exceed the limit and produce a 502 response. Use the Fastify deployment for large responses, or use `analyze_job_failures` for failure analysis with a capped console-log tail.

6. Read the Function URL and verify health and MCP initialization.

    ```bash
    export FUNCTION_URL=$(aws lambda get-function-url-config --function-name gocd-mcp --query FunctionUrl --output text)
    curl "${FUNCTION_URL}health"
    curl "${FUNCTION_URL}mcp" \
      -H 'Accept: application/json, text/event-stream' \
      -H 'Content-Type: application/json' \
      -H 'Authorization: Bearer YOUR_GOCD_API_TOKEN' \
      --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"lambda-check","version":"1.0.0"}}}'
    ```

    The health response is `{"status":"ok","service":"gocd-mcp","version":"X.Y.Z"}`, where `version` comes from `package.json`. The initialize response contains `result.protocolVersion` and no `mcp-session-id` header.

## Redeploy an updated version

The function stores the image digest that `latest` pointed to when it was created or last updated. Pushing a new `latest` changes nothing until `update-function-code` runs.

1. Build with the same flags and platform as the first deploy. A function created with `--architectures arm64` needs `linux/arm64`.

    ```bash
    docker build --pull --provenance=false --sbom=false --target lambda --platform linux/amd64 -t gocd-mcp-lambda .
    ```

2. Log in to ECR again, since the login lasts 12 hours, then push.

    ```bash
    export AWS_REGION=us-east-1
    export AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
    aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"
    docker tag gocd-mcp-lambda:latest "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/gocd-mcp:latest"
    docker push "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/gocd-mcp:latest"
    ```

3. Point the function at the new image and wait for the update to finish.

    ```bash
    aws lambda update-function-code \
      --function-name gocd-mcp \
      --image-uri "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/gocd-mcp:latest"
    aws lambda wait function-updated-v2 --function-name gocd-mcp
    ```

4. Confirm the new version is live. `version` in the health response matches `package.json` of the build.

    ```bash
    export FUNCTION_URL=$(aws lambda get-function-url-config --function-name gocd-mcp --query FunctionUrl --output text)
    curl "${FUNCTION_URL}health"
    ```

The Function URL, its permissions, the role, and the environment variables stay as they are. Change environment variables with `aws lambda update-function-configuration --function-name gocd-mcp --environment "Variables={...}"`, which replaces the whole set. With a derived CA-certificate image, rebuild the derived image after pushing the base image and pass its URI to `update-function-code`.

To roll back, pass an earlier image by digest: `--image-uri "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/gocd-mcp@sha256:..."`. `aws ecr list-images --repository-name gocd-mcp` lists the digests.

## Configuration

| Variable                   | Lambda behavior                                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `GOCD_SERVER_URL`          | Required GoCD base URL, for example `https://gocd.example.com:8154`.                                                    |
| `GOCD_CA_CERT`             | Optional path to a PEM trust anchor inside the Lambda filesystem.                                                       |
| `GOCD_REJECT_UNAUTHORIZED` | Defaults to `true`. Set to `false` only when you accept unverified GoCD TLS certificates and the token-disclosure risk. |
| `LOG_LEVEL`                | Optional Pino level for GoCD client logs. Defaults to `info`; set `debug` for request and response entries.             |
| `DEBUG`                    | Optional comma-separated `gocd-mcp:*` debug namespaces. Logs go to CloudWatch through stderr.                           |
| `MCP_HOST`                 | Unused. Lambda invokes the handler without opening a listening socket.                                                  |
| `MCP_PORT`                 | Unused. Lambda invokes the handler without opening a listening socket.                                                  |

A Lambda Function URL avoids API Gateway's integration limit. An API Gateway HTTP API times out after 30 seconds, while this server's tool calls can run for 55 seconds.

## CA certificates

`GOCD_CA_CERT` contains a file path, not PEM contents. Keep TLS verification enabled and provide the private root or required certificate bundle.

For a derived image, copy the certificate into the image and reference its path:

```dockerfile
FROM 123456789012.dkr.ecr.us-east-1.amazonaws.com/gocd-mcp:latest
COPY homelab-ca.pem /var/task/certs/homelab-ca.pem
ENV GOCD_CA_CERT=/var/task/certs/homelab-ca.pem
```

Build and push the derived image, then update the function's image URI. You can also mount EFS through an access point and set a path such as `/mnt/efs/certs/homelab-ca.pem`. Lambda container functions cannot attach Lambda layers.

`GOCD_REJECT_UNAUTHORIZED=false` disables certificate verification. Anyone able to intercept the connection can then read GoCD API tokens, so use it only on a network you control.

## Private GoCD connectivity

A function outside a VPC can reach a publicly routable GoCD endpoint. For private GoCD:

1. Attach the function to private subnets in the VPC that can route to GoCD.
2. Ensure the VPC resolves the GoCD hostname through a private hosted zone or your DNS configuration.
3. Allow the Lambda security group to connect to the GoCD port, commonly 443 or 8154.
4. Allow inbound GoCD connections from the Lambda security group on that port.
5. Add NAT only when the function also needs public internet access. Private GoCD routes do not need NAT.

Function URL requests reach the Lambda service directly. Do not add inbound rules to the Lambda security group for Function URL clients.

## Node 24 security updates

The Dockerfile uses the rolling `node:24-slim` builder and `public.ecr.aws/lambda/nodejs:24` runtime tags. They resolve to the latest Node 24 patch published by each image provider when Docker pulls them. The AWS managed runtime can lag the upstream Node.js patch release. `--pull` prevents stale local base layers from selecting an older published image. Redeploy regularly (see [Redeploy an updated version](#redeploy-an-updated-version)) to pick up later security fixes.
