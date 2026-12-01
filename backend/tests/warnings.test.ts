import test from "node:test";
import assert from "node:assert/strict";
import { getDay } from "../src/services/day.ts";
import {
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
  TIMESTAMP,
  createTestDb,
  DATE,
  NEXT_DATE,
} from "./helpers.ts";

test("分钟模式按精确秒判定：ceil 分钟合计超预算但秒数不超时不得误报", () => {
  const driver = createTestDb();
  insertCourse(driver, "c1");
  insertEpisode(driver, "e1", "c1", { durationSec: 10000 });
  insertPlan(driver, "p1", "c1", { dailyMinutes: 90 });

  for (let index = 0; index < 20; index += 1) {
    const start = index * 270;
    insertTask(
      driver,
      `t${index}`,
      "c1",
      "p1",
      "e1",
      start,
      start + 270,
      { plannedMinutes: 5 },
    );
  }

  const atBudget = getDay(driver, DATE);
  assert.equal(atBudget.totals.plannedMinutes, 100);
  assert.equal(
    atBudget.tasks.reduce(
      (seconds, task) => seconds + task.endSec - task.startSec,
      0,
    ),
    5400,
  );
  assert.equal(
    atBudget.warnings.some((warning) => warning.code === "DAILY_OVERLOAD"),
    false,
  );

  insertTask(driver, "t_over", "c1", "p1", "e1", 5400, 5401, {
    plannedMinutes: 1,
  });
  const overBudget = getDay(driver, DATE);
  const warnings = overBudget.warnings.filter(
    (warning) => warning.code === "DAILY_OVERLOAD",
  );
  assert.equal(warnings.length, 1);
  const details = warnings[0].details as {
    courseId: string;
    planId: string;
    date: string;
    mode: string;
    plannedSec: number;
    budgetSec: number;
    plannedMinutes: number;
    budgetMinutes: number;
  };
  assert.deepEqual(details, {
    courseId: "c1",
    planId: "p1",
    date: DATE,
    mode: "daily_minutes",
    plannedSec: 5401,
    budgetSec: 5400,
    plannedMinutes: 101,
    budgetMinutes: 90,
  });
  driver.close();
});

test("集数模式不产生 DAILY_OVERLOAD；不同集超限才告警，同集多任务只计 1 集", () => {
  const driver = createTestDb();
  insertCourse(driver, "c1");
  insertPlan(driver, "p1", "c1", {
    mode: "daily_episodes",
    dailyEpisodes: 2,
  });
  for (let index = 1; index <= 5; index += 1) {
    insertEpisode(driver, `e${index}`, "c1", {
      ordinal: index,
      durationSec: 10000,
    });
  }

  insertTask(driver, "a1", "c1", "p1", "e1", 0, 600, {
    plannedMinutes: 500,
  });
  insertTask(driver, "a2", "c1", "p1", "e1", 600, 1200, {
    plannedMinutes: 500,
  });
  insertTask(driver, "a3", "c1", "p1", "e2", 0, 600, {
    plannedMinutes: 500,
  });
  insertTask(driver, "a4", "c1", "p1", "e3", 0, 600, {
    plannedMinutes: 500,
  });

  const overloaded = getDay(driver, DATE);
  assert.equal(
    overloaded.warnings.some(
      (warning) => warning.code === "DAILY_OVERLOAD",
    ),
    false,
  );
  const episodeWarnings = overloaded.warnings.filter(
    (warning) => warning.code === "DAILY_EPISODE_OVERLOAD",
  );
  assert.equal(episodeWarnings.length, 1);
  assert.deepEqual(episodeWarnings[0].details, {
    courseId: "c1",
    planId: "p1",
    date: DATE,
    plannedEpisodes: 3,
    budgetEpisodes: 2,
  });

  insertTask(driver, "b1", "c1", "p1", "e4", 0, 600, {
    scheduledDate: NEXT_DATE,
    plannedMinutes: 500,
  });
  insertTask(driver, "b2", "c1", "p1", "e4", 600, 1200, {
    scheduledDate: NEXT_DATE,
    plannedMinutes: 500,
  });
  insertTask(driver, "b3", "c1", "p1", "e5", 0, 600, {
    scheduledDate: NEXT_DATE,
    plannedMinutes: 500,
  });
  const twoEpisodes = getDay(driver, NEXT_DATE);
  assert.equal(
    twoEpisodes.warnings.some(
      (warning) => warning.code === "DAILY_EPISODE_OVERLOAD",
    ),
    false,
  );
  assert.equal(
    twoEpisodes.warnings.some(
      (warning) => warning.code === "DAILY_OVERLOAD",
    ),
    false,
  );
  driver.close();
});

test("blocked 计入 totals 与警告；superseded 和软删除课程排除", () => {
  const driver = createTestDb();
  insertCourse(driver, "c1");
  insertEpisode(driver, "e1", "c1", {
    available: 0,
    durationSec: 3600,
  });
  insertPlan(driver, "p1", "c1", { dailyMinutes: 60 });
  insertTask(driver, "done", "c1", "p1", "e1", 0, 600, {
    status: "done",
    plannedMinutes: 10,
    completedAt: TIMESTAMP,
    completedBy: "manual",
  });
  insertTask(driver, "blocked", "c1", "p1", "e1", 600, 6600, {
    status: "pending",
    plannedMinutes: 100,
  });
  insertTask(driver, "superseded", "c1", "p1", "e1", 10000, 10100, {
    status: "superseded",
    plannedMinutes: 99,
  });

  insertCourse(driver, "c_deleted", { deletedAt: TIMESTAMP });
  insertEpisode(driver, "e_deleted", "c_deleted");
  insertPlan(driver, "p_deleted", "c_deleted");
  insertTask(
    driver,
    "t_deleted",
    "c_deleted",
    "p_deleted",
    "e_deleted",
    0,
    600,
    { plannedMinutes: 10 },
  );

  const day = getDay(driver, DATE);
  assert.deepEqual(
    day.tasks.map((task) => task.id),
    ["done", "blocked"],
  );
  assert.equal(day.tasks[1].blockedReason, "EPISODE_UNAVAILABLE");
  assert.deepEqual(day.totals, {
    plannedMinutes: 110,
    completedMinutes: 10,
    remainingMinutes: 100,
    taskCount: 2,
    doneCount: 1,
  });

  const overload = day.warnings.find(
    (warning) => warning.code === "DAILY_OVERLOAD",
  );
  assert.ok(overload);
  assert.deepEqual(overload.details, {
    courseId: "c1",
    planId: "p1",
    date: DATE,
    mode: "daily_minutes",
    plannedSec: 6600,
    budgetSec: 3600,
    plannedMinutes: 110,
    budgetMinutes: 60,
  });
  assert.equal(
    day.warnings.some(
      (warning) => warning.code === "GLOBAL_DAILY_OVERLOAD",
    ),
    false,
  );
  driver.close();
});

test("deadline 模式按精确秒产生 DAILY_OVERLOAD 并标记 overdue", () => {
  const driver = createTestDb();
  insertCourse(driver, "c1");
  insertEpisode(driver, "e1", "c1", { durationSec: 10000 });
  insertPlan(driver, "p1", "c1", {
    mode: "deadline",
    dailyMinutes: 60,
    maxDailyMinutes: 60,
    deadline: "2026-11-24",
  });
  insertTask(driver, "t1", "c1", "p1", "e1", 0, 3660, {
    plannedMinutes: 61,
  });

  const day = getDay(driver, DATE);
  assert.equal(day.tasks[0].overdue, true);
  const overload = day.warnings.find(
    (warning) => warning.code === "DAILY_OVERLOAD",
  );
  assert.ok(overload);
  assert.deepEqual(overload.details, {
    courseId: "c1",
    planId: "p1",
    date: DATE,
    mode: "deadline",
    plannedSec: 3660,
    budgetSec: 3600,
    plannedMinutes: 61,
    budgetMinutes: 60,
  });
  driver.close();
});
