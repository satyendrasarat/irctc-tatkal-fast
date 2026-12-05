# IRCTC Tatkal Fast V4 — Workspace Rules

## 1. Living V4 Plan & Continuous Learning
- **Start with `V4_PLAN.md`:** At the beginning of any feature upgrade, optimization, or bug-fix task in this workspace, read `V4_PLAN.md` to align with active priorities, empirical learnings, and completed phases.
- **Inspect Recent Logs on Debugging:** Whenever diagnosing booking failures, timing drift, or peak-hour errors, inspect the latest run in `booking.log` (and any failure snapshots such as `booknow-card.html`, `next-card.html`, `review-card.html`, `payment-card.html`, or `network_flight_recorder.jsonl`).
- **Keep `V4_PLAN.md` Updated:** After implementing upgrades or discovering new IRCTC / CRIS / Akamai behaviors in logs or user runs, update `V4_PLAN.md` (check off completed roadmap items and append concise entries to `Live Learnings Log`).

## 2. Hard Safety & Timing Guardrails
- **Clock Sync Authority:** Never calibrate booking triggers against IRCTC's visual `<app-header>` DOM clock (`05-Dec-2026 [HH:MM:SS]`), which can drift several seconds. Always use `clockSync` (`IRCTC + NTP` / `IRCTC Server` from `/mapps1/` and `/authprovider/` responses + NTP baseline).
- **Zero Sprint Overhead:** Never introduce heavy response-body parsing (`res.text()` / `res.json()`) or disk I/O during the active booking sprint (`Steps 3 → 8`), except on error/retry inspection. Post-run telemetry updates run strictly after completion/failure.
- **Akamai & OAuth Protection:** Never block Akamai sensor telemetry (`/_sec/`, sensor beacons) and never weaken single-in-flight request guards (`avlEnqInFlight`, `boardingEnqInFlight`, `fareEnqInFlight`) that prevent OAuth `HTTP 401` / `510` invalidation.
- **Isolated Pipelines:** Keep `src/engine/steps/general/` and `src/engine/steps/tatkal/` intentionally separated unless explicitly unifying shared helpers.

## 3. Verification
- After TypeScript changes, always run `npm run build` (`tsc`) and `npm test` (`jest`) before reporting completion.
