import { PlannerError, fail, warning } from "./errors.ts";
import {
  addDays,
  diffDays,
  hasWorkdayWithin,
  isWorkday,
  parseDate,
} from "./date.ts";
import {
  assertNoOverlap,
  mergeIntervals,
  unionLength,
  type Interval,
} from "./intervals.ts";
import {
  MIN_SEGMENT_SEC,
  DEFAULT_LONG_EPISODE_MINUTES,
  assertInt,
  dailyBudgetSec,
  minDailyMinutes,
  speedMilli,
  noteMilli,
  plannedMinutesForSeconds,
} from "./numeric.ts";
import { buildPlanState } from "./planState.ts";
import { assertPreviewDaysPartitionState } from "./coverage.ts";
import type {
  CourseInput,
  EpisodeRemainder,
  PlanDay,
  PlanParams,
  PlanPreview,
  PlanState,
  PlannerInput,
  PlannedTask,
  Segment,
  Warning,
} from "./types.ts";

const MAX_PLAN_DAYS = 3660;

function mergeWarnings(...groups: Warning[][]): Warning[] {
  const result: Warning[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const item of group) {
      const key = `${item.code}:${JSON.stringify(item.details ?? {})}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(item);
      }
    }
  }
  return result;
}

function hasExistingTasks(course: CourseInput): boolean {
  return course.episodes.some((episode) =>
    (episode.tasks ?? []).some((task) => task.status !== "superseded"),
  );
}

function doneEpisodesByDate(
  course: CourseInput,
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const episode of course.episodes) {
    for (const task of episode.tasks ?? []) {
      if (task.status !== "done" || task.scheduledDate === undefined) {
        continue;
      }
      const episodes = result.get(task.scheduledDate) ?? new Set<string>();
      episodes.add(episode.id);
      result.set(task.scheduledDate, episodes);
    }
  }
  return result;
}

interface ValidatedParams {
  params: PlanParams;
  speed: number;
  note: number;
  minDaily: number;
}

function validateParams(params: PlanParams): ValidatedParams {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    fail("VALIDATION_FAILED", "params 必须是对象");
  }
  if (
    params.mode !== "daily_minutes" &&
    params.mode !== "daily_episodes" &&
    params.mode !== "deadline"
  ) {
    fail("VALIDATION_FAILED", "mode 非法");
  }
  if (typeof params.startDate !== "string") {
    fail("VALIDATION_FAILED", "startDate 必须是 YYYY-MM-DD");
  }
  parseDate(params.startDate);
  if (!Array.isArray(params.restWeekdays)) {
    fail("VALIDATION_FAILED", "restWeekdays 必须是数组");
  }
  const restWeekdays = params.restWeekdays;
  if (restWeekdays.some((value) => typeof value !== "number")) {
    fail("VALIDATION_FAILED", "restWeekdays 只能包含数字");
  }
  if (
    restWeekdays.some(
      (value) => !Number.isInteger(value) || value < 1 || value > 7,
    ) ||
    new Set(restWeekdays).size !== restWeekdays.length
  ) {
    fail("INVALID_PLAN_PARAMS", "restWeekdays 必须是不重复的 1..7 整数");
  }
  if (!Array.isArray(params.skipDates)) {
    fail("VALIDATION_FAILED", "skipDates 必须是数组");
  }
  params.skipDates.forEach((date) => {
    if (typeof date !== "string") {
      fail("VALIDATION_FAILED", "skipDates 只能包含 YYYY-MM-DD");
    }
    parseDate(date);
  });
  if (new Set(params.skipDates).size !== params.skipDates.length) {
    fail("INVALID_PLAN_PARAMS", "skipDates 不能重复");
  }
  const speed = speedMilli(params);
  const note = noteMilli(params);
  const minDaily = minDailyMinutes(params.speed, params.noteFactor);

  if (params.mode === "daily_minutes") {
    if (params.dailyMinutes === null || params.dailyMinutes === undefined) {
      fail("INVALID_PLAN_PARAMS", "daily_minutes 模式必须提供 dailyMinutes");
    }
    assertInt(params.dailyMinutes, "dailyMinutes", minDaily, 1440);
    if (
      (params.dailyEpisodes ?? null) !== null ||
      (params.deadline ?? null) !== null ||
      (params.maxDailyMinutes ?? null) !== null
    ) {
      fail(
        "INVALID_PLAN_PARAMS",
        "daily_minutes 模式不允许 dailyEpisodes、deadline 或 maxDailyMinutes",
      );
    }
  } else if (params.mode === "daily_episodes") {
    if ((params.dailyMinutes ?? null) !== null) {
      fail("INVALID_PLAN_PARAMS", "daily_episodes 模式不允许 dailyMinutes");
    }
    if (
      (params.deadline ?? null) !== null ||
      (params.maxDailyMinutes ?? null) !== null
    ) {
      fail(
        "UNSUPPORTED_PLAN_COMBINATION",
        "daily_episodes 模式不支持截止日期",
      );
    }
    if (params.dailyEpisodes === null || params.dailyEpisodes === undefined) {
      fail("INVALID_PLAN_PARAMS", "daily_episodes 模式必须提供 dailyEpisodes");
    }
    assertInt(params.dailyEpisodes, "dailyEpisodes", 1, 50);
  } else {
    if (
      (params.dailyMinutes ?? null) !== null ||
      (params.dailyEpisodes ?? null) !== null
    ) {
      fail(
        "INVALID_PLAN_PARAMS",
        "deadline 模式请求中的 dailyMinutes/dailyEpisodes 必须为 null",
      );
    }
    if (!params.deadline) {
      fail("INVALID_PLAN_PARAMS", "deadline 模式必须提供 deadline");
    }
    if (typeof params.deadline !== "string") {
      fail("VALIDATION_FAILED", "deadline 必须是 YYYY-MM-DD");
    }
    parseDate(params.deadline);
    if (params.maxDailyMinutes === null || params.maxDailyMinutes === undefined) {
      fail("INVALID_PLAN_PARAMS", "deadline 模式必须提供 maxDailyMinutes");
    }
    assertInt(params.maxDailyMinutes, "maxDailyMinutes", minDaily, 1440);
  }

  return { params, speed, note, minDaily };
}

function resolveStartDate(
  params: PlanParams,
  today: string,
  existingTasks: boolean,
  warnings: Warning[],
): string {
  parseDate(today);
  if (existingTasks) {
    if (params.startDate !== today) {
      warnings.push(
        warning(
          "START_DATE_IGNORED",
          "课程已有任务，startDate 已按今天生效",
          { requested: params.startDate, effective: today },
        ),
      );
    }
    return today;
  }
  if (diffDays(today, params.startDate) < 0) {
    fail("START_DATE_IN_PAST", "首次计划的 startDate 不能早于今天");
  }
  if (diffDays(today, params.startDate) > 365) {
    fail("INVALID_PLAN_PARAMS", "首次计划的 startDate 最多允许未来 365 天");
  }
  return params.startDate;
}

function makePreviewId(
  date: string,
  episodeId: string,
  startSec: number,
  index: number,
): string {
  return `${date}/${episodeId}/${startSec}/${index}`;
}

function finishDateOf(days: PlanDay[]): string | null {
  return days.length === 0 ? null : days[days.length - 1].date;
}

function markOverdue(days: PlanDay[], deadline: string): void {
  for (const day of days) {
    if (day.date > deadline) {
      for (const task of day.tasks) task.overdue = true;
    }
  }
}

function buildMinutePlan(
  segments: Segment[],
  dailyMinutes: number,
  startDate: string,
  speed: number,
  noteFactor: number,
  restWeekdays: number[],
  skipDates: string[],
): PlanDay[] {
  if (segments.length === 0) {
    fail("NO_PLANNABLE_SEGMENTS", "没有可安排的学习区间");
  }
  const budget = dailyBudgetSec(dailyMinutes, speed, noteFactor);
  if (budget < MIN_SEGMENT_SEC) {
    fail("INVALID_PLAN_PARAMS", "每日视频秒预算不足 60 秒");
  }

  const days: PlanDay[] = [];
  let cursor = 0;
  let offset = segments[0].startSec;
  let date = startDate;
  let sequence = 0;

  for (let guard = 0; guard < MAX_PLAN_DAYS; guard += 1) {
    if (!isWorkday(date, restWeekdays, skipDates)) {
      date = addDays(date, 1);
      continue;
    }

    let remaining = budget;
    const tasks: PlannedTask[] = [];

    while (remaining > 0 && cursor < segments.length) {
      const segment = segments[cursor];
      const segmentRemaining = segment.endSec - offset;
      if (remaining < MIN_SEGMENT_SEC && tasks.length === 0) {
        break;
      }
      const take = Math.min(remaining, segmentRemaining);
      if (take < MIN_SEGMENT_SEC && segmentRemaining > take) {
        break;
      }
      tasks.push({
        previewId: makePreviewId(
          date,
          segment.episodeId,
          offset,
          sequence,
        ),
        episodeId: segment.episodeId,
        ordinal: segment.ordinal,
        startSec: offset,
        endSec: offset + take,
        plannedMinutes: plannedMinutesForSeconds(take, speed, noteFactor),
        originTaskId: segment.originTaskId,
        overdue: false,
      });
      sequence += 1;
      offset += take;
      remaining -= take;

      if (offset === segment.endSec) {
        cursor += 1;
        if (cursor < segments.length) {
          offset = segments[cursor].startSec;
        }
      }
    }

    if (tasks.length === 0) {
      fail("PLAN_CANNOT_PROGRESS", "当前参数无法推进任何学习区间", {
        date,
        cursor,
      });
    }
    days.push({
      date,
      tasks,
      totalVideoSec: tasks.reduce(
        (total, task) => total + task.endSec - task.startSec,
        0,
      ),
      totalMinutes: tasks.reduce(
        (total, task) => total + task.plannedMinutes,
        0,
      ),
    });
    if (cursor === segments.length) return days;
    date = addDays(date, 1);
  }

  fail("PLAN_TOO_LONG", "计划超过最大日期守卫，未生成截断计划", {
    maxDays: MAX_PLAN_DAYS,
  });
}

const buildEpisodePlan = buildEpisodePlanWithThreshold.bind(
  null,
  DEFAULT_LONG_EPISODE_MINUTES,
);

function buildEpisodePlanWithThreshold(
  longEpisodeMinutes: number,
  remainders: EpisodeRemainder[],
  dailyEpisodes: number,
  startDate: string,
  speed: number,
  noteFactor: number,
  restWeekdays: number[],
  skipDates: string[],
  completedByDate: Map<string, Set<string>>,
  warnings: Warning[],
): PlanDay[] {
  if (remainders.length === 0) {
    fail("NO_PLANNABLE_SEGMENTS", "没有可安排的学习区间");
  }
  for (const remainder of remainders) {
    const seconds = remainder.segments.reduce(
      (total, segment) => total + segment.endSec - segment.startSec,
      0,
    );
    const minutes = plannedMinutesForSeconds(seconds, speed, noteFactor);
    if (minutes >= longEpisodeMinutes) {
      warnings.push(
        warning("LONG_EPISODE", "单集剩余学习时长过长", {
          episodeId: remainder.episodeId,
          plannedMinutes: minutes,
        }),
      );
    }
  }

  const days: PlanDay[] = [];
  let cursor = 0;
  let date = startDate;
  let sequence = 0;

  for (let guard = 0; guard < MAX_PLAN_DAYS; guard += 1) {
    if (!isWorkday(date, restWeekdays, skipDates)) {
      date = addDays(date, 1);
      continue;
    }
    if (cursor >= remainders.length) return days;

    const completedEpisodes = completedByDate.get(date)?.size ?? 0;
    const capacity = Math.max(0, dailyEpisodes - completedEpisodes);
    if (capacity === 0) {
      date = addDays(date, 1);
      continue;
    }
    const count = Math.min(capacity, remainders.length - cursor);
    const batch = remainders.slice(cursor, cursor + count);
    const tasks: PlannedTask[] = [];
    for (const remainder of batch) {
      for (const segment of remainder.segments) {
        tasks.push({
          previewId: makePreviewId(
            date,
            segment.episodeId,
            segment.startSec,
            sequence,
          ),
          episodeId: segment.episodeId,
          ordinal: segment.ordinal,
          startSec: segment.startSec,
          endSec: segment.endSec,
          plannedMinutes: plannedMinutesForSeconds(
            segment.endSec - segment.startSec,
            speed,
            noteFactor,
          ),
          originTaskId: segment.originTaskId,
          overdue: false,
        });
        sequence += 1;
      }
    }
    tasks.sort(
      (a, b) => a.ordinal - b.ordinal || a.startSec - b.startSec,
    );
    days.push({
      date,
      tasks,
      totalVideoSec: tasks.reduce(
        (total, task) => total + task.endSec - task.startSec,
        0,
      ),
      totalMinutes: tasks.reduce(
        (total, task) => total + task.plannedMinutes,
        0,
      ),
    });
    cursor += count;
    date = addDays(date, 1);
    if (cursor >= remainders.length) return days;
  }

  fail("PLAN_TOO_LONG", "集数计划超过最大日期守卫", {
    maxDays: MAX_PLAN_DAYS,
  });
}

function coverageOk(
  course: CourseInput,
  state: PlanState,
  days: PlanDay[],
): boolean {
  try {
    assertPreviewDaysPartitionState(state, days);
  } catch {
    return false;
  }
  const blockedIds = new Set(state.blockedTasks.map((task) => task.taskId));
  const supersededIds = new Set(state.supersedeTaskIds);
  const splitDoneByEpisode = new Map<string, PlanState["splitDoneTasks"]>();
  for (const split of state.splitDoneTasks) {
    const splits = splitDoneByEpisode.get(split.episodeId);
    if (splits) {
      splits.push(split);
    } else {
      splitDoneByEpisode.set(split.episodeId, [split]);
    }
  }
  const previewTasksByEpisode = new Map<string, PlanDay["tasks"]>();
  for (const day of days) {
    for (const task of day.tasks) {
      const tasks = previewTasksByEpisode.get(task.episodeId);
      if (tasks) {
        tasks.push(task);
      } else {
        previewTasksByEpisode.set(task.episodeId, [task]);
      }
    }
  }
  for (const episode of course.episodes) {
    const plannable =
      episode.available !== false &&
      episode.durationSec > 0 &&
      episode.excludedFromPlan !== true;
    if (!plannable) continue;
    if (episode.watchedCompletely === true) continue;

    const intervals: Interval[] = [];
    for (const task of episode.tasks ?? []) {
      if (
        (task.status === "done" || task.status === "skipped") &&
        !blockedIds.has(task.id)
      ) {
        const startSec = Math.max(0, task.startSec);
        const endSec = Math.min(episode.durationSec, task.endSec);
        if (endSec > startSec) {
          intervals.push({ startSec, endSec });
        }
      }
      if (
        task.status === "pending" &&
        !blockedIds.has(task.id)
      ) {
        if (!supersededIds.has(task.id)) return false;
        continue;
      }
    }
    for (const split of splitDoneByEpisode.get(episode.id) ?? []) {
      if (
        !Number.isInteger(split.startSec) ||
        !Number.isInteger(split.endSec) ||
        split.startSec < 0 ||
        split.endSec <= split.startSec ||
        split.endSec > episode.durationSec
      ) {
        return false;
      }
      intervals.push({ startSec: split.startSec, endSec: split.endSec });
    }
    for (const task of previewTasksByEpisode.get(episode.id) ?? []) {
      intervals.push({ startSec: task.startSec, endSec: task.endSec });
    }

    for (const interval of intervals) {
      if (
        !Number.isInteger(interval.startSec) ||
        !Number.isInteger(interval.endSec) ||
        interval.startSec < 0 ||
        interval.endSec <= interval.startSec ||
        interval.endSec > episode.durationSec
      ) {
        return false;
      }
    }
    try {
      assertNoOverlap(
        intervals.map((interval, index) => ({
          ...interval,
          label: `${episode.id}#${index}`,
        })),
      );
    } catch {
      return false;
    }
    const merged = mergeIntervals(intervals);
    if (unionLength(merged) !== episode.durationSec) return false;
    if (
      merged.length !== 1 ||
      merged[0].startSec !== 0 ||
      merged[0].endSec !== episode.durationSec
    ) {
      return false;
    }
  }
  return true;
}

function overdueReplanWarning(
  course: CourseInput,
  state: PlanState,
  today: string,
): Warning[] {
  const blocked = new Set(state.blockedTasks.map((task) => task.taskId));
  let count = 0;
  for (const episode of course.episodes) {
    for (const task of episode.tasks ?? []) {
      if (
        task.status === "pending" &&
        !blocked.has(task.id) &&
        task.scheduledDate !== undefined &&
        task.scheduledDate < today
      ) {
        count += 1;
      }
    }
  }
  return count === 0
    ? []
    : [
        warning(
          "OVERDUE_TASKS_REPLANNED",
          "过去日期的 pending 任务已被新计划接管",
          { count },
        ),
      ];
}

export function planCourse(input: PlannerInput): PlanPreview {
  return planCourseWithSettings(input, DEFAULT_LONG_EPISODE_MINUTES);
}

// The in-process backend supplies its saved warning threshold separately from plan parameters.
export function planCourseWithSettings(
  input: PlannerInput,
  longEpisodeMinutes: number,
): PlanPreview {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("VALIDATION_FAILED", "规划输入必须是对象");
  }
  const { today, course } = input;
  if (typeof today !== "string") {
    fail("VALIDATION_FAILED", "today 必须是 YYYY-MM-DD");
  }
  parseDate(today);
  if (!input.params || typeof input.params !== "object") {
    fail("VALIDATION_FAILED", "params 必须是对象");
  }
  if (!course || !Array.isArray(course.episodes)) {
    fail("VALIDATION_FAILED", "course.episodes 必须是数组");
  }
  const validated = validateParams(input.params);
  const params = validated.params;
  const positionPolicy = input.positionPolicy ?? "replan_full";
  const state = buildPlanState(course, { positionPolicy });
  const startWarnings: Warning[] = [];
  const existing = hasExistingTasks(course);
  const effectiveStartDate = resolveStartDate(
    params,
    today,
    existing,
    startWarnings,
  );

  if (
    !hasWorkdayWithin(
      effectiveStartDate,
      MAX_PLAN_DAYS - 1,
      params.restWeekdays,
      params.skipDates,
    )
  ) {
    fail("NO_WORKDAYS", "休息日与 skipDates 覆盖了全部可用日期");
  }

  if (
    params.mode === "deadline" &&
    params.deadline < effectiveStartDate
  ) {
    fail("DEADLINE_IMPOSSIBLE", "截止日期早于生效开始日期");
  }

  if (state.plannableEpisodeCount === 0) {
    fail("NO_PLANNABLE_EPISODES", "课程没有可安排的集", {
      blockedTasks: state.blockedTasks,
    });
  }
  if (state.segments.length === 0) {
    fail("NO_PLANNABLE_SEGMENTS", "没有可排 pending，也没有未排期空隙", {
      blockedTasks: state.blockedTasks,
    });
  }

  const warnings: Warning[] = [...startWarnings, ...state.warnings];
  let days: PlanDay[] = [];
  let effectiveDailyMinutes: number | null = null;
  let feasible = true;
  let requiredDailyMinutes: number | null = null;

  if (params.mode === "daily_minutes") {
    effectiveDailyMinutes = params.dailyMinutes;
    requiredDailyMinutes = params.dailyMinutes;
    days = buildMinutePlan(
      state.segments,
      params.dailyMinutes,
      effectiveStartDate,
      validated.speed,
      validated.note,
      params.restWeekdays,
      params.skipDates,
    );
  } else if (params.mode === "daily_episodes") {
    days = buildEpisodePlanWithThreshold(
      longEpisodeMinutes,
      state.episodeRemainders,
      params.dailyEpisodes,
      effectiveStartDate,
      validated.speed,
      validated.note,
      params.restWeekdays,
      params.skipDates,
      doneEpisodesByDate(course),
      warnings,
    );
  } else {
    for (let candidate = validated.minDaily; candidate <= 1440; candidate += 1) {
      try {
        const candidateDays = buildMinutePlan(
          state.segments,
          candidate,
          effectiveStartDate,
          validated.speed,
          validated.note,
          params.restWeekdays,
          params.skipDates,
        );
        const finish = finishDateOf(candidateDays);
        if (finish !== null && finish <= params.deadline) {
          requiredDailyMinutes = candidate;
          break;
        }
      } catch (error) {
        if (error instanceof PlannerError) {
          if (
            error.code === "PLAN_TOO_LONG" ||
            error.code === "PLAN_CANNOT_PROGRESS"
          ) {
            continue;
          }
        }
        throw error;
      }
    }

    if (
      requiredDailyMinutes !== null &&
      requiredDailyMinutes <= params.maxDailyMinutes
    ) {
      effectiveDailyMinutes = requiredDailyMinutes;
      feasible = true;
      days = buildMinutePlan(
        state.segments,
        requiredDailyMinutes,
        effectiveStartDate,
        validated.speed,
        validated.note,
        params.restWeekdays,
        params.skipDates,
      );
    } else {
      effectiveDailyMinutes = params.maxDailyMinutes;
      feasible = false;
      days = buildMinutePlan(
        state.segments,
        params.maxDailyMinutes,
        effectiveStartDate,
        validated.speed,
        validated.note,
        params.restWeekdays,
        params.skipDates,
      );
      markOverdue(days, params.deadline);
      warnings.push(
        warning(
          "DEADLINE_INFEASIBLE",
          "在每日上限内无法按期完成",
          {
            deadline: params.deadline,
            maxDailyMinutes: params.maxDailyMinutes,
            requiredDailyMinutes,
          },
        ),
      );
    }
  }

  warnings.push(...overdueReplanWarning(course, state, today));
  const coverage = coverageOk(course, state, days);
  if (!coverage) {
    warnings.push(
      warning("COVERAGE_MISMATCH", "计划生成后覆盖校验失败"),
    );
  }

  return {
    positionPolicy,
    mode: params.mode,
    effectiveStartDate,
    effectiveDailyMinutes,
    days,
    finishDate: finishDateOf(days),
    feasible,
    requiredDailyMinutes,
    coverageOk: coverage,
    warnings: mergeWarnings(warnings),
    splitDoneTasks: state.splitDoneTasks,
    clippedTasks: state.clippedTasks,
    blockedTasks: state.blockedTasks,
    positionIssues: state.positionIssues,
    keepTaskIds: state.keepTaskIds,
    supersedeTaskIds: state.supersedeTaskIds,
  };
}

export { buildMinutePlan, buildEpisodePlan, coverageOk };
