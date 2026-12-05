---
name: gocd-triage-failure
description: 'Use when a GoCD pipeline, stage, or job failed and the user wants to know why: a pasted GoCD URL, "why is the build red", "what broke", "is this test flaky". Finds the failing jobs, reads JUnit results before console logs, separates flaky from broken, and ties the first red run to its commit.'
---

# Triage a GoCD failure

Find out why a pipeline, stage, or job failed, and report the cause per failed job. This skill reads only. It does not fix code.

## 1. Locate the failed jobs

- Pasted URL: call `parse_gocd_url` first. It parses locally, makes no GoCD call, and returns the pipeline, counter, stage, and job it names.
- Job URL: you have the job. Go to step 2.
- Stage URL: call `get_stage_instance` and keep the jobs whose result is `Failed`.
- Pipeline URL: call `get_pipeline_instance` with its counter, find the failed stage, then `get_stage_instance` for its jobs.
- Pipeline name only: call `get_pipeline_history` for the latest counter, then continue as for a pipeline URL. `get_pipeline_instance` needs a counter.

## 2. Find the cause per job

1. Call `analyze_job_failures`. It finds JUnit reports, extracts failing tests with messages and stack traces, and scans the console for build errors. It usually answers the question.
2. When you need more detail on test failures, call `list_job_artifacts`. If a JUnit XML file exists, call `parse_junit_xml` on it. Prefer structured JUnit results over logs.
3. Call `get_job_console` only when neither gives a cause (a build or setup step failed before tests ran). Very large logs can fail while other tools still work; for example, behind AWS Lambda a response over 6 MB returns 502. Fall back to `analyze_job_failures` or JUnit when that happens.

Group failures that share a cause (the same error message, the same missing service) instead of listing each test.

## 3. Flaky or broken

Call `get_job_history` for the same job:

- It failed on this run, passed on earlier runs with the same code, and fails intermittently: flaky.
- It has failed on every run since a given counter: broken since that counter.

## 4. Tie it to a change

When the failure is broken, not flaky:

1. Call `get_pipeline_history` to find the last green run and the first red run.
2. Call `compare_pipeline_instances` between those two counters to list the commits and upstream runs that went in.

## Rules

- Call no trigger, cancel, pause, unpause, or rerun tool during triage. If the user then asks for a rerun or another change, follow the `gocd-safe-operations` skill.
- Quote evidence verbatim: test names, error messages, log lines. Do not paraphrase an error.

## Report

One block per failed job, or per group of jobs with the same cause:

- **Job:** pipeline / counter / stage / job
- **Cause:** one sentence
- **Evidence:** failing test names or log lines, verbatim
- **Class:** code, flaky, infrastructure (agent, network, disk), or configuration
- **First red run:** counter and the commits from `compare_pipeline_instances`, or "flaky, no single change"
