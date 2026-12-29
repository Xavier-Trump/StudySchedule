import test from "node:test";
import assert from "node:assert/strict";
import { createBackend } from "../src/index.ts";
import { migrate } from "../src/db/migrate.ts";
import { NodeSqliteDriver } from "../src/db/nodeSqlite.ts";
import {
  SCHEMA_MIGRATIONS_DDL,
  SCHEMA_V1_SQL,
} from "../src/db/schema.ts";
import { BackendError } from "../src/errors.ts";
import {
  MAX_HISTORY_DAYS,
  createHistoryService,
  undoCompletion,
} from "../src/services/history.ts";
import type { UndoReceipt } from "../src/services/tasks.ts";
import {
  DATE,
  NEXT_DATE,
  TIMESTAMP,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

const COURSE_ID = "history_course";
const PLAN_ID = "history_plan";
const NOW = new Date("2026-11-25T04:00:00.000Z");
const LATE_NOW = new Date("2026-11-25T17:00:00.000Z");
const HISTORY_TODAY = "2026-11-25";

type TestDriver = ReturnType<typeof createTestDb>;

function expectCode(
  fn: () => unknown,
  code: string,
  reason?: string,
): void {
  assert.throws(fn, (error: unknown) => {
    assert.equal(error instanceof BackendError, true);
    assert.equal((error as BackendError).code, code);
    if (reason !== undefined) {
      assert.equal((error as BackendError).details.reason, reason);
    }
    return true;
  });
}

function watchCount(driver: TestDriver): number {
  return Number(
    driver
      .prepare("SELECT COUNT(*) AS count FROM watch_records")
      .get<{ count: number }>()?.count ?? 0,
  );
}

function undoWriteSnapshot(driver: TestDriver): {
  tasks: Record<string, unknown>[];
  watchRecords: Record<string, unknown>[];
  courses: Record<string, unknown>[];
} {
  return {
    tasks: driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>(),
    watchRecords: driver
      .prepare("SELECT * FROM watch_records ORDER BY id")
      .all<Record<string, unknown>>(),
    courses: driver
      .prepare("SELECT * FROM courses ORDER BY id")
      .all<Record<string, unknown>>(),
  };
}

function seedCourseWithEpisodes(
  driver: TestDriver,
  durations: readonly number[],
): void {
  insertCourse(driver, COURSE_ID, { title: "历史测试课程" });
  durations.forEach((durationSec, index) => {
    insertEpisode(driver, `ep${index + 1}`, COURSE_ID, {
      ordinal: index + 1,
      durationSec,
      title: `第 ${index + 1} 集`,
    });
  });
}

test("快捷撤销只接受本次完成，跨日、改期和再次完成后旧凭据不得删除新记录", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600]);
    const backend = createBackend(driver, { now: () => NOW });
    const applied = backend.plans.apply(backend.plans.preview(COURSE_ID).changeId);
    const [task] = backend.day.get(DATE).tasks;
    const first = backend.tasks.complete(task.id, task.version);
    assert.ok(first.undo);
    const receipt: UndoReceipt = first.undo;
    const before = undoWriteSnapshot(driver);
    expectCode(() => undoCompletion(driver, receipt, () => LATE_NOW), "VERSION_CONFLICT");
    assert.deepEqual(undoWriteSnapshot(driver), before);
    backend.tasks.undoCompletion(receipt);
    const [restored] = backend.day.get(DATE).tasks;
    assert.equal(restored.status, "pending");
    assert.equal(restored.planId, applied.planId);
    assert.equal(watchCount(driver), 0);
    const second = backend.tasks.complete(restored.id, restored.version);
    assert.ok(second.undo);
    const again = undoWriteSnapshot(driver);
    expectCode(() => backend.tasks.undoCompletion(receipt), "VERSION_CONFLICT");
    assert.deepEqual(undoWriteSnapshot(driver), again);
    const updated = second.undo;
    backend.history.updateDate(updated.recordId, "2026-11-24", updated.recordVersion);
    const changed = undoWriteSnapshot(driver);
    expectCode(() => backend.tasks.undoCompletion(updated), "VERSION_CONFLICT");
    assert.deepEqual(undoWriteSnapshot(driver), changed);
  } finally {
    driver.close();
  }
});

test("schema v1 -> v3 升级 backfill 已完成任务且重复迁移幂等", () => {
  const driver = new NodeSqliteDriver();
  try {
    driver.exec(SCHEMA_MIGRATIONS_DDL);
    driver.exec(SCHEMA_V1_SQL);
    driver
      .prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      )
      .run(1, TIMESTAMP);

    insertCourse(driver, "c1");
    insertEpisode(driver, "e1", "c1", { ordinal: 1, durationSec: 600 });
    insertEpisode(driver, "e2", "c1", { ordinal: 2, durationSec: 900 });
    insertEpisode(driver, "e3", "c1", { ordinal: 3, durationSec: 300 });
    insertPlan(driver, "p1", "c1", {
      mode: "daily_episodes",
      dailyEpisodes: 2,
    });
    insertTask(driver, "t_done_completed", "c1", "p1", "e1", 0, 600, {
      status: "done",
      completedAt: "2026-11-25T17:30:00.000Z",
      completedBy: "manual",
    });
    insertTask(driver, "t_done_fallback", "c1", "p1", "e2", 0, 900, {
      status: "done",
      scheduledDate: NEXT_DATE,
    });
    insertTask(driver, "t_pending", "c1", "p1", "e3", 0, 300, {
      status: "pending",
    });

    const first = migrate(driver, {
      now: () => new Date("2026-12-01T00:00:00.000Z"),
    });
    assert.deepEqual(first.appliedVersions, [2, 3]);
    assert.equal(first.currentVersion, 3);

    const rows = driver
      .prepare("SELECT * FROM watch_records ORDER BY id")
      .all<{
        id: string;
        course_id: string;
        episode_id: string;
        task_id: string | null;
        watched_on: string;
        start_sec: number;
        end_sec: number;
        source: string;
        version: number;
      }>();
    assert.equal(rows.length, 2);
    const completed = rows.find(
      (row) => row.id === "wr_task_t_done_completed",
    );
    assert.ok(completed);
    assert.equal(completed.course_id, "c1");
    assert.equal(completed.episode_id, "e1");
    assert.equal(completed.task_id, "t_done_completed");
    assert.equal(completed.watched_on, "2026-11-26");
    assert.equal(completed.start_sec, 0);
    assert.equal(completed.end_sec, 600);
    assert.equal(completed.source, "task");
    assert.equal(completed.version, 1);

    const fallback = rows.find(
      (row) => row.id === "wr_task_t_done_fallback",
    );
    assert.ok(fallback);
    assert.equal(fallback.watched_on, NEXT_DATE);
    assert.equal(
      rows.some((row) => row.task_id === "t_pending"),
      false,
    );

    const indexes = driver
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND tbl_name = 'watch_records'`,
      )
      .all<{ name: string }>()
      .map((row) => row.name);
    assert.equal(indexes.includes("ix_watch_records_watched_on"), true);
    assert.equal(
      indexes.includes("ix_watch_records_course_watched_on"),
      true,
    );

    const second = migrate(driver);
    assert.deepEqual(second.appliedVersions, []);
    assert.equal(second.currentVersion, 3);
    assert.equal(
      Number(
        driver
          .prepare("SELECT COUNT(*) AS count FROM schema_migrations")
          .get<{ count: number }>()?.count,
      ),
      3,
    );
    assert.equal(
      Number(
        driver
          .prepare("SELECT COUNT(*) AS count FROM watch_records")
          .get<{ count: number }>()?.count,
      ),
      2,
    );
  } finally {
    driver.close();
  }
});

test("complete 写一条 task record，幂等且 skip/defer 不写，日期为上海今天", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600, 600, 600, 300]);
    insertPlan(driver, PLAN_ID, COURSE_ID, {
      mode: "daily_episodes",
      dailyEpisodes: 2,
    });
    insertTask(driver, "t_done", COURSE_ID, PLAN_ID, "ep1", 0, 600);
    insertTask(driver, "t_skip", COURSE_ID, PLAN_ID, "ep2", 0, 600);
    insertTask(driver, "t_defer", COURSE_ID, PLAN_ID, "ep3", 0, 600);
    insertTask(driver, "t_existing", COURSE_ID, PLAN_ID, "ep4", 0, 300);
    driver
      .prepare(
        `INSERT INTO watch_records
          (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
           source,version,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "wr_task_t_existing",
        COURSE_ID,
        "ep4",
        "t_existing",
        "2026-11-01",
        0,
        300,
        "task",
        1,
        TIMESTAMP,
        TIMESTAMP,
      );

    const backend = createBackend(driver, {
      now: () => new Date(LATE_NOW),
    });
    const done = backend.tasks.complete("t_done", 1);
    assert.equal(done.status, "done");

    const rows = driver
      .prepare("SELECT * FROM watch_records ORDER BY id")
      .all<{
        id: string;
        task_id: string | null;
        watched_on: string;
        start_sec: number;
        end_sec: number;
        source: string;
      }>();
    assert.equal(rows.length, 2);
    const record = rows.find((row) => row.task_id === "t_done");
    assert.ok(record);
    assert.equal(record.id, "wr_task_t_done");
    assert.equal(record.watched_on, NEXT_DATE);
    assert.equal(record.start_sec, 0);
    assert.equal(record.end_sec, 600);
    assert.equal(record.source, "task");

    backend.tasks.complete("t_done", 1);
    assert.equal(watchCount(driver), 2);

    backend.tasks.complete("t_existing", 1);
    const existing = driver
      .prepare("SELECT watched_on, version FROM watch_records WHERE id = ?")
      .get<{ watched_on: string; version: number }>(
        "wr_task_t_existing",
      );
    assert.equal(existing?.watched_on, "2026-11-01");
    assert.equal(existing?.version, 1);
    assert.equal(watchCount(driver), 2);

    backend.tasks.skip("t_skip", 1, "已掌握");
    assert.equal(watchCount(driver), 2);

    backend.tasks.defer("t_defer", 1);
    assert.equal(watchCount(driver), 2);
  } finally {
    driver.close();
  }
});

test("manual 整集补记、幂等返回最早记录并 bump 课程版本与 plan_stale", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600]);
    insertPlan(driver, PLAN_ID, COURSE_ID, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    const history = createHistoryService(driver, () => new Date(NOW));

    const entry = history.addManual(COURSE_ID, "ep1", "2026-11-20");
    assert.equal(entry.courseId, COURSE_ID);
    assert.equal(entry.courseTitle, "历史测试课程");
    assert.equal(entry.episodeId, "ep1");
    assert.equal(entry.episodeIndex, 1);
    assert.equal(entry.episodeTitle, "第 1 集");
    assert.equal(entry.taskId, null);
    assert.equal(entry.source, "manual");
    assert.equal(entry.watchedOn, "2026-11-20");
    assert.equal(entry.startSec, 0);
    assert.equal(entry.endSec, 600);
    assert.equal(entry.durationSec, 600);
    assert.equal(entry.version, 1);

    const range = history.get("2026-11-20", "2026-11-20");
    assert.equal(range.days.length, 1);
    assert.equal(range.days[0].dayCount, 1);
    assert.equal(range.days[0].dayDurationSec, 600);
    assert.deepEqual(range.days[0].entries, [entry]);

    const courseAfterAdd = driver
      .prepare(
        "SELECT version, plan_stale FROM courses WHERE id = ?",
      )
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.equal(courseAfterAdd?.version, 2);
    assert.equal(courseAfterAdd?.plan_stale, 1);

    const repeated = history.addManual(
      COURSE_ID,
      "ep1",
      "2026-11-21",
    );
    assert.deepEqual(repeated, entry);
    assert.equal(watchCount(driver), 1);
    const courseAfterRepeat = driver
      .prepare(
        "SELECT version, plan_stale FROM courses WHERE id = ?",
      )
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.equal(courseAfterRepeat?.version, 2);
    assert.equal(courseAfterRepeat?.plan_stale, 1);

    expectCode(
      () => history.addManual(COURSE_ID, "ep1", "2026-11-26"),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => history.addManual(COURSE_ID, "ep1", "1999-12-31"),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => history.addManual("missing_course", "ep1", DATE),
      "COURSE_NOT_FOUND",
    );
  } finally {
    driver.close();
  }
});

test("manual 补记按当前时长精确判重：缩短后旧长记录不阻止新记录且旧历史保留", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600]);
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const first = backend.history.addManual(
      COURSE_ID,
      "ep1",
      "2026-11-20",
    );
    assert.equal(first.endSec, 600);
    assert.equal(backend.baselines.list(COURSE_ID).baselineCount, 1);

    driver
      .prepare("UPDATE episodes SET duration_sec = 300 WHERE id = ?")
      .run("ep1");
    driver
      .prepare("UPDATE courses SET version = version + 1 WHERE id = ?")
      .run(COURSE_ID);
    assert.equal(backend.baselines.list(COURSE_ID).baselineCount, 0);
    assert.equal(backend.stats.get().totalDurationSec, 300);

    const second = backend.history.addManual(
      COURSE_ID,
      "ep1",
      "2026-11-20",
    );
    assert.notEqual(second.id, first.id);
    assert.equal(second.startSec, 0);
    assert.equal(second.endSec, 300);
    assert.equal(second.durationSec, 300);
    assert.equal(watchCount(driver), 2);
    assert.equal(backend.baselines.list(COURSE_ID).baselineCount, 1);
    assert.equal(backend.stats.get().totalDurationSec, 300);

    const entries = backend.history.get("2026-11-20", "2026-11-20").days[0]
      .entries;
    assert.equal(entries.length, 2);
    assert.equal(entries.find((entry) => entry.id === first.id)?.endSec, 600);
    const repeated = backend.history.addManual(
      COURSE_ID,
      "ep1",
      "2026-11-20",
    );
    assert.deepEqual(repeated, second);
    assert.equal(watchCount(driver), 2);
  } finally {
    driver.close();
  }
});

test("manual 补记后 preview 跳过该集，apply 替代旧 pending 且无需新映射", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600, 600, 600]);
    const backend = createBackend(driver, { now: () => new Date(NOW) });

    const firstPreview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    backend.plans.apply(firstPreview.changeId);
    const ep1Task = backend.day
      .get(DATE)
      .tasks.find((task) => task.episodeId === "ep1");
    assert.ok(ep1Task);
    assert.equal(ep1Task.status, "pending");

    const history = createHistoryService(driver, () => new Date(NOW));
    history.addManual(COURSE_ID, "ep1", DATE);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(preview.coverageOk, true);
    assert.equal(preview.keptTaskCount, 0);
    assert.equal(preview.supersededTaskCount, 3);
    assert.equal(preview.newTaskCount, 2);
    assert.deepEqual(
      preview.days.map((day) => [
        day.date,
        day.tasks.map((task) => task.episodeId),
      ]),
      [
        [DATE, ["ep2"]],
        [NEXT_DATE, ["ep3"]],
      ],
    );
    assert.equal(
      preview.days.some((day) =>
        day.tasks.some((task) => task.episodeId === "ep1"),
      ),
      false,
    );

    const applied = backend.plans.apply(preview.changeId);
    assert.equal(applied.taskCount, 2);
    assert.equal(applied.supersededTaskCount, 3);

    const oldEp1 = driver
      .prepare(
        "SELECT status, version FROM tasks WHERE id = ?",
      )
      .get<{ status: string; version: number }>(ep1Task.id);
    assert.equal(oldEp1?.status, "superseded");
    assert.equal(oldEp1?.version, 2);
    assert.equal(
      driver
        .prepare(
          "SELECT 1 AS found FROM task_supersessions WHERE old_task_id = ?",
        )
        .get<{ found: number }>(ep1Task.id),
      undefined,
    );
    const mappings = driver
      .prepare("SELECT old_task_id FROM task_supersessions ORDER BY old_task_id")
      .all<{ old_task_id: string }>();
    assert.equal(mappings.length, 2);
    assert.equal(
      mappings.some((mapping) => mapping.old_task_id === ep1Task.id),
      false,
    );

    const newEpisodes = driver
      .prepare(
        `SELECT episode_id FROM tasks
         WHERE plan_id = ? AND status = 'pending'
         ORDER BY scheduled_date, episode_id`,
      )
      .all<{ episode_id: string }>(applied.planId)
      .map((row) => row.episode_id);
    assert.deepEqual(newEpisodes, ["ep2", "ep3"]);
    assert.equal(backend.courses.get(COURSE_ID)?.planStale, false);
  } finally {
    driver.close();
  }
});

test("remove manual 后该集重新进入计划，仍能正常 apply", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600, 600, 600]);
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const history = createHistoryService(driver, () => new Date(NOW));

    const first = backend.plans.preview(COURSE_ID, { dailyEpisodes: 2 });
    backend.plans.apply(first.changeId);
    const manual = history.addManual(COURSE_ID, "ep1", DATE);

    const second = backend.plans.preview(COURSE_ID, { dailyEpisodes: 1 });
    backend.plans.apply(second.changeId);
    assert.equal(
      driver
        .prepare(
          "SELECT COUNT(*) AS count FROM task_supersessions WHERE old_task_id IN (SELECT id FROM tasks WHERE episode_id = 'ep1')",
        )
        .get<{ count: number }>()?.count,
      0,
    );

    const courseBeforeRemove = backend.courses.get(COURSE_ID);
    assert.ok(courseBeforeRemove);
    const removed = history.removeRecord(manual.id, manual.version);
    assert.deepEqual(removed, { removed: true, taskRestored: false });

    const courseAfterRemove = backend.courses.get(COURSE_ID);
    assert.ok(courseAfterRemove);
    assert.equal(
      courseAfterRemove.version,
      Number(courseBeforeRemove.version) + 1,
    );
    assert.equal(courseAfterRemove.planStale, true);
    const remaining = driver
      .prepare("SELECT COUNT(*) AS count FROM watch_records")
      .get<{ count: number }>();
    assert.equal(remaining?.count, 0);

    assert.throws(
      () => history.removeRecord(manual.id, manual.version),
      (error: unknown) => {
        assert.equal(error instanceof BackendError, true);
        assert.equal((error as BackendError).code, "VALIDATION_FAILED");
        assert.equal(
          (error as BackendError).details.reason,
          "HISTORY_NOT_FOUND",
        );
        return true;
      },
    );
    assert.equal(
      backend.courses.get(COURSE_ID)?.version,
      courseAfterRemove.version,
    );
    assert.equal(backend.courses.get(COURSE_ID)?.planStale, true);
    assert.equal(watchCount(driver), 0);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(preview.coverageOk, true);
    assert.deepEqual(
      preview.days.map((day) => [
        day.date,
        day.tasks.map((task) => task.episodeId),
      ]),
      [
        [DATE, ["ep1"]],
        [NEXT_DATE, ["ep2"]],
        ["2026-11-27", ["ep3"]],
      ],
    );

    const applied = backend.plans.apply(preview.changeId);
    const newEp1 = driver
      .prepare(
        `SELECT 1 AS found FROM tasks
         WHERE plan_id = ? AND episode_id = 'ep1' AND status = 'pending'`,
      )
      .get<{ found: number }>(applied.planId);
    assert.equal(newEp1?.found, 1);
  } finally {
    driver.close();
  }
});

test("task 记录可删除并恢复任务为 pending，删除后可再次 complete", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600, 600, 600]);
    insertPlan(driver, PLAN_ID, COURSE_ID, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(driver, "t_task", COURSE_ID, PLAN_ID, "ep1", 0, 600);
    insertTask(driver, "t_free", COURSE_ID, PLAN_ID, "ep2", 0, 600, {
      status: "done",
      completedAt: TIMESTAMP,
      completedBy: "manual",
    });
    driver
      .prepare(
        `INSERT INTO watch_records
          (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
           source,version,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "wr_task_t_free",
        COURSE_ID,
        "ep2",
        "t_free",
        "2026-11-10",
        0,
        600,
        "task",
        1,
        TIMESTAMP,
        TIMESTAMP,
      );

    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const history = createHistoryService(driver, () => new Date(NOW));
    backend.tasks.complete("t_task", 1);
    const taskRecord = history
      .get(DATE, DATE)
      .days[0].entries.find((entry) => entry.taskId === "t_task");
    assert.ok(taskRecord);

    const taskBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>("t_task");
    assert.ok(taskBefore);
    assert.equal(taskBefore.status, "done");
    assert.equal(taskBefore.skip_reason, null);
    assert.equal(taskBefore.completed_at, NOW.toISOString());
    assert.equal(taskBefore.completed_by, "manual");
    assert.equal(taskBefore.completed_position_sec, null);
    assert.equal(taskBefore.version, 2);
    const courseBefore = driver
      .prepare("SELECT version, plan_stale FROM courses WHERE id = ?")
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.equal(courseBefore?.version, 1);
    assert.equal(courseBefore?.plan_stale, 0);
    assert.equal(watchCount(driver), 2);

    const result = backend.history.removeRecord(
      taskRecord.id,
      taskRecord.version,
    );
    assert.deepEqual(result, { removed: true, taskRestored: true });

    assert.equal(
      driver
        .prepare("SELECT 1 AS found FROM watch_records WHERE id = ?")
        .get<{ found: number }>(taskRecord.id)?.found,
      undefined,
    );
    const taskAfter = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>("t_task");
    assert.ok(taskAfter);
    assert.equal(taskAfter.status, "pending");
    assert.equal(taskAfter.skip_reason, null);
    assert.equal(taskAfter.completed_at, null);
    assert.equal(taskAfter.completed_by, null);
    assert.equal(taskAfter.completed_position_sec, null);
    assert.equal(taskAfter.version, 3);
    assert.equal(taskAfter.updated_at, NOW.toISOString());
    const courseAfter = driver
      .prepare("SELECT version, plan_stale FROM courses WHERE id = ?")
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.equal(courseAfter?.version, 2);
    assert.equal(courseAfter?.plan_stale, 1);
    const freeTask = driver
      .prepare("SELECT status FROM tasks WHERE id = ?")
      .get<{ status: string }>("t_free");
    assert.equal(freeTask?.status, "done");
    assert.equal(watchCount(driver), 1);

    const completedAgain = backend.tasks.complete("t_task", 3);
    assert.equal(completedAgain.status, "done");
    const regenerated = driver
      .prepare(
        `SELECT id, source, watched_on, version
         FROM watch_records WHERE task_id = ?`,
      )
      .get<{
        id: string;
        source: string;
        watched_on: string;
        version: number;
      }>("t_task");
    assert.ok(regenerated);
    assert.equal(regenerated.id, "wr_task_t_task");
    assert.equal(regenerated.source, "task");
    assert.equal(regenerated.watched_on, DATE);
    assert.equal(regenerated.version, 1);
    assert.equal(watchCount(driver), 2);
  } finally {
    driver.close();
  }
});

test("删除 task 历史恢复 pending 后 plans.preview 重新纳入该集", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600, 600]);
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const history = createHistoryService(driver, () => new Date(NOW));

    const initial = backend.plans.preview(COURSE_ID, { dailyEpisodes: 1 });
    const applied = backend.plans.apply(initial.changeId);
    assert.equal(applied.taskCount, 2);

    const ep1Task = backend.day
      .get(DATE)
      .tasks.find((task) => task.episodeId === "ep1");
    assert.ok(ep1Task);
    assert.equal(ep1Task.status, "pending");
    const completed = backend.tasks.complete(ep1Task.id, ep1Task.version);
    assert.equal(completed.status, "done");

    const taskRecord = history
      .get(DATE, DATE)
      .days[0].entries.find((entry) => entry.taskId === ep1Task.id);
    assert.ok(taskRecord);
    assert.equal(taskRecord.source, "task");
    assert.equal(taskRecord.episodeId, "ep1");

    const whileDone = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(
      whileDone.days.some((day) =>
        day.tasks.some((task) => task.episodeId === "ep1"),
      ),
      false,
    );

    const removed = backend.history.removeRecord(
      taskRecord.id,
      taskRecord.version,
    );
    assert.deepEqual(removed, { removed: true, taskRestored: true });
    const restored = driver
      .prepare("SELECT status FROM tasks WHERE id = ?")
      .get<{ status: string }>(ep1Task.id);
    assert.equal(restored?.status, "pending");

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(preview.coverageOk, true);
    assert.deepEqual(
      preview.days.map((day) => [
        day.date,
        day.tasks.map((task) => task.episodeId),
      ]),
      [
        [DATE, ["ep1"]],
        [NEXT_DATE, ["ep2"]],
      ],
    );
    assert.equal(
      preview.days.some((day) =>
        day.tasks.some((task) => task.episodeId === "ep1"),
      ),
      true,
    );
  } finally {
    driver.close();
  }
});

test("removeRecord version conflict 时记录、任务与课程均不变", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600]);
    insertPlan(driver, PLAN_ID, COURSE_ID, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(driver, "t_conflict", COURSE_ID, PLAN_ID, "ep1", 0, 600);
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const history = createHistoryService(driver, () => new Date(NOW));
    backend.tasks.complete("t_conflict", 1);
    const record = history
      .get(DATE, DATE)
      .days[0].entries.find((entry) => entry.taskId === "t_conflict");
    assert.ok(record);

    const recordBefore = driver
      .prepare("SELECT * FROM watch_records WHERE id = ?")
      .get<Record<string, unknown>>(record.id);
    const taskBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>("t_conflict");
    const courseBefore = driver
      .prepare("SELECT version, plan_stale FROM courses WHERE id = ?")
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.ok(recordBefore);
    assert.ok(taskBefore);
    assert.ok(courseBefore);

    expectCode(
      () => history.removeRecord(record.id, record.version + 1),
      "VERSION_CONFLICT",
    );

    const recordAfter = driver
      .prepare("SELECT * FROM watch_records WHERE id = ?")
      .get<Record<string, unknown>>(record.id);
    const taskAfter = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>("t_conflict");
    const courseAfter = driver
      .prepare("SELECT version, plan_stale FROM courses WHERE id = ?")
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.deepEqual(recordAfter, recordBefore);
    assert.deepEqual(taskAfter, taskBefore);
    assert.deepEqual(courseAfter, courseBefore);
  } finally {
    driver.close();
  }
});

test("task 记录关联任务非 done 时仍可删除且不修改任务", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600]);
    insertPlan(driver, PLAN_ID, COURSE_ID, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(driver, "t_pending", COURSE_ID, PLAN_ID, "ep1", 0, 600);
    driver
      .prepare(
        `INSERT INTO watch_records
          (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
           source,version,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "wr_task_t_pending",
        COURSE_ID,
        "ep1",
        "t_pending",
        "2026-11-10",
        0,
        600,
        "task",
        1,
        TIMESTAMP,
        TIMESTAMP,
      );

    const history = createHistoryService(driver, () => new Date(NOW));
    const taskBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>("t_pending");
    const courseBefore = driver
      .prepare("SELECT version, plan_stale FROM courses WHERE id = ?")
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.ok(taskBefore);
    assert.ok(courseBefore);
    assert.equal(taskBefore.status, "pending");
    assert.equal(taskBefore.version, 1);
    assert.equal(taskBefore.updated_at, TIMESTAMP);
    assert.equal(courseBefore.version, 1);
    assert.equal(courseBefore.plan_stale, 0);

    const removed = history.removeRecord("wr_task_t_pending", 1);
    assert.deepEqual(removed, {
      removed: true,
      taskRestored: false,
    });

    assert.equal(
      driver
        .prepare("SELECT 1 AS found FROM watch_records WHERE id = ?")
        .get<{ found: number }>("wr_task_t_pending")?.found,
      undefined,
    );
    const taskAfter = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>("t_pending");
    const courseAfter = driver
      .prepare("SELECT version, plan_stale FROM courses WHERE id = ?")
      .get<{ version: number; plan_stale: number }>(COURSE_ID);
    assert.deepEqual(taskAfter, taskBefore);
    assert.equal(taskAfter?.status, "pending");
    assert.equal(taskAfter?.version, taskBefore.version);
    assert.equal(taskAfter?.updated_at, taskBefore.updated_at);
    assert.equal(taskAfter?.completed_at, null);
    assert.equal(taskAfter?.completed_by, null);
    assert.equal(taskAfter?.completed_position_sec, null);
    assert.equal(courseAfter?.version, 2);
    assert.equal(courseAfter?.plan_stale, 1);
  } finally {
    driver.close();
  }
});

test("updateDate 乐观锁、未来日期拒绝，task record 改日期不改 tasks", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600]);
    insertPlan(driver, PLAN_ID, COURSE_ID, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    const history = createHistoryService(driver, () => new Date(NOW));

    const manual = history.addManual(COURSE_ID, "ep1", "2026-11-10");
    const courseVersionAfterAdd = driver
      .prepare("SELECT version FROM courses WHERE id = ?")
      .get<{ version: number }>(COURSE_ID)?.version;

    const updated = history.updateDate(
      manual.id,
      "2026-11-18",
      1,
    );
    assert.equal(updated.watchedOn, "2026-11-18");
    assert.equal(updated.version, 2);
    assert.equal(
      driver
        .prepare("SELECT version FROM courses WHERE id = ?")
        .get<{ version: number }>(COURSE_ID)?.version,
      courseVersionAfterAdd,
    );

    const beforeConflict = driver
      .prepare("SELECT * FROM watch_records WHERE id = ?")
      .get<Record<string, unknown>>(manual.id);
    assert.ok(beforeConflict);
    expectCode(
      () => history.updateDate(manual.id, "2026-11-19", 1),
      "VERSION_CONFLICT",
    );
    const afterConflict = driver
      .prepare("SELECT * FROM watch_records WHERE id = ?")
      .get<Record<string, unknown>>(manual.id);
    assert.deepEqual(afterConflict, beforeConflict);

    expectCode(
      () => history.updateDate(manual.id, "2026-11-26", 2),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => history.updateDate(manual.id, "1999-12-31", 2),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => history.updateDate("missing_record", DATE, 1),
      "VALIDATION_FAILED",
    );

    insertTask(driver, "t_update", COURSE_ID, PLAN_ID, "ep1", 0, 600);
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    backend.tasks.complete("t_update", 1);
    const taskRecord = history
      .get(DATE, DATE)
      .days[0].entries.find((entry) => entry.source === "task");
    assert.ok(taskRecord);
    const taskBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>("t_update");
    assert.ok(taskBefore);
    const courseBeforeTaskUpdate = driver
      .prepare("SELECT version FROM courses WHERE id = ?")
      .get<{ version: number }>(COURSE_ID)?.version;

    const taskUpdated = history.updateDate(
      taskRecord.id,
      "2026-11-12",
      1,
    );
    assert.equal(taskUpdated.watchedOn, "2026-11-12");
    assert.equal(taskUpdated.version, 2);
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks WHERE id = ?")
        .get<Record<string, unknown>>("t_update"),
      taskBefore,
    );
    assert.equal(
      driver
        .prepare("SELECT version FROM courses WHERE id = ?")
        .get<{ version: number }>(COURSE_ID)?.version,
      courseBeforeTaskUpdate,
    );
  } finally {
    driver.close();
  }
});

test("get 跨月聚合、空日期、总时长与 62 天上限", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600, 1200, 300]);
    const history = createHistoryService(driver, () => new Date(NOW));
    const first = history.addManual(COURSE_ID, "ep1", "2026-10-31");
    const second = history.addManual(COURSE_ID, "ep2", "2026-11-01");
    assert.notEqual(first.id, second.id);
    driver
      .prepare(
        `INSERT INTO watch_records
          (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
           source,version,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        "wr_task_ep3_seed",
        COURSE_ID,
        "ep3",
        null,
        "2026-11-01",
        0,
        300,
        "task",
        1,
        TIMESTAMP,
        TIMESTAMP,
      );

    const range = history.get("2026-10-29", "2026-11-01");
    assert.deepEqual(
      range.days.map((day) => day.date),
      [
        "2026-10-29",
        "2026-10-30",
        "2026-10-31",
        "2026-11-01",
      ],
    );
    assert.deepEqual(
      range.days.map((day) => day.dayCount),
      [0, 0, 1, 2],
    );
    assert.deepEqual(
      range.days.map((day) => day.dayDurationSec),
      [0, 0, 600, 1500],
    );
    assert.deepEqual(range.days[0].entries, []);
    assert.equal(range.days[2].entries[0].episodeId, "ep1");
    assert.deepEqual(
      range.days[3].entries.map((entry) => [
        entry.episodeId,
        entry.durationSec,
        entry.source,
      ]),
      [
        ["ep2", 1200, "manual"],
        ["ep3", 300, "task"],
      ],
    );

    const full = history.get("2026-09-25", "2026-11-25");
    assert.equal(full.days.length, MAX_HISTORY_DAYS);
    assert.equal(MAX_HISTORY_DAYS, 62);
    assert.equal(full.days[0].date, "2026-09-25");
    assert.equal(full.days.at(-1)?.date, "2026-11-25");

    expectCode(
      () => history.get("2026-09-24", "2026-11-25"),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => history.get("2026-11-25", "2026-11-24"),
      "VALIDATION_FAILED",
    );
  } finally {
    driver.close();
  }
});

test("manual 补记拒绝不可用集与不属于课程的集", () => {
  const driver = createTestDb();
  try {
    seedCourseWithEpisodes(driver, [600]);
    insertCourse(driver, "other_course");
    insertEpisode(driver, "other_ep", "other_course", {
      ordinal: 1,
      durationSec: 600,
    });
    driver
      .prepare("UPDATE episodes SET available = 0 WHERE id = 'ep1'")
      .run();
    const history = createHistoryService(driver, () => new Date(NOW));

    expectCode(
      () => history.addManual(COURSE_ID, "ep1", DATE),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => history.addManual(COURSE_ID, "other_ep", DATE),
      "VALIDATION_FAILED",
    );
    driver
      .prepare("UPDATE courses SET deleted_at = ? WHERE id = ?")
      .run(TIMESTAMP, COURSE_ID);
    expectCode(
      () => history.addManual(COURSE_ID, "ep1", DATE),
      "COURSE_NOT_FOUND",
    );
  } finally {
    driver.close();
  }
});
