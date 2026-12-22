# Phase 8: application monitoring and incident intelligence

The collection command tests explicitly configured endpoints and imports already-exported local JSON. It emits the existing [v1 observation contract](monitoring-v1.md), with two additive source labels: `structured_log` and `external_complaint`. Both are passive. No NightMart routes, credentials, log format or transport are assumed.

## Windows PowerShell

```powershell
npm.cmd run build
npm.cmd run collect -- fixtures/synthetic/application-sources.json fixture-round-01
```

The bundled fixture is import-only: it makes no network calls and demonstrates why a complaint and a log without a matching failing probe do not establish an outage. Use a new run ID for each collection. The command prints scoped assessments and source issues and records v1 observations and potential partial-outage incidents in `runs/application-monitoring/observations.sqlite`. Broader classifications are output assessments, not new v1 incident states. If no observations can be collected, there are no assessments and the source issues show failed imports. Collection is a standalone one-round command, not a replacement for the existing recurring Omega workflow or its recovery journal. It does not start investigation/repair workers or call an LLM.

## Configuring sources

Treat source configuration as trusted operator input. Only configure exact, authorized endpoints that are safe to query with `GET`. Start with the [fixture config](../fixtures/synthetic/application-sources.json); add a source like the following only for a local test server you control. This is an example for a hypothetical local fixture, **not a NightMart route**:

```json
{
  "type": "api_probe", "id": "local-fixture-health", "comparison_key": "fixture-health",
  "url": "http://127.0.0.1:8787/synthetic-health", "expected_status": 200,
  "timeout_ms": 1500, "attempts": 2,
  "cohort": { "schema_version": 1, "journey": "fixture-health", "region": null, "device": "desktop", "os": null, "browser": null, "simulated": true }
}
```

- **Health:** Only HTTPS or HTTP to loopback is accepted. Redirects are not followed. Credentials are optional via `bearer_token_env` (the name of a session environment variable) on HTTPS only; no inline credentials or URL query/fragment are allowed. The collector does not load `.env`, persist the endpoint or token, or retain response bodies, headers, and exception detail. Use nonsecret labels and do not put credentials in URL paths. The expected 2xx status passes; a different 2xx or final 5xx is a failure; redirects, other status codes, missing credentials and transport errors are unknown. Retry only transport failures, timeouts, 408 and 5xx, at most three total attempts with a short delay. Each attempt has its own timeout (10–10,000 ms). The result represents the last attempt, not a persistence claim.
- **Logs:** Use `structured_log` and a config-relative regular JSON file containing an array of `{ "id": "opaque-id", "timestamp": "2026-12-19T01:02:05.000Z", "outcome": "error" }` records. Only `error` and `info` are allowed; errors can corroborate active failures and info is inconclusive. Use one configured cohort/check per export. An application-specific export still needs to be mapped to this small input format.
- **Complaints:** Use `external_complaint` and the same array format with only `id` and `timestamp` required. No input outcome is trusted. `source_ref` comes from the configured source label; observation IDs are hashed from run, source and input ID. Free text, URLs, arbitrary metadata and raw credential-bearing fields are discarded. Nothing follows URLs embedded in imports.
- A run accepts up to 16 sources; each import is limited to 64 KiB and 128 rows. An invalid import is reported for the whole source instead of partially interpreting it. Configure stable, nonsecret IDs and reuse a comparison key only for equivalent assertions across cohorts. Leave unknown dimensions null and label synthetic sources explicitly.

## Classification policy

Compare latest active samples only within a run, journey, check key, active source type, and simulation mode. Equal-time conflicting outcomes and unknown samples are inconclusive. Untested impact is always `unknown`.

| Class | Evidence required | Default severity / confidence |
| --- | --- | --- |
| `partial_failure` | At least one failed cohort and a distinct passing cohort | P3 / moderate |
| `all_tested_cohorts_failed` | At least two tested cohorts, all failed, none passing or inconclusive | P3, or P2 for a configured critical check / moderate |
| `healthy_tested_cohorts` | All observed active checks in the group passed | No severity / moderate |
| `isolated_complaint` | Imported complaint without a matching active failure; repetitions may be grouped | P4 / low |
| `insufficient_evidence` | Active coverage is inconclusive, a lone failure lacks a control, or an error log lacks a matching active failure | P4 / low |

A passive signal correlates only with a failed active sample in the same run, comparison key, journey, cohort dimensions and simulation mode, within the configured absolute timestamp distance (60 seconds by default, at most 5 minutes). `high` means every failing sample in a partial/all-tested-failed assessment has a matching error log; it is confidence in the observed comparison only, not independence, proof of root cause, or confirmed customer impact. Complaints never raise confidence or severity and are never actionable as repairs. P1 is not assigned. Independent reproduction remains mandatory for any repair in the worker workflow.

`npm.cmd test` passed all 37 tests, including local status probes, bounded retries and timeout, no redirect follow, redaction by omission, synthetic JSON import, classification and exact correlation rules, plus the existing Omega and restart suites. The fixture CLI smoke returned three observations, `insufficient_evidence` and `isolated_complaint`, and no incident. Authenticated HTTPS and actual NightMart health/log mappings are not verified; they need Kushal's agreed interfaces and authorized configuration. No external complaint service or scraping was added.
