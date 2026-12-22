# NightShift ↔ NightMart Integration Contracts (v1.0.0)

Phase 15A finalized adapter implemented in `src/contracts/nightmart-adapter.ts` and verified by `tests/adapter.test.js`. Preserves NightShift `v1.ts` and `worker-v1.ts` contracts without altering `main` or PR #3.

## 1. Field & Status Mappings

| Area | NightMart (`docs/contracts/*.json`) | NightShift (`src/contracts/v1.ts` / `worker-v1.ts`) | Adapter Function |
| :--- | :--- | :--- | :--- |
| **Incident & Cohort** | `incident-cohort.json` (`severity`, `health_component`, `target_cohort.project`, `simulated`) | `Incident` (`journey`, `affected_cohorts`, `healthy_controls`, `application_revision`) | `validateNightMartIncident`, `adaptNightMartCohort`, `adaptNightMartIncident` |
| **Observations** | App/Playwright journeys with explicit origin | `Observation` + `origin` (`synthetic_fixture` / `controlled_real_app` / `production`) | `adaptNightMartObservation` |
| **Reproduction** | `reproduction-result.json` (`control_result`: `passed`/`failed`/`skipped`) | `Reproduction` (`control_result`: `pass`/`fail`/`unknown`; requires `pass` for `reproduced`) | `validateNightMartReproductionResult`, `adaptReproductionToV1` |
| **Repair Task & Receipt** | `repair-task.json` (`allowed_paths`, `forbidden_paths`, `attempt`) | `RepairTask` (`status`, `candidate_revision`, `pr_ref`, `attempt_limit`) | `buildNightMartRepairTask`, `validateNightMartRepairReceipt`, `adaptRepairToV1` |
| **Verification** | `verification-result.json` (8 required checks; `PASS`/`FAIL`/`PENDING`/`UNAVAILABLE`/`NOT_RUN`) | `Verification` (`verdict`, `sonar_gate`, fail-closed) | `validateNightMartVerificationSummary`, `adaptVerificationToV1` |
| **Evidence & Redaction** | `evidence-layout.json` (`artifacts/...`) | `EvidenceRef` + redaction + traversal blocking | `validateEvidenceLayout`, `sanitizeEvidencePath`, `redactSensitiveText` |
| **Policy** | `omega-policy.json` (`max_repair_attempts: 2`, poll `15s`/`300s`) | `OmegaPolicy` | `validateOmegaPolicy` |
| **Idempotency & Checkpoints** | `artifacts/checkpoints/<incident_id>.json` | Deterministic key (`run_id:incident_id:step:attempt-n:sha40`) + `CheckpointRecord` | `makeOperationIdempotencyKey`, `assertFullCommitSha`, `validateCheckpointRecord` |
| **GitHub PR Refs** | PR URL / branch / SHA | `GitHubPrRef` (flags historical PR #3) | `validateGitHubPrRef` |
| **SonarQube Gate** | `sonarqube_gate` + PR query | `SonarGateResult` | `validateSonarGateResult` |

## 2. Known Incompatibilities & Resolutions

1. **Defect SHA mismatch (`INC-001.json`):** `docs/incidents/INC-001.json` records `base_revision: 3abf82dd71326dc486589246fc11e33442c66e43`, while `origin/incident/INC-001-clean` is `532f04924b5c203765bea5d07f56878b9e277e7b` and `origin/incident/INC-001-webkit-checkout` is `b3145009a688a39cc0a63921af355055cf6e3828`. Phase 15C must explicitly pass and verify the target defect SHA (`VERIFIED_CLEAN_INC001_DEFECT_SHA`).
2. **Repair attempt cap:** `omega-policy.json` limits new incidents to `max_repair_attempts: 2`. Historical PR #3 ran as attempt 3; the adapter rejects attempt `> 2` unless `allowExtendedAttempts: true` is passed.
3. **Emulated Safari provenance:** On Windows, Playwright runs `mobile-safari-emulated` (Chromium engine simulating iPhone 14 Safari). The adapter records `emulated: true`, `actual_engine: "chromium"`, `simulated: true`, and keeps `region: null` (never converting emulated or unknown cohorts into genuine device/region observations).
4. **Trace extraction OS limit:** `nightmart-demo/scripts/reproduce.mjs` currently returns empty telemetry arrays when `process.platform !== 'win32'`. Keep execution on Windows or add a Linux/macOS zip extractor in Phase 15B/15C.
5. **Hardened `forbidden_paths`:** Added `backend/src/routes/checkout.ts` and `scripts/**` beyond NightMart's draft `repair-task.json` to block simulation-guardrail or verifier tampering.
6. **Secret redaction rules:** NightMart's draft `evidence-layout.json` omitted explicit redaction fields. `redactSensitiveText` strips `Authorization`, `Bearer`, `gsk_*`, `gh*_*`, `sq*_*`, `SESSION_SECRET`, `CHECKOUT_SIMULATION_TOKEN`, `SONAR_TOKEN`, `GROQ_API_KEY`, `x-nightmart-simulation-token`, and query-string secrets. `sanitizeEvidencePath` normalizes `\` → `/` and rejects `..` traversal or `.env` references.
7. **SonarCloud branch limit:** Org `kushalsamantri` blocks non-`main` direct branch queries; Phase 15D must run PR analysis and must never reuse historical PR #3 for a different candidate SHA.
8. **Fail-closed verification:** `adaptVerificationToV1` ignores `summary.final_status` unless all 8 checks are `PASS`, `sonarqube_merge_gate_clear === true`, `sonar_gate === 'pass'`, and `candidate_revision` matches the expected full 40-char SHA.
9. **Schema version difference:** NightMart drafts use `"1.0.0-draft"` strings; NightShift `v1.ts` uses numeric `SCHEMA_VERSION = 1`.