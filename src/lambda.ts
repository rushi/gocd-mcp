import awsLambdaFastify from "@fastify/aws-lambda";
import { APIGatewayProxyEventV2 } from "aws-lambda";
import { createApp } from "@/app.js";
import { GoCDClient } from "@/client/gocd-client.js";
import { loadConfig } from "@/config.js";

const config = loadConfig();
const client = new GoCDClient(config.gocd);
const app = await createApp(client, { stateless: true });

export const handler = awsLambdaFastify<APIGatewayProxyEventV2>(app, {
    callbackWaitsForEmptyEventLoop: false,
    decorateRequest: false,
});
