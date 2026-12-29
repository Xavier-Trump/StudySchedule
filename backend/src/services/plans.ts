import { loadWatchedCompletelyEpisodeIds } from "./baselines.ts";
import { PlannerError } from "../../../planner-core/src/errors.ts";
import {
  assertSupersessionCoverage,
  type SupersessionMapping,
} from "../../../planner-core/src/mapping.ts";
import { planCourseWithSettings } from "../../../planner-core/src/planner.ts";
import type {
  CourseInput,
  EpisodeInput,
  PlanPreview as CorePlanPreview,
  PlanParams,
  TaskInput,
  Warning as PlannerWarning,
} from "../../../planner-core/src/types.ts";
import type {
  SqliteDriver,
  SqliteRunResult,
} from "../db/driver.ts";
import { shanghaiToday } from "../dates.ts";
import {
  fail,
  type BackendErrorCode,
} from "../errors.ts";
import type {
  PlanApplyDTO,
  PlanMode,
  PlanParamsDTO,
  PlanPreviewDTO,
  PlanPreviewDayDTO,
  PlanPreviewTaskDTO,
  Warning,
  WarningCode,
} from "../types.ts";
import {
  createPreviewTokenStore,
  PREVIEW_TOKEN_TTL_MS,
} from "./previewTokenStore.ts";
import { getSettings, type Settings } from "./settings.ts";

const POSITION_POLICY = "replan_full" as const;
const RESCHEDULE_REASON = "reschedule";

const KNOWN_PLANNER_ERRORS = new Set<string>([
  "VALIDATION_FAILED",
  "INVALID_PLAN_PARAMS",
  "START_DATE_IN_PAST",
  "NO_PLANNABLE_EPISODES",
  "NO_PLANNABLE_SEGMENTS",
  "NO_WORKDAYS",
  "PLAN_CANNOT_PROGRESS",
  "PLAN_TOO_LONG",
  "UNSUPPORTED_PLAN_COMBINATION",
  "COVERAGE_MISMATCH",
  "DEADLINE_IMPOSSIBLE",
  "DEADLINE_INFEASIBLE",
]);

export interface PlanPreviewInput {
  mode?: PlanMode;
  dailyMinutes?: number | null;
  dailyEpisodes?: number | null;
  deadline?: string | null;
  maxDailyMinutes?: number | null;
  startDate?: string;
  restWeekdays?: number[];
  speed?: number;
  noteFactor?: number;
  skipDates?: string[];
  positionPolicy?: "replan_full";
}

interface CourseRow {
  id: string;
  title: string;
  version: number;
}

interface EpisodeRow {
  id: string;
  ordinal: number;
  video_key: string;
  title: string;
  bvid: string | null;
  cid: number | null;
  page: number | null;
  duration_sec: number;
  cover_url: string | null;
  available: number;
  excluded_from_plan: number;
  position_sec: number | null;
  position_updated_at: string | null;
}

interface CourseTaskRow {
  id: string;
  episode_id: string;
  status: "pending" | "done" | "skipped";
  start_sec: number;
  end_sec: number;
  planned_minutes: number;
  planned_date: string;
  scheduled_date: string;
  version: number;
}

interface ActivePlanRow {
  id: string;
  version: number;
  mode: PlanMode;
  daily_minutes: number | null;
  daily_episodes: number | null;
  deadline: string | null;
  max_daily_minutes: number | null;
  speed_milli: number;
  note_milli: number;
  rest_weekdays: string;
  skip_dates: string;
}

interface ActivePlanInfo {
  id: string;
  version: number;
  mode: PlanMode;
  dailyMinutes: number | null;
  dailyEpisodes: number | null;
  deadline: string | null;
  maxDailyMinutes: number | null;
  speed: number;
  noteFactor: number;
  restWeekdays: number[];
  skipDates: string[];
}

interface NextPlanVersionRow {
  next_version: number;
}

interface PlanIdRow {
  id: string;
}

interface StoredPreview {
  courseId: string;
  courseVersion: number;
  previewDate: string;
  params: PlanParams;
  longEpisodeMinutes: number;
  basePlanId: string | null;
  basePlanVersion: number | null;
  nextPlanVersion: number;
  inputFingerprint: string;
}

interface PreviewPlanMeta {
  isReplan: boolean;
  basePlanVersion: number | null;
  planVersion: number;
}

interface InsertedTasks {
  taskCount: number;
  taskIdsByPreviewId: Map<string, string>;
}

export interface PlansService {
  preview(courseId: string, input?: PlanPreviewInput): PlanPreviewDTO;
  apply(changeId: string, acceptOverdue?: boolean): PlanApplyDTO;
  replanWithActiveSettings(courseId: string): PlanApplyDTO | null;
}

function mapPlannerError(error: PlannerError): never {
  const code = KNOWN_PLANNER_ERRORS.has(error.code as BackendErrorCode)
    ? (error.code as BackendErrorCode)
    : "VALIDATION_FAILED";
  fail(code, error.message, error.details);
}

function plannerWarningsToDTO(warnings: PlannerWarning[]): Warning[] {
  return warnings.map((item) => ({
    code: item.code as WarningCode,
    message: item.message,
    ...(item.details ? { details: item.details } : {}),
  }));
}

function loadCourseRow(
  driver: SqliteDriver,
  courseId: string,
): CourseRow | undefined {
  return driver
    .prepare(
      `SELECT id,title,version
       FROM courses
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .get<CourseRow>(courseId);
}

function parseJsonArray(
  raw: string,
  field: string,
  planId: string,
): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("VERSION_CONFLICT", "生效计划的参数已损坏，请重新导入或预览", {
      planId,
      field,
    });
  }
  if (!Array.isArray(parsed)) {
    fail("VERSION_CONFLICT", "生效计划的参数已损坏，请重新导入或预览", {
      planId,
      field,
    });
  }
  return parsed;
}

function loadActivePlanInfo(
  driver: SqliteDriver,
  courseId: string,
): ActivePlanInfo | null {
  const row = driver
    .prepare(
      `SELECT
         id,version,mode,daily_minutes,daily_episodes,deadline,
         max_daily_minutes,speed_milli,note_milli,
         rest_weekdays,skip_dates
       FROM plans
       WHERE course_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .get<ActivePlanRow>(courseId);
  if (!row) return null;
  if (
    row.mode !== "daily_minutes" &&
    row.mode !== "daily_episodes" &&
    row.mode !== "deadline"
  ) {
    fail("VERSION_CONFLICT", "生效计划的模式非法", {
      planId: row.id,
      mode: row.mode,
    });
  }
  if (
    (row.mode === "daily_minutes" && row.daily_minutes === null) ||
    (row.mode === "daily_episodes" && row.daily_episodes === null) ||
    (row.mode === "deadline" &&
      (row.daily_minutes === null ||
        row.deadline === null ||
        row.max_daily_minutes === null))
  ) {
    fail("VERSION_CONFLICT", "生效计划缺少模式必填参数，请重新预览", {
      planId: row.id,
      mode: row.mode,
    });
  }
  const restWeekdays = parseJsonArray(
    row.rest_weekdays,
    "restWeekdays",
    row.id,
  );
  if (restWeekdays.some((value) => typeof value !== "number")) {
    fail("VERSION_CONFLICT", "生效计划的休息日参数已损坏", {
      planId: row.id,
      field: "restWeekdays",
    });
  }
  const skipDates = parseJsonArray(row.skip_dates, "skipDates", row.id);
  if (skipDates.some((value) => typeof value !== "string")) {
    fail("VERSION_CONFLICT", "生效计划的 skipDates 参数已损坏", {
      planId: row.id,
      field: "skipDates",
    });
  }
  return {
    id: row.id,
    version: Number(row.version),
    mode: row.mode,
    dailyMinutes:
      row.daily_minutes === null ? null : Number(row.daily_minutes),
    dailyEpisodes:
      row.daily_episodes === null ? null : Number(row.daily_episodes),
    deadline: row.deadline,
    maxDailyMinutes:
      row.max_daily_minutes === null
        ? null
        : Number(row.max_daily_minutes),
    speed: Number(row.speed_milli) / 1000,
    noteFactor: Number(row.note_milli) / 1000,
    restWeekdays: restWeekdays as number[],
    skipDates: skipDates as string[],
  };
}

function loadCourseInput(
  driver: SqliteDriver,
  row: CourseRow,
  activePlanVersion: number | null,
): CourseInput {
  const episodeRows = driver
    .prepare(
      `SELECT
         e.id,e.ordinal,e.video_key,e.title,e.bvid,e.cid,e.page,
         e.duration_sec,e.cover_url,e.available,e.excluded_from_plan,
         ep.position_sec,ep.updated_at AS position_updated_at
       FROM episodes e
       LEFT JOIN episode_progress ep ON ep.episode_id = e.id
       WHERE e.course_id = ?
       ORDER BY e.ordinal, e.id`,
    )
    .all<EpisodeRow>(row.id);

  const taskRows = driver
    .prepare(
      `SELECT
         id,episode_id,status,start_sec,end_sec,planned_minutes,
         planned_date,scheduled_date,version
       FROM tasks
       WHERE course_id = ?
         AND status IN ('pending','done','skipped')
       ORDER BY episode_id,start_sec,id`,
    )
    .all<CourseTaskRow>(row.id);

  const tasksByEpisode = new Map<string, TaskInput[]>();
  for (const taskRow of taskRows) {
    const tasks = tasksByEpisode.get(taskRow.episode_id) ?? [];
    tasks.push({
      id: taskRow.id,
      episodeId: taskRow.episode_id,
      status: taskRow.status,
      startSec: Number(taskRow.start_sec),
      endSec: Number(taskRow.end_sec),
      plannedMinutes: Number(taskRow.planned_minutes),
      plannedDate: taskRow.planned_date,
      scheduledDate: taskRow.scheduled_date,
      version: Number(taskRow.version),
    });
    tasksByEpisode.set(taskRow.episode_id, tasks);
  }

  const watchedCompletelyEpisodeIds = loadWatchedCompletelyEpisodeIds(driver, row.id);

  const episodes: EpisodeInput[] = episodeRows.map((episode) => {
    const base: EpisodeInput = {
      id: episode.id,
      ordinal: Number(episode.ordinal),
      videoKey: episode.video_key,
      title: episode.title,
      bvid: episode.bvid,
      cid: episode.cid === null ? null : Number(episode.cid),
      page: episode.page === null ? null : Number(episode.page),
      coverUrl: episode.cover_url,
      durationSec: Number(episode.duration_sec),
      available: Number(episode.available) === 1,
      excludedFromPlan: Number(episode.excluded_from_plan) === 1,
      positionSec:
        episode.position_sec === null ? 0 : Number(episode.position_sec),
      tasks: tasksByEpisode.get(episode.id) ?? [],
    };
    if (watchedCompletelyEpisodeIds.has(episode.id)) {
      base.watchedCompletely = true;
    }
    if (episode.position_updated_at !== null) {
      base.positionUpdatedAt = episode.position_updated_at;
    }
    return base;
  });

  return {
    id: row.id,
    title: row.title,
    version: Number(row.version),
    activePlanVersion,
    episodes,
  };
}

function loadNextPlanVersion(
  driver: SqliteDriver,
  courseId: string,
): number {
  const row = driver
    .prepare(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
       FROM plans
       WHERE course_id = ?`,
    )
    .get<NextPlanVersionRow>(courseId);
  return Number(row?.next_version ?? 1);
}

function validatePreviewInput(input: PlanPreviewInput | undefined): void {
  if (input === undefined) return;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("VALIDATION_FAILED", "计划参数必须是对象");
  }
  if (
    input.mode !== undefined &&
    input.mode !== "daily_minutes" &&
    input.mode !== "daily_episodes" &&
    input.mode !== "deadline"
  ) {
    fail("VALIDATION_FAILED", "mode 非法", { mode: input.mode });
  }
  if (
    input.positionPolicy !== undefined &&
    input.positionPolicy !== POSITION_POLICY
  ) {
    fail("VALIDATION_FAILED", "当前预览只支持 replan_full 位置策略", {
      field: "positionPolicy",
      value: input.positionPolicy,
    });
  }
}

function resolveParams(
  settings: Settings,
  input: PlanPreviewInput | undefined,
  previewDate: string,
  activePlan: ActivePlanInfo | null,
): PlanParams {
  const mode =
    input?.mode !== undefined
      ? input.mode
      : (activePlan?.mode ?? "daily_episodes");
  const common = {
    mode,
    speed:
      input?.speed !== undefined
        ? input.speed
        : (activePlan?.speed ?? settings.defaultSpeed),
    noteFactor:
      input?.noteFactor !== undefined
        ? input.noteFactor
        : (activePlan?.noteFactor ?? settings.defaultNoteFactor),
    startDate:
      input?.startDate !== undefined ? input.startDate : previewDate,
    restWeekdays:
      input?.restWeekdays !== undefined
        ? input.restWeekdays
        : [...(activePlan?.restWeekdays ?? settings.defaultRestWeekdays)],
    skipDates:
      input?.skipDates !== undefined
        ? input.skipDates
        : [...(activePlan?.skipDates ?? [])],
  };

  if (mode === "daily_minutes") {
    const fallbackDailyMinutes =
      activePlan?.mode === "daily_minutes"
        ? activePlan.dailyMinutes
        : null;
    return {
      ...common,
      mode,
      dailyMinutes:
        input?.dailyMinutes !== undefined
          ? input.dailyMinutes
          : (fallbackDailyMinutes ?? settings.defaultDailyMinutes),
      dailyEpisodes:
        input?.dailyEpisodes !== undefined ? input.dailyEpisodes : null,
      deadline: input?.deadline !== undefined ? input.deadline : null,
      maxDailyMinutes:
        input?.maxDailyMinutes !== undefined
          ? input.maxDailyMinutes
          : null,
    } as PlanParams;
  }

  if (mode === "daily_episodes") {
    const fallbackDailyEpisodes =
      activePlan?.mode === "daily_episodes"
        ? activePlan.dailyEpisodes
        : null;
    return {
      ...common,
      mode,
      dailyMinutes: input?.dailyMinutes !== undefined ? input.dailyMinutes : null,
      dailyEpisodes:
        input?.dailyEpisodes !== undefined
          ? input.dailyEpisodes
          : (fallbackDailyEpisodes ?? settings.defaultDailyEpisodes),
      deadline: input?.deadline !== undefined ? input.deadline : null,
      maxDailyMinutes:
        input?.maxDailyMinutes !== undefined
          ? input.maxDailyMinutes
          : null,
    } as PlanParams;
  }

  const fallbackDeadline =
    activePlan?.mode === "deadline" ? activePlan.deadline : null;
  const fallbackMaxDailyMinutes =
    activePlan?.mode === "deadline" ? activePlan.maxDailyMinutes : null;
  return {
    ...common,
    mode: "deadline",
    dailyMinutes: input?.dailyMinutes !== undefined ? input.dailyMinutes : null,
    dailyEpisodes:
      input?.dailyEpisodes !== undefined ? input.dailyEpisodes : null,
    deadline:
      input?.deadline !== undefined ? input.deadline : fallbackDeadline,
    maxDailyMinutes:
      input?.maxDailyMinutes !== undefined
        ? input.maxDailyMinutes
        : fallbackMaxDailyMinutes,
  } as PlanParams;
}

function cloneParams(params: PlanParams): PlanParams {
  return {
    ...params,
    restWeekdays: [...params.restWeekdays],
    skipDates: [...params.skipDates],
  };
}

function runPlanCourse(
  courseInput: CourseInput,
  params: PlanParams,
  previewDate: string,
  longEpisodeMinutes: number,
): CorePlanPreview {
  try {
    return planCourseWithSettings(
      {
        today: previewDate,
        course: courseInput,
        params,
        positionPolicy: POSITION_POLICY,
      },
      longEpisodeMinutes,
    );
  } catch (error) {
    if (error instanceof PlannerError) mapPlannerError(error);
    throw error;
  }
}

function toPlanParamsDTO(
  params: PlanParams,
  preview: CorePlanPreview,
): PlanParamsDTO {
  let dailyEpisodes: number | null = null;
  let deadline: string | null = null;
  let maxDailyMinutes: number | null = null;
  if (params.mode === "daily_episodes") {
    dailyEpisodes = params.dailyEpisodes;
  }
  if (params.mode === "deadline") {
    deadline = params.deadline;
    maxDailyMinutes = params.maxDailyMinutes;
  }
  return {
    mode: params.mode,
    dailyMinutes: preview.effectiveDailyMinutes,
    dailyEpisodes,
    deadline,
    maxDailyMinutes,
    speed: params.speed,
    noteFactor: params.noteFactor,
    startDate: preview.effectiveStartDate,
    restWeekdays: [...params.restWeekdays],
    skipDates: [...params.skipDates],
  };
}

function buildPreviewDTO(
  changeId: string,
  courseInput: CourseInput,
  params: PlanParams,
  previewDate: string,
  preview: CorePlanPreview,
  meta: PreviewPlanMeta,
): PlanPreviewDTO {
  if (preview.finishDate === null) {
    fail("PLAN_CANNOT_PROGRESS", "计划没有生成任何任务");
  }

  const episodes = new Map(
    courseInput.episodes.map((episode) => [episode.id, episode]),
  );
  const plannedEpisodeIds = new Set<string>();
  let totalVideoSec = 0;
  let newTaskCount = 0;
  const days: PlanPreviewDayDTO[] = preview.days.map((day) => {
    const tasks: PlanPreviewTaskDTO[] = day.tasks.map((task) => {
      const episode = episodes.get(task.episodeId);
      if (!episode) {
        fail("COVERAGE_MISMATCH", "计划任务引用了不存在的集", {
          episodeId: task.episodeId,
        });
      }
      plannedEpisodeIds.add(task.episodeId);
      newTaskCount += 1;
      totalVideoSec += task.endSec - task.startSec;
      return {
        episodeId: task.episodeId,
        index: episode.ordinal,
        episodeIndex: episode.ordinal,
        title: episode.title ?? "",
        episodeTitle: episode.title ?? "",
        startSec: task.startSec,
        endSec: task.endSec,
        plannedMinutes: task.plannedMinutes,
        minutes: task.plannedMinutes,
        overdue: task.overdue,
      };
    });
    return {
      date: day.date,
      totalMinutes: day.totalMinutes,
      totalVideoSec: day.totalVideoSec,
      tasks,
    };
  });

  const planParams = toPlanParamsDTO(params, preview);
  return {
    changeId,
    courseId: courseInput.id,
    previewDate,
    isReplan: meta.isReplan,
    basePlanVersion: meta.basePlanVersion,
    planVersion: meta.planVersion,
    mode: preview.mode,
    positionPolicy: POSITION_POLICY,
    dailyMinutes: planParams.dailyMinutes,
    dailyEpisodes: planParams.dailyEpisodes,
    deadline: planParams.deadline,
    maxDailyMinutes: planParams.maxDailyMinutes,
    speed: planParams.speed,
    noteFactor: planParams.noteFactor,
    restWeekdays: planParams.restWeekdays,
    skipDates: planParams.skipDates,
    params: planParams,
    effectiveDailyMinutes: preview.effectiveDailyMinutes,
    requiredDailyMinutes: preview.requiredDailyMinutes,
    effectiveStartDate: preview.effectiveStartDate,
    finishDate: preview.finishDate,
    totalEpisodes: plannedEpisodeIds.size,
    totalVideoSec,
    keptTaskCount: preview.keepTaskIds.length,
    supersededTaskCount: preview.supersedeTaskIds.length,
    newTaskCount,
    blockedTaskCount: preview.blockedTasks.length,
    feasible: preview.feasible,
    coverageOk: preview.coverageOk,
    days,
    positionIssues: preview.positionIssues.map((issue) => ({ ...issue })),
    splitDoneTasks: preview.splitDoneTasks.map((task) => ({
      oldTaskId: task.oldTaskId,
      episodeId: task.episodeId,
      startSec: task.startSec,
      endSec: task.endSec,
      plannedMinutes: task.plannedMinutes,
    })),
    clippedTasks: preview.clippedTasks.map((task) => ({ ...task })),
    blockedTasks: preview.blockedTasks.map((task) => ({ ...task })),
    keepTaskIds: [...preview.keepTaskIds],
    supersedeTaskIds: [...preview.supersedeTaskIds],
    warnings: plannerWarningsToDTO(preview.warnings),
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function buildInputFingerprint(courseInput: CourseInput): string {
  const episodes = [...courseInput.episodes]
    .sort(
      (left, right) =>
        left.ordinal - right.ordinal || compareText(left.id, right.id),
    )
    .map((episode) => ({
      id: episode.id,
      ordinal: episode.ordinal,
      durationSec: episode.durationSec,
      available: episode.available !== false,
      excludedFromPlan: episode.excludedFromPlan === true,
      watchedCompletely: episode.watchedCompletely === true,
      positionSec: episode.positionSec ?? 0,
      positionUpdatedAt: episode.positionUpdatedAt ?? null,
      tasks: [...(episode.tasks ?? [])]
        .sort((left, right) => compareText(left.id, right.id))
        .map((task) => ({
          id: task.id,
          status: task.status,
          version: task.version ?? null,
          startSec: task.startSec,
          endSec: task.endSec,
          plannedDate: task.plannedDate ?? null,
          scheduledDate: task.scheduledDate ?? null,
          plannedMinutes: task.plannedMinutes ?? null,
        })),
    }));

  return JSON.stringify({
    courseVersion: courseInput.version ?? null,
    activePlanVersion: courseInput.activePlanVersion ?? null,
    episodes,
  });
}

function validatedMappings(
  courseInput: CourseInput,
  preview: CorePlanPreview,
): SupersessionMapping[] {
  if (!preview.coverageOk) {
    fail("COVERAGE_MISMATCH", "计划覆盖校验失败，不能应用");
  }

  if (preview.splitDoneTasks.length !== 0) {
    fail("COVERAGE_MISMATCH", "replan_full 不应生成完成前缀");
  }
  try {
    return assertSupersessionCoverage(courseInput, preview, POSITION_POLICY);
  } catch (error) {
    if (error instanceof PlannerError) mapPlannerError(error);
    throw error;
  }
}

function ensureOneChange(
  result: SqliteRunResult,
  message: string,
  details: Record<string, unknown>,
): void {
  if (result.changes !== 1) {
    fail("VERSION_CONFLICT", message, details);
  }
}

function assertActivePlanIdentity(
  token: StoredPreview,
  activePlan: ActivePlanInfo | null,
): void {
  const actualPlanId = activePlan?.id ?? null;
  const actualPlanVersion = activePlan?.version ?? null;
  if (
    actualPlanId !== token.basePlanId ||
    actualPlanVersion !== token.basePlanVersion
  ) {
    fail(
      "PREVIEW_EXPIRED",
      "生效计划已变化，任务或课程已变化，请重新预览",
      {
        expectedBasePlanId: token.basePlanId,
        expectedBasePlanVersion: token.basePlanVersion,
        actualBasePlanId: actualPlanId,
        actualBasePlanVersion: actualPlanVersion,
      },
    );
  }
}

function assertPreviewFingerprint(
  token: StoredPreview,
  courseInput: CourseInput,
): void {
  if (buildInputFingerprint(courseInput) !== token.inputFingerprint) {
    fail(
      "PREVIEW_EXPIRED",
      "任务或课程已变化，请重新预览",
      { courseId: token.courseId },
    );
  }
}

function taskMap(courseInput: CourseInput): Map<string, TaskInput> {
  const result = new Map<string, TaskInput>();
  for (const episode of courseInput.episodes) {
    for (const task of episode.tasks ?? []) {
      result.set(task.id, task);
    }
  }
  return result;
}

function insertPlanRow(
  driver: SqliteDriver,
  token: StoredPreview,
  preview: CorePlanPreview,
  planId: string,
  timestamp: string,
): void {
  let dailyMinutes: number | null = null;
  let dailyEpisodes: number | null = null;
  let deadline: string | null = null;
  let maxDailyMinutes: number | null = null;
  if (token.params.mode === "daily_minutes") {
    dailyMinutes = token.params.dailyMinutes;
  } else if (token.params.mode === "daily_episodes") {
    dailyEpisodes = token.params.dailyEpisodes;
  } else {
    dailyMinutes = preview.effectiveDailyMinutes;
    deadline = token.params.deadline;
    maxDailyMinutes = token.params.maxDailyMinutes;
  }
  const result = driver
    .prepare(
      `INSERT INTO plans
        (id,course_id,version,mode,daily_minutes,daily_episodes,deadline,
         max_daily_minutes,speed_milli,note_milli,rest_weekdays,skip_dates,
         start_date,status,reason,base_plan_id,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      planId,
      token.courseId,
      token.nextPlanVersion,
      token.params.mode,
      dailyMinutes,
      dailyEpisodes,
      deadline,
      maxDailyMinutes,
      Math.round(token.params.speed * 1000),
      Math.round(token.params.noteFactor * 1000),
      JSON.stringify(token.params.restWeekdays),
      JSON.stringify(token.params.skipDates),
      preview.effectiveStartDate,
      "active",
      token.basePlanId === null ? null : RESCHEDULE_REASON,
      token.basePlanId,
      timestamp,
    );
  ensureOneChange(result, "计划数据已更新，请重新预览", {
    planId,
  });
}

function insertPlanTasks(
  driver: SqliteDriver,
  token: StoredPreview,
  preview: CorePlanPreview,
  planId: string,
  timestamp: string,
): InsertedTasks {
  const insertTask = driver.prepare(
    `INSERT INTO tasks
      (id,course_id,plan_id,plan_version,episode_id,planned_date,
       scheduled_date,start_sec,end_sec,planned_minutes,status,skip_reason,
       completed_at,completed_by,completed_position_sec,version,
       created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const taskIdsByPreviewId = new Map<string, string>();
  let taskCount = 0;

  for (const day of preview.days) {
    for (const task of day.tasks) {
      taskCount += 1;
      const taskId = `tk_${token.courseId}_${token.nextPlanVersion}_${taskCount}`;
      const inserted = insertTask.run(
        taskId,
        token.courseId,
        planId,
        token.nextPlanVersion,
        task.episodeId,
        day.date,
        day.date,
        task.startSec,
        task.endSec,
        task.plannedMinutes,
        "pending",
        null,
        null,
        null,
        null,
        1,
        timestamp,
        timestamp,
      );
      ensureOneChange(inserted, "新任务写入失败，请重新预览", {
        taskId,
        planId,
      });
      if (task.originTaskId !== null) {
        taskIdsByPreviewId.set(task.previewId, taskId);
      }
    }
  }

  return { taskCount, taskIdsByPreviewId };
}

function supersedeOldPendingTasks(
  driver: SqliteDriver,
  courseInput: CourseInput,
  preview: CorePlanPreview,
  timestamp: string,
): void {
  const byId = taskMap(courseInput);
  for (const taskId of preview.supersedeTaskIds) {
    const oldTask = byId.get(taskId);
    if (!oldTask || oldTask.status !== "pending") {
      fail("COVERAGE_MISMATCH", "待替代任务不存在或已不是 pending", {
        taskId,
      });
    }
    const result = driver
      .prepare(
        `UPDATE tasks
         SET status = 'superseded',
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND status = 'pending' AND version = ?`,
      )
      .run(timestamp, taskId, oldTask.version ?? 1);
    ensureOneChange(result, "任务已被更新，请重新预览", {
      taskId,
      expectedVersion: oldTask.version ?? 1,
    });
  }
}

function insertSupersessions(
  driver: SqliteDriver,
  token: StoredPreview,
  mappings: SupersessionMapping[],
  taskIdsByPreviewId: Map<string, string>,
  timestamp: string,
): void {
  const insert = driver.prepare(
    `INSERT INTO task_supersessions
      (old_task_id,new_task_id,reason,created_at)
     VALUES (?,?,?,?)`,
  );
  for (const mapping of mappings) {
    const newTaskId = taskIdsByPreviewId.get(mapping.newTaskId);
    if (!newTaskId) {
      fail("COVERAGE_MISMATCH", "替代映射缺少新任务", {
        previewId: mapping.newTaskId,
      });
    }
    const reason =
      mapping.reason === "REPLAN" ? RESCHEDULE_REASON : mapping.reason;
    const result = insert.run(mapping.oldTaskId, newTaskId, reason, timestamp);
    ensureOneChange(result, "替代映射冲突，请重新预览", {
      courseId: token.courseId,
      oldTaskId: mapping.oldTaskId,
      newTaskId,
    });
  }
}

export function createPlansService(
  driver: SqliteDriver,
  now: () => Date,
): PlansService {
  const previews = createPreviewTokenStore<StoredPreview>({
    prefix: "chg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });

  function preview(
    courseId: string,
    input?: PlanPreviewInput,
  ): PlanPreviewDTO {
    validatePreviewInput(input);
    const nowDate = now();
    const nowMs = nowDate.getTime();
    const previewDate = shanghaiToday(nowDate);
    const courseRow = loadCourseRow(driver, courseId);
    if (!courseRow) {
      fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
    }

    const activePlan = loadActivePlanInfo(driver, courseId);
    const courseInput = loadCourseInput(
      driver,
      courseRow,
      activePlan?.version ?? null,
    );
    const settings = getSettings(driver);
    const params = resolveParams(settings, input, previewDate, activePlan);
    const corePreview = runPlanCourse(
      courseInput,
      params,
      previewDate,
      settings.longEpisodeMinutes,
    );
    const nextPlanVersion = loadNextPlanVersion(driver, courseId);
    const inputFingerprint = buildInputFingerprint(courseInput);

    previews.prune(nowMs);
    const changeId = previews.issue(
      {
        courseId,
        courseVersion: Number(courseRow.version),
        previewDate,
        params: cloneParams(params),
        longEpisodeMinutes: settings.longEpisodeMinutes,
        basePlanId: activePlan?.id ?? null,
        basePlanVersion: activePlan?.version ?? null,
        nextPlanVersion,
        inputFingerprint,
      },
      nowMs,
    );

    return buildPreviewDTO(
      changeId,
      courseInput,
      params,
      previewDate,
      corePreview,
      {
        isReplan: activePlan !== null,
        basePlanVersion: activePlan?.version ?? null,
        planVersion: nextPlanVersion,
      },
    );
  }

  function apply(changeId: string, acceptOverdue?: boolean): PlanApplyDTO {
    if (typeof changeId !== "string" || changeId.trim() === "") {
      fail("PREVIEW_EXPIRED", "预览凭证缺失，请重新预览");
    }
    const nowDate = now();
    const nowMs = nowDate.getTime();
    const tokenExisted = previews.hasStored(changeId);
    const token = previews.consume(changeId, nowMs);
    if (!token) {
      if (tokenExisted) {
        fail("PREVIEW_EXPIRED", "预览已超过 10 分钟，请重新预览");
      }
      fail("PREVIEW_EXPIRED", "预览凭证不存在、已使用或已失效");
    }
    if (acceptOverdue !== undefined && typeof acceptOverdue !== "boolean") {
      fail("VALIDATION_FAILED", "acceptOverdue 必须是布尔值", {
        field: "acceptOverdue",
      });
    }
    const today = shanghaiToday(nowDate);
    if (today !== token.previewDate) {
      fail("PREVIEW_EXPIRED", "预览已跨日，请重新预览");
    }

    return driver.transaction(() => {
      const currentCourse = loadCourseRow(driver, token.courseId);
      if (!currentCourse) {
        fail("VERSION_CONFLICT", "课程在预览后已被删除，请重新预览", {
          courseId: token.courseId,
          expectedVersion: token.courseVersion,
        });
      }
      if (Number(currentCourse.version) !== token.courseVersion) {
        fail("VERSION_CONFLICT", "课程已被更新，请刷新后重新预览", {
          expectedVersion: token.courseVersion,
          actualVersion: Number(currentCourse.version),
        });
      }

      const activePlan = loadActivePlanInfo(driver, token.courseId);
      assertActivePlanIdentity(token, activePlan);

      const nextPlanVersion = loadNextPlanVersion(driver, token.courseId);
      if (nextPlanVersion !== token.nextPlanVersion) {
        fail("VERSION_CONFLICT", "计划数据已更新，请重新预览", {
          expectedVersion: token.nextPlanVersion,
          actualVersion: nextPlanVersion,
        });
      }

      const courseInput = loadCourseInput(
        driver,
        currentCourse,
        activePlan?.version ?? null,
      );
      assertPreviewFingerprint(token, courseInput);

      const recomputed = runPlanCourse(
        courseInput,
        cloneParams(token.params),
        token.previewDate,
        token.longEpisodeMinutes,
      );
      if (
        recomputed.mode === "deadline" &&
        !recomputed.feasible &&
        acceptOverdue !== true
      ) {
        fail(
          "DEADLINE_INFEASIBLE",
          "当前目标无法达成，请确认接受超期任务后重新预览并应用",
          {
            deadline:
              token.params.mode === "deadline"
                ? token.params.deadline
                : null,
            maxDailyMinutes:
              token.params.mode === "deadline"
                ? token.params.maxDailyMinutes
                : null,
            requiredDailyMinutes: recomputed.requiredDailyMinutes,
          },
        );
      }
      const mappings = validatedMappings(courseInput, recomputed);
      if (recomputed.finishDate === null) {
        fail("PLAN_CANNOT_PROGRESS", "计划没有生成任何任务");
      }

      const planId =
        `pl_${token.courseId}_${token.nextPlanVersion}`;
      const existingPlan = driver
        .prepare(
          `SELECT id
           FROM plans
           WHERE id = ? OR (course_id = ? AND version = ?)
           LIMIT 1`,
        )
        .get<PlanIdRow>(
          planId,
          token.courseId,
          token.nextPlanVersion,
        );
      if (existingPlan) {
        fail("PLAN_ALREADY_EXISTS", "该课程已有相同的计划，请重新预览", {
          planId: existingPlan.id,
          planVersion: token.nextPlanVersion,
        });
      }

      const timestamp = nowDate.toISOString();
      if (activePlan !== null) {
        const archived = driver
          .prepare(
            `UPDATE plans
             SET status = 'archived'
             WHERE id = ? AND version = ? AND status = 'active'`,
          )
          .run(activePlan.id, activePlan.version);
        ensureOneChange(archived, "生效计划已变化，请重新预览", {
          planId: activePlan.id,
          planVersion: activePlan.version,
        });
      }

      insertPlanRow(driver, token, recomputed, planId, timestamp);
      const inserted = insertPlanTasks(
        driver,
        token,
        recomputed,
        planId,
        timestamp,
      );
      supersedeOldPendingTasks(
        driver,
        courseInput,
        recomputed,
        timestamp,
      );
      insertSupersessions(
        driver,
        token,
        mappings,
        inserted.taskIdsByPreviewId,
        timestamp,
      );

      const updatedCourse = driver
        .prepare(
          `UPDATE courses
           SET version = version + 1, updated_at = ?, plan_stale = 0
           WHERE id = ? AND version = ? AND deleted_at IS NULL`,
        )
        .run(timestamp, token.courseId, token.courseVersion);
      ensureOneChange(
        updatedCourse,
        "课程已被更新，请刷新后重新预览",
        {
          expectedVersion: token.courseVersion,
        },
      );

      return {
        planId,
        planVersion: token.nextPlanVersion,
        taskCount: inserted.taskCount,
        finishDate: recomputed.finishDate,
        keptTaskCount: recomputed.keepTaskIds.length,
        supersededTaskCount: recomputed.supersedeTaskIds.length,
      };
    });
  }

  function replanWithActiveSettings(
    courseId: string,
  ): PlanApplyDTO | null {
    const planId = driver
      .prepare(
        `SELECT id
         FROM plans
         WHERE course_id = ? AND status = 'active'
         LIMIT 1`,
      )
      .get<PlanIdRow>(courseId);
    if (!planId) return null;
    const previewResult = preview(courseId);
    return apply(previewResult.changeId);
  }

  return { preview, apply, replanWithActiveSettings };
}
