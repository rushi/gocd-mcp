---
name: gocd-safe-operations
description: Use before triggering, cancelling, pausing, or unpausing a GoCD pipeline or stage, or re-running failed or selected jobs. Confirms the exact target and its current state first, makes one change at a time, and checks the result.
---

# Change GoCD state safely

These tools change what GoCD runs: `trigger_pipeline`, `trigger_stage`, `cancel_stage`, `pause_pipeline`, `unpause_pipeline`, `run_failed_jobs`, `run_selected_jobs`. Call one only when the user asked for that change. A question such as "why did this fail" is not a request to rerun it.

## Before the change

1. Read the current state:
    - Pipeline: `get_pipeline_status` for paused, locked, and schedulable.
    - Stage run: `get_stage_instance` for its result and whether it is still running.
2. Restate the exact target to the user: pipeline, counter, stage, stage counter, and job names. Resolve "latest" to a counter first.
3. Stop and tell the user when the state blocks the change: `trigger_pipeline` on a paused pipeline, `run_failed_jobs` on a stage that is still running.
4. Before `trigger_pipeline`, record the latest pipeline history and counter as a baseline. Before `trigger_stage`, record the existing stage counter for the targeted pipeline run.

## Pick the right tool

- Rerun failures: prefer `run_failed_jobs` over `trigger_stage`. It reruns only the failed jobs and keeps passed ones. The stage must be completed; cancelling it first is a separate change the user has to ask for.
- Rerun specific jobs: `run_selected_jobs` with the job names the user gave.
- Pause: pass `pauseCause` to `pause_pipeline` with the user's reason, so others see why.

## One change at a time

Make one change per request. Never chain changes, such as cancel then trigger or unpause then trigger, unless the user asked for each one.

## After the change

- `trigger_pipeline`: scheduling is asynchronous and returns no run counter. Check `get_pipeline_history` against the baseline, then identify a run only if evidence links it to this request; a newer counter alone cannot distinguish concurrent triggers. If no such evidence is available, report accepted/pending without attributing a run.
- `trigger_stage`: a rerun creates a new stage counter. Use `get_pipeline_instance` or `get_stage_history` to discover executions for the targeted pipeline run after the baseline, then inspect the identified new instance with `get_stage_instance`. If multiple executions or other evidence leave attribution uncertain, report the observed executions and uncertainty rather than claiming which belongs to the request; if none appears, report accepted/pending.
- Other tools: read the relevant state again with `get_pipeline_status` or `get_stage_instance` and report it.
- If the call failed, report the error verbatim. Do not retry with different arguments without asking.
