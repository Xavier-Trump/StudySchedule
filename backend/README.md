# Backend — In-Process Study Planner

This package is the in-process backend for the study planner. It has no runtime
dependencies, no HTTP server, and no React Native dependency. The root entry
point (`src/index.ts`) is safe to import from a React Native/TypeScript process
because it does not import `node:sqlite` or other Node built-ins.

## Included

- Explicit SQLite schema and transactional, idempotent migrations.
- Single-user settings, including `globalDailyMinutesWarning`.
- `getDay(date)` with visible tasks, totals, local warnings, and the global soft
  warning; `getCalendar(from, to)` for at most 62 days.
- Public Bilibili video/multi-P preview without login or Cookie use.
- Local video-course import, course list/detail reads, and deterministic IDs.
- `daily_episodes`, daily minutes and deadline plan preview/apply, replanning from today, and a one-use
  in-process `changeId`.
- Task complete/defer/skip and explicit sequence-gap restore actions with
  `tasks.version` optimistic locking.
- `catchUpOverdue()` explicit maintenance catch-up with required `skippedPlans`
  and course-version semantics; ordinary reads stay read-only.
- `HistoryService`: `watch_records` query by date, manual whole-episode
  backfill, date correction, and deletion of any record. Deletion always
  removes the record and bumps the course version; only a task record whose
  linked task is still `done` restores that task to `pending`.
- `StatsService`: read-only cumulative, current-week, current-month, and
  per-course watch durations derived from `watch_records`.
- `ScheduleService`: preview/apply for one-off extra episodes and moving one
  pending task to another workday.
- Node 24 `node:sqlite` adapter for tests and local tooling.
- Synchronous `expo-sqlite@58` adapter for React Native.

Course refresh and local video import are implemented. Playback
progress/reopen and HTTP transport are not implemented
in this slice. Scheduling algorithms remain in the shared `planner-core`
package.

JSON backup uses a SHA-256 function supplied through the backend options. Import checks a separate SQLite staging database and replaces local data in one transaction after confirmation. Use analytics.get(courseId, windowDays) for 7/30-day reports and analytics.forecast(courseId) for the study card.

## Local Quick Start

```ts
import { migrate, createBackend, getStats } from "../src/index.ts";
import { NodeSqliteDriver } from "../src/db/nodeSqlite.ts";

const driver = new NodeSqliteDriver("study.db");
migrate(driver);

const backend = createBackend(driver);
const settings = backend.settings.get();
const today = backend.day.get("2026-11-25");
const history = backend.history.get("2026-11-01", "2026-11-30");
const stats = backend.stats.get();

driver.close();
```

For Node tests, the adapter is a direct subpath import:

```ts
import { NodeSqliteDriver } from "../src/db/nodeSqlite.ts";
```

The package script runs the full Node test suite:

```text
npm test
```

## Expo SQLite Integration

`src/db/openExpoDatabase.ts` is the only backend file that imports
`expo-sqlite`. React Native code imports that subpath directly:

```ts
import { openExpoDatabase } from "./backend/src/db/openExpoDatabase.ts";
import { migrate, createBackend } from "./backend/src/index.ts";

const driver = openExpoDatabase("kaoyan.db");
migrate(driver);
const backend = createBackend(driver);
```

`expo-sqlite` is an optional peer dependency and must be installed by the Expo
app itself. The root entry point does not import a native driver, so Node tests
and non-Expo hosts never load `expo-sqlite`.

The synchronous `SqliteDriver` port is the injection boundary. It exposes
`exec`, `prepare`, statement `all/get/run`, and `transaction`. The transaction
callback is synchronous; nested calls use savepoints in the Node adapter. The
RN adapter must preserve the same method semantics and must not report a
transaction committed before the underlying SQLite transaction commits.

## Service Calls

Functional calls accept the injected driver first:

```ts
getSettings(driver);
updateSettings(driver, { globalDailyMinutesWarning: 480 });
getDay(driver, "2026-11-25");
getCalendar(driver, "2026-11-01", "2026-11-30");
getStats(driver, "2026-11-25");
```

`createBackend(driver)` exposes the same services through a stable object:

```ts
backend.history.get("2026-11-01", "2026-11-30");
backend.history.addManual(courseId, episodeId, "2026-11-20");
backend.history.updateDate(recordId, "2026-11-21", expectedVersion);
backend.history.removeRecord(recordId, expectedVersion);
backend.stats.get();

backend.schedule.previewExtra(courseId, count);
backend.schedule.previewMove(taskId, "2026-11-28");
backend.schedule.apply(changeId, expectedCourseVersion);

backend.tasks.restoreSequenceGap(taskId, expectedVersion);
```

The in-process services return data directly or via a Promise. Catch
`BackendError` to handle business failures. A `changeId` lives in memory for
10 minutes. Once an apply attempt consumes it, even a failed transaction
requires a fresh preview.

## Plans and Replanning

`plans.preview(courseId, input)` previews a first plan or a replan from today.
After confirmation, `plans.apply(preview.changeId)` writes the plan.

- Replanning defaults to the active plan's parameters. Both preview paths read
  `longEpisodeMinutes` from settings for advisory warnings.
- All plannable pending tasks, including past-due tasks, are taken over.
  Replanning itself never modifies `done`/`skipped` rows; deleting the associated
  task history record is a separate correction path, and it restores the task
  only while that task is still `done`. Blocked pending tasks
  remain pending and visible through `getDay`.
- The new plan uses `version = MAX(plans.version) + 1`, `reason = "reschedule"`,
  and `base_plan_id = <old active plan id>`. The old active plan is archived in
  the same transaction.
- `task_supersessions` links replaced tasks to new IDs. The reason is
  `DURATION_CLIPPED` for a shortened interval and `reschedule` for an ordinary
  replacement. A manually watched episode can retire pending tasks without
  replacements.

Preview tokens bind the course/task snapshot. Apply reloads the database,
checks the course version and input fingerprint, and recomputes the plan.
A course version change produces `VERSION_CONFLICT`. A changed task or episode
snapshot at the same course version produces `PREVIEW_EXPIRED`. Both roll back.

## History and Watched Baseline

Schema v3 stores undated exclusions separately in `episode_baselines`. `watch_records` stores two sources:

- `task`: written in the same transaction as `completeTask` under
  `wr_task_<taskId>`; repeating completion is idempotent.
- `manual`: a whole-episode backfill written by `history.addManual`. It uses
  `[0, durationSec)`, has no `taskId`, and bumps `courses.version`; an active
  plan becomes `plan_stale=1`.

History date corrections change only `watch_records.watched_on/version/
updated_at`; they do not change tasks or course versions. `source` remains
internal for task rollback and watched-baseline derivation; the UI does not
branch on it or show a source badge. Every record can be deleted.

`history.removeRecord(recordId, expectedVersion)` returns
`{ removed: true, taskRestored }` and is atomic. It accepts any `source` and
always deletes the record, increments `courses.version`, and marks an active
plan `plan_stale=1` in the same transaction. It never replans automatically.
If a task record's linked task currently exists with status `done`, it also
restores that task to `pending`, clears
`skip_reason/completed_at/completed_by/completed_position_sec`, increments the
task `version`, updates `updated_at`, and returns `taskRestored=true`. Tasks
from archived plans are restored the same way. If the linked task currently
exists as `pending`/`skipped`/`superseded`, or the task no longer exists, only
the history record is deleted, the task is unchanged, and the result is
`taskRestored=false`. A manual record always returns `taskRestored=false`.
A missing history record (`VALIDATION_FAILED` with reason `HISTORY_NOT_FOUND`)
or a version conflict causes the transaction to fail without writes.

Only a `manual` record with `start_sec=0` and
`end_sec=episodes.duration_sec` is passed to planner-core as
`watchedCompletely=true`. Replanning then skips that episode, supersedes its old
pending tasks without requiring replacement mappings, and leaves done/skipped
rows untouched. Task records and `position_sec` never automatically become an
“already watched” baseline.

## Statistics

`backend.stats.get()` and the functional `getStats(driver, today?)` are
read-only. `createStatsService(driver, now)` resolves `today` from the injected
clock in Asia/Shanghai. The summary reports the current Monday-Sunday week and
calendar month, plus cumulative totals.

All durations come only from `watch_records`; task planned minutes, playback
progress, and Bilibili history are not used. Each record is interpreted as
`[start_sec, end_sec)` and clipped to the episode duration. Intervals for the
same course and episode are unioned independently for the cumulative, week,
and month ranges, so overlapping task/manual or duplicate records are counted
once. Soft-deleted courses and their records are excluded. Visible courses with
no records remain in the result with zero durations; courses are ordered by
total duration descending, then `updated_at` descending, then course ID.

## Task Defer vs Terminal Skip

`backend.tasks.defer(taskId, expectedVersion)` is the non-terminal “move this
episode to the end of the queue” action for the active `daily_episodes` plan:

- requires a pending task from the active plan;
- orders all pending tasks by scheduled date, episode ordinal, segment start,
  and task ID;
- removes the target and appends it to the queue tail;
- reassigns dates from today's Asia/Shanghai workday at most
  `dailyEpisodes` per workday;
- increments `version` and `updated_at` for every pending task while leaving
  status, intervals, planned date, planned minutes, and completion fields
  unchanged.

`backend.tasks.skip(taskId, expectedVersion, reason?)` remains terminal. It sets
the task to `skipped`, records an optional reason, and never returns it to the
queue. UI flows that mean “not today, try later” use `defer`; `skip` is reserved
for a final decision not to study that episode.

## Sequence Gap Detection and Repair

`getCourse(courseId)` includes a required `sequenceGap: SequenceGapDTO | null`.
Detection is read-only and only applies to an active `daily_episodes` plan with
a non-empty pending queue. It takes the first task from the existing stable
pending order, then checks lower-ordinal plannable episodes in ascending order.
An episode is resolved when a manual `watch_records` row covers the complete
`[0,duration)` interval, or when done/skipped non-superseded task intervals
fully cover that range. Unavailable, excluded, and zero-duration episodes are
ignored.

For the first unresolved episode:

- exactly one pending task in the active plan returns
  `repair.kind="restore_task"` with its task id/version;
- zero pending tasks returns `replan/MISSING_TASK`;
- multiple pending segments returns
  `replan/MULTIPLE_PENDING_SEGMENTS`.

`backend.tasks.restoreSequenceGap(taskId, expectedVersion)` is the explicit user
repair for the `restore_task` case. It re-checks the gap inside a transaction;
if the gap disappeared it returns the current task without writes, and if the
target or gap changed it fails with `INVALID_TASK_STATE`. It moves only that
task to the pending queue head, preserves the relative order of every other
pending task, and reflows all pending dates from Shanghai today using the active
plan calendar and done-episode capacity. Every pending row is updated with an
optimistic `version` guard and `version+1`; only tasks whose date actually
changes write a `sequence_restore` event. Status, interval, planned date,
plans, course version, and `dailyEpisodes` are unchanged.

`defer` still appends to the tail. Sequence repair is an explicit correction
shown in the course UI; it never runs automatically and does not erase an
intentional defer.

`courses.activePlan.finishDate` is `MAX(tasks.scheduled_date)` for the active
plan, so requeued tasks and the day view agree. `startDate` remains
`plans.start_date`.

## Extra and Move

`schedule.previewExtra(courseId, count)` accepts `count` from 1 through 50 and
only works for active `daily_episodes` plans. It adds a one-off capacity of
`count` to Shanghai today (or the next workday when today is a rest day or
`skipDate`) and reassigns the queue without changing the `dailyEpisodes`
baseline. Preview returns `targetDate`, `firstWorkday`, `days`, `finishDate`,
`changedTaskIds`, and warnings. Apply updates only tasks whose `scheduled_date`
actually changes; tasks whose date is unchanged keep `version`/`updated_at` and
emit no event. `changedTaskIds` / `affectedTaskCount` count actual reschedules;
an empty change set succeeds with zero writes and leaves the course version
unchanged.

`schedule.previewMove(taskId, targetDate)` moves one pending task. The target
must be a workday on or after today and not a `skipDate`. The target bucket is
existing target-day tasks plus the moved task at the end; later pending tasks
are re-laid from the following workday at the baseline. Moving later may leave
the source day underfilled and returns `SOURCE_DAY_UNDERFILLED` only when
`sourceDate >= Shanghai today`; moving an overdue task later does not produce a
past-source-day warning. If the course has any deferrable overdue pending
(`scheduled_date < Shanghai today`, episode `available=1`, `duration_sec>0`,
`excluded_from_plan=0`, `start_sec < duration_sec`), `previewMove` fails with
zero writes: `VALIDATION_FAILED` with `details.reason="CATCH_UP_REQUIRED"`.
Blocked pending does not trigger this guard. The App catches up once, refreshes
the workspace, and asks the user to press and hold the task again and reselect
a target date using the new dates. Done, skipped, and superseded rows stay
frozen.

## Overdue Catch-Up

`backend.tasks.catchUpOverdue()` is an explicit in-process maintenance call, not
a read and not an HTTP write endpoint. Ordinary reads — `backend.day.get()`,
`backend.courses.list/get()`, and the App's `readWorkspace`/`refreshWorkspace` —
are read-only and never catch up implicitly. It is invoked only from explicit
maintenance entrypoints: App launch through `catchUpAndReadWorkspace` (then the
day view must be read with the returned `today`), entering the Study page across
midnight, App foregrounding across midnight, manual “refresh today”,
best-effort after `complete`/`defer`, and one explicit recovery after a move
preview returns `CATCH_UP_REQUIRED` (never auto-retried). Restoring hidden courses and other
ordinary refreshes do not trigger it.

The result contains:

- `today`: the Shanghai date actually used by the catch-up transaction.
- `affectedPlanCount`: plans actually reflowed; skipped plans are excluded.
- `reflowedTaskCount`: pending rows whose task version was incremented.
- `movedTaskCount`: rows whose `scheduled_date` actually changed.
- `skippedPlans`: required array, `[]` when nothing was skipped. Elements are
  `{courseId, courseTitle, planId, reason: "DUPLICATE_PENDING_EPISODE" |
  "INVALID_PLAN_CONFIG", details?}`.

Skip rules: a plan with multiple deferrable pending tasks for the same
`episodeId` is skipped with zero writes and reported as
`DUPLICATE_PENDING_EPISODE`; an invalid plan configuration is reported as
`INVALID_PLAN_CONFIG`. Other plans continue in the same transaction.

Version rules: all reflowed deferrable pending tasks get `version + 1`
(including rows whose date is unchanged), but only tasks whose date actually
changes write an `auto_defer` event — a deliberate staged asymmetry. If at
least one task changes `scheduled_date`, each affected course's
`courses.version` increments exactly once; if the queue is only re-laid with no
date changes, the course version is unchanged and `courses.updated_at` is not
updated.

Warnings are advisory only and never block reads or apply:

- `DAILY_OVERLOAD` uses exact seconds per `(courseId, planId)`.
- `DAILY_EPISODE_OVERLOAD` counts distinct episodes per plan.
- `GLOBAL_DAILY_OVERLOAD` compares the all-course planned-minute snapshot with
  the configured threshold.
- `EXTRA_TARGET_MOVED_TO_WORKDAY` explains a rest-day/skip-date extra target.
- `SOURCE_DAY_UNDERFILLED` explains a source day left below baseline after a
  later move.

## Visibility

Task visibility follows the schedule contract:

- all plans, including archived plans;
- all non-soft-deleted courses;
- `scheduled_date` equal to the requested date;
- status `pending`, `done`, or `skipped`;
- `superseded` tasks excluded.

Blocked pending tasks remain visible and count toward totals and warnings.
Calendar aggregation and `globalOverloaded` use this same set. History queries
filter soft-deleted courses by default and aggregate `watch_records` by
`watched_on`, not by task scheduled date.
