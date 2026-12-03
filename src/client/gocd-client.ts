import got, { Got, HTTPError } from "got";
import pino from "pino";
import { isEmpty, isNil, castArray, isString } from "lodash-es";
import qs from "qs";
import { XMLParser } from "fast-xml-parser";
import { GocdConfig } from "@/config.js";
import { GocdApiError } from "@/utils/responses.js";
import { debug } from "@/utils/debug.js";
import {
    Pipeline,
    PipelineStatus,
    PipelineInstance,
    PipelineHistory,
    StageInstance,
    JobHistory,
    JobInstance,
    DashboardResponse,
    DashboardPipeline,
    TriggerOptions,
    ArtifactFile,
    JUnitTestResults,
    JUnitTestSuite,
    JUnitTestCase,
    JUnitFailure,
    JUnitOutcomeNode,
} from "./types.js";

const logger = pino(
    {
        name: "gocd-client",
        level: process.env.LOG_LEVEL || "info",
    },
    process.stderr,
);

/**
 * A token-bound client instance where all methods are pre-bound with a specific GoCD API token.
 * This type represents the return value of GoCDClient.withToken()
 */
export type BoundGoCDClient = {
    listPipelines(): Promise<Pipeline[]>;
    getPipelineStatus(name: string): Promise<PipelineStatus>;
    getPipelineHistory(name: string, pageSize?: number, after?: number): Promise<PipelineHistory>;
    getPipelineInstance(name: string, counter: number): Promise<PipelineInstance>;
    triggerPipeline(name: string, options?: TriggerOptions): Promise<{ success: boolean }>;
    pausePipeline(name: string, reason?: string): Promise<{ success: boolean }>;
    unpausePipeline(name: string): Promise<{ success: boolean }>;
    getStageInstance(
        pipelineName: string,
        pipelineCounter: number,
        stageName: string,
        stageCounter: number,
    ): Promise<StageInstance>;
    triggerStage(pipelineName: string, pipelineCounter: number, stageName: string): Promise<{ success: boolean }>;
    cancelStage(
        pipelineName: string,
        pipelineCounter: number,
        stageName: string,
        stageCounter: number,
    ): Promise<{ success: boolean }>;
    getJobHistory(pipelineName: string, stageName: string, jobName: string, pageSize?: number): Promise<JobHistory>;
    getJobInstance(
        pipelineName: string,
        pipelineCounter: number,
        stageName: string,
        stageCounter: number,
        jobName: string,
    ): Promise<JobInstance>;
    getJobConsoleLog(
        pipelineName: string,
        pipelineCounter: number,
        stageName: string,
        stageCounter: number,
        jobName: string,
    ): Promise<string>;
    listJobArtifacts(
        pipelineName: string,
        pipelineCounter: number,
        stageName: string,
        stageCounter: number,
        jobName: string,
    ): Promise<ArtifactFile[]>;
    getJobArtifact(
        pipelineName: string,
        pipelineCounter: number,
        stageName: string,
        stageCounter: number,
        jobName: string,
        artifactPath: string,
    ): Promise<string>;
    parseJUnitXml(
        pipelineName: string,
        pipelineCounter: number,
        stageName: string,
        stageCounter: number,
        jobName: string,
        junitPath: string,
    ): Promise<JUnitTestResults>;
};

export class GoCDClient {
    private baseUrl: string;
    private client: Got;

    constructor(config: GocdConfig) {
        this.baseUrl = config.serverUrl;

        this.client = got.extend({
            prefixUrl: `${this.baseUrl}/go/api`,
            timeout: { request: 30000 },
            retry: { limit: 2, methods: ["GET"] },
            https: { rejectUnauthorized: config.rejectUnauthorized, certificateAuthority: config.caCert },
            hooks: {
                beforeRequest: [
                    (options) => {
                        debug.client("API request: %s %s", options.method, options.url?.toString());
                        logger.debug({ url: options.url?.toString(), method: options.method }, "Making API request");
                    },
                ],
                afterResponse: [
                    (response) => {
                        debug.client(
                            "API response: %s %s (status: %d)",
                            response.request.options.method,
                            response.url,
                            response.statusCode,
                        );
                        logger.debug({ url: response.url, statusCode: response.statusCode }, "Received API response");
                        return response;
                    },
                ],
            },
        });
    }

    private async request<T>(
        token: string,
        method: "GET" | "POST" | "DELETE",
        path: string,
        apiVersion: string,
        options: { body?: object; signal?: AbortSignal } = {},
    ): Promise<T> {
        const { body, signal } = options;
        const normalizedPath = path.startsWith("/") ? path.substring(1) : path;

        const headers: Record<string, string> = {
            Accept: `application/vnd.go.cd.${apiVersion}+json`,
            Authorization: `Bearer ${token}`,
        };

        if (path.includes("/cancel") || path.includes("/unpause") || path.includes("/pause")) {
            headers["X-GoCD-Confirm"] = "true";
        }

        try {
            const response = await this.client<T>(normalizedPath, {
                method,
                headers,
                json: body,
                responseType: "json",
                throwHttpErrors: false,
                signal,
            });

            if (response.statusCode >= 400) {
                logger.error(
                    {
                        statusCode: response.statusCode,
                        path: normalizedPath,
                        body: response.body,
                    },
                    "API request failed",
                );
                throw new GocdApiError(
                    response.statusCode,
                    response.statusMessage || "Unknown error",
                    normalizedPath,
                    isString(response.body) ? response.body : JSON.stringify(response.body),
                );
            }

            if (response.statusCode === 202 || response.statusCode === 204) {
                return { success: true } as T;
            }

            if (isEmpty(response.body)) {
                return { success: true } as T;
            }

            return response.body;
        } catch (error) {
            if (error instanceof HTTPError) {
                logger.error(
                    {
                        statusCode: error.response.statusCode,
                        path: normalizedPath,
                        message: error.message,
                    },
                    "HTTP error occurred",
                );
                throw new GocdApiError(
                    error.response.statusCode,
                    error.response.statusMessage || "Unknown error",
                    normalizedPath,
                    error.response.body as string,
                );
            }

            const message = error instanceof Error ? error.message : String(error);
            logger.error({ path: normalizedPath, message }, "Request failed");
            throw error;
        }
    }

    private async get<T>(
        token: string,
        path: string,
        apiVersion: string,
        options: { signal?: AbortSignal } = {},
    ): Promise<T> {
        return this.request<T>(token, "GET", path, apiVersion, options);
    }

    private async post<T>(
        token: string,
        path: string,
        apiVersion: string,
        options: { body?: object; signal?: AbortSignal } = {},
    ): Promise<T> {
        return this.request<T>(token, "POST", path, apiVersion, options);
    }

    private async delete<T>(
        token: string,
        path: string,
        apiVersion: string,
        options: { signal?: AbortSignal } = {},
    ): Promise<T> {
        return this.request<T>(token, "DELETE", path, apiVersion, options);
    }

    async listPipelines(token: string, signal?: AbortSignal): Promise<Pipeline[]> {
        const data = await this.get<DashboardResponse>(token, "/dashboard", "v4", { signal });
        logger.debug({ data }, "Dashboard response received");

        const pipelineGroups = data._embedded?.pipeline_groups || data.pipeline_groups;
        if (!pipelineGroups) {
            logger.error({ data }, "Response missing pipeline_groups field");
            throw new Error("Invalid dashboard response: missing pipeline_groups field");
        }

        return pipelineGroups.flatMap((group) => {
            const pipelines = group._embedded?.pipelines || group.pipelines;
            if (isEmpty(pipelines)) {
                logger.debug({ group: group.name }, "Pipeline group has no pipelines");
                return [];
            }

            if (isString(pipelines[0])) {
                return (pipelines as string[]).map((name) => ({
                    name,
                    group: group.name,
                    locked: false,
                    pauseInfo: null,
                }));
            }

            return (pipelines as DashboardPipeline[]).map((p) => ({
                name: p.name,
                group: group.name,
                locked: p.locked,
                pauseInfo: p.pause_info
                    ? {
                          paused: p.pause_info.paused,
                          pausedBy: p.pause_info.paused_by,
                          pauseReason: p.pause_info.pause_reason,
                      }
                    : null,
            }));
        });
    }

    async getPipelineStatus(token: string, name: string, signal?: AbortSignal): Promise<PipelineStatus> {
        const url = `/pipelines/${encodeURIComponent(name)}/status`;
        return this.get<PipelineStatus>(token, url, "v1", { signal });
    }

    async getPipelineHistory(
        token: string,
        name: string,
        pageSize?: number,
        after?: number,
        signal?: AbortSignal,
    ): Promise<PipelineHistory> {
        const query = qs.stringify({ page_size: pageSize, after }, { skipNulls: true });
        const path = `/pipelines/${encodeURIComponent(name)}/history${query ? `?${query}` : ""}`;
        return this.get<PipelineHistory>(token, path, "v1", { signal });
    }

    async getPipelineInstance(
        token: string,
        name: string,
        counter: number,
        signal?: AbortSignal,
    ): Promise<PipelineInstance> {
        const url = `/pipelines/${encodeURIComponent(name)}/${counter}`;
        return this.get<PipelineInstance>(token, url, "v1", { signal });
    }

    async triggerPipeline(
        token: string,
        name: string,
        options?: TriggerOptions,
        signal?: AbortSignal,
    ): Promise<{ success: boolean }> {
        const body: Record<string, unknown> = {};

        if (options?.environmentVariables) {
            // Transform environment variables to API format: array of {name, value} objects
            body.environment_variables = Object.entries(options.environmentVariables).map(([name, value]) => {
                return { name, value };
            });
        }

        if (options?.updateMaterials !== undefined) {
            body.update_materials_before_scheduling = options.updateMaterials;
        }

        const url = `/pipelines/${encodeURIComponent(name)}/schedule`;
        return this.post<{ success: boolean }>(token, url, "v1", { body: isEmpty(body) ? undefined : body, signal });
    }

    async pausePipeline(
        token: string,
        name: string,
        reason?: string,
        signal?: AbortSignal,
    ): Promise<{ success: boolean }> {
        const body = reason ? { pause_cause: reason } : undefined;
        const url = `/pipelines/${encodeURIComponent(name)}/pause`;
        return this.post<{ success: boolean }>(token, url, "v1", { body, signal });
    }

    async unpausePipeline(token: string, name: string, signal?: AbortSignal): Promise<{ success: boolean }> {
        const url = `/pipelines/${encodeURIComponent(name)}/unpause`;
        return this.post<{ success: boolean }>(token, url, "v1", { signal });
    }

    async getStageInstance(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        signal?: AbortSignal,
    ): Promise<StageInstance> {
        const url = `/stages/${encodeURIComponent(pipeline)}/${pipelineCounter}/${encodeURIComponent(stage)}/${stageCounter}`;
        return this.get<StageInstance>(token, url, "v3", { signal });
    }

    async triggerStage(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        signal?: AbortSignal,
    ): Promise<{ success: boolean }> {
        const url = `/stages/${encodeURIComponent(pipeline)}/${pipelineCounter}/${encodeURIComponent(stage)}/run`;
        return this.post<{ success: boolean }>(token, url, "v2", { signal });
    }

    async cancelStage(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        signal?: AbortSignal,
    ): Promise<{ success: boolean }> {
        const url = `/stages/${encodeURIComponent(pipeline)}/${pipelineCounter}/${encodeURIComponent(stage)}/${stageCounter}/cancel`;
        return this.post<{ success: boolean }>(token, url, "v3", { signal });
    }

    async getJobHistory(
        token: string,
        pipeline: string,
        stage: string,
        job: string,
        pageSize?: number,
        signal?: AbortSignal,
    ): Promise<JobHistory> {
        const query = qs.stringify({ page_size: pageSize }, { skipNulls: true });
        const path = `/jobs/${encodeURIComponent(pipeline)}/${encodeURIComponent(stage)}/${encodeURIComponent(job)}/history${query ? `?${query}` : ""}`;
        return this.get<JobHistory>(token, path, "v1", { signal });
    }

    async getJobInstance(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
        signal?: AbortSignal,
    ): Promise<JobInstance> {
        const url = `/jobs/${encodeURIComponent(pipeline)}/${pipelineCounter}/${encodeURIComponent(stage)}/${stageCounter}/${encodeURIComponent(job)}`;
        return this.get<JobInstance>(token, url, "v1", { signal });
    }

    private async getFile(token: string, path: string, signal?: AbortSignal): Promise<string> {
        const response = await this.client.get(path, {
            headers: { Authorization: `Bearer ${token}` },
            prefixUrl: `${this.baseUrl}/go`,
            signal,
        });
        return response.body;
    }

    async getJobConsoleLog(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
        signal?: AbortSignal,
    ): Promise<string> {
        const path = `files/${encodeURIComponent(pipeline)}/${pipelineCounter}/${encodeURIComponent(stage)}/${stageCounter}/${encodeURIComponent(job)}/cruise-output/console.log`;

        try {
            return this.getFile(token, path, signal);
        } catch (error) {
            throw new Error(`Failed to fetch console log: ${(error as Error).message}`);
        }
    }

    async listJobArtifacts(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
        signal?: AbortSignal,
    ): Promise<ArtifactFile[]> {
        const path = `files/${encodeURIComponent(pipeline)}/${pipelineCounter}/${encodeURIComponent(stage)}/${stageCounter}/${encodeURIComponent(job)}.json`;

        try {
            const body = await this.getFile(token, path, signal);
            return JSON.parse(body) as ArtifactFile[];
        } catch (error) {
            throw new Error(`Failed to list artifacts: ${(error as Error).message}`);
        }
    }

    async getJobArtifact(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
        artifactPath: string,
        signal?: AbortSignal,
    ): Promise<string> {
        const path = `files/${encodeURIComponent(pipeline)}/${pipelineCounter}/${encodeURIComponent(stage)}/${stageCounter}/${encodeURIComponent(job)}/${artifactPath}`;

        try {
            return this.getFile(token, path, signal);
        } catch (error) {
            throw new Error(`Failed to fetch artifact: ${(error as Error).message}`);
        }
    }

    async parseJUnitXml(
        token: string,
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
        junitPath: string,
        signal?: AbortSignal,
    ): Promise<JUnitTestResults> {
        const xmlContent = await this.getJobArtifact(
            token,
            pipeline,
            pipelineCounter,
            stage,
            stageCounter,
            job,
            junitPath,
            signal,
        );

        const parser = new XMLParser({
            ignoreAttributes: false,
            attributeNamePrefix: "@_",
        });
        const parsed = parser.parse(xmlContent);

        const rootSuites: any[] = [];
        if (parsed.testsuites) {
            rootSuites.push(...castArray(parsed.testsuites.testsuite ?? []));
        } else if (parsed.testsuite) {
            rootSuites.push(...castArray(parsed.testsuite));
        }

        // PHPUnit nests <testsuite> several levels deep, and a class-level suite can hold both its
        // own test cases and nested suites for data providers. Collect every suite that owns cases.
        const casedSuites: any[] = [];
        const collectSuitesWithTestCases = (suite: any) => {
            if (isNil(suite)) {
                return;
            }
            if (!isEmpty(suite.testcase)) {
                casedSuites.push(suite);
            }
            castArray(suite.testsuite ?? []).forEach(collectSuitesWithTestCases);
        };
        rootSuites.forEach(collectSuitesWithTestCases);

        const suites: JUnitTestSuite[] = [];
        const failedTests: JUnitTestResults["failedTests"] = [];
        let totalTests = 0;
        let totalFailures = 0;
        let totalErrors = 0;
        let totalSkipped = 0;
        let totalTime = 0;

        // PHPUnit writes the reason as element text with no message attribute.
        const readOutcome = (node: JUnitOutcomeNode): JUnitFailure => {
            const content = isString(node) ? node : node["#text"] || "";
            const message = (isString(node) ? "" : node["@_message"]) || content.split("\n")[0] || "";
            return { message, type: (isString(node) ? "" : node["@_type"]) || "", content };
        };

        for (const suite of casedSuites) {
            const suiteName = suite["@_name"] || "Unknown Suite";
            const testCases: JUnitTestCase[] = [];
            const testcaseArray = castArray(suite.testcase);
            let failures = 0;
            let errors = 0;
            let skipped = 0;
            let time = 0;

            for (const testcase of testcaseArray) {
                const testName = testcase["@_name"] || "Unknown Test";
                const className = testcase["@_classname"] || testcase["@_class"] || "";
                const testTime = parseFloat(testcase["@_time"] || "0");

                let status: JUnitTestCase["status"] = "passed";
                let failure: JUnitTestCase["failure"];
                let error: JUnitTestCase["error"];
                let skippedMsg: string | undefined;

                if (testcase.failure) {
                    status = "failed";
                    failures++;
                    failure = readOutcome(testcase.failure);
                    failedTests.push({
                        suiteName,
                        testName,
                        className,
                        message: failure.message,
                        type: failure.type,
                        details: failure.content,
                    });
                } else if (testcase.error) {
                    status = "error";
                    errors++;
                    error = readOutcome(testcase.error);
                    failedTests.push({
                        suiteName,
                        testName,
                        className,
                        message: error.message,
                        type: error.type,
                        details: error.content,
                    });
                } else if (testcase.skipped !== undefined) {
                    status = "skipped";
                    skipped++;
                    skippedMsg = isString(testcase.skipped) ? testcase.skipped : testcase.skipped["@_message"] || "";
                }

                time += testTime;
                testCases.push({
                    name: testName,
                    classname: className,
                    time: testTime,
                    status,
                    failure,
                    error,
                    skipped: skippedMsg,
                });
            }

            // Counts come from the test cases this suite owns directly. The tests/failures
            // attributes on a nested suite include its children, which would double-count.
            const tests = testCases.length;
            totalTests += tests;
            totalFailures += failures;
            totalErrors += errors;
            totalSkipped += skipped;
            totalTime += time;

            suites.push({
                name: suiteName,
                tests,
                failures,
                errors,
                skipped,
                time,
                timestamp: suite["@_timestamp"],
                testCases,
            });
        }

        return {
            suites,
            summary: { totalTests, totalFailures, totalErrors, totalSkipped, totalTime },
            failedTests,
        };
    }

    /**
     * Create a token-bound client instance where all methods use the provided token.
     * This simplifies the API by eliminating the need to pass the token to every method call.
     *
     * @param token - The GoCD API token to use for all requests
     * @returns An object with all client methods pre-bound with the token
     *
     * @example
     * ```ts
     * const boundClient = client.withToken("my-token");
     * const pipelines = await boundClient.listPipelines();
     * const status = await boundClient.getPipelineStatus("my-pipeline");
     * ```
     */
    withToken(token: string, signal?: AbortSignal): BoundGoCDClient {
        return {
            listPipelines: () => this.listPipelines(token, signal),
            getPipelineStatus: (name) => this.getPipelineStatus(token, name, signal),
            getPipelineHistory: (name, pageSize, after) =>
                this.getPipelineHistory(token, name, pageSize, after, signal),
            getPipelineInstance: (name, counter) => this.getPipelineInstance(token, name, counter, signal),
            triggerPipeline: (name, options) => this.triggerPipeline(token, name, options, signal),
            pausePipeline: (name, reason) => this.pausePipeline(token, name, reason, signal),
            unpausePipeline: (name) => this.unpausePipeline(token, name, signal),
            getStageInstance: (pipeline, pipelineCounter, stage, stageCounter) =>
                this.getStageInstance(token, pipeline, pipelineCounter, stage, stageCounter, signal),
            triggerStage: (pipeline, pipelineCounter, stage) =>
                this.triggerStage(token, pipeline, pipelineCounter, stage, signal),
            cancelStage: (pipeline, pipelineCounter, stage, stageCounter) =>
                this.cancelStage(token, pipeline, pipelineCounter, stage, stageCounter, signal),
            getJobHistory: (pipeline, stage, job, pageSize) =>
                this.getJobHistory(token, pipeline, stage, job, pageSize, signal),
            getJobInstance: (pipeline, pipelineCounter, stage, stageCounter, job) =>
                this.getJobInstance(token, pipeline, pipelineCounter, stage, stageCounter, job, signal),
            getJobConsoleLog: (pipeline, pipelineCounter, stage, stageCounter, job) =>
                this.getJobConsoleLog(token, pipeline, pipelineCounter, stage, stageCounter, job, signal),
            listJobArtifacts: (pipeline, pipelineCounter, stage, stageCounter, job) =>
                this.listJobArtifacts(token, pipeline, pipelineCounter, stage, stageCounter, job, signal),
            getJobArtifact: (pipeline, pipelineCounter, stage, stageCounter, job, artifactPath) =>
                this.getJobArtifact(token, pipeline, pipelineCounter, stage, stageCounter, job, artifactPath, signal),
            parseJUnitXml: (pipeline, pipelineCounter, stage, stageCounter, job, junitPath) =>
                this.parseJUnitXml(token, pipeline, pipelineCounter, stage, stageCounter, job, junitPath, signal),
        };
    }
}
