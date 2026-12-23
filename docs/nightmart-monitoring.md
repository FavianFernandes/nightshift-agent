# Phase 15B: NightMart Monitoring via Omega

Real monitoring of NightMart (`D:\nightmart-demo`) integrated into the durable Omega workflow (`runs/nightmart-monitoring/`) and surfaced on the dashboard (`http://127.0.0.1:4317/`). Repair dispatch stays disabled in Phase 15B.

## Commands

- Dry-run (config, target SHA, endpoint reachability): `npm.cmd run monitor:nightmart -- --dry-run`
- Probes and logs only (skip browsers): `npm.cmd run monitor:nightmart -- --once --skip-playwright`
- Full round with Playwright checkout journeys (isolated ports 4101/5274 + isolated DB): `npm.cmd run monitor:nightmart -- --once --workflow-id nm-live-01`