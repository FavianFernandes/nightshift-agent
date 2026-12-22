# Phase 5: durable Omega monitoring

The installed `@future-agi/omega-sdk` 1.5.0 supplies `agent`, `tool` and `runAgent`. The matching public `@future-agi/omega-core` 1.5.0 package supplies `entrypoint`, `task`, and `SqliteOmegaDurableTaskJournalStore`; the SDK facade does not export those workflow APIs. The monitoring workflow uses these real APIs, not a mock scheduler or mock journal.

| Role | Structured input and output |
| --- | --- |
| Monitor | Reads the selected synthetic fixture, normalizes it to the current run, and persists v1 observations and evidence references. Returns the deduplicated observations. |
| Triage | Runs the existing deterministic detector on the monitor's output and persists the resulting v1 incident snapshots. Returns the incidents. |
| Investigator | Receives the triage incidents and monitor observations. Validates the linked failing and healthy evidence, leaves untested scope unknown, and does not assert root cause. Returns findings journaled by Omega. |

Each SDK agent invokes one read-only role tool using a keyless scripted model. The tools and handoffs are real; model responses are scripted and the source observations are synthetic, not NightMart measurements. The separate Groq/OpenAI `test:live` command remains available but is not called by this workflow.

## Start and resume on Windows PowerShell

```powershell
npm.cmd run build
$env:NIGHTSHIFT_WORKFLOW_ID = 'checkout-demo-01'
$env:NIGHTSHIFT_SCENARIO = 'repeated'
$env:NIGHTSHIFT_ROUNDS = '3'
$env:NIGHTSHIFT_INTERVAL_MS = '60000'
npm.cmd run monitor
```

Use `healthy`, `localized`, or `repeated` as the scenario. The defaults are `localized`, one round, and a 60,000 ms delay. The workflow ID is required; choose a new ID for a new schedule. Rounds are bounded (1–1440), run sequentially, and wait the configured delay (1–86,400,000 ms) after each completed round. The waiting task is part of the Omega workflow; this is a local process, not a hosted cron service. It does not launch itself while stopped or backfill missed rounds. Use one runner per workflow ID, and do not change the plan, task ordering or fixtures while resuming a thread.

After stopping the process, rerun `npm.cmd run monitor` with the **same settings and directory**. Omega reloads completed task results from `runs/monitoring/omega.sqlite`. Domain records and Phase 4 commit receipts remain in `runs/monitoring/incidents.sqlite`; keep both files and their journals together. If a local monitor or triage commit landed before the Omega journal write, the task reads the saved output rather than rerunning the committed role. An unfinished synthetic role can safely retry on the next invocation. There are no automatic retry loops. Deduplication remains within a monitoring round; there is no cross-round incident correlation.

## Restart verification

`npm.cmd test` exercises the three synthetic scenarios, configurable cadence, and real subprocess recovery. The test kills the first Node process after triage starts. The fresh process reads Omega's persisted `monitor: succeeded` and `triage: started` states, executes triage and investigation only, and finishes with one incident, three unique observations, and two completed local checkpoints for monitor and triage. Reinvoking a completed workflow also returns its journaled outputs without running the roles again.

This proves recovery for the local synthetic Omega workflow, not a six-hour unattended run, power-loss durability, recovery of external side effects, or NightMart integration. No repair, dashboard, or voice components are involved.
