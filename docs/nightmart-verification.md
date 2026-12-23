# Phase 15D: Independent Verification & SonarCloud Gate

Connects NightShift's durable Omega workflow (`runs/nightmart-verify/`) to NightMart's `scripts/verify.mjs` (build, lint, unit/API tests, original failing test, healthy control, regression suite, diff guard, and SonarCloud quality gate). Fails closed whenever `SONAR_TOKEN` is missing, the gate is `PENDING`/`FAIL`/`UNAVAILABLE`, or the candidate commit SHA mismatches. Pass `--env-file D:\nightmart-demo\.env` when running against an isolated worktree so `verify.mjs` reads Sonar credentials without copying or printing secrets.

## Command

`npm.cmd run verify:nightmart -- --workflow-id ver-inc001-a2 --incident-id INC-001 --attempt 2 --target-repo D:\nightmart-worktrees\INC-001-attempt-2 --base incident/INC-001-webkit-checkout --pr-number 3 --env-file D:\nightmart-demo\.env`