# Planner M0

This folder is a dependency-free TypeScript reference implementation of the
`docs/schedule-spec.md` planner rules. It is not the mobile application backend.

The shared scheduling algorithm lives in `../planner-core`. The pure modules in
`src` are re-export wrappers, while Node-only CLI, preview, and fixture
normalization helpers remain in this package. Backend and Expo code should
import `planner-core/src/index.ts` rather than copying the algorithm.

## Run

```powershell
cd planner
npm test
```

Generate a plan preview from a JSON input:

```powershell
node --experimental-strip-types src/cli.ts input.json
```

Ready-to-run examples:

```powershell
node --experimental-strip-types src/cli.ts examples/daily-minutes.json
node --experimental-strip-types src/cli.ts examples/daily-episodes.json
node --experimental-strip-types src/cli.ts examples/deadline.json
```

The input shape is:

```json
{
  "today": "2026-11-25",
  "course": {
    "id": "c_01",
    "title": "计算机网络",
    "episodes": [
      {
        "id": "ep_01",
        "ordinal": 1,
        "title": "1.1 计算机网络概述",
        "durationSec": 2700,
        "available": true,
        "excludedFromPlan": false,
        "positionSec": 0,
        "tasks": []
      }
    ]
  },
  "params": {
    "mode": "daily_minutes",
    "dailyMinutes": 45,
    "speed": 1.0,
    "noteFactor": 1.0,
    "startDate": "2026-11-25",
    "restWeekdays": [],
    "skipDates": []
  }
}
```

The CLI prints `{ "ok": true, "data": ... }` or
`{ "ok": false, "error": { "code": "...", "message": "..." } }`.

## Scope

- Deterministic integer-second planner for `daily_minutes`, `daily_episodes`,
  and `deadline`.
- The same pure planner API is available from `../planner-core/src/index.ts`
  for backend and Expo reuse without Node built-ins.
- `buildPlanState` for frozen history, pending takeover, blocked episodes,
  clipping, position splits, and unscheduled gaps.
- Supersession coverage checks and preview expiry/idempotency helpers.
- Desensitized Bilibili DTO fixtures and normalization tests.
- Execution, SQLite persistence, HTTP endpoints, refresh apply, and UI are
  later milestones.
- The Bilibili fixtures are handcrafted and sanitized, not live upstream
  captures. M0 validates the adapter contract; real upstream drift is an M1
  risk.
- TypeScript types are executed through Node's type stripping. There is no
  TypeScript compiler or type-check step in this dependency-free prototype.
