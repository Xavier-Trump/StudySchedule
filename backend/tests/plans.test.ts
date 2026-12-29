import test from "node:test";
import assert from "node:assert/strict";
import {
  createBackend,
  type FetchLike,
  type FetchResponseLike,
} from "../src/index.ts";
import { BackendError } from "../src/errors.ts";
import {
  DATE,
  NEXT_DATE,
  TIMESTAMP,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
  type EpisodeOptions,
} from "./helpers.ts";
import type { NodeSqliteDriver } from "../src/db/nodeSqlite.ts";

const NOW = new Date("2026-11-25T04:00:00.000Z");
const COURSE_ID = "course_plan_test";

function seedCourse(
  driver: NodeSqliteDriver,
  durations: number[],
  options: (index: number) => EpisodeOptions = () => ({}),
): string {
  insertCourse(driver, COURSE_ID, { title: "计划测试课程" });
  durations.forEach((durationSec, index) => {
    insertEpisode(driver, `ep${index + 1}`, COURSE_ID, {
      ordinal: index + 1,
      durationSec,
      ...options(index),
    });
  });
  return COURSE_ID;
}

function expectCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.equal(error instanceof BackendError, true);
    assert.equal((error as BackendError).code, code);
    return true;
  });
}

async function expectRejectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal(error instanceof BackendError, true);
    assert.equal((error as BackendError).code, code);
    return true;
  });
}

function tableRows(
  driver: NodeSqliteDriver,
  table: string,
): Record<string, unknown>[] {
  return driver
    .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
    .all<Record<string, unknown>>();
}

test("manual 补记仅标记计划过期，显式重排后今日任务才跳过已看集", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const applied = backend.plans.apply(
      backend.plans.preview(COURSE_ID, { dailyEpisodes: 1 }).changeId,
    );
    assert.deepEqual(
      backend.day.get(DATE).tasks.map((task) => task.episodeId),
      ["ep1"],
    );

    const originalTasks = tableRows(driver, "tasks");
    backend.history.addManual(COURSE_ID, "ep1", DATE);
    const staleCourse = backend.courses.get(COURSE_ID);
    assert.equal(staleCourse?.activePlan?.id, applied.planId);
    assert.equal(staleCourse?.planStale, true);
    assert.deepEqual(tableRows(driver, "tasks"), originalTasks);

    const replanned = backend.plans.replanWithActiveSettings(COURSE_ID);
    assert.ok(replanned);
    assert.notEqual(replanned.planId, applied.planId);
    assert.deepEqual(
      backend.day.get(DATE).tasks
        .filter((task) => task.status === "pending")
        .map((task) => task.episodeId),
      ["ep2"],
    );
    const course = backend.courses.get(COURSE_ID);
    assert.equal(course?.activePlan?.dailyEpisodes, 1);
    assert.equal(course?.planStale, false);
  } finally {
    driver.close();
  }
});

test("daily_episodes 默认值来自 settings，并生成整集计划", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 1200, 1800]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const preview = backend.plans.preview(COURSE_ID);
    assert.equal(preview.mode, "daily_episodes");
    assert.equal(preview.dailyEpisodes, 2);
    assert.equal(preview.previewDate, DATE);
    assert.equal(preview.effectiveStartDate, DATE);
    assert.equal(preview.finishDate, NEXT_DATE);
    assert.equal(preview.totalEpisodes, 3);
    assert.equal(preview.totalVideoSec, 3600);
    assert.equal(preview.feasible, true);
    assert.equal(preview.coverageOk, true);
    assert.deepEqual(
      preview.days.map((day) => day.tasks.length),
      [2, 1],
    );
    assert.deepEqual(
      preview.days[0].tasks.map((task) => task.index),
      [1, 2],
    );
    assert.equal(preview.days[0].tasks[0].title, "第 1 集");
    assert.equal(preview.days[0].tasks[0].startSec, 0);
    assert.equal(preview.days[0].tasks[0].endSec, 600);
    assert.equal(preview.days[0].tasks[0].plannedMinutes, 10);
    assert.match(preview.changeId, /^chg_/);
  } finally {
    driver.close();
  }
});

test("首次预览和重排均按最新 longEpisodeMinutes 提醒，阈值不改变排期", () => {
  const driver = createTestDb();
  seedCourse(driver, [90 * 60, 180 * 60]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    backend.settings.update({ longEpisodeMinutes: 90 });
    const first = backend.plans.preview(COURSE_ID);
    const longEpisodes = first.warnings.filter(
      (warning) => warning.code === "LONG_EPISODE",
    );
    assert.equal(longEpisodes.length, 2);
    backend.plans.apply(first.changeId);

    backend.settings.update({ longEpisodeMinutes: 240 });
    const replan = backend.plans.preview(COURSE_ID);
    assert.equal(
      replan.warnings.some((warning) => warning.code === "LONG_EPISODE"),
      false,
    );
    assert.deepEqual(replan.days, first.days);
  } finally {
    driver.close();
  }
});

test("daily_episodes 自定义值、speed/noteFactor、startDate 与休息日", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600, 600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
      restWeekdays: [],
      speed: 2,
      noteFactor: 1,
      startDate: "2026-11-28",
    });
    assert.equal(preview.dailyEpisodes, 1);
    assert.equal(preview.effectiveStartDate, "2026-11-28");
    assert.equal(preview.finishDate, "2026-12-03");
    assert.deepEqual(
      preview.days.map((day) => day.date),
      [
        "2026-11-28",
        "2026-11-29",
        "2026-11-30",
        "2026-12-01",
        "2026-12-02",
        "2026-12-03",
      ],
    );
    assert.equal(
      preview.days.every((day) => day.tasks.length === 1),
      true,
    );
    assert.equal(preview.days[0].totalMinutes, 5);
    assert.equal(preview.days[0].tasks[0].plannedMinutes, 5);
  } finally {
    driver.close();
  }
});

test("默认休息日会跳过周日", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600, 600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(preview.finishDate, "2026-12-01");
    assert.deepEqual(
      preview.days.map((day) => day.date),
      [
        "2026-11-25",
        "2026-11-26",
        "2026-11-27",
        "2026-11-28",
        "2026-11-30",
        "2026-12-01",
      ],
    );
  } finally {
    driver.close();
  }
});

test("apply 重新计算并事务落库，今日任务立即可见且 changeId 只用一次", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 1200, 1800]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    const applied = backend.plans.apply(preview.changeId);
    assert.equal(applied.planId, `pl_${COURSE_ID}_1`);
    assert.equal(applied.planVersion, 1);
    assert.equal(applied.taskCount, 3);
    assert.equal(applied.finishDate, NEXT_DATE);

    const plan = driver
      .prepare(
        `SELECT
           id,course_id,version,mode,daily_minutes,daily_episodes,deadline,
           max_daily_minutes,speed_milli,note_milli,rest_weekdays,skip_dates,
           start_date,status
         FROM plans WHERE id = ?`,
      )
      .get<Record<string, unknown>>(applied.planId);
    assert.equal(plan?.course_id, COURSE_ID);
    assert.equal(plan?.version, 1);
    assert.equal(plan?.mode, "daily_episodes");
    assert.equal(plan?.daily_minutes, null);
    assert.equal(plan?.daily_episodes, 2);
    assert.equal(plan?.deadline, null);
    assert.equal(plan?.max_daily_minutes, null);
    assert.equal(plan?.speed_milli, 1000);
    assert.equal(plan?.note_milli, 1000);
    assert.equal(plan?.rest_weekdays, "[7]");
    assert.equal(plan?.skip_dates, "[]");
    assert.equal(plan?.start_date, DATE);
    assert.equal(plan?.status, "active");

    const tasks = driver
      .prepare(
        `SELECT
           episode_id,planned_date,scheduled_date,start_sec,end_sec,
           planned_minutes,status,plan_version,version
         FROM tasks WHERE plan_id = ? ORDER BY scheduled_date,start_sec`,
      )
      .all<Record<string, unknown>>(applied.planId);
    assert.equal(tasks.length, 3);
    assert.equal(
      tasks.every(
        (task) =>
          task.status === "pending" &&
          task.plan_version === 1 &&
          task.version === 1 &&
          task.planned_date === task.scheduled_date,
      ),
      true,
    );
    assert.deepEqual(
      tasks.map((task) => [task.start_sec, task.end_sec]),
      [
        [0, 600],
        [0, 1200],
        [0, 1800],
      ],
    );

    const day = backend.day.get(DATE);
    assert.equal(day.tasks.length, 2);
    assert.deepEqual(
      day.tasks.map((task) => task.episodeId),
      ["ep1", "ep2"],
    );
    assert.equal(backend.day.get(NEXT_DATE).tasks.length, 1);

    const course = backend.courses.get(COURSE_ID);
    assert.equal(course?.version, 2);
    assert.equal(course?.activePlan?.id, applied.planId);
    assert.equal(course?.activePlan?.version, 1);
    assert.equal(course?.activePlan?.mode, "daily_episodes");
    assert.equal(course?.activePlan?.dailyEpisodes, 2);
    assert.equal(course?.activePlan?.startDate, DATE);
    assert.equal(course?.activePlan?.finishDate, NEXT_DATE);

    expectCode(
      () => backend.plans.apply(preview.changeId),
      "PREVIEW_EXPIRED",
    );

    const replanPreview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(replanPreview.isReplan, true);
    assert.equal(replanPreview.basePlanVersion, 1);
    assert.equal(replanPreview.planVersion, 2);
    assert.equal(replanPreview.keptTaskCount, 0);
    assert.equal(replanPreview.supersededTaskCount, 3);
    assert.equal(replanPreview.newTaskCount, 3);
  } finally {
    driver.close();
  }
});

test("apply 拒绝 course version 变化与跨日预览", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600]);
  let current = new Date(NOW);
  const backend = createBackend(driver, { now: () => new Date(current) });

  try {
    const versionPreview = backend.plans.preview(COURSE_ID);
    driver
      .prepare(
        "UPDATE courses SET version = version + 1 WHERE id = ?",
      )
      .run(COURSE_ID);
    expectCode(
      () => backend.plans.apply(versionPreview.changeId),
      "VERSION_CONFLICT",
    );
    expectCode(
      () => backend.plans.apply(versionPreview.changeId),
      "PREVIEW_EXPIRED",
    );

    const crossDayPreview = backend.plans.preview(COURSE_ID);
    current = new Date("2026-11-26T04:00:00.000Z");
    expectCode(
      () => backend.plans.apply(crossDayPreview.changeId),
      "PREVIEW_EXPIRED",
    );

    const ttlPreview = backend.plans.preview(COURSE_ID);
    current = new Date("2026-11-26T04:10:00.000Z");
    expectCode(
      () => backend.plans.apply(ttlPreview.changeId),
      "PREVIEW_EXPIRED",
    );
    current = new Date("2026-11-26T04:00:00.000Z");
    expectCode(
      () => backend.plans.apply(ttlPreview.changeId),
      "PREVIEW_EXPIRED",
    );
  } finally {
    driver.close();
  }
});

test("daily_minutes：按预算跨天拆集、按段完成并持久化可回填参数", () => {
  const driver = createTestDb();
  seedCourse(driver, [2700]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const preview = backend.plans.preview(COURSE_ID, {
      mode: "daily_minutes",
      dailyMinutes: 30,
      dailyEpisodes: null,
      deadline: null,
      maxDailyMinutes: null,
      speed: 1,
      noteFactor: 1,
      startDate: DATE,
      restWeekdays: [],
      skipDates: [],
      positionPolicy: "replan_full",
    });
    assert.equal(preview.mode, "daily_minutes");
    assert.equal(preview.positionPolicy, "replan_full");
    assert.equal(preview.dailyMinutes, 30);
    assert.equal(preview.dailyEpisodes, null);
    assert.equal(preview.effectiveDailyMinutes, 30);
    assert.equal(preview.requiredDailyMinutes, 30);
    assert.equal(preview.feasible, true);
    assert.equal(preview.finishDate, NEXT_DATE);
    assert.deepEqual(
      preview.days.map((day) => [day.date, day.totalMinutes, day.totalVideoSec]),
      [
        [DATE, 30, 1800],
        [NEXT_DATE, 15, 900],
      ],
    );
    assert.deepEqual(
      preview.days.map((day) =>
        day.tasks.map((task) => [
          task.episodeIndex,
          task.episodeTitle,
          task.startSec,
          task.endSec,
          task.minutes,
          task.overdue,
        ]),
      ),
      [
        [[1, "第 1 集", 0, 1800, 30, false]],
        [[1, "第 1 集", 1800, 2700, 15, false]],
      ],
    );
    assert.deepEqual(preview.params, {
      mode: "daily_minutes",
      dailyMinutes: 30,
      dailyEpisodes: null,
      deadline: null,
      maxDailyMinutes: null,
      speed: 1,
      noteFactor: 1,
      startDate: DATE,
      restWeekdays: [],
      skipDates: [],
    });
    assert.equal(
      driver
        .prepare("SELECT COUNT(*) AS count FROM plans")
        .get<{ count: number }>()?.count,
      0,
    );

    const applied = backend.plans.apply(preview.changeId);
    assert.equal(applied.planId, `pl_${COURSE_ID}_1`);
    assert.equal(applied.taskCount, 2);
    const plan = driver
      .prepare(
        `SELECT mode,daily_minutes,daily_episodes,deadline,max_daily_minutes,
                speed_milli,note_milli,rest_weekdays,skip_dates
         FROM plans WHERE id = ?`,
      )
      .get<{
        mode: string;
        daily_minutes: number | null;
        daily_episodes: number | null;
        deadline: string | null;
        max_daily_minutes: number | null;
        speed_milli: number;
        note_milli: number;
        rest_weekdays: string;
        skip_dates: string;
      }>(applied.planId);
    assert.equal(plan?.mode, "daily_minutes");
    assert.equal(plan?.daily_minutes, 30);
    assert.equal(plan?.daily_episodes, null);
    assert.equal(plan?.deadline, null);
    assert.equal(plan?.max_daily_minutes, null);
    assert.equal(plan?.speed_milli, 1000);
    assert.equal(plan?.note_milli, 1000);
    assert.equal(plan?.rest_weekdays, "[]");
    assert.equal(plan?.skip_dates, "[]");

    const activePlan = backend.courses.get(COURSE_ID)?.activePlan;
    assert.ok(activePlan);
    assert.equal(activePlan.mode, "daily_minutes");
    assert.equal(activePlan.dailyMinutes, 30);
    assert.equal(activePlan.dailyEpisodes, null);
    assert.equal(activePlan.deadline, null);
    assert.equal(activePlan.maxDailyMinutes, null);
    assert.equal(activePlan.speed, 1);
    assert.equal(activePlan.noteFactor, 1);
    assert.deepEqual(activePlan.restWeekdays, []);
    assert.deepEqual(activePlan.skipDates, []);
    assert.deepEqual(activePlan.params, {
      mode: "daily_minutes",
      dailyMinutes: 30,
      dailyEpisodes: null,
      deadline: null,
      maxDailyMinutes: null,
      speed: 1,
      noteFactor: 1,
      startDate: DATE,
      restWeekdays: [],
      skipDates: [],
    });

    const reopened = createBackend(driver, { now: () => new Date(NOW) });
    const reloaded = reopened.plans.preview(COURSE_ID);
    assert.equal(reloaded.mode, "daily_minutes");
    assert.equal(reloaded.dailyMinutes, 30);
    assert.equal(reloaded.effectiveDailyMinutes, 30);
    assert.equal(reloaded.isReplan, true);
    assert.equal(reloaded.basePlanVersion, 1);

    const firstTask = backend.day.get(DATE).tasks[0];
    assert.ok(firstTask);
    const completed = backend.tasks.complete(firstTask.id, firstTask.version);
    assert.equal(completed.status, "done");
    const watched = driver
      .prepare(
        `SELECT start_sec,end_sec,source FROM watch_records WHERE task_id = ?`,
      )
      .get<{ start_sec: number; end_sec: number; source: string }>(
        firstTask.id,
      );
    assert.deepEqual({ ...watched }, {
      start_sec: 0,
      end_sec: 1800,
      source: "task",
    });
    assert.equal(backend.day.get(NEXT_DATE).tasks[0].status, "pending");
  } finally {
    driver.close();
  }
});

test("daily_minutes：休息日、单次跳过、speed 与 noteFactor 参与生效参数", () => {
  const driver = createTestDb();
  seedCourse(driver, [1800]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const preview = backend.plans.preview(COURSE_ID, {
      mode: "daily_minutes",
      dailyMinutes: 15,
      dailyEpisodes: null,
      deadline: null,
      maxDailyMinutes: null,
      speed: 2,
      noteFactor: 1.5,
      startDate: DATE,
      restWeekdays: [3],
      skipDates: [DATE, NEXT_DATE],
    });
    assert.equal(preview.speed, 2);
    assert.equal(preview.noteFactor, 1.5);
    assert.deepEqual(preview.restWeekdays, [3]);
    assert.deepEqual(preview.skipDates, [DATE, NEXT_DATE]);
    assert.deepEqual(
      preview.days.map((day) => day.date),
      ["2026-11-27", "2026-11-28"],
    );
    assert.deepEqual(
      preview.days.map((day) =>
        day.tasks.map((task) => [task.startSec, task.endSec]),
      ),
      [
        [[0, 1200]],
        [[1200, 1800]],
      ],
    );

    const applied = backend.plans.apply(preview.changeId);
    const plan = driver
      .prepare(
        `SELECT speed_milli,note_milli,rest_weekdays,skip_dates
         FROM plans WHERE id = ?`,
      )
      .get<{
        speed_milli: number;
        note_milli: number;
        rest_weekdays: string;
        skip_dates: string;
      }>(applied.planId);
    assert.equal(plan?.speed_milli, 2000);
    assert.equal(plan?.note_milli, 1500);
    assert.equal(plan?.rest_weekdays, "[3]");
    assert.equal(plan?.skip_dates, JSON.stringify([DATE, NEXT_DATE]));
    const activePlan = backend.courses.get(COURSE_ID)?.activePlan;
    assert.equal(activePlan?.speed, 2);
    assert.equal(activePlan?.noteFactor, 1.5);
    assert.deepEqual(activePlan?.restWeekdays, [3]);
    assert.deepEqual(activePlan?.skipDates, [DATE, NEXT_DATE]);
  } finally {
    driver.close();
  }
});

test("deadline：线性取最低预算，feasible 时按 required 保存并回填生效参数", () => {
  const driver = createTestDb();
  seedCourse(driver, [7200]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });
  const input = {
    mode: "deadline" as const,
    dailyMinutes: null,
    dailyEpisodes: null,
    deadline: "2026-11-26",
    maxDailyMinutes: 90,
    speed: 1,
    noteFactor: 1,
    startDate: DATE,
    restWeekdays: [],
    skipDates: [],
  };

  try {
    const preview = backend.plans.preview(COURSE_ID, input);
    assert.equal(preview.mode, "deadline");
    assert.equal(preview.requiredDailyMinutes, 60);
    assert.equal(preview.effectiveDailyMinutes, 60);
    assert.equal(preview.feasible, true);
    assert.equal(preview.finishDate, "2026-11-26");
    assert.equal(preview.maxDailyMinutes, 90);
    assert.equal(preview.dailyMinutes, 60);
    assert.equal(preview.dailyEpisodes, null);
    assert.deepEqual(preview.days.map((day) => day.totalMinutes), [60, 60]);
    assert.equal(
      preview.warnings.some(
        (warning) => warning.code === "DEADLINE_INFEASIBLE",
      ),
      false,
    );

    const tight = backend.plans.preview(COURSE_ID, {
      ...input,
      maxDailyMinutes: 60,
    });
    assert.equal(tight.requiredDailyMinutes, 60);
    assert.equal(tight.effectiveDailyMinutes, 60);
    assert.equal(tight.feasible, true);

    const applied = backend.plans.apply(preview.changeId);
    const plan = driver
      .prepare(
        `SELECT mode,daily_minutes,daily_episodes,deadline,max_daily_minutes
         FROM plans WHERE id = ?`,
      )
      .get<{
        mode: string;
        daily_minutes: number | null;
        daily_episodes: number | null;
        deadline: string | null;
        max_daily_minutes: number | null;
      }>(applied.planId);
    assert.deepEqual({ ...plan }, {
      mode: "deadline",
      daily_minutes: 60,
      daily_episodes: null,
      deadline: "2026-11-26",
      max_daily_minutes: 90,
    });
    const activePlan = backend.courses.get(COURSE_ID)?.activePlan;
    assert.equal(activePlan?.mode, "deadline");
    assert.equal(activePlan?.dailyMinutes, 60);
    assert.equal(activePlan?.deadline, "2026-11-26");
    assert.equal(activePlan?.maxDailyMinutes, 90);
    assert.equal(activePlan?.params.dailyMinutes, 60);

    const reloaded = backend.plans.preview(COURSE_ID);
    assert.equal(reloaded.mode, "deadline");
    assert.equal(reloaded.requiredDailyMinutes, 60);
    assert.equal(reloaded.effectiveDailyMinutes, 60);
    assert.equal(reloaded.deadline, "2026-11-26");
    assert.equal(reloaded.maxDailyMinutes, 90);
  } finally {
    driver.close();
  }
});

test("deadline：不可行预览完整标 overdue，未确认 apply 拒绝并消费令牌", () => {
  const driver = createTestDb();
  seedCourse(driver, [7200]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });
  const input = {
    mode: "deadline" as const,
    dailyMinutes: null,
    dailyEpisodes: null,
    deadline: "2026-11-26",
    maxDailyMinutes: 45,
    speed: 1,
    noteFactor: 1,
    startDate: DATE,
    restWeekdays: [],
    skipDates: [],
  };

  try {
    const preview = backend.plans.preview(COURSE_ID, input);
    assert.equal(preview.feasible, false);
    assert.equal(preview.requiredDailyMinutes, 60);
    assert.equal(preview.effectiveDailyMinutes, 45);
    assert.equal(preview.finishDate, "2026-11-27");
    assert.deepEqual(
      preview.days.map((day) => day.totalMinutes),
      [45, 45, 30],
    );
    assert.deepEqual(
      preview.days.map((day) => day.tasks.map((task) => task.overdue)),
      [[false], [false], [true]],
    );
    const warning = preview.warnings.find(
      (item) => item.code === "DEADLINE_INFEASIBLE",
    );
    assert.ok(warning);
    assert.deepEqual(warning.details, {
      deadline: "2026-11-26",
      maxDailyMinutes: 45,
      requiredDailyMinutes: 60,
    });

    const before = {
      plans: tableRows(driver, "plans").length,
      tasks: tableRows(driver, "tasks").length,
      courseVersion: backend.courses.get(COURSE_ID)?.version,
    };
    expectCode(
      () => backend.plans.apply(preview.changeId),
      "DEADLINE_INFEASIBLE",
    );
    assert.deepEqual(
      {
        plans: tableRows(driver, "plans").length,
        tasks: tableRows(driver, "tasks").length,
        courseVersion: backend.courses.get(COURSE_ID)?.version,
      },
      before,
    );
    expectCode(
      () => backend.plans.apply(preview.changeId, true),
      "PREVIEW_EXPIRED",
    );

    const acceptedPreview = backend.plans.preview(COURSE_ID, input);
    const accepted = backend.plans.apply(acceptedPreview.changeId, true);
    assert.equal(accepted.taskCount, 3);
    assert.equal(accepted.finishDate, "2026-11-27");
    const plan = driver
      .prepare(
        `SELECT daily_minutes,max_daily_minutes,deadline FROM plans WHERE id = ?`,
      )
      .get<{
        daily_minutes: number;
        max_daily_minutes: number;
        deadline: string;
      }>(accepted.planId);
    assert.deepEqual({ ...plan }, {
      daily_minutes: 45,
      max_daily_minutes: 45,
      deadline: "2026-11-26",
    });
    assert.equal(backend.day.get("2026-11-27").tasks[0].overdue, true);
  } finally {
    driver.close();
  }
});

test("三种模式拒绝无工作日；deadline 早于开始日与模式互斥字段在写入前拒绝", () => {
  const driver = createTestDb();
  seedCourse(driver, [600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });
  const allDays = [1, 2, 3, 4, 5, 6, 7];

  try {
    expectCode(
      () =>
        backend.plans.preview(COURSE_ID, {
          mode: "daily_minutes",
          dailyMinutes: 30,
          restWeekdays: allDays,
          skipDates: [],
        }),
      "NO_WORKDAYS",
    );
    expectCode(
      () =>
        backend.plans.preview(COURSE_ID, {
          mode: "daily_episodes",
          dailyEpisodes: 1,
          restWeekdays: allDays,
          skipDates: [],
        }),
      "NO_WORKDAYS",
    );
    expectCode(
      () =>
        backend.plans.preview(COURSE_ID, {
          mode: "deadline",
          dailyMinutes: null,
          dailyEpisodes: null,
          deadline: NEXT_DATE,
          maxDailyMinutes: 60,
          restWeekdays: allDays,
          skipDates: [],
        }),
      "NO_WORKDAYS",
    );
    expectCode(
      () =>
        backend.plans.preview(COURSE_ID, {
          mode: "deadline",
          dailyMinutes: null,
          dailyEpisodes: null,
          deadline: "2026-11-24",
          maxDailyMinutes: 60,
          restWeekdays: [],
          skipDates: [],
        }),
      "DEADLINE_IMPOSSIBLE",
    );
    expectCode(
      () =>
        backend.plans.preview(COURSE_ID, {
          mode: "daily_minutes",
          dailyMinutes: 30,
          dailyEpisodes: 2,
          restWeekdays: [],
          skipDates: [],
        }),
      "INVALID_PLAN_PARAMS",
    );
    expectCode(
      () =>
        backend.plans.preview(COURSE_ID, {
          mode: "daily_episodes",
          dailyMinutes: 30,
          dailyEpisodes: 1,
          restWeekdays: [],
          skipDates: [],
        }),
      "INVALID_PLAN_PARAMS",
    );
    expectCode(
      () =>
        backend.plans.preview(COURSE_ID, {
          mode: "daily_episodes",
          dailyEpisodes: 1,
          deadline: NEXT_DATE,
          restWeekdays: [],
          skipDates: [],
        }),
      "UNSUPPORTED_PLAN_COMBINATION",
    );
    assert.equal(tableRows(driver, "plans").length, 0);
    assert.equal(tableRows(driver, "tasks").length, 0);
    expectCode(
      () => backend.plans.preview("missing"),
      "COURSE_NOT_FOUND",
    );
  } finally {
    driver.close();
  }
});

test("daily_minutes 显式重排为 replan_full：done/skipped 冻结，全部可排 pending 被接管", () => {
  for (const action of ["complete", "skip"] as const) {
    const driver = createTestDb();
    seedCourse(driver, [2700]);
    const backend = createBackend(driver, { now: () => new Date(NOW) });

    try {
      const firstPreview = backend.plans.preview(COURSE_ID, {
        mode: "daily_minutes",
        dailyMinutes: 30,
        dailyEpisodes: null,
        deadline: null,
        maxDailyMinutes: null,
        speed: 1,
        noteFactor: 1,
        startDate: DATE,
        restWeekdays: [],
        skipDates: [],
      });
      backend.plans.apply(firstPreview.changeId);
      const frozen = backend.day.get(DATE).tasks[0];
      const oldPending = backend.day.get(NEXT_DATE).tasks[0];
      assert.ok(frozen);
      assert.ok(oldPending);
      if (action === "complete") {
        backend.tasks.complete(frozen.id, frozen.version);
      } else {
        backend.tasks.skip(frozen.id, frozen.version, "不再看这一段");
      }
      const frozenBefore = driver
        .prepare("SELECT * FROM tasks WHERE id = ?")
        .get<Record<string, unknown>>(frozen.id);
      assert.ok(frozenBefore);

      const preview = backend.plans.preview(COURSE_ID, {
        mode: "daily_minutes",
        dailyMinutes: 20,
        dailyEpisodes: null,
        deadline: null,
        maxDailyMinutes: null,
        speed: 1,
        noteFactor: 1,
        startDate: DATE,
        restWeekdays: [],
        skipDates: [],
      });
      assert.equal(preview.isReplan, true);
      assert.equal(preview.planVersion, 2);
      assert.deepEqual(preview.keepTaskIds, [frozen.id]);
      assert.deepEqual(preview.supersedeTaskIds, [oldPending.id]);
      assert.equal(preview.splitDoneTasks.length, 0);
      assert.deepEqual(
        preview.days.map((day) =>
          day.tasks.map((task) => [task.startSec, task.endSec]),
        ),
        [[[1800, 2700]]],
      );

      const applied = backend.plans.apply(preview.changeId);
      assert.equal(applied.keptTaskCount, 1);
      assert.equal(applied.supersededTaskCount, 1);
      assert.equal(applied.taskCount, 1);
      const frozenAfter = driver
        .prepare("SELECT * FROM tasks WHERE id = ?")
        .get<Record<string, unknown>>(frozen.id);
      assert.deepEqual(frozenAfter, frozenBefore);
      const oldPendingAfter = driver
        .prepare("SELECT status FROM tasks WHERE id = ?")
        .get<{ status: string }>(oldPending.id);
      assert.equal(oldPendingAfter?.status, "superseded");
      const replacement = driver
        .prepare(
          `SELECT episode_id,start_sec,end_sec,status
           FROM tasks WHERE plan_id = ?`,
        )
        .get<{
          episode_id: string;
          start_sec: number;
          end_sec: number;
          status: string;
        }>(applied.planId);
      assert.deepEqual({ ...replacement }, {
        episode_id: "ep1",
        start_sec: 1800,
        end_sec: 2700,
        status: "pending",
      });
    } finally {
      driver.close();
    }
  }
});

test("deadline 显式重排沿用全部生效参数并从今天处理剩余区间", () => {
  const driver = createTestDb();
  seedCourse(driver, [7200]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const firstPreview = backend.plans.preview(COURSE_ID, {
      mode: "deadline",
      dailyMinutes: null,
      dailyEpisodes: null,
      deadline: "2026-11-26",
      maxDailyMinutes: 90,
      speed: 1.25,
      noteFactor: 1.25,
      startDate: DATE,
      restWeekdays: [1],
      skipDates: ["2026-12-01"],
    });
    assert.equal(firstPreview.effectiveDailyMinutes, 60);
    backend.plans.apply(firstPreview.changeId);
    const firstTask = backend.day.get(DATE).tasks[0];
    assert.ok(firstTask);
    backend.tasks.complete(firstTask.id, firstTask.version);
    const frozenBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(firstTask.id);

    const applied = backend.plans.replanWithActiveSettings(COURSE_ID);
    assert.ok(applied);
    assert.equal(applied.planVersion, 2);
    assert.equal(applied.keptTaskCount, 1);
    assert.equal(applied.supersededTaskCount, 1);
    assert.equal(applied.taskCount, 2);
    assert.equal(applied.finishDate, "2026-11-26");
    const frozenAfter = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(firstTask.id);
    assert.deepEqual(frozenAfter, frozenBefore);

    const activePlan = backend.courses.get(COURSE_ID)?.activePlan;
    assert.equal(activePlan?.mode, "deadline");
    assert.equal(activePlan?.dailyMinutes, 30);
    assert.equal(activePlan?.maxDailyMinutes, 90);
    assert.equal(activePlan?.deadline, "2026-11-26");
    assert.equal(activePlan?.speed, 1.25);
    assert.equal(activePlan?.noteFactor, 1.25);
    assert.deepEqual(activePlan?.restWeekdays, [1]);
    assert.deepEqual(activePlan?.skipDates, ["2026-12-01"]);
    assert.equal(activePlan?.params.dailyMinutes, 30);
    assert.equal(activePlan?.params.maxDailyMinutes, 90);

    const reloaded = backend.plans.preview(COURSE_ID);
    assert.equal(reloaded.mode, "deadline");
    assert.equal(reloaded.requiredDailyMinutes, 30);
    assert.equal(reloaded.effectiveDailyMinutes, 30);
    assert.equal(reloaded.deadline, "2026-11-26");
    assert.equal(reloaded.maxDailyMinutes, 90);
  } finally {
    driver.close();
  }
});

test("daily_minutes 计划拒绝 daily_episodes 专属的顺延、修复、加餐和移动且 catchUp 不接管", () => {
  const driver = createTestDb();
  seedCourse(driver, [2700]);
  let current = new Date(NOW);
  const backend = createBackend(driver, { now: () => new Date(current) });

  try {
    const preview = backend.plans.preview(COURSE_ID, {
      mode: "daily_minutes",
      dailyMinutes: 30,
      dailyEpisodes: null,
      deadline: null,
      maxDailyMinutes: null,
      speed: 1,
      noteFactor: 1,
      startDate: DATE,
      restWeekdays: [],
      skipDates: [],
    });
    backend.plans.apply(preview.changeId);
    const task = backend.day.get(DATE).tasks[0];
    assert.ok(task);
    expectCode(
      () => backend.tasks.defer(task.id, task.version),
      "UNSUPPORTED_MODE",
    );
    expectCode(
      () => backend.tasks.restoreSequenceGap(task.id, task.version),
      "UNSUPPORTED_MODE",
    );
    expectCode(
      () => backend.schedule.previewExtra(COURSE_ID, 1),
      "UNSUPPORTED_MODE",
    );
    expectCode(
      () => backend.schedule.previewMove(task.id, NEXT_DATE),
      "UNSUPPORTED_MODE",
    );

    const beforeCatchUp = JSON.stringify(tableRows(driver, "tasks"));
    current = new Date("2026-11-26T04:00:00.000Z");
    const caughtUp = backend.tasks.catchUpOverdue();
    assert.equal(caughtUp.affectedPlanCount, 0);
    assert.equal(caughtUp.reflowedTaskCount, 0);
    assert.equal(caughtUp.movedTaskCount, 0);
    assert.equal(JSON.stringify(tableRows(driver, "tasks")), beforeCatchUp);
  } finally {
    driver.close();
  }
});

test("完成后调低每日集数：预览 v2，冻结 done，旧 pending 全替代", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const firstPreview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    assert.equal(firstPreview.isReplan, false);
    assert.equal(firstPreview.basePlanVersion, null);
    assert.equal(firstPreview.planVersion, 1);
    assert.equal(firstPreview.newTaskCount, 3);
    const firstApply = backend.plans.apply(firstPreview.changeId);
    assert.equal(firstApply.planId, `pl_${COURSE_ID}_1`);
    assert.equal(firstApply.taskCount, 3);

    const firstTasks = driver
      .prepare(
        `SELECT id,episode_id,status,version,plan_version
         FROM tasks WHERE plan_id = ? ORDER BY id`,
      )
      .all<{
        id: string;
        episode_id: string;
        status: string;
        version: number;
        plan_version: number;
      }>(firstApply.planId);
    const ep1Task = firstTasks.find(
      (task) => task.episode_id === "ep1",
    );
    assert.ok(ep1Task);

    const done = backend.tasks.complete(ep1Task.id, ep1Task.version);
    assert.equal(done.status, "done");
    const doneBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(done.id);
    assert.ok(doneBefore);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(preview.isReplan, true);
    assert.equal(preview.basePlanVersion, 1);
    assert.equal(preview.planVersion, 2);
    assert.equal(preview.dailyEpisodes, 1);
    assert.equal(preview.effectiveStartDate, DATE);
    assert.equal(preview.finishDate, "2026-11-27");
    assert.equal(preview.keptTaskCount, 1);
    assert.equal(preview.supersededTaskCount, 2);
    assert.equal(preview.newTaskCount, 2);
    assert.equal(preview.blockedTaskCount, 0);
    assert.deepEqual(
      preview.days.map((day) => [
        day.date,
        day.tasks.map((task) => task.episodeId),
      ]),
      [
        [NEXT_DATE, ["ep2"]],
        ["2026-11-27", ["ep3"]],
      ],
    );

    const applied = backend.plans.apply(preview.changeId);
    assert.equal(applied.planId, `pl_${COURSE_ID}_2`);
    assert.equal(applied.planVersion, 2);
    assert.equal(applied.taskCount, 2);
    assert.equal(applied.keptTaskCount, 1);
    assert.equal(applied.supersededTaskCount, 2);
    assert.equal(applied.finishDate, "2026-11-27");
    assert.deepEqual(
      backend.day
        .get(DATE)
        .tasks.map((task) => [task.episodeId, task.status]),
      [["ep1", "done"]],
    );

    const doneAfter = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(done.id);
    assert.deepEqual(doneAfter, doneBefore);

    const plans = driver
      .prepare(
        `SELECT id,version,status,reason,base_plan_id
         FROM plans WHERE course_id = ? ORDER BY version`,
      )
      .all<{
        id: string;
        version: number;
        status: string;
        reason: string | null;
        base_plan_id: string | null;
      }>(COURSE_ID);
    assert.deepEqual(
      plans.map((plan) => [plan.version, plan.status]),
      [[1, "archived"], [2, "active"]],
    );
    assert.equal(plans[1].reason, "reschedule");
    assert.equal(plans[1].base_plan_id, plans[0].id);

    const oldRows = driver
      .prepare(
        `SELECT id,episode_id,status,version,plan_version
         FROM tasks WHERE plan_id = ? ORDER BY id`,
      )
      .all<{
        id: string;
        episode_id: string;
        status: string;
        version: number;
        plan_version: number;
      }>(firstApply.planId);
    assert.equal(
      oldRows.find((task) => task.id === done.id)?.status,
      "done",
    );
    assert.equal(
      oldRows.find((task) => task.id === done.id)?.plan_version,
      1,
    );
    for (const task of oldRows) {
      if (task.id === done.id) continue;
      assert.equal(task.status, "superseded");
      assert.equal(task.version, 2);
      assert.equal(task.plan_version, 1);
    }

    const newTasks = driver
      .prepare(
        `SELECT id,episode_id,status,plan_version,scheduled_date
         FROM tasks WHERE plan_id = ? ORDER BY id`,
      )
      .all<{
        id: string;
        episode_id: string;
        status: string;
        plan_version: number;
        scheduled_date: string;
      }>(applied.planId);
    assert.equal(newTasks.length, 2);
    assert.equal(
      newTasks.every(
        (task) =>
          task.id.startsWith(`tk_${COURSE_ID}_2_`) &&
          task.status === "pending" &&
          task.plan_version === 2,
      ),
      true,
    );
    assert.deepEqual(
      newTasks.map((task) => [task.episode_id, task.scheduled_date]),
      [
        ["ep2", NEXT_DATE],
        ["ep3", "2026-11-27"],
      ],
    );

    const mappings = driver
      .prepare(
        `SELECT old_task_id,new_task_id,reason
         FROM task_supersessions ORDER BY old_task_id,new_task_id`,
      )
      .all<{
        old_task_id: string;
        new_task_id: string;
        reason: string;
      }>();
    assert.equal(mappings.length, 2);
    assert.equal(
      mappings.every((mapping) => mapping.reason === "reschedule"),
      true,
    );
    assert.deepEqual(
      new Set(mappings.map((mapping) => mapping.new_task_id)),
      new Set(newTasks.map((task) => task.id)),
    );

    const day = backend.day.get(DATE);
    assert.deepEqual(
      day.tasks.map((task) => [task.id, task.status, task.planVersion]),
      [[done.id, "done", 1]],
    );
    assert.deepEqual(
      backend.day.get(NEXT_DATE).tasks.map((task) => task.id),
      [newTasks[0].id],
    );
    assert.deepEqual(
      backend.day.get("2026-11-27").tasks.map((task) => task.id),
      [newTasks[1].id],
    );
    assert.equal(backend.courses.get(COURSE_ID)?.version, 3);
    assert.equal(
      backend.courses.get(COURSE_ID)?.activePlan?.version,
      2,
    );
  } finally {
    driver.close();
  }
});

test("当天已完成集占用每日集数：3 集改 2 集后当天不再补满", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const firstPreview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 3,
    });
    const firstApply = backend.plans.apply(firstPreview.changeId);
    const ep1 = backend.day
      .get(DATE)
      .tasks.find((task) => task.episodeId === "ep1");
    assert.ok(ep1);
    backend.tasks.complete(ep1.id, ep1.version);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    assert.deepEqual(
      preview.days.map((day) => [
        day.date,
        day.tasks.map((task) => task.episodeId),
      ]),
      [
        [DATE, ["ep2"]],
        [NEXT_DATE, ["ep3", "ep4"]],
        ["2026-11-27", ["ep5"]],
      ],
    );

    const applied = backend.plans.apply(preview.changeId);
    assert.equal(applied.planVersion, 2);
    assert.equal(firstApply.planVersion, 1);

    const today = backend.day.get(DATE);
    assert.deepEqual(
      today.tasks.map((task) => [task.episodeId, task.status]),
      [
        ["ep1", "done"],
        ["ep2", "pending"],
      ],
    );
    assert.equal(today.totals.taskCount, 2);
    assert.equal(today.totals.doneCount, 1);
    assert.equal(
      backend.courses.get(COURSE_ID)?.activePlan?.dailyEpisodes,
      2,
    );
    assert.equal(
      backend.courses.get(COURSE_ID)?.activePlan?.finishDate,
      "2026-11-27",
    );
  } finally {
    driver.close();
  }
});

test("未完成任务从 2 集/天改为 3 集/天，映射完整且每个新任务至多一个来源", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600, 600, 600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const first = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    const firstApplied = backend.plans.apply(first.changeId);
    assert.equal(firstApplied.taskCount, 7);

    const oldTasks = driver
      .prepare(
        `SELECT id FROM tasks
         WHERE plan_id = ? AND status = 'pending' ORDER BY id`,
      )
      .all<{ id: string }>(firstApplied.planId);
    assert.equal(oldTasks.length, 7);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 3,
    });
    assert.equal(preview.isReplan, true);
    assert.equal(preview.basePlanVersion, 1);
    assert.equal(preview.planVersion, 2);
    assert.equal(preview.keptTaskCount, 0);
    assert.equal(preview.supersededTaskCount, 7);
    assert.equal(preview.newTaskCount, 7);
    assert.deepEqual(
      preview.days.map((day) => day.tasks.length),
      [3, 3, 1],
    );

    const applied = backend.plans.apply(preview.changeId);
    assert.equal(applied.planVersion, 2);
    assert.equal(applied.taskCount, 7);
    assert.equal(applied.keptTaskCount, 0);
    assert.equal(applied.supersededTaskCount, 7);

    const oldAfter = driver
      .prepare(
        `SELECT id,status,version FROM tasks
         WHERE plan_id = ? ORDER BY id`,
      )
      .all<{ id: string; status: string; version: number }>(
        firstApplied.planId,
      );
    assert.equal(oldAfter.length, 7);
    assert.equal(
      oldAfter.every(
        (task) => task.status === "superseded" && task.version === 2,
      ),
      true,
    );

    const newTasks = driver
      .prepare(
        `SELECT id FROM tasks WHERE plan_id = ? ORDER BY id`,
      )
      .all<{ id: string }>(applied.planId);
    assert.equal(newTasks.length, 7);
    assert.equal(
      newTasks.every(
        (task) =>
          task.id.startsWith(`tk_${COURSE_ID}_2_`) &&
          task.id !== firstApplied.planId,
      ),
      true,
    );

    const mappings = driver
      .prepare(
        `SELECT old_task_id,new_task_id
         FROM task_supersessions
         ORDER BY new_task_id`,
      )
      .all<{ old_task_id: string; new_task_id: string }>();
    assert.equal(mappings.length, 7);
    assert.deepEqual(
      new Set(mappings.map((mapping) => mapping.new_task_id)),
      new Set(newTasks.map((task) => task.id)),
    );
    assert.deepEqual(
      new Set(mappings.map((mapping) => mapping.old_task_id)),
      new Set(oldTasks.map((task) => task.id)),
    );

    const duplicateSources = driver
      .prepare(
        `SELECT new_task_id, COUNT(*) AS source_count
         FROM task_supersessions
         GROUP BY new_task_id
         HAVING COUNT(*) > 1`,
      )
      .all<{ new_task_id: string; source_count: number }>();
    assert.equal(duplicateSources.length, 0);

    const dangling = driver
      .prepare(
        `SELECT ts.old_task_id,ts.new_task_id
         FROM task_supersessions ts
         LEFT JOIN tasks old_task ON old_task.id = ts.old_task_id
         LEFT JOIN tasks new_task ON new_task.id = ts.new_task_id
         WHERE old_task.id IS NULL OR new_task.id IS NULL`,
      )
      .all<{ old_task_id: string; new_task_id: string }>();
    assert.equal(dangling.length, 0);
  } finally {
    driver.close();
  }
});

test("预览后 complete/skip 使 changeId 失效且 apply 不落库", () => {
  for (const action of ["complete", "skip"] as const) {
    const driver = createTestDb();
    seedCourse(driver, [600, 600, 600]);
    const backend = createBackend(driver, { now: () => new Date(NOW) });

    try {
      const first = backend.plans.preview(COURSE_ID, {
        dailyEpisodes: 2,
      });
      backend.plans.apply(first.changeId);

      const preview = backend.plans.preview(COURSE_ID, {
        dailyEpisodes: 1,
      });
      const pending = backend.day.get(DATE).tasks.find(
        (task) => task.status === "pending",
      );
      assert.ok(pending);
      if (action === "complete") {
        backend.tasks.complete(pending.id, pending.version);
      } else {
        backend.tasks.skip(pending.id, pending.version, "测试跳过");
      }

      const before = {
        plans: driver
          .prepare("SELECT COUNT(*) AS count FROM plans")
          .get<{ count: number }>()?.count,
        tasks: driver
          .prepare("SELECT COUNT(*) AS count FROM tasks")
          .get<{ count: number }>()?.count,
        mappings: driver
          .prepare(
            "SELECT COUNT(*) AS count FROM task_supersessions",
          )
          .get<{ count: number }>()?.count,
        courseVersion: backend.courses.get(COURSE_ID)?.version,
      };

      expectCode(
        () => backend.plans.apply(preview.changeId),
        "PREVIEW_EXPIRED",
      );

      const after = {
        plans: driver
          .prepare("SELECT COUNT(*) AS count FROM plans")
          .get<{ count: number }>()?.count,
        tasks: driver
          .prepare("SELECT COUNT(*) AS count FROM tasks")
          .get<{ count: number }>()?.count,
        mappings: driver
          .prepare(
            "SELECT COUNT(*) AS count FROM task_supersessions",
          )
          .get<{ count: number }>()?.count,
        courseVersion: backend.courses.get(COURSE_ID)?.version,
      };
      assert.deepEqual(after, before);
    } finally {
      driver.close();
    }
  }
});

test("重排后 done 任务整行逐字段不变", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 1200, 1800]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const first = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    backend.plans.apply(first.changeId);
    const doneTask = backend.day.get(DATE).tasks.find(
      (task) => task.episodeId === "ep1",
    );
    assert.ok(doneTask);
    backend.tasks.complete(doneTask.id, doneTask.version);
    const before = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(doneTask.id);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    backend.plans.apply(preview.changeId);

    const after = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(doneTask.id);
    assert.ok(before);
    assert.deepEqual(after, before);
    assert.equal(backend.day.get(DATE).tasks[0].id, doneTask.id);
  } finally {
    driver.close();
  }
});

test("重排归档旧 active，仅保留一个 active，course.version 每次 +1", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const first = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
      speed: 1.5,
      noteFactor: 1.2,
      restWeekdays: [7],
    });
    const firstApplied = backend.plans.apply(first.changeId);
    assert.equal(backend.courses.get(COURSE_ID)?.version, 2);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    const applied = backend.plans.apply(preview.changeId);
    assert.equal(backend.courses.get(COURSE_ID)?.version, 3);

    const plans = driver
      .prepare(
        `SELECT id,version,status FROM plans
         WHERE course_id = ? ORDER BY version`,
      )
      .all<{ id: string; version: number; status: string }>(
        COURSE_ID,
      );
    assert.deepEqual(
      plans.map((plan) => [plan.id, plan.status]),
      [
        [firstApplied.planId, "archived"],
        [applied.planId, "active"],
      ],
    );
    const activeCount = driver
      .prepare(
        `SELECT COUNT(*) AS count FROM plans
         WHERE course_id = ? AND status = 'active'`,
      )
      .get<{ count: number }>(COURSE_ID);
    assert.equal(activeCount?.count, 1);

    const newPlan = driver
      .prepare(
        `SELECT speed_milli,note_milli,rest_weekdays,start_date
         FROM plans WHERE id = ?`,
      )
      .get<{
        speed_milli: number;
        note_milli: number;
        rest_weekdays: string;
        start_date: string;
      }>(applied.planId);
    assert.equal(newPlan?.speed_milli, 1500);
    assert.equal(newPlan?.note_milli, 1200);
    assert.equal(newPlan?.rest_weekdays, "[7]");
    assert.equal(newPlan?.start_date, DATE);
  } finally {
    driver.close();
  }
});

test("重排从今天开始，传入其他 startDate 仅产生 START_DATE_IGNORED", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const first = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    backend.plans.apply(first.changeId);

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
      startDate: "2026-11-28",
    });
    assert.equal(preview.effectiveStartDate, DATE);
    assert.equal(preview.days[0].date, DATE);
    assert.equal(
      preview.warnings.some(
        (warning) => warning.code === "START_DATE_IGNORED",
      ),
      true,
    );

    const applied = backend.plans.apply(preview.changeId);
    const plan = driver
      .prepare("SELECT start_date FROM plans WHERE id = ?")
      .get<{ start_date: string }>(applied.planId);
    assert.equal(plan?.start_date, DATE);
  } finally {
    driver.close();
  }
});

test("重排只对时长缩短并裁剪的任务记录 DURATION_CLIPPED", () => {
  const driver = createTestDb();
  seedCourse(driver, [5400, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    backend.plans.apply(backend.plans.preview(COURSE_ID).changeId);
    driver
      .prepare("UPDATE episodes SET duration_sec = 3000 WHERE id = 'ep1'")
      .run();

    const preview = backend.plans.preview(COURSE_ID);
    assert.ok(
      preview.warnings.some(
        (warning) => warning.code === "TASK_CLIPPED_TO_DURATION",
      ),
    );
    const applied = backend.plans.apply(preview.changeId);
    const mappings = driver
      .prepare(
        `SELECT t.episode_id, t.end_sec, s.reason
         FROM task_supersessions s JOIN tasks t ON t.id = s.new_task_id
         WHERE t.plan_id = ? ORDER BY t.episode_id`,
      )
      .all<{ episode_id: string; end_sec: number; reason: string }>(
        applied.planId,
      );
    assert.deepEqual(
      mappings.map((row) => [row.episode_id, row.end_sec, row.reason]),
      [
        ["ep1", 3000, "DURATION_CLIPPED"],
        ["ep2", 600, "reschedule"],
      ],
    );
  } finally {
    driver.close();
  }
});

test("blocked pending 保留 pending，不 supersede，也不进新计划", () => {
  const driver = createTestDb();
  seedCourse(driver, [600, 600]);
  const backend = createBackend(driver, { now: () => new Date(NOW) });

  try {
    const first = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 2,
    });
    const firstApplied = backend.plans.apply(first.changeId);
    const blockedBefore = driver
      .prepare(
        `SELECT * FROM tasks
         WHERE plan_id = ? AND episode_id = 'ep2'`,
      )
      .get<Record<string, unknown>>(firstApplied.planId);
    assert.ok(blockedBefore);
    driver
      .prepare("UPDATE episodes SET available = 0 WHERE id = 'ep2'")
      .run();

    const preview = backend.plans.preview(COURSE_ID, {
      dailyEpisodes: 1,
    });
    assert.equal(preview.supersededTaskCount, 1);
    assert.equal(preview.blockedTaskCount, 1);
    assert.equal(preview.newTaskCount, 1);
    const applied = backend.plans.apply(preview.changeId);

    const blockedAfter = driver
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get<Record<string, unknown>>(blockedBefore.id);
    assert.deepEqual(blockedAfter, blockedBefore);

    const mapping = driver
      .prepare(
        `SELECT old_task_id,new_task_id FROM task_supersessions
         WHERE old_task_id = ?`,
      )
      .get<{ old_task_id: string; new_task_id: string }>(
        blockedBefore.id,
      );
    assert.equal(mapping, undefined);

    const newTasks = driver
      .prepare(
        `SELECT episode_id FROM tasks WHERE plan_id = ?`,
      )
      .all<{ episode_id: string }>(applied.planId);
    assert.deepEqual(
      newTasks.map((task) => task.episode_id),
      ["ep1"],
    );

    const day = backend.day.get(DATE);
    const blockedTask = day.tasks.find(
      (task) => task.id === blockedBefore.id,
    );
    assert.equal(blockedTask?.status, "pending");
    assert.equal(blockedTask?.blockedReason, "EPISODE_UNAVAILABLE");
    assert.equal(
      day.tasks.some(
        (task) =>
          task.planId === applied.planId &&
          task.episodeId === "ep1" &&
          task.status === "pending",
      ),
      true,
    );
  } finally {
    driver.close();
  }
});

const REFRESH_BVID = "BV1xx411c7mD";
const REFRESH_COURSE_ID = "course_refresh_test";

function jsonResponse(value: unknown): FetchResponseLike {
  return {
    status: 200,
    headers: { "content-type": "application/json" },
    text: async () => JSON.stringify(value),
  };
}

function refreshPayload(
  pages: Array<{ page: number; duration: number; title: string }>,
  options: {
    title?: string;
    ownerName?: string;
  } = {},
) {
  return {
    code: 0,
    message: "0",
    data: {
      bvid: REFRESH_BVID,
      title: options.title ?? "刷新后的课程",
      owner: { name: options.ownerName ?? "新 UP 主" },
      pic: "http://i0.hdslb.com/bfs/archive/refreshed.jpg",
      pages: pages.map((page) => ({
        cid: 9000 + page.page,
        page: page.page,
        part: page.title,
        duration: page.duration,
      })),
    },
  };
}

function seedRefreshCourse(driver: NodeSqliteDriver): void {
  insertCourse(driver, REFRESH_COURSE_ID, {
    title: "旧课程标题",
    sourceType: "video",
    sourceId: REFRESH_BVID,
    sourceUrl: `https://www.bilibili.com/video/${REFRESH_BVID}`,
    coverUrl: "https://i0.hdslb.com/bfs/archive/old.jpg",
    ownerName: "旧 UP 主",
  });
  insertEpisode(driver, "ep_refresh_1", REFRESH_COURSE_ID, {
    ordinal: 1,
    videoKey: `${REFRESH_BVID}:1`,
    title: "第一集",
    durationSec: 100,
    bvid: REFRESH_BVID,
    page: 1,
    available: 1,
    positionSec: 40,
  });
  insertEpisode(driver, "ep_refresh_2", REFRESH_COURSE_ID, {
    ordinal: 2,
    videoKey: `${REFRESH_BVID}:2`,
    title: "第二集",
    durationSec: 200,
    bvid: REFRESH_BVID,
    page: 2,
    available: 0,
  });
  insertEpisode(driver, "ep_refresh_3", REFRESH_COURSE_ID, {
    ordinal: 3,
    videoKey: `${REFRESH_BVID}:3`,
    title: "第三集",
    durationSec: 300,
    bvid: REFRESH_BVID,
    page: 3,
    available: 1,
    excludedFromPlan: 1,
  });
  insertEpisode(driver, "ep_refresh_5", REFRESH_COURSE_ID, {
    ordinal: 4,
    videoKey: `${REFRESH_BVID}:5`,
    title: "旧标题第五集",
    durationSec: 500,
    bvid: REFRESH_BVID,
    page: 5,
    available: 1,
  });
}

function snapshotRefreshState(driver: NodeSqliteDriver) {
  return {
    courses: tableRows(driver, "courses"),
    episodes: tableRows(driver, "episodes"),
    plans: tableRows(driver, "plans"),
    tasks: tableRows(driver, "tasks"),
    watchRecords: tableRows(driver, "watch_records"),
    episodeProgress: tableRows(driver, "episode_progress"),
    taskEvents: tableRows(driver, "task_events"),
  };
}

function seedRefreshPlanTask(driver: NodeSqliteDriver): void {
  insertPlan(driver, "plan_refresh", REFRESH_COURSE_ID, {
    mode: "daily_episodes",
    dailyEpisodes: 2,
  });
  insertTask(
    driver,
    "task_refresh_done",
    REFRESH_COURSE_ID,
    "plan_refresh",
    "ep_refresh_1",
    0,
    100,
    {
      status: "done",
      completedAt: TIMESTAMP,
      completedBy: "position",
    },
  );
  driver
    .prepare(
      `INSERT INTO watch_records
        (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
         source,version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      "wr_task_task_refresh_done",
      REFRESH_COURSE_ID,
      "ep_refresh_1",
      "task_refresh_done",
      DATE,
      0,
      100,
      "task",
      1,
      TIMESTAMP,
      TIMESTAMP,
    );
  driver
    .prepare(
      `INSERT INTO task_events
        (id,task_id,episode_id,type,payload_json,created_at)
       VALUES (?,?,?,?,?,?)`,
    )
    .run(
      "event_refresh_done",
      "task_refresh_done",
      "ep_refresh_1",
      "complete",
      "{}",
      TIMESTAMP,
    );
}

test("刷新预览分类差异、计划警告且零写库", async () => {
  const calls: Array<{ url: string; init?: unknown }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(
      refreshPayload([
        { page: 1, duration: 120, title: "第一集" },
        { page: 2, duration: 200, title: "第二集" },
        { page: 4, duration: 400, title: "第四集" },
        { page: 5, duration: 500, title: "新标题第五集" },
      ]),
    );
  };
  const driver = createTestDb();
  seedRefreshCourse(driver);
  seedRefreshPlanTask(driver);
  const backend = createBackend(driver, {
    fetch: fetchImpl,
    now: () => new Date(NOW),
  });

  try {
    const before = snapshotRefreshState(driver);
    const preview = await backend.courses.refreshPreview(
      REFRESH_COURSE_ID,
      1,
    );
    assert.deepEqual(snapshotRefreshState(driver), before);

    assert.equal(preview.changeId.startsWith("chg_refresh_"), true);
    assert.equal(preview.courseId, REFRESH_COURSE_ID);
    assert.equal(preview.baseVersion, 1);
    assert.equal(preview.courseTitle, "刷新后的课程");
    assert.equal(preview.requiresReschedule, true);
    assert.deepEqual(
      preview.diff.added.map((change) => [
        change.episodeId,
        change.videoKey,
        change.title,
        change.oldDurationSec,
        change.newDurationSec,
      ]),
      [[null, `${REFRESH_BVID}:4`, "第四集", null, 400]],
    );
    assert.deepEqual(
      preview.diff.readded.map((change) => [
        change.episodeId,
        change.oldDurationSec,
        change.newDurationSec,
      ]),
      [["ep_refresh_2", 200, 200]],
    );
    assert.deepEqual(
      preview.diff.removed.map((change) => [
        change.episodeId,
        change.videoKey,
        change.newDurationSec,
      ]),
      [["ep_refresh_3", `${REFRESH_BVID}:3`, null]],
    );
    assert.deepEqual(
      preview.diff.durationChanged.map((change) => [
        change.episodeId,
        change.oldDurationSec,
        change.newDurationSec,
      ]),
      [["ep_refresh_1", 100, 120]],
    );
    assert.deepEqual(
      preview.diff.metadataChanged.map((change) => [
        change.episodeId,
        change.title,
      ]),
      [["ep_refresh_5", "新标题第五集"]],
    );
    assert.deepEqual(preview.diff.courseMetadata, {
      titleChanged: true,
      ownerChanged: true,
      coverChanged: true,
      oldTitle: "旧课程标题",
      newTitle: "刷新后的课程",
      oldOwnerName: "旧 UP 主",
      newOwnerName: "新 UP 主",
      oldCoverUrl: "https://i0.hdslb.com/bfs/archive/old.jpg",
      newCoverUrl: "https://i0.hdslb.com/bfs/archive/refreshed.jpg",
    });
    assert.equal(
      preview.warnings.some(
        (warning) => warning.code === "PLAN_STALE",
      ),
      true,
    );
    assert.equal(
      preview.warnings.some(
        (warning) => warning.code === "NEW_EPISODES_UNSCHEDULED",
      ),
      true,
    );
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      `https://api.bilibili.com/x/web-interface/view?bvid=${REFRESH_BVID}`,
    );
  } finally {
    driver.close();
  }
});

test("刷新 apply 只更新课程/集元数据、更新 ordinal 且任务计划历史不动", async () => {
  const fetchImpl: FetchLike = async () =>
    jsonResponse(
      refreshPayload([
        { page: 1, duration: 120, title: "第一集" },
        { page: 2, duration: 200, title: "第二集" },
        { page: 4, duration: 400, title: "第四集" },
        { page: 5, duration: 500, title: "新标题第五集" },
      ]),
    );
  const driver = createTestDb();
  seedRefreshCourse(driver);
  seedRefreshPlanTask(driver);
  const backend = createBackend(driver, {
    fetch: fetchImpl,
    now: () => new Date(NOW),
  });

  try {
    const preview = await backend.courses.refreshPreview(
      REFRESH_COURSE_ID,
      1,
    );
    const immutableBefore = {
      plans: tableRows(driver, "plans"),
      tasks: tableRows(driver, "tasks"),
      watchRecords: tableRows(driver, "watch_records"),
      episodeProgress: tableRows(driver, "episode_progress"),
      taskEvents: tableRows(driver, "task_events"),
    };
    const applied = backend.courses.refreshApply(preview.changeId, 1);

    assert.equal(applied.courseId, REFRESH_COURSE_ID);
    assert.equal(applied.courseVersion, 2);
    assert.equal(applied.planStale, true);
    assert.equal(applied.requiresReschedule, true);
    assert.deepEqual(applied.applied, preview.diff);
    assert.deepEqual(applied.warnings, preview.warnings);

    const course = backend.courses.get(REFRESH_COURSE_ID);
    assert.ok(course);
    assert.equal(course.title, "刷新后的课程");
    assert.equal(course.ownerName, "新 UP 主");
    assert.equal(
      course.coverUrl,
      "https://i0.hdslb.com/bfs/archive/refreshed.jpg",
    );
    assert.equal(course.version, 2);
    assert.equal(course.planStale, true);
    assert.equal(course.plannableCount, 4);
    assert.equal(course.episodeCount, 5);

    const byId = new Map(
      course.episodes.map((episode) => [episode.id, episode]),
    );
    assert.equal(byId.get("ep_refresh_1")?.durationSec, 120);
    assert.equal(byId.get("ep_refresh_1")?.available, true);
    assert.equal(byId.get("ep_refresh_2")?.available, true);
    assert.equal(byId.get("ep_refresh_5")?.title, "新标题第五集");

    const removed = byId.get("ep_refresh_3");
    assert.ok(removed);
    assert.equal(removed.available, false);
    assert.equal(removed.excludedFromPlan, true);
    assert.equal(removed.ordinal, 3);

    const added = byId.get(`ep_${REFRESH_BVID}_4`);
    assert.ok(added);
    assert.equal(added.videoKey, `${REFRESH_BVID}:4`);
    assert.equal(added.ordinal, 4);
    assert.equal(added.durationSec, 400);
    assert.equal(added.available, true);
    assert.equal(added.excludedFromPlan, false);
    assert.deepEqual(
      course.episodes.map((episode) => episode.id),
      [
        "ep_refresh_1",
        "ep_refresh_2",
        "ep_refresh_3",
        `ep_${REFRESH_BVID}_4`,
        "ep_refresh_5",
      ],
    );
    assert.equal(byId.get("ep_refresh_5")?.ordinal, 5);

    assert.deepEqual(
      {
        plans: tableRows(driver, "plans"),
        tasks: tableRows(driver, "tasks"),
        watchRecords: tableRows(driver, "watch_records"),
        episodeProgress: tableRows(driver, "episode_progress"),
        taskEvents: tableRows(driver, "task_events"),
      },
      immutableBefore,
    );

    const planStale = driver
      .prepare("SELECT plan_stale FROM courses WHERE id = ?")
      .get<{ plan_stale: number }>(REFRESH_COURSE_ID);
    assert.equal(planStale?.plan_stale, 1);

    const refreshedAgain = await backend.courses.refreshPreview(
      REFRESH_COURSE_ID,
      2,
    );
    assert.deepEqual(refreshedAgain.diff, {
      added: [],
      readded: [],
      removed: [],
      durationChanged: [],
      metadataChanged: [],
      courseMetadata: null,
    });
    assert.equal(refreshedAgain.requiresReschedule, false);

    const immutableAfterApply = {
      plans: tableRows(driver, "plans"),
      tasks: tableRows(driver, "tasks"),
      watchRecords: tableRows(driver, "watch_records"),
      episodeProgress: tableRows(driver, "episode_progress"),
      taskEvents: tableRows(driver, "task_events"),
    };
    expectCode(
      () => backend.courses.refreshApply(preview.changeId, 1),
      "PREVIEW_EXPIRED",
    );
    assert.deepEqual(immutableAfterApply, immutableBefore);
  } finally {
    driver.close();
  }
});

test("刷新 title-only 不置 stale，无 active plan 的结构变化也不置 stale", async () => {
  {
    const driver = createTestDb();
    seedRefreshCourse(driver);
    seedRefreshPlanTask(driver);
    driver
      .prepare("UPDATE episodes SET available = 1 WHERE id = 'ep_refresh_2'")
      .run();
    const backend = createBackend(driver, {
      fetch: async () =>
        jsonResponse(
          refreshPayload([
            { page: 1, duration: 100, title: "第一集（新标题）" },
            { page: 2, duration: 200, title: "第二集" },
            { page: 3, duration: 300, title: "第三集" },
            { page: 5, duration: 500, title: "旧标题第五集" },
          ]),
        ),
      now: () => new Date(NOW),
    });
    try {
      const preview = await backend.courses.refreshPreview(
        REFRESH_COURSE_ID,
        1,
      );
      assert.equal(preview.requiresReschedule, false);
      assert.deepEqual(
        preview.diff.metadataChanged.map((change) => change.episodeId),
        ["ep_refresh_1"],
      );
      assert.equal(
        preview.warnings.some(
          (warning) => warning.code === "PLAN_STALE",
        ),
        false,
      );
      const applied = backend.courses.refreshApply(preview.changeId, 1);
      assert.equal(applied.planStale, false);
      assert.equal(applied.requiresReschedule, false);
      assert.equal(applied.courseVersion, 2);
      assert.equal(
        backend.courses.get(REFRESH_COURSE_ID)?.episodes.find(
          (episode) => episode.id === "ep_refresh_1",
        )?.title,
        "第一集（新标题）",
      );
      assert.equal(
        driver
          .prepare("SELECT plan_stale FROM courses WHERE id = ?")
          .get<{ plan_stale: number }>(REFRESH_COURSE_ID)?.plan_stale,
        0,
      );
    } finally {
      driver.close();
    }
  }

  {
    const driver = createTestDb();
    seedRefreshCourse(driver);
    const backend = createBackend(driver, {
      fetch: async () =>
        jsonResponse(
          refreshPayload([
            { page: 1, duration: 100, title: "第一集" },
            { page: 2, duration: 200, title: "第二集" },
            { page: 3, duration: 300, title: "第三集" },
            { page: 4, duration: 400, title: "第四集" },
            { page: 5, duration: 500, title: "旧标题第五集" },
          ]),
        ),
      now: () => new Date(NOW),
    });
    try {
      const preview = await backend.courses.refreshPreview(
        REFRESH_COURSE_ID,
        1,
      );
      assert.equal(preview.requiresReschedule, true);
      assert.equal(
        preview.warnings.some(
          (warning) => warning.code === "PLAN_STALE",
        ),
        false,
      );
      assert.equal(
        preview.warnings.some(
          (warning) => warning.code === "NEW_EPISODES_UNSCHEDULED",
        ),
        false,
      );
      const applied = backend.courses.refreshApply(preview.changeId, 1);
      assert.equal(applied.planStale, false);
    } finally {
      driver.close();
    }
  }
});

test("刷新仅课程资料变化可见、不置 stale 且任务历史不动", async () => {
  const driver = createTestDb();
  seedRefreshCourse(driver);
  seedRefreshPlanTask(driver);
  driver
    .prepare("UPDATE episodes SET available = 1 WHERE id = 'ep_refresh_2'")
    .run();
  const backend = createBackend(driver, {
    fetch: async () =>
      jsonResponse(
        refreshPayload(
          [
            { page: 1, duration: 100, title: "第一集" },
            { page: 2, duration: 200, title: "第二集" },
            { page: 3, duration: 300, title: "第三集" },
            { page: 5, duration: 500, title: "旧标题第五集" },
          ],
          { title: "新课程名", ownerName: "新 UP 主" },
        ),
      ),
    now: () => new Date(NOW),
  });

  try {
    const immutableBefore = {
      plans: tableRows(driver, "plans"),
      tasks: tableRows(driver, "tasks"),
      watchRecords: tableRows(driver, "watch_records"),
      episodeProgress: tableRows(driver, "episode_progress"),
      taskEvents: tableRows(driver, "task_events"),
    };
    const preview = await backend.courses.refreshPreview(
      REFRESH_COURSE_ID,
      1,
    );
    assert.equal(preview.requiresReschedule, false);
    assert.deepEqual(
      {
        added: preview.diff.added,
        readded: preview.diff.readded,
        removed: preview.diff.removed,
        durationChanged: preview.diff.durationChanged,
        metadataChanged: preview.diff.metadataChanged,
      },
      {
        added: [],
        readded: [],
        removed: [],
        durationChanged: [],
        metadataChanged: [],
      },
    );
    assert.equal(preview.diff.courseMetadata?.titleChanged, true);
    assert.equal(preview.diff.courseMetadata?.ownerChanged, true);
    assert.equal(preview.diff.courseMetadata?.coverChanged, true);
    assert.equal(
      preview.warnings.some((warning) => warning.code === "PLAN_STALE"),
      false,
    );

    const applied = backend.courses.refreshApply(preview.changeId, 1);
    assert.equal(applied.planStale, false);
    assert.equal(applied.requiresReschedule, false);
    const course = backend.courses.get(REFRESH_COURSE_ID);
    assert.equal(course?.title, "新课程名");
    assert.equal(course?.ownerName, "新 UP 主");
    assert.deepEqual(
      {
        plans: tableRows(driver, "plans"),
        tasks: tableRows(driver, "tasks"),
        watchRecords: tableRows(driver, "watch_records"),
        episodeProgress: tableRows(driver, "episode_progress"),
        taskEvents: tableRows(driver, "task_events"),
      },
      immutableBefore,
    );
  } finally {
    driver.close();
  }
});

test("刷新版本冲突、令牌过期与 video-only 边界", async () => {
  {
    let calls = 0;
    const driver = createTestDb();
    seedRefreshCourse(driver);
    const backend = createBackend(driver, {
      fetch: async () => {
        calls += 1;
        return jsonResponse(
          refreshPayload([{ page: 1, duration: 100, title: "第一集" }]),
        );
      },
      now: () => new Date(NOW),
    });
    try {
      await expectRejectCode(
        backend.courses.refreshPreview(REFRESH_COURSE_ID, 2),
        "VERSION_CONFLICT",
      );
      assert.equal(calls, 0);

      const preview = await backend.courses.refreshPreview(
        REFRESH_COURSE_ID,
        1,
      );
      driver
        .prepare("UPDATE courses SET version = version + 1 WHERE id = ?")
        .run(REFRESH_COURSE_ID);
      const episodesBefore = tableRows(driver, "episodes");
      expectCode(
        () => backend.courses.refreshApply(preview.changeId, 1),
        "VERSION_CONFLICT",
      );
      assert.deepEqual(tableRows(driver, "episodes"), episodesBefore);
      expectCode(
        () => backend.courses.refreshApply(preview.changeId, 1),
        "PREVIEW_EXPIRED",
      );
    } finally {
      driver.close();
    }
  }

  {
    const driver = createTestDb();
    seedRefreshCourse(driver);
    let current = new Date(NOW);
    const backend = createBackend(driver, {
      fetch: async () =>
        jsonResponse(
          refreshPayload([
            { page: 1, duration: 120, title: "第一集" },
          ]),
        ),
      now: () => new Date(current),
    });
    try {
      const preview = await backend.courses.refreshPreview(
        REFRESH_COURSE_ID,
        1,
      );
      const before = snapshotRefreshState(driver);
      current = new Date(NOW.getTime() + 11 * 60 * 1000);
      expectCode(
        () => backend.courses.refreshApply(preview.changeId, 1),
        "PREVIEW_EXPIRED",
      );
      assert.deepEqual(snapshotRefreshState(driver), before);

      const crossDay = await backend.courses.refreshPreview(
        REFRESH_COURSE_ID,
        1,
      );
      current = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
      expectCode(
        () => backend.courses.refreshApply(crossDay.changeId, 1),
        "PREVIEW_EXPIRED",
      );
    } finally {
      driver.close();
    }
  }

  {
    const driver = createTestDb();
    seedRefreshCourse(driver);
    const backend = createBackend(driver, {
      fetch: async () =>
        jsonResponse(
          refreshPayload([
            { page: 1, duration: 120, title: "第一集" },
          ]),
        ),
      now: () => new Date(NOW),
    });
    try {
      const preview = await backend.courses.refreshPreview(
        REFRESH_COURSE_ID,
        1,
      );
      const episodesBefore = tableRows(driver, "episodes");
      backend.courses.remove(REFRESH_COURSE_ID, 1);
      expectCode(
        () => backend.courses.refreshApply(preview.changeId, 1),
        "VERSION_CONFLICT",
      );
      assert.deepEqual(tableRows(driver, "episodes"), episodesBefore);
    } finally {
      driver.close();
    }
  }

  {
    let calls = 0;
    const driver = createTestDb();
    insertCourse(driver, "manual_course", { title: "手动课程" });
    insertEpisode(driver, "manual_ep", "manual_course", {
      ordinal: 1,
      title: "手动集",
      durationSec: 600,
    });
    const backend = createBackend(driver, {
      fetch: async () => {
        calls += 1;
        return jsonResponse(refreshPayload([]));
      },
      now: () => new Date(NOW),
    });
    try {
      await expectRejectCode(
        backend.courses.refreshPreview("manual_course", 1),
        "UNSUPPORTED_SOURCE",
      );
      assert.equal(calls, 0);
    } finally {
      driver.close();
    }
  }
});

test("课程软删除成功、二次删除失败且任务进度历史保留", () => {
  const driver = createTestDb();
  const courseId = "course_delete_test";
  insertCourse(driver, courseId, { title: "待删除课程" });
  insertEpisode(driver, "delete_ep", courseId, {
    ordinal: 1,
    title: "第一集",
    durationSec: 600,
    positionSec: 120,
  });
  insertPlan(driver, "delete_plan", courseId, {
    mode: "daily_episodes",
    dailyEpisodes: 1,
  });
  insertTask(
    driver,
    "delete_task",
    courseId,
    "delete_plan",
    "delete_ep",
    0,
    600,
    {
      status: "done",
      completedAt: TIMESTAMP,
      completedBy: "position",
    },
  );
  driver
    .prepare(
      `INSERT INTO watch_records
        (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
         source,version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      "wr_task_delete_task",
      courseId,
      "delete_ep",
      "delete_task",
      DATE,
      0,
      600,
      "task",
      1,
      TIMESTAMP,
      TIMESTAMP,
    );
  driver
    .prepare(
      `INSERT INTO task_events
        (id,task_id,episode_id,type,payload_json,created_at)
       VALUES (?,?,?,?,?,?)`,
    )
    .run(
      "delete_event",
      "delete_task",
      "delete_ep",
      "complete",
      "{}",
      TIMESTAMP,
    );

  const backend = createBackend(driver, {
    now: () => new Date(NOW),
  });
  try {
    const result = backend.courses.remove(courseId, 1);
    assert.deepEqual(result, { deleted: true });
    assert.equal(backend.courses.get(courseId), null);
    assert.equal(
      backend.courses.list().some((course) => course.id === courseId),
      false,
    );
    assert.deepEqual(backend.day.get(DATE).tasks, []);
    assert.deepEqual(
      backend.history.get(DATE, DATE).days[0].entries,
      [],
    );

    const row = driver
      .prepare(
        "SELECT version,deleted_at,updated_at FROM courses WHERE id = ?",
      )
      .get<{
        version: number;
        deleted_at: string;
        updated_at: string;
      }>(courseId);
    assert.ok(row);
    assert.equal(row.version, 2);
    assert.equal(row.deleted_at, NOW.toISOString());
    assert.equal(row.updated_at, NOW.toISOString());

    assert.equal(tableRows(driver, "tasks").length, 1);
    assert.equal(tableRows(driver, "episode_progress").length, 1);
    assert.equal(tableRows(driver, "watch_records").length, 1);
    assert.equal(tableRows(driver, "task_events").length, 1);

    expectCode(
      () => backend.courses.remove(courseId, 1),
      "COURSE_NOT_FOUND",
    );
    expectCode(
      () => backend.courses.remove("missing_course", 1),
      "COURSE_NOT_FOUND",
    );
  } finally {
    driver.close();
  }
});

test("课程删除版本冲突零写入", () => {
  const driver = createTestDb();
  insertCourse(driver, "course_delete_conflict");
  const backend = createBackend(driver, {
    now: () => new Date(NOW),
  });
  try {
    expectCode(
      () => backend.courses.remove("course_delete_conflict", 2),
      "VERSION_CONFLICT",
    );
    const row = driver
      .prepare(
        "SELECT version,deleted_at FROM courses WHERE id = ?",
      )
      .get<{ version: number; deleted_at: string | null }>(
        "course_delete_conflict",
      );
    assert.equal(row?.version, 1);
    assert.equal(row?.deleted_at, null);
    assert.equal(
      backend.courses.get("course_delete_conflict")?.version,
      1,
    );
  } finally {
    driver.close();
  }
});

test("隐藏课程不出现在 list，listHidden 按隐藏时间倒序返回", () => {
  const driver = createTestDb();
  insertCourse(driver, "active_course", { title: "仍在学习的课程" });
  insertCourse(driver, "hidden_b", {
    title: "较新隐藏课程",
    deletedAt: TIMESTAMP,
  });
  insertCourse(driver, "hidden_a", {
    title: "同时间隐藏课程",
    deletedAt: TIMESTAMP,
  });
  insertCourse(driver, "hidden_old", {
    title: "较早隐藏课程",
    deletedAt: "2026-11-23T00:00:00+08:00",
  });
  insertEpisode(driver, "hidden_b_ep", "hidden_b", {
    durationSec: 600,
  });
  const backend = createBackend(driver, {
    now: () => new Date(NOW),
  });

  try {
    assert.deepEqual(
      backend.courses.list().map((course) => course.id),
      ["active_course"],
    );
    assert.equal(backend.courses.get("hidden_b"), null);

    const hidden = backend.courses.listHidden();
    assert.deepEqual(
      hidden.map((course) => [course.id, course.hiddenAt]),
      [
        ["hidden_a", TIMESTAMP],
        ["hidden_b", TIMESTAMP],
        ["hidden_old", "2026-11-23T00:00:00+08:00"],
      ],
    );
    const hiddenB = hidden.find((course) => course.id === "hidden_b");
    assert.ok(hiddenB);
    assert.equal(hiddenB.title, "较新隐藏课程");
    assert.equal(hiddenB.episodeCount, 1);
    assert.equal(hiddenB.version, 1);
    assert.deepEqual(hiddenB.activePlan, null);
  } finally {
    driver.close();
  }
});

test("restore 拒绝版本冲突、非隐藏课程与无效输入且零写入", () => {
  const driver = createTestDb();
  const hiddenCourseId = "course_restore_conflict";
  insertCourse(driver, hiddenCourseId, {
    title: "隐藏待恢复课程",
    version: 4,
    deletedAt: TIMESTAMP,
  });
  insertEpisode(driver, "restore_conflict_ep", hiddenCourseId, {
    durationSec: 600,
  });
  insertPlan(driver, "restore_conflict_plan", hiddenCourseId, {
    mode: "daily_episodes",
    dailyEpisodes: 1,
  });
  insertTask(
    driver,
    "restore_conflict_task",
    hiddenCourseId,
    "restore_conflict_plan",
    "restore_conflict_ep",
    0,
    600,
  );
  insertCourse(driver, "active_restore_course");
  const backend = createBackend(driver, {
    now: () => new Date(NOW),
  });

  function snapshot(): Record<string, Record<string, unknown>[]> {
    return {
      courses: tableRows(driver, "courses"),
      plans: tableRows(driver, "plans"),
      tasks: tableRows(driver, "tasks"),
      watchRecords: tableRows(driver, "watch_records"),
      episodeProgress: tableRows(driver, "episode_progress"),
      taskEvents: tableRows(driver, "task_events"),
    };
  }

  try {
    const before = snapshot();
    expectCode(
      () => backend.courses.restore(hiddenCourseId, 3),
      "VERSION_CONFLICT",
    );
    expectCode(
      () => backend.courses.restore("active_restore_course", 1),
      "COURSE_NOT_FOUND",
    );
    expectCode(
      () => backend.courses.restore("missing_restore_course", 1),
      "COURSE_NOT_FOUND",
    );
    expectCode(
      () => backend.courses.restore("", 4),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => backend.courses.restore(hiddenCourseId, 0),
      "VALIDATION_FAILED",
    );
    assert.deepEqual(snapshot(), before);
  } finally {
    driver.close();
  }
});

test("restore 事务恢复课程、递增版本并保留任务计划历史", () => {
  const driver = createTestDb();
  const courseId = "course_restore_success";
  const planId = "restore_success_plan";
  const episodeId = "restore_success_ep";
  const taskId = "restore_success_task";
  insertCourse(driver, courseId, {
    title: "可恢复课程",
    deletedAt: "2026-11-24T00:00:00+08:00",
  });
  insertEpisode(driver, episodeId, courseId, {
    title: "可恢复分集",
    durationSec: 600,
    positionSec: 120,
  });
  insertPlan(driver, planId, courseId, {
    mode: "daily_episodes",
    dailyEpisodes: 1,
    restWeekdays: [7],
    skipDates: [NEXT_DATE],
  });
  insertTask(driver, taskId, courseId, planId, episodeId, 0, 600, {
    status: "done",
    completedAt: TIMESTAMP,
    completedBy: "position",
  });
  driver
    .prepare(
      `INSERT INTO watch_records
        (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
         source,version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      "wr_restore_success",
      courseId,
      episodeId,
      taskId,
      DATE,
      0,
      600,
      "task",
      1,
      TIMESTAMP,
      TIMESTAMP,
    );
  driver
    .prepare(
      `INSERT INTO task_events
        (id,task_id,episode_id,type,payload_json,created_at)
       VALUES (?,?,?,?,?,?)`,
    )
    .run(
      "restore_success_event",
      taskId,
      episodeId,
      "complete",
      "{}",
      TIMESTAMP,
    );
  const backend = createBackend(driver, {
    now: () => new Date(NOW),
  });

  try {
    const immutableBefore = {
      plans: tableRows(driver, "plans"),
      tasks: tableRows(driver, "tasks"),
      watchRecords: tableRows(driver, "watch_records"),
      episodeProgress: tableRows(driver, "episode_progress"),
      taskEvents: tableRows(driver, "task_events"),
    };
    assert.equal(
      backend.courses.listHidden().some((course) => course.id === courseId),
      true,
    );

    const result = backend.courses.restore(courseId, 1);
    assert.equal(result.restored, true);
    assert.equal(result.course.id, courseId);
    assert.equal(result.course.version, 2);
    assert.equal(result.course.episodes.length, 1);
    assert.equal(result.course.episodes[0].id, episodeId);
    assert.equal(result.course.activePlan?.restWeekdays.join(","), "7");
    assert.equal(result.course.activePlan?.skipDates[0], NEXT_DATE);

    assert.equal(
      backend.courses.listHidden().some((course) => course.id === courseId),
      false,
    );
    assert.equal(
      backend.courses.list().some((course) => course.id === courseId),
      true,
    );
    assert.equal(backend.courses.get(courseId)?.version, 2);
    const row = driver
      .prepare(
        "SELECT version,deleted_at,updated_at FROM courses WHERE id = ?",
      )
      .get<{
        version: number;
        deleted_at: string | null;
        updated_at: string;
      }>(courseId);
    assert.equal(row?.version, 2);
    assert.equal(row?.deleted_at, null);
    assert.equal(row?.updated_at, NOW.toISOString());
    assert.deepEqual(
      {
        plans: tableRows(driver, "plans"),
        tasks: tableRows(driver, "tasks"),
        watchRecords: tableRows(driver, "watch_records"),
        episodeProgress: tableRows(driver, "episode_progress"),
        taskEvents: tableRows(driver, "task_events"),
      },
      immutableBefore,
    );
  } finally {
    driver.close();
  }
});

test("activePlan 暴露课程专属休息规则且损坏 JSON 安全回退", () => {
  const driver = createTestDb();
  insertCourse(driver, "workday_rule_course");
  insertPlan(driver, "workday_rule_plan", "workday_rule_course", {
    mode: "daily_episodes",
    dailyEpisodes: 2,
    restWeekdays: [2, 5],
    skipDates: ["2026-12-01", "2026-12-15"],
  });
  insertCourse(driver, "broken_rule_course");
  insertPlan(driver, "broken_rule_plan", "broken_rule_course", {
    mode: "daily_episodes",
    dailyEpisodes: 1,
  });
  driver
    .prepare(
      `UPDATE plans
       SET rest_weekdays = ?, skip_dates = ?
       WHERE id = ?`,
    )
    .run("not-json", '{"broken":true}', "broken_rule_plan");
  const backend = createBackend(driver, {
    now: () => new Date(NOW),
  });

  try {
    const courses = backend.courses.list();
    const ruleCourse = courses.find(
      (course) => course.id === "workday_rule_course",
    );
    const brokenCourse = courses.find(
      (course) => course.id === "broken_rule_course",
    );
    assert.ok(ruleCourse?.activePlan);
    assert.equal(ruleCourse.activePlan.id, "workday_rule_plan");
    assert.equal(ruleCourse.activePlan.version, 1);
    assert.equal(ruleCourse.activePlan.mode, "daily_episodes");
    assert.equal(ruleCourse.activePlan.dailyEpisodes, 2);
    assert.equal(ruleCourse.activePlan.startDate, DATE);
    assert.equal(ruleCourse.activePlan.finishDate, DATE);
    assert.deepEqual(ruleCourse.activePlan.restWeekdays, [2, 5]);
    assert.deepEqual(ruleCourse.activePlan.skipDates, [
      "2026-12-01",
      "2026-12-15",
    ]);
    assert.ok(brokenCourse?.activePlan);
    assert.deepEqual(brokenCourse.activePlan.restWeekdays, []);
    assert.deepEqual(brokenCourse.activePlan.skipDates, []);
  } finally {
    driver.close();
  }
});

test("隐藏课程重复导入提示前往课程库恢复", async () => {
  const bvid = "BV1xx411c7mD";
  const courseId = `c_video_${bvid}`;
  const driver = createTestDb();
  insertCourse(driver, courseId, {
    title: "已隐藏视频课程",
    sourceType: "video",
    sourceId: bvid,
    sourceUrl: `https://www.bilibili.com/video/${bvid}`,
    deletedAt: TIMESTAMP,
  });
  let calls = 0;
  const backend = createBackend(driver, {
    now: () => new Date(NOW),
    fetch: async () => {
      calls += 1;
      throw new Error("隐藏课程重复导入不应请求网络");
    },
  });

  try {
    await assert.rejects(
      backend.courses.importVideo({
        url: `https://www.bilibili.com/video/${bvid}`,
      }),
      (error: unknown) => {
        assert.equal(error instanceof BackendError, true);
        assert.equal((error as BackendError).code, "COURSE_NOT_FOUND");
        assert.equal(
          (error as BackendError).message,
          "该课程已隐藏，请前往课程库恢复",
        );
        assert.doesNotMatch(
          (error as BackendError).message,
          /暂不支持/,
        );
        return true;
      },
    );
    assert.equal(calls, 0);
    assert.equal(backend.courses.get(courseId), null);
    assert.equal(
      backend.courses.listHidden().some((course) => course.id === courseId),
      true,
    );
  } finally {
    driver.close();
  }
});

test("分钟计划的跨日积压即使今天无任务也可发现，普通读取不重排", () => {
  const driver = createTestDb();
  try {
    seedCourse(driver, [600]);
    const backend = createBackend(driver, { now: () => NOW });
    const plan = backend.plans.preview(COURSE_ID, {
      mode: "daily_minutes", dailyMinutes: 30,
    });
    backend.plans.apply(plan.changeId);
    const day = backend.day.get(NEXT_DATE);
    assert.deepEqual(day.tasks, []);
    assert.deepEqual(day.overdueCourseIds, [COURSE_ID]);
    assert.equal(backend.day.get(DATE).tasks.length, 1);
  } finally { driver.close(); }
});
