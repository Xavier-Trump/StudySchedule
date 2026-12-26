# Planner Core

Dependency-free shared implementation of the study planner rules in
`docs/schedule-spec.md`. The backend and Expo clients can import this package
directly; they must not maintain a second copy of the scheduling algorithm.

## Public API

```ts
import { planCourse, buildPlanState } from "../planner-core/src/index.ts";
```

`src/index.ts` re-exports the pure public modules:

- `types.ts`, `errors.ts`, `numeric.ts`, `intervals.ts`, and `date.ts`
- `planState.ts`, `planner.ts`, `coverage.ts`, and `mapping.ts`
- `materialize.ts`, `overload.ts`, `refresh.ts`, `visibility.ts`, and `backup.ts`

Use `assertSupersessionCoverage(course, preview)` to validate and obtain
replacement mappings. It checks the original course so pending tasks for a
manually watched episode can retire without replacements. The lower-level
`buildSupersessionMappings(preview)` requires a replacement for every supplied
old task ID because the preview alone lacks that history.

The package has no runtime dependencies and uses no Node built-ins, filesystem
access, IO, or crypto. It relies only on ECMAScript language and built-in
objects, so the same source can run in Node's type-stripping mode and in the
Expo JavaScript runtime.

## Run

```powershell
cd planner-core
npm test
```

Or run a plan directly:

```powershell
node --experimental-strip-types --input-type=module -e "import { planCourse } from './src/index.ts'; console.log(typeof planCourse)"
```

The M0 CLI in `../planner` remains a thin Node-facing wrapper for file IO and
JSON output. Planner-owned Node-dependent helpers such as `preview.ts`,
`cli.ts`, and `bilibili/normalize.ts` stay in `planner/src` and reuse these
modules through local re-export files.
