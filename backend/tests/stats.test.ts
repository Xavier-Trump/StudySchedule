import test from "node:test";
import assert from "node:assert/strict";
import {
  createBackend,
  createStatsService,
  getStats,
} from "../src/index.ts";
import {
  TIMESTAMP,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

const NOW = new Date("2026-12-02T04:00:00.000Z");
const TODAY = "2026-12-02";

type TestDriver = ReturnType<typeof createTestDb>;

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

function setCourseUpdatedAt(
  driver: TestDriver,
  courseId: string,
  updatedAt: string,
): void {
  driver
    .prepare("UPDATE courses SET updated_at = ? WHERE id = ?")
    .run(updatedAt, courseId);
}

function tableRows(
  driver: TestDriver,
  table: "watch_records" | "tasks" | "courses",
): Record<string, unknown>[] {
  return driver
    .prepare(`SELECT * FROM ${table} ORDER BY id`)
    .all<Record<string, unknown>>();
}

test("空库返回零统计与固定日期边界", () => {
  const driver = createTestDb();
  try {
    const expected = {
      today: "2026-12-02",
      weekStart: "2026-11-30",
      weekEnd: "2026-12-06",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
      totalDurationSec: 0,
      weekDurationSec: 0,
      monthDurationSec: 0,
      courses: [],
    };

    assert.deepEqual(getStats(driver, TODAY), expected);
    assert.deepEqual(
      createStatsService(driver, () => NOW).get(),
      expected,
    );
    assert.deepEqual(
      createBackend(driver, { now: () => NOW }).stats.get(),
      expected,
    );
  } finally {
    driver.close();
  }
});

test("累计、本周、本月分别统计历史与跨月记录", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "range_course", { title: "范围课程" });
    insertEpisode(driver, "range_ep", "range_course", {
      durationSec: 1000,
    });
    insertWatchRecord(driver, {
      id: "range_history",
      courseId: "range_course",
      episodeId: "range_ep",
      watchedOn: "2026-11-10",
      startSec: 0,
      endSec: 200,
    });
    insertWatchRecord(driver, {
      id: "range_week_start",
      courseId: "range_course",
      episodeId: "range_ep",
      watchedOn: "2026-11-30",
      startSec: 200,
      endSec: 400,
    });
    insertWatchRecord(driver, {
      id: "range_cross_month",
      courseId: "range_course",
      episodeId: "range_ep",
      watchedOn: "2026-12-01",
      startSec: 400,
      endSec: 600,
    });

    const summary = getStats(driver, TODAY);
    assert.equal(summary.today, TODAY);
    assert.equal(summary.weekStart, "2026-11-30");
    assert.equal(summary.weekEnd, "2026-12-06");
    assert.equal(summary.monthStart, "2026-12-01");
    assert.equal(summary.monthEnd, "2026-12-31");
    assert.equal(summary.totalDurationSec, 600);
    assert.equal(summary.weekDurationSec, 400);
    assert.equal(summary.monthDurationSec, 200);
    assert.deepEqual(summary.courses, [
      {
        courseId: "range_course",
        title: "范围课程",
        totalDurationSec: 600,
        weekDurationSec: 400,
        monthDurationSec: 200,
      },
    ]);
  } finally {
    driver.close();
  }
});

test("同集重叠 task/manual 区间并集去重并裁剪集时长", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "union_course", { title: "并集课程" });
    insertEpisode(driver, "union_ep", "union_course", {
      ordinal: 1,
      durationSec: 1000,
    });
    insertEpisode(driver, "clip_ep", "union_course", {
      ordinal: 2,
      durationSec: 500,
    });
    insertEpisode(driver, "zero_ep", "union_course", {
      ordinal: 3,
      durationSec: 0,
    });
    insertEpisode(driver, "beyond_ep", "union_course", {
      ordinal: 4,
      durationSec: 300,
    });

    insertWatchRecord(driver, {
      id: "union_task",
      courseId: "union_course",
      episodeId: "union_ep",
      watchedOn: "2026-12-01",
      startSec: 0,
      endSec: 600,
      source: "task",
    });
    insertWatchRecord(driver, {
      id: "union_manual",
      courseId: "union_course",
      episodeId: "union_ep",
      watchedOn: "2026-12-02",
      startSec: 400,
      endSec: 1000,
      source: "manual",
    });
    insertWatchRecord(driver, {
      id: "union_old_duplicate",
      courseId: "union_course",
      episodeId: "union_ep",
      watchedOn: "2026-11-01",
      startSec: 100,
      endSec: 1100,
    });
    insertWatchRecord(driver, {
      id: "clip_start",
      courseId: "union_course",
      episodeId: "clip_ep",
      watchedOn: "2026-12-01",
      startSec: 0,
      endSec: 200,
    });
    insertWatchRecord(driver, {
      id: "clip_end",
      courseId: "union_course",
      episodeId: "clip_ep",
      watchedOn: "2026-12-02",
      startSec: 100,
      endSec: 2000,
    });
    insertWatchRecord(driver, {
      id: "zero_duration",
      courseId: "union_course",
      episodeId: "zero_ep",
      watchedOn: "2026-12-02",
      startSec: 0,
      endSec: 100,
    });
    insertWatchRecord(driver, {
      id: "beyond_duration",
      courseId: "union_course",
      episodeId: "beyond_ep",
      watchedOn: "2026-12-02",
      startSec: 400,
      endSec: 500,
    });

    const summary = getStats(driver, TODAY);
    assert.equal(summary.totalDurationSec, 1500);
    assert.equal(summary.weekDurationSec, 1500);
    assert.equal(summary.monthDurationSec, 1500);
    assert.equal(summary.courses.length, 1);
    assert.equal(summary.courses[0].totalDurationSec, 1500);
    assert.equal(summary.courses[0].weekDurationSec, 1500);
    assert.equal(summary.courses[0].monthDurationSec, 1500);
    for (const duration of [
      summary.totalDurationSec,
      summary.weekDurationSec,
      summary.monthDurationSec,
      summary.courses[0].totalDurationSec,
      summary.courses[0].weekDurationSec,
      summary.courses[0].monthDurationSec,
    ]) {
      assert.equal(Number.isInteger(duration), true);
      assert.equal(duration >= 0, true);
    }
  } finally {
    driver.close();
  }
});

test("零记录课程保留、隐藏课程排除且排序稳定", () => {
  const driver = createTestDb();
  try {
    const courses = [
      ["sort_newer", "较新", "2026-11-03", 300],
      ["sort_alpha", "Au", "2026-11-02", 300],
      ["sort_beta", "Beta", "2026-11-02", 300],
      ["sort_lower", "较低", "2026-11-05", 100],
    ] as const;
    for (const [courseId, title, updatedAt, durationSec] of courses) {
      insertCourse(driver, courseId, { title });
      insertEpisode(driver, `${courseId}_ep`, courseId, {
        durationSec,
      });
      insertWatchRecord(driver, {
        id: `${courseId}_record`,
        courseId,
        episodeId: `${courseId}_ep`,
        watchedOn: "2026-12-01",
        startSec: 0,
        endSec: durationSec,
      });
      setCourseUpdatedAt(driver, courseId, updatedAt);
    }

    insertCourse(driver, "sort_empty", { title: "无记录" });
    setCourseUpdatedAt(driver, "sort_empty", "2026-11-06");

    insertCourse(driver, "sort_hidden", {
      title: "隐藏",
      deletedAt: TIMESTAMP,
    });
    insertEpisode(driver, "sort_hidden_ep", "sort_hidden", {
      durationSec: 900,
    });
    insertWatchRecord(driver, {
      id: "sort_hidden_record",
      courseId: "sort_hidden",
      episodeId: "sort_hidden_ep",
      watchedOn: "2026-12-01",
      startSec: 0,
      endSec: 900,
    });

    const summary = getStats(driver, TODAY);
    assert.equal(summary.totalDurationSec, 1000);
    assert.equal(summary.weekDurationSec, 1000);
    assert.equal(summary.monthDurationSec, 1000);
    assert.deepEqual(
      summary.courses.map((course) => [
        course.courseId,
        course.totalDurationSec,
      ]),
      [
        ["sort_newer", 300],
        ["sort_alpha", 300],
        ["sort_beta", 300],
        ["sort_lower", 100],
        ["sort_empty", 0],
      ],
    );
    assert.equal(
      summary.courses.some((course) => course.courseId === "sort_hidden"),
      false,
    );
  } finally {
    driver.close();
  }
});

test("统计调用前后 watch_records/tasks/courses 内容不变", () => {
  const driver = createTestDb();
  try {
    insertCourse(driver, "readonly_course", { title: "只读课程" });
    insertEpisode(driver, "readonly_ep", "readonly_course", {
      durationSec: 1000,
    });
    insertPlan(driver, "readonly_plan", "readonly_course", {
      mode: "daily_episodes",
      dailyEpisodes: 1,
    });
    insertTask(
      driver,
      "readonly_task",
      "readonly_course",
      "readonly_plan",
      "readonly_ep",
      0,
      600,
      {
        status: "done",
        completedAt: TIMESTAMP,
        completedBy: "manual",
      },
    );
    insertWatchRecord(driver, {
      id: "readonly_task_record",
      courseId: "readonly_course",
      episodeId: "readonly_ep",
      watchedOn: "2026-12-01",
      startSec: 0,
      endSec: 600,
      source: "task",
      taskId: "readonly_task",
    });
    insertWatchRecord(driver, {
      id: "readonly_manual_record",
      courseId: "readonly_course",
      episodeId: "readonly_ep",
      watchedOn: "2026-12-02",
      startSec: 400,
      endSec: 1000,
    });

    const backend = createBackend(driver, { now: () => NOW });
    const before = {
      watchRecords: tableRows(driver, "watch_records"),
      tasks: tableRows(driver, "tasks"),
      courses: tableRows(driver, "courses"),
    };

    const direct = getStats(driver, TODAY);
    const fromService = backend.stats.get();

    const after = {
      watchRecords: tableRows(driver, "watch_records"),
      tasks: tableRows(driver, "tasks"),
      courses: tableRows(driver, "courses"),
    };
    assert.deepEqual(after, before);
    assert.deepEqual(fromService, direct);
    assert.equal(direct.totalDurationSec, 1000);
    assert.equal(direct.weekDurationSec, 1000);
    assert.equal(direct.monthDurationSec, 1000);
  } finally {
    driver.close();
  }
});

test("跨年周与 Jan 1 月边界正确", () => {
  const driver = createTestDb();
  try {
    const now = new Date("2027-01-01T04:00:00.000Z");
    insertCourse(driver, "year_course", { title: "跨年课程" });
    insertEpisode(driver, "year_ep", "year_course", {
      durationSec: 1000,
    });
    insertWatchRecord(driver, {
      id: "year_dec_31",
      courseId: "year_course",
      episodeId: "year_ep",
      watchedOn: "2026-12-31",
      startSec: 0,
      endSec: 100,
    });
    insertWatchRecord(driver, {
      id: "year_jan_1",
      courseId: "year_course",
      episodeId: "year_ep",
      watchedOn: "2027-01-01",
      startSec: 100,
      endSec: 200,
    });

    const summary = createStatsService(driver, () => now).get();
    assert.deepEqual(
      {
        today: summary.today,
        weekStart: summary.weekStart,
        weekEnd: summary.weekEnd,
        monthStart: summary.monthStart,
        monthEnd: summary.monthEnd,
        totalDurationSec: summary.totalDurationSec,
        weekDurationSec: summary.weekDurationSec,
        monthDurationSec: summary.monthDurationSec,
      },
      {
        today: "2027-01-01",
        weekStart: "2026-12-28",
        weekEnd: "2027-01-03",
        monthStart: "2027-01-01",
        monthEnd: "2027-01-31",
        totalDurationSec: 200,
        weekDurationSec: 200,
        monthDurationSec: 100,
      },
    );
  } finally {
    driver.close();
  }
});
