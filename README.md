# GoCD MCP Server

An MCP (Model Context Protocol) server that exposes the [GoCD](https://www.gocd.org/) REST API as tools for AI assistants. Use it to query and manage pipelines, stages, and jobs.

## Quick start

You need Node.js `^24.22.1` or `>=26.12.1`, and GoCD 19.8.0 or later. `trigger_stage` needs GoCD 20.1.0, `compare_pipeline_instances` 20.2.0, `get_pipeline_config` 20.8.0, and the other stage tools 20.9.0; [Development](docs/development.md#gocd-api-compatibility) lists each tool's minimum.

1. Install dependencies.

    ```bash
    npm install
    ```

2. Create `.env` with your GoCD URL.

    ```env
    GOCD_SERVER_URL=https://your-gocd-server.com
    MCP_HOST=0.0.0.0
    MCP_PORT=3000
    ```

3. Start the server.

    ```bash
    npm run dev
    ```

4. Verify the health endpoint.

    ```bash
    curl http://localhost:3000/health
    ```

The MCP endpoint is `http://localhost:3000/mcp`. Each user supplies a GoCD API token as `Authorization: Bearer YOUR_GOCD_API_TOKEN`. The server holds no shared token.

See [Configuration](docs/configuration.md) for TLS certificates, all environment variables, and debug logging.

## Available tools

### Pipeline management

- `list_pipelines` - Browse pipelines with their groups and pause status
- `search_pipelines` - Find pipelines by name or group substring; covers all pipelines with admin rights, your visible pipelines otherwise
- `get_pipeline_status` - Check whether a pipeline is running, paused, or locked
- `get_pipeline_history` - View recent pipeline runs and results
- `get_pipeline_instance` - Get details for a pipeline run
- `trigger_pipeline` - Start a pipeline run
- `pause_pipeline` / `unpause_pipeline` - Control pipeline scheduling
- `compare_pipeline_instances` - List commits and upstream runs between two pipeline runs
- `get_pipeline_config` - Read a pipeline's materials, stages, jobs, and variables (admin)
- `list_pipeline_groups` / `get_pipeline_group` - Group membership and authorization (admin)

### Stage operations

- `get_stage_instance` - View stage details, jobs, and status
- `get_stage_history` - Past runs of one stage, with cursor pagination
- `trigger_stage` - Trigger or retry a stage
- `run_failed_jobs` - Rerun only the failed jobs of a completed stage
- `run_selected_jobs` - Rerun named jobs of a completed stage
- `cancel_stage` - Stop a running stage

### Materials and agents

- `list_materials` - Every configured material with its fingerprint
- `get_material_modifications` - Latest commits GoCD has seen for a material
- `list_agents` / `get_agent` - Full agent records, static and elastic: state, versions, disk space, resources, and current job
- `get_agent_job_run_history` - Jobs an agent has run

### Elastic agents

Secret-looking setting values are masked. On GoCD older than 20.8.0 every setting value is masked.

- `list_elastic_agent_profiles` - Elastic agent profiles with image, CPU, memory, and other settings
- `get_elastic_agent_profile` - One profile, with the pipelines whose jobs use it
- `list_cluster_profiles` / `get_cluster_profile` - Cluster settings such as instance type, limits, and idle timeouts

### Server health

- `get_server_health_messages` - Server-wide errors and warnings, the same list the UI's "Error and warning messages" modal shows (failed material checks, hung jobs)

### Artifact configuration (admin)

- `list_artifact_stores` / `get_artifact_store` - External artifact store plugins
- `get_artifact_config` - Artifact directory and purge thresholds

### Job analysis

- `parse_gocd_url` - Extract pipeline, stage, and job details from GoCD URLs
- `analyze_job_failures` - Analyze test results and console logs
- `get_job_history` - View job execution history
- `get_job_instance` - Check job status and details
- `get_job_console` - Read build logs and errors
- `list_job_artifacts` - Browse job artifacts
- `get_job_artifact` - Download an artifact
- `parse_junit_xml` - Extract test results from JUnit XML

### Example queries

- "Get all errors for this job <url>"
- "Show me why the build failed"
- "List all pipelines"
- "Trigger the deployment stage"

## Skills

The server also serves workflow skills through the MCP Skills extension (`io.modelcontextprotocol/skills`). A client that supports it loads a skill's instructions only when a task needs them.

- `gocd-triage-failure` (`skill://gocd-triage-failure/SKILL.md`): why a pipeline, stage, or job failed. Reads JUnit results before console logs, separates flaky from broken, and lists candidate commits between the last passing and first failing run when both job boundaries are known and their pipeline counters differ. Reruns within the same pipeline counter are reported as a limitation.
- `gocd-safe-operations` (`skill://gocd-safe-operations/SKILL.md`): checks the target and its state before a trigger, cancel, pause, unpause, or rerun, makes one change at a time, and reports the result.

Claude Code v2.1.331 and later lists them as `<server-name>:gocd-triage-failure` and `<server-name>:gocd-safe-operations`. Team and Enterprise organizations must turn on Skills over MCP first. See [Client setup](docs/clients.md#skills-in-claude-code).

## Connect an AI client

Point your MCP client at `/mcp` and include your GoCD Bearer token. See [Client setup](docs/clients.md) for Claude Code, Codex, and GitHub Copilot examples.

## Deployment

Build and run the Fastify Docker image:

```bash
docker build --pull -t gocd-mcp .
docker run -d --name gocd-mcp --env-file=.env -p 3000:3000 gocd-mcp
```

See [Deployment](docs/deployment.md) for Docker options and the [Lambda guide](docs/lambda-deployment.md) for stateless AWS Lambda deployment.

## Development

```bash
npm test
npm run build
```

See [Development](docs/development.md) for the inspector, API versions, and debug workflows. If something goes wrong, see [Troubleshooting](docs/troubleshooting.md).

## Author

Rushi Vishavadia
