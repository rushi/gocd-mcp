# Elastic Agent Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose full agent records, elastic agent profiles, and cluster profiles as read-only MCP tools without leaking plugin credentials.

**Architecture:** A pure module masks plugin properties. `BoundGoCDClient` reads each plugin's metadata, masks, and joins profiles, clusters, and usages. A new `elastic-agents` tool area exposes four tools.

**Tech Stack:** TypeScript (ESM, NodeNext), Zod, got, es-toolkit, Vitest, nock.

**Spec:** `docs/elastic-agent-tools-design-2026-12-23.md`

## Global Constraints

- GET requests only, with the caller's bearer token. No status report pages, no cloud APIs.
- Accept versions: elastic profiles v2, cluster profiles v1, usages v1, plugin info v7, agents v7.
- Any doubt about a property's secrecy masks it: `{ key, isMasked: true }`.
- No test fixture holds a real value from a GoCD server.
- Never log or quote property values. Error text carries status and endpoint only.
- Work on branch `feat/elastic-agent-tools`, not `main`. No attribution lines in commits.
- Prettier: 4 spaces, 120 columns, double quotes. No lint suppressions.

## Review Focus

1. Caller cancels while plugin metadata is loading: the call rejects, it does not return a masked result. (Task 2)
2. A profile or cluster id contains a space or slash: it stays one URL segment. (Task 4)
3. The token can see a profile but not its cluster: that profile is fully masked, the others are unaffected. (Task 4)
4. A profile has no usages: `usages: []` and `totalJobCount: 0`, not an error. (Task 4)
5. GoCD sends no `_embedded` list or no `properties`: empty arrays, no crash. (Task 4)

## Files

| File                                             | Responsibility                                            |
| ------------------------------------------------ | --------------------------------------------------------- |
| `src/client/plugin-properties.ts` (new)          | Decide what is secret, mask it. No HTTP.                  |
| `src/client/types.ts`                            | Response and output types                                 |
| `src/client/gocd-client.ts`                      | Endpoints, joins, fallbacks                               |
| `src/tools/elastic-agents.ts` (new)              | Schemas, descriptions, dispatch                           |
| `src/tools/index.ts`                             | Registers the area                                        |
| `tests/unit/client/plugin-properties.test.ts` (new) | Masking rules                                          |
| `tests/unit/client/elastic-agents.test.ts` (new) | Elastic endpoints and fallbacks                           |

---

### Task 1: Mask plugin properties

**Files:**
- Create: `src/client/plugin-properties.ts`
- Modify: `src/client/types.ts`
- Test: `tests/unit/client/plugin-properties.test.ts`

**Interfaces:**
- Produces, in `types.ts`:

```ts
export interface PluginPropertyResponse { key: string; value?: string }
export type PluginProperty = { key: string; value: string } | { key: string; isMasked: true };
export interface PluginInfoResponse { id: string; extensions?: Array<Record<string, unknown>> }
```

- Produces, in `plugin-properties.ts`:

```ts
export function getSecureKeys(plugin: PluginInfoResponse): Set<string>;
/** `secureKeys` undefined means the plugin metadata could not be read, so every property is masked. */
export function maskProperties(properties: PluginPropertyResponse[] | undefined, secureKeys?: Set<string>): PluginProperty[];
```

- [ ] **Step 1: Write the failing tests**

```ts
const NO_SECURE_KEYS = new Set<string>();
const masked = (key: string) => ({ key, isMasked: true });

it("masks a key the plugin marks secure even when GoCD sends it as plain value", () => {
    expect(maskProperties([{ key: "Pin", value: "fake" }], new Set(["Pin"]))).toEqual([masked("Pin")]);
});

it.each([
    "AWSAccessKeyId", "AWSSecretAccessKey", "PrivateDockerRegistryAuthToken", "PrivateDockerRegistryPassword",
    "passphrase", "aws_credentials", "api_key", "privateKey",
    "Environment", "EnvironmentVariables", "LinuxUserdataScript", "LogOptions", "Command",
])("masks %s by name", (key) => {
    expect(maskProperties([{ key, value: "fake" }], NO_SECURE_KEYS)).toEqual([masked(key)]);
});

it.each(["KeyPairName", "PrivateDockerRegistryAuthType", "PrivateDockerRegistryUrl", "Image", "MaxMemory", "LinuxAmi"])(
    "keeps %s readable",
    (key) => {
        expect(maskProperties([{ key, value: "x" }], NO_SECURE_KEYS)).toEqual([{ key, value: "x" }]);
    },
);

it("omits an unset key, but reports an unset secure key as masked", () => {
    const properties = [{ key: "AMI" }, { key: "Command" }, { key: "Pin" }];
    expect(maskProperties(properties, new Set(["Pin"]))).toEqual([masked("Pin")]);
});

it("masks every key when secure keys are unknown", () => {
    expect(maskProperties([{ key: "Image", value: "x" }, { key: "AMI" }])).toEqual([masked("Image"), masked("AMI")]);
});

it("returns an empty list when GoCD sends no properties", () => {
    expect(maskProperties(undefined, NO_SECURE_KEYS)).toEqual([]);
});

it("collects secure keys from every settings block of every extension", () => {
    const configuration = (key: string, secure: boolean) => ({ key, metadata: { secure, required: false } });
    const plugin = {
        id: "p",
        extensions: [
            { type: "elastic-agent", cluster_profile_settings: { configurations: [configuration("A", true), configuration("B", false)] } },
            { type: "artifact", store_config_settings: { configurations: [configuration("C", true)] }, capabilities: {} },
        ],
    };
    expect(getSecureKeys(plugin)).toEqual(new Set(["A", "C"]));
    expect(getSecureKeys({ id: "p" })).toEqual(new Set());
});
```

- [ ] **Step 2: Run** `npx vitest run tests/unit/client/plugin-properties.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement both functions and the types**

Name rule, one case-insensitive pattern:

```ts
const SENSITIVE_KEY =
    /secret|token|password|passphrase|credential|access[-_]?key|api[-_]?key|private[-_]?key|environment|user[-_]?data|log[-_]?options|command/i;
```

`getSecureKeys` walks every plain-object value of an extension that has a `configurations` array, so new settings block names need no change here.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(client): mask secret plugin properties`

---

### Task 2: Mask artifact store properties

**Files:**
- Modify: `src/client/gocd-client.ts`, `src/client/types.ts`, `src/tools/artifacts.ts` (descriptions)
- Test: `tests/unit/client/config-endpoints.test.ts`

**Interfaces:**
- Consumes: `getSecureKeys`, `maskProperties`
- Produces, private on `BoundGoCDClient`:

```ts
/** Plugins whose metadata cannot be read are absent from the map, so callers mask all their properties. */
private async getSecureKeysByPlugin(pluginIds: string[]): Promise<Map<string, Set<string>>>;
```

- [ ] **Step 1: Write the failing tests** in `describe("artifact admin endpoints")`

```ts
const STORE = { ...LINKS, id: "s3", plugin_id: "p", properties: [{ key: "Bucket", value: "b" }, { key: "Pin", value: "fake" }] };
const PLUGIN = { id: "p", extensions: [{ store_config_settings: { configurations: [{ key: "Pin", metadata: { secure: true } }] } }] };

it("masks secure store properties and reads plugin info once for stores sharing a plugin", async () => {
    mockGet("/go/api/admin/artifact_stores", "v1").reply(200, { _embedded: { artifact_stores: [STORE, { ...STORE, id: "s4" }] } });
    mockGet("/go/api/admin/plugin_info/p", "v7").once().reply(200, PLUGIN);
    const properties = [{ key: "Bucket", value: "b" }, { key: "Pin", isMasked: true }];
    expect(await bound.listArtifactStores()).toEqual([
        { id: "s3", plugin_id: "p", properties },
        { id: "s4", plugin_id: "p", properties },
    ]);
});

it.each([403, 404, 406])("masks every store property when plugin info returns %i", async (status) => {
    mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, STORE);
    mockGet("/go/api/admin/plugin_info/p", "v7").reply(status, {});
    const store = await bound.getArtifactStore("s3");
    expect(store.properties).toEqual([{ key: "Bucket", isMasked: true }, { key: "Pin", isMasked: true }]);
});

it("rejects when the caller aborts while plugin info loads", async () => {
    const controller = new AbortController();
    const abortable = client.withToken(TOKEN, controller.signal);
    mockGet("/go/api/admin/artifact_stores/s3", "v1").reply(200, STORE);
    mockGet("/go/api/admin/plugin_info/p", "v7").reply(() => {
        controller.abort();
        return [200, PLUGIN];
    });
    await expect(abortable.getArtifactStore("s3")).rejects.toThrow();
});
```

The two existing store tests have no `properties`: add `mockGet("/go/api/admin/plugin_info/p", "v7").reply(200, { id: "p" })` to the list test, and expect `properties: []` in both. The single-store test has no `plugin_id`, so it makes no plugin request.

- [ ] **Step 2: Run** `npx vitest run tests/unit/client/config-endpoints.test.ts`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement**

Add `ArtifactStoreResponse { id: string; plugin_id?: string; properties?: PluginPropertyResponse[] }` and its masked output type. `getSecureKeysByPlugin` removes duplicate ids, fetches in parallel, and skips a failed plugin only when `this.signal?.aborted` is not true. Otherwise it rethrows.

Both descriptions in `artifacts.ts` end with: `Secret-looking property values are masked.`

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `fix(artifacts): mask secret store properties GoCD returns as plain text`

---

### Task 3: Return full agent records

**Files:**
- Modify: `src/client/gocd-client.ts` (delete `summarizeAgent`), `src/client/types.ts` (delete `AgentResponse`, `AgentSummary`), `src/tools/agents.ts`, `README.md`
- Test: `tests/unit/client/config-endpoints.test.ts`

**Interfaces:**
- Produces: `listAgents(): Promise<GocdDocument[]>`

- [ ] **Step 1: Replace the test** `summarizes agents with v7`

```ts
it("returns every agent field with v7 and drops _links", async () => {
    const agent = {
        uuid: "u1", hostname: "h1", ip_address: "10.0.0.1", sandbox: "/var/lib/go-agent", operating_system: "Linux",
        agent_version: "25.1.0", agent_bootstrapper_version: "25.1.0", agent_config_state: "Enabled",
        agent_state: "Building", build_state: "Building", free_space: 100, resources: [],
        environments: [{ name: "prod", origin: { type: "gocd" } }],
        elastic_plugin_id: "ecs", elastic_agent_id: "e1",
        build_details: { pipeline_name: "p", stage_name: "s", job_name: "j" },
    };
    const build_details = { ...LINKS, ...agent.build_details };
    mockGet("/go/api/agents", "v7").reply(200, { _embedded: { agents: [{ ...LINKS, ...agent, build_details }] } });
    expect(await bound.listAgents()).toEqual([agent]);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/unit/client/config-endpoints.test.ts`. Expected: FAIL, camelCase summary returned.

- [ ] **Step 3: Implement.** Return `_embedded.agents` unchanged. The `list_agents` description says it returns full records for static and elastic agents, including sandbox, versions, and elastic agent id, and keeps its current example phrasings. `get_agent` keeps only the "one known UUID" use. Update the README line to match.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(agents)!: return full agent records from list_agents`, body: `list_agents now uses GoCD's field names: ipAddress is ip_address, building is build_details.`

---

### Task 4: Read elastic profiles and clusters

**Files:**
- Modify: `src/client/gocd-client.ts`, `src/client/types.ts`
- Test: `tests/unit/client/elastic-agents.test.ts`

**Interfaces:**
- Consumes: `maskProperties`, `getSecureKeysByPlugin`
- Produces, in `types.ts`:

```ts
export interface ElasticAgentProfile { id: string; clusterProfileId: string; properties: PluginProperty[] }
export interface ElasticProfileUsage { pipeline: string; template?: string; jobCount: number }
export interface ElasticAgentProfileDetails extends ElasticAgentProfile {
    usages?: ElasticProfileUsage[]; totalJobCount?: number; usagesError?: string;
}
export interface ClusterProfile { id: string; pluginId: string; properties: PluginProperty[] }
export interface ClusterProfileDetails extends ClusterProfile { elasticAgentProfileIds?: string[]; profilesError?: string }
```

- Produces, on `BoundGoCDClient`:

```ts
listElasticAgentProfiles(): Promise<ElasticAgentProfile[]>
getElasticAgentProfile(profileId: string): Promise<ElasticAgentProfileDetails>
listClusterProfiles(): Promise<ClusterProfile[]>
getClusterProfile(clusterId: string): Promise<ClusterProfileDetails>
```

- [ ] **Step 1: Write the failing tests.** Same `BASE`, `TOKEN`, `mockGet`, and `beforeEach` as `config-endpoints.test.ts`. Fixtures: cluster `CI` on plugin `p` with `Region: "r"` and `Pin: "fake"`; profile `js` on `CI` with `Image: "img"`; plugin `p` marks `Pin` secure.

| Test                                                      | Mocked replies                                                 | Assertion                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| lists clusters from `_embedded.cluster_profiles`          | clusters v1, plugin v7                                         | `[{ id: "CI", pluginId: "p", properties: [Region "r", Pin masked] }]`                           |
| lists profiles from `_embedded.profiles`                  | profiles v2, clusters v1, plugin v7                            | `[{ id: "js", clusterProfileId: "CI", properties: [Image "img"] }]`                             |
| masks only the profile whose cluster is not visible       | profiles `js` on `CI`, `x` on `hidden`; clusters has `CI` only | `js` Image readable, `x` Image masked                                                           |
| masks all profiles when the cluster list fails            | clusters 403                                                   | resolves, every property masked                                                                 |
| groups usages by pipeline                                 | usages `a/build/unit`, `a/build/lint`, `b/test/e2e`            | `usages: [{ pipeline: "a", jobCount: 2 }, { pipeline: "b", jobCount: 1 }]`, `totalJobCount: 3`  |
| counts one pipeline across stages                         | usages `a/s1/unit`, `a/s2/unit`                                | `a` has `jobCount: 2`, `totalJobCount: 2`                                                       |
| returns zero for a profile no job uses                    | usages `[]`                                                    | `usages: []`, `totalJobCount: 0`, no `usagesError`                                              |
| carries the template name                                 | usage row with `template_name: "t"`                            | row has `template: "t"`                                                                         |
| keeps the profile when usages fail                        | usages 403                                                     | `usagesError` contains `403`, no `usages` or `totalJobCount`                                    |
| gets a cluster with its profile ids                       | cluster `CI`; profiles `js` on `CI`, `x` on `other`            | `elasticAgentProfileIds: ["js"]`                                                                |
| keeps the cluster when the profile list fails             | profiles 403                                                   | `profilesError` contains `403`, no `elasticAgentProfileIds`                                     |
| rejects when the main profile or cluster is missing       | main request 404                                               | `rejects.toMatchObject({ statusCode: 404 })` for both getters                                   |
| encodes ids                                               | `/go/api/elastic/profiles/a%20b%2Fc` and its usages path       | resolves with `id: "a b/c"`                                                                     |
| handles missing lists and properties                      | `{}` for both lists; a cluster without `properties`            | both lists `[]`; cluster `properties: []`                                                       |
| rejects when aborted during usages                        | usages reply aborts the controller                             | rejects, as in Task 2                                                                           |

- [ ] **Step 2: Run** `npx vitest run tests/unit/client/elastic-agents.test.ts`. Expected: FAIL, methods missing.

- [ ] **Step 3: Implement the four methods**

Paths are the ones in the spec, built with `encodeURIComponent`. Independent requests run in parallel. `getElasticAgentProfile` reads its one cluster by id, and the list method reads the cluster list once. Every optional request uses the Task 2 abort rule: rethrow when aborted, otherwise fall back. `usagesError` and `profilesError` hold the error's `message`. Usage rows keep GoCD's order of first appearance.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(client): read elastic agent and cluster profiles`

---

### Task 5: Expose the tools

**Files:**
- Create: `src/tools/elastic-agents.ts`
- Modify: `src/tools/index.ts`, `README.md`, `CLAUDE.md` (area list, version table)
- Test: `tests/unit/tools/tool-handlers.test.ts`

**Interfaces:**
- Consumes: the four Task 4 methods
- Produces: `elasticAgentTools: ToolDefinition[]`, `handleElasticAgentTool(client, toolName, args): Promise<ToolResult>`, area name `"elastic agent"`

- [ ] **Step 1: Write the failing tests.** Add the four methods to the shared mock client, then:

```ts
it.each([
    ["list_elastic_agent_profiles", {}, "listElasticAgentProfiles", []],
    ["get_elastic_agent_profile", { profileId: "js" }, "getElasticAgentProfile", ["js"]],
    ["list_cluster_profiles", {}, "listClusterProfiles", []],
    ["get_cluster_profile", { clusterId: "CI" }, "getClusterProfile", ["CI"]],
] as const)("%s calls the client", async (name, args, method, expected) => {
    const result = await handleElasticAgentTool(client, name, args);
    expect(result.isError).toBeUndefined();
    expect(client[method]).toHaveBeenCalledWith(...expected);
});

it("maps a forbidden cluster to FORBIDDEN", async () => {
    vi.mocked(client.getClusterProfile).mockRejectedValue(new GocdApiError(403, "Forbidden", "x"));
    const result = await handleElasticAgentTool(client, "get_cluster_profile", { clusterId: "CI" });
    expect(result.content[0].text).toContain("FORBIDDEN");
});
```

Add the four names to the `registers each tool name once` list.

- [ ] **Step 2: Run** `npx vitest run tests/unit/tools/tool-handlers.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement**, following `src/tools/artifacts.ts`. Descriptions:

```
list_elastic_agent_profiles: List elastic agent profiles with their cluster and settings (image, CPU, memory, spot use). Use for 'which elastic profiles exist' or 'which profiles use this image'. For agents running now use list_agents. Secret-looking values are masked.
get_elastic_agent_profile: Get one elastic agent profile with its settings and the pipelines whose jobs use it, with job counts. Use for 'what image or memory does this profile use' or 'which pipelines use this profile'. A job's profile id is elastic_profile_id in get_pipeline_config. Secret-looking values are masked.
list_cluster_profiles: List elastic agent clusters with their plugin and settings. Use for 'which clusters are configured' or 'how many instances can the cluster start'. Shows configuration, not running instances. Secret-looking values are masked.
get_cluster_profile: Get one cluster profile with its settings and the ids of its elastic agent profiles. Use for 'which AMI or instance type does the cluster use' or 'when are idle instances terminated'. Shows configuration, not running instances. Secret-looking values are masked.
```

`CLAUDE.md` table rows: elastic agent profiles v2, cluster profiles v1, elastic profile usages (internal) v1, plugin info v7 (GoCD 20.8.0 and later, older servers get masked values).

- [ ] **Step 4: Verify everything**

Run: `npm test`, `npx tsc --noEmit`, `npx prettier --check src`. Expected: all pass.

- [ ] **Step 5: Check against a live server.** The user points an MCP client at `npm run dev` with their own token. Call `list_agents` and the four new tools. Expected: no `UNAUTHORIZED`; `get_cluster_profile` shows `isMasked: true` for `AWSAccessKeyId`, `AWSSecretAccessKey`, `PrivateDockerRegistryAuthToken`, and `PrivateDockerRegistryPassword`. Run this only after the masking tests pass, and record key names, never values.

- [ ] **Step 6: Commit** `feat(tools): add elastic agent and cluster profile tools`
