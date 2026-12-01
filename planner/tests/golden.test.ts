import test from "node:test";
import assert from "node:assert/strict";
import { addDays } from "../src/date.ts";
import { PlannerError } from "../src/errors.ts";
import { planCourse } from "../src/planner.ts";
import { buildPlanState } from "../src/planState.ts";
import {
  assertSupersessionCoverage,
  buildSupersessionMappings,
} from "../src/mapping.ts";
import { exportSupersessionBundle, importSupersessionBundle } from "../src/backup.ts";
import { materializePreview } from "../src/materialize.ts";
import { dailyOverloadWarnings } from "../src/overload.ts";
import { PreviewRegistry, computePreviewHash } from "../src/preview.ts";
import { applyRefresh, snapshotTasks } from "../src/refresh.ts";
import { buildDeepLinks, resumeSec } from "../src/visibility.ts";
import { visibleTasksForDay } from "../src/visibility.ts";
import {
  TODAY,
  course,
  deadlineParams,
  episode,
  episodeParams,
  minutesParams,
  task,
} from "./helpers.ts";
import type { PlanParams, PlannerInput } from "../src/types.ts";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof PlannerError) return error.code;
    throw error;
  }
  throw new Error("expected throw");
}

test("黄金 1：单集 90 分钟、每天 45 分钟 -> 两天各 45 分钟", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 5400)]),
    params: minutesParams(45),
  });
  assert.equal(preview.days.length, 2);
  assert.deepEqual(
    preview.days.map((day) => day.totalVideoSec),
    [2700, 2700],
  );
});

test("黄金 2：61 秒、每日 60 秒 -> 60 秒 + 1 秒尾段", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 61)]),
    params: minutesParams(1),
  });
  assert.equal(preview.days.length, 2);
  assert.deepEqual(
    preview.days.map((day) => day.totalVideoSec),
    [60, 1],
  );
});

test("黄金 3：30 秒 + 120 秒、每日 60 秒 -> 30/60/60，不跨集硬凑", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([
      episode("ep_1", 1, 30),
      episode("ep_2", 2, 120),
    ]),
    params: minutesParams(1),
  });
  assert.equal(preview.days.length, 3);
  assert.deepEqual(
    preview.days.map((day) => day.totalVideoSec),
    [30, 60, 60],
  );
});

test("黄金 4：每日 2 集遇 3 小时 1 分超长集 -> 按集数装 2 集并告警", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 10860), episode("ep_2", 2, 120)]),
    params: episodeParams(2),
  });
  assert.equal(preview.days[0].tasks.length, 2);
  assert.ok(
    preview.warnings.some((item) => item.code === "LONG_EPISODE"),
  );
});

test("黄金 5/37：截止 10 天、20 小时、上限 90 -> required=120 且超期", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 72000)]),
    params: deadlineParams("2026-12-04", 90),
  });
  assert.equal(preview.feasible, false);
  assert.equal(preview.requiredDailyMinutes, 120);
  assert.equal(preview.effectiveDailyMinutes, 90);
  assert.ok(preview.days.some((day) => day.tasks.some((item) => item.overdue)));
  assert.ok(
    preview.warnings.some((item) => item.code === "DEADLINE_INFEASIBLE"),
  );
});

test("黄金 6/23：刷新只更新元数据与 plan_stale，不写任务", () => {
  const input = course([
    episode("ep_1", 1, 600, {
      videoKey: "BV1M0M0M0M0M:1",
      tasks: [task("t_1", "ep_1", 0, 600)],
    }),
  ]);
  const beforeTasks = snapshotTasks(input);
  const refreshed = applyRefresh(input, [
    {
      videoKey: "BV1M0M0M0M0M:1",
      title: "更新后的第 1 集",
      durationSec: 720,
    },
    {
      videoKey: "BV1M0M0M0M0M:2",
      title: "新增第 2 集",
      durationSec: 600,
    },
    {
      videoKey: "BV1M0M0M0M0M:3",
      title: "新增第 3 集",
      durationSec: 900,
    },
  ]);
  assert.equal(refreshed.diff.added.length, 2);
  assert.equal(refreshed.diff.durationChanged.length, 1);
  assert.equal(refreshed.planStale, true);
  assert.equal(snapshotTasks(refreshed.course), beforeTasks);
  assert.ok(
    !refreshed.course.episodes.some(
      (item) => item.videoKey === "BV1M0M0M0M0M:2" && (item.tasks ?? []).length > 0,
    ),
  );
});

test("黄金 7/27：时长缩短部分越界 -> 裁剪重排", () => {
  const input = course([
    episode("ep_1", 1, 2400, {
      tasks: [task("t_old", "ep_1", 0, 3000)],
    }),
  ]);
  const state = buildPlanState(input);
  assert.equal(state.blockedTasks.length, 0);
  assert.equal(state.clippedTasks.length, 1);
  assert.deepEqual(
    state.segments.map((segment) => [segment.startSec, segment.endSec]),
    [[0, 2400]],
  );
  assert.deepEqual(state.supersedeTaskIds, ["t_old"]);
});

test("黄金 8：split_at_position 生成 done 前缀 + pending 后缀", () => {
  const input = course([
    episode("ep_1", 1, 1800, {
      positionSec: 600,
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
    positionPolicy: "split_at_position",
  });
  assert.equal(preview.splitDoneTasks.length, 1);
  assert.deepEqual(
    [
      preview.splitDoneTasks[0].startSec,
      preview.splitDoneTasks[0].endSec,
    ],
    [0, 600],
  );
  assert.ok(preview.days[0].tasks[0].startSec >= 600);
  assert.ok(preview.coverageOk);
});

test("黄金 9：replan_full 不生成未确认 done 前缀", () => {
  const input = course([
    episode("ep_1", 1, 1800, {
      positionSec: 600,
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
    positionPolicy: "replan_full",
  });
  assert.equal(preview.splitDoneTasks.length, 0);
  assert.ok(preview.coverageOk);
});

test("黄金 10：过去 pending 被从今天接管", () => {
  const input = course([
    episode("ep_1", 1, 3600, {
      tasks: [task("t_old", "ep_1", 0, 3600, "pending", {
        scheduledDate: "2026-11-20",
        plannedDate: "2026-11-20",
      })],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(30),
  });
  assert.equal(preview.days[0].date, TODAY);
  assert.ok(preview.supersedeTaskIds.includes("t_old"));
  assert.ok(
    preview.warnings.some((item) => item.code === "OVERDUE_TASKS_REPLANNED"),
  );
});

test("黄金 11/22：archived plan 中 reopen 的 pending 仍在今日页可见", () => {
  const archived = course(
    [
      episode("ep_1", 1, 600, {
        tasks: [
          task("t_reopened", "ep_1", 0, 600, "pending", {
            plannedDate: "2026-11-01",
            scheduledDate: TODAY,
          }),
        ],
      }),
    ],
    { activePlanVersion: 7, version: 8 },
  );
  assert.deepEqual(
    visibleTasksForDay([archived], TODAY).map((item) => item.task.id),
    ["t_reopened"],
  );
});

test("黄金 12：预览跨日过期", () => {
  const registry = new PreviewRegistry();
  const base = inputWithPending();
  const { changeId } = registry.issue(base, new Date("2026-11-25T12:00:00+08:00"));
  const nextDay = { ...base, today: "2026-11-26" };
  assert.equal(
    codeOf(() =>
      registry.apply(
        changeId,
        "key_1",
        nextDay,
        new Date("2026-11-25T12:01:00+08:00"),
      ),
    ),
    "PREVIEW_EXPIRED",
  );
});

test("黄金 13/32：手动课程无 bvid 或区间越界 -> 深链为空", () => {
  const manualEpisode = episode("ep_1", 1, 1800);
  const taskItem = task("t_1", "ep_1", 0, 600);
  assert.equal(resumeSec(taskItem, manualEpisode), 0);
  assert.deepEqual(buildDeepLinks(taskItem, manualEpisode), {
    resumeSec: null,
    appScheme: null,
    playUrl: null,
  });

  const shrunk = episode("ep_2", 2, 40);
  const beyond = task("t_2", "ep_2", 45, 60);
  assert.equal(resumeSec(beyond, shrunk), null);
  assert.equal(buildDeepLinks(beyond, shrunk).playUrl, null);
});

test("黄金 14：同 changeId + 同幂等键重放，换键拒绝", () => {
  const registry = new PreviewRegistry();
  const input = inputWithPending();
  const now = new Date("2026-11-25T12:00:00+08:00");
  const { changeId } = registry.issue(input, now);
  const first = registry.apply(changeId, "key_1", input, now);
  const replay = registry.apply(changeId, "key_1", input, now);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.deepEqual(first.result, replay.result);

  const changed = structuredClone(input);
  changed.course.episodes[0].positionSec = 120;
  const lateReplay = registry.apply(
    changeId,
    "key_1",
    input,
    new Date(now.getTime() + 11 * 60 * 1000),
  );
  assert.equal(lateReplay.replayed, true);
  assert.deepEqual(lateReplay.result, first.result);
  assert.equal(
    codeOf(() =>
      registry.apply(
        changeId,
        "key_1",
        changed,
        new Date(now.getTime() + 11 * 60 * 1000),
      ),
    ),
    "IDEMPOTENCY_CONFLICT",
  );
  assert.equal(
    codeOf(() => registry.apply(changeId, "key_2", input, now)),
    "PREVIEW_EXPIRED",
  );
});

test("黄金 15/29：无工作日优先于截止日期错误", () => {
  assert.equal(
    codeOf(() =>
      planCourse({
        today: TODAY,
        course: course([episode("ep_1", 1, 60)]),
        params: deadlineParams("2026-11-20", 30, {
          restWeekdays: [1, 2, 3, 4, 5, 6, 7],
        }),
      }),
    ),
    "NO_WORKDAYS",
  );
});

test("黄金 16：已有 1–5 集 done，只重排 6–10 集", () => {
  const episodes = [];
  for (let index = 1; index <= 10; index += 1) {
    const duration = 600;
    const tasks =
      index <= 5
        ? [task(`t_done_${index}`, `ep_${index}`, 0, duration, "done")]
        : [task(`t_pending_${index}`, `ep_${index}`, 0, duration)];
    episodes.push(
      episode(`ep_${index}`, index, duration, { tasks }),
    );
  }
  const preview = planCourse({
    today: TODAY,
    course: course(episodes),
    params: minutesParams(10),
  });
  const plannedEpisodes = new Set(
    preview.days.flatMap((day) => day.tasks.map((item) => item.episodeId)),
  );
  for (let index = 1; index <= 5; index += 1) {
    assert.ok(!plannedEpisodes.has(`ep_${index}`));
  }
  for (let index = 6; index <= 10; index += 1) {
    assert.ok(plannedEpisodes.has(`ep_${index}`));
  }
  assert.equal(preview.keepTaskIds.length, 5);
});

test("黄金 17：全部 done 后新增集仍可重排", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([
      episode("ep_1", 1, 600, {
        tasks: [task("t_1", "ep_1", 0, 600, "done")],
      }),
      episode("ep_2", 2, 600),
    ]),
    params: minutesParams(10),
  });
  assert.ok(preview.days.some((day) => day.tasks.some((item) => item.episodeId === "ep_2")));
  assert.ok(!preview.days.some((day) => day.tasks.some((item) => item.episodeId === "ep_1")));
  assert.ok(preview.coverageOk);
});

test("黄金 18/19：不可用/被排除集的 pending 保留为 blocked", () => {
  const input = course([
    episode("ep_1", 1, 600, {
      available: false,
      tasks: [task("t_unavailable", "ep_1", 0, 600)],
    }),
    episode("ep_2", 2, 600, {
      excludedFromPlan: true,
      tasks: [task("t_excluded", "ep_2", 0, 600)],
    }),
    episode("ep_3", 3, 600),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
  });
  assert.deepEqual(
    preview.blockedTasks.map((item) => item.taskId).sort(),
    ["t_excluded", "t_unavailable"].sort(),
  );
  assert.ok(!preview.supersedeTaskIds.includes("t_unavailable"));
  assert.ok(!preview.supersedeTaskIds.includes("t_excluded"));
  assert.ok(preview.days.some((day) => day.tasks.some((item) => item.episodeId === "ep_3")));
});

test("黄金 20：完全超出新时长的 pending -> blocked", () => {
  const state = buildPlanState(
    course([
      episode("ep_1", 1, 40, {
        tasks: [task("t_old", "ep_1", 45, 60)],
      }),
    ]),
  );
  assert.deepEqual(state.blockedTasks, [
    {
      taskId: "t_old",
      episodeId: "ep_1",
      reason: "DURATION_CHANGED",
      startSec: 45,
      endSec: 60,
    },
  ]);
  assert.equal(state.segments.length, 1);
  assert.deepEqual(
    [state.segments[0].startSec, state.segments[0].endSec],
    [0, 40],
  );
});

test("黄金 21：集数模式把半集剩余内容算作 1 集", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([
      episode("ep_1", 1, 1800, {
        tasks: [
          task("t_done", "ep_1", 0, 900, "done"),
          task("t_pending", "ep_1", 900, 1800),
        ],
      }),
      episode("ep_2", 2, 600),
    ]),
    params: episodeParams(1),
  });
  assert.equal(preview.days.length, 2);
  assert.deepEqual(
    preview.days[0].tasks.map((item) => [item.startSec, item.endSec]),
    [[900, 1800]],
  );
});

test("黄金 24：split preview 的 done 前缀可物化查询", () => {
  const input = course([
    episode("ep_1", 1, 1800, {
      positionSec: 600,
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
    positionPolicy: "split_at_position",
  });
  const materialized = materializePreview(preview);
  assert.equal(materialized.splitDone.length, 1);
  assert.equal(materialized.splitDone[0].status, "done");
  assert.deepEqual(
    [materialized.splitDone[0].startSec, materialized.splitDone[0].endSec],
    [0, 600],
  );
});

test("黄金 25：同集多个 pending 逐个处理，不生成跨任务 done 前缀", () => {
  const state = buildPlanState(
    course([
      episode("ep_1", 1, 5400, {
        positionSec: 3000,
        tasks: [
          task("t_1", "ep_1", 0, 2700),
          task("t_2", "ep_1", 2700, 5400),
        ],
      }),
    ]),
    { positionPolicy: "split_at_position" },
  );
  assert.equal(state.splitDoneTasks.length, 1);
  assert.equal(state.splitDoneTasks[0].oldTaskId, "t_2");
  assert.deepEqual(
    [state.splitDoneTasks[0].startSec, state.splitDoneTasks[0].endSec],
    [2700, 3000],
  );
  assert.ok(
    state.positionIssues.some(
      (item) => item.taskId === "t_1" && item.kind === "FULLY_PASSED",
    ),
  );
  assert.ok(
    state.segments.some(
      (item) => item.startSec === 0 && item.endSec === 2700 && item.originTaskId === "t_1",
    ),
  );
});

test("黄金 26：pending 与 unscheduled 相邻也不合并", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([
      episode("ep_1", 1, 3600, {
        tasks: [task("t_old", "ep_1", 0, 1800)],
      }),
    ]),
    params: minutesParams(60),
  });
  assert.equal(preview.days[0].tasks.length, 2);
  assert.deepEqual(
    preview.days[0].tasks.map((item) => item.originTaskId),
    ["t_old", null],
  );
});

test("黄金 28：blocked 任务与新计划同日 -> DAILY_OVERLOAD", () => {
  const input = course([
    episode("ep_1", 1, 10800, {
      available: false,
      tasks: [
        task("t_blocked", "ep_1", 0, 10800, "pending", {
          plannedMinutes: 180,
          scheduledDate: TODAY,
        }),
      ],
    }),
    episode("ep_2", 2, 5400),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(90),
  });
  const warnings = dailyOverloadWarnings(preview, input, 90);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, "DAILY_OVERLOAD");
});

test("黄金 30：集数模式携带每日分钟被拒绝", () => {
  const bad = {
    ...episodeParams(2),
    dailyMinutes: 90,
  } as unknown as PlanParams;
  assert.equal(
    codeOf(() =>
      planCourse({
        today: TODAY,
        course: course([episode("ep_1", 1, 600)]),
        params: bad,
      }),
    ),
    "INVALID_PLAN_PARAMS",
  );
});

test("黄金 34：已有任务时 startDate 一律取今天并告警", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([
      episode("ep_1", 1, 600, {
        tasks: [task("t_done", "ep_1", 0, 600, "done")],
      }),
      episode("ep_2", 2, 600),
    ]),
    params: minutesParams(10, { startDate: addDays(TODAY, 30) }),
  });
  assert.equal(preview.effectiveStartDate, TODAY);
  assert.ok(
    preview.warnings.some((item) => item.code === "START_DATE_IGNORED"),
  );
});

test("黄金 35：blockedReason 按 unavailable > excluded > duration 优先级", () => {
  const state = buildPlanState(
    course([
      episode("ep_1", 1, 0, {
        available: false,
        excludedFromPlan: true,
        tasks: [task("t_1", "ep_1", 0, 60)],
      }),
      episode("ep_2", 2, 60, {
        excludedFromPlan: true,
        tasks: [task("t_2", "ep_2", 70, 80)],
      }),
    ]),
  );
  assert.deepEqual(
    state.blockedTasks.map((item) => [item.taskId, item.reason]),
    [
      ["t_1", "EPISODE_UNAVAILABLE"],
      ["t_2", "EPISODE_EXCLUDED"],
    ],
  );
});

test("黄金 36：move/progress 会改变预览输入哈希", () => {
  const input = inputWithPending();
  const base = computePreviewHash(input);
  const moved = structuredClone(input);
  const movedTask = moved.course.episodes[0].tasks[0];
  movedTask.scheduledDate = addDays(TODAY, 1);
  assert.notEqual(computePreviewHash(moved), base);

  const progressed = structuredClone(input);
  progressed.course.episodes[0].positionSec = 300;
  assert.notEqual(computePreviewHash(progressed), base);
});

test("映射唯一性：一个新任务不能有两个旧来源", () => {
  const input = course([
    episode("ep_1", 1, 1800, {
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
  });
  assert.ok(preview.coverageOk);
  const mappings = buildSupersessionMappings(preview);
  assert.equal(new Set(mappings.map((item) => item.newTaskId)).size, mappings.length);
});

test("黄金 31（契约部分）：替代映射 JSON 导出/导入逐字段还原", () => {
  const input = course([
    episode("ep_1", 1, 1800, {
      tasks: [task("t_old", "ep_1", 0, 1800)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
  });
  const mappings = buildSupersessionMappings(preview);
  const text = exportSupersessionBundle(mappings, "2026-11-25T12:00:00+08:00");
  const restored = importSupersessionBundle(text);
  assert.deepEqual(restored.taskSupersessions, mappings);
  assert.equal(restored.schemaVersion, 1);
});

test("黄金 31（安全部分）：替代映射拒绝自映射与重复新任务 ID", () => {
  assert.equal(
    codeOf(() =>
      importSupersessionBundle(
        JSON.stringify({
          schemaVersion: 1,
          exportedAt: "2026-11-25T12:00:00+08:00",
          taskSupersessions: [
            {
              oldTaskId: "t_same",
              newTaskId: "t_same",
              reason: "REPLAN",
            },
          ],
        }),
      ),
    ),
    "IMPORT_INVALID",
  );
  assert.equal(
    codeOf(() =>
      exportSupersessionBundle(
        [
          { oldTaskId: "t_1", newTaskId: "t_new", reason: "REPLAN" },
          { oldTaskId: "t_2", newTaskId: "t_new", reason: "REPLAN" },
        ],
        "2026-11-25T12:00:00+08:00",
      ),
    ),
    "IMPORT_INVALID",
  );
});

test("替代映射守卫对缺字段预览返回结构化错误", () => {
  const input = course([
    episode("ep_1", 1, 600, {
      tasks: [task("t_old", "ep_1", 0, 600)],
    }),
  ]);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: minutesParams(10),
  });
  const missingClipped = structuredClone(preview);
  Reflect.deleteProperty(missingClipped, "clippedTasks");
  assert.equal(
    codeOf(() => assertSupersessionCoverage(input, missingClipped)),
    "COVERAGE_MISMATCH",
  );

  const missingDays = structuredClone(preview);
  Reflect.deleteProperty(missingDays, "days");
  assert.equal(
    codeOf(() => buildSupersessionMappings(missingDays)),
    "COVERAGE_MISMATCH",
  );
});

function inputWithPending(): PlannerInput {
  return {
    today: TODAY,
    course: course([
      episode("ep_1", 1, 1200, {
        tasks: [task("t_old", "ep_1", 0, 1200)],
      }),
    ]),
    params: minutesParams(10),
  };
}
