# Phase 7: durable worker integration (synthetic only)

The Omega workflow uses the existing [monitoring v1](monitoring-v1.md) and [worker v1](worker-contracts-v1.md) records. The TypeScript [adapter ports](../src/workflows/worker-ports.ts) use those payloads and add a read-only `lookup(idempotencyKey)` for reconciliation. The ports are in-process interfaces, not an agreed NightMart endpoint, Playwright command, or Tirion transport.

## Progression and gates

1. Deterministic detection produces a potential partial outage. Investigation must link failing and healthy observations to that incident before a worker is called. Healthy rounds call no workers.
2. The independent reproduction adapter receives the authorized base revision, affected cohort, distinct control cohort, case ID and evidence references. Repair requires the matching `reproduced` receipt, an observed failure, a passing control, and an artifact reference. Failed or inconclusive reproduction is escalated.
3. The repair adapter receives a bounded request with the reproduction reference, base revision, branch, acceptance check IDs and an attempt limit of one. An accepted candidate must be a different full revision in the same repository. These fixtures never return a PR reference.
4. A separate verifier receives the exact candidate revision and required targeted, healthy-control, and regression check sets. A passing result requires every required check, supporting evidence, and a passing quality gate on that revision. Failed, pending, unavailable, incomplete or wrong-revision results escalate. Nothing is merged or deployed.

The only success status in this runner is `synthetic_verified_awaiting_review`. All worker outcomes, commit SHAs, gate values and artifact references in this workflow are fixtures. **No GitHub PR, SonarQube result, NightMart run, Playwright test, or Tirion repair is generated or verified.** The distinct adapter IDs test control flow, not real trust separation between workers.

## Windows PowerShell

```powershell
npm.cmd run build
$env:NIGHTSHIFT_WORKFLOW_ID = 'worker-demo-01'
$env:NIGHTSHIFT_SCENARIO = 'repeated'
$env:NIGHTSHIFT_ROUNDS = '1'
$env:NIGHTSHIFT_WORKER_PROFILE = 'success'
npm.cmd run integrate
```

This command is offline and needs no credentials. For a different profile, use a new workflow ID. Profiles: `success`, `not-reproduced`, `unhealthy-control`, `verification-failed`, `gate-pending`, `gate-unavailable`, and `missing-check`. Read `worker_outcomes` for the decision and escalation stage; a command that records an escalation can still finish normally. Recurring runs use the existing monitoring interval settings. The normal monitoring and live-investigation commands do not dispatch workers.

## Recovery and handoff constraints

Keep the same working directory, workflow ID, plan and profile to resume. `runs/synthetic-integration/` contains Omega's journal, the incident database with local checkpoints and worker receipts, and a separate synthetic worker acceptance database. They are ignored by Git. Do not run the same workflow ID concurrently.

- An operation key is derived from the run, incident and worker stage. The local checkpoint also binds the original adapter plan and request. A completed Omega task replays its result; a completed local checkpoint returns its stored receipt if Omega had not yet saved the task result.
- The first attempt submits once. A resumed pending operation uses **lookup only**, never a blind resend. Missing or inconclusive receipts escalate for human reconciliation, and the workflow has no automatic resubmit loop. The worker must durably register the same key before acting and return the receipt for that key. An eventual real adapter must honor cancellation/timeouts and validate its transport payloads against v1; these local tests do not establish those properties for another system.
- The restart test kills one Node process after the synthetic repair acceptance is committed but before the caller receives it. A new process finds the started Omega repair task, looks up the original key, and submits verification without another repair request. This proves local orchestration recovery against this synthetic adapter, not exactly-once behavior from a real repair service.
