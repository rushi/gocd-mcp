# Elastic agent tools design

Read-only tools for the data on GoCD's Agents page and Elastic Agents Configuration page, using only what the caller's API token can fetch.

**Non-goals:** the plugin status report pages, AWS or any other cloud API, environments, and any create, update, or delete.

## Approaches

| Approach                 | Trade-off                                                                                   | Outcome  |
| ------------------------ | ------------------------------------------------------------------------------------------- | -------- |
| GoCD API with user token | Works for every elastic plugin. No instance capacity or pending task data.                  | Picked   |
| Query AWS ECS            | Has capacity and tasks. Needs server-held AWS credentials and supports one plugin.          | Rejected |
| Read status report HTML  | Same data as the page. In the GoCD 25.1.0 source, `/admin/**` pages take no bearer token.   | Rejected |

## Architecture

```
src/tools/elastic-agents.ts       new area, registered in toolAreas
src/client/gocd-client.ts         new BoundGoCDClient methods, listAgents returns full records
src/client/plugin-properties.ts   new, turns plugin properties into masked output
```

| Endpoint                                      | Accept | GoCD floor     |
| --------------------------------------------- | ------ | -------------- |
| `/elastic/profiles`, `/elastic/profiles/:id`  | v2     | 19.8.0         |
| `/admin/elastic/cluster_profiles`, `/:id`     | v1     | 19.8.0         |
| `/internal/elastic/profiles/:id/usages`       | v1     | 19.8.0         |
| `/admin/plugin_info/:id`                      | v7     | 20.8.0         |

The list payloads differ: elastic profiles are in `_embedded.profiles`. Cluster profiles are in `_embedded.cluster_profiles`, although the API docs show `profiles`.

## Components

```ts
AgentSummary                      // removed with summarizeAgent

Agent                             // list_agents, same record as get_agent
  uuid, hostname, ip_address, sandbox, operating_system
  agent_version, agent_bootstrapper_version
  agent_config_state, agent_state, build_state, free_space
  resources, environments, build_details
  elastic_plugin_id, elastic_agent_id      // elastic agents only

PluginProperty                    // unset, non-secure keys are omitted
  { key: string, value: string } | { key: string, isMasked: true }

ElasticAgentProfile
  id: string
  clusterProfileId: string
  properties: PluginProperty[]

ElasticProfileUsage               // one row per pipeline
  pipeline: string
  template?: string
  jobCount: number

ClusterProfile
  id: string
  pluginId: string
  properties: PluginProperty[]
```

| Tool                          | Arguments   | Returns                                             |
| ----------------------------- | ----------- | --------------------------------------------------- |
| `list_agents` (changed)       | none        | `Agent[]`, static and elastic                       |
| `list_elastic_agent_profiles` | none        | `ElasticAgentProfile[]`                             |
| `get_elastic_agent_profile`   | `profileId` | `ElasticAgentProfile & { usages, totalJobCount }`   |
| `list_cluster_profiles`       | none        | `ClusterProfile[]`                                  |
| `get_cluster_profile`         | `clusterId` | `ClusterProfile & { elasticAgentProfileIds }`       |

Descriptions route "what image or memory does this profile use", "which pipelines use this profile", "how many instances can the cluster start", and "which AMI or instance type". Live agents stay with `list_agents`.

Usage rows count job configurations, not runs:

```
[a/build/unit, a/build/lint, b/test/e2e]  ->  a: 2, b: 1   total 3   check 2 + 1 = 3
[a/s1/unit, a/s2/unit]                    ->  a: 2         total 2   check 2 = 2
[]                                        ->  no rows      total 0   check 0 = 0
```

## Data flow

```
list or get profile
  -> plugin id: cluster profile has it
                elastic profile looks it up through clusterProfileId
  -> GET plugin_info once per distinct plugin id in this tool call
  -> maskProperties(properties, secureKeys)
  -> formatJsonResponse
```

GoCD can return a key the plugin marks secure as plain `value` instead of `encrypted_value`, so dropping `encrypted_value` is not enough. A property is masked when any of these holds:

```
plugin_info metadata.secure is true for the key
key matches secret | token | password | passwd | passphrase | credential
            | access key | api key | private key | ssh key
key matches environment | userdata | log options | command
            | pod configuration                  // free text that can hold secrets
plugin_info could not be read                                   // mask every key
```

`KeyPairName` and `PrivateDockerRegistryAuthType` stay readable. `AWSAccessKeyId` and `PrivateDockerRegistryAuthToken` do not.

## Error handling

```
plugin_info 403, 404, 406, or network error  -> mask every value, tool still succeeds
cluster profile lookup fails for an elastic profile -> mask every value, tool still succeeds
usages fails                                 -> omit usages and totalJobCount, add usagesError
elastic profile list fails in get_cluster_profile -> omit ids, add profilesError
main profile or cluster request fails        -> formatToolError, as other tools do
abort signal fires                           -> propagate, never treated as a fallback
```

## Decisions

1. **Mask on metadata and key name.** Rejected metadata alone: the ECS plugin does not mark `PrivateDockerRegistryAuthToken` secure.
2. **Hide values when metadata is missing.** On GoCD 19.8 to 20.7 every value is masked. Rejected older `plugin_info` versions as a fallback to avoid version probing.
3. **A secure key is always `isMasked: true`, set or not.** `sanitizeGocdJson` has already removed `encrypted_value`, so the two cases look the same. Rejected changing the shared sanitizer.
4. **Group usages by pipeline.** One observed profile has 1334 job rows across 74 pipelines. Rejected raw rows.
5. **Use the internal usages endpoint.** It is undocumented but present in 19.8.0 and 25.x. Rejected scanning every pipeline config.
6. **Apply the same masking to `list_artifact_stores` and `get_artifact_store`.** They return plugin properties in the same shape and carry a plugin id. Rejected leaving them, since their description promises redaction.
7. **`list_agents` returns every field GoCD sends, in GoCD's snake_case names.** Only `_links` is dropped, by the shared sanitizer. This renames existing output fields (`ipAddress` becomes `ip_address`, `building` becomes `build_details`). Rejected adding fields to the camelCase summary: it would miss fields GoCD adds later.

## Tests

`nock` client tests cover each Accept version, both `_embedded` keys, and the usage examples above. Masking tests cover each rule, the two readable keys, and the fail-closed path. Handler tests cover partial failures. No test fixture uses a real value from a GoCD server.

The README tool list and the version table in `CLAUDE.md` gain the new entries.
