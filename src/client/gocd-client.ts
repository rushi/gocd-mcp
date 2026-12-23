import got, { Got, HTTPError } from "got";
import pino from "pino";
import { compact, groupBy, isNil, isString, uniq } from "es-toolkit";
import { castArray, isEmpty } from "es-toolkit/compat";
import qs from "qs";
import { XMLParser } from "fast-xml-parser";
import { GocdConfig } from "@/config.js";
import { GocdApiError } from "@/utils/responses.js";
import { getPublicKeys, maskProperties } from "./plugin-properties.js";
import { htmlToText, redactUrlCredentials, sanitizeGocdJson } from "./sanitize.js";
import { debug } from "@/utils/debug.js";
import {
    Pipeline,
    PipelineStatus,
    PipelineInstance,
    PipelineHistory,
    PipelineHistoryResponse,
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
    StageHistory,
    StageHistoryResponse,
    GocdDocument,
    PipelineGroupConfigResponse,
    PipelineGroupsResponse,
    PipelineGroupSummary,
    MaterialConfig,
    MaterialSummary,
    MaterialsResponse,
    MaterialModifications,
    MaterialModificationsResponse,
    AgentsResponse,
    AgentJobRunHistory,
    AgentJobRunHistoryOptions,
    ArtifactStore,
    ArtifactStoreResponse,
    ArtifactStoresResponse,
    PluginInfoResponse,
    ClusterProfile,
    ClusterProfileDetails,
    ClusterProfileResponse,
    ClusterProfilesResponse,
    ElasticAgentProfile,
    ElasticAgentProfileDetails,
    ElasticProfileResponse,
    ElasticProfilesResponse,
    ElasticProfileUsage,
    ElasticProfileUsageResponse,
    ServerHealthMessage,
} from "./types.js";

function getCursorParam(href: string | undefined, name: string): number | undefined {
    if (isNil(href)) {
        return undefined;
    }

    const value = new URL(href, "https://gocd.invalid").searchParams.get(name);
    return isNil(value) ? undefined : Number(value);
}

function appendQuery(path: string, params: Record<string, string | number | undefined>): string {
    const query = qs.stringify(params, { skipNulls: true });
    return query ? `${path}?${query}` : path;
}

/** Joins path segments, URL-encoding each so pipeline, stage, and job names with spaces or slashes stay one segment. */
function buildPath(...segments: Array<string | number>): string {
    return segments.map((segment) => encodeURIComponent(segment)).join("/");
}

function summarizePipelineGroup({ name, pipelines, authorization }: PipelineGroupConfigResponse): PipelineGroupSummary {
    return { name, pipelines: pipelines.map((pipeline) => pipeline.name), authorization };
}

function summarizeMaterial({ type, fingerprint, attributes }: MaterialConfig): MaterialSummary {
    const { name, url, branch, pipeline, stage } = attributes;
    return { type, fingerprint, name: name ?? undefined, url, branch, pipeline, stage };
}

interface GetOptions {
    keepRootLinks?: boolean;
    timeoutMs?: number;
}

/**
 * Budget for a lookup the tool can answer without, retries included. Two in a row still leave most of the 55 second
 * tool deadline in `src/server.ts` for the main request.
 */
const OPTIONAL_LOOKUP: GetOptions = { timeoutMs: 10_000 };

type PublicKeysByPlugin = Map<string, Set<string>>;

function maskArtifactStore(store: ArtifactStoreResponse, publicKeys: PublicKeysByPlugin): ArtifactStore {
    const { plugin_id: pluginId = "", properties } = store;
    return { ...store, properties: maskProperties(properties, publicKeys.get(pluginId)) };
}

function maskClusterProfile(cluster: ClusterProfileResponse, publicKeys: PublicKeysByPlugin): ClusterProfile {
    const { id, plugin_id: pluginId, properties } = cluster;
    return { id, pluginId, properties: maskProperties(properties, publicKeys.get(pluginId)) };
}

/** An elastic profile names only its cluster, so without that cluster its plugin is unknown and all values are masked. */
function maskElasticProfile(
    profile: ElasticProfileResponse,
    publicKeys: PublicKeysByPlugin,
    cluster?: ClusterProfileResponse,
): ElasticAgentProfile {
    const { id, cluster_profile_id: clusterProfileId, properties } = profile;
    const profilePublicKeys = cluster && publicKeys.get(cluster.plugin_id);

    return { id, clusterProfileId, properties: maskProperties(properties, profilePublicKeys) };
}

function countJobsByPipeline(usages: ElasticProfileUsageResponse[]): ElasticProfileUsage[] {
    const usagesByPipeline = groupBy(usages, (usage) => usage.pipeline_name);

    return Object.entries(usagesByPipeline).map(([pipeline, jobs]) => {
        return { pipeline, template: jobs[0].template_name, jobCount: jobs.length };
    });
}

const logger = pino(
    {
        name: "gocd-client",
        level: process.env.LOG_LEVEL || "info",
    },
    process.stderr,
);

function createGocdApiError(response: HTTPError["response"], path: string): GocdApiError {
    const { body, statusCode, statusMessage } = response;
    const responseBody = isString(body) ? redactUrlCredentials(body) : JSON.stringify(sanitizeGocdJson(body));

    return new GocdApiError(statusCode, statusMessage || "Unknown error", path, responseBody);
}

export class GoCDClient {
    private client: Got;
    private filesClient: Got;

    constructor(config: GocdConfig) {
        this.client = got.extend({
            prefixUrl: `${config.serverUrl}/go/api`,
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
        this.filesClient = this.client.extend({ prefixUrl: `${config.serverUrl}/go` });
    }

    /** Binds a user's token and the tool call's abort signal. Handlers only ever see the bound client. */
    withToken(token: string, signal?: AbortSignal): BoundGoCDClient {
        return new BoundGoCDClient(this.client, this.filesClient, token, signal);
    }
}

export class BoundGoCDClient {
    constructor(
        private readonly client: Got,
        private readonly filesClient: Got,
        private readonly token: string,
        private readonly signal?: AbortSignal,
    ) {}

    private async request<T>(
        method: "GET" | "POST",
        path: string,
        apiVersion: string,
        options: GetOptions & { body?: object } = {},
    ): Promise<T> {
        const { body, timeoutMs, keepRootLinks } = options;
        const { token } = this;
        const signals = compact([this.signal, timeoutMs && AbortSignal.timeout(timeoutMs)]);
        const signal = signals.length > 0 ? AbortSignal.any(signals) : undefined;
        const normalizedPath = path.startsWith("/") ? path.substring(1) : path;

        const headers: Record<string, string> = {
            Accept: `application/vnd.go.cd.${apiVersion}+json`,
            Authorization: `Bearer ${token}`,
        };

        if (method === "POST") {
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
                const apiError = createGocdApiError(response, normalizedPath);
                const { statusCode, responseBody } = apiError;
                logger.error({ statusCode, path: normalizedPath, body: responseBody }, "API request failed");
                throw apiError;
            }

            // An empty JSON array is a meaningful empty list (e.g. server health messages), not an empty body.
            const hasEmptyBody = isEmpty(response.body) && !Array.isArray(response.body);
            if (response.statusCode === 202 || response.statusCode === 204 || hasEmptyBody) {
                return { success: true } as T;
            }

            return sanitizeGocdJson(response.body, keepRootLinks);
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
                throw createGocdApiError(error.response, normalizedPath);
            }

            const message = error instanceof Error ? error.message : String(error);
            logger.error({ path: normalizedPath, message }, "Request failed");
            throw error;
        }
    }

    private async get<T>(path: string, apiVersion: string, options: GetOptions = {}): Promise<T> {
        return this.request<T>("GET", path, apiVersion, options);
    }

    private async post<T>(path: string, apiVersion: string, options: { body?: object } = {}): Promise<T> {
        return this.request<T>("POST", path, apiVersion, options);
    }

    async listPipelines(): Promise<Pipeline[]> {
        const data = await this.get<DashboardResponse>("/dashboard", "v4");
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

    async getPipelineStatus(name: string): Promise<PipelineStatus> {
        const url = `/pipelines/${encodeURIComponent(name)}/status`;
        return this.get<PipelineStatus>(url, "v1");
    }

    async getPipelineHistory(name: string, pageSize?: number, after?: number): Promise<PipelineHistory> {
        const path = appendQuery(`/pipelines/${encodeURIComponent(name)}/history`, { page_size: pageSize, after });
        const { _links, pipelines } = await this.get<PipelineHistoryResponse>(path, "v1", { keepRootLinks: true });

        return { pipelines, nextCursor: getCursorParam(_links?.next?.href, "after") };
    }

    async getPipelineInstance(name: string, counter: number): Promise<PipelineInstance> {
        const url = `/pipelines/${encodeURIComponent(name)}/${counter}`;
        return this.get<PipelineInstance>(url, "v1");
    }

    async triggerPipeline(name: string, options?: TriggerOptions): Promise<{ success: boolean }> {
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
        return this.post<{ success: boolean }>(url, "v1", { body: isEmpty(body) ? undefined : body });
    }

    async pausePipeline(name: string, reason?: string): Promise<{ success: boolean }> {
        const body = reason ? { pause_cause: reason } : undefined;
        const url = `/pipelines/${encodeURIComponent(name)}/pause`;
        return this.post<{ success: boolean }>(url, "v1", { body });
    }

    async unpausePipeline(name: string): Promise<{ success: boolean }> {
        const url = `/pipelines/${encodeURIComponent(name)}/unpause`;
        return this.post<{ success: boolean }>(url, "v1");
    }

    async getStageInstance(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
    ): Promise<StageInstance> {
        const url = buildPath("stages", pipeline, pipelineCounter, stage, stageCounter);
        return this.get<StageInstance>(url, "v3");
    }

    async triggerStage(pipeline: string, pipelineCounter: number, stage: string): Promise<{ success: boolean }> {
        const url = buildPath("stages", pipeline, pipelineCounter, stage, "run");
        return this.post<{ success: boolean }>(url, "v2");
    }

    async cancelStage(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
    ): Promise<{ success: boolean }> {
        const url = buildPath("stages", pipeline, pipelineCounter, stage, stageCounter, "cancel");
        return this.post<{ success: boolean }>(url, "v3");
    }

    async getStageHistory(
        pipeline: string,
        stage: string,
        pageSize?: number,
        after?: number,
        before?: number,
    ): Promise<StageHistory> {
        const params = { page_size: pageSize, after, before };
        const path = appendQuery(buildPath("stages", pipeline, stage, "history"), params);
        const { _links, stages } = await this.get<StageHistoryResponse>(path, "v3", { keepRootLinks: true });

        return {
            stages,
            nextCursor: getCursorParam(_links?.next?.href, "after"),
            previousCursor: getCursorParam(_links?.previous?.href, "before"),
        };
    }

    async runFailedJobs(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
    ): Promise<{ success: boolean }> {
        const url = buildPath("stages", pipeline, pipelineCounter, stage, stageCounter, "run-failed-jobs");
        return this.post<{ success: boolean }>(url, "v3");
    }

    async runSelectedJobs(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        jobs: string[],
    ): Promise<{ success: boolean }> {
        const url = buildPath("stages", pipeline, pipelineCounter, stage, stageCounter, "run-selected-jobs");
        return this.post<{ success: boolean }>(url, "v3", { body: { jobs } });
    }

    async comparePipelineInstances(name: string, fromCounter: number, toCounter: number): Promise<GocdDocument> {
        const url = `/pipelines/${encodeURIComponent(name)}/compare/${fromCounter}/${toCounter}`;
        return this.get<GocdDocument>(url, "v2");
    }

    async getPipelineConfig(name: string): Promise<GocdDocument> {
        const url = `/admin/pipelines/${encodeURIComponent(name)}`;
        return this.get<GocdDocument>(url, "v11");
    }

    async listPipelineGroups(): Promise<PipelineGroupSummary[]> {
        const { _embedded } = await this.get<PipelineGroupsResponse>("/admin/pipeline_groups", "v1");
        return _embedded.groups.map(summarizePipelineGroup);
    }

    async getPipelineGroup(name: string): Promise<PipelineGroupSummary> {
        const url = `/admin/pipeline_groups/${encodeURIComponent(name)}`;
        return summarizePipelineGroup(await this.get<PipelineGroupConfigResponse>(url, "v1"));
    }

    async listMaterials(): Promise<MaterialSummary[]> {
        const { _embedded } = await this.get<MaterialsResponse>("/config/materials", "v2");
        return _embedded.materials.map(summarizeMaterial);
    }

    async getMaterialModifications(fingerprint: string): Promise<MaterialModifications> {
        const url = `/materials/${encodeURIComponent(fingerprint)}/modifications`;
        const { _embedded } = await this.get<MaterialModificationsResponse>(url, "v2");
        return _embedded;
    }

    async listAgents(): Promise<GocdDocument[]> {
        const { _embedded } = await this.get<AgentsResponse>("/agents", "v7");
        return _embedded.agents;
    }

    async getAgent(uuid: string): Promise<GocdDocument> {
        const url = `/agents/${encodeURIComponent(uuid)}`;
        return this.get<GocdDocument>(url, "v7");
    }

    async getAgentJobRunHistory(uuid: string, options: AgentJobRunHistoryOptions = {}): Promise<AgentJobRunHistory> {
        const { offset, pageSize, sortColumn, sortOrder } = options;
        const params = { offset, page_size: pageSize, sort_column: sortColumn, sort_order: sortOrder };
        const path = appendQuery(`/agents/${encodeURIComponent(uuid)}/job_run_history`, params);
        const { jobs, pagination } = await this.get<AgentJobRunHistory>(path, "v1");

        return { jobs, pagination };
    }

    /** Awaits a request whose failure must not fail the tool call. A caller's abort still rejects. */
    private async settleOptional<T>(request: Promise<T>): Promise<{ data?: T; error?: string }> {
        try {
            return { data: await request };
        } catch (error) {
            if (this.signal?.aborted) {
                throw error;
            }

            return { error: error instanceof Error ? error.message : String(error) };
        }
    }

    private async fetchPublicKeys(pluginId: string): Promise<Set<string>> {
        const url = `/admin/plugin_info/${encodeURIComponent(pluginId)}`;
        const plugin = await this.get<PluginInfoResponse>(url, "v7", OPTIONAL_LOOKUP);

        return getPublicKeys(plugin);
    }

    /** Plugins whose metadata cannot be fetched or parsed are absent from the map, so callers mask all properties. */
    private async getPublicKeysByPlugin(pluginIds: string[]): Promise<PublicKeysByPlugin> {
        const entries = await Promise.all(
            uniq(pluginIds).map(async (pluginId): Promise<Array<[string, Set<string>]>> => {
                const { data: publicKeys } = await this.settleOptional(this.fetchPublicKeys(pluginId));
                return publicKeys ? [[pluginId, publicKeys]] : [];
            }),
        );

        return new Map(entries.flat());
    }

    async listArtifactStores(): Promise<ArtifactStore[]> {
        const { _embedded } = await this.get<ArtifactStoresResponse>("/admin/artifact_stores", "v1");
        const { artifact_stores: stores } = _embedded;
        const publicKeys = await this.getPublicKeysByPlugin(compact(stores.map((store) => store.plugin_id)));

        return stores.map((store) => maskArtifactStore(store, publicKeys));
    }

    async getArtifactStore(storeId: string): Promise<ArtifactStore> {
        const url = `/admin/artifact_stores/${encodeURIComponent(storeId)}`;
        const store = await this.get<ArtifactStoreResponse>(url, "v1");
        const publicKeys = await this.getPublicKeysByPlugin(compact([store.plugin_id]));

        return maskArtifactStore(store, publicKeys);
    }

    private async fetchElasticProfiles(options?: GetOptions): Promise<ElasticProfileResponse[]> {
        const { _embedded } = await this.get<ElasticProfilesResponse>("/elastic/profiles", "v2", options);
        return _embedded?.profiles ?? [];
    }

    private async fetchClusterProfiles(options?: GetOptions): Promise<ClusterProfileResponse[]> {
        const { _embedded } = await this.get<ClusterProfilesResponse>("/admin/elastic/cluster_profiles", "v1", options);
        return _embedded?.cluster_profiles ?? [];
    }

    private async fetchClusterProfile(clusterId: string, options?: GetOptions): Promise<ClusterProfileResponse> {
        const url = `/admin/elastic/cluster_profiles/${encodeURIComponent(clusterId)}`;
        return this.get<ClusterProfileResponse>(url, "v1", options);
    }

    async listElasticAgentProfiles(): Promise<ElasticAgentProfile[]> {
        const [profiles, { data: clusters = [] }] = await Promise.all([
            this.fetchElasticProfiles(),
            this.settleOptional(this.fetchClusterProfiles(OPTIONAL_LOOKUP)),
        ]);
        const publicKeys = await this.getPublicKeysByPlugin(clusters.map((cluster) => cluster.plugin_id));

        return profiles.map((profile) => {
            const cluster = clusters.find(({ id }) => id === profile.cluster_profile_id);
            return maskElasticProfile(profile, publicKeys, cluster);
        });
    }

    async getElasticAgentProfile(profileId: string): Promise<ElasticAgentProfileDetails> {
        const encodedId = encodeURIComponent(profileId);
        const usagesUrl = `/internal/elastic/profiles/${encodedId}/usages`;
        const [profile, { data: usages, error: usagesError }] = await Promise.all([
            this.get<ElasticProfileResponse>(`/elastic/profiles/${encodedId}`, "v2"),
            this.settleOptional(this.get<ElasticProfileUsageResponse[]>(usagesUrl, "v1", OPTIONAL_LOOKUP)),
        ]);

        const { data: cluster } = await this.settleOptional(
            this.fetchClusterProfile(profile.cluster_profile_id, OPTIONAL_LOOKUP),
        );
        const publicKeys = await this.getPublicKeysByPlugin(cluster ? [cluster.plugin_id] : []);
        const usageDetails = usages
            ? { usages: countJobsByPipeline(usages), totalJobCount: usages.length }
            : { usagesError };

        return { ...maskElasticProfile(profile, publicKeys, cluster), ...usageDetails };
    }

    async listClusterProfiles(): Promise<ClusterProfile[]> {
        const clusters = await this.fetchClusterProfiles();
        const publicKeys = await this.getPublicKeysByPlugin(clusters.map((cluster) => cluster.plugin_id));

        return clusters.map((cluster) => maskClusterProfile(cluster, publicKeys));
    }

    async getClusterProfile(clusterId: string): Promise<ClusterProfileDetails> {
        const [cluster, { data: profiles, error: profilesError }] = await Promise.all([
            this.fetchClusterProfile(clusterId),
            this.settleOptional(this.fetchElasticProfiles(OPTIONAL_LOOKUP)),
        ]);

        const publicKeys = await this.getPublicKeysByPlugin([cluster.plugin_id]);
        const clusterProfiles = profiles?.filter((profile) => profile.cluster_profile_id === cluster.id);
        const profileDetails = clusterProfiles
            ? { elasticAgentProfileIds: clusterProfiles.map(({ id }) => id) }
            : { profilesError };

        return { ...maskClusterProfile(cluster, publicKeys), ...profileDetails };
    }

    async getArtifactConfig(): Promise<GocdDocument> {
        const url = "/admin/config/server/artifact_config";
        return this.get<GocdDocument>(url, "v1");
    }

    async getServerHealthMessages(): Promise<ServerHealthMessage[]> {
        const messages = await this.get<ServerHealthMessage[]>("/server_health_messages", "v1");
        return messages.map(({ detail, ...message }) => ({ ...message, detail: htmlToText(detail) }));
    }

    async getJobHistory(pipeline: string, stage: string, job: string, pageSize?: number): Promise<JobHistory> {
        const path = appendQuery(buildPath("jobs", pipeline, stage, job, "history"), { page_size: pageSize });
        return this.get<JobHistory>(path, "v1");
    }

    async getJobInstance(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
    ): Promise<JobInstance> {
        const url = buildPath("jobs", pipeline, pipelineCounter, stage, stageCounter, job);
        return this.get<JobInstance>(url, "v1");
    }

    private async getFile(path: string): Promise<string> {
        const { token, signal } = this;

        try {
            const response = await this.filesClient.get(path, {
                headers: { Authorization: `Bearer ${token}` },
                responseType: "text",
                signal,
            });

            return redactUrlCredentials(response.body);
        } catch (error) {
            if (error instanceof HTTPError) {
                throw createGocdApiError(error.response, path);
            }

            throw error;
        }
    }

    async getJobConsoleLog(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
    ): Promise<string> {
        const path = `${buildPath("files", pipeline, pipelineCounter, stage, stageCounter, job)}/cruise-output/console.log`;
        return this.getFile(path);
    }

    async listJobArtifacts(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
    ): Promise<ArtifactFile[]> {
        const path = `${buildPath("files", pipeline, pipelineCounter, stage, stageCounter, job)}.json`;
        const body = await this.getFile(path);

        return JSON.parse(body) as ArtifactFile[];
    }

    async getJobArtifact(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
        artifactPath: string,
    ): Promise<string> {
        const path = `${buildPath("files", pipeline, pipelineCounter, stage, stageCounter, job)}/${artifactPath}`;
        return this.getFile(path);
    }

    async parseJUnitXml(
        pipeline: string,
        pipelineCounter: number,
        stage: string,
        stageCounter: number,
        job: string,
        junitPath: string,
    ): Promise<JUnitTestResults> {
        const xmlContent = await this.getJobArtifact(pipeline, pipelineCounter, stage, stageCounter, job, junitPath);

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
}
