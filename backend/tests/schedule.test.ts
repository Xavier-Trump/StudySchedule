import test from "node:test";
import assert from "node:assert/strict";
import { BackendError } from "../src/errors.ts";
import { createBackend } from "../src/index.ts";
import { createScheduleService } from "../src/services/schedule.ts";
import { updateSettings } from "../src/services/settings.ts";
import {
  DATE,
  NEXT_DATE,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
  type TaskOptions,
} from "./helpers.ts";

const NOW = new Date("2026-11-25T04:00:00.000Z");
const TIMESTAMP = NOW.toISOString();
const THIRD_DATE = "2026-11-27";
const FOURTH_DATE = "2026-11-28";
const SUNDAY = "2026-11-29";

type TestDriver = ReturnType<typeof createTestDb>;

interface FixtureOptions {
  courseId: string;
  planId: string;
  dailyEpisodes: number;
  episodeCount: number;
  dates: string[];
  restWeekdays?: number[];
  skipDates?: string[];
  planMode?: "daily_episodes" | "daily_minutes";
}

function createFixture(
  driver: TestDriver,
  options: FixtureOptions,
): void {
  insertCourse(driver, options.courseId, {
    title: `排期课程 ${options.courseId}`,
  });
  for (let index = 1; index <= options.episodeCount; index += 1) {
    insertEpisode(driver, `e${index}`, options.courseId, {
      ordinal: index,
      durationSec: 600,
    });
  }
  insertPlan(driver, options.planId, options.courseId, {
    mode: options.planMode ?? "daily_episodes",
    dailyEpisodes:
      options.planMode === "daily_minutes"
        ? null
        : options.dailyEpisodes,
    dailyMinutes:
      options.planMode === "daily_minutes" ? 90 : null,
    restWeekdays: options.restWeekdays ?? [],
    skipDates: options.skipDates ?? [],
  });
  for (let index = 1; index <= options.episodeCount; index += 1) {
    insertTask(
      driver,
      `t${index}`,
      options.courseId,
      options.planId,
      `e${index}`,
      0,
      600,
      {
        scheduledDate:
          options.dates[index - 1] ??
          options.dates[options.dates.length - 1],
      },
    );
  }
}

function insertExtraTask(
  driver: TestDriver,
  taskId: string,
  courseId: string,
  planId: string,
  episodeId: string,
  options: TaskOptions = {},
  startSec = 0,
): void {
  insertTask(
    driver,
    taskId,
    courseId,
    planId,
    episodeId,
    startSec,
    startSec + 600,
    options,
  );
}

function episodesOn(
  driver: TestDriver,
  courseId: string,
  date: string,
  status = "pending",
): string[] {
  return driver
    .prepare(
      `SELECT t.episode_id AS episode_id
       FROM tasks t
       JOIN episodes e ON e.id = t.episode_id
       WHERE t.course_id = ?
         AND t.scheduled_date = ?
         AND t.status = ?
       ORDER BY e.ordinal, t.start_sec, t.id`,
    )
    .all<{ episode_id: string }>(courseId, date, status)
    .map((row) => row.episode_id);
}

function allTaskRows(
  driver: TestDriver,
  courseId: string,
): Record<string, unknown>[] {
  return driver
    .prepare(
      `SELECT *
       FROM tasks
       WHERE course_id = ?
       ORDER BY id`,
    )
    .all<Record<string, unknown>>(courseId);
}

function eventRows(
  driver: TestDriver,
): Record<string, unknown>[] {
  return driver
    .prepare("SELECT * FROM task_events ORDER BY id")
    .all<Record<string, unknown>>();
}

function courseRow(
  driver: TestDriver,
  courseId: string,
): Record<string, unknown> | undefined {
  return driver
    .prepare("SELECT * FROM courses WHERE id = ?")
    .get<Record<string, unknown>>(courseId);
}

function planRow(
  driver: TestDriver,
  planId: string,
): Record<string, unknown> | undefined {
  return driver
    .prepare("SELECT * FROM plans WHERE id = ?")
    .get<Record<string, unknown>>(planId);
}

function expectCode(
  fn: () => unknown,
  code: string,
  reason?: string,
): BackendError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.equal(caught instanceof BackendError, true);
  const backendError = caught as BackendError;
  assert.equal(backendError.code, code);
  if (reason !== undefined) {
    assert.equal(backendError.details.reason, reason);
  }
  return backendError;
}

test("加餐重铺队列、保持计划基准并冻结 done 行", () => {
  const driver = createTestDb();
  const courseId = "extra_course";
  const planId = "extra_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 6,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE, THIRD_DATE, THIRD_DATE],
    });
    insertEpisode(driver, "e_done", courseId, {
      ordinal: 7,
      durationSec: 600,
    });
    insertExtraTask(
      driver,
      "t_done",
      courseId,
      planId,
      "e_done",
      {
        plannedDate: "2026-11-20",
        scheduledDate: "2026-11-20",
        status: "done",
        completedAt: "2026-11-20T12:00:00.000Z",
        completedBy: "manual",
        completedPositionSec: 600,
        version: 7,
      },
    );

    const doneBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = 't_done'")
      .get<Record<string, unknown>>();
    const taskRowsBefore = allTaskRows(driver, courseId);
    const service = createScheduleService(driver, () => new Date(NOW));

    const preview = service.previewExtra(courseId, 1);
    assert.equal(preview.kind, "extra");
    assert.equal(preview.courseVersion, 1);
    assert.equal(preview.basePlanId, planId);
    assert.equal(preview.previewDate, DATE);
    assert.equal(preview.targetDate, DATE);
    assert.equal(preview.sourceDate, null);
    assert.equal(preview.count, 1);
    assert.equal(preview.movedTaskId, null);
    assert.equal(preview.firstDayCapacity, 3);
    assert.deepEqual(
      preview.days.map((day) => [
        day.date,
        day.episodeIds,
        day.episodeCount,
        day.doneEpisodeCount,
        day.overBy,
      ]),
      [
        [DATE, ["e1", "e2", "e3"], 3, 0, 1],
        [NEXT_DATE, ["e4", "e5"], 2, 0, 0],
        [THIRD_DATE, ["e6"], 1, 0, 0],
      ],
    );
    assert.equal(preview.finishDate, THIRD_DATE);
    assert.equal(
      preview.warnings.some(
        (warning) => warning.code === "DAILY_EPISODE_OVERLOAD",
      ),
      true,
    );

    const applied = service.apply(preview.changeId, 1);
    assert.equal(applied.kind, "extra");
    assert.equal(applied.courseVersion, 2);
    assert.equal(applied.planId, planId);
    assert.equal(applied.affectedTaskCount, preview.changedTaskIds.length);
    assert.deepEqual(applied.changedTaskIds, preview.changedTaskIds);
    assert.deepEqual(applied.days, preview.days);

    assert.deepEqual(episodesOn(driver, courseId, DATE), [
      "e1",
      "e2",
      "e3",
    ]);
    assert.deepEqual(episodesOn(driver, courseId, NEXT_DATE), [
      "e4",
      "e5",
    ]);
    assert.deepEqual(episodesOn(driver, courseId, THIRD_DATE), ["e6"]);

    const plan = planRow(driver, planId);
    assert.equal(plan?.daily_episodes, 2);
    assert.equal(plan?.version, 1);
    assert.equal(courseRow(driver, courseId)?.version, 2);
    assert.equal(courseRow(driver, courseId)?.updated_at, TIMESTAMP);

    const taskRowsAfter = allTaskRows(driver, courseId);
    assert.equal(taskRowsAfter.length, taskRowsBefore.length);
    assert.deepEqual(
      taskRowsAfter.map((row) => row.id),
      taskRowsBefore.map((row) => row.id),
    );
    const beforeById = new Map(
      taskRowsBefore.map((row) => [row.id, row]),
    );
    for (const row of taskRowsAfter) {
      const before = beforeById.get(row.id)!;
      assert.equal(row.start_sec, before.start_sec);
      assert.equal(row.end_sec, before.end_sec);
      assert.equal(row.planned_date, before.planned_date);
      assert.equal(row.planned_minutes, before.planned_minutes);
      assert.equal(row.status, before.status);
    }
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks WHERE id = 't_done'")
        .get<Record<string, unknown>>(),
      doneBefore,
    );
  } finally {
    driver.close();
  }
});

test("加餐拒绝非法参数、pending 不足、非 daily 模式和重复 pending", () => {
  const driver = createTestDb();
  const courseId = "extra_errors";
  const planId = "extra_errors_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 1,
      dates: [DATE],
    });
    const service = createScheduleService(driver, () => new Date(NOW));

    for (const invalid of [0, 51, 1.5, Number.NaN]) {
      expectCode(
        () => service.previewExtra(courseId, invalid),
        "VALIDATION_FAILED",
      );
    }
    expectCode(
      () =>
        (
          service.previewExtra as unknown as (
            id: string,
            count: string,
          ) => unknown
        )(courseId, "1"),
      "VALIDATION_FAILED",
    );
    expectCode(
      () => service.previewExtra(courseId, 2),
      "VALIDATION_FAILED",
      "INSUFFICIENT_PENDING",
    );

    insertEpisode(driver, "e_second_pending", courseId, {
      ordinal: 2,
      durationSec: 1200,
    });
    driver
      .prepare("UPDATE episodes SET duration_sec = 1200 WHERE id = 'e1'")
      .run();
    insertExtraTask(
      driver,
      "t_second_pending",
      courseId,
      planId,
      "e1",
      {},
      600,
    );
    expectCode(
      () => service.previewExtra(courseId, 1),
      "INVALID_TASK_STATE",
    );

    const minutesCourse = "extra_minutes_course";
    insertCourse(driver, minutesCourse);
    insertEpisode(driver, "m1", minutesCourse, {
      ordinal: 1,
      durationSec: 600,
    });
    insertPlan(driver, "minutes_plan", minutesCourse, {
      mode: "daily_minutes",
      dailyMinutes: 90,
    });
    insertTask(
      driver,
      "mt1",
      minutesCourse,
      "minutes_plan",
      "m1",
      0,
      600,
      { scheduledDate: DATE },
    );
    expectCode(
      () => service.previewExtra(minutesCourse, 1),
      "UNSUPPORTED_MODE",
    );
  } finally {
    driver.close();
  }
});

test("黄金拖拽：d 从第 2 天移到第 1 天，后续按每日 3 集重铺", () => {
  const driver = createTestDb();
  const courseId = "move_golden";
  const planId = "move_golden_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 3,
      episodeCount: 7,
      dates: [
        DATE,
        DATE,
        DATE,
        NEXT_DATE,
        NEXT_DATE,
        NEXT_DATE,
        THIRD_DATE,
      ],
    });
    const service = createScheduleService(driver, () => new Date(NOW));

    const preview = service.previewMove("t4", DATE);
    assert.equal(preview.kind, "move");
    assert.equal(preview.sourceDate, NEXT_DATE);
    assert.equal(preview.targetDate, DATE);
    assert.equal(preview.firstDayCapacity, 4);
    assert.equal(preview.movedTaskId, "t4");
    assert.equal(preview.count, null);
    assert.deepEqual(
      preview.days
        .filter((day) => day.date === DATE || day.date === NEXT_DATE)
        .map((day) => [day.date, day.episodeIds, day.overBy]),
      [
        [DATE, ["e1", "e2", "e3", "e4"], 1],
        [NEXT_DATE, ["e5", "e6", "e7"], 0],
      ],
    );
    assert.equal(preview.finishDate, NEXT_DATE);

    const applied = service.apply(preview.changeId, 1);
    assert.equal(applied.courseVersion, 2);
    assert.equal(applied.planId, planId);
    assert.equal(applied.affectedTaskCount, 2);
    assert.deepEqual(applied.changedTaskIds, ["t4", "t7"]);
    assert.deepEqual(episodesOn(driver, courseId, DATE), [
      "e1",
      "e2",
      "e3",
      "e4",
    ]);
    assert.deepEqual(episodesOn(driver, courseId, NEXT_DATE), [
      "e5",
      "e6",
      "e7",
    ]);

    const allRows = allTaskRows(driver, courseId);
    assert.equal(allRows.length, 7);
    assert.equal(new Set(allRows.map((row) => row.episode_id)).size, 7);
    assert.equal(planRow(driver, planId)?.daily_episodes, 3);
    assert.equal(planRow(driver, planId)?.version, 1);
    assert.equal(courseRow(driver, courseId)?.version, 2);
  } finally {
    driver.close();
  }
});

test("加餐和目标日 done 集正确扣减当日额度", () => {
  const driver = createTestDb();
  const courseId = "extra_done_quota";
  const planId = "extra_done_quota_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 5,
      dates: [DATE, NEXT_DATE, NEXT_DATE, THIRD_DATE, THIRD_DATE],
    });
    insertEpisode(driver, "e_done_today", courseId, {
      ordinal: 10,
      durationSec: 600,
    });
    insertExtraTask(
      driver,
      "t_done_today",
      courseId,
      planId,
      "e_done_today",
      {
        scheduledDate: DATE,
        status: "done",
        completedAt: "2026-11-25T03:00:00.000Z",
        completedBy: "manual",
      },
    );
    const service = createScheduleService(driver, () => new Date(NOW));

    const preview = service.previewExtra(courseId, 1);
    assert.equal(preview.firstDayCapacity, 2);
    const today = preview.days.find((day) => day.date === DATE)!;
    assert.equal(today.episodeCount, 2);
    assert.equal(today.doneEpisodeCount, 1);
    assert.equal(today.overBy, 1);
    assert.deepEqual(today.episodeIds, ["e1", "e2"]);
    assert.equal(
      preview.warnings.some(
        (warning) =>
          warning.code === "DAILY_EPISODE_OVERLOAD" &&
          warning.details?.date === DATE &&
          warning.details?.plannedEpisodes === 3 &&
          warning.details?.budgetEpisodes === 2,
      ),
      true,
    );

    service.apply(preview.changeId, 1);
    assert.deepEqual(episodesOn(driver, courseId, DATE), ["e1", "e2"]);
    assert.deepEqual(episodesOn(driver, courseId, NEXT_DATE), [
      "e3",
      "e4",
    ]);
    assert.deepEqual(episodesOn(driver, courseId, THIRD_DATE), ["e5"]);
  } finally {
    driver.close();
  }
});

test("加餐重铺跳过 restWeekdays 与 skipDates", () => {
  const driver = createTestDb();
  const courseId = "extra_skip_days";
  const planId = "extra_skip_days_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 5,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE, THIRD_DATE],
      restWeekdays: [4],
      skipDates: [THIRD_DATE],
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const preview = service.previewExtra(courseId, 1);
    assert.deepEqual(
      preview.days.map((day) => [day.date, day.episodeIds]),
      [
        [DATE, ["e1", "e2", "e3"]],
        [FOURTH_DATE, ["e4", "e5"]],
      ],
    );
    assert.equal(preview.finishDate, FOURTH_DATE);

    service.apply(preview.changeId, 1);
    assert.deepEqual(episodesOn(driver, courseId, DATE), [
      "e1",
      "e2",
      "e3",
    ]);
    assert.deepEqual(episodesOn(driver, courseId, FOURTH_DATE), [
      "e4",
      "e5",
    ]);
    assert.deepEqual(episodesOn(driver, courseId, NEXT_DATE), []);
    assert.deepEqual(episodesOn(driver, courseId, THIRD_DATE), []);
  } finally {
    driver.close();
  }
});

test("今天休息时保留 targetDate 为今天并暴露 firstWorkday 警告", () => {
  const driver = createTestDb();
  const courseId = "extra_rest_today";
  const planId = "extra_rest_today_plan";
  const restToday = new Date("2026-11-26T04:00:00.000Z");
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 3,
      dates: [DATE, NEXT_DATE, NEXT_DATE],
      restWeekdays: [4],
    });
    const service = createScheduleService(driver, () => new Date(restToday));
    const preview = service.previewExtra(courseId, 1);
    assert.equal(preview.targetDate, NEXT_DATE);
    assert.equal(preview.firstWorkday, THIRD_DATE);
    assert.equal(preview.firstDayCapacity, 3);
    assert.equal(
      preview.warnings.some(
        (warning) => warning.code === "EXTRA_TARGET_MOVED_TO_WORKDAY",
      ),
      true,
    );
    assert.deepEqual(
      preview.days.find((day) => day.date === NEXT_DATE)?.episodeIds,
      [],
    );
    assert.deepEqual(
      preview.days.find((day) => day.date === THIRD_DATE)?.episodeIds,
      ["e1", "e2", "e3"],
    );

    const applied = service.apply(preview.changeId, 1);
    assert.equal(applied.firstWorkday, THIRD_DATE);
    assert.deepEqual(episodesOn(driver, courseId, NEXT_DATE), []);
    assert.deepEqual(episodesOn(driver, courseId, THIRD_DATE), [
      "e1",
      "e2",
      "e3",
    ]);
  } finally {
    driver.close();
  }
});

test("拖拽重铺后续日期时扣除后续日 done 集额度", () => {
  const driver = createTestDb();
  const courseId = "move_done_quota";
  const planId = "move_done_quota_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 3,
      episodeCount: 7,
      dates: [
        DATE,
        DATE,
        DATE,
        NEXT_DATE,
        NEXT_DATE,
        NEXT_DATE,
        THIRD_DATE,
      ],
    });
    insertEpisode(driver, "e_done_next", courseId, {
      ordinal: 10,
      durationSec: 600,
    });
    insertExtraTask(
      driver,
      "t_done_next",
      courseId,
      planId,
      "e_done_next",
      {
        scheduledDate: NEXT_DATE,
        status: "done",
        completedAt: "2026-11-26T03:00:00.000Z",
        completedBy: "manual",
      },
    );
    const service = createScheduleService(driver, () => new Date(NOW));

    // Move e7 from day 3 to day 1. The reflow starts after day 1 at day 2,
    // where one done episode leaves only two pending slots.
    const preview = service.previewMove("t7", DATE);
    const dayOne = preview.days.find((day) => day.date === DATE)!;
    const dayTwo = preview.days.find((day) => day.date === NEXT_DATE)!;
    assert.deepEqual(dayOne.episodeIds, ["e1", "e2", "e3", "e7"]);
    assert.deepEqual(dayTwo.episodeIds, ["e4", "e5"]);
    assert.equal(dayTwo.doneEpisodeCount, 1);

    service.apply(preview.changeId, 1);
    assert.deepEqual(episodesOn(driver, courseId, NEXT_DATE), [
      "e4",
      "e5",
    ]);
    assert.deepEqual(episodesOn(driver, courseId, THIRD_DATE), [
      "e6",
    ]);
  } finally {
    driver.close();
  }
});

test("拖到休息日、skipDate、过去日期或原日期均拒绝且零写入", () => {
  const driver = createTestDb();
  const courseId = "move_invalid";
  const planId = "move_invalid_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 3,
      dates: [DATE, NEXT_DATE, THIRD_DATE],
      restWeekdays: [7],
      skipDates: [NEXT_DATE],
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const tasksBefore = allTaskRows(driver, courseId);
    const courseBefore = courseRow(driver, courseId);

    expectCode(
      () => service.previewMove("t1", SUNDAY),
      "VALIDATION_FAILED",
      "MOVE_TO_NON_WORKDAY",
    );
    expectCode(
      () => service.previewMove("t1", NEXT_DATE),
      "VALIDATION_FAILED",
      "MOVE_TO_NON_WORKDAY",
    );
    expectCode(
      () => service.previewMove("t1", "2026-11-24"),
      "VALIDATION_FAILED",
      "MOVE_TO_PAST",
    );
    expectCode(
      () => service.previewMove("t1", DATE),
      "VALIDATION_FAILED",
      "NO_CHANGE",
    );

    assert.deepEqual(allTaskRows(driver, courseId), tasksBefore);
    assert.deepEqual(courseRow(driver, courseId), courseBefore);
    assert.deepEqual(eventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("拖拽只改 pending 日期/version/updated_at，其余任务整行冻结", () => {
  const driver = createTestDb();
  const courseId = "move_frozen";
  const planId = "move_frozen_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 4,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE],
    });
    insertEpisode(driver, "e_done", courseId, {
      ordinal: 10,
      durationSec: 900,
    });
    insertExtraTask(
      driver,
      "t_done_terminal",
      courseId,
      planId,
      "e_done",
      {
        plannedDate: "2026-11-20",
        scheduledDate: "2026-11-20",
        status: "done",
        completedAt: "2026-11-20T04:00:00.000Z",
        completedBy: "position",
        completedPositionSec: 900,
        version: 4,
      },
    );
    insertEpisode(driver, "e_skipped", courseId, {
      ordinal: 11,
      durationSec: 600,
    });
    insertExtraTask(
      driver,
      "t_skipped_terminal",
      courseId,
      planId,
      "e_skipped",
      {
        plannedDate: "2026-11-21",
        scheduledDate: "2026-11-21",
        status: "skipped",
        skipReason: "已掌握",
        version: 9,
      },
    );

    const before = allTaskRows(driver, courseId);
    const terminalBefore = before.filter(
      (row) => row.status !== "pending",
    );
    const service = createScheduleService(driver, () => new Date(NOW));
    const preview = service.previewMove("t4", DATE);
    service.apply(preview.changeId, 1);
    const after = allTaskRows(driver, courseId);
    const afterById = new Map(after.map((row) => [row.id, row]));
    const beforeById = new Map(before.map((row) => [row.id, row]));

    for (const terminal of terminalBefore) {
      assert.deepEqual(afterById.get(String(terminal.id)), terminal);
    }

    const allowedChanges = new Set([
      "scheduled_date",
      "version",
      "updated_at",
    ]);
    for (const row of after) {
      const prior = beforeById.get(row.id)!;
      for (const key of Object.keys(row)) {
        if (row.status === "pending" && allowedChanges.has(key)) continue;
        assert.deepEqual(
          row[key],
          prior[key],
          `${String(row.id)}.${key} should not change`,
        );
      }
    }
    assert.equal(afterById.get("t4")?.scheduled_date, DATE);
    assert.equal(afterById.get("t4")?.version, 2);
    assert.equal(afterById.get("t4")?.updated_at, TIMESTAMP);
    for (const untouchedId of ["t1", "t2", "t3"]) {
      assert.deepEqual(
        afterById.get(untouchedId),
        beforeById.get(untouchedId),
      );
    }
    assert.deepEqual(
      eventRows(driver).map((row) => row.task_id),
      ["t4"],
    );
  } finally {
    driver.close();
  }
});

test("移到较晚日期时源日保留空位并返回 SOURCE_DAY_UNDERFILLED 警告", () => {
  const driver = createTestDb();
  const courseId = "move_later";
  const planId = "move_later_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 3,
      episodeCount: 7,
      dates: [
        DATE,
        DATE,
        DATE,
        NEXT_DATE,
        NEXT_DATE,
        NEXT_DATE,
        THIRD_DATE,
      ],
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const preview = service.previewMove("t1", THIRD_DATE);
    assert.equal(preview.sourceDate, DATE);
    assert.deepEqual(episodesOn(driver, courseId, DATE), [
      "e1",
      "e2",
      "e3",
    ]);
    assert.deepEqual(
      preview.days.find((day) => day.date === DATE)?.episodeIds,
      ["e2", "e3"],
    );
    assert.deepEqual(
      preview.days.find((day) => day.date === THIRD_DATE)?.episodeIds,
      ["e7", "e1"],
    );
    const warning = preview.warnings.find(
      (item) => item.code === "SOURCE_DAY_UNDERFILLED",
    );
    assert.ok(warning);
    assert.equal(warning.details?.remainingEpisodeCount, 2);
    assert.equal(warning.details?.capacity, 3);

    service.apply(preview.changeId, 1);
    assert.deepEqual(episodesOn(driver, courseId, DATE), ["e2", "e3"]);
    assert.deepEqual(episodesOn(driver, courseId, THIRD_DATE), [
      "e1",
      "e7",
    ]);
  } finally {
    driver.close();
  }
});

test("旧 courseVersion 返回 VERSION_CONFLICT，任务变化使预览 PREVIEW_EXPIRED", () => {
  const staleDriver = createTestDb();
  const staleCourse = "stale_course";
  const stalePlan = "stale_plan";
  try {
    createFixture(staleDriver, {
      courseId: staleCourse,
      planId: stalePlan,
      dailyEpisodes: 2,
      episodeCount: 5,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE, THIRD_DATE],
    });
    const service = createScheduleService(
      staleDriver,
      () => new Date(NOW),
    );
    const preview = service.previewExtra(staleCourse, 1);
    staleDriver
      .prepare(
        "UPDATE courses SET version = version + 1 WHERE id = ?",
      )
      .run(staleCourse);
    const tasksBeforeApply = allTaskRows(staleDriver, staleCourse);
    const courseBeforeApply = courseRow(staleDriver, staleCourse);
    expectCode(
      () => service.apply(preview.changeId, 1),
      "VERSION_CONFLICT",
    );
    assert.deepEqual(allTaskRows(staleDriver, staleCourse), tasksBeforeApply);
    assert.deepEqual(courseRow(staleDriver, staleCourse), courseBeforeApply);
    assert.deepEqual(eventRows(staleDriver), []);
    expectCode(
      () => service.apply(preview.changeId, 1),
      "PREVIEW_EXPIRED",
    );
  } finally {
    staleDriver.close();
  }

  const changedDriver = createTestDb();
  const changedCourse = "changed_course";
  const changedPlan = "changed_plan";
  try {
    createFixture(changedDriver, {
      courseId: changedCourse,
      planId: changedPlan,
      dailyEpisodes: 2,
      episodeCount: 5,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE, THIRD_DATE],
    });
    const service = createScheduleService(
      changedDriver,
      () => new Date(NOW),
    );
    const preview = service.previewExtra(changedCourse, 1);
    changedDriver
      .prepare(
        `UPDATE tasks
         SET scheduled_date = ?, version = version + 1, updated_at = ?
         WHERE id = 't3'`,
      )
      .run(FOURTH_DATE, "2026-11-25T05:00:00.000Z");
    const tasksBeforeApply = allTaskRows(changedDriver, changedCourse);
    expectCode(
      () => service.apply(preview.changeId, 1),
      "PREVIEW_EXPIRED",
    );
    assert.deepEqual(
      allTaskRows(changedDriver, changedCourse),
      tasksBeforeApply,
    );
    assert.equal(courseRow(changedDriver, changedCourse)?.version, 1);
    assert.deepEqual(eventRows(changedDriver), []);
  } finally {
    changedDriver.close();
  }
});

test("任一任务条件更新失败时 VERSION_CONFLICT 并回滚整次 apply", () => {
  const driver = createTestDb();
  const courseId = "rollback_course";
  const planId = "rollback_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 5,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE, THIRD_DATE],
    });
    const tasksBefore = allTaskRows(driver, courseId);
    const service = createScheduleService(driver, () => new Date(NOW));
    const preview = service.previewExtra(courseId, 1);
    driver.exec(`
      CREATE TRIGGER block_second_task
      BEFORE UPDATE ON tasks
      WHEN OLD.id = 't3'
      BEGIN
        SELECT RAISE(IGNORE);
      END;
    `);

    expectCode(
      () => service.apply(preview.changeId, 1),
      "VERSION_CONFLICT",
    );
    assert.deepEqual(allTaskRows(driver, courseId), tasksBefore);
    assert.equal(courseRow(driver, courseId)?.version, 1);
    assert.deepEqual(eventRows(driver), []);

    driver.exec("DROP TRIGGER block_second_task");
    const retryPreview = service.previewExtra(courseId, 1);
    const applied = service.apply(retryPreview.changeId, 1);
    assert.ok(applied.affectedTaskCount > 0);
    assert.equal(courseRow(driver, courseId)?.version, 2);
  } finally {
    driver.close();
  }
});

test("apply 只为实际改期的 pending 写 task_events，payload 完整", () => {
  const driver = createTestDb();
  const courseId = "events_course";
  const planId = "events_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 3,
      episodeCount: 7,
      dates: [
        DATE,
        DATE,
        DATE,
        NEXT_DATE,
        NEXT_DATE,
        NEXT_DATE,
        THIRD_DATE,
      ],
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const preview = service.previewMove("t4", DATE);
    const applied = service.apply(preview.changeId, 1);
    const events = eventRows(driver);
    assert.equal(events.length, applied.changedTaskIds.length);
    assert.equal(events.length, 2);
    assert.deepEqual(applied.changedTaskIds, ["t4", "t7"]);

    const byTask = new Map(
      events.map((event) => [String(event.task_id), event]),
    );
    for (const taskId of applied.changedTaskIds) {
      const event = byTask.get(taskId)!;
      assert.ok(event);
      assert.equal(event.type, "move");
      const payload = JSON.parse(String(event.payload_json)) as Record<
        string,
        unknown
      >;
      assert.equal(payload.courseId, courseId);
      assert.equal(payload.planId, planId);
      assert.equal(payload.taskId, taskId);
      assert.equal(payload.action, "move");
      assert.equal(payload.targetDate, DATE);
      assert.equal(typeof payload.oldScheduledDate, "string");
      assert.equal(typeof payload.newScheduledDate, "string");
      assert.equal(
        event.id,
        `evt_${taskId}_move_${Number(event.id!.toString().split("_").at(-1))}`,
      );
    }
    const movedEvent = byTask.get("t4")!;
    const movedPayload = JSON.parse(
      String(movedEvent.payload_json),
    ) as Record<string, unknown>;
    assert.equal(movedPayload.oldScheduledDate, NEXT_DATE);
    assert.equal(movedPayload.newScheduledDate, DATE);
  } finally {
    driver.close();
  }
});

test("重复 apply 与过期预览均返回 PREVIEW_EXPIRED", () => {
  const driver = createTestDb();
  const courseId = "preview_once";
  const planId = "preview_once_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 4,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE],
    });
    let clock = new Date(NOW);
    const service = createScheduleService(driver, () => new Date(clock));

    const preview = service.previewExtra(courseId, 1);
    service.apply(preview.changeId, 1);
    expectCode(
      () => service.apply(preview.changeId, 2),
      "PREVIEW_EXPIRED",
    );

    const expiring = service.previewExtra(courseId, 1);
    clock = new Date(NOW.getTime() + 10 * 60 * 1000);
    expectCode(
      () => service.apply(expiring.changeId, 2),
      "PREVIEW_EXPIRED",
    );
    const tasksAfterFailures = allTaskRows(driver, courseId);
    assert.equal(
      tasksAfterFailures.filter(
        (row) =>
          row.status === "pending" &&
          row.scheduled_date === FOURTH_DATE,
      ).length,
      0,
    );
    assert.equal(courseRow(driver, courseId)?.version, 2);
  } finally {
    driver.close();
  }
});

test("有可顺延逾期任务时 previewMove 返回 CATCH_UP_REQUIRED 且零写库", () => {
  const driver = createTestDb();
  const courseId = "move_catchup_required";
  const planId = "move_catchup_required_plan";
  try {
    insertCourse(driver, courseId);
    for (let index = 1; index <= 3; index += 1) {
      insertEpisode(driver, `e${index}`, courseId, {
        ordinal: index,
        durationSec: 600,
      });
    }
    insertPlan(driver, planId, courseId, {
      mode: "daily_episodes",
      dailyEpisodes: 2,
    });
    insertTask(driver, "t_overdue", courseId, planId, "e1", 0, 600, {
      scheduledDate: "2026-11-24",
    });
    insertTask(driver, "t_target", courseId, planId, "e2", 0, 600, {
      scheduledDate: DATE,
    });
    insertTask(driver, "t_third", courseId, planId, "e3", 0, 600, {
      scheduledDate: NEXT_DATE,
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const tasksBefore = allTaskRows(driver, courseId);
    const plansBefore = driver
      .prepare("SELECT * FROM plans ORDER BY id")
      .all<Record<string, unknown>>();
    const courseBefore = courseRow(driver, courseId);

    const error = expectCode(
      () => service.previewMove("t_target", NEXT_DATE),
      "VALIDATION_FAILED",
      "CATCH_UP_REQUIRED",
    );
    assert.equal(error.details.courseId, courseId);
    assert.equal(error.details.planId, planId);
    assert.equal(error.details.today, DATE);
    expectCode(
      () => service.previewMove("t_target", DATE),
      "VALIDATION_FAILED",
      "CATCH_UP_REQUIRED",
    );
    expectCode(
      () => service.previewMove("t_target", "2026-11-24"),
      "VALIDATION_FAILED",
      "CATCH_UP_REQUIRED",
    );

    assert.deepEqual(allTaskRows(driver, courseId), tasksBefore);
    assert.deepEqual(
      driver
        .prepare("SELECT * FROM plans ORDER BY id")
        .all<Record<string, unknown>>(),
      plansBefore,
    );
    assert.deepEqual(courseRow(driver, courseId), courseBefore);
    assert.deepEqual(eventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("blocked 的逾期任务不触发 CATCH_UP_REQUIRED", () => {
  const driver = createTestDb();
  const courseId = "move_blocked_overdue";
  const planId = "move_blocked_overdue_plan";
  try {
    insertCourse(driver, courseId);
    insertEpisode(driver, "e_blocked", courseId, {
      ordinal: 1,
      durationSec: 600,
      available: 0,
    });
    insertEpisode(driver, "e1", courseId, {
      ordinal: 2,
      durationSec: 600,
    });
    insertPlan(driver, planId, courseId, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(driver, "t_blocked", courseId, planId, "e_blocked", 0, 600, {
      scheduledDate: "2026-11-24",
    });
    insertTask(driver, "t1", courseId, planId, "e1", 0, 600, {
      scheduledDate: DATE,
    });
    const blockedBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = 't_blocked'")
      .get<Record<string, unknown>>();
    const service = createScheduleService(driver, () => new Date(NOW));

    const preview = service.previewMove("t1", NEXT_DATE);
    assert.equal(preview.sourceDate, DATE);
    assert.deepEqual(preview.changedTaskIds, ["t1"]);
    service.apply(preview.changeId, 1);

    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks WHERE id = 't_blocked'")
        .get<Record<string, unknown>>(),
      blockedBefore,
    );
    assert.deepEqual(
      eventRows(driver).map((row) => row.task_id),
      ["t1"],
    );
  } finally {
    driver.close();
  }
});

test("无逾期时 move 预览与应用保持目标桶和 sourceDate 语义", () => {
  const driver = createTestDb();
  const courseId = "move_no_overdue";
  const planId = "move_no_overdue_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 4,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE],
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const preview = service.previewMove("t4", DATE);

    assert.equal(preview.sourceDate, NEXT_DATE);
    assert.equal(preview.targetDate, DATE);
    assert.equal(preview.firstDayCapacity, 3);
    assert.deepEqual(preview.changedTaskIds, ["t4"]);
    assert.deepEqual(
      preview.days.find((day) => day.date === DATE)?.episodeIds,
      ["e1", "e2", "e4"],
    );
    assert.deepEqual(
      preview.days.find((day) => day.date === NEXT_DATE)?.episodeIds,
      ["e3"],
    );

    const applied = service.apply(preview.changeId, 1);
    assert.equal(applied.affectedTaskCount, 1);
    assert.deepEqual(applied.changedTaskIds, ["t4"]);
    assert.deepEqual(episodesOn(driver, courseId, DATE), ["e1", "e2", "e4"]);
    assert.deepEqual(episodesOn(driver, courseId, NEXT_DATE), ["e3"]);
  } finally {
    driver.close();
  }
});

test("空 changedTaskIds 的加餐 apply 不写任务/事件且不递增课程版本", () => {
  const driver = createTestDb();
  const courseId = "extra_noop";
  const planId = "extra_noop_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 2,
      dates: [DATE, DATE],
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const tasksBefore = allTaskRows(driver, courseId);
    const courseBefore = courseRow(driver, courseId);

    const preview = service.previewExtra(courseId, 1);
    assert.deepEqual(preview.changedTaskIds, []);
    assert.equal(preview.firstDayCapacity, 3);

    const applied = service.apply(preview.changeId, 1);
    assert.equal(applied.courseVersion, 1);
    assert.equal(applied.affectedTaskCount, 0);
    assert.deepEqual(applied.changedTaskIds, []);
    assert.deepEqual(allTaskRows(driver, courseId), tasksBefore);
    assert.deepEqual(courseRow(driver, courseId), courseBefore);
    assert.deepEqual(eventRows(driver), []);
  } finally {
    driver.close();
  }
});

test("blocked pending 不参与 move 重排、不占容量且不改写", () => {
  const driver = createTestDb();
  const courseId = "move_blocked";
  const planId = "move_blocked_plan";
  try {
    insertCourse(driver, courseId);
    for (let index = 1; index <= 4; index += 1) {
      insertEpisode(driver, `e${index}`, courseId, {
        ordinal: index,
        durationSec: 600,
      });
    }
    insertEpisode(driver, "e_blocked", courseId, {
      ordinal: 5,
      durationSec: 600,
      available: 0,
    });
    insertPlan(driver, planId, courseId, {
      mode: "daily_episodes",
      dailyEpisodes: 2,
    });
    insertTask(driver, "t1", courseId, planId, "e1", 0, 600, {
      scheduledDate: DATE,
    });
    insertTask(driver, "t2", courseId, planId, "e2", 0, 600, {
      scheduledDate: DATE,
    });
    insertTask(driver, "t3", courseId, planId, "e3", 0, 600, {
      scheduledDate: NEXT_DATE,
    });
    insertTask(driver, "t4", courseId, planId, "e4", 0, 600, {
      scheduledDate: NEXT_DATE,
    });
    insertTask(driver, "t_blocked", courseId, planId, "e_blocked", 0, 600, {
      scheduledDate: DATE,
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const before = new Map(
      allTaskRows(driver, courseId).map((row) => [row.id, row]),
    );

    const preview = service.previewMove("t3", DATE);
    assert.deepEqual(preview.changedTaskIds, ["t3"]);
    assert.equal(preview.firstDayCapacity, 3);
    assert.deepEqual(
      preview.days.find((day) => day.date === DATE)?.episodeIds,
      ["e1", "e2", "e3", "e_blocked"],
    );

    service.apply(preview.changeId, 1);
    const after = new Map(
      allTaskRows(driver, courseId).map((row) => [row.id, row]),
    );
    for (const untouchedId of ["t1", "t2", "t4", "t_blocked"]) {
      assert.deepEqual(after.get(untouchedId), before.get(untouchedId));
    }
    assert.equal(after.get("t3")?.scheduled_date, DATE);
    assert.equal(after.get("t3")?.version, 2);
    assert.deepEqual(
      eventRows(driver).map((row) => row.task_id),
      ["t3"],
    );
  } finally {
    driver.close();
  }
});

test("blocked 与 movable 同集时只对可移动任务做重复校验", () => {
  const driver = createTestDb();
  const courseId = "blocked_duplicate_course";
  const planId = "blocked_duplicate_plan";
  try {
    insertCourse(driver, courseId);
    insertEpisode(driver, "e1", courseId, {
      ordinal: 1,
      durationSec: 300,
    });
    insertEpisode(driver, "e2", courseId, {
      ordinal: 2,
      durationSec: 600,
    });
    insertPlan(driver, planId, courseId, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(driver, "t_movable", courseId, planId, "e1", 0, 600, {
      scheduledDate: DATE,
    });
    insertTask(driver, "t_blocked", courseId, planId, "e1", 300, 600, {
      scheduledDate: DATE,
    });
    insertTask(driver, "t2", courseId, planId, "e2", 0, 600, {
      scheduledDate: NEXT_DATE,
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const blockedBefore = driver
      .prepare("SELECT * FROM tasks WHERE id = 't_blocked'")
      .get<Record<string, unknown>>();

    const preview = service.previewExtra(courseId, 1);
    assert.deepEqual(preview.changedTaskIds, ["t2"]);
    service.apply(preview.changeId, 1);

    assert.deepEqual(
      driver
        .prepare("SELECT * FROM tasks WHERE id = 't_blocked'")
        .get<Record<string, unknown>>(),
      blockedBefore,
    );
  } finally {
    driver.close();
  }
});

test("blocked pending 不参与加餐重排、不占容量且不改写", () => {
  const driver = createTestDb();
  const courseId = "extra_blocked";
  const planId = "extra_blocked_plan";
  try {
    insertCourse(driver, courseId);
    insertEpisode(driver, "e1", courseId, {
      ordinal: 1,
      durationSec: 600,
    });
    insertEpisode(driver, "e2", courseId, {
      ordinal: 2,
      durationSec: 600,
    });
    insertEpisode(driver, "e_blocked", courseId, {
      ordinal: 3,
      durationSec: 600,
      available: 0,
    });
    insertPlan(driver, planId, courseId, {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(driver, "t1", courseId, planId, "e1", 0, 600, {
      scheduledDate: DATE,
    });
    insertTask(driver, "t2", courseId, planId, "e2", 0, 600, {
      scheduledDate: NEXT_DATE,
    });
    insertTask(driver, "t_blocked", courseId, planId, "e_blocked", 0, 600, {
      scheduledDate: DATE,
    });
    const service = createScheduleService(driver, () => new Date(NOW));
    const before = new Map(
      allTaskRows(driver, courseId).map((row) => [row.id, row]),
    );

    expectCode(
      () => service.previewExtra(courseId, 3),
      "VALIDATION_FAILED",
      "INSUFFICIENT_PENDING",
    );
    const preview = service.previewExtra(courseId, 1);
    assert.equal(preview.firstDayCapacity, 2);
    assert.deepEqual(preview.changedTaskIds, ["t2"]);
    assert.deepEqual(
      preview.days.find((day) => day.date === DATE)?.episodeIds,
      ["e1", "e_blocked", "e2"],
    );

    service.apply(preview.changeId, 1);
    const after = new Map(
      allTaskRows(driver, courseId).map((row) => [row.id, row]),
    );
    for (const untouchedId of ["t1", "t_blocked"]) {
      assert.deepEqual(after.get(untouchedId), before.get(untouchedId));
    }
    assert.equal(after.get("t2")?.scheduled_date, DATE);
    assert.equal(after.get("t2")?.version, 2);
    assert.deepEqual(
      eventRows(driver).map((row) => row.task_id),
      ["t2"],
    );
  } finally {
    driver.close();
  }
});

test("preview 后 catch-up 改期，旧 changeId apply 返回 PREVIEW_EXPIRED 且无 move 写入", () => {
  const driver = createTestDb();
  const courseId = "preview_catchup_expired";
  const planId = "preview_catchup_expired_plan";
  try {
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 5,
      dates: [DATE, DATE, NEXT_DATE, NEXT_DATE, THIRD_DATE],
    });
    const backend = createBackend(driver, { now: () => new Date(NOW) });
    const preview = backend.schedule.previewMove("t4", DATE);
    assert.equal(preview.sourceDate, NEXT_DATE);

    driver
      .prepare(
        `UPDATE tasks
         SET scheduled_date = ?, version = version + 1, updated_at = ?
         WHERE id = 't1'`,
      )
      .run("2026-11-24", "2026-11-25T05:00:00.000Z");
    const catchUp = backend.tasks.catchUpOverdue();
    assert.equal(catchUp.movedTaskCount > 0, true);
    const tasksAfterCatchUp = allTaskRows(driver, courseId);
    const eventsAfterCatchUp = eventRows(driver);
    assert.equal(
      eventsAfterCatchUp.filter((event) => event.type === "move").length,
      0,
    );

    expectCode(
      () => backend.schedule.apply(preview.changeId, 1),
      "PREVIEW_EXPIRED",
    );
    assert.deepEqual(allTaskRows(driver, courseId), tasksAfterCatchUp);
    assert.deepEqual(eventRows(driver), eventsAfterCatchUp);
    assert.equal(
      eventRows(driver).filter((event) => event.type === "move").length,
      0,
    );
  } finally {
    driver.close();
  }
});

test("finishDate 包含未来 blocked pending", () => {
  const driver = createTestDb();
  try {
    const courseId = "finish_blocked_course";
    const planId = "finish_blocked_plan";
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 2,
      dates: [DATE, DATE],
    });
    insertEpisode(driver, "e_blocked", courseId, {
      ordinal: 3,
      durationSec: 600,
      available: 0,
    });
    insertExtraTask(
      driver,
      "t_blocked",
      courseId,
      planId,
      "e_blocked",
      { scheduledDate: "2026-12-31" },
    );
    const service = createScheduleService(driver, () => new Date(NOW));

    const preview = service.previewExtra(courseId, 1);
    assert.equal(
      preview.days.some((day) => day.date === "2026-12-31"),
      true,
    );
    assert.equal(preview.finishDate, "2026-12-31");
  } finally {
    driver.close();
  }
});

test("schedule 预览和 apply 返回全库软警告", () => {
  const driver = createTestDb();
  try {
    const courseId = "global_schedule_course";
    const planId = "global_schedule_plan";
    createFixture(driver, {
      courseId,
      planId,
      dailyEpisodes: 2,
      episodeCount: 2,
      dates: [DATE, DATE],
    });
    insertCourse(driver, "global_other_course");
    insertEpisode(driver, "global_other_episode", "global_other_course", {
      durationSec: 3600,
    });
    insertPlan(driver, "global_other_plan", "global_other_course", {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(
      driver,
      "global_other_task",
      "global_other_course",
      "global_other_plan",
      "global_other_episode",
      0,
      3600,
      { scheduledDate: DATE, plannedMinutes: 60 },
    );
    updateSettings(driver, { globalDailyMinutesWarning: 60 });
    const service = createScheduleService(driver, () => new Date(NOW));

    const preview = service.previewExtra(courseId, 1);
    const globalWarnings = preview.warnings.filter(
      (warning) => warning.code === "GLOBAL_DAILY_OVERLOAD",
    );
    assert.equal(globalWarnings.length, 1);
    assert.deepEqual(globalWarnings[0].details, {
      date: DATE,
      plannedMinutes: 80,
      warningMinutes: 60,
      courseCount: 2,
      planCount: 2,
    });
    assert.equal(
      preview.warnings[preview.warnings.length - 1].code,
      "GLOBAL_DAILY_OVERLOAD",
    );

    const applied = service.apply(preview.changeId, 1);
    assert.deepEqual(applied.warnings, preview.warnings);
  } finally {
    driver.close();
  }
});
