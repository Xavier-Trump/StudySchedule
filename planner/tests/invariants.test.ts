import test from "node:test";
import assert from "node:assert/strict";
import { addDays, weekdayIso } from "../src/date.ts";
import { PlannerError } from "../src/errors.ts";
import { buildPlanState } from "../src/planState.ts";
import { coverageOk, planCourse } from "../src/planner.ts";
import { assertSupersessionCoverage, buildSupersessionMappings } from "../src/mapping.ts";
import { dailyBudgetSec } from "../src/numeric.ts";
import { advancePosition, visibleTasksForDay } from "../src/visibility.ts";
import {
  TODAY,
  allTasks,
  course,
  episode,
  minutesParams,
  task,
} from "./helpers.ts";
import type { PlanPreview } from "../src/types.ts";
import type { PlannerInput } from "../src/types.ts";

function errorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof PlannerError) return error.code;
    throw error;
  }
  throw new Error("expected function to throw");
}

function assertNoTaskOverlap(preview: PlanPreview): void {
  const byEpisode = new Map<string, Array<{ start: number; end: number }>>();
  for (const day of preview.days) {
    for (const item of day.tasks) {
      const list = byEpisode.get(item.episodeId) ?? [];
      list.push({ start: item.startSec, end: item.endSec });
      byEpisode.set(item.episodeId, list);
    }
  }
  for (const intervals of byEpisode.values()) {
    intervals.sort((a, b) => a.start - b.start);
    for (let index = 1; index < intervals.length; index += 1) {
      assert.ok(
        intervals[index].start >= intervals[index - 1].end,
        "同一集的计划任务不能重叠",
      );
    }
  }
}

test("I1 非法区间被拒绝", () => {
  const input = course([
    episode("ep_1", 1, 100, {
      tasks: [task("t_bad", "ep_1", 10, 10)],
    }),
  ]);
  assert.equal(
    errorCode(() => buildPlanState(input)),
    "VALIDATION_FAILED",
  );
});

test("I2 同一集任务重叠被拒绝", () => {
  const input = course([
    episode("ep_1", 1, 200, {
      tasks: [
        task("t_1", "ep_1", 0, 100),
        task("t_2", "ep_1", 50, 200),
      ],
    }),
  ]);
  assert.equal(
    errorCode(() => buildPlanState(input)),
    "UNRESOLVED_OVERLAP",
  );
});

test("I3/I4 随机生成 1000 组计划：无重叠、无遗漏、每日预算不超", () => {
  let seed = 0x12345678;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  for (let scenario = 0; scenario < 1000; scenario += 1) {
    const episodeCount = 1 + Math.floor(random() * 4);
    const episodes = [];
    let expectedSeconds = 0;
    for (let index = 0; index < episodeCount; index += 1) {
      const duration = 60 + Math.floor(random() * 3900);
      expectedSeconds += duration;
      episodes.push(episode(`ep_${index}`, index + 1, duration));
    }
    const dailyMinutes = 1 + Math.floor(random() * 60);
    const preview = planCourse({
      today: TODAY,
      course: course(episodes),
      params: minutesParams(dailyMinutes),
    });

    assert.equal(preview.coverageOk, true);
    assert.equal(
      preview.days.reduce((total, day) => total + day.totalVideoSec, 0),
      expectedSeconds,
    );
    assertNoTaskOverlap(preview);
    for (const day of preview.days) {
      assert.ok(day.totalVideoSec <= dailyMinutes * 60);
    }
  }
});

test("I5 休息日和 skipDates 不生成新任务", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 3600)]),
    params: minutesParams(10, {
      restWeekdays: [weekdayIso(TODAY)],
      skipDates: [addDays(TODAY, 2)],
    }),
  });
  for (const day of preview.days) {
    assert.notEqual(weekdayIso(day.date), weekdayIso(TODAY));
    assert.notEqual(day.date, addDays(TODAY, 2));
  }
});

test("I4 倍速/笔记系数预算用 milli 整数计算，只向下取整一次", () => {
  const params = minutesParams(45, { speed: 1.5, noteFactor: 1.3 });
  const budget = dailyBudgetSec(45, 1.5, 1.3);
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 6000)]),
    params,
  });
  assert.equal(budget, Math.floor((45 * 60 * 1500) / 1300));
  assert.ok(preview.days.every((day) => day.totalVideoSec <= budget));
});

test("I6 startDate 之前不生成任务", () => {
  const startDate = addDays(TODAY, 10);
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 600)]),
    params: minutesParams(10, { startDate }),
  });
  assert.ok(preview.days.every((day) => day.date >= startDate));
  assert.equal(preview.effectiveStartDate, startDate);
});

test("I7 重排输入冻结 done/skipped，且不修改输入对象", () => {
  const done = task("t_done", "ep_1", 0, 600, "done", {
    scheduledDate: "2026-11-20",
    plannedDate: "2026-11-20",
  });
  const skipped = task("t_skip", "ep_1", 600, 900, "skipped", {
    scheduledDate: "2026-11-21",
    plannedDate: "2026-11-21",
  });
  const pending = task("t_pending", "ep_1", 900, 1200);
  const input = course([
    episode("ep_1", 1, 1800, {
      tasks: [done, skipped, pending],
    }),
  ]);
  const before = JSON.parse(JSON.stringify(input));
  const state = buildPlanState(input);
  assert.deepEqual(
    state.keepTaskIds.sort(),
    ["t_done", "t_skip"].sort(),
  );
  assert.deepEqual(state.supersedeTaskIds, ["t_pending"]);
  assert.deepEqual(input, before);
  assert.deepEqual(
    state.segments.map((segment) => ({
      startSec: segment.startSec,
      endSec: segment.endSec,
      originTaskId: segment.originTaskId,
    })),
    [
      { startSec: 900, endSec: 1200, originTaskId: "t_pending" },
      { startSec: 1200, endSec: 1800, originTaskId: null },
    ],
  );
});

test("I8 新旧任务替代映射精确覆盖，新任务来源唯一", () => {
  const replan = course([
    episode("ep_1", 1, 1800, {
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const replanPreview = planCourse({
    today: TODAY,
    course: replan,
    params: minutesParams(10),
    positionPolicy: "replan_full",
  });
  const mappings = assertSupersessionCoverage(replan, replanPreview);
  assert.ok(mappings.length >= 2);
  assert.ok(mappings.every((item) => item.oldTaskId === "t_old"));
  assert.equal(new Set(mappings.map((item) => item.newTaskId)).size, mappings.length);

  const split = course([
    episode("ep_1", 1, 1800, {
      positionSec: 600,
      tasks: [task("t_split", "ep_1", 0, 1800)],
    }),
  ]);
  const splitPreview = planCourse({
    today: TODAY,
    course: split,
    params: minutesParams(10),
    positionPolicy: "split_at_position",
  });
  const splitMappings = assertSupersessionCoverage(split, splitPreview);
  assert.equal(splitPreview.splitDoneTasks.length, 1);
  assert.ok(
    splitMappings.some(
      (item) =>
        item.oldTaskId === "t_split" &&
        item.newTaskId === splitPreview.splitDoneTasks[0].previewId,
    ),
  );
});

test("I8 相邻 pending 与 unscheduled 边界不被合并", () => {
  const input = course([
    episode("ep_1", 1, 3600, {
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(60),
  });
  assert.equal(preview.days[0].tasks.length, 2);
  assert.deepEqual(
    preview.days[0].tasks.map((item) => item.originTaskId),
    ["t_old", null],
  );
  assertSupersessionCoverage(input, preview);
});

test("I8 四个 pending 分支都保留 originTaskId", () => {
  const splitInput = course([
    episode("ep_1", 1, 600, {
      positionSec: 0,
      tasks: [task("t_1", "ep_1", 0, 600)],
    }),
    episode("ep_2", 2, 800, {
      positionSec: 300,
      tasks: [task("t_2", "ep_2", 200, 600)],
    }),
    episode("ep_3", 3, 800, {
      positionSec: 700,
      tasks: [task("t_3", "ep_3", 200, 600)],
    }),
  ]);
  const splitState = buildPlanState(splitInput, {
    positionPolicy: "split_at_position",
  });
  for (const id of ["t_1", "t_2", "t_3"]) {
    assert.ok(
      splitState.segments.some((segment) => segment.originTaskId === id),
      `${id} 的 pending 分支必须保留来源`,
    );
  }
  assert.ok(
    splitState.splitDoneTasks.some((split) => split.oldTaskId === "t_2"),
  );
  assert.ok(
    splitState.positionIssues.some(
      (issue) => issue.taskId === "t_3" && issue.kind === "FULLY_PASSED",
    ),
  );

  const replanState = buildPlanState(
    course([
      episode("ep_4", 4, 600, {
        tasks: [task("t_4", "ep_4", 0, 600)],
      }),
    ]),
    { positionPolicy: "replan_full" },
  );
  assert.deepEqual(
    replanState.segments.map((segment) => segment.originTaskId),
    ["t_4"],
  );
});

test("M0 覆盖率守卫拒绝伪造重叠、遗漏接管与跨集来源", () => {
  const input = course([
    episode("ep_1", 1, 3600, {
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(60),
  });
  assert.equal(preview.days[0].tasks.length, 2);
  assert.doesNotThrow(() => assertSupersessionCoverage(input, preview));

  const overlap = structuredClone(preview);
  const first = overlap.days[0].tasks[0];
  overlap.days[0].tasks = [
    { ...first, previewId: "overlap_a", startSec: 0, endSec: 1200 },
    { ...first, previewId: "overlap_b", startSec: 600, endSec: 1800 },
    overlap.days[0].tasks[1],
  ];
  assert.equal(
    errorCode(() => assertSupersessionCoverage(input, overlap)),
    "COVERAGE_MISMATCH",
  );

  const omitted = structuredClone(preview);
  omitted.supersedeTaskIds = [];
  omitted.days[0].tasks = [
    {
      ...overlap.days[0].tasks[0],
      previewId: "omitted",
      startSec: 0,
      endSec: 3600,
      originTaskId: null,
    },
  ];
  assert.equal(
    errorCode(() => assertSupersessionCoverage(input, omitted)),
    "COVERAGE_MISMATCH",
  );

  const crossEpisode = structuredClone(preview);
  crossEpisode.days[0].tasks[0].episodeId = "ep_other";
  assert.equal(
    errorCode(() => assertSupersessionCoverage(input, crossEpisode)),
    "COVERAGE_MISMATCH",
  );
});

test("M0 覆盖率守卫强制 positionPolicy、split 和 clipped 元数据", () => {
  const splitInput = course([
    episode("ep_1", 1, 1800, {
      positionSec: 600,
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const splitPreview = planCourse({
    today: TODAY,
    course: splitInput,
    params: minutesParams(10),
    positionPolicy: "split_at_position",
  });
  assert.equal(splitPreview.splitDoneTasks.length, 1);
  const missingSplit = structuredClone(splitPreview);
  missingSplit.splitDoneTasks = [];
  assert.equal(
    errorCode(() =>
      assertSupersessionCoverage(splitInput, missingSplit, "split_at_position"),
    ),
    "COVERAGE_MISMATCH",
  );

  const clipInput = course([
    episode("ep_1", 1, 2400, {
      tasks: [task("t_old", "ep_1", 0, 3000)],
    }),
  ]);
  const clipPreview = planCourse({
    today: TODAY,
    course: clipInput,
    params: minutesParams(40),
  });
  assert.equal(clipPreview.clippedTasks.length, 1);
  const missingClip = structuredClone(clipPreview);
  missingClip.clippedTasks = [];
  assert.equal(
    errorCode(() => assertSupersessionCoverage(clipInput, missingClip)),
    "COVERAGE_MISMATCH",
  );
});

test("M0 coverageOk 拒绝越界伪造任务，而不是静默过滤", () => {
  const input = course([episode("ep_1", 1, 600)]);
  const state = buildPlanState(input);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
  });
  const forgedDays = structuredClone(preview.days);
  forgedDays[0].tasks.push({
    previewId: "forged_extra",
    episodeId: "ep_1",
    ordinal: 1,
    startSec: 1000,
    endSec: 1100,
    plannedMinutes: 2,
    originTaskId: null,
    overdue: false,
  });
  assert.equal(coverageOk(input, state, forgedDays), false);
});

test("M0 coverageOk 将越界历史任务裁空后忽略，不误杀合法计划", () => {
  const input = course([
    episode("ep_1", 1, 311, {
      tasks: [
        task("t_done", "ep_1", 0, 258, "done"),
        task("t_pending", "ep_1", 301, 647),
        task("t_skipped", "ep_1", 647, 825, "skipped"),
      ],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(7),
  });
  assert.equal(preview.coverageOk, true);
  assert.ok(
    preview.days.some((day) =>
      day.tasks.some(
        (item) =>
          item.startSec === 258 &&
          item.endSec === 301 &&
          item.originTaskId === null,
      ),
    ),
  );
});

test("M0 split_at_position 拒绝缺失 plannedMinutes 快照", () => {
  const splitTask = task("t_old", "ep_1", 0, 1800);
  delete (splitTask as { plannedMinutes?: number }).plannedMinutes;
  const input = course([
    episode("ep_1", 1, 1800, {
      positionSec: 600,
      tasks: [splitTask],
    }),
  ]);
  assert.equal(
    errorCode(() =>
      buildPlanState(input, { positionPolicy: "split_at_position" }),
    ),
    "VALIDATION_FAILED",
  );
});

test("M0 输入校验拒绝非法状态、归属、空 ID 与缺失参数", () => {
  const unknownStatus = course([
    episode("ep_1", 1, 600, {
      tasks: [
        {
          ...task("t_1", "ep_1", 0, 600),
          status: "paused" as never,
        },
      ],
    }),
  ]);
  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: unknownStatus,
        params: minutesParams(10),
      }),
    ),
    "VALIDATION_FAILED",
  );

  const wrongEpisode = course([
    episode("ep_1", 1, 600, {
      tasks: [task("t_1", "ep_2", 0, 600)],
    }),
  ]);
  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: wrongEpisode,
        params: minutesParams(10),
      }),
    ),
    "VALIDATION_FAILED",
  );

  const emptyId = course([episode("", 1, 600)]);
  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: emptyId,
        params: minutesParams(10),
      }),
    ),
    "VALIDATION_FAILED",
  );

  const malformedEpisode = course([]);
  (malformedEpisode.episodes as unknown[]).push(null);
  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: malformedEpisode,
        params: minutesParams(10),
      }),
    ),
    "VALIDATION_FAILED",
  );

  const stringNumber = {
    ...minutesParams(10),
    dailyMinutes: "10",
  } as unknown as PlannerInput["params"];
  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: course([episode("ep_1", 1, 600)]),
        params: stringNumber,
      }),
    ),
    "VALIDATION_FAILED",
  );

  const stringWeekday = {
    ...minutesParams(10),
    restWeekdays: ["3"],
  } as unknown as PlannerInput["params"];
  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: course([episode("ep_1", 1, 600)]),
        params: stringWeekday,
      }),
    ),
    "VALIDATION_FAILED",
  );

  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: course([episode("ep_1", 1, 600)]),
      } as unknown as PlannerInput),
    ),
    "VALIDATION_FAILED",
  );
});

test("M0 最小每日分钟按 milli 整数计算，不受浮点误差误拒", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 600)]),
    params: minutesParams(3, { speed: 0.563, noteFactor: 1.689 }),
  });
  assert.equal(preview.effectiveDailyMinutes, 3);
  assert.equal(preview.days[0].totalVideoSec, 60);
});

test("I9 相同输入输出逐字段一致", () => {
  const input = {
    today: TODAY,
    course: course([
      episode("ep_1", 1, 2700),
      episode("ep_2", 2, 1800),
    ]),
    params: minutesParams(35, { restWeekdays: [7] }),
  };
  assert.deepEqual(planCourse(input), planCourse(input));
});

test("I10 不足 60 秒的尾段必须保留", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 61)]),
    params: minutesParams(1),
  });
  assert.equal(preview.days.length, 2);
  assert.equal(preview.days[0].tasks[0].endSec, 60);
  assert.equal(preview.days[1].tasks[0].startSec, 60);
  assert.equal(preview.days[1].tasks[0].endSec, 61);
});

test("I11 续播位置只增不减", () => {
  const ep = episode("ep_1", 1, 1800, { positionSec: 600 });
  assert.equal(advancePosition(ep, 300), 600);
  assert.equal(advancePosition(ep, 900), 900);
});

test("I12 日期按本地日历计算，不产生 UTC 漂移", () => {
  assert.equal(addDays("2024-02-28", 1), "2024-02-29");
  assert.equal(addDays("2024-02-28", 2), "2024-03-01");
  assert.equal(weekdayIso("2026-11-25"), 3);
  assert.equal(weekdayIso("2026-11-29"), 7);
});

test("I13 守卫耗尽必须报 PLAN_TOO_LONG，不返回截断计划", () => {
  const episodes = Array.from({ length: 100 }, (_, index) =>
    episode(`ep_${index}`, index + 1, 3601),
  );
  assert.equal(
    errorCode(() =>
      planCourse({
        today: TODAY,
        course: course(episodes),
        params: minutesParams(1),
      }),
    ),
    "PLAN_TOO_LONG",
  );
});

test("I14 某日查询跨计划合并，排除 superseded 与软删除课程", () => {
  const done = task("t_done", "ep_1", 0, 600, "done", {
    scheduledDate: TODAY,
    plannedDate: "2026-11-01",
  });
  const pending = task("t_pending", "ep_2", 0, 600, "pending");
  const superseded = task("t_super", "ep_3", 0, 600, "superseded");
  const live = course([
    episode("ep_1", 1, 600, { tasks: [done] }),
    episode("ep_2", 2, 600, { tasks: [pending] }),
    episode("ep_3", 3, 600, { tasks: [superseded] }),
  ]);
  const deleted = course(
    [episode("ep_9", 1, 600, { tasks: [task("t_deleted", "ep_9", 0, 600)] })],
    { id: "c_deleted", deleted: true },
  );
  const visible = visibleTasksForDay([live, deleted], TODAY);
  assert.deepEqual(
    visible.map((item) => item.task.id).sort(),
    ["t_done", "t_pending"].sort(),
  );
});

test("buildSupersessionMappings 拒绝一个新任务映射两个旧任务", () => {
  const fake = {
    positionPolicy: "replan_full",
    mode: "daily_minutes",
    effectiveStartDate: TODAY,
    effectiveDailyMinutes: 30,
    days: [
      {
        date: TODAY,
        tasks: [
          {
            previewId: "same",
            episodeId: "ep_1",
            ordinal: 1,
            startSec: 0,
            endSec: 600,
            plannedMinutes: 10,
            originTaskId: "old_a",
            overdue: false,
          },
          {
            previewId: "same",
            episodeId: "ep_1",
            ordinal: 1,
            startSec: 600,
            endSec: 1200,
            plannedMinutes: 10,
            originTaskId: "old_b",
            overdue: false,
          },
        ],
        totalVideoSec: 1200,
        totalMinutes: 20,
      },
    ],
    finishDate: TODAY,
    feasible: true,
    requiredDailyMinutes: 30,
    coverageOk: true,
    warnings: [],
    splitDoneTasks: [],
    clippedTasks: [],
    blockedTasks: [],
    positionIssues: [],
    keepTaskIds: [],
    supersedeTaskIds: ["old_a", "old_b"],
  } as unknown as PlanPreview;
  assert.equal(
    errorCode(() => buildSupersessionMappings(fake)),
    "COVERAGE_MISMATCH",
  );

  const duplicatePair = structuredClone(fake);
  duplicatePair.supersedeTaskIds = ["old_a"];
  duplicatePair.days[0].tasks[1].originTaskId = "old_a";
  assert.equal(
    errorCode(() => buildSupersessionMappings(duplicatePair)),
    "COVERAGE_MISMATCH",
  );
});

test("allTasks helper sanity", () => {
  const input = course([
    episode("ep_1", 1, 60, { tasks: [task("t_1", "ep_1", 0, 60)] }),
  ]);
  assert.equal(allTasks(input).length, 1);
});
