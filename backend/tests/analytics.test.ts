import test from "node:test";
import assert from "node:assert/strict";

import { isBackendError } from "../src/errors.ts";
import { createAnalyticsService } from "../src/services/analytics.ts";
import {
  TIMESTAMP,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

// 上海时区 2026-12-03 00:30，用来确认服务按上海日期取“今天”。
const NOW = new Date("2026-12-02T16:30:00.000Z");
const TODAY = "2026-12-03";

type TestDriver = ReturnType<typeof createTestDb>;
type TaskStatusValue = "pending" | "done" | "skipped" | "superseded";

interface WatchRecordInput {
  id: string;
  courseId: string;
  episodeId: string;
  watchedOn: string;
  startSec: number;
  endSec: number;
  source?: "task" | "manual";
  taskId?: string | null;
}

function insertWatchRecord(
  driver: TestDriver,
  input: WatchRecordInput,
): void {
  driver
    .prepare(
      `INSERT INTO watch_records
        (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
         source,version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      input.id,
      input.courseId,
      input.episodeId,
      input.taskId ?? null,
      input.watchedOn,
      input.startSec,
      input.endSec,
      input.source ?? "manual",
      1,
      TIMESTAMP,
      TIMESTAMP,
    );
}

function addTask(
  driver: TestDriver,
  id: string,
  courseId: string,
  planId: string,
  episodeId: string,
  scheduledDate: string,
  plannedMinutes: number,
  status: TaskStatusValue = "pending",
  completedAt: string | null = null,
): void {
  const count = Number(
    driver
      .prepare("SELECT COUNT(*) AS count FROM tasks")
      .get<{ count: number }>()?.count ?? 0,
  );
  const startSec = count * 60;
  insertTask(driver, id, courseId, planId, episodeId, startSec, startSec + 1, {
    scheduledDate,
    plannedMinutes,
    status,
    completedAt,
  });
}

function analyticsOf(driver: TestDriver) {
  return createAnalyticsService(driver, () => NOW);
}

function heatDay(
  data: ReturnType<ReturnType<typeof analyticsOf>["get"]>,
  date: string,
) {
  const found = data.heatmap.days.find((day) => day.date === date);
  assert.ok(found, `热力图缺少日期 ${date}`);
  return found;
}

test("空库返回上海日期与 12 周热力边界，参数非法时抛 VALIDATION_FAILED", () => {
  const driver = createTestDb();
  try {
    const service = analyticsOf(driver);
    const data = service.get(null, 7);

    assert.equal(data.today, TODAY);
    assert.equal(data.windowDays, 7);
    assert.equal(data.courseId, null);
    assert.equal(data.prediction, null);
    assert.equal(data.heatmap.weekCount, 12);
    assert.equal(data.heatmap.from, "2026-09-14");
    assert.equal(data.heatmap.to, "2026-12-06");
    assert.equal(data.heatmap.days.length, 84);
    assert.deepEqual(data.heatmap.days[0], {
      date: "2026-09-14",
      watchedSec: 0,
      level: 0,
      isFuture: false,
    });
    assert.deepEqual(heatDay(data, TODAY), {
      date: TODAY,
      watchedSec: 0,
      level: 0,
      isFuture: false,
    });
    assert.deepEqual(heatDay(data, "2026-12-04"), {
      date: "2026-12-04",
      watchedSec: 0,
      level: 0,
      isFuture: true,
    });
    assert.equal(data.watch.isEmpty, true);
    assert.equal(data.watch.windowSec, 0);
    assert.equal(data.completion.denominator, 0);
    assert.equal(data.completion.completionRate, 0);
    assert.equal(data.completion.hasStats, false);
    assert.equal(data.trend.days.length, 7);
    assert.equal(data.trend.days[0].date, "2026-11-27");
    assert.equal(data.trend.days[6].date, TODAY);

    const month = service.get(null, 30);
    assert.equal(month.trend.days.length, 30);
    assert.equal(month.trend.days[0].date, "2026-11-04");

    assert.throws(
      () => service.get(null, 14 as unknown as 7),
      (error: unknown) =>
        isBackendError(error) && error.code === "VALIDATION_FAILED",
    );
    assert.throws(
      () => service.get("missing-course", 7),
      (error: unknown) =>
        isBackendError(error) && error.code === "COURSE_NOT_FOUND",
    );
  } finally {
    driver.close();
  }
});

test("C1 热力图按五档分档，同日同课同集重叠记录只计一次，隐藏课程格子清零", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "heat", { title: "热力课程" });
    insertEpisode(driver, "heat_ep", "heat", {
      ordinal: 1,
      durationSec: 20000,
    });

    // 10 分钟：两条同日的重叠区间，并集为 [0,600) = 600 秒，仅计一次。
    insertWatchRecord(driver, {
      id: "heat_overlap_a",
      courseId: "heat",
      episodeId: "heat_ep",
      watchedOn: "2026-12-02",
      startSec: 0,
      endSec: 400,
    });
    insertWatchRecord(driver, {
      id: "heat_overlap_b",
      courseId: "heat",
      episodeId: "heat_ep",
      watchedOn: "2026-12-02",
      startSec: 200,
      endSec: 600,
    });
    insertWatchRecord(driver, {
      id: "heat_band2",
      courseId: "heat",
      episodeId: "heat_ep",
      watchedOn: "2026-12-01",
      startSec: 0,
      endSec: 1800,
    });
    insertWatchRecord(driver, {
      id: "heat_band3",
      courseId: "heat",
      episodeId: "heat_ep",
      watchedOn: "2026-11-30",
      startSec: 0,
      endSec: 3600,
    });
    insertWatchRecord(driver, {
      id: "heat_band4",
      courseId: "heat",
      episodeId: "heat_ep",
      watchedOn: "2026-11-29",
      startSec: 0,
      endSec: 7200,
    });

    const service = analyticsOf(driver);
    const data = service.get(null, 7);
    assert.deepEqual(heatDay(data, "2026-12-02"), {
      date: "2026-12-02",
      watchedSec: 600,
      level: 1,
      isFuture: false,
    });
    assert.equal(heatDay(data, "2026-12-01").level, 2);
    assert.equal(heatDay(data, "2026-11-30").level, 3);
    assert.equal(heatDay(data, "2026-11-29").level, 4);
    assert.equal(heatDay(data, "2026-11-28").watchedSec, 0);
    assert.equal(heatDay(data, "2026-11-28").level, 0);

    insertCourse(driver, "hidden", { title: "隐藏课程" });
    insertEpisode(driver, "hidden_ep", "hidden", {
      ordinal: 1,
      durationSec: 20000,
    });
    insertWatchRecord(driver, {
      id: "hidden_record",
      courseId: "hidden",
      episodeId: "hidden_ep",
      watchedOn: "2026-11-28",
      startSec: 0,
      endSec: 1800,
    });
    const visible = service.get(null, 7);
    assert.equal(heatDay(visible, "2026-11-28").watchedSec, 1800);
    assert.equal(
      visible.watch.courses.some((course) => course.courseId === "hidden"),
      true,
    );

    driver
      .prepare("UPDATE courses SET deleted_at = ? WHERE id = ?")
      .run("2026-12-03T00:00:00+08:00", "hidden");
    const hidden = service.get(null, 7);
    assert.equal(heatDay(hidden, "2026-11-28").watchedSec, 0);
    assert.equal(heatDay(hidden, "2026-11-28").level, 0);
    assert.equal(
      hidden.watch.courses.some((course) => course.courseId === "hidden"),
      false,
    );
    assert.ok(hidden.watch.windowSec < visible.watch.windowSec);
  } finally {
    driver.close();
  }
});

test("C2 同一集周一与周二各记 10 分钟，日柱各 10 分钟，窗口与周合计只算 10 分钟", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "trend_course");
    insertEpisode(driver, "trend_ep", "trend_course", {
      ordinal: 1,
      durationSec: 600,
    });
    insertWatchRecord(driver, {
      id: "trend_monday",
      courseId: "trend_course",
      episodeId: "trend_ep",
      watchedOn: "2026-11-30",
      startSec: 0,
      endSec: 600,
    });
    insertWatchRecord(driver, {
      id: "trend_tuesday",
      courseId: "trend_course",
      episodeId: "trend_ep",
      watchedOn: "2026-12-01",
      startSec: 0,
      endSec: 600,
    });

    const data = analyticsOf(driver).get(null, 7);
    assert.equal(data.trend.from, "2026-11-27");
    assert.equal(data.trend.to, TODAY);
    assert.deepEqual(
      data.trend.days.map((day) => day.watchedSec),
      [0, 0, 0, 600, 600, 0, 0],
    );
    assert.equal(data.trend.sumDailySec, 1200);
    assert.equal(data.trend.maxDaySec, 600);
    assert.equal(data.watch.windowSec, 600);
    assert.equal(data.watch.weekSec, 600);
    assert.equal(data.watch.monthSec, 600);
    assert.equal(data.watch.totalSec, 600);
    assert.equal(data.watch.courses[0].windowSec, 600);
    assert.equal(data.watch.courses[0].share, 1);

    const data30 = analyticsOf(driver).get(null, 30);
    assert.equal(data30.trend.days.length, 30);
    assert.equal(data30.trend.days[0].date, "2026-11-04");
    assert.equal(data30.trend.sumDailySec, 1200);
    assert.equal(data30.watch.windowSec, 600);
  } finally {
    driver.close();
  }
});

test("C2 课程占比按可见课程窗口秒数计算，30 与 90 分钟为 25% 与 75%，零记录课保留", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "share_a");
    insertCourse(driver, "share_b");
    insertCourse(driver, "share_zero");
    insertEpisode(driver, "share_a_ep", "share_a", {
      ordinal: 1,
      durationSec: 20000,
    });
    insertEpisode(driver, "share_b_ep", "share_b", {
      ordinal: 1,
      durationSec: 20000,
    });
    insertWatchRecord(driver, {
      id: "share_a_record",
      courseId: "share_a",
      episodeId: "share_a_ep",
      watchedOn: "2026-12-02",
      startSec: 0,
      endSec: 1800,
    });
    insertWatchRecord(driver, {
      id: "share_b_record",
      courseId: "share_b",
      episodeId: "share_b_ep",
      watchedOn: "2026-12-02",
      startSec: 0,
      endSec: 5400,
    });

    const data = analyticsOf(driver).get(null, 7);
    assert.equal(data.watch.windowSec, 7200);
    assert.deepEqual(
      data.watch.courses.map((course) => course.courseId),
      ["share_b", "share_a", "share_zero"],
    );
    const shareA = data.watch.courses.find(
      (course) => course.courseId === "share_a",
    );
    const shareB = data.watch.courses.find(
      (course) => course.courseId === "share_b",
    );
    const shareZero = data.watch.courses.find(
      (course) => course.courseId === "share_zero",
    );
    assert.ok(shareA && shareB && shareZero);
    assert.equal(shareA.windowSec, 1800);
    assert.equal(shareA.share, 0.25);
    assert.equal(shareB.windowSec, 5400);
    assert.equal(shareB.share, 0.75);
    assert.equal(shareZero.windowSec, 0);
    assert.equal(shareZero.share, 0);
  } finally {
    driver.close();
  }
});

test("C3 完成率按排期日统计 3 完成 1 待办 1 跳过 1 替代为 75%，手动补记只动观看", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "rate_course");
    insertEpisode(driver, "rate_ep", "rate_course", {
      ordinal: 1,
      durationSec: 20000,
    });
    insertPlan(driver, "rate_plan", "rate_course", {
      mode: "daily_minutes",
      dailyMinutes: 90,
      restWeekdays: [6, 7],
    });
    const statuses: TaskStatusValue[] = [
      "done",
      "done",
      "done",
      "pending",
      "skipped",
      "superseded",
    ];
    const minutes = [30, 30, 30, 30, 10, 40];
    statuses.forEach((status, index) => {
      addTask(
        driver,
        `rate_task_${index}`,
        "rate_course",
        "rate_plan",
        "rate_ep",
        "2026-12-01",
        minutes[index],
        status,
        status === "done" ? "2026-12-01T12:00:00+08:00" : null,
      );
    });

    const service = analyticsOf(driver);
    const data = service.get("rate_course", 7);
    const completion = data.completion;
    assert.equal(completion.from, "2026-11-27");
    assert.equal(completion.to, TODAY);
    assert.equal(completion.doneCount, 3);
    assert.equal(completion.pendingCount, 1);
    assert.equal(completion.skippedCount, 1);
    assert.equal(completion.supersededCount, 1);
    assert.equal(completion.denominator, 4);
    assert.equal(completion.completionRate, 0.75);
    assert.equal(completion.hasStats, true);
    assert.equal(data.plan.plannedTaskMinutes, 130);
    assert.equal(data.plan.completedTaskMinutes, 90);
    assert.equal(data.plan.skippedTaskMinutes, 10);

    insertWatchRecord(driver, {
      id: "rate_manual",
      courseId: "rate_course",
      episodeId: "rate_ep",
      watchedOn: "2026-12-02",
      startSec: 0,
      endSec: 600,
      source: "manual",
    });
    const withManual = service.get("rate_course", 7);
    assert.deepEqual(withManual.completion, completion);
    assert.equal(withManual.plan.completedTaskMinutes, 90);
    assert.equal(withManual.plan.watchedSec, 600);
    assert.equal(data.plan.watchedSec, 0);
  } finally {
    driver.close();
  }
});

test("C3 连续完成天数跳过无任务日，今天未完成不中断，昨日未解决待办归零", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "streak_course");
    insertEpisode(driver, "streak_ep", "streak_course", {
      ordinal: 1,
      durationSec: 20000,
    });
    insertPlan(driver, "streak_plan", "streak_course", {
      mode: "daily_minutes",
      dailyMinutes: 90,
      restWeekdays: [6, 7],
    });
    addTask(driver, "streak_today", "streak_course", "streak_plan", "streak_ep", TODAY, 10);
    addTask(driver, "streak_12_02", "streak_course", "streak_plan", "streak_ep", "2026-12-02", 10, "done");
    addTask(driver, "streak_11_30_a", "streak_course", "streak_plan", "streak_ep", "2026-11-30", 10, "done");
    addTask(driver, "streak_11_30_b", "streak_course", "streak_plan", "streak_ep", "2026-11-30", 10, "done");
    addTask(driver, "streak_11_28", "streak_course", "streak_plan", "streak_ep", "2026-11-28", 10, "pending");

    const service = analyticsOf(driver);
    const before = service.get("streak_course", 7).completion;
    assert.equal(before.streakDays, 2);
    assert.equal(before.streakBreakDate, "2026-11-28");

    driver
      .prepare(
        "UPDATE tasks SET status = 'done', completed_at = ? WHERE id = 'streak_today'",
      )
      .run("2026-12-03T10:00:00+08:00");
    const after = service.get("streak_course", 7).completion;
    assert.equal(after.streakDays, 3);
    assert.equal(after.streakBreakDate, "2026-11-28");
  } finally {
    driver.close();
  }

  const yesterdayDriver = createTestDb();
  try {
    insertCourse(yesterdayDriver, "streak_course");
    insertEpisode(yesterdayDriver, "streak_ep", "streak_course", {
      ordinal: 1,
      durationSec: 20000,
    });
    insertPlan(yesterdayDriver, "streak_plan", "streak_course", {
      mode: "daily_minutes",
      dailyMinutes: 90,
      restWeekdays: [6, 7],
    });
    addTask(yesterdayDriver, "streak_today", "streak_course", "streak_plan", "streak_ep", TODAY, 10);
    addTask(yesterdayDriver, "streak_yesterday", "streak_course", "streak_plan", "streak_ep", "2026-12-02", 10, "pending");

    const completion = analyticsOf(yesterdayDriver).get(
      "streak_course",
      7,
    ).completion;
    assert.equal(completion.streakDays, 0);
    assert.equal(completion.streakBreakDate, "2026-12-02");
  } finally {
    yesterdayDriver.close();
  }
});

test("C4 计划与完成分钟快照、观看覆盖、剩余与受阻分开展示，改观看日期只动观看", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "c4_course");
    insertEpisode(driver, "c4_ep", "c4_course", {
      ordinal: 1,
      durationSec: 3600,
    });
    insertEpisode(driver, "c4_blocked_ep", "c4_course", {
      ordinal: 2,
      durationSec: 3600,
      available: 0,
    });
    insertPlan(driver, "c4_plan", "c4_course", {
      mode: "daily_minutes",
      dailyMinutes: 90,
      speedMilli: 2000,
      restWeekdays: [6, 7],
    });

    addTask(driver, "c4_done", "c4_course", "c4_plan", "c4_ep", "2026-12-01", 30, "done", "2026-12-01T12:00:00+08:00");
    addTask(driver, "c4_skipped", "c4_course", "c4_plan", "c4_ep", "2026-12-02", 15, "skipped");
    addTask(driver, "c4_pending", "c4_course", "c4_plan", "c4_ep", TODAY, 45, "pending");
    addTask(driver, "c4_blocked", "c4_course", "c4_plan", "c4_blocked_ep", "2026-12-02", 20, "pending");
    addTask(driver, "c4_superseded", "c4_course", "c4_plan", "c4_ep", "2026-12-01", 50, "superseded");
    insertWatchRecord(driver, {
      id: "c4_watch",
      courseId: "c4_course",
      episodeId: "c4_ep",
      watchedOn: "2026-12-01",
      startSec: 0,
      endSec: 3600,
      source: "task",
      taskId: "c4_done",
    });

    const service = analyticsOf(driver);
    const data = service.get("c4_course", 7);
    assert.equal(data.prediction?.activePlan?.speed, 2);
    assert.equal(data.plan.plannedTaskMinutes, 110);
    assert.equal(data.plan.completedTaskMinutes, 30);
    assert.equal(data.plan.skippedTaskMinutes, 15);
    assert.equal(data.plan.watchedSec, 3600);
    assert.equal(data.plan.remainingMinutes, 65);
    assert.equal(data.plan.remainingTaskCount, 2);
    assert.equal(data.plan.blockedCount, 1);
    assert.equal(data.plan.blockedMinutes, 20);
    assert.equal(data.plan.dueThisWeekPendingCount, 2);
    assert.equal(data.plan.weekStart, "2026-11-30");
    assert.equal(data.plan.weekEnd, "2026-12-06");

    driver
      .prepare("UPDATE watch_records SET watched_on = ? WHERE id = ?")
      .run("2026-11-01", "c4_watch");
    const moved = service.get("c4_course", 7);
    assert.equal(moved.plan.completedTaskMinutes, 30);
    assert.equal(moved.plan.plannedTaskMinutes, 110);
    assert.equal(moved.plan.watchedSec, 0);
    assert.equal(moved.watch.windowSec, 0);
    assert.equal(moved.watch.totalSec, 3600);
  } finally {
    driver.close();
  }
});

function seedThursdayPrediction(
  driver: TestDriver,
  mode: "deadline" | "daily_episodes" = "deadline",
): void {
  insertCourse(driver, "pred_course", { title: "预测课程" });
  insertEpisode(driver, "pred_ep", "pred_course", {
    ordinal: 1,
    durationSec: 10000,
  });
  insertPlan(
    driver,
    "pred_plan",
    "pred_course",
    mode === "deadline"
      ? {
          mode: "deadline",
          dailyMinutes: 90,
          maxDailyMinutes: 90,
          deadline: "2026-12-04",
          restWeekdays: [6, 7],
          speedMilli: 1000,
          noteMilli: 1000,
        }
      : {
          mode: "daily_episodes",
          dailyEpisodes: 2,
          restWeekdays: [6, 7],
          speedMilli: 1000,
          noteMilli: 1000,
        },
  );
  // 过去 7 天有 5 个学习日，共完成 150 计划分钟，日均 30。
  const studyDates = [
    "2026-11-26",
    "2026-11-27",
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
  ];
  studyDates.forEach((date, index) => {
    addTask(
      driver,
      `pred_done_${index}`,
      "pred_course",
      "pred_plan",
      "pred_ep",
      date,
      30,
      "done",
      `${date}T12:00:00+08:00`,
    );
  });
  // 周四开始学习前还剩 120 分钟，共 4 项。
  ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"].forEach(
    (date, index) => {
      addTask(
        driver,
        `pred_pending_${index}`,
        "pred_course",
        "pred_plan",
        "pred_ep",
        date,
        30,
        "pending",
      );
    },
  );
}

test("C5 120 分钟预测：周四剩 120、日均 30 → 下周二结束，截止周五预计晚 4 天", () => {
  const driver = createTestDb();
  try {
    seedThursdayPrediction(driver);
    const service = analyticsOf(driver);
    const taskSnapshot = JSON.stringify(
      driver
        .prepare("SELECT id, version, status, updated_at FROM tasks ORDER BY id")
        .all(),
    );
    const planSnapshot = JSON.stringify(
      driver.prepare("SELECT id, version, status FROM plans ORDER BY id").all(),
    );

    const data = service.get("pred_course", 7);
    const prediction = data.prediction;
    assert.ok(prediction);
    assert.equal(prediction.status, "ok");
    assert.equal(prediction.sample.from, "2026-11-26");
    assert.equal(prediction.sample.to, "2026-12-02");
    assert.equal(prediction.sample.eligibleStudyDays, 5);
    assert.equal(prediction.sample.completedMinutes, 150);
    assert.equal(prediction.sample.completedTaskCount, 5);
    assert.equal(prediction.sample.dailyAverageMinutes, 30);
    assert.equal(prediction.sample.todayIsStudyDay, true);
    assert.equal(prediction.sample.todayCompletedMinutes, 0);
    assert.equal(prediction.sample.todayCapacityMinutes, 30);
    assert.equal(prediction.remainingMinutes, 120);
    assert.equal(prediction.remainingTaskCount, 4);
    assert.equal(prediction.currentFinishDate, "2026-12-08");
    assert.equal(prediction.estimatedEndDate, "2026-12-08");
    assert.equal(prediction.estimatedAdditionalStudyDays, 3);
    assert.equal(prediction.activePlan?.mode, "deadline");
    assert.equal(prediction.activePlan?.deadline, "2026-12-04");
    assert.equal(prediction.comparison?.basis, "deadline");
    assert.equal(prediction.comparison?.basisDate, "2026-12-04");
    assert.equal(prediction.comparison?.deltaDays, 4);
    assert.equal(prediction.comparison?.delayDays, 4);
    assert.equal(prediction.comparison?.state, "behind");
    assert.equal(prediction.comparison?.label, "预计晚 4 天");
    assert.equal(prediction.comparison?.shouldWarn, true);
    assert.equal(prediction.comparison?.canPreviewAdjust, true);
    assert.equal(prediction.comparison?.canEditTarget, true);

    // 读取预测不产生计划版本、不改任务行。
    assert.equal(
      JSON.stringify(
        driver
          .prepare("SELECT id, version, status, updated_at FROM tasks ORDER BY id")
          .all(),
      ),
      taskSnapshot,
    );
    assert.equal(
      JSON.stringify(
        driver.prepare("SELECT id, version, status FROM plans ORDER BY id").all(),
      ),
      planSnapshot,
    );

    // 周四完成 30 分钟后，今天额度用尽，预计结束日仍是下周二。
    driver
      .prepare(
        "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        "2026-12-03T09:00:00+08:00",
        "2026-12-03T09:00:00+08:00",
        "pred_pending_0",
      );
    const after = service.get("pred_course", 7).prediction;
    assert.ok(after);
    assert.equal(after.status, "ok");
    assert.equal(after.sample.todayCompletedMinutes, 30);
    assert.equal(after.sample.todayCapacityMinutes, 0);
    assert.equal(after.remainingMinutes, 90);
    assert.equal(after.remainingTaskCount, 3);
    assert.equal(after.estimatedEndDate, "2026-12-08");
    assert.equal(after.estimatedAdditionalStudyDays, 3);
    assert.equal(after.comparison?.deltaDays, 4);
  } finally {
    driver.close();
  }
});

test("C6 无截止日按当前计划结束日比较：当前排期 12-04，预计 12-08 显示晚 4 天", () => {
  const driver = createTestDb();
  try {
    seedThursdayPrediction(driver, "daily_episodes");
    driver
      .prepare(
        "UPDATE tasks SET scheduled_date = '2026-12-04' WHERE id LIKE 'pred_pending_%'",
      )
      .run();

    const prediction = analyticsOf(driver).get("pred_course", 7).prediction;
    assert.ok(prediction);
    assert.equal(prediction.status, "ok");
    assert.equal(prediction.currentFinishDate, "2026-12-04");
    assert.equal(prediction.estimatedEndDate, "2026-12-08");
    assert.equal(prediction.comparison?.basis, "current_finish_date");
    assert.equal(prediction.comparison?.basisDate, "2026-12-04");
    assert.equal(prediction.comparison?.deltaDays, 4);
    assert.equal(prediction.comparison?.state, "behind");
    assert.equal(prediction.comparison?.label, "预计比当前计划晚 4 天");
    assert.equal(prediction.comparison?.shouldWarn, true);
    assert.equal(prediction.comparison?.canPreviewAdjust, true);
    assert.equal(prediction.comparison?.canEditTarget, false);
  } finally {
    driver.close();
  }
});

test("C5 不可用状态各不相同：无计划、待重排、受阻、学习日不足、零速度、样本不可比、已完成", () => {
  const readPrediction = (driver: TestDriver) =>
    analyticsOf(driver).get("c", 7).prediction;
  const checkUnavailable = (
    setup: (driver: TestDriver) => void,
    reason: string,
  ) => {
    const driver = createTestDb();
    try {
      setup(driver);
      const prediction = readPrediction(driver);
      assert.ok(prediction);
      assert.equal(prediction.status, "unavailable");
      assert.equal(prediction.reason, reason);
      assert.ok(prediction.message && prediction.message.length > 0);
      assert.equal(prediction.comparison, null);
    } finally {
      driver.close();
    }
  };
  const seed = (driver: TestDriver, restWeekdays = [6, 7]) => {
    insertCourse(driver, "c");
    insertEpisode(driver, "e", "c", { ordinal: 1, durationSec: 10000 });
    insertPlan(driver, "p", "c", {
      version: 2,
      mode: "daily_minutes",
      dailyMinutes: 90,
      restWeekdays,
    });
  };

  checkUnavailable((driver) => {
    insertCourse(driver, "c");
    insertEpisode(driver, "e", "c", { ordinal: 1, durationSec: 10000 });
  }, "NO_ACTIVE_PLAN");

  checkUnavailable((driver) => {
    insertCourse(driver, "c", { planStale: 1 });
    insertEpisode(driver, "e", "c", { ordinal: 1, durationSec: 10000 });
    insertPlan(driver, "p", "c", { version: 2, restWeekdays: [6, 7] });
  }, "PLAN_STALE");

  checkUnavailable((driver) => {
    seed(driver);
    insertEpisode(driver, "blocked_ep", "c", {
      ordinal: 2,
      durationSec: 1000,
      available: 0,
    });
    addTask(driver, "t", "c", "p", "blocked_ep", TODAY, 10, "pending");
  }, "BLOCKED_TASKS");

  checkUnavailable((driver) => {
    seed(driver, [1, 2, 3, 4, 5]);
    addTask(driver, "t", "c", "p", "e", TODAY, 10, "pending");
  }, "INSUFFICIENT_STUDY_DAYS");

  checkUnavailable((driver) => {
    seed(driver);
    addTask(driver, "t", "c", "p", "e", TODAY, 10, "pending");
  }, "ZERO_RECENT_SPEED");

  checkUnavailable((driver) => {
    seed(driver);
    insertPlan(driver, "old", "c", {
      version: 1,
      status: "archived",
      mode: "daily_minutes",
      dailyMinutes: 90,
      speedMilli: 2000,
    });
    addTask(driver, "old_done", "c", "old", "e", "2026-12-01", 30, "done", "2026-12-01T12:00:00+08:00");
    addTask(driver, "t", "c", "p", "e", TODAY, 10, "pending");
  }, "PLAN_CHANGED");

  const completedDriver = createTestDb();
  try {
    seed(completedDriver);
    addTask(completedDriver, "done", "c", "p", "e", TODAY, 10, "done");
    const prediction = readPrediction(completedDriver);
    assert.ok(prediction);
    assert.equal(prediction.status, "completed");
    assert.equal(prediction.reason, null);
    assert.equal(prediction.message, "已全部完成");
  } finally {
    completedDriver.close();
  }
});
