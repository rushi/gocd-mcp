// Pipeline Types
export interface Pipeline {
    name: string;
    group: string;
    locked: boolean;
    pauseInfo: PauseInfo | null;
}

export interface PauseInfo {
    paused: boolean;
    pausedBy: string | null;
    pauseReason: string | null;
}

export interface PipelineStatus {
    paused: boolean;
    pausedCause: string | null;
    pausedBy: string | null;
    locked: boolean;
    schedulable: boolean;
}

export interface PipelineInstance {
    name: string;
    counter: number;
    label: string;
    naturalOrder: number;
    canRun: boolean;
    preparingToSchedule: boolean;
    comment: string | null;
    scheduledDate: number;
    buildCause: BuildCause;
    stages: StageInstance[];
}

export interface BuildCause {
    triggerMessage: string;
    triggerForced: boolean;
    approver: string;
    materialRevisions: MaterialRevision[];
}

export interface MaterialRevision {
    material: Material;
    changed: boolean;
    modifications: Modification[];
}

export interface Material {
    type: string;
    description: string;
    fingerprint: string;
}

export interface Modification {
    revision: string;
    modifiedTime: number;
    userName: string;
    comment: string;
    emailAddress: string | null;
}

export interface PipelineHistoryResponse {
    _links?: HalLinks;
    pipelines: PipelineInstance[];
}

export interface PipelineHistory {
    pipelines: PipelineInstance[];
    nextCursor?: number;
}

// Stage Types
export interface StageInstance {
    name: string;
    counter: number;
    status: string;
    result: StageResult;
    approvalType: string;
    approvedBy: string | null;
    scheduledDate: number;
    rerunOfCounter: number | null;
    operatePermission: boolean;
    canRun: boolean;
    jobs: JobInstance[];
}

export type StageResult = "Passed" | "Failed" | "Cancelled" | "Unknown";

// Job Types
export interface JobInstance {
    name: string;
    state: JobState;
    result: JobResult;
    scheduledDate: number;
    agentUuid: string | null;
    originalJobId: number | null;
    rerun: boolean;
}

export type JobState = "Scheduled" | "Assigned" | "Preparing" | "Building" | "Completing" | "Completed";
export type JobResult = "Passed" | "Failed" | "Cancelled" | "Unknown";

export interface JobHistory {
    jobs: JobHistoryEntry[];
    pagination: Pagination;
}

export interface JobHistoryEntry {
    name: string;
    state: JobState;
    result: JobResult;
    scheduledDate: number;
    completedDate: number | null;
    assignedDate: number | null;
    agentUuid: string | null;
    pipelineName: string;
    pipelineCounter: number;
    stageName: string;
    stageCounter: number;
}

export interface Pagination {
    offset: number;
    total: number;
    pageSize: number;
}

/** Offset pagination as material modifications (v2) and agent job history (v1) send it. */
export interface ApiPagination {
    offset: number;
    total: number;
    page_size: number;
}

// Dashboard Types (for listing pipelines)
export interface DashboardResponse {
    _embedded?: {
        pipeline_groups: PipelineGroup[];
    };
    // Fallback for config endpoint structure
    pipeline_groups?: PipelineGroup[];
}

export interface PipelineGroup {
    name: string;
    pipelines: string[] | DashboardPipeline[];
    _embedded?: {
        pipelines: DashboardPipeline[];
    };
}

export interface DashboardPipeline {
    name: string;
    locked: boolean;
    pause_info?: {
        paused: boolean;
        paused_by: string | null;
        pause_reason: string | null;
    };
}

// Trigger Options
export interface TriggerOptions {
    environmentVariables?: Record<string, string>;
    updateMaterials?: boolean;
}

/** GoCD HAL link block. Only `href` is read. */
export interface HalLinks {
    next?: { href: string };
    previous?: { href: string };
}

/** Opaque GoCD JSON the server passes through without reading. */
export type GocdDocument = Record<string, unknown>;

// Stage History Types (Accept v3, snake_case as GoCD sends it)
export interface StageHistoryEntry {
    name: string;
    counter: string;
    result: StageResult;
    approval_type: string;
    approved_by: string;
    cancelled_by?: string;
    rerun_of_counter: number | null;
    pipeline_name: string;
    pipeline_counter: number;
    jobs: Array<{ name: string; state: JobState; result: JobResult; scheduled_date: number }>;
}

export interface StageHistoryResponse {
    _links?: HalLinks;
    stages: StageHistoryEntry[];
}

export interface StageHistory {
    stages: StageHistoryEntry[];
    nextCursor?: number;
    previousCursor?: number;
}

// Pipeline Group Types (Accept v1)
export interface PipelineGroupConfigResponse {
    name: string;
    authorization: GocdDocument;
    pipelines: Array<{ name: string }>;
}

export interface PipelineGroupsResponse {
    _embedded: { groups: PipelineGroupConfigResponse[] };
}

export interface PipelineGroupSummary {
    name: string;
    pipelines: string[];
    authorization: GocdDocument;
}

// Material Types (Accept v2)
/** Fields a material summary reads. SCM materials set url and branch, dependency materials set pipeline and stage. */
export interface MaterialAttributes {
    name?: string | null;
    url?: string;
    branch?: string;
    pipeline?: string;
    stage?: string;
}

export interface MaterialConfig {
    type: string;
    fingerprint: string;
    attributes: MaterialAttributes;
}

export type MaterialSummary = Omit<MaterialConfig, "attributes"> & Omit<MaterialAttributes, "name"> & { name?: string };

export interface MaterialsResponse {
    _embedded: { materials: MaterialConfig[] };
}

export interface MaterialModification {
    id: number;
    revision: string;
    modified_time: number;
    user_name: string;
    email_address: string | null;
    comment: string;
}

export interface MaterialModifications {
    modifications: MaterialModification[];
    pagination: ApiPagination;
}

export interface MaterialModificationsResponse {
    _embedded: MaterialModifications;
}

// Agent Types (Accept v7, job run history v1)
export interface AgentsResponse {
    _embedded: { agents: GocdDocument[] };
}

export const AGENT_JOB_SORT_COLUMNS = ["pipeline", "stage", "job", "result", "completed"] as const;
export const AGENT_JOB_SORT_ORDERS = ["ASC", "DESC"] as const;

export type AgentJobSortColumn = (typeof AGENT_JOB_SORT_COLUMNS)[number];

export interface AgentJobRunHistoryOptions {
    offset?: number;
    pageSize?: number;
    sortColumn?: AgentJobSortColumn;
    sortOrder?: (typeof AGENT_JOB_SORT_ORDERS)[number];
}

export interface AgentJobRunHistory {
    jobs: GocdDocument[];
    pagination: ApiPagination;
}

// Server Health Message Types (Accept v1). The API sends `detail` as HTML; the client returns it as plain text.
export interface ServerHealthMessage {
    message: string;
    detail: string;
    level: "WARNING" | "ERROR";
    time: string;
}

// Plugin Types (plugin info Accept v7)
export interface PluginInfoResponse {
    id: string;
    extensions?: Array<Record<string, unknown>>;
}

/** GoCD omits `value` when the property is blank or stored encrypted. */
export interface PluginPropertyResponse {
    key: string;
    value?: string | null;
}

export type PluginProperty = { key: string; value: string } | { key: string; isMasked: true };

// Elastic Agent Types (elastic profiles Accept v2, cluster profiles and usages Accept v1)
export interface ElasticProfileResponse {
    id: string;
    cluster_profile_id: string;
    properties?: PluginPropertyResponse[];
}

export interface ElasticProfilesResponse {
    _embedded?: { profiles?: ElasticProfileResponse[] };
}

export interface ClusterProfileResponse {
    id: string;
    plugin_id: string;
    properties?: PluginPropertyResponse[];
}

/** GoCD's API docs name this list `profiles`; servers send `cluster_profiles`. */
export interface ClusterProfilesResponse {
    _embedded?: { cluster_profiles?: ClusterProfileResponse[] };
}

/** One job config that uses an elastic agent profile. */
export interface ElasticProfileUsageResponse {
    pipeline_name: string;
    stage_name: string;
    job_name: string;
    template_name?: string;
}

export interface ElasticAgentProfile {
    id: string;
    clusterProfileId: string;
    properties: PluginProperty[];
}

export interface ElasticProfileUsage {
    pipeline: string;
    template?: string;
    jobCount: number;
}

export interface ElasticAgentProfileDetails extends ElasticAgentProfile {
    usages?: ElasticProfileUsage[];
    totalJobCount?: number;
    usagesError?: string;
}

export interface ClusterProfile {
    id: string;
    pluginId: string;
    properties: PluginProperty[];
}

export interface ClusterProfileDetails extends ClusterProfile {
    elasticAgentProfileIds?: string[];
    profilesError?: string;
}

// Artifact Store Types (Accept v1)
export interface ArtifactStoreResponse {
    id: string;
    plugin_id?: string;
    properties?: PluginPropertyResponse[];
}

export interface ArtifactStoresResponse {
    _embedded: { artifact_stores: ArtifactStoreResponse[] };
}

export type ArtifactStore = Omit<ArtifactStoreResponse, "properties"> & { properties: PluginProperty[] };

// Artifact Types
export interface ArtifactFile {
    name: string;
    url: string;
    type: "file" | "folder";
    files?: ArtifactFile[];
}

// JUnit XML Test Result Types
export interface JUnitTestSuite {
    name: string;
    tests: number;
    failures: number;
    errors: number;
    skipped: number;
    time: number;
    timestamp?: string;
    testCases: JUnitTestCase[];
}

export interface JUnitTestCase {
    name: string;
    classname: string;
    time: number;
    status: "passed" | "failed" | "error" | "skipped";
    failure?: JUnitFailure;
    error?: JUnitError;
    skipped?: string;
}

/** A <failure> or <error> element as fast-xml-parser returns it: bare text, or attributes plus text. */
export type JUnitOutcomeNode = string | { "@_message"?: string; "@_type"?: string; "#text"?: string };

export interface JUnitFailure {
    message: string;
    type: string;
    content: string;
}

export type JUnitError = JUnitFailure;

export interface JUnitTestResults {
    suites: JUnitTestSuite[];
    summary: {
        totalTests: number;
        totalFailures: number;
        totalErrors: number;
        totalSkipped: number;
        totalTime: number;
    };
    failedTests: Array<{
        suiteName: string;
        testName: string;
        className: string;
        message: string;
        type: string;
        details: string;
    }>;
}
