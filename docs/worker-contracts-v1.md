# Worker handoff v1 (for Kushal)

These are the integration payloads used by the [Phase 7 synthetic orchestrator](worker-integration.md), not implemented production workers or actual run results. The TypeScript definitions are in [`src/contracts/worker-v1.ts`](../src/contracts/worker-v1.ts). They reuse the [v1 cohort contract](monitoring-v1.md) without changing monitoring records. Example IDs, repositories, checks, evidence and revisions below are synthetic.

## Shared rules

- Send `schema_version: 1`, `run_id`, `incident_id`, and a stable `idempotency_key`. Reuse the key and original input when retrying or reconciling the same operation. Allocate a different key for changed inputs (including a new revision or check). A caller can derive the key with Phase 4's `operationId` from the run, incident, and a stable step ID identifying the specific operation. Look up the prior receipt before repeating an action with side effects.
- `revision`, `base_revision` and `candidate_revision` contain the authorized repository identifier and full immutable `commit_sha`. A branch name or a PR is not a revision. The worker must verify the actual checkout before attributing results to a SHA.
- Evidence references are opaque IDs for observations in the same run or sanitized artifact references. Store artifacts separately; do not put credentials, raw private logs, or executable instructions in evidence. Check IDs and reproduction references are registry identifiers, not shell commands supplied by an LLM.
- Shared failure codes are `tool_unavailable`, `timeout`, `invalid_input`, `execution_error`, and `retry_requested`. Treat `retry_requested` as a state for the caller's bounded policy, not an automatic retry or evidence that a check passed. Handle unexpected schema versions as unsupported. These TypeScript types do not themselves validate JSON received over a transport.

## Reproduction result

Use `reproduced` only when the target failure is observed and the distinct control passes on the specified revision. Use `not_reproduced` when the scenario truly ran but the issue did not recur, `inconclusive` when evidence or a control is insufficient, and `blocked`/`failed` with a failure code when execution cannot establish a verdict. `actual: null` means no valid observed outcome.

```json
{
  "schema_version": 1, "run_id": "synthetic-run", "incident_id": "synthetic-incident",
  "idempotency_key": "synthetic-reproduce-key", "reproduction_id": "synthetic-repro-1",
  "test_id": "checkout-submit", "revision": { "repository": "synthetic/nightmart", "commit_sha": "1111111111111111111111111111111111111111" },
  "cohort": { "schema_version": 1, "journey": "checkout", "region": null, "device": "mobile", "os": null, "browser": "chromium", "simulated": true },
  "control_cohort": { "schema_version": 1, "journey": "checkout", "region": null, "device": "desktop", "os": null, "browser": "chromium", "simulated": true },
  "expected": "Mock checkout completes", "actual": "Synthetic mobile checkout failed",
  "status": "reproduced", "control_result": "pass", "failure_code": null,
  "evidence_refs": [{ "kind": "observation", "ref": "synthetic-checkout-mobile-1" }, { "kind": "artifact", "ref": "fixture:synthetic-control-result" }]
}
```

## Repair task

Send `requested` with a reproduction reference, authorized base SHA, authorized isolated branch, bounded constraints, required checks and positive attempt limit. `candidate_ready` means a candidate commit exists, not that it passed verification. `blocked` and `failed` require a failure code and do not authorize deployment. The example has no candidate or PR yet.

```json
{
  "schema_version": 1, "run_id": "synthetic-run", "incident_id": "synthetic-incident",
  "idempotency_key": "synthetic-repair-key", "task_id": "synthetic-repair-1",
  "reproduction_ref": "synthetic-repro-1", "base_revision": { "repository": "synthetic/nightmart", "commit_sha": "1111111111111111111111111111111111111111" },
  "branch": "synthetic/checkout-fix", "failure_summary": "Mock checkout fails on the tested mobile cohort",
  "constraints": ["Only the authorized test repository and branch", "No deployment or unrelated changes"],
  "acceptance_check_ids": ["checkout-mobile", "checkout-desktop-control", "checkout-regression"], "attempt_limit": 1,
  "status": "requested", "candidate_revision": null, "pr_ref": null, "failure_code": null,
  "evidence_refs": [{ "kind": "artifact", "ref": "fixture:synthetic-reproduction" }]
}
```

## Verification result

Record targeted, control and regression check results separately against one exact candidate SHA. Every required check must pass and the required Sonar gate must pass on that revision for `verified_awaiting_review`. Any failure is `failed`; a missing dependency/check can be `blocked` and an unfinished check can be `pending`. Neither a missing check nor a pending or unavailable gate is a pass. The caller/worker must enforce the required check set and check outcomes; the types alone cannot establish a complete or passing set.

```json
{
  "schema_version": 1, "run_id": "synthetic-run", "incident_id": "synthetic-incident",
  "idempotency_key": "synthetic-verify-key", "verification_id": "synthetic-verification-1",
  "candidate_revision": { "repository": "synthetic/nightmart", "commit_sha": "2222222222222222222222222222222222222222" },
  "targeted_checks": [{ "check_id": "checkout-mobile", "result": "pass", "evidence_refs": [{ "kind": "artifact", "ref": "fixture:synthetic-mobile-result" }] }],
  "healthy_control_checks": [{ "check_id": "checkout-desktop-control", "result": "pass", "evidence_refs": [{ "kind": "artifact", "ref": "fixture:synthetic-control-result" }] }],
  "regression_checks": [{ "check_id": "checkout-regression", "result": "not_run", "evidence_refs": [] }],
  "sonar_gate": "pending", "verdict": "pending", "failure_code": null, "timestamp": "2026-12-19T01:05:00.000Z",
  "evidence_refs": [{ "kind": "artifact", "ref": "fixture:synthetic-check-summary" }]
}
```
