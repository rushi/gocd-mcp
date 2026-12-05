---
name: gocd-triage-failure
description: 'Use when a GoCD pipeline, stage, or job failed and the user wants to know why: a pasted GoCD URL, "why is the build red", "what broke", "is this test flaky". Finds failing jobs, inspects test and console evidence, and compares the affected job’s passing and failing runs.'
---

# Triage a GoCD failure

Find out why a pipeline, stage, or job failed, and report the cause per failed job. This skill reads only. It does not fix code.

## 1. Locate the failed jobs

- Pasted URL: call `parse_gocd_url` first. It parses locally, makes no GoCD call, and returns the pipeline, counter, stage, and job it names.
- Job URL: you have the job. Go to step 2.
- Stage URL: call `get_pipeline_instance` and use its embedded stage jobs only if the stage counter matches the URL. Otherwise call `get_stage_instance` for the requested stage counter; if its v3 API is unavailable, report that limitation rather than inspecting a different run.
- Pipeline URL: call `get_pipeline_instance` with its counter and use the failed jobs embedded in its stages; this avoids requiring the stage instance v3 API on GoCD 20.1–20.8.
- Pipeline name only: use `get_pipeline_history` to locate the failed run the user requested, then continue as for a pipeline URL. If the intended run is ambiguous, ask which counter to investigate; do not assume the latest run failed or is the intended one.

## 2. Find the cause per job

1. Call `analyze_job_failures`. It extracts failures from JUnit reports when present; it scans the console only when no JUnit report is found.
2. When you need more detail on test failures, call `list_job_artifacts` and `parse_junit_xml` on the relevant JUnit XML file. Prefer structured JUnit results for test failures.
3. Inspect `get_job_console` for other build or setup errors even when JUnit found failures. Very large logs can fail; if so, use the available `analyze_job_failures` or JUnit results and report that the console could not be inspected.

Group failures that share a cause (the same error message, the same missing service) instead of listing each test.

## 3. Flaky or broken

Call `get_job_history` for the same job:

- It failed on this run, passed on earlier runs with the same code, and fails intermittently: evidence of flakiness.
- It has failed on every observed execution since a given execution: consistently failing since then; distinguish missing or truncated history from a known boundary.

## 4. Tie it to a change

For a consistently failing job, use `get_job_history` to identify the last passing execution and first failing execution of that same job, including pipeline and stage counters. Compare their pipeline counters with `compare_pipeline_instances` only when both boundaries are known and the pipeline counters differ. The comparison lists candidate changes, not proof of cause; correlate them with failure evidence before attributing causation. If the boundary is unknown or both executions are reruns within the same pipeline counter, report that limitation and the available evidence instead of claiming a change boundary.

## Rules

- Call no trigger, cancel, pause, unpause, or rerun tool during triage. If the user then asks for a rerun or another change, follow the `gocd-safe-operations` skill.
- Quote evidence verbatim: test names, error messages, log lines. Do not paraphrase an error.

## Report

One block per failed job, or per group of jobs with the same cause:

- **Job:** pipeline / counter / stage / job
- **Cause:** one sentence, or unknown if the evidence does not establish one
- **Evidence:** failing test names or log lines, verbatim; note any unavailable console
- **Class:** code, flaky, infrastructure (agent, network, disk), configuration, or unknown
- **Job boundary:** last passing and first failing executions and candidate changes, if known; otherwise state the uncertainty
