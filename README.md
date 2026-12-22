# Night Shift

Team Face_Galaxy · Favian's agent foundation

This repository starts the Omega side of an overnight incident-response project. It includes an Omega agent smoke test, deterministic cohort detection, local SQLite persistence, and a recurring Omega workflow that runs against synthetic observations. It does not collect live probes or perform repairs.

## Run locally without credentials

Use Node.js **22.18.0 or later** and npm. From the repository root:

```sh
npm ci
npm test
npm start
```

`npm test` builds with strict TypeScript and runs Node's test runner. To compile without testing, run `npm run build`. Rebuild after source changes. If Windows PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`.

The default run needs no `.env`, Omega CLI, login or hosted model. Node may print `.env not found. Continuing without it.` This is expected. Omega's `scriptedModel` requests the tool and reads its result on the next turn. The SDK runs the actual tool; only the model is scripted. A missing tool result or an answer without the observed version fails the check.

The Phase 1 run on Node v22.19.0 and `@future-agi/omega-sdk` / `@future-agi/omega-core` 1.5.0 printed:

```text
[scripted] Omega node_version OK: v22.19.0
```

Your version may differ. This proves the local SDK round trip, not hosted inference or unattended recovery.

## Live tool-calling smoke test (Windows PowerShell)

From the repository root, if you don't already have a local `.env`:

```powershell
Copy-Item .env.example .env
notepad.exe .env
```

Set only the selected provider's key in the editor and save:

| `OMEGA_LIVE_PROVIDER` | Required settings | Model sent to Omega |
| --- | --- | --- |
| `groq` (the example file's setting) | `GROQ_API_KEY` | `groq:openai/gpt-oss-120b` |
| `openai` (default when unset, for existing setups) | `OPENAI_API_KEY`, `OPENAI_MODEL` | `openai:<model>`; set `OPENAI_MODEL` to a tool-capable model ID available to your account, without the prefix |

Use a provider API key, not the ChatGPT OAuth login from `omega chat`. `.env` is ignored by Git; never paste a key into chat or a console command. Existing PowerShell session environment variables take precedence over `.env`.

```powershell
npm.cmd ci                 # first install
npm.cmd test               # offline: no provider calls
npm.cmd run test:live      # builds and runs one live agent check
```

The live command can incur API charges. It sends the runtime question and Node.js version to the selected provider. It exits successfully only if Omega executes exactly one `node_version` call successfully and the model's final answer includes the observed version. On success it prints `[live:groq] Omega node_version OK: <version>` or `[live:openai] Omega node_version OK: <version>`. Missing configuration, provider errors, or a missing/invalid tool result produce a nonzero exit; there is no fallback to the scripted model. The run allows two turns and a 30-second abort signal, and does not print raw provider errors.

## Phase 3: partial-outage detection

The detector reports a **potential** partial outage only when comparable checks show at least one failing cohort and one distinct healthy control in the same monitoring window. All-failure batches do not establish partial or global impact. Replays and repeated checks do not inflate the number of incidents. This module does not call Omega or an LLM.

See the [v1 monitoring handoff](docs/monitoring-v1.md) for integration rules, JSON examples and synthetic fixtures. `npm.cmd test` runs the detector and existing Omega tests without live credentials.

## Phase 4: local persistence and recovery

The standalone local store defaults to the ignored `runs/nightshift.sqlite` file. It saves observations, incidents, evidence references, runs and checkpoints without new dependencies. See the [local recovery guide](docs/local-recovery.md) for the store API.

## Phase 5: recurring Omega monitoring

The monitor, triage and investigator pass structured results through a real Omega workflow backed by the official SQLite task journal. It uses synthetic fixtures and scripted model turns without credentials. See the [Omega monitoring guide](docs/omega-monitoring.md) for PowerShell commands, recovery instructions and the tested limits.

## Phase 6: evidence-grounded investigation

Monitoring and triage remain deterministic. Live Groq investigation is opt-in, with schema validation and evidence checks; proposed causes remain unverified. See the [live investigation guide](docs/live-investigation.md) for the separate PowerShell smoke command and the [worker contracts](docs/worker-contracts-v1.md) for Kushal's reproduction, repair-task and verification handoff.

## Phase 7: synthetic worker integration

`npm.cmd run integrate` runs reproduction, repair and independent verification through synthetic adapters, with Omega checkpoints and lookup-only recovery after interrupted dispatch. See the [worker integration guide](docs/worker-integration.md) for PowerShell setup, escalation profiles and the limits of the restart proof. It does not call real workers or produce GitHub or SonarQube results.

## Phase 8: authorized application monitoring

`npm.cmd run collect -- <source-config.json> <new-run-id>` performs one bounded collection and assessment round. The [application monitoring guide](docs/application-monitoring.md) covers authorized status probes, local log and complaint imports, classification rules, and the tested limits. This command does not dispatch workers or call a model.

## Phase 9: command center and morning report

On Windows PowerShell, run `npm.cmd run dashboard` and open **http://127.0.0.1:4317/**. The dashboard reads local SQLite and Omega journal records. The optional **Run Synthetic Demo** button runs only the existing offline fixture workflow; ordinary reads do not start workers or write data. See the [dashboard guide](docs/dashboard.md) for data sources, refresh behavior and recovery display limits.

## Phase 11: regional and multidimensional evidence

See the [geographic monitoring guide](docs/geographic-monitoring.md) for the five synthetic scenarios, comparison requirements and dashboard filters. See the [feature status audit](docs/feature-status.md) for implementation evidence and remaining requirements across the original specification.

## Phase 12: recurring authorized signal collection

Use `npm.cmd run monitor:collect` with a trusted `NIGHTSHIFT_SOURCE_CONFIG` and a workflow ID. See the [recurring collection guide](docs/recurring-collection.md) for the PowerShell example, recovery rules and dashboard projection. There is no synthetic fallback or repair dispatch in this mode.

## Phase 13: incident history and recovery audit

The dashboard shows recurrence, per-occurrence evidence and decisions, and recorded workflow recovery. See the [incident history guide](docs/incident-history.md) for signature rules and PowerShell replay steps.

## Phase 14: FRIDAY

Open [FRIDAY](http://127.0.0.1:4317/#friday) in the local dashboard for selected-run briefings and evidence-grounded Q&A. See the [FRIDAY guide](docs/friday.md) for browser voice controls, typed fallback and optional server-side Groq routing.

## Phase 14B: original LiveKit FRIDAY

The [LiveKit FRIDAY guide](docs/livekit-friday.md) covers the dedicated read-only voice worker, private startup, local evidence connection, and test boundaries. Browser FRIDAY remains the text fallback.

## Files and references

- `src/index.ts` — mode selection and console output.
- `src/config.ts` — live provider selection and environment validation.
- `src/agents/runtime.ts` — Omega agent, local tool and scripted or live SDK execution.
- `tests/runtime.test.js` — offline SDK round trip and live configuration checks.
- [Omega quickstart](https://github.com/future-agi/omega/blob/main/docs/public-docs/get-started/quickstart.md) · [First real model](https://github.com/future-agi/omega/blob/main/docs/public-docs/get-started/first-real-model.md) · [Project specification](PROJECT_SPEC.md)
