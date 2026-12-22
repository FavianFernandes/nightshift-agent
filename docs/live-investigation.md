# Phase 6: evidence-grounded Groq investigation

The default `npm.cmd run monitor` still uses only scripted model turns. Opt into Groq with `npm.cmd run monitor:live` after building. Only incident investigation uses the provider; monitoring and detection stay deterministic, and healthy rounds make no Groq calls.

The investigator uses the Omega SDK's `createOmega` and `runJson`, and the published `@future-agi/omega-core` provider factory for the existing `groq:openai/gpt-oss-120b` configuration. Omega validates the output schema, and the app separately verifies that every proposed hypothesis cites distinct evidence from both a failing cohort and a healthy control. The model ranks a limited catalog of hypotheses and selects uncertainty and evidence gaps. Test recommendations are vetted, non-executable suggestions from that catalog, plus a baseline affected-versus-control test. Root cause always remains `unverified`; analysis does not execute a reproduction test or request a repair.

Only up to 32 linked observations are analyzed per incident. The provider sees synthetic status, pass/fail results, opaque observation aliases, and normalized cohort labels or aliases. Raw logs, external text, error strings, references, versions and internal IDs are not sent. The agent has no tools, and no model-generated free text is accepted as evidence or instructions. This intentionally limits diagnosis to candidates supported by the available comparison; it is not a log analysis facility.

There is one model turn per incident, no schema repair turns or transport retries, and a 30-second timeout. Failed analysis is not converted to an offline success. Omega journals each accepted analysis separately; resume reuses accepted journaled results. An interrupted or failed request without a saved result may be sent again when explicitly resumed, so this does not provide exactly-once billing. Live workflow state is stored separately in `runs/live-investigation/`. Use the same plan and model to resume.

## Live investigation smoke test (Windows PowerShell)

Configure `GROQ_API_KEY` privately in your ignored `.env` or session environment. If `OMEGA_LIVE_PROVIDER` is set, it must be `groq`. Use a fresh workflow ID to actually make a request instead of replaying a previous result:

```powershell
$env:NIGHTSHIFT_WORKFLOW_ID = "groq-smoke-$([guid]::NewGuid().ToString('N'))"
npm.cmd run test:investigation:live
```

This builds and runs a single labelled synthetic localized checkout round, so it can incur one Groq call. It exits successfully only with a validated unverified analysis. Rerun with the same ID to resume/replay instead. For multiple live rounds, configure the [monitoring plan](omega-monitoring.md) and use `npm.cmd run monitor:live` instead. The separate `npm.cmd run test:live` still checks the provider's tool-call path and does not test investigation.

`npm.cmd test` covers the real Groq provider adapter and SDK validation using an injected fixture HTTP response, without network or credentials. It also checks rejected evidence/claims, omission of untrusted text, zero calls on healthy rounds, journal replay, and the existing offline subprocess restart test. An authenticated Groq investigation response was not verified in this implementation run.
