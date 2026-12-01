import type { SqliteDriver } from "../db/driver.ts";
import {
  parseDateMs,
  shanghaiToday,
} from "../dates.ts";
import { fail } from "../errors.ts";
import {
  assignExtraQueue,
  assignMoveQueue,
  hasCatchUpPending,
  isCalendarWorkday,
  sortPendingQueue,
  type DoneEpisodesByDate,
  type QueueCalendar,
  type QueueTask,
} from "./queue.ts";
import { getGlobalDailyMinutesWarning } from "./settings.ts";
import {
  loadTaskRowsInRange,
  type TaskRow as TaskTableRow,
} from "./taskRows.ts";
import { globalDailyOverloadDetails } from "./warnings.ts";

const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MIN_EXTRA_COUNT = 1;
const MAX_EXTRA_COUNT = 50;

export type ScheduleChangeKind = "extra" | "move";

export interface ScheduleWarning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ScheduleDayDTO {
  date: string;
  episodeIds: string[];
  episodeCount: number;
  doneEpisodeCount: number;
  overBy: number;
}

export interface SchedulePreviewBaseDTO {
  changeId: string;
  courseId: string;
  courseVersion: number;
  basePlanId: string;
  previewDate: string;
  targetDate: string;
  firstDayCapacity: number;
  days: ScheduleDayDTO[];
  finishDate: string;
  changedTaskIds: string[];
  warnings: ScheduleWarning[];
}

export interface ExtraPreviewDTO extends SchedulePreviewBaseDTO {
  kind: "extra";
  sourceDate: null;
  count: number;
  movedTaskId: null;
  firstWorkday: string;
}

export interface MovePreviewDTO extends SchedulePreviewBaseDTO {
  kind: "move";
  sourceDate: string;
  count: null;
  movedTaskId: string;
}

export type SchedulePreviewDTO = ExtraPreviewDTO | MovePreviewDTO;

export interface ScheduleApplyDTO {
  kind: ScheduleChangeKind;
  courseId: string;
  courseVersion: number;
  planId: string;
  targetDate: string;
  sourceDate: string | null;
  affectedTaskCount: number;
  finishDate: string;
  days: ScheduleDayDTO[];
  warnings: ScheduleWarning[];
  changedTaskIds: string[];
  firstWorkday: string | null;
}

export interface ScheduleService {
  previewExtra(courseId: string, count: number): ExtraPreviewDTO;
  previewMove(taskId: string, targetDate: string): MovePreviewDTO;
  apply(
    changeId: string,
    expectedCourseVersion: number,
  ): ScheduleApplyDTO;
}

interface CourseRow {
  id: string;
  version: number;
  plan_stale: number;
  updated_at: string;
  deleted_at: string | null;
}

interface PlanRow {
  id: string;
  course_id: string;
  version: number;
  mode: string;
  daily_episodes: number | null;
  rest_weekdays: string;
  skip_dates: string;
  start_date: string;
  status: string;
}

interface TaskRow {
  id: string;
  course_id: string;
  plan_id: string;
  plan_version: number;
  episode_id: string;
  planned_date: string;
  scheduled_date: string;
  start_sec: number;
  end_sec: number;
  planned_minutes: number;
  status: string;
  skip_reason: string | null;
  completed_at: string | null;
  completed_by: string | null;
  completed_position_sec: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}

interface EpisodeRow {
  id: string;
  ordinal: number;
  duration_sec: number;
  available: number;
  excluded_from_plan: number;
}

interface ProgressRow {
  episode_id: string;
  position_sec: number;
  updated_at: string;
}

interface RawState {
  course: CourseRow;
  plan: PlanRow | null;
  tasks: TaskRow[];
  episodes: EpisodeRow[];
  progress: ProgressRow[];
}

interface ActivePlanInfo {
  id: string;
  version: number;
  dailyEpisodes: number;
  restWeekdays: number[];
  skipDates: string[];
}

type PreviewOperation =
  | {
      kind: "extra";
      courseId: string;
      count: number;
      targetDate: string;
      movedTaskId: null;
    }
  | {
      kind: "move";
      courseId: string;
      count: null;
      targetDate: string;
      movedTaskId: string;
    };

interface ComputedSchedule {
  kind: ScheduleChangeKind;
  courseId: string;
  courseVersion: number;
  planId: string;
  planVersion: number;
  previewDate: string;
  targetDate: string;
  sourceDate: string | null;
  count: number | null;
  movedTaskId: string | null;
  firstDayCapacity: number;
  firstWorkday: string | null;
  days: ScheduleDayDTO[];
  finishDate: string;
  changedTaskIds: string[];
  warnings: ScheduleWarning[];
  queue: QueueTask[];
  assignments: Map<string, string>;
  inputFingerprint: string;
  resultFingerprint: string;
}

interface StoredPreview {
  kind: ScheduleChangeKind;
  courseId: string;
  courseVersion: number;
  basePlanId: string;
  previewDate: string;
  expiresAtMs: number;
  consumed: boolean;
  operation: PreviewOperation;
  inputFingerprint: string;
  inputContentFingerprint: string;
  resultFingerprint: string;
}

interface TaskIdentityRow {
  id: string;
  course_id: string;
  plan_id: string;
  status: string;
  scheduled_date: string;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    fail("VALIDATION_FAILED", `${field} 必须是非空字符串`, {
      field,
      value,
    });
  }
  return value;
}

function assertExpectedCourseVersion(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1
  ) {
    fail("VALIDATION_FAILED", "expectedCourseVersion 必须是 >= 1 的整数", {
      field: "expectedCourseVersion",
      value,
    });
  }
  return value;
}

function validateExtraCount(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_EXTRA_COUNT ||
    value > MAX_EXTRA_COUNT
  ) {
    fail("VALIDATION_FAILED", "count 必须是 1..50 的整数", {
      field: "count",
      value,
    });
  }
  return value;
}

function validateDateValue(date: unknown, field: string): string {
  if (typeof date !== "string") {
    fail("VALIDATION_FAILED", `${field} 必须是 YYYY-MM-DD`, {
      field,
      value: date,
      reason: "INVALID_DATE",
    });
  }
  try {
    parseDateMs(date);
  } catch {
    fail("VALIDATION_FAILED", `${field} 必须是有效日期 YYYY-MM-DD`, {
      field,
      value: date,
      reason: "INVALID_DATE",
    });
  }
  return date;
}

function parseArray(raw: string, field: string, planId: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("INVALID_PLAN_PARAMS", "生效计划的参数已损坏", {
      planId,
      field,
    });
  }
  if (!Array.isArray(parsed)) {
    fail("INVALID_PLAN_PARAMS", "生效计划的参数已损坏", {
      planId,
      field,
    });
  }
  return parsed;
}

function requireActiveDailyPlan(state: RawState): ActivePlanInfo {
  if (!state.plan) {
    fail(
      "UNSUPPORTED_MODE",
      "课程没有 active daily_episodes 计划",
      {
        courseId: state.course.id,
        supportedMode: "daily_episodes",
      },
    );
  }
  const row = state.plan;
  if (row.mode !== "daily_episodes") {
    fail("UNSUPPORTED_MODE", "只有 active daily_episodes 计划支持排期动作", {
      courseId: state.course.id,
      planId: row.id,
      mode: row.mode,
      supportedMode: "daily_episodes",
    });
  }
  if (
    row.daily_episodes === null ||
    !Number.isInteger(Number(row.daily_episodes)) ||
    Number(row.daily_episodes) < 1 ||
    Number(row.daily_episodes) > 50
  ) {
    fail("INVALID_PLAN_PARAMS", "生效计划缺少有效的 dailyEpisodes", {
      planId: row.id,
      value: row.daily_episodes,
    });
  }

  const restWeekdays = parseArray(
    row.rest_weekdays,
    "restWeekdays",
    row.id,
  );
  if (
    restWeekdays.some(
      (value) =>
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > 7,
    ) ||
    new Set(restWeekdays).size !== restWeekdays.length
  ) {
    fail(
      "INVALID_PLAN_PARAMS",
      "restWeekdays 必须是不重复的 1..7 整数",
      {
        planId: row.id,
        field: "restWeekdays",
      },
    );
  }

  const skipDates = parseArray(row.skip_dates, "skipDates", row.id);
  if (skipDates.some((value) => typeof value !== "string")) {
    fail("INVALID_PLAN_PARAMS", "skipDates 只能包含日期字符串", {
      planId: row.id,
      field: "skipDates",
    });
  }
  for (const date of skipDates as string[]) {
    try {
      parseDateMs(date);
    } catch {
      fail("INVALID_PLAN_PARAMS", "skipDates 包含无效日期", {
        planId: row.id,
        field: "skipDates",
        value: date,
      });
    }
  }

  return {
    id: row.id,
    version: Number(row.version),
    dailyEpisodes: Number(row.daily_episodes),
    restWeekdays: restWeekdays as number[],
    skipDates: skipDates as string[],
  };
}

function loadRawState(driver: SqliteDriver, courseId: string): RawState | null {
  const course = driver
    .prepare(
      `SELECT id,version,plan_stale,updated_at,deleted_at
       FROM courses
       WHERE id = ?`,
    )
    .get<CourseRow>(courseId);
  if (!course) return null;

  const plan = driver
    .prepare(
      `SELECT
         id,course_id,version,mode,daily_episodes,rest_weekdays,
         skip_dates,start_date,status
       FROM plans
       WHERE course_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .get<PlanRow>(courseId) ?? null;

  const tasks = driver
    .prepare(
      `SELECT
         id,course_id,plan_id,plan_version,episode_id,planned_date,
         scheduled_date,start_sec,end_sec,planned_minutes,status,
         skip_reason,completed_at,completed_by,completed_position_sec,
         version,created_at,updated_at
       FROM tasks
       WHERE course_id = ?
       ORDER BY id`,
    )
    .all<TaskRow>(courseId);

  const episodes = driver
    .prepare(
      `SELECT id,ordinal,duration_sec,available,excluded_from_plan
       FROM episodes
       WHERE course_id = ?
       ORDER BY id`,
    )
    .all<EpisodeRow>(courseId);

  const progress = driver
    .prepare(
      `SELECT ep.episode_id,ep.position_sec,ep.updated_at
       FROM episode_progress ep
       JOIN episodes e ON e.id = ep.episode_id
       WHERE e.course_id = ?
       ORDER BY ep.episode_id`,
    )
    .all<ProgressRow>(courseId);

  return { course, plan, tasks, episodes, progress };
}

function buildQueue(state: RawState, plan: ActivePlanInfo): QueueTask[] {
  const episodesById = new Map(
    state.episodes.map((episode) => [episode.id, episode]),
  );
  const queue = state.tasks
    .filter(
      (task) => task.plan_id === plan.id && task.status === "pending",
    )
    .map<QueueTask>((task) => {
      const episode = episodesById.get(task.episode_id);
      if (episode === undefined) {
        fail("INVALID_TASK_STATE", "任务引用了不存在的集", {
          taskId: task.id,
          episodeId: task.episode_id,
        });
      }
      const durationSec = Number(episode.duration_sec);
      const blocked =
        Number(episode.available) === 0 ||
        durationSec <= 0 ||
        Number(episode.excluded_from_plan) === 1 ||
        Number(task.start_sec) >= durationSec;
      return {
        id: task.id,
        episodeId: task.episode_id,
        episodeOrdinal: Number(episode.ordinal),
        startSec: Number(task.start_sec),
        scheduledDate: task.scheduled_date,
        version: Number(task.version),
        blocked,
      };
    });
  const sorted = sortPendingQueue(queue);

  const seenEpisodes = new Map<string, string>();
  for (const task of sorted) {
    if (task.blocked === true) continue;
    const existingTaskId = seenEpisodes.get(task.episodeId);
    if (existingTaskId !== undefined) {
      fail(
        "INVALID_TASK_STATE",
        "同一集存在多个 pending 任务，无法安全重铺队列",
        {
          planId: plan.id,
          episodeId: task.episodeId,
          taskIds: [existingTaskId, task.id],
        },
      );
    }
    seenEpisodes.set(task.episodeId, task.id);
  }
  return sorted;
}

function doneEpisodesByDate(state: RawState): DoneEpisodesByDate {
  const dates = new Map<string, Set<string>>();
  for (const task of state.tasks) {
    if (task.status !== "done") continue;
    const episodes = dates.get(task.scheduled_date) ?? new Set<string>();
    episodes.add(task.episode_id);
    dates.set(task.scheduled_date, episodes);
  }
  return new Map(
    [...dates.entries()].map(([date, episodes]) => [
      date,
      episodes.size,
    ]),
  );
}

function activePlanTerminalEpisodesByDate(
  state: RawState,
  planId: string,
): Map<string, Set<string>> {
  const dates = new Map<string, Set<string>>();
  for (const task of state.tasks) {
    if (
      task.plan_id !== planId ||
      (task.status !== "done" && task.status !== "skipped")
    ) {
      continue;
    }
    const episodes = dates.get(task.scheduled_date) ?? new Set<string>();
    episodes.add(task.episode_id);
    dates.set(task.scheduled_date, episodes);
  }
  return dates;
}

function calendarFor(plan: ActivePlanInfo): QueueCalendar {
  return {
    dailyEpisodes: plan.dailyEpisodes,
    restWeekdays: plan.restWeekdays,
    skipDates: plan.skipDates,
  };
}

function buildInputFingerprint(
  state: RawState,
  operation: PreviewOperation,
  previewDate: string,
  ignoreCourseVersion = false,
): string {
  return JSON.stringify({
    previewDate,
    operation: {
      kind: operation.kind,
      courseId: operation.courseId,
      count: operation.count,
      targetDate: operation.targetDate,
      movedTaskId: operation.movedTaskId,
    },
    course: {
      id: state.course.id,
      version: ignoreCourseVersion
        ? null
        : Number(state.course.version),
      planStale: Number(state.course.plan_stale),
      updatedAt: ignoreCourseVersion ? null : state.course.updated_at,
      deletedAt: state.course.deleted_at,
    },
    plan: state.plan
      ? {
          id: state.plan.id,
          courseId: state.plan.course_id,
          version: Number(state.plan.version),
          mode: state.plan.mode,
          dailyEpisodes:
            state.plan.daily_episodes === null
              ? null
              : Number(state.plan.daily_episodes),
          restWeekdays: state.plan.rest_weekdays,
          skipDates: state.plan.skip_dates,
          startDate: state.plan.start_date,
          status: state.plan.status,
        }
      : null,
    episodes: state.episodes.map((episode) => ({
      id: episode.id,
      ordinal: Number(episode.ordinal),
      durationSec: Number(episode.duration_sec),
      available: Number(episode.available),
      excludedFromPlan: Number(episode.excluded_from_plan),
    })),
    progress: state.progress.map((item) => ({
      episodeId: item.episode_id,
      positionSec: Number(item.position_sec),
      updatedAt: item.updated_at,
    })),
    tasks: state.tasks.map((task) => ({
      id: task.id,
      courseId: task.course_id,
      planId: task.plan_id,
      planVersion: Number(task.plan_version),
      episodeId: task.episode_id,
      plannedDate: task.planned_date,
      scheduledDate: task.scheduled_date,
      startSec: Number(task.start_sec),
      endSec: Number(task.end_sec),
      plannedMinutes: Number(task.planned_minutes),
      status: task.status,
      skipReason: task.skip_reason,
      completedAt: task.completed_at,
      completedBy: task.completed_by,
      completedPositionSec:
        task.completed_position_sec === null
          ? null
          : Number(task.completed_position_sec),
      version: Number(task.version),
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    })),
  });
}

function buildResultFingerprint(
  result: Omit<
    ComputedSchedule,
    "inputFingerprint" | "resultFingerprint"
  >,
): string {
  return JSON.stringify({
    kind: result.kind,
    courseId: result.courseId,
    courseVersion: result.courseVersion,
    planId: result.planId,
    planVersion: result.planVersion,
    previewDate: result.previewDate,
    targetDate: result.targetDate,
    sourceDate: result.sourceDate,
    count: result.count,
    movedTaskId: result.movedTaskId,
    firstDayCapacity: result.firstDayCapacity,
    firstWorkday: result.firstWorkday,
    days: result.days,
    finishDate: result.finishDate,
    changedTaskIds: result.changedTaskIds,
    warnings: result.warnings,
    assignments: [...result.assignments.entries()].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  });
}

function buildDays(
  state: RawState,
  plan: ActivePlanInfo,
  queue: readonly QueueTask[],
  assignments: ReadonlyMap<string, string>,
  extraDates: readonly string[],
  targetDate: string,
  targetBucketTaskIds: readonly string[] | null,
): {
  days: ScheduleDayDTO[];
  warnings: ScheduleWarning[];
} {
  const dates = new Set<string>(assignments.values());
  for (const date of extraDates) dates.add(date);
  if (dates.size === 0) {
    fail("INVALID_TASK_STATE", "排期队列没有可安排的 pending 任务", {
      planId: plan.id,
    });
  }

  const days: ScheduleDayDTO[] = [];
  const warnings: ScheduleWarning[] = [];
  const queueById = new Map(queue.map((task) => [task.id, task]));
  const queueOrder = queue.map((task) => task.id);
  const doneByDate = doneEpisodesByDate(state);
  const terminalByDate = activePlanTerminalEpisodesByDate(
    state,
    plan.id,
  );
  for (const date of [...dates].sort()) {
    const orderedTaskIds =
      date === targetDate && targetBucketTaskIds !== null
        ? [...new Set([...targetBucketTaskIds, ...queueOrder])]
        : queueOrder;
    const episodeIds = orderedTaskIds
      .filter((taskId) => assignments.get(taskId) === date)
      .map((taskId) => queueById.get(taskId)!.episodeId);
    const episodeCount = new Set(episodeIds).size;
    const doneEpisodeCount = doneByDate.get(date) ?? 0;
    const actualEpisodes = new Set<string>(episodeIds);
    for (const episodeId of terminalByDate.get(date) ?? []) {
      actualEpisodes.add(episodeId);
    }
    const overBy = Math.max(
      0,
      actualEpisodes.size - plan.dailyEpisodes,
    );
    days.push({
      date,
      episodeIds,
      episodeCount,
      doneEpisodeCount,
      overBy,
    });
    if (overBy > 0) {
      warnings.push({
        code: "DAILY_EPISODE_OVERLOAD",
        message: `该日安排 ${actualEpisodes.size} 集，超过每日 ${plan.dailyEpisodes} 集`,
        details: {
          courseId: state.course.id,
          planId: plan.id,
          date,
          plannedEpisodes: actualEpisodes.size,
          budgetEpisodes: plan.dailyEpisodes,
        },
      });
    }
  }
  return { days, warnings };
}

type ScheduleGlobalTask = Pick<
  TaskTableRow,
  "course_id" | "plan_id" | "planned_minutes"
>;

function buildGlobalScheduleWarnings(
  driver: SqliteDriver,
  state: RawState,
  plan: ActivePlanInfo,
  assignments: ReadonlyMap<string, string>,
  dates: readonly string[],
  warningMinutes: number | null,
): ScheduleWarning[] {
  if (warningMinutes === null || dates.length === 0) return [];
  const sortedDates = [...new Set(dates)].sort();
  const rows = loadTaskRowsInRange(
    driver,
    sortedDates[0],
    sortedDates[sortedDates.length - 1],
  );
  const tasksByDate = new Map<string, ScheduleGlobalTask[]>();
  for (const row of rows) {
    if (
      row.course_id === state.course.id &&
      row.plan_id === plan.id &&
      row.status === "pending"
    ) {
      continue;
    }
    const tasks = tasksByDate.get(row.scheduled_date) ?? [];
    tasks.push({
      course_id: row.course_id,
      plan_id: row.plan_id,
      planned_minutes: Number(row.planned_minutes),
    });
    tasksByDate.set(row.scheduled_date, tasks);
  }

  for (const task of state.tasks) {
    if (task.plan_id !== plan.id || task.status !== "pending") continue;
    const date = assignments.get(task.id);
    if (date === undefined) continue;
    const tasks = tasksByDate.get(date) ?? [];
    tasks.push({
      course_id: task.course_id,
      plan_id: task.plan_id,
      planned_minutes: Number(task.planned_minutes),
    });
    tasksByDate.set(date, tasks);
  }

  const warnings: ScheduleWarning[] = [];
  for (const date of sortedDates) {
    const global = globalDailyOverloadDetails(
      date,
      tasksByDate.get(date) ?? [],
      warningMinutes,
    );
    if (!global) continue;
    warnings.push({
      code: "GLOBAL_DAILY_OVERLOAD",
      message: `该日全库计划 ${global.plannedMinutes} 分钟，超过提醒阈值 ${global.warningMinutes} 分钟`,
      details: { ...global },
    });
  }
  return warnings;
}

function finishDateOf(assignments: ReadonlyMap<string, string>): string {
  const dates = [...assignments.values()].sort();
  if (dates.length === 0) {
    fail("INVALID_TASK_STATE", "排期队列没有可安排的 pending 任务");
  }
  return dates[dates.length - 1];
}

function changedTaskIds(
  queue: readonly QueueTask[],
  assignments: ReadonlyMap<string, string>,
): string[] {
  const changed: string[] = [];
  for (const task of queue) {
    const newDate = assignments.get(task.id);
    if (newDate === undefined) {
      fail("VERSION_CONFLICT", "队列重铺缺少任务日期", {
        taskId: task.id,
      });
    }
    if (newDate !== task.scheduledDate) {
      changed.push(task.id);
    }
  }
  return changed;
}

function computeSchedule(
  driver: SqliteDriver,
  state: RawState,
  operation: PreviewOperation,
  previewDate: string,
  today: string,
  inputFingerprint: string,
): ComputedSchedule {
  const plan = requireActiveDailyPlan(state);
  const queue = buildQueue(state, plan);
  const movableQueue = queue.filter((task) => task.blocked !== true);
  const calendar = calendarFor(plan);
  const doneByDate = doneEpisodesByDate(state);

  let movableAssignments: Map<string, string>;
  let firstDayCapacity: number;
  let firstWorkday: string | null = null;
  let sourceDate: string | null = null;
  let count: number | null = null;
  let movedTaskId: string | null = null;
  let targetBucketTaskIds: string[] | null = null;
  const extraDates: string[] = [operation.targetDate];
  const warnings: ScheduleWarning[] = [];

  if (operation.kind === "extra") {
    count = validateExtraCount(operation.count);
    if (movableQueue.length < count) {
      fail("VALIDATION_FAILED", "pending 任务不足以执行本次加餐", {
        reason: "INSUFFICIENT_PENDING",
        courseId: operation.courseId,
        pendingCount: movableQueue.length,
        count,
      });
    }
    const assigned = assignExtraQueue(
      movableQueue,
      calendar,
      today,
      count,
      doneByDate,
    );
    movableAssignments = assigned.assignments;
    firstDayCapacity = assigned.firstDayCapacity;
    firstWorkday = assigned.firstWorkday;
    if (assigned.firstWorkday !== operation.targetDate) {
      warnings.push({
        code: "EXTRA_TARGET_MOVED_TO_WORKDAY",
        message: "今天不是工作日，加餐从下一个工作日开始",
        details: {
          targetDate: operation.targetDate,
          firstWorkday: assigned.firstWorkday,
          firstDayCapacity: assigned.firstDayCapacity,
        },
      });
    }
  } else {
    movedTaskId = operation.movedTaskId;
    const moved = queue.find((task) => task.id === movedTaskId);
    if (!moved) {
      fail("INVALID_TASK_STATE", "目标任务不在当前生效计划队列中", {
        taskId: movedTaskId,
        planId: plan.id,
      });
    }
    if (moved.blocked === true) {
      fail("INVALID_TASK_STATE", "阻塞任务不能移动", {
        taskId: movedTaskId,
        planId: plan.id,
      });
    }
    if (moved.scheduledDate === operation.targetDate) {
      fail("VALIDATION_FAILED", "目标任务已在该日期", {
        reason: "NO_CHANGE",
        taskId: movedTaskId,
        targetDate: operation.targetDate,
      });
    }
    if (operation.targetDate < today) {
      fail("VALIDATION_FAILED", "不能把任务移动到过去日期", {
        reason: "MOVE_TO_PAST",
        taskId: movedTaskId,
        targetDate: operation.targetDate,
        today,
      });
    }
    if (!isCalendarWorkday(operation.targetDate, calendar)) {
      fail("VALIDATION_FAILED", "目标日期是休息日或 skipDate", {
        reason: "MOVE_TO_NON_WORKDAY",
        taskId: movedTaskId,
        targetDate: operation.targetDate,
      });
    }

    sourceDate = moved.scheduledDate;
    const assigned = assignMoveQueue(
      movableQueue,
      calendar,
      operation.targetDate,
      movedTaskId,
      doneByDate,
    );
    movableAssignments = assigned.assignments;
    firstDayCapacity = assigned.firstDayCapacity;
    targetBucketTaskIds = assigned.targetBucketTaskIds;
    if (sourceDate >= today) {
      extraDates.push(sourceDate);
    }

    const sourceRemaining = movableQueue.filter(
      (task) => movableAssignments.get(task.id) === sourceDate,
    ).length;
    const sourceCapacity = Math.max(
      0,
      plan.dailyEpisodes - (doneByDate.get(sourceDate) ?? 0),
    );
    if (
      sourceDate >= today &&
      operation.targetDate > sourceDate &&
      sourceRemaining < sourceCapacity
    ) {
      warnings.push({
        code: "SOURCE_DAY_UNDERFILLED",
        message: "移动到较晚日期后，源日期保留不足，未从目标日回填",
        details: {
          sourceDate,
          targetDate: operation.targetDate,
          remainingEpisodeCount: sourceRemaining,
          capacity: sourceCapacity,
          dailyEpisodes: plan.dailyEpisodes,
        },
      });
    }
  }

  const assignments = new Map(movableAssignments);
  for (const task of queue) {
    if (task.blocked === true) {
      assignments.set(task.id, task.scheduledDate);
    }
  }

  const built = buildDays(
    state,
    plan,
    queue,
    assignments,
    extraDates,
    operation.targetDate,
    targetBucketTaskIds,
  );
  warnings.push(...built.warnings);

  warnings.push(
    ...buildGlobalScheduleWarnings(
      driver,
      state,
      plan,
      assignments,
      built.days.map((day) => day.date),
      getGlobalDailyMinutesWarning(driver),
    ),
  );

  const computedWithoutFingerprints = {
    kind: operation.kind,
    courseId: operation.courseId,
    courseVersion: Number(state.course.version),
    planId: plan.id,
    planVersion: plan.version,
    previewDate,
    targetDate: operation.targetDate,
    sourceDate,
    count,
    movedTaskId,
    firstDayCapacity,
    firstWorkday,
    days: built.days,
    finishDate: finishDateOf(assignments),
    changedTaskIds: changedTaskIds(queue, assignments),
    warnings,
    queue,
    assignments,
  } satisfies Omit<
    ComputedSchedule,
    "inputFingerprint" | "resultFingerprint"
  >;

  return {
    ...computedWithoutFingerprints,
    inputFingerprint,
    resultFingerprint: buildResultFingerprint(computedWithoutFingerprints),
  };
}

function assertMoveTargetShape(
  targetDate: string,
  today: string,
  plan: ActivePlanInfo,
  taskId: string,
): void {
  if (targetDate < today) {
    fail("VALIDATION_FAILED", "不能把任务移动到过去日期", {
      reason: "MOVE_TO_PAST",
      taskId,
      targetDate,
      today,
    });
  }
  if (!isCalendarWorkday(targetDate, calendarFor(plan))) {
    fail("VALIDATION_FAILED", "目标日期是休息日或 skipDate", {
      reason: "MOVE_TO_NON_WORKDAY",
      taskId,
      targetDate,
      restWeekdays: plan.restWeekdays,
      skipDates: plan.skipDates,
    });
  }
}

function toPreviewDTO(
  changeId: string,
  computed: ComputedSchedule,
): SchedulePreviewDTO {
  const base = {
    changeId,
    courseId: computed.courseId,
    courseVersion: computed.courseVersion,
    basePlanId: computed.planId,
    previewDate: computed.previewDate,
    targetDate: computed.targetDate,
    firstDayCapacity: computed.firstDayCapacity,
    days: computed.days,
    finishDate: computed.finishDate,
    changedTaskIds: computed.changedTaskIds,
    warnings: computed.warnings,
  };
  if (computed.kind === "extra") {
    return {
      ...base,
      kind: "extra",
      sourceDate: null,
      count: computed.count as number,
      movedTaskId: null,
      firstWorkday: computed.firstWorkday as string,
    };
  }
  return {
    ...base,
    kind: "move",
    sourceDate: computed.sourceDate as string,
    count: null,
    movedTaskId: computed.movedTaskId as string,
  };
}

function toApplyDTO(
  computed: ComputedSchedule,
  newCourseVersion: number,
): ScheduleApplyDTO {
  return {
    kind: computed.kind,
    courseId: computed.courseId,
    courseVersion: newCourseVersion,
    planId: computed.planId,
    targetDate: computed.targetDate,
    sourceDate: computed.sourceDate,
    affectedTaskCount: computed.changedTaskIds.length,
    finishDate: computed.finishDate,
    days: computed.days,
    warnings: computed.warnings,
    changedTaskIds: computed.changedTaskIds,
    firstWorkday: computed.firstWorkday,
  };
}

export function createScheduleService(
  driver: SqliteDriver,
  now: () => Date = () => new Date(),
): ScheduleService {
  const previews = new Map<string, StoredPreview>();
  let sequence = 0;

  function prunePreviews(nowMs: number): void {
    for (const [changeId, token] of previews) {
      if (token.consumed || nowMs >= token.expiresAtMs) {
        previews.delete(changeId);
      }
    }
  }

  function storePreview(
    computed: ComputedSchedule,
    operation: PreviewOperation,
    nowMs: number,
    inputContentFingerprint: string,
  ): string {
    prunePreviews(nowMs);
    sequence += 1;
    const changeId = `schg_${nowMs.toString(36)}_${sequence}`;
    previews.set(changeId, {
      kind: computed.kind,
      courseId: computed.courseId,
      courseVersion: computed.courseVersion,
      basePlanId: computed.planId,
      previewDate: computed.previewDate,
      expiresAtMs: nowMs + PREVIEW_TTL_MS,
      consumed: false,
      operation,
      inputFingerprint: computed.inputFingerprint,
      inputContentFingerprint,
      resultFingerprint: computed.resultFingerprint,
    });
    return changeId;
  }

  function previewExtra(
    courseId: string,
    count: number,
  ): ExtraPreviewDTO {
    const validCourseId = assertNonEmptyString(courseId, "courseId");
    const validCount = validateExtraCount(count);
    const nowDate = now();
    const nowMs = nowDate.getTime();
    const previewDate = shanghaiToday(nowDate);
    const state = loadRawState(driver, validCourseId);
    if (!state || state.course.deleted_at !== null) {
      fail("COURSE_NOT_FOUND", "课程不存在或已删除", {
        courseId: validCourseId,
      });
    }
    requireActiveDailyPlan(state);

    const operation: PreviewOperation = {
      kind: "extra",
      courseId: validCourseId,
      count: validCount,
      targetDate: previewDate,
      movedTaskId: null,
    };
    const inputFingerprint = buildInputFingerprint(
      state,
      operation,
      previewDate,
    );
    const inputContentFingerprint = buildInputFingerprint(
      state,
      operation,
      previewDate,
      true,
    );
    const computed = computeSchedule(
      driver,
      state,
      operation,
      previewDate,
      previewDate,
      inputFingerprint,
    );
    const changeId = storePreview(
      computed,
      operation,
      nowMs,
      inputContentFingerprint,
    );
    return toPreviewDTO(changeId, computed) as ExtraPreviewDTO;
  }

  function previewMove(
    taskId: string,
    targetDate: string,
  ): MovePreviewDTO {
    const validTaskId = assertNonEmptyString(taskId, "taskId");
    const validTargetDate = validateDateValue(targetDate, "targetDate");
    const identity = driver
      .prepare(
        `SELECT id,course_id,plan_id,status,scheduled_date
         FROM tasks
         WHERE id = ?`,
      )
      .get<TaskIdentityRow>(validTaskId);
    if (!identity) {
      fail("TASK_NOT_FOUND", "任务不存在", { taskId: validTaskId });
    }

    const nowDate = now();
    const nowMs = nowDate.getTime();
    const previewDate = shanghaiToday(nowDate);

    const state = loadRawState(driver, identity.course_id);
    if (!state || state.course.deleted_at !== null) {
      fail("COURSE_NOT_FOUND", "课程不存在或已删除", {
        courseId: identity.course_id,
      });
    }
    const plan = requireActiveDailyPlan(state);
    const currentTask = state.tasks.find((task) => task.id === validTaskId);
    if (
      !currentTask ||
      currentTask.status !== "pending" ||
      currentTask.plan_id !== plan.id
    ) {
      fail(
        "INVALID_TASK_STATE",
        "只有当前生效 daily_episodes 计划中的 pending 任务可以移动",
        {
          taskId: validTaskId,
          status: currentTask?.status ?? null,
          planId: currentTask?.plan_id ?? null,
          activePlanId: plan.id,
        },
      );
    }
    const queue = buildQueue(state, plan);
    if (hasCatchUpPending(queue, previewDate)) {
      fail("VALIDATION_FAILED", "存在逾期任务，请先更新排期", {
        reason: "CATCH_UP_REQUIRED",
        courseId: identity.course_id,
        planId: plan.id,
        today: previewDate,
      });
    }
    if (currentTask.scheduled_date === validTargetDate) {
      fail("VALIDATION_FAILED", "目标任务已在该日期", {
        reason: "NO_CHANGE",
        taskId: validTaskId,
        targetDate: validTargetDate,
      });
    }
    assertMoveTargetShape(
      validTargetDate,
      previewDate,
      plan,
      validTaskId,
    );

    const operation: PreviewOperation = {
      kind: "move",
      courseId: identity.course_id,
      count: null,
      targetDate: validTargetDate,
      movedTaskId: validTaskId,
    };
    const inputFingerprint = buildInputFingerprint(
      state,
      operation,
      previewDate,
    );
    const inputContentFingerprint = buildInputFingerprint(
      state,
      operation,
      previewDate,
      true,
    );
    const computed = computeSchedule(
      driver,
      state,
      operation,
      previewDate,
      previewDate,
      inputFingerprint,
    );
    const changeId = storePreview(
      computed,
      operation,
      nowMs,
      inputContentFingerprint,
    );
    return toPreviewDTO(changeId, computed) as MovePreviewDTO;
  }

  function apply(
    changeId: string,
    expectedCourseVersion: number,
  ): ScheduleApplyDTO {
    if (typeof changeId !== "string" || changeId.trim() === "") {
      fail("PREVIEW_EXPIRED", "预览凭证缺失，请重新预览");
    }
    const expectedVersion = assertExpectedCourseVersion(
      expectedCourseVersion,
    );
    const token = previews.get(changeId);
    if (!token || token.consumed) {
      fail("PREVIEW_EXPIRED", "预览凭证不存在、已使用或已失效");
    }

    const nowDate = now();
    const nowMs = nowDate.getTime();
    if (nowMs >= token.expiresAtMs) {
      previews.delete(changeId);
      fail("PREVIEW_EXPIRED", "预览已超过 10 分钟，请重新预览");
    }
    const today = shanghaiToday(nowDate);
    if (today !== token.previewDate) {
      previews.delete(changeId);
      fail("PREVIEW_EXPIRED", "预览已跨日，请重新预览");
    }

    const timestamp = nowDate.toISOString();

    const result = driver.transaction(() => {
      const state = loadRawState(driver, token.courseId);
      if (!state || state.course.deleted_at !== null) {
        fail("PREVIEW_EXPIRED", "课程在预览后已删除，请重新预览", {
          courseId: token.courseId,
        });
      }
      const currentFingerprint = buildInputFingerprint(
        state,
        token.operation,
        token.previewDate,
      );
      const currentContentFingerprint = buildInputFingerprint(
        state,
        token.operation,
        token.previewDate,
        true,
      );
      const inputChanged =
        currentFingerprint !== token.inputFingerprint;
      if (
        inputChanged &&
        currentContentFingerprint !== token.inputContentFingerprint
      ) {
        fail("PREVIEW_EXPIRED", "任务、计划或课程状态已变化，请重新预览", {
          courseId: token.courseId,
        });
      }
      if (Number(state.course.version) !== expectedVersion) {
        fail("VERSION_CONFLICT", "课程已被更新，请刷新后重试", {
          expectedCourseVersion: expectedVersion,
          actualCourseVersion: Number(state.course.version),
        });
      }
      if (inputChanged) {
        fail("PREVIEW_EXPIRED", "任务、计划或课程状态已变化，请重新预览", {
          courseId: token.courseId,
        });
      }

      const computed = computeSchedule(
        driver,
        state,
        token.operation,
        token.previewDate,
        token.previewDate,
        currentFingerprint,
      );
      if (computed.planId !== token.basePlanId) {
        fail("PREVIEW_EXPIRED", "生效计划已变化，请重新预览", {
          expectedPlanId: token.basePlanId,
          actualPlanId: computed.planId,
        });
      }
      if (computed.resultFingerprint !== token.resultFingerprint) {
        fail("PREVIEW_EXPIRED", "重新计算后的排期已变化，请重新预览", {
          courseId: token.courseId,
        });
      }
      if (computed.changedTaskIds.length === 0) {
        return toApplyDTO(computed, expectedVersion);
      }

      const tasksById = new Map(
        computed.queue.map((task) => [task.id, task]),
      );
      const updateTask = driver.prepare(
        `UPDATE tasks
         SET scheduled_date = ?,
             version = version + 1,
             updated_at = ?
         WHERE id = ?
           AND status = 'pending'
           AND version = ?`,
      );
      const insertEvent = driver.prepare(
        `INSERT INTO task_events
          (id,task_id,episode_id,type,payload_json,created_at)
         VALUES (?,?,?,?,?,?)`,
      );

      for (const taskId of computed.changedTaskIds) {
        const task = tasksById.get(taskId);
        const newScheduledDate = computed.assignments.get(taskId);
        if (!task || newScheduledDate === undefined) {
          fail("VERSION_CONFLICT", "队列重铺缺少任务状态", {
            taskId,
          });
        }
        const updated = updateTask.run(
          newScheduledDate,
          timestamp,
          taskId,
          task.version,
        );
        if (updated.changes !== 1) {
          fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
            taskId,
            expectedVersion: task.version,
          });
        }

        const newVersion = task.version + 1;
        const payload = {
          courseId: computed.courseId,
          planId: computed.planId,
          taskId,
          oldScheduledDate: task.scheduledDate,
          newScheduledDate,
          action: computed.kind,
          targetDate: computed.targetDate,
        };
        const event = insertEvent.run(
          `evt_${taskId}_${computed.kind}_${newVersion}`,
          taskId,
          task.episodeId,
          computed.kind,
          JSON.stringify(payload),
          timestamp,
        );
        if (event.changes !== 1) {
          fail("VERSION_CONFLICT", "任务事件写入失败，请刷新后重试", {
            taskId,
            newVersion,
          });
        }
      }

      const courseUpdate = driver
        .prepare(
          `UPDATE courses
           SET version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND version = ?
             AND deleted_at IS NULL`,
        )
        .run(timestamp, token.courseId, expectedVersion);
      if (courseUpdate.changes !== 1) {
        fail("VERSION_CONFLICT", "课程已被更新，请刷新后重试", {
          expectedCourseVersion: expectedVersion,
        });
      }

      return toApplyDTO(computed, expectedVersion + 1);
    });
    token.consumed = true;
    return result;
  }

  return { previewExtra, previewMove, apply };
}
