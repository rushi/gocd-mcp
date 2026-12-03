import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APIGatewayProxyEventV2, Context } from "aws-lambda";
import nock from "nock";

const initializeBody = {
    id: 1,
    jsonrpc: "2.0",
    method: "initialize",
    params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "lambda-test", version: "1.0.0" },
    },
};
const lambdaContext: Context = {
    callbackWaitsForEmptyEventLoop: true,
    functionName: "gocd-mcp-test",
    functionVersion: "$LATEST",
    invokedFunctionArn: "arn:aws:lambda:us-east-1:123456789012:function:gocd-mcp-test",
    memoryLimitInMB: "256",
    awsRequestId: "lambda-request-id",
    logGroupName: "/aws/lambda/gocd-mcp-test",
    logStreamName: "test-stream",
    getRemainingTimeInMillis: () => 60_000,
    done: () => undefined,
    fail: () => undefined,
    succeed: () => undefined,
};
const originalGoCDServerUrl = process.env.GOCD_SERVER_URL;

interface LambdaEventOptions {
    body?: object;
    method?: string;
    path?: string;
    token?: string;
}

function createLambdaEvent({ body, method = "POST", path = "/mcp", token }: LambdaEventOptions = {}) {
    return {
        version: "2.0",
        routeKey: "$default",
        rawPath: path,
        rawQueryString: "",
        headers: {
            accept: "application/json, text/event-stream",
            ...(body ? { "content-type": "application/json" } : {}),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        requestContext: {
            accountId: "123456789012",
            apiId: "test-api",
            domainName: "test.execute-api.us-east-1.amazonaws.com",
            domainPrefix: "test",
            http: { method, path, protocol: "HTTP/1.1", sourceIp: "127.0.0.1", userAgent: "vitest" },
            requestId: "api-request-id",
            routeKey: "$default",
            stage: "$default",
            time: "03/Dec/2026:14:00:00 +0530",
            timeEpoch: 0,
        },
        body: body ? JSON.stringify(body) : undefined,
        isBase64Encoded: false,
    } satisfies APIGatewayProxyEventV2;
}

async function invokeLambda(options: LambdaEventOptions = {}) {
    const { handler } = await import("@/lambda.js");
    return handler(createLambdaEvent(options), lambdaContext);
}

async function expectTokenRequired() {
    const response = await invokeLambda({
        body: { jsonrpc: "2.0", id: 99, method: "tools/list", params: {} },
    });

    expect(response.statusCode).toBe(401);
}

function parseResponseJson(response: { body: string }) {
    return JSON.parse(response.body);
}

beforeAll(() => {
    process.env.GOCD_SERVER_URL = "https://gocd.example.com";
});

afterAll(() => {
    if (originalGoCDServerUrl) {
        process.env.GOCD_SERVER_URL = originalGoCDServerUrl;
    } else {
        delete process.env.GOCD_SERVER_URL;
    }
});

describe("AWS Lambda MCP handler", () => {
    it("initializes without creating an MCP session", async () => {
        const response = await invokeLambda({ body: initializeBody, token: "lambda-token" });
        const body = parseResponseJson(response);

        expect(response.statusCode).toBe(200);
        expect(response.headers["mcp-session-id"]).toBeUndefined();
        expect(body.result.protocolVersion).toBe("2025-03-26");
        await expectTokenRequired();
    });

    it("lists tools without an initialization request or session header", async () => {
        const response = await invokeLambda({
            body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
            token: "lambda-token",
        });
        const body = parseResponseJson(response);

        expect(response.statusCode).toBe(200);
        expect(response.headers["mcp-session-id"]).toBeUndefined();
        expect(body.result.tools.length).toBeGreaterThan(0);
    });

    it("calls tools with the invocation's Bearer token", async () => {
        const scope = nock("https://gocd.example.com")
            .get("/go/api/dashboard")
            .matchHeader("authorization", "Bearer lambda-token")
            .reply(200, { pipeline_groups: [] });

        const response = await invokeLambda({
            body: {
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: { name: "list_pipelines", arguments: {} },
            },
            token: "lambda-token",
        });
        const body = parseResponseJson(response);
        const pipelines = JSON.parse(body.result.content[0].text);

        expect(response.statusCode).toBe(200);
        expect(pipelines).toEqual([]);
        expect(scope.isDone()).toBe(true);
        await expectTokenRequired();
    });

    it("rejects MCP requests without a Bearer token", async () => {
        const response = await invokeLambda({ body: initializeBody });

        expect(response.statusCode).toBe(401);
        expect(response.headers["www-authenticate"]).toContain("Bearer");
    });

    it("keeps the health endpoint public", async () => {
        const response = await invokeLambda({ method: "GET", path: "/health" });

        expect(response.statusCode).toBe(200);
        expect(parseResponseJson(response)).toEqual({ status: "ok", service: "gocd-mcp" });
    });

    it.each(["GET", "DELETE"] as const)("rejects %s MCP requests without streaming", async (method) => {
        const response = await invokeLambda({ method, token: "lambda-token" });

        expect(response.statusCode).toBe(405);
        expect(response.headers.allow).toBe("POST");
    });

    it("isolates tokens across concurrent invocations", async () => {
        const scopeA = nock("https://gocd.example.com")
            .get("/go/api/dashboard")
            .matchHeader("authorization", "Bearer token-a")
            .delay(20)
            .reply(200, { pipeline_groups: [] });
        const scopeB = nock("https://gocd.example.com")
            .get("/go/api/dashboard")
            .matchHeader("authorization", "Bearer token-b")
            .delay(20)
            .reply(200, { pipeline_groups: [] });
        const call = (id: number, token: string) => {
            return invokeLambda({
                body: {
                    jsonrpc: "2.0",
                    id,
                    method: "tools/call",
                    params: { name: "list_pipelines", arguments: {} },
                },
                token,
            });
        };

        const [responseA, responseB] = await Promise.all([call(2, "token-a"), call(3, "token-b")]);

        expect(responseA.statusCode).toBe(200);
        expect(responseB.statusCode).toBe(200);
        expect(scopeA.isDone()).toBe(true);
        expect(scopeB.isDone()).toBe(true);
        await expectTokenRequired();
    });
});
