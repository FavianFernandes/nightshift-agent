# Phase 15C: Real Reproduction & Bounded Repair Bridge

Connects NightShift's durable Omega workflow (`runs/nightmart-bridge/`) to NightMart's `scripts/reproduce.mjs` and `scripts/repair-worker.mjs` (Tirion in isolated Git worktrees).

## Commands

- Reproduce only (safe, checks HEAD SHA if `--expected-base-sha` is supplied):
  `npm.cmd run bridge:nightmart -- --workflow-id br-inc001 --incident-id INC-001 --target-repo <path> --expected-base-sha 532f04924b5c203765bea5d07f56878b9e277e7b`
- Reproduce + repair dry-run (writes contract task JSON, never invokes Tirion):
  `npm.cmd run bridge:nightmart -- --repair-dry-run --attempt 1 --workflow-id br-inc001-dry --incident-id INC-001 --target-repo <path> --expected-base-sha 532f04924b5c203765bea5d07f56878b9e277e7b`
- Full bounded repair (explicit opt-in; invokes Tirion in `nightmart-worktrees`):
  `npm.cmd run bridge:nightmart -- --live-repair --attempt 1 --workflow-id br-inc001-fix --incident-id INC-001 --target-repo <path> --expected-base-sha 532f04924b5c203765bea5d07f56878b9e277e7b`