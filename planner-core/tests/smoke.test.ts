import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSupersessionCoverage,
  buildSupersessionMappings,
  planCourse,
  type CourseInput,
  type DailyEpisodesParams,
  type DailyMinutesParams,
  type DeadlineParams,
  type EpisodeInput,
} from "../src/index.ts";

const TODAY = "2026-11-25";

function episode(
  id: string,
  ordinal: number,
  durationSec: number,
): EpisodeInput {
  return {
    id,
    ordinal,
    durationSec,
    available: true,
    excludedFromPlan: false,
    positionSec: 0,
    tasks: [],
  };
}

function course(episodes: EpisodeInput[]): CourseInput {
  return {
    id: "smoke_course",
    version: 1,
    activePlanVersion: null,
    episodes,
  };
}

function minutesParams(dailyMinutes: number): DailyMinutesParams {
  return {
    mode: "daily_minutes",
    dailyMinutes,
    speed: 1,
    noteFactor: 1,
    startDate: TODAY,
    restWeekdays: [],
    skipDates: [],
  };
}

function episodeParams(dailyEpisodes: number): DailyEpisodesParams {
  return {
    mode: "daily_episodes",
    dailyEpisodes,
    speed: 1,
    noteFactor: 1,
    startDate: TODAY,
    restWeekdays: [],
    skipDates: [],
  };
}

function deadlineParams(
  deadline: string,
  maxDailyMinutes: number,
): DeadlineParams {
  return {
    mode: "deadline",
    deadline,
    maxDailyMinutes,
    speed: 1,
    noteFactor: 1,
    startDate: TODAY,
    restWeekdays: [],
    skipDates: [],
  };
}

test("shared core smoke: index import and daily minutes", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 5400)]),
    params: minutesParams(45),
  });

  assert.equal(typeof planCourse, "function");
  assert.equal(preview.mode, "daily_minutes");
  assert.equal(preview.finishDate, "2026-11-26");
  assert.deepEqual(
    preview.days.map((day) => day.totalVideoSec),
    [2700, 2700],
  );
});

test("shared core smoke: daily episodes is one whole episode per day", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([
      episode("ep_1", 1, 300),
      episode("ep_2", 2, 600),
    ]),
    params: episodeParams(1),
  });

  assert.equal(preview.mode, "daily_episodes");
  assert.deepEqual(
    preview.days.map((day) => day.totalVideoSec),
    [300, 600],
  );
  assert.deepEqual(
    preview.days.map((day) => day.tasks.map((task) => task.episodeId)),
    [["ep_1"], ["ep_2"]],
  );
});

test("daily episodes: today's completed episodes consume the day quota", () => {
  const episodes = [
    episode("ep_1", 1, 300),
    episode("ep_2", 2, 300),
    episode("ep_3", 3, 300),
    episode("ep_4", 4, 300),
    episode("ep_5", 5, 300),
  ];
  episodes[0].tasks = [
    {
      id: "task_1",
      episodeId: "ep_1",
      scheduledDate: TODAY,
      startSec: 0,
      endSec: 300,
      status: "done",
    },
  ];

  const preview = planCourse({
    today: TODAY,
    course: course(episodes),
    params: episodeParams(2),
  });

  assert.deepEqual(
    preview.days.map((day) => day.tasks.map((task) => task.episodeId)),
    [["ep_2"], ["ep_3", "ep_4"], ["ep_5"]],
  );
  assert.equal(preview.finishDate, "2026-11-27");
});

test("daily episodes: skipped episodes do not consume the day quota", () => {
  const episodes = [
    episode("ep_1", 1, 300),
    episode("ep_2", 2, 300),
    episode("ep_3", 3, 300),
  ];
  episodes[0].tasks = [
    {
      id: "task_1",
      episodeId: "ep_1",
      scheduledDate: TODAY,
      startSec: 0,
      endSec: 300,
      status: "skipped",
    },
  ];

  const preview = planCourse({
    today: TODAY,
    course: course(episodes),
    params: episodeParams(2),
  });

  assert.deepEqual(
    preview.days.map((day) => day.tasks.map((task) => task.episodeId)),
    [["ep_2", "ep_3"]],
  );
});

test("shared core smoke: deadline searches the minimum daily minutes", () => {
  const preview = planCourse({
    today: TODAY,
    course: course([episode("ep_1", 1, 5400)]),
    params: deadlineParams("2026-11-26", 90),
  });

  assert.equal(preview.mode, "deadline");
  assert.equal(preview.feasible, true);
  assert.equal(preview.requiredDailyMinutes, 45);
  assert.equal(preview.effectiveDailyMinutes, 45);
  assert.equal(preview.finishDate, "2026-11-26");
});

test("watchedCompletely 首集跳过，保留 done 并替代旧 pending", () => {
  const episodes = [
    episode("ep_1", 1, 600),
    episode("ep_2", 2, 300),
    episode("ep_3", 3, 300),
  ];
  episodes[0].watchedCompletely = true;
  episodes[0].tasks = [
    {
      id: "done_1",
      episodeId: "ep_1",
      scheduledDate: TODAY,
      startSec: 0,
      endSec: 300,
      status: "done",
    },
    {
      id: "pending_1",
      episodeId: "ep_1",
      scheduledDate: TODAY,
      startSec: 0,
      endSec: 600,
      status: "pending",
    },
  ];

  const preview = planCourse({
    today: TODAY,
    course: course(episodes),
    params: episodeParams(2),
  });

  assert.deepEqual(
    preview.days.map((day) => [
      day.date,
      day.tasks.map((task) => task.episodeId),
    ]),
    [
      [TODAY, ["ep_2"]],
      ["2026-11-26", ["ep_3"]],
    ],
  );
  assert.deepEqual(preview.keepTaskIds, ["done_1"]);
  assert.deepEqual(preview.supersedeTaskIds, ["pending_1"]);
  assert.deepEqual(assertSupersessionCoverage(course(episodes), preview), []);
  assert.equal(
    preview.days.some((day) =>
      day.tasks.some((task) => task.episodeId === "ep_1"),
    ),
    false,
  );
  assert.equal(preview.coverageOk, true);
  assert.equal(
    preview.warnings.some((item) => item.code === "COVERAGE_MISMATCH"),
    false,
  );
});

test("整集补记只免除该集的替代映射，其他 pending 仍须完整覆盖", () => {
  const episodes = [episode("ep_1", 1, 60), episode("ep_2", 2, 60)];
  episodes[0].watchedCompletely = true;
  for (const item of episodes) {
    item.tasks = [
      {
        id: "pending_" + item.id,
        episodeId: item.id,
        startSec: 0,
        endSec: 60,
        status: "pending",
      },
    ];
  }
  const input = course(episodes);
  const preview = planCourse({
    today: TODAY,
    course: input,
    params: episodeParams(1),
  });
  const restored = JSON.parse(JSON.stringify(preview));
  assert.deepEqual(assertSupersessionCoverage(input, restored), [
    {
      oldTaskId: "pending_ep_2",
      newTaskId: preview.days[0].tasks[0].previewId,
      reason: "REPLAN",
    },
  ]);

  const mismatch = { code: "COVERAGE_MISMATCH" };
  assert.throws(() => buildSupersessionMappings(restored), mismatch);
  restored.days[0].tasks[0].originTaskId = null;
  assert.throws(() => assertSupersessionCoverage(input, restored), mismatch);
});

test("coverageOk 对 watchedCompletely 无任务集直接视为覆盖", () => {
  const episodes = [
    episode("ep_1", 1, 600),
    episode("ep_2", 2, 300),
  ];
  episodes[0].watchedCompletely = true;

  const preview = planCourse({
    today: TODAY,
    course: course(episodes),
    params: episodeParams(1),
  });

  assert.deepEqual(
    preview.days.map((day) => day.tasks.map((task) => task.episodeId)),
    [["ep_2"]],
  );
  assert.equal(preview.coverageOk, true);
  assert.equal(preview.blockedTasks.length, 0);
  assert.equal(
    preview.warnings.some((item) => item.code === "COVERAGE_MISMATCH"),
    false,
  );
});
