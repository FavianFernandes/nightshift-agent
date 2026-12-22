# Monitoring v1 handoff

**For Kushal:** feed normalized observations for a bounded monitoring round into `detectPartialOutages(observations)`. The TypeScript source of truth is [`src/contracts/v1.ts`](../src/contracts/v1.ts); the detector is [`src/monitoring/detect.ts`](../src/monitoring/detect.ts). These examples are synthetic, not actual NightMart results or an agreement on a real defect. No HTTP endpoint, NightMart command or transport is assumed.

## Input: `Observation` and `Cohort`

- Send `schema_version: 1` on each observation and nested cohort. Use `run_id` for one short, comparable sampling window and keep the ID the same for retries in that window. Do not reuse an old control from another window. Phase 3 does not enforce a maximum age gap within one run; the caller bounds the window.
- Assign an `observation_id` unique within the run for each new measurement. Retransmit the same ID and payload for a replay. The detector ignores exact replays and rejects conflicting payloads under the same ID.
- Use UTC timestamps in `YYYY-MM-DDTHH:mm:ss.sssZ` form. Active `source_type` values are `browser_journey` and `api_probe`; the Phase 8 adapters also emit passive `structured_log` and `external_complaint` observations. Keep `source_ref` as an opaque source label. Passive observations are never used as passing or failing controls by the partial-outage detector. Use the same `comparison_key` only for equivalent check conditions and assertions across cohorts. A passing `/health` probe is not a control for failing browser checkout.
- Set the cohort's `journey`, and normalize `region`, `device`, `os` and `browser` to consistent labels; use JSON `null` for unmeasured dimensions. Set `simulated: true` for synthetic or emulated cohorts. Synthetic and non-simulated cohorts are never compared.
- Use `result: "pass"` for a successful test, `"fail"` for an observed failed check, and `"unknown"` when no valid verdict was obtained. `error_code` and `raw_evidence_ref` are nullable; keep evidence references sanitized. The detector consumes typed, normalized records; it is not a general-purpose untrusted JSON validator.

Example failing observation, with its nested cohort (the fixture also includes the matching desktop control):

```json
{
  "schema_version": 1,
  "observation_id": "synthetic-checkout-mobile-1",
  "run_id": "synthetic-checkout",
  "timestamp": "2026-12-19T01:02:00.000Z",
  "source_type": "browser_journey",
  "source_ref": "fixture:checkout-mobile",
  "comparison_key": "checkout-submit",
  "cohort": { "schema_version": 1, "journey": "checkout", "region": null, "device": "mobile", "os": null, "browser": "chromium", "simulated": true },
  "result": "fail",
  "error_code": "SYNTHETIC_CHECKOUT_ERROR",
  "raw_evidence_ref": null
}
```

Optional `application_revision` is an immutable source revision label. Tagged observations compare only against the same revision; untagged records keep their original behavior and incident IDs. The [regional comparison rules](geographic-monitoring.md) require a known revision and equivalent device, browser, OS and journey before presenting geographic controls.

## Output: `Incident`

Within the same run, journey, source type, comparison key and simulation mode, a potential partial outage needs a failing cohort **and a distinct passing cohort**. Only the latest result per cohort is used. `unknown` and contradictory outcomes tied at the latest timestamp are inconclusive. If several observations have the same latest timestamp and agree, the lexically first observation ID is used as evidence. An all-failure batch gives no partial-outage result; it does not prove the service is healthy or globally down.

The result contains at most one incident per comparison group. A later poll in the same group updates the evidence without changing the incident ID. IDs are opaque and run-scoped; `observed_at` is the most recent contributing sample timestamp, not the outage's start. Keep the observation records so the incident's evidence IDs can be joined back to them within `run_id`. This is an `OBSERVED` snapshot, not diagnosis, lifecycle persistence, or cross-run deduplication.

Actual output for the synthetic localized checkout fixture (one item in the returned array):

```json
{
  "schema_version": 1,
  "incident_id": "partial-ef30387e0bdbb4712d061ced5674bb523ce3897f1309e5c26c68d38ca9e059b3",
  "run_id": "synthetic-checkout",
  "kind": "potential_partial_outage",
  "status": "OBSERVED",
  "journey": "checkout",
  "source_type": "browser_journey",
  "comparison_key": "checkout-submit",
  "simulated": true,
  "observed_at": "2026-12-19T01:02:00.000Z",
  "affected_cohorts": [{ "schema_version": 1, "journey": "checkout", "region": null, "device": "mobile", "os": null, "browser": "chromium", "simulated": true }],
  "healthy_controls": [{ "schema_version": 1, "journey": "checkout", "region": null, "device": "desktop", "os": null, "browser": "chromium", "simulated": true }],
  "evidence_observation_ids": ["synthetic-checkout-desktop-1", "synthetic-checkout-mobile-1"]
}
```

| Synthetic fixture | Expected detector result |
| --- | --- |
| [Healthy baseline](../fixtures/synthetic/healthy-baseline.json) | `[]`: both checkout cohorts pass. |
| [Localized mobile checkout failure](../fixtures/synthetic/mobile-checkout-failure.json) | One potential partial outage: mobile fails, desktop passes. |
| [Repeated alerts](../fixtures/synthetic/repeated-alerts.json), appended to the localized fixture | One incident with the same ID. The replay is dropped and `synthetic-checkout-mobile-2` replaces the older mobile sample in the evidence. |

Run `npm.cmd test` in Windows PowerShell to exercise the fixtures and the existing offline Omega checks. The detector uses no model, credentials, network or clock.
