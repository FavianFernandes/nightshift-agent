# Regional and multidimensional monitoring

On Windows PowerShell, from the repository root:

```powershell
npm.cmd run build
$env:NIGHTSHIFT_WORKFLOW_ID = "geo-$([guid]::NewGuid().ToString('N'))"
$env:NIGHTSHIFT_SCENARIO = 'india-android'
$env:NIGHTSHIFT_ROUNDS = '1'
npm.cmd run monitor
npm.cmd run dashboard
```

Open http://127.0.0.1:4317/ and select the run. The same scenarios can be run with the existing synthetic `integrate` command. Use a new workflow ID to change scenarios; use the original plan to resume. The dashboard's existing Demo button remains fixed to its original approved fixture workflow.

| Scenario | Synthetic evidence |
| --- | --- |
| `india-failure` | India fails on all three tested configurations; matching Japan and Germany checks pass. |
| `mobile-only` | Both mobile configurations fail in every tested region; desktop passes. A mobile cohort incident is not a regional contrast. |
| `india-android` | Only India on the tested Android/Chromium configuration fails; the matched Japan and Germany checks pass. |
| `geo-insufficient` | Only India/Android is recorded and fails; no matched control, no partial incident and no geographic inference. |
| `geo-healthy` | All nine recorded checks pass; untested scope is still unknown. |

Observations retain v1 region, browser, OS, device and journey. Optional `application_revision` identifies the immutable revision supplied by the adapter. This is additive; old observations and incident IDs still work, but unknown revisions cannot support geographic comparisons. In collection config use a nonsecret immutable revision label and use `comparison_key` only for equivalent workflow/assertion/configuration. Probes must not derive a revision or location from an untrusted complaint. Logs and complaints remain passive and must match the revision to corroborate a revision-tagged probe.

Regional comparisons require the same run, active source type, revision, journey, comparison key and simulation mode. Device, OS and browser must be known and equal, and regions must be known and distinct. Latest conflicting or unknown outcomes are not controls. Overview filters the regional summaries by region, browser, OS, device and journey; each detail shows its matched observations, which can be outside the selected region filter. Incidents show all recorded affected cohorts and healthy controls, which are not necessarily region-matched. Regional status counts are checks, not affected customers or independent vantage points.

**Every fixture location is simulated.** Non-synthetic inputs with named regions are explicitly location-unverified: this adapter does not attest to an actual remote vantage point. Genuine geographic claims require agreed and independently verifiable distributed probe provenance. Untested regions remain unknown; neither local browser execution nor a region label verifies geography.
