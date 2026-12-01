import test from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  shanghaiToday,
} from "../src/dates.ts";
import { BackendError } from "../src/errors.ts";
import {
  getCalendar,
  MAX_CALENDAR_DAYS,
} from "../src/services/calendar.ts";
import { getDay } from "../src/services/day.ts";
import { updateSettings } from "../src/services/settings.ts";
import {
  createTestDb,
  DATE,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

function insertThreeCourseGlobalFixture(driver: ReturnType<typeof createTestDb>) {
  insertCourse(driver, "c1");
  insertCourse(driver, "c2");
  insertCourse(driver, "c3");
  insertEpisode(driver, "e1", "c1", { durationSec: 20000 });
  insertEpisode(driver, "e2", "c2", { durationSec: 20000 });
  insertEpisode(driver, "e3", "c3", { ordinal: 1, durationSec: 20000 });
  insertEpisode(driver, "e4", "c3", { ordinal: 2, durationSec: 20000 });
  insertPlan(driver, "p1", "c1", { dailyMinutes: 480 });
  insertPlan(driver, "p2", "c2", { dailyMinutes: 480 });
  insertPlan(driver, "p3", "c3", {
    dailyMinutes: 480,
    version: 1,
  });
  insertPlan(driver, "p4", "c3", {
    dailyMinutes: 480,
    version: 2,
    status: "archived",
  });
  insertTask(driver, "t1", "c1", "p1", "e1", 0, 10800, {
    plannedMinutes: 180,
  });
  insertTask(driver, "t2", "c2", "p2", "e2", 0, 10800, {
    plannedMinutes: 180,
  });
  insertTask(driver, "t3", "c3", "p3", "e3", 0, 3600, {
    planVersion: 1,
    plannedMinutes: 60,
  });
  insertTask(driver, "t4", "c3", "p4", "e4", 0, 3660, {
    planVersion: 2,
    plannedMinutes: 61,
  });
}

test("全局警告超阈值恰好一条，courseCount/planCount 正确，calendar 同判定", () => {
  const driver = createTestDb();
  insertThreeCourseGlobalFixture(driver);

  const day = getDay(driver, DATE);
  const globals = day.warnings.filter(
    (warning) => warning.code === "GLOBAL_DAILY_OVERLOAD",
  );
  assert.equal(globals.length, 1);
  assert.deepEqual(globals[0].details, {
    date: DATE,
    plannedMinutes: 481,
    warningMinutes: 480,
    courseCount: 3,
    planCount: 4,
  });

  const calendar = getCalendar(driver, DATE, DATE);
  assert.equal(calendar.days[0].plannedMinutes, 481);
  assert.equal(calendar.days[0].taskCount, 4);
  assert.equal(calendar.days[0].globalOverloaded, true);
  driver.close();
});

test("全局阈值恰好 480 不告警，481 才告警", () => {
  const driver = createTestDb();
  insertThreeCourseGlobalFixture(driver);
  driver
    .prepare("UPDATE tasks SET planned_minutes = 60 WHERE id = ?")
    .run("t4");

  assert.equal(
    getDay(driver, DATE).warnings.some(
      (warning) => warning.code === "GLOBAL_DAILY_OVERLOAD",
    ),
    false,
  );
  assert.equal(
    getCalendar(driver, DATE, DATE).days[0].globalOverloaded,
    false,
  );

  driver
    .prepare("UPDATE tasks SET planned_minutes = 61 WHERE id = ?")
    .run("t4");
  assert.equal(
    getDay(driver, DATE).warnings.filter(
      (warning) => warning.code === "GLOBAL_DAILY_OVERLOAD",
    ).length,
    1,
  );
  assert.equal(
    getCalendar(driver, DATE, DATE).days[0].globalOverloaded,
    true,
  );
  driver.close();
});

test("globalDailyMinutesWarning=null 关闭日级与日历全局警告", () => {
  const driver = createTestDb();
  insertThreeCourseGlobalFixture(driver);
  updateSettings(driver, { globalDailyMinutesWarning: null });

  assert.equal(
    getDay(driver, DATE).warnings.some(
      (warning) => warning.code === "GLOBAL_DAILY_OVERLOAD",
    ),
    false,
  );
  assert.equal(
    getCalendar(driver, DATE, DATE).days[0].globalOverloaded,
    false,
  );
  driver.close();
});

test("跨计划同日合并并按 courseId、episode index、startSec 排序", () => {
  const driver = createTestDb();
  insertCourse(driver, "c_b");
  insertCourse(driver, "c_a");
  insertEpisode(driver, "e_a1", "c_a", { ordinal: 1 });
  insertEpisode(driver, "e_a2", "c_a", { ordinal: 2 });
  insertEpisode(driver, "e_b1", "c_b", { ordinal: 1 });
  insertPlan(driver, "p_a_old", "c_a", {
    version: 1,
    status: "archived",
  });
  insertPlan(driver, "p_a_active", "c_a", {
    version: 2,
    status: "active",
  });
  insertPlan(driver, "p_b", "c_b", { version: 1 });

  insertTask(driver, "a2", "c_a", "p_a_old", "e_a1", 100, 200);
  insertTask(driver, "a1", "c_a", "p_a_old", "e_a1", 50, 100);
  insertTask(driver, "a3", "c_a", "p_a_active", "e_a2", 0, 60);
  insertTask(driver, "b1", "c_b", "p_b", "e_b1", 0, 60);

  const day = getDay(driver, DATE);
  assert.deepEqual(
    day.tasks.map((task) => task.id),
    ["a1", "a2", "a3", "b1"],
  );
  assert.deepEqual(
    day.tasks.map((task) => [task.courseId, task.episodeIndex, task.startSec]),
    [
      ["c_a", 1, 50],
      ["c_a", 1, 100],
      ["c_a", 2, 0],
      ["c_b", 1, 0],
    ],
  );
  assert.equal(day.totals.taskCount, 4);
  driver.close();
});

test("日历最多 62 天，边界可用、63 天与倒序拒绝", () => {
  const driver = createTestDb();
  const from = "2026-01-01";
  const lastAllowed = addDays(from, MAX_CALENDAR_DAYS - 1);
  assert.equal(getCalendar(driver, from, lastAllowed).days.length, 62);
  assert.equal(
    getCalendar(driver, from, lastAllowed).days[0].date,
    from,
  );
  assert.equal(
    getCalendar(driver, from, lastAllowed).days.at(-1)?.date,
    lastAllowed,
  );

  assert.throws(
    () => getCalendar(driver, from, addDays(lastAllowed, 1)),
    (error: unknown) => {
      assert.equal(error instanceof BackendError, true);
      assert.equal((error as BackendError).code, "VALIDATION_FAILED");
      return true;
    },
  );
  assert.throws(
    () => getCalendar(driver, lastAllowed, from),
    /开始日期不能晚于结束日期/,
  );
  driver.close();
});

test("Asia/Shanghai 日期转换在午夜边界不产生 UTC 漂移", () => {
  assert.equal(
    shanghaiToday(new Date("2026-11-25T15:59:59.000Z")),
    "2026-11-25",
  );
  assert.equal(
    shanghaiToday(new Date("2026-11-25T16:00:00.000Z")),
    "2026-11-26",
  );
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
});

test("isRestDay 仅当所有 active plan 都将该日视为休息日", () => {
  const driver = createTestDb();
  insertCourse(driver, "c1");
  insertCourse(driver, "c2");
  insertPlan(driver, "p1", "c1", { skipDates: [DATE] });
  insertPlan(driver, "p2", "c2", { skipDates: [DATE] });

  assert.equal(getCalendar(driver, DATE, DATE).days[0].isRestDay, true);

  driver
    .prepare("UPDATE plans SET skip_dates = '[]' WHERE id = ?")
    .run("p2");
  assert.equal(getCalendar(driver, DATE, DATE).days[0].isRestDay, false);

  driver
    .prepare("UPDATE plans SET status = 'archived' WHERE id = ?")
    .run("p1");
  assert.equal(getCalendar(driver, DATE, DATE).days[0].isRestDay, false);
  driver.close();
});
