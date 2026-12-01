import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBackend } from "../src/index.ts";
import { BackendError } from "../src/errors.ts";
import { getSequenceGap } from "../src/services/tasks.ts";
import {
  DATE,
  NEXT_DATE,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

const NOW = new Date("2026-11-25T04:00:00.000Z");
const TIMESTAMP = NOW.toISOString();
const COURSE_ID = "task_course";
const PLAN_ID = "task_plan";
const DEFER_NOW = new Date("2026-11-26T04:00:00.000Z");
const DEFER_TODAY = "2026-11-26";
const DEFER_NEXT_DATE = "2026-11-27";
const DEFER_THIRD_DATE = "2026-11-28";
const DEFER_SUNDAY = "2026-11-29";
const DEFER_MONDAY = "2026-11-30";
const DEFER_COURSE_ID = "defer_course";
const CATCH_UP_DAY_ONE = "2026-11-23";
const CATCH_UP_DAY_TWO = "2026-11-24";
const CATCH_UP_TODAY = DATE;
const CATCH_UP_NEXT_DATE = NEXT_DATE;
const CATCH_UP_THIRD_DATE = "2026-11-27";
const CATCH_UP_FOURTH_DATE = "2026-11-28";
const CATCH_UP_COURSE_ID = "catchup_course";
const CATCH_UP_PLAN_ID = "catchup_plan";
const CATCH_UP_LATE_NOW = new Date("2026-11-25T16:00:00.000Z");
const SEQUENCE_COURSE_ID = "sequence_course";
const SEQUENCE_PLAN_ID = "sequence_plan";

type TestDriver = ReturnType<typeof createTestDb>;
type TestBackend = ReturnType<typeof createBackend>;

interface PendingTaskStateRow {
  id: string;
  episode_id: string;
  scheduled_date: string;
  version: number;
}

interface DeferEventRow {
  id: string;
  task_id: string | null;
  episode_id: string | null;
  type: string;
  payload_json: string;
  created_at: string;
}

interface CatchUpEpisodeSpec {
  id: string;
  ordinal: number;
  durationSec?: number;
  available?: number;
  excludedFromPlan?: number;
}

interface CatchUpTaskSpec {
  id: string;
  episodeId: string;
  scheduledDate: string;
  startSec?: number;
  endSec?: number;
  status?: "pending" | "done" | "skipped" | "superseded";
  version?: number;
}

interface CatchUpCourseSpec {
  courseId: string;
  planId: string;
  deletedAt?: string | null;
  dailyEpisodes?: number;
  restWeekdays?: number[];
  skipDates?: string[];
  episodes: CatchUpEpisodeSpec[];
  tasks: CatchUpTaskSpec[];
}

function expectCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.equal(error instanceof BackendError, true);
    assert.equal((error as BackendError).code, code);
    return true;
  });
}

function seedTask(
  driver: ReturnType<typeof createTestDb>,
  taskId: string,
  options: {
    episodeId?: string;
    startSec?: number;
    status?: "pending" | "done" | "skipped" | "superseded";
    version?: number;
  } = {},
): void {
  const episodeId = options.episodeId ?? "ep1";
  const startSec = options.startSec ?? 0;
  insertTask(
    driver,
    taskId,
    COURSE_ID,
    PLAN_ID,
    episodeId,
    startSec,
    startSec + 600,
    {
      status: options.status ?? "pending",
      version: options.version ?? 1,
    },
  );
}

function createBaseDriver() {
  const driver = createTestDb();
  insertCourse(driver, COURSE_ID, { title: "任务测试课程" });
  insertEpisode(driver, "ep1", COURSE_ID, {
    ordinal: 1,
    durationSec: 3600,
    bvid: "BV19E411D78Q",
    page: 1,
    positionSec: 120,
  });
  insertPlan(driver, PLAN_ID, COURSE_ID, {
    mode: "daily_episodes",
    dailyEpisodes: 1,
  });
  return driver;
}

function createDeferFixture(
  driver: TestDriver,
  episodeCount = 5,
  dailyEpisodes = 2,
) {
  insertCourse(driver, DEFER_COURSE_ID, { title: "顺延队列课程" });
  for (let index = 0; index < episodeCount; index += 1) {
    insertEpisode(driver, `ep${index + 1}`, DEFER_COURSE_ID, {
      ordinal: index + 1,
      durationSec: 600,
    });
  }
  const backend = createBackend(driver, {
    now: () => new Date(DEFER_NOW),
  });
  const preview = backend.plans.preview(DEFER_COURSE_ID, {
    dailyEpisodes,
  });
  const applied = backend.plans.apply(preview.changeId);
  return { backend, applied };
}

function seedCatchUpCourse(
  driver: TestDriver,
  spec: CatchUpCourseSpec,
): void {
  insertCourse(driver, spec.courseId, {
    title: `自动顺延课程 ${spec.courseId}`,
    deletedAt: spec.deletedAt ?? null,
  });
  for (const episode of spec.episodes) {
    insertEpisode(driver, episode.id, spec.courseId, {
      ordinal: episode.ordinal,
      durationSec: episode.durationSec ?? 600,
      available: episode.available ?? 1,
      excludedFromPlan: episode.excludedFromPlan ?? 0,
    });
  }
  insertPlan(driver, spec.planId, spec.courseId, {
    mode: "daily_episodes",
    dailyEpisodes: spec.dailyEpisodes ?? 2,
    restWeekdays: spec.restWeekdays ?? [],
    skipDates: spec.skipDates ?? [],
  });
  for (const task of spec.tasks) {
    insertTask(
      driver,
      task.id,
      spec.courseId,
      spec.planId,
      task.episodeId,
      task.startSec ?? 0,
      task.endSec ?? 600,
      {
        scheduledDate: task.scheduledDate,
        status: task.status ?? "pending",
        version: task.version ?? 1,
      },
    );
  }
}

function createCatchUpFixture(driver: TestDriver) {
  const episodeIds = ["ep_a", "ep_b", "ep_c", "ep_d", "ep_e", "ep_f"];
  const scheduledDates = [
    CATCH_UP_DAY_ONE,
    CATCH_UP_DAY_ONE,
    CATCH_UP_DAY_TWO,
    CATCH_UP_DAY_TWO,
    CATCH_UP_TODAY,
    CATCH_UP_TODAY,
  ];
  seedCatchUpCourse(driver, {
    courseId: CATCH_UP_COURSE_ID,
    planId: CATCH_UP_PLAN_ID,
    dailyEpisodes: 2,
    episodes: episodeIds.map((id, index) => ({
      id,
      ordinal: index + 1,
    })),
    tasks: episodeIds.map((episodeId, index) => ({
      id: `task_${episodeId}`,
      episodeId,
      scheduledDate: scheduledDates[index],
    })),
  });
  return createBackend(driver, { now: () => new Date(NOW) });
}

function autoDeferEventRows(driver: TestDriver): DeferEventRow[] {
  return driver
    .prepare(
      `SELECT id,task_id,episode_id,type,payload_json,created_at
       FROM task_events
       WHERE type = 'auto_defer'
       ORDER BY id`,
    )
    .all<DeferEventRow>();
}

function episodesOn(backend: TestBackend, date: string): string[] {
  return backend.day
    .get(date)
    .tasks.filter((task) => task.status !== "superseded")
    .map((task) => task.episodeId);
}

function taskForEpisode(
  backend: TestBackend,
  date: string,
  episodeId: string,
) {
  const task = backend.day
    .get(date)
    .tasks.find((item) => item.episodeId === episodeId);
  assert.ok(task);
  return task;
}

function pendingEpisodesOn(
  backend: TestBackend,
  date: string,
): string[] {
  return backend.day
    .get(date)
    .tasks.filter((task) => task.status === "pending")
    .map((task) => task.episodeId);
}

function pendingTaskRows(
  driver: TestDriver,
  planId: string,
): PendingTaskStateRow[] {
  return driver
    .prepare(
      `SELECT id,episode_id,scheduled_date,version
       FROM tasks
       WHERE plan_id = ? AND status = 'pending'
       ORDER BY id`,
    )
    .all<PendingTaskStateRow>(planId);
}

function deferEventRows(driver: TestDriver): DeferEventRow[] {
  return driver
    .prepare(
      `SELECT id,task_id,episode_id,type,payload_json,created_at
       FROM task_events
       WHERE type = 'defer'
       ORDER BY id`,
    )
    .all<DeferEventRow>();
}

function sequenceRestoreEventRows(driver: TestDriver): DeferEventRow[] {
  return driver
    .prepare(
      `SELECT id,task_id,episode_id,type,payload_json,created_at
       FROM task_events
       WHERE type = 'sequence_restore'
       ORDER BY id`,
    )
    .all<DeferEventRow>();
}

function insertManualCompleteRecord(
  driver: TestDriver,
  courseId: string,
  episodeId: string,
  durationSec: number,
): void {
  driver
    .prepare(
      `INSERT INTO watch_records
        (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
         source,version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      `wr_sequence_manual_${episodeId}`,
      courseId,
      episodeId,
      null,
      DATE,
      0,
      durationSec,
      "manual",
      1,
      TIMESTAMP,
      TIMESTAMP,
    );
}

function seedSequenceRepairFixture(driver: TestDriver): TestBackend {
  seedCatchUpCourse(driver, {
    courseId: SEQUENCE_COURSE_ID,
    planId: SEQUENCE_PLAN_ID,
    dailyEpisodes: 2,
    episodes: [1, 2, 3, 4, 5].map((ordinal) => ({
      id: `seq_ep${ordinal}`,
      ordinal,
    })),
    tasks: [
      {
        id: "seq_done1",
        episodeId: "seq_ep1",
        scheduledDate: "2026-11-23",
        status: "done",
      },
      {
        id: "seq_done2",
        episodeId: "seq_ep2",
        scheduledDate: "2026-11-24",
        status: "done",
      },
      {
        id: "seq_t4",
        episodeId: "seq_ep4",
        scheduledDate: DATE,
      },
      {
        id: "seq_t3",
        episodeId: "seq_ep3",
        scheduledDate: NEXT_DATE,
      },
      {
        id: "seq_t5",
        episodeId: "seq_ep5",
        scheduledDate: "2026-11-27",
      },
    ],
  });
  return createBackend(driver, { now: () => new Date(NOW) });
}

test("complete 乐观锁更新、幂等返回且不改 episode_progress", () => {
  const driver = createBaseDriver();
  seedTask(driver, "t1");
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const done = backend.tasks.complete("t1", 1);
    assert.equal(done.id, "t1");
    assert.equal(done.status, "done");
    assert.equal(done.version, 2);
    assert.equal(done.completedAt, TIMESTAMP);
    assert.equal(done.completedBy, "manual");
    assert.equal(done.completedPositionSec, null);
    assert.equal(done.skipReason, null);

    const row = driver
      .prepare(
        `SELECT
           status,completed_at,completed_by,completed_position_sec,
           version,updated_at
         FROM tasks WHERE id = 't1'`,
      )
      .get<Record<string, unknown>>();
    assert.equal(row?.status, "done");
    assert.equal(row?.completed_at, TIMESTAMP);
    assert.equal(row?.completed_by, "manual");
    assert.equal(row?.completed_position_sec, null);
    assert.equal(row?.version, 2);
    assert.equal(row?.updated_at, TIMESTAMP);

    const repeated = backend.tasks.complete("t1", 1);
    assert.deepEqual(repeated, done);
    assert.equal(backend.day.get(DATE).tasks[0].status, "done");

    const progress = driver
      .prepare(
        "SELECT position_sec FROM episode_progress WHERE episode_id = 'ep1'",
      )
      .get<{ position_sec: number }>();
    assert.equal(progress?.position_sec, 120);
  } finally {
    driver.close();
  }
});

test("defer 将当前集移到队尾并从上海今天按每日集数重铺", () => {
  const driver = createTestDb();
  try {
    const { backend, applied } = createDeferFixture(driver);

    assert.deepEqual(episodesOn(backend, DEFER_TODAY), ["ep1", "ep2"]);
    assert.deepEqual(episodesOn(backend, DEFER_NEXT_DATE), [
      "ep3",
      "ep4",
    ]);
    assert.deepEqual(episodesOn(backend, DEFER_THIRD_DATE), ["ep5"]);

    const target = taskForEpisode(backend, DEFER_TODAY, "ep1");
    const before = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(target.id);
    assert.ok(before);

    const deferred = backend.tasks.defer(target.id, target.version);
    assert.equal(deferred.id, target.id);
    assert.equal(deferred.status, "pending");
    assert.equal(deferred.scheduledDate, DEFER_THIRD_DATE);
    assert.equal(deferred.version, 2);

    const after = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(target.id);
    assert.ok(after);
    assert.deepEqual(
      Object.keys(before)
        .filter((key) => before[key] !== after[key])
        .sort(),
      ["scheduled_date", "version"],
    );
    assert.equal(after.updated_at, DEFER_NOW.toISOString());

    assert.deepEqual(episodesOn(backend, DEFER_TODAY), ["ep2", "ep3"]);
    assert.deepEqual(episodesOn(backend, DEFER_NEXT_DATE), [
      "ep4",
      "ep5",
    ]);
    assert.deepEqual(episodesOn(backend, DEFER_THIRD_DATE), ["ep1"]);

    const rows = driver
      .prepare(
        `SELECT id,episode_id,status,version
         FROM tasks
         WHERE plan_id = ?
         ORDER BY id`,
      )
      .all<{
        id: string;
        episode_id: string;
        status: string;
        version: number;
      }>(applied.planId);
    assert.equal(rows.length, 5);
    assert.equal(
      rows.every(
        (row) => row.status === "pending" && row.version === 2,
      ),
      true,
    );
    assert.equal(new Set(rows.map((row) => row.episode_id)).size, 5);
  } finally {
    driver.close();
  }
});

test("每日 3 集重排为 2 集并应用后，今日与 finishDate 都使用新队列", () => {
  const driver = createTestDb();
  try {
    const { backend, applied: first } = createDeferFixture(
      driver,
      5,
      3,
    );
    assert.deepEqual(episodesOn(backend, DEFER_TODAY), [
      "ep1",
      "ep2",
      "ep3",
    ]);
    assert.equal(first.finishDate, DEFER_NEXT_DATE);

    const preview = backend.plans.preview(DEFER_COURSE_ID, {
      dailyEpisodes: 2,
    });
    const applied = backend.plans.apply(preview.changeId);
    const todayPending = backend.day
      .get(DEFER_TODAY)
      .tasks.filter((task) => task.status === "pending");

    assert.equal(todayPending.length, 2);
    assert.equal(
      todayPending.every(
        (task) =>
          task.planId === applied.planId && task.status === "pending",
      ),
      true,
    );

    const course = backend.courses.get(DEFER_COURSE_ID);
    assert.equal(course?.activePlan?.dailyEpisodes, 2);
    assert.equal(course?.activePlan?.finishDate, DEFER_THIRD_DATE);

    const lastScheduled = driver
      .prepare(
        `SELECT MAX(scheduled_date) AS date
         FROM tasks
         WHERE plan_id = ? AND status = 'pending'`,
      )
      .get<{ date: string }>(applied.planId);
    assert.equal(course?.activePlan?.finishDate, lastScheduled?.date);
  } finally {
    driver.close();
  }
});

test("defer 从今天重铺时 finishDate 使用 scheduled_date 而非 planned_date", () => {
  const driver = createTestDb();
  let current = new Date("2026-11-25T04:00:00.000Z");
  try {
    insertCourse(driver, DEFER_COURSE_ID, { title: "跨日顺延课程" });
    for (let index = 0; index < 5; index += 1) {
      insertEpisode(driver, `ep${index + 1}`, DEFER_COURSE_ID, {
        ordinal: index + 1,
        durationSec: 600,
      });
    }
    const backend = createBackend(driver, {
      now: () => new Date(current),
    });
    const first = backend.plans.preview(DEFER_COURSE_ID, {
      dailyEpisodes: 2,
    });
    const applied = backend.plans.apply(first.changeId);
    assert.equal(
      backend.courses.get(DEFER_COURSE_ID)?.activePlan?.finishDate,
      "2026-11-27",
    );

    current = new Date(DEFER_NOW);
    const target = taskForEpisode(backend, "2026-11-25", "ep1");
    backend.tasks.defer(target.id, target.version);

    const activePlan = backend.courses.get(DEFER_COURSE_ID)?.activePlan;
    const lastScheduled = driver
      .prepare(
        `SELECT MAX(scheduled_date) AS date
         FROM tasks
         WHERE plan_id = ? AND status = 'pending'`,
      )
      .get<{ date: string }>(applied.planId);
    assert.equal(activePlan?.startDate, "2026-11-25");
    assert.equal(activePlan?.finishDate, DEFER_THIRD_DATE);
    assert.equal(activePlan?.finishDate, lastScheduled?.date);
    assert.deepEqual(episodesOn(backend, DEFER_THIRD_DATE), ["ep1"]);
  } finally {
    driver.close();
  }
});

test("done 任务在 defer 重铺队列时整行冻结", () => {
  const driver = createTestDb();
  try {
    const { backend } = createDeferFixture(driver);
    const done = taskForEpisode(backend, DEFER_TODAY, "ep1");
    backend.tasks.complete(done.id, done.version);
    const before = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(done.id);
    assert.ok(before);

    const target = taskForEpisode(backend, DEFER_TODAY, "ep2");
    backend.tasks.defer(target.id, target.version);

    const after = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(done.id);
    assert.ok(after);
    assert.deepEqual(after, before);
    assert.deepEqual(
      backend.day
        .get(DEFER_TODAY)
        .tasks.filter((task) => task.status === "pending")
        .map((task) => task.episodeId),
      ["ep3"],
    );
    assert.deepEqual(
      backend.day
        .get(DEFER_TODAY)
        .tasks.map((task) => [task.episodeId, task.status]),
      [
        ["ep1", "done"],
        ["ep3", "pending"],
      ],
    );
    assert.deepEqual(episodesOn(backend, DEFER_NEXT_DATE), [
      "ep4",
      "ep5",
    ]);
    assert.deepEqual(episodesOn(backend, DEFER_THIRD_DATE), ["ep2"]);
  } finally {
    driver.close();
  }
});

test("defer 的 expectedVersion 冲突不改任何任务行", () => {
  const driver = createTestDb();
  try {
    const { backend, applied } = createDeferFixture(driver);
    const target = taskForEpisode(backend, DEFER_TODAY, "ep1");
    const before = driver
      .prepare(
        "SELECT * FROM tasks WHERE plan_id = ? ORDER BY id",
      )
      .all<Record<string, unknown>>(applied.planId);

    expectCode(
      () => backend.tasks.defer(target.id, target.version + 1),
      "VERSION_CONFLICT",
    );

    const after = driver
      .prepare(
        "SELECT * FROM tasks WHERE plan_id = ? ORDER BY id",
      )
      .all<Record<string, unknown>>(applied.planId);
    assert.deepEqual(after, before);
  } finally {
    driver.close();
  }
});

test("defer 跨过 skipDates 与周日并顺延到下一个工作日", () => {
  const driver = createTestDb();
  try {
    const { backend, applied } = createDeferFixture(driver, 3, 1);
    driver
      .prepare("UPDATE plans SET skip_dates = ? WHERE id = ?")
      .run(JSON.stringify([DEFER_NEXT_DATE]), applied.planId);

    assert.deepEqual(episodesOn(backend, DEFER_TODAY), ["ep1"]);
    assert.deepEqual(episodesOn(backend, DEFER_NEXT_DATE), ["ep2"]);
    assert.deepEqual(episodesOn(backend, DEFER_THIRD_DATE), ["ep3"]);

    const target = taskForEpisode(backend, DEFER_TODAY, "ep1");
    backend.tasks.defer(target.id, target.version);

    assert.deepEqual(episodesOn(backend, DEFER_TODAY), ["ep2"]);
    assert.deepEqual(episodesOn(backend, DEFER_NEXT_DATE), []);
    assert.deepEqual(episodesOn(backend, DEFER_THIRD_DATE), ["ep3"]);
    assert.deepEqual(episodesOn(backend, DEFER_SUNDAY), []);
    assert.deepEqual(episodesOn(backend, DEFER_MONDAY), ["ep1"]);
  } finally {
    driver.close();
  }
});

test("连续 defer 两次保持任务守恒、每日不超集且无重复丢失", () => {
  const driver = createTestDb();
  try {
    const { backend, applied } = createDeferFixture(driver);
    const firstTarget = taskForEpisode(backend, DEFER_TODAY, "ep1");
    backend.tasks.defer(firstTarget.id, firstTarget.version);

    const secondTarget = taskForEpisode(backend, DEFER_TODAY, "ep2");
    assert.equal(secondTarget.version, 2);
    backend.tasks.defer(secondTarget.id, secondTarget.version);

    assert.deepEqual(episodesOn(backend, DEFER_TODAY), ["ep3", "ep4"]);
    assert.deepEqual(episodesOn(backend, DEFER_NEXT_DATE), [
      "ep1",
      "ep5",
    ]);
    assert.deepEqual(episodesOn(backend, DEFER_THIRD_DATE), ["ep2"]);

    const rows = driver
      .prepare(
        `SELECT episode_id,scheduled_date,version
         FROM tasks
         WHERE plan_id = ? AND status = 'pending'
         ORDER BY scheduled_date, episode_id`,
      )
      .all<{
        episode_id: string;
        scheduled_date: string;
        version: number;
      }>(applied.planId);
    assert.equal(rows.length, 5);
    assert.equal(new Set(rows.map((row) => row.episode_id)).size, 5);
    assert.equal(rows.every((row) => row.version === 3), true);

    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(
        row.scheduled_date,
        (counts.get(row.scheduled_date) ?? 0) + 1,
      );
    }
    assert.equal([...counts.values()].every((count) => count <= 2), true);
    assert.equal(
      [...counts.values()].reduce((total, count) => total + count, 0),
      5,
    );
  } finally {
    driver.close();
  }
});

test("defer 拒绝终态任务与不存在任务", () => {
  const driver = createBaseDriver();
  insertEpisode(driver, "ep2", COURSE_ID, {
    ordinal: 2,
    durationSec: 3600,
  });
  insertEpisode(driver, "ep3", COURSE_ID, {
    ordinal: 3,
    durationSec: 3600,
  });
  seedTask(driver, "defer_done", {
    episodeId: "ep1",
    status: "done",
    version: 2,
  });
  seedTask(driver, "defer_skipped", {
    episodeId: "ep2",
    status: "skipped",
    version: 2,
  });
  seedTask(driver, "defer_superseded", {
    episodeId: "ep3",
    status: "superseded",
    version: 2,
  });
  const backend = createBackend(driver, {
    now: () => new Date(DEFER_NOW),
  });

  try {
    expectCode(
      () => backend.tasks.defer("defer_done", 2),
      "INVALID_TASK_STATE",
    );
    expectCode(
      () => backend.tasks.defer("defer_skipped", 2),
      "INVALID_TASK_STATE",
    );
    expectCode(
      () => backend.tasks.defer("defer_superseded", 2),
      "INVALID_TASK_STATE",
    );
    expectCode(
      () => backend.tasks.defer("missing_task", 1),
      "TASK_NOT_FOUND",
    );
  } finally {
    driver.close();
  }
});

test("defer 只接受 active daily_episodes 计划中的 pending 任务", () => {
  const minutesDriver = createTestDb();
  insertCourse(minutesDriver, "minutes_course");
  insertEpisode(minutesDriver, "minutes_ep", "minutes_course", {
    durationSec: 600,
  });
  insertPlan(minutesDriver, "minutes_plan", "minutes_course", {
    mode: "daily_minutes",
  });
  insertTask(
    minutesDriver,
    "minutes_task",
    "minutes_course",
    "minutes_plan",
    "minutes_ep",
    0,
    600,
  );
  const minutesBackend = createBackend(minutesDriver, {
    now: () => new Date(DEFER_NOW),
  });
  try {
    expectCode(
      () => minutesBackend.tasks.defer("minutes_task", 1),
      "UNSUPPORTED_MODE",
    );
  } finally {
    minutesDriver.close();
  }

  const planDriver = createTestDb();
  insertCourse(planDriver, "plan_course");
  insertEpisode(planDriver, "plan_ep", "plan_course", {
    durationSec: 600,
  });
  insertPlan(planDriver, "old_plan", "plan_course", {
    version: 1,
    mode: "daily_episodes",
    dailyEpisodes: 1,
    status: "archived",
  });
  insertPlan(planDriver, "active_plan", "plan_course", {
    version: 2,
    mode: "daily_episodes",
    dailyEpisodes: 1,
    status: "active",
  });
  insertTask(
    planDriver,
    "old_task",
    "plan_course",
    "old_plan",
    "plan_ep",
    0,
    600,
  );
  const planBackend = createBackend(planDriver, {
    now: () => new Date(DEFER_NOW),
  });
  try {
    expectCode(
      () => planBackend.tasks.defer("old_task", 1),
      "INVALID_TASK_STATE",
    );
  } finally {
    planDriver.close();
  }
});

test("defer 遇到同一集多个 pending 任务时拒绝且零写入", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, COURSE_ID);
    insertEpisode(driver, "ep1", COURSE_ID, {
      ordinal: 1,
      durationSec: 1200,
    });
    insertPlan(driver, PLAN_ID, COURSE_ID, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    seedTask(driver, "segment_1", {
      episodeId: "ep1",
      startSec: 0,
    });
    insertTask(
      driver,
      "segment_2",
      COURSE_ID,
      PLAN_ID,
      "ep1",
      600,
      1200,
    );
    const backend = createBackend(driver, {
      now: () => new Date(DEFER_NOW),
    });
    const before = driver
      .prepare(
        "SELECT * FROM tasks WHERE plan_id = ? ORDER BY id",
      )
      .all<Record<string, unknown>>(PLAN_ID);

    expectCode(
      () => backend.tasks.defer("segment_1", 1),
      "INVALID_TASK_STATE",
    );

    const after = driver
      .prepare(
        "SELECT * FROM tasks WHERE plan_id = ? ORDER BY id",
      )
      .all<Record<string, unknown>>(PLAN_ID);
    assert.deepEqual(after, before);
  } finally {
    driver.close();
  }
});

test("skip 记录去空白原因、幂等返回且状态错误", () => {
  const driver = createBaseDriver();
  insertEpisode(driver, "ep2", COURSE_ID, {
    ordinal: 2,
    durationSec: 3600,
  });
  seedTask(driver, "t2", {
    episodeId: "ep2",
    startSec: 0,
  });
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const skipped = backend.tasks.skip("t2", 1, "  已掌握  ");
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.skipReason, "已掌握");
    assert.equal(skipped.completedAt, null);
    assert.equal(skipped.completedBy, null);
    assert.equal(skipped.version, 2);

    const repeated = backend.tasks.skip("t2", 1, "另一个原因");
    assert.deepEqual(repeated, skipped);
    assert.equal(repeated.skipReason, "已掌握");

    expectCode(
      () => backend.tasks.complete("t2", 2),
      "INVALID_TASK_STATE",
    );
    assert.equal(
      backend.day.get(DATE).tasks.find((task) => task.id === "t2")?.status,
      "skipped",
    );
  } finally {
    driver.close();
  }
});

test("version 不匹配返回 VERSION_CONFLICT 且不落库", () => {
  const driver = createBaseDriver();
  seedTask(driver, "t3");
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    expectCode(
      () => backend.tasks.complete("t3", 2),
      "VERSION_CONFLICT",
    );
    expectCode(
      () => backend.tasks.skip("t3", 2),
      "VERSION_CONFLICT",
    );
    const row = driver
      .prepare("SELECT status,version FROM tasks WHERE id = 't3'")
      .get<{ status: string; version: number }>();
    assert.equal(row?.status, "pending");
    assert.equal(row?.version, 1);
  } finally {
    driver.close();
  }
});

test("done/skipped/superseded 的其他动作返回 INVALID_TASK_STATE", () => {
  const driver = createBaseDriver();
  insertEpisode(driver, "ep3", COURSE_ID, {
    ordinal: 3,
    durationSec: 3600,
  });
  insertEpisode(driver, "ep4", COURSE_ID, {
    ordinal: 4,
    durationSec: 3600,
  });
  seedTask(driver, "done_task", {
    episodeId: "ep3",
    status: "done",
    version: 2,
  });
  seedTask(driver, "superseded_task", {
    episodeId: "ep4",
    status: "superseded",
    version: 2,
  });
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    expectCode(
      () => backend.tasks.skip("done_task", 2),
      "INVALID_TASK_STATE",
    );
    expectCode(
      () => backend.tasks.complete("superseded_task", 2),
      "INVALID_TASK_STATE",
    );
    expectCode(
      () => backend.tasks.skip("missing_task", 1),
      "TASK_NOT_FOUND",
    );
  } finally {
    driver.close();
  }
});

test("defer 重铺时扣除今日已完成集数占用的额度", () => {
  const driver = createTestDb();
  try {
    const { backend } = createDeferFixture(driver, 7, 3);
    const firstDone = taskForEpisode(backend, DEFER_TODAY, "ep1");
    backend.tasks.complete(firstDone.id, firstDone.version);
    const secondDone = taskForEpisode(backend, DEFER_TODAY, "ep2");
    backend.tasks.complete(secondDone.id, secondDone.version);

    const target = taskForEpisode(backend, DEFER_TODAY, "ep3");
    const deferred = backend.tasks.defer(
      target.id,
      target.version,
    );
    assert.equal(deferred.scheduledDate, DEFER_THIRD_DATE);

    assert.deepEqual(pendingEpisodesOn(backend, DEFER_TODAY), [
      "ep4",
    ]);
    assert.deepEqual(pendingEpisodesOn(backend, DEFER_NEXT_DATE), [
      "ep5",
      "ep6",
      "ep7",
    ]);
    assert.deepEqual(pendingEpisodesOn(backend, DEFER_THIRD_DATE), [
      "ep3",
    ]);
  } finally {
    driver.close();
  }
});

test("defer 仅为实际改期任务写完整且确定的事件", () => {
  const driver = createTestDb();
  try {
    const { backend, applied } = createDeferFixture(driver);
    const beforeRows = pendingTaskRows(driver, applied.planId);
    const beforeById = new Map(
      beforeRows.map((row) => [row.id, row]),
    );
    const target = taskForEpisode(backend, DEFER_TODAY, "ep1");
    backend.tasks.defer(target.id, target.version);

    const afterRows = pendingTaskRows(driver, applied.planId);
    const afterById = new Map(
      afterRows.map((row) => [row.id, row]),
    );
    const changedRows = beforeRows.filter(
      (row) =>
        afterById.get(row.id)?.scheduled_date !== row.scheduled_date,
    );
    const unchangedRows = beforeRows.filter(
      (row) =>
        afterById.get(row.id)?.scheduled_date === row.scheduled_date,
    );
    assert.equal(changedRows.length, 3);
    assert.equal(unchangedRows.length, 2);

    const events = deferEventRows(driver);
    assert.equal(events.length, changedRows.length);
    assert.equal(events.length, 3);
    assert.equal(new Set(events.map((event) => event.id)).size, 3);

    const eventsByTask = new Map(
      events.map((event) => [String(event.task_id), event]),
    );
    for (const row of changedRows) {
      const event = eventsByTask.get(row.id);
      assert.ok(event);
      assert.equal(event.id, `evt_${row.id}_defer_${row.version + 1}`);
      assert.equal(event.task_id, row.id);
      assert.equal(event.episode_id, row.episode_id);
      assert.equal(event.type, "defer");
      assert.equal(event.created_at, DEFER_NOW.toISOString());
      assert.deepEqual(
        JSON.parse(event.payload_json) as Record<string, unknown>,
        {
          courseId: DEFER_COURSE_ID,
          planId: applied.planId,
          taskId: row.id,
          oldScheduledDate: beforeById.get(row.id)?.scheduled_date,
          newScheduledDate: afterById.get(row.id)?.scheduled_date,
          action: "defer",
          targetDate: DEFER_TODAY,
        },
      );
    }
    for (const row of unchangedRows) {
      assert.equal(eventsByTask.has(row.id), false);
    }
  } finally {
    driver.close();
  }
});

test("重复 defer 递增版本并生成唯一事件且任务守恒", () => {
  const driver = createTestDb();
  try {
    const { backend, applied } = createDeferFixture(driver);
    const initialRows = pendingTaskRows(driver, applied.planId);
    const episodeByTaskId = new Map(
      initialRows.map((row) => [row.id, row.episode_id]),
    );

    const firstTarget = taskForEpisode(backend, DEFER_TODAY, "ep1");
    backend.tasks.defer(firstTarget.id, firstTarget.version);
    const secondTarget = taskForEpisode(backend, DEFER_TODAY, "ep2");
    assert.equal(secondTarget.version, 2);
    backend.tasks.defer(secondTarget.id, secondTarget.version);

    const rows = pendingTaskRows(driver, applied.planId);
    assert.equal(rows.length, 5);
    assert.equal(new Set(rows.map((row) => row.episode_id)).size, 5);
    assert.equal(rows.every((row) => row.version === 3), true);

    const events = deferEventRows(driver);
    assert.equal(events.length, 6);
    assert.equal(new Set(events.map((event) => event.id)).size, 6);
    const eventCountByEpisode = new Map<string, number>();
    for (const event of events) {
      const taskId = String(event.task_id);
      const episodeId = episodeByTaskId.get(taskId);
      assert.ok(episodeId);
      const newVersion = Number(event.id.split("_").at(-1));
      assert.equal(event.id, `evt_${taskId}_defer_${newVersion}`);
      assert.equal(newVersion === 2 || newVersion === 3, true);
      eventCountByEpisode.set(
        episodeId,
        (eventCountByEpisode.get(episodeId) ?? 0) + 1,
      );
    }
    assert.deepEqual([...eventCountByEpisode.entries()].sort(), [
      ["ep1", 2],
      ["ep2", 1],
      ["ep3", 1],
      ["ep4", 1],
      ["ep5", 1],
    ]);
  } finally {
    driver.close();
  }
});

test("defer 事件写入失败时回滚全部任务更新", () => {
  const driver = createTestDb();
  try {
    const { backend, applied } = createDeferFixture(driver);
    const rowsBefore = driver
      .prepare(
        "SELECT * FROM tasks WHERE plan_id = ? ORDER BY id",
      )
      .all<Record<string, unknown>>(applied.planId);
    assert.deepEqual(deferEventRows(driver), []);
    driver.exec(`
      CREATE TRIGGER block_defer_events
      BEFORE INSERT ON task_events
      WHEN NEW.type = 'defer'
      BEGIN
        SELECT RAISE(IGNORE);
      END;
    `);

    const target = taskForEpisode(backend, DEFER_TODAY, "ep1");
    expectCode(
      () => backend.tasks.defer(target.id, target.version),
      "VERSION_CONFLICT",
    );

    assert.deepEqual(
      driver
        .prepare(
          "SELECT * FROM tasks WHERE plan_id = ? ORDER BY id",
        )
        .all<Record<string, unknown>>(applied.planId),
      rowsBefore,
    );
    assert.deepEqual(deferEventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("catch-up 从今天重铺全部可顺延 pending，第二次调用 no-op", () => {
  const driver = createTestDb();
  try {
    const backend = createCatchUpFixture(driver);
    const courseBefore = driver
      .prepare("SELECT * FROM courses WHERE id = ?")
      .get<Record<string, unknown>>(CATCH_UP_COURSE_ID);
    const planBefore = driver
      .prepare("SELECT * FROM plans WHERE id = ?")
      .get<Record<string, unknown>>(CATCH_UP_PLAN_ID);
    const tasksBefore = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();

    const first = backend.tasks.catchUpOverdue();
    assert.deepEqual(first, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 6,
      movedTaskCount: 6,
      skippedPlans: [],
    });
    assert.deepEqual(episodesOn(backend, CATCH_UP_TODAY), [
      "ep_a",
      "ep_b",
    ]);
    assert.deepEqual(episodesOn(backend, CATCH_UP_NEXT_DATE), [
      "ep_c",
      "ep_d",
    ]);
    assert.deepEqual(episodesOn(backend, CATCH_UP_THIRD_DATE), [
      "ep_e",
      "ep_f",
    ]);

    const afterFirstTasks = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();
    assert.equal(afterFirstTasks.length, 6);
    assert.equal(
      afterFirstTasks.every((row) => Number(row.version) === 2),
      true,
    );
    for (const before of tasksBefore) {
      const after = afterFirstTasks.find((row) => row.id === before.id);
      assert.ok(after);
      assert.deepEqual(
        Object.keys(before)
          .filter((key) => before[key] !== after[key])
          .sort(),
        ["scheduled_date", "updated_at", "version"],
      );
    }
    const courseAfterFirst = driver
      .prepare("SELECT * FROM courses WHERE id = ?")
      .get<Record<string, unknown>>(CATCH_UP_COURSE_ID);
    assert.ok(courseAfterFirst);
    assert.deepEqual({ ...courseAfterFirst }, {
      ...courseBefore,
      version: Number(courseBefore?.version) + 1,
    });
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM plans WHERE id = ?")
        .get<Record<string, unknown>>(CATCH_UP_PLAN_ID),
      planBefore,
    );
    const events = autoDeferEventRows(driver);
    assert.equal(events.length, 6);
    assert.equal(new Set(events.map((event) => event.id)).size, 6);

    const second = backend.tasks.catchUpOverdue();
    assert.deepEqual(second, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 0,
      reflowedTaskCount: 0,
      movedTaskCount: 0,
      skippedPlans: [],
    });
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks ORDER BY id")
        .all<Record<string, unknown>>(),
      afterFirstTasks,
    );
    assert.deepEqual(autoDeferEventRows(driver), events);
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM courses WHERE id = ?")
        .get<Record<string, unknown>>(CATCH_UP_COURSE_ID),
      courseAfterFirst,
    );
  } finally {
    driver.close();
  }
});

test("catch-up 返回并在上海午夜边界使用事务内实际日期", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: CATCH_UP_COURSE_ID,
      planId: CATCH_UP_PLAN_ID,
      dailyEpisodes: 1,
      episodes: [{ id: "ep_a", ordinal: 1 }],
      tasks: [
        {
          id: "task_a",
          episodeId: "ep_a",
          scheduledDate: CATCH_UP_TODAY,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(CATCH_UP_LATE_NOW),
    });

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_NEXT_DATE,
      affectedPlanCount: 1,
      reflowedTaskCount: 1,
      movedTaskCount: 1,
      skippedPlans: [],
    });
    assert.deepEqual(episodesOn(backend, result.today), ["ep_a"]);
    assert.deepEqual(episodesOn(backend, CATCH_UP_TODAY), []);
  } finally {
    driver.close();
  }
});

test("catch-up 用今日 done 的不同 episode 扣减首日容量", () => {
  const driver = createTestDb();
  try {
    const backend = createCatchUpFixture(driver);
    insertEpisode(driver, "ep_g", CATCH_UP_COURSE_ID, {
      ordinal: 7,
      durationSec: 600,
    });
    insertTask(
      driver,
      "task_g_done",
      CATCH_UP_COURSE_ID,
      CATCH_UP_PLAN_ID,
      "ep_g",
      0,
      600,
      {
        scheduledDate: CATCH_UP_TODAY,
        status: "done",
        version: 3,
      },
    );
    const doneBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = 'task_g_done'")
      .get<Record<string, unknown>>();

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 6,
      movedTaskCount: 6,
      skippedPlans: [],
    });
    assert.deepEqual(
      backend.day.get(CATCH_UP_TODAY).tasks.map((task) => [
        task.episodeId,
        task.status,
      ]),
      [
        ["ep_a", "pending"],
        ["ep_g", "done"],
      ],
    );
    assert.deepEqual(
      pendingEpisodesOn(backend, CATCH_UP_NEXT_DATE),
      ["ep_b", "ep_c"],
    );
    assert.deepEqual(
      pendingEpisodesOn(backend, CATCH_UP_THIRD_DATE),
      ["ep_d", "ep_e"],
    );
    assert.deepEqual(
      pendingEpisodesOn(backend, CATCH_UP_FOURTH_DATE),
      ["ep_f"],
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks WHERE id = 'task_g_done'")
        .get<Record<string, unknown>>(),
      doneBefore,
    );
  } finally {
    driver.close();
  }
});

test("catch-up 在今天和明天都是休息日时从下一工作日开始", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: CATCH_UP_COURSE_ID,
      planId: CATCH_UP_PLAN_ID,
      dailyEpisodes: 2,
      restWeekdays: [3, 4],
      episodes: [
        { id: "ep_a", ordinal: 1 },
        { id: "ep_b", ordinal: 2 },
        { id: "ep_c", ordinal: 3 },
        { id: "ep_d", ordinal: 4 },
      ],
      tasks: [
        {
          id: "task_a",
          episodeId: "ep_a",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "task_b",
          episodeId: "ep_b",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "task_c",
          episodeId: "ep_c",
          scheduledDate: CATCH_UP_DAY_TWO,
        },
        {
          id: "task_d",
          episodeId: "ep_d",
          scheduledDate: CATCH_UP_DAY_TWO,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 4,
      movedTaskCount: 4,
      skippedPlans: [],
    });
    assert.deepEqual(episodesOn(backend, CATCH_UP_TODAY), []);
    assert.deepEqual(episodesOn(backend, CATCH_UP_NEXT_DATE), []);
    assert.deepEqual(episodesOn(backend, CATCH_UP_THIRD_DATE), [
      "ep_a",
      "ep_b",
    ]);
    assert.deepEqual(episodesOn(backend, CATCH_UP_FOURTH_DATE), [
      "ep_c",
      "ep_d",
    ]);
  } finally {
    driver.close();
  }
});

test("catch-up 没有可顺延过期任务时两次调用均零写入", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: CATCH_UP_COURSE_ID,
      planId: CATCH_UP_PLAN_ID,
      dailyEpisodes: 2,
      episodes: [
        { id: "ep_a", ordinal: 1 },
        { id: "ep_b", ordinal: 2 },
        { id: "ep_c", ordinal: 3 },
        { id: "ep_d", ordinal: 4 },
      ],
      tasks: [
        {
          id: "task_a",
          episodeId: "ep_a",
          scheduledDate: CATCH_UP_TODAY,
        },
        {
          id: "task_b",
          episodeId: "ep_b",
          scheduledDate: CATCH_UP_TODAY,
        },
        {
          id: "task_c",
          episodeId: "ep_c",
          scheduledDate: CATCH_UP_NEXT_DATE,
        },
        {
          id: "task_d",
          episodeId: "ep_d",
          scheduledDate: CATCH_UP_NEXT_DATE,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });
    const tasksBefore = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();
    const eventsBefore = driver
      .prepare("SELECT * FROM task_events ORDER BY id")
      .all<Record<string, unknown>>();

    const first = backend.tasks.catchUpOverdue();
    const second = backend.tasks.catchUpOverdue();
    for (const result of [first, second]) {
      assert.deepEqual(result, {
        today: CATCH_UP_TODAY,
        affectedPlanCount: 0,
        reflowedTaskCount: 0,
        movedTaskCount: 0,
        skippedPlans: [],
      });
    }
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks ORDER BY id")
        .all<Record<string, unknown>>(),
      tasksBefore,
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM task_events ORDER BY id")
        .all<Record<string, unknown>>(),
      eventsBefore,
    );
  } finally {
    driver.close();
  }
});

test("catch-up 不改 blocked pending，且 blocked 不占容量", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: CATCH_UP_COURSE_ID,
      planId: CATCH_UP_PLAN_ID,
      dailyEpisodes: 2,
      episodes: [
        { id: "ep_a", ordinal: 1 },
        { id: "ep_b", ordinal: 2 },
        { id: "ep_unavailable", ordinal: 3, available: 0 },
        { id: "ep_zero", ordinal: 4, durationSec: 0 },
        {
          id: "ep_excluded",
          ordinal: 5,
          excludedFromPlan: 1,
        },
        { id: "ep_duration", ordinal: 6 },
      ],
      tasks: [
        {
          id: "task_a",
          episodeId: "ep_a",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "task_b",
          episodeId: "ep_b",
          scheduledDate: CATCH_UP_DAY_TWO,
        },
        {
          id: "task_unavailable",
          episodeId: "ep_unavailable",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "task_zero",
          episodeId: "ep_zero",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "task_excluded",
          episodeId: "ep_excluded",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "task_duration",
          episodeId: "ep_duration",
          scheduledDate: CATCH_UP_DAY_ONE,
          startSec: 600,
          endSec: 1200,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "blocked_only_course",
      planId: "blocked_only_plan",
      dailyEpisodes: 1,
      episodes: [
        { id: "b_ep_blocked", ordinal: 1, available: 0 },
        { id: "b_ep_future", ordinal: 2 },
      ],
      tasks: [
        {
          id: "b_task_blocked",
          episodeId: "b_ep_blocked",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "b_task_future",
          episodeId: "b_ep_future",
          scheduledDate: CATCH_UP_TODAY,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });
    const blockedIds = [
      "task_unavailable",
      "task_zero",
      "task_excluded",
      "task_duration",
    ];
    const blockedBefore = driver
      .prepare(
        `SELECT * FROM tasks
         WHERE id IN (?,?,?,?)
         ORDER BY id`,
      )
      .all<Record<string, unknown>>(...blockedIds);
    const blockedOnlyBefore = driver
      .prepare(
        `SELECT * FROM tasks
         WHERE id IN ('b_task_blocked','b_task_future')
         ORDER BY id`,
      )
      .all<Record<string, unknown>>();
    const blockedOnlyCourseBefore = driver
      .prepare("SELECT * FROM courses WHERE id = 'blocked_only_course'")
      .get<Record<string, unknown>>();

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 2,
      movedTaskCount: 2,
      skippedPlans: [],
    });
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM courses WHERE id = 'blocked_only_course'")
        .get<Record<string, unknown>>(),
      blockedOnlyCourseBefore,
    );
    assert.deepEqual(
      pendingEpisodesOn(backend, CATCH_UP_TODAY).filter(
        (episodeId) => episodeId.startsWith("ep_"),
      ),
      ["ep_a", "ep_b"],
    );
    assert.deepEqual(
      driver
        .prepare(
          `SELECT * FROM tasks
           WHERE id IN (?,?,?,?)
           ORDER BY id`,
        )
        .all<Record<string, unknown>>(...blockedIds),
      blockedBefore,
    );
    assert.deepEqual(
      driver
        .prepare(
          `SELECT * FROM tasks
           WHERE id IN ('b_task_blocked','b_task_future')
           ORDER BY id`,
        )
        .all<Record<string, unknown>>(),
      blockedOnlyBefore,
    );
    assert.equal(autoDeferEventRows(driver).length, 2);
  } finally {
    driver.close();
  }
});

test("catch-up 对同一集多个可顺延 pending 的计划跳过，其余计划继续", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: CATCH_UP_COURSE_ID,
      planId: CATCH_UP_PLAN_ID,
      dailyEpisodes: 2,
      episodes: [
        { id: "ep_segment", ordinal: 1, durationSec: 1200 },
        { id: "ep_other", ordinal: 2 },
      ],
      tasks: [
        {
          id: "task_segment_1",
          episodeId: "ep_segment",
          scheduledDate: CATCH_UP_DAY_ONE,
          startSec: 0,
          endSec: 600,
        },
        {
          id: "task_segment_2",
          episodeId: "ep_segment",
          scheduledDate: CATCH_UP_DAY_TWO,
          startSec: 600,
          endSec: 1200,
        },
        {
          id: "task_other",
          episodeId: "ep_other",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "healthy_catchup_course",
      planId: "healthy_catchup_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "healthy_ep", ordinal: 1 }],
      tasks: [
        {
          id: "healthy_task",
          episodeId: "healthy_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });
    const tasksBefore = driver
      .prepare(
        `SELECT * FROM tasks
         WHERE course_id = ?
         ORDER BY id`,
      )
      .all<Record<string, unknown>>(CATCH_UP_COURSE_ID);

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 1,
      movedTaskCount: 1,
      skippedPlans: [
        {
          courseId: CATCH_UP_COURSE_ID,
          courseTitle: `自动顺延课程 ${CATCH_UP_COURSE_ID}`,
          planId: CATCH_UP_PLAN_ID,
          reason: "DUPLICATE_PENDING_EPISODE",
          details: {
            episodeId: "ep_segment",
            taskIds: ["task_segment_1", "task_segment_2"],
          },
        },
      ],
    });
    assert.deepEqual(
      driver
        .prepare(
          `SELECT * FROM tasks
           WHERE course_id = ?
           ORDER BY id`,
        )
        .all<Record<string, unknown>>(CATCH_UP_COURSE_ID),
      tasksBefore,
    );
    assert.deepEqual(episodesOn(backend, CATCH_UP_TODAY), ["healthy_ep"]);
    const events = autoDeferEventRows(driver);
    assert.equal(events.length, 1);
    assert.equal(events[0].task_id, "healthy_task");
    assert.equal(
      Number(
        driver
          .prepare("SELECT version FROM courses WHERE id = ?")
          .get<{ version: number }>(CATCH_UP_COURSE_ID)?.version,
      ),
      1,
    );
    assert.equal(
      Number(
        driver
          .prepare("SELECT version FROM courses WHERE id = ?")
          .get<{ version: number }>("healthy_catchup_course")?.version,
      ),
      2,
    );
  } finally {
    driver.close();
  }
});

test("catch-up 跳过损坏计划参数并返回 INVALID_PLAN_CONFIG", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "broken_rest_course",
      planId: "broken_rest_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "br_ep", ordinal: 1 }],
      tasks: [
        {
          id: "br_task",
          episodeId: "br_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "broken_skip_course",
      planId: "broken_skip_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "bs_ep", ordinal: 1 }],
      tasks: [
        {
          id: "bs_task",
          episodeId: "bs_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "healthy_plan_course",
      planId: "healthy_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "hp_ep", ordinal: 1 }],
      tasks: [
        {
          id: "hp_task",
          episodeId: "hp_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    driver
      .prepare("UPDATE plans SET rest_weekdays = ? WHERE id = ?")
      .run("{broken", "broken_rest_plan");
    driver
      .prepare("UPDATE plans SET skip_dates = ? WHERE id = ?")
      .run("[1,2]", "broken_skip_plan");
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const brokenTasksBefore = driver
      .prepare(
        `SELECT * FROM tasks
         WHERE id IN ('br_task','bs_task')
         ORDER BY id`,
      )
      .all<Record<string, unknown>>();

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 1,
      movedTaskCount: 1,
      skippedPlans: [
        {
          courseId: "broken_rest_course",
          courseTitle: "自动顺延课程 broken_rest_course",
          planId: "broken_rest_plan",
          reason: "INVALID_PLAN_CONFIG",
          details: {
            message: "生效计划的参数已损坏，请重新预览",
          },
        },
        {
          courseId: "broken_skip_course",
          courseTitle: "自动顺延课程 broken_skip_course",
          planId: "broken_skip_plan",
          reason: "INVALID_PLAN_CONFIG",
          details: {
            message: "生效计划的 skipDates 参数已损坏",
          },
        },
      ],
    });
    assert.deepEqual(
      driver
        .prepare(
          `SELECT * FROM tasks
           WHERE id IN ('br_task','bs_task')
           ORDER BY id`,
        )
        .all<Record<string, unknown>>(),
      brokenTasksBefore,
    );
    assert.equal(
      Number(
        driver
          .prepare("SELECT version FROM courses WHERE id = ?")
          .get<{ version: number }>("broken_rest_course")?.version,
      ),
      1,
    );
    assert.equal(
      Number(
        driver
          .prepare("SELECT version FROM courses WHERE id = ?")
          .get<{ version: number }>("broken_skip_course")?.version,
      ),
      1,
    );
    assert.deepEqual(episodesOn(backend, CATCH_UP_TODAY), ["hp_ep"]);
  } finally {
    driver.close();
  }
});

test("catch-up 拒绝重复休息日、非法 skipDates 与超范围 dailyEpisodes", () => {
  const driver = createTestDb();
  try {
    driver.exec("PRAGMA ignore_check_constraints = ON");
    seedCatchUpCourse(driver, {
      courseId: "strict_daily_course",
      planId: "bad_daily_limit_plan",
      dailyEpisodes: 51,
      episodes: [{ id: "sd_ep", ordinal: 1 }],
      tasks: [
        {
          id: "sd_task",
          episodeId: "sd_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    driver.exec("PRAGMA ignore_check_constraints = OFF");
    seedCatchUpCourse(driver, {
      courseId: "strict_rest_course",
      planId: "bad_duplicate_rest_plan",
      dailyEpisodes: 1,
      restWeekdays: [1, 1],
      episodes: [{ id: "sr_ep", ordinal: 1 }],
      tasks: [
        {
          id: "sr_task",
          episodeId: "sr_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "strict_skip_course",
      planId: "bad_skip_date_plan",
      dailyEpisodes: 1,
      skipDates: ["2026-02-30"],
      episodes: [{ id: "ss_ep", ordinal: 1 }],
      tasks: [
        {
          id: "ss_task",
          episodeId: "ss_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "strict_healthy_course",
      planId: "healthy_strict_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "sh_ep", ordinal: 1 }],
      tasks: [
        {
          id: "sh_task",
          episodeId: "sh_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const brokenTasksBefore = driver
      .prepare(
        `SELECT * FROM tasks
         WHERE id IN ('sd_task','sr_task','ss_task')
         ORDER BY id`,
      )
      .all<Record<string, unknown>>();

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 1,
      movedTaskCount: 1,
      skippedPlans: [
        {
          courseId: "strict_daily_course",
          courseTitle: "自动顺延课程 strict_daily_course",
          planId: "bad_daily_limit_plan",
          reason: "INVALID_PLAN_CONFIG",
          details: {
            message: "生效计划的 dailyEpisodes 超出范围",
          },
        },
        {
          courseId: "strict_rest_course",
          courseTitle: "自动顺延课程 strict_rest_course",
          planId: "bad_duplicate_rest_plan",
          reason: "INVALID_PLAN_CONFIG",
          details: {
            message: "生效计划的休息日参数已损坏",
          },
        },
        {
          courseId: "strict_skip_course",
          courseTitle: "自动顺延课程 strict_skip_course",
          planId: "bad_skip_date_plan",
          reason: "INVALID_PLAN_CONFIG",
          details: {
            message: "生效计划的 skipDates 包含无效日期",
          },
        },
      ],
    });
    assert.deepEqual(
      driver
        .prepare(
          `SELECT * FROM tasks
           WHERE id IN ('sd_task','sr_task','ss_task')
           ORDER BY id`,
        )
        .all<Record<string, unknown>>(),
      brokenTasksBefore,
    );
    assert.deepEqual(episodesOn(backend, CATCH_UP_TODAY), ["sh_ep"]);
  } finally {
    driver.close();
  }
});

test("catch-up 遇到全休息日计划时只跳过该计划", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "no_workday_course",
      planId: "no_workday_plan",
      dailyEpisodes: 1,
      restWeekdays: [1, 2, 3, 4, 5, 6, 7],
      episodes: [{ id: "nw_ep", ordinal: 1 }],
      tasks: [
        {
          id: "nw_task",
          episodeId: "nw_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "healthy_after_no_workday_course",
      planId: "healthy_after_no_workday_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "hnw_ep", ordinal: 1 }],
      tasks: [
        {
          id: "hnw_task",
          episodeId: "hnw_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    const brokenBefore = driver
      .prepare(`SELECT * FROM tasks WHERE id = 'nw_task'`)
      .get<Record<string, unknown>>();
    const backend = createBackend(driver, { now: () => new Date(NOW) });

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 1,
      movedTaskCount: 1,
      skippedPlans: [
        {
          courseId: "no_workday_course",
          courseTitle: "自动顺延课程 no_workday_course",
          planId: "no_workday_plan",
          reason: "INVALID_PLAN_CONFIG",
          details: {
            message: "休息日与 skipDates 覆盖了全部可用日期",
          },
        },
      ],
    });
    assert.deepEqual(
      driver
        .prepare(`SELECT * FROM tasks WHERE id = 'nw_task'`)
        .get<Record<string, unknown>>(),
      brokenBefore,
    );
    assert.deepEqual(episodesOn(backend, CATCH_UP_TODAY), ["hnw_ep"]);
  } finally {
    driver.close();
  }
});

test("catch-up 忽略软删除课程并独立处理多个计划", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "active_a_course",
      planId: "active_a_plan",
      dailyEpisodes: 1,
      episodes: [
        { id: "a_ep_1", ordinal: 1 },
        { id: "a_ep_2", ordinal: 2 },
      ],
      tasks: [
        {
          id: "a_task_1",
          episodeId: "a_ep_1",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "a_task_2",
          episodeId: "a_ep_2",
          scheduledDate: CATCH_UP_TODAY,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "active_b_course",
      planId: "active_b_plan",
      dailyEpisodes: 2,
      episodes: [
        { id: "b_ep_1", ordinal: 1 },
        { id: "b_ep_2", ordinal: 2 },
        { id: "b_ep_3", ordinal: 3 },
      ],
      tasks: [
        {
          id: "b_task_1",
          episodeId: "b_ep_1",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "b_task_2",
          episodeId: "b_ep_2",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
        {
          id: "b_task_3",
          episodeId: "b_ep_3",
          scheduledDate: CATCH_UP_DAY_TWO,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "deleted_course",
      planId: "deleted_plan",
      deletedAt: TIMESTAMP,
      dailyEpisodes: 1,
      episodes: [{ id: "d_ep_1", ordinal: 1 }],
      tasks: [
        {
          id: "d_task_1",
          episodeId: "d_ep_1",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });
    const deletedBefore = driver
      .prepare(
        `SELECT * FROM tasks
         WHERE course_id = 'deleted_course'
         ORDER BY id`,
      )
      .all<Record<string, unknown>>();

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 2,
      reflowedTaskCount: 5,
      movedTaskCount: 5,
      skippedPlans: [],
    });
    assert.deepEqual(
      backend.day
        .get(CATCH_UP_TODAY)
        .tasks.filter((task) => task.courseId === "active_a_course")
        .map((task) => task.episodeId),
      ["a_ep_1"],
    );
    assert.deepEqual(
      backend.day
        .get(CATCH_UP_NEXT_DATE)
        .tasks.filter((task) => task.courseId === "active_a_course")
        .map((task) => task.episodeId),
      ["a_ep_2"],
    );
    assert.deepEqual(
      backend.day
        .get(CATCH_UP_TODAY)
        .tasks.filter((task) => task.courseId === "active_b_course")
        .map((task) => task.episodeId),
      ["b_ep_1", "b_ep_2"],
    );
    assert.deepEqual(
      backend.day
        .get(CATCH_UP_NEXT_DATE)
        .tasks.filter((task) => task.courseId === "active_b_course")
        .map((task) => task.episodeId),
      ["b_ep_3"],
    );
    assert.deepEqual(
      driver
        .prepare(
          `SELECT * FROM tasks
           WHERE course_id = 'deleted_course'
           ORDER BY id`,
        )
        .all<Record<string, unknown>>(),
      deletedBefore,
    );
    assert.equal(
      autoDeferEventRows(driver).some((event) =>
        String(event.task_id).startsWith("d_task_"),
      ),
      false,
    );
  } finally {
    driver.close();
  }
});

test("catch-up 仅为实际改期任务写完整 auto_defer 事件", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: CATCH_UP_COURSE_ID,
      planId: CATCH_UP_PLAN_ID,
      dailyEpisodes: 2,
      episodes: [
        { id: "ep_a", ordinal: 1 },
        { id: "ep_b", ordinal: 2 },
      ],
      tasks: [
        {
          id: "task_a",
          episodeId: "ep_a",
          scheduledDate: CATCH_UP_DAY_TWO,
        },
        {
          id: "task_b",
          episodeId: "ep_b",
          scheduledDate: CATCH_UP_TODAY,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });

    const result = backend.tasks.catchUpOverdue();
    assert.deepEqual(result, {
      today: CATCH_UP_TODAY,
      affectedPlanCount: 1,
      reflowedTaskCount: 2,
      movedTaskCount: 1,
      skippedPlans: [],
    });
    const rows = driver
      .prepare(
        `SELECT id,scheduled_date,version
         FROM tasks
         ORDER BY id`,
      )
      .all<{
        id: string;
        scheduled_date: string;
        version: number;
      }>()
      .map((row) => ({
        id: row.id,
        scheduled_date: row.scheduled_date,
        version: Number(row.version),
      }));
    assert.deepEqual(rows, [
      {
        id: "task_a",
        scheduled_date: CATCH_UP_TODAY,
        version: 2,
      },
      {
        id: "task_b",
        scheduled_date: CATCH_UP_TODAY,
        version: 2,
      },
    ]);

    const events = autoDeferEventRows(driver);
    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.id, "evt_task_a_auto_defer_2");
    assert.equal(event.task_id, "task_a");
    assert.equal(event.episode_id, "ep_a");
    assert.equal(event.type, "auto_defer");
    assert.equal(event.created_at, NOW.toISOString());
    assert.deepEqual(
      JSON.parse(event.payload_json) as Record<string, unknown>,
      {
        courseId: CATCH_UP_COURSE_ID,
        planId: CATCH_UP_PLAN_ID,
        taskId: "task_a",
        oldScheduledDate: CATCH_UP_DAY_TWO,
        newScheduledDate: CATCH_UP_TODAY,
        action: "auto_defer",
        targetDate: CATCH_UP_TODAY,
      },
    );
  } finally {
    driver.close();
  }
});

test("catch-up 的 auto_defer 事件写入失败时回滚全部计划", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "catchup_tx_a_course",
      planId: "ca_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "ca_ep", ordinal: 1 }],
      tasks: [
        {
          id: "ca_task",
          episodeId: "ca_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    seedCatchUpCourse(driver, {
      courseId: "catchup_tx_b_course",
      planId: "cb_plan",
      dailyEpisodes: 1,
      episodes: [{ id: "cb_ep", ordinal: 1 }],
      tasks: [
        {
          id: "cb_task",
          episodeId: "cb_ep",
          scheduledDate: CATCH_UP_DAY_ONE,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });
    const tasksBefore = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();
    driver.exec(`
      CREATE TRIGGER block_catch_up_event
      BEFORE INSERT ON task_events
      WHEN NEW.type = 'auto_defer' AND NEW.task_id = 'cb_task'
      BEGIN
        SELECT RAISE(IGNORE);
      END;
    `);

    expectCode(
      () => backend.tasks.catchUpOverdue(),
      "VERSION_CONFLICT",
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks ORDER BY id")
        .all<Record<string, unknown>>(),
      tasksBefore,
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM task_events ORDER BY id")
        .all<Record<string, unknown>>(),
      [],
    );
  } finally {
    driver.close();
  }
});

test("App 调用 catch-up 并使用返回的 today 读取当天视图", () => {
  const workspaceSource = readFileSync(
    new URL("../../app/hooks/useWorkspace.ts", import.meta.url),
    "utf8",
  );
  const readStart = workspaceSource.indexOf(
    "export async function catchUpAndReadWorkspace(",
  );
  const readEnd = workspaceSource.indexOf("export function toUiError(");
  assert.ok(readStart >= 0);
  assert.ok(readEnd > readStart);
  const readBody = workspaceSource.slice(readStart, readEnd);
  const readCatchUpIndex = readBody.indexOf(
    "backend.tasks.catchUpOverdue()",
  );
  assert.ok(readCatchUpIndex >= 0);
  assert.ok(readCatchUpIndex < readBody.indexOf("readWorkspaceWithSession("));
  assert.ok(readBody.includes("catchUp.today"));
  assert.equal(readBody.includes("shanghaiToday("), false);
  const sessionReadStart = workspaceSource.indexOf(
    "async function readWorkspaceWithSession(",
  );
  const sessionReadEnd = workspaceSource.indexOf(
    "export async function readWorkspace(",
  );
  assert.ok(sessionReadStart >= 0);
  assert.ok(sessionReadEnd > sessionReadStart);
  const sessionReadBody = workspaceSource.slice(
    sessionReadStart,
    sessionReadEnd,
  );
  assert.equal(sessionReadBody.includes("catchUpOverdue("), false);
  assert.ok(sessionReadBody.includes(".settings.get("));
  assert.ok(sessionReadBody.includes(".courses.list("));
  assert.ok(sessionReadBody.includes(".day.get(today)"));

  const appSource = readFileSync(
    new URL("../../app/App.tsx", import.meta.url),
    "utf8",
  );
  const refreshStart = appSource.indexOf("async function refreshToday()");
  const refreshEnd = appSource.indexOf(
    "async function handleCatchUpRequired",
  );
  const updateStart = appSource.indexOf("async function updateTask(");
  const openVideoStart = appSource.indexOf("async function openVideo(");
  assert.ok(refreshStart >= 0);
  assert.ok(refreshEnd > refreshStart);
  assert.ok(updateStart > refreshStart);
  assert.ok(openVideoStart > updateStart);
  const refreshBody = appSource.slice(refreshStart, refreshEnd);
  const updateBody = appSource.slice(updateStart, openVideoStart);
  const refreshCatchUpIndex = refreshBody.indexOf(
    "backend.tasks.catchUpOverdue()",
  );
  assert.ok(refreshCatchUpIndex >= 0);
  assert.ok(refreshCatchUpIndex < refreshBody.indexOf(".day.get("));
  assert.ok(refreshBody.includes("day.get(catchUp.today)"));
  assert.equal(refreshBody.includes("shanghaiToday("), false);
  assert.equal(
    (refreshBody.match(/catchUpOverdue\(/g) ?? []).length,
    1,
  );

  const updateCatchUpIndex = updateBody.indexOf(
    "backend.tasks.catchUpOverdue()",
  );
  assert.ok(updateCatchUpIndex >= 0);
  assert.ok(updateCatchUpIndex > updateBody.indexOf(".tasks.complete("));
  assert.ok(updateCatchUpIndex > updateBody.indexOf(".tasks.defer("));
  assert.ok(updateCatchUpIndex < updateBody.indexOf(".day.get("));
  assert.ok(updateBody.includes("catchUp?.today"));
  assert.ok(updateBody.includes("day.get(dayDate)"));
  assert.ok(
    updateBody.indexOf("catchUpError = toUiError(error)") <
      updateBody.indexOf(".day.get("),
  );
  assert.ok(updateBody.includes("if (day) {"));
  assert.ok(updateBody.includes("if (day) patch.day = day"));
  assert.ok(updateBody.includes("updateWorkspace(patch)"));
  assert.equal(
    (updateBody.match(/shanghaiToday\(/g) ?? []).length,
    1,
  );
  assert.ok(updateBody.includes("任务已保存，但"));
  assert.ok(updateBody.includes("自动顺延失败：${catchUpError.message}"));
  assert.ok(updateBody.includes("刷新今日任务失败：${dayError.message}"));
  assert.ok(
    updateBody.indexOf("setTodayError(toUiError(error));") <
      updateCatchUpIndex,
  );
  assert.equal(
    (updateBody.match(/catchUpOverdue\(/g) ?? []).length,
    1,
  );
  assert.equal(
    (appSource.match(/catchUpOverdue\(/g) ?? []).length,
    3,
  );
  assert.equal(
    (workspaceSource.match(/catchUpOverdue\(/g) ?? []).length,
    1,
  );
});

test("sequence gap 在正常顺序下不产生提示", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "seq_normal_course",
      planId: "seq_normal_plan",
      dailyEpisodes: 2,
      episodes: [1, 2, 3].map((ordinal) => ({
        id: `normal_ep${ordinal}`,
        ordinal,
      })),
      tasks: [
        {
          id: "normal_t1",
          episodeId: "normal_ep1",
          scheduledDate: DATE,
        },
        {
          id: "normal_t2",
          episodeId: "normal_ep2",
          scheduledDate: NEXT_DATE,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });

    assert.equal(getSequenceGap(driver, "seq_normal_course"), null);
    assert.equal(
      backend.courses.get("seq_normal_course")?.sequenceGap,
      null,
    );
  } finally {
    driver.close();
  }
});

test("sequence gap 在第 1/2 集已完成且队列从第 3 集开始时无提示", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "seq_done_prefix_course",
      planId: "seq_done_prefix_plan",
      dailyEpisodes: 2,
      episodes: [1, 2, 3, 4].map((ordinal) => ({
        id: `done_prefix_ep${ordinal}`,
        ordinal,
      })),
      tasks: [
        {
          id: "done_prefix_t1",
          episodeId: "done_prefix_ep1",
          scheduledDate: "2026-11-23",
          status: "done",
        },
        {
          id: "done_prefix_t2",
          episodeId: "done_prefix_ep2",
          scheduledDate: "2026-11-24",
          status: "done",
        },
        {
          id: "done_prefix_t3",
          episodeId: "done_prefix_ep3",
          scheduledDate: DATE,
        },
        {
          id: "done_prefix_t4",
          episodeId: "done_prefix_ep4",
          scheduledDate: DATE,
        },
      ],
    });
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });

    assert.equal(
      getSequenceGap(driver, "seq_done_prefix_course"),
      null,
    );
    assert.equal(
      backend.courses.get("seq_done_prefix_course")?.sequenceGap,
      null,
    );
  } finally {
    driver.close();
  }
});

test("sequence gap 检测已完成 1/2 集但队列从第 4 集开始", () => {
  const driver = createTestDb();
  try {
    const backend = seedSequenceRepairFixture(driver);
    const gap = getSequenceGap(driver, SEQUENCE_COURSE_ID);
    assert.ok(gap);
    assert.equal(gap.code, "OUT_OF_ORDER");
    assert.equal(gap.courseId, SEQUENCE_COURSE_ID);
    assert.equal(gap.planId, SEQUENCE_PLAN_ID);
    assert.equal(gap.earlierEpisodeId, "seq_ep3");
    assert.equal(gap.earlierEpisodeIndex, 3);
    assert.equal(gap.earlierEpisodeTitle, "第 3 集");
    assert.equal(gap.earliestPendingEpisodeIndex, 4);
    assert.equal(gap.earliestPendingScheduledDate, DATE);
    assert.equal(
      gap.message,
      "第 3 集还没完成，当前队列先从第 4 集开始。",
    );
    assert.deepEqual(gap.repair, {
      kind: "restore_task",
      taskId: "seq_t3",
      taskVersion: 1,
    });

    const course = backend.courses.get(SEQUENCE_COURSE_ID);
    assert.ok(course);
    assert.deepEqual(course.sequenceGap, gap);
  } finally {
    driver.close();
  }
});

test("sequence gap 对缺失任务与多片段分别要求 replan", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "seq_missing_course",
      planId: "seq_missing_plan",
      dailyEpisodes: 2,
      episodes: [1, 2, 3, 4].map((ordinal) => ({
        id: `missing_ep${ordinal}`,
        ordinal,
      })),
      tasks: [
        {
          id: "missing_done1",
          episodeId: "missing_ep1",
          scheduledDate: "2026-11-23",
          status: "done",
        },
        {
          id: "missing_done2",
          episodeId: "missing_ep2",
          scheduledDate: "2026-11-24",
          status: "done",
        },
        {
          id: "missing_t4",
          episodeId: "missing_ep4",
          scheduledDate: DATE,
        },
      ],
    });
    const missingGap = getSequenceGap(
      driver,
      "seq_missing_course",
    );
    assert.ok(missingGap);
    assert.equal(missingGap.earlierEpisodeIndex, 3);
    assert.equal(
      missingGap.message,
      "第 3 集还没完成，但当前计划中没有它的待办任务。",
    );
    assert.deepEqual(missingGap.repair, {
      kind: "replan",
      reason: "MISSING_TASK",
    });

    seedCatchUpCourse(driver, {
      courseId: "seq_multi_course",
      planId: "seq_multi_plan",
      dailyEpisodes: 2,
      episodes: [1, 2, 3, 4].map((ordinal) => ({
        id: `multi_ep${ordinal}`,
        ordinal,
      })),
      tasks: [
        {
          id: "multi_done1",
          episodeId: "multi_ep1",
          scheduledDate: "2026-11-23",
          status: "done",
        },
        {
          id: "multi_done2",
          episodeId: "multi_ep2",
          scheduledDate: "2026-11-24",
          status: "done",
        },
        {
          id: "multi_t4",
          episodeId: "multi_ep4",
          scheduledDate: DATE,
        },
        {
          id: "multi_t3a",
          episodeId: "multi_ep3",
          scheduledDate: NEXT_DATE,
          endSec: 300,
        },
        {
          id: "multi_t3b",
          episodeId: "multi_ep3",
          scheduledDate: "2026-11-27",
          startSec: 300,
        },
      ],
    });
    const multipleGap = getSequenceGap(
      driver,
      "seq_multi_course",
    );
    assert.ok(multipleGap);
    assert.equal(multipleGap.earlierEpisodeIndex, 3);
    assert.equal(
      multipleGap.message,
      "第 3 集还没完成，但当前计划中有多个待办片段。",
    );
    assert.deepEqual(multipleGap.repair, {
      kind: "replan",
      reason: "MULTIPLE_PENDING_SEGMENTS",
    });
  } finally {
    driver.close();
  }
});

test("sequence gap 将完整 skipped、分段覆盖与 manual 记录视为已解决", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "seq_resolved_course",
      planId: "seq_resolved_plan",
      dailyEpisodes: 2,
      episodes: [1, 2, 3, 4, 5].map((ordinal) => ({
        id: `resolved_ep${ordinal}`,
        ordinal,
      })),
      tasks: [
        {
          id: "resolved_done1",
          episodeId: "resolved_ep1",
          scheduledDate: "2026-11-23",
          status: "done",
        },
        {
          id: "resolved_skip2",
          episodeId: "resolved_ep2",
          scheduledDate: "2026-11-24",
          status: "skipped",
        },
        {
          id: "resolved_t3a",
          episodeId: "resolved_ep3",
          scheduledDate: DATE,
          endSec: 300,
          status: "done",
        },
        {
          id: "resolved_t3b",
          episodeId: "resolved_ep3",
          scheduledDate: NEXT_DATE,
          startSec: 300,
          status: "skipped",
        },
        {
          id: "resolved_t5",
          episodeId: "resolved_ep5",
          scheduledDate: DATE,
        },
      ],
    });
    insertManualCompleteRecord(
      driver,
      "seq_resolved_course",
      "resolved_ep4",
      600,
    );
    const backend = createBackend(driver, {
      now: () => new Date(NOW),
    });

    assert.equal(
      getSequenceGap(driver, "seq_resolved_course"),
      null,
    );
    assert.equal(
      backend.courses.get("seq_resolved_course")?.sequenceGap,
      null,
    );
  } finally {
    driver.close();
  }
});

test("sequence gap 忽略 unavailable、excluded 与零时长集", () => {
  const driver = createTestDb();
  try {
    seedCatchUpCourse(driver, {
      courseId: "seq_ignored_course",
      planId: "seq_ignored_plan",
      dailyEpisodes: 2,
      episodes: [
        { id: "ignored_ep1", ordinal: 1, durationSec: 600 },
        {
          id: "ignored_ep2",
          ordinal: 2,
          durationSec: 600,
          excludedFromPlan: 1,
        },
        { id: "ignored_ep3", ordinal: 3, durationSec: 0 },
        {
          id: "ignored_ep4",
          ordinal: 4,
          durationSec: 600,
          available: 0,
        },
        { id: "ignored_ep5", ordinal: 5, durationSec: 600 },
      ],
      tasks: [
        {
          id: "ignored_done1",
          episodeId: "ignored_ep1",
          scheduledDate: "2026-11-23",
          status: "done",
        },
        {
          id: "ignored_t5",
          episodeId: "ignored_ep5",
          scheduledDate: DATE,
        },
      ],
    });

    assert.equal(getSequenceGap(driver, "seq_ignored_course"), null);
  } finally {
    driver.close();
  }
});

test("sequence gap 检测不依赖计划日历 JSON，损坏时课程仍可读取", () => {
  const driver = createTestDb();
  try {
    const backend = seedSequenceRepairFixture(driver);
    driver
      .prepare(
        `UPDATE plans
         SET rest_weekdays = ?, skip_dates = ?
         WHERE id = ?`,
      )
      .run("{broken", "not-json", SEQUENCE_PLAN_ID);

    const gap = getSequenceGap(driver, SEQUENCE_COURSE_ID);
    assert.ok(gap);
    assert.equal(gap.earlierEpisodeIndex, 3);
    assert.deepEqual(gap.repair, {
      kind: "restore_task",
      taskId: "seq_t3",
      taskVersion: 1,
    });

    const course = backend.courses.get(SEQUENCE_COURSE_ID);
    assert.ok(course);
    assert.deepEqual(course.sequenceGap, gap);
  } finally {
    driver.close();
  }
});

test("restoreSequenceGap 只移动目标到队首并重铺全部 pending", () => {
  const driver = createTestDb();
  try {
    const backend = seedSequenceRepairFixture(driver);
    const courseBefore = backend.courses.get(SEQUENCE_COURSE_ID);
    assert.ok(courseBefore?.sequenceGap);
    const immutableTasksBefore = driver
      .prepare(
        `SELECT
           id,episode_id,start_sec,end_sec,planned_date,status,skip_reason,
           completed_at,completed_by,completed_position_sec,created_at
         FROM tasks
         ORDER BY id`,
      )
      .all<Record<string, unknown>>();
    const plansBefore = driver
      .prepare("SELECT * FROM plans ORDER BY id")
      .all<Record<string, unknown>>();
    const coursesBefore = driver
      .prepare("SELECT * FROM courses ORDER BY id")
      .all<Record<string, unknown>>();

    const restored = backend.tasks.restoreSequenceGap("seq_t3", 1);
    assert.equal(restored.id, "seq_t3");
    assert.equal(restored.episodeIndex, 3);
    assert.equal(restored.status, "pending");
    assert.equal(restored.scheduledDate, DATE);
    assert.equal(restored.version, 2);

    const pending = driver
      .prepare(
        `SELECT id,scheduled_date,version
         FROM tasks
         WHERE status = 'pending'
         ORDER BY id`,
      )
      .all<{
        id: string;
        scheduled_date: string;
        version: number;
      }>()
      .map((row) => ({ ...row }));
    assert.deepEqual(pending, [
      { id: "seq_t3", scheduled_date: DATE, version: 2 },
      { id: "seq_t4", scheduled_date: DATE, version: 2 },
      {
        id: "seq_t5",
        scheduled_date: NEXT_DATE,
        version: 2,
      },
    ]);

    const events = sequenceRestoreEventRows(driver);
    assert.equal(events.length, 2);
    assert.deepEqual(
      events.map((event) => ({
        id: event.id,
        taskId: event.task_id,
        episodeId: event.episode_id,
        type: event.type,
      })),
      [
        {
          id: "evt_seq_t3_sequence_restore_2",
          taskId: "seq_t3",
          episodeId: "seq_ep3",
          type: "sequence_restore",
        },
        {
          id: "evt_seq_t5_sequence_restore_2",
          taskId: "seq_t5",
          episodeId: "seq_ep5",
          type: "sequence_restore",
        },
      ],
    );
    const targetPayload = JSON.parse(events[0].payload_json) as Record<
      string,
      unknown
    >;
    assert.deepEqual(targetPayload, {
      courseId: SEQUENCE_COURSE_ID,
      planId: SEQUENCE_PLAN_ID,
      taskId: "seq_t3",
      oldScheduledDate: NEXT_DATE,
      newScheduledDate: DATE,
      action: "sequence_restore",
      targetDate: DATE,
    });
    assert.equal(
      events.some((event) => event.task_id === "seq_t4"),
      false,
    );

    assert.deepEqual(
      driver
        .prepare(
          `SELECT
             id,episode_id,start_sec,end_sec,planned_date,status,
             skip_reason,completed_at,completed_by,completed_position_sec,
             created_at
           FROM tasks
           ORDER BY id`,
        )
        .all<Record<string, unknown>>(),
      immutableTasksBefore,
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM plans ORDER BY id")
        .all<Record<string, unknown>>(),
      plansBefore,
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM courses ORDER BY id")
        .all<Record<string, unknown>>(),
      coursesBefore,
    );
    assert.equal(
      getSequenceGap(driver, SEQUENCE_COURSE_ID),
      null,
    );
    assert.equal(
      backend.courses.get(SEQUENCE_COURSE_ID)?.sequenceGap,
      null,
    );
  } finally {
    driver.close();
  }
});

test("restoreSequenceGap 的版本冲突零写入", () => {
  const driver = createTestDb();
  try {
    const backend = seedSequenceRepairFixture(driver);
    const tasksBefore = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();

    expectCode(
      () => backend.tasks.restoreSequenceGap("seq_t3", 2),
      "VERSION_CONFLICT",
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks ORDER BY id")
        .all<Record<string, unknown>>(),
      tasksBefore,
    );
    assert.deepEqual(sequenceRestoreEventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("restoreSequenceGap 在缺口消失时返回当前任务且零写入", () => {
  const driver = createTestDb();
  try {
    const backend = seedSequenceRepairFixture(driver);
    driver
      .prepare(
        "UPDATE tasks SET scheduled_date = ? WHERE id = 'seq_t4'",
      )
      .run("2026-11-28");
    assert.equal(getSequenceGap(driver, SEQUENCE_COURSE_ID), null);
    const tasksBefore = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();

    const task = backend.tasks.restoreSequenceGap("seq_t3", 1);
    assert.equal(task.id, "seq_t3");
    assert.equal(task.scheduledDate, NEXT_DATE);
    assert.equal(task.version, 1);
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks ORDER BY id")
        .all<Record<string, unknown>>(),
      tasksBefore,
    );
    assert.deepEqual(sequenceRestoreEventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("restoreSequenceGap 对不匹配的任务返回 INVALID_TASK_STATE", () => {
  const driver = createTestDb();
  try {
    const backend = seedSequenceRepairFixture(driver);
    const tasksBefore = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();

    expectCode(
      () => backend.tasks.restoreSequenceGap("seq_t4", 1),
      "INVALID_TASK_STATE",
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks ORDER BY id")
        .all<Record<string, unknown>>(),
      tasksBefore,
    );
    assert.deepEqual(sequenceRestoreEventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("restoreSequenceGap 的事件写入失败会回滚任务更新", () => {
  const driver = createTestDb();
  try {
    const backend = seedSequenceRepairFixture(driver);
    const tasksBefore = driver
      .prepare("SELECT * FROM tasks ORDER BY id")
      .all<Record<string, unknown>>();
    driver.exec(`
      CREATE TRIGGER block_sequence_restore_event
      BEFORE INSERT ON task_events
      WHEN NEW.type = 'sequence_restore'
      BEGIN
        SELECT RAISE(IGNORE);
      END;
    `);

    expectCode(
      () => backend.tasks.restoreSequenceGap("seq_t3", 1),
      "VERSION_CONFLICT",
    );
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks ORDER BY id")
        .all<Record<string, unknown>>(),
      tasksBefore,
    );
    assert.deepEqual(sequenceRestoreEventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("App 顺序缺口提示走显式 restore 并刷新课程与看板", () => {
  const appSource = readFileSync(
    new URL("../../app/App.tsx", import.meta.url),
    "utf8",
  );
  const requestStart = appSource.indexOf(
    "function requestSequenceRestore(",
  );
  const restoreStart = appSource.indexOf(
    "async function restoreSequenceGap(",
  );
  const returnStart = appSource.indexOf("\n  return (", restoreStart);
  assert.ok(requestStart >= 0);
  assert.ok(restoreStart > requestStart);
  assert.ok(returnStart > restoreStart);
  const requestBody = appSource.slice(requestStart, restoreStart);
  const restoreBody = appSource.slice(restoreStart, returnStart);
  assert.ok(requestBody.includes("Alert.alert("));
  assert.ok(requestBody.includes("void restoreSequenceGap(gap);"));
  assert.ok(
    restoreBody.includes(
      "backend.tasks.restoreSequenceGap(",
    ),
  );
  assert.equal(
    restoreBody.includes("backend.tasks.defer("),
    false,
  );
  assert.ok(restoreBody.includes("await refreshWorkspace();"));
  assert.ok(
    restoreBody.includes(
      "setWorkbenchRefreshToken((value) => value + 1);",
    ),
  );

  const bannerStart = appSource.indexOf(
    'testID="sequence-gap-banner"',
  );
  const staleStart = appSource.indexOf(
    "{workspace.course.planStale ?",
    bannerStart,
  );
  assert.ok(bannerStart >= 0);
  assert.ok(staleStart > bannerStart);
  const bannerBody = appSource.slice(bannerStart, staleStart);
  assert.ok(
    bannerBody.includes('testID="sequence-gap-restore-button"'),
  );
  assert.ok(
    bannerBody.includes('testID="sequence-gap-replan-button"'),
  );
  assert.ok(
    bannerBody.includes(
      "从第 ${workspace.course.sequenceGap.earlierEpisodeIndex} 集继续",
    ),
  );
  assert.ok(bannerBody.includes("void previewPlan();"));
  assert.ok(
    appSource.includes(
      'testID="task-defer-button"',
    ),
  );
  assert.ok(appSource.includes("backend.tasks.defer("));

  const updateStart = appSource.indexOf("async function updateTask(");
  const openVideoStart = appSource.indexOf("async function openVideo(");
  assert.ok(updateStart >= 0);
  assert.ok(openVideoStart > updateStart);
  const updateBody = appSource.slice(updateStart, openVideoStart);
  const catchUpIndex = updateBody.indexOf(
    "backend.tasks.catchUpOverdue()",
  );
  assert.ok(catchUpIndex >= 0);
  assert.ok(
    updateBody.indexOf("backend.courses.get(") > catchUpIndex,
  );
  assert.ok(updateBody.includes("刷新当前课程失败"));
  assert.ok(updateBody.includes("任务已保存，但"));

  const workbenchSource = readFileSync(
    new URL(
      "../../app/components/ScheduleWorkbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(workbenchSource.includes("refreshToken: number;"));
  assert.ok(
    workbenchSource.includes(
      "[activePlanId, loadBoard, refreshToken]",
    ),
  );
});
