# Phase 12: recurring authorized collection

Use only endpoints and imports you are authorized to read. No NightMart routes are assumed. In Windows PowerShell:

```powershell
npm.cmd run build
$env:NIGHTSHIFT_SOURCE_CONFIG = 'fixtures/synthetic/application-sources.json'
$env:NIGHTSHIFT_WORKFLOW_ID = "collection-$([guid]::NewGuid().ToString('N'))"
$env:NIGHTSHIFT_ROUNDS = '2'
$env:NIGHTSHIFT_INTERVAL_MS = '60000'
npm.cmd run monitor:collect
```

That example reads labelled local fixture imports only. Replace the config with an authorized operator config using the [existing source format](application-monitoring.md) to collect HTTPS endpoints and/or exported files. Health probe bearer tokens, if required, come from named session variables. The mode does not load `.env`, run an LLM, or fall back to fixture observations. `npm.cmd run monitor`, `monitor:live` (Groq analysis of synthetic observations), `integrate`, and the dashboard's **Run Synthetic Demo** retain their original behavior. The collection command ignores `NIGHTSHIFT_SCENARIO`.

Each Omega round commits normalized observations, evidence refs and sanitized source issues together in `runs/recurring-collection/incidents.sqlite`. Triage classifies and correlates the saved records; investigation receives the assessments and resolves the supporting observation IDs. Healthy, partial, all-tested-failure, uncorroborated complaint, and insufficient results keep their original v1 semantics. All-tested failures are assessments, not global incidents. An unavailable-only round records issues without inventing observations or incidents. The dashboard distinguishes the collection **mode** from **provenance**: actual reads can still consume synthetic imports, and region labels remain location-unverified.

Resume with the same workflow ID, round count, interval and unchanged source configuration/base directory. Committed collection is reused without another GET or file import. If interrupted before the collection commit, read-only requests may repeat; this is not exactly-once network delivery. Keep both local SQLite databases and use only one runner for each workflow ID. The configuration fingerprint, not the endpoint or token, is stored in the schedule checkpoint. Source snapshots may change between future scheduled rounds.

Run `npm.cmd run dashboard` and open http://127.0.0.1:4317/. Select the authorized collection run to see source issues, assessment evidence, workflow activity and the morning report. Worker dispatch is disabled in this mode. Real repair remains contingent on authorized worker integration and independent reproduction with a passing control. Real NightMart, authenticated HTTPS, remote probe provenance, and an unattended qualifying run were not tested here.
