# Phase 13: incident lifecycle and recovery audit

The existing v1 incident ID still identifies one monitoring-round snapshot. The SQLite ledger adds a separate recurrence signature for partial-outage observations. It matches exact sets of failing cohort dimensions and normalized symptom/source pairs, within the same mode, collection configuration or fixture scenario, journey, check, and active source type. Known application revisions must match. Unknown revisions only correlate inside one workflow thread; missing failure codes do not correlate across occurrences. A change to the failing cohort set creates a separate signature. A matching signature means repeated comparable symptoms, **not** a confirmed common cause or a duplicate repair authorization.

Each occurrence retains its original incident, linked observations, cohort and revision metadata, and its own ledger of recorded decisions. Triage and investigation record their progress; reproduction, candidate and verification receipts are checked by the existing worker gates before recording success states. Escalation records the gate reason. Awaiting review is synthetic with current workers; authorized collection still cannot dispatch repair. The ledger does not infer closure from healthy checks or mutate the v1 incident contract. All-tested failures and isolated complaints remain collection assessments rather than v1 incident snapshots.

Recovery history comes from workflow invocation and actual execution paths: a different process instance reentering a known workflow, resume attempts, Omega/local receipt reuse, Omega starting a new attempt, and worker lookup resolution or failure. A process restart record does not say why the prior process stopped; replay after a clean exit is distinct from proving a crash. Worker retries still use lookup-only reconciliation on pending dispatch. Audit history is workflow-wide and linked to each selected round. Checkpoints alone never produce recovery events. Pre-Phase-13 records have no historical restart audit; replay can register observations and findings, but does not invent historical worker transitions.

## Run and inspect on Windows PowerShell

```powershell
npm.cmd run build
$env:NIGHTSHIFT_SCENARIO = 'india-android'
$env:NIGHTSHIFT_WORKER_PROFILE = 'success'
$env:NIGHTSHIFT_ROUNDS = '2'
$env:NIGHTSHIFT_INTERVAL_MS = '1000'
$env:NIGHTSHIFT_WORKFLOW_ID = "history-$([guid]::NewGuid().ToString('N'))"
npm.cmd run integrate
npm.cmd run integrate
npm.cmd run dashboard
```

Open http://127.0.0.1:4317/. Select a round and expand **Incident history** in Incidents. **Agent Activity** and **Morning Report** show the persisted replay events; the second `integrate` command is a fresh process replay, not a crash demonstration. The automated worker restart test kills the original process after synthetic repair acceptance and verifies that a fresh process audits its lookup, reuses completed work, and does not submit another repair. Use one runner per workflow ID and keep the SQLite files together.
