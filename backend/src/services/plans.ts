import { PlannerError } from "../../../planner-core/src/errors.ts";
import { planCourse } from "../../../planner-core/src/planner.ts";
import type {
  CourseInput,
  DailyEpisodesParams,
  EpisodeInput,
  PlanPreview as CorePlanPreview,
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
  PlanPreviewDTO,
  PlanPreviewDayDTO,
  PlanPreviewTaskDTO,
  Warning,
  WarningCode,
} from "../types.ts";
import { getSettings } from "./settings.ts";

const PREVIEW_TTL_MS = 10 * 60 * 1000;
const POSITION_POLICY = "replan_full" as const;
const RESCHEDULE_REASON = "reschedule";

const KNOWN_PLANNER_ERRORS = new Set<BackendErrorCode>([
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
]);

export interface PlanPreviewInput {
  mode?: PlanMode;
  dailyEpisodes?: number;
  startDate?: string;
  restWeekdays?: number[];
  speed?: number;
  noteFactor?: number;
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
  daily_episodes: number | null;
  speed_milli: number;
  note_milli: number;
  rest_weekdays: string;
  skip_dates: string;
}

interface ActivePlanInfo {
  id: string;
  version: number;
  mode: "daily_episodes";
  dailyEpisodes: number;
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
  expiresAtMs: number;
  consumed: boolean;
  params: DailyEpisodesParams;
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
  originMappings: Map<string, string[]>;
}

export interface PlansService {
  preview(courseId: string, input?: PlanPreviewInput): PlanPreviewDTO;
  apply(changeId: string): PlanApplyDTO;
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
         id,version,mode,daily_episodes,speed_milli,note_milli,
         rest_weekdays,skip_dates
       FROM plans
       WHERE course_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .get<ActivePlanRow>(courseId);
  if (!row) return null;
  if (row.mode !== "daily_episodes") {
    fail("UNSUPPORTED_MODE", "当前切片只支持 daily_episodes 计划", {
      mode: row.mode,
      supportedMode: "daily_episodes",
    });
  }
  if (row.daily_episodes === null) {
    fail("VERSION_CONFLICT", "生效计划缺少 dailyEpisodes，请重新预览", {
      planId: row.id,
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
    mode: "daily_episodes",
    dailyEpisodes: Number(row.daily_episodes),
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

  const watchedCompletelyEpisodeIds = new Set(
    driver
      .prepare(
        `SELECT w.episode_id
         FROM watch_records w
         JOIN episodes e ON e.id = w.episode_id
         WHERE w.course_id = ?
           AND w.source = 'manual'
           AND w.start_sec = 0
           AND w.end_sec = e.duration_sec
         GROUP BY w.episode_id`,
      )
      .all<{ episode_id: string }>(row.id)
      .map((watched) => watched.episode_id),
  );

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
  if (input.mode !== undefined && input.mode !== "daily_episodes") {
    fail(
      "UNSUPPORTED_MODE",
      "当前切片只支持 daily_episodes 计划",
      { mode: input.mode, supportedMode: "daily_episodes" },
    );
  }
  const runtimeInput = input as Record<string, unknown>;
  for (const field of ["dailyMinutes", "deadline", "maxDailyMinutes"]) {
    if (runtimeInput[field] !== undefined && runtimeInput[field] !== null) {
      fail(
        "UNSUPPORTED_MODE",
        "当前切片只支持 daily_episodes 计划",
        { field, supportedMode: "daily_episodes" },
      );
    }
  }
}

function resolveParams(
  driver: SqliteDriver,
  input: PlanPreviewInput | undefined,
  previewDate: string,
  activePlan: ActivePlanInfo | null,
): DailyEpisodesParams {
  const settings = activePlan === null ? getSettings(driver) : null;
  return {
    mode: "daily_episodes",
    dailyMinutes: null,
    dailyEpisodes:
      input?.dailyEpisodes ??
      activePlan?.dailyEpisodes ??
      settings!.defaultDailyEpisodes,
    deadline: null,
    maxDailyMinutes: null,
    speed:
      input?.speed ??
      activePlan?.speed ??
      settings!.defaultSpeed,
    noteFactor:
      input?.noteFactor ??
      activePlan?.noteFactor ??
      settings!.defaultNoteFactor,
    startDate: input?.startDate ?? previewDate,
    restWeekdays: [
      ...(
        input?.restWeekdays ??
        activePlan?.restWeekdays ??
        settings!.defaultRestWeekdays
      ),
    ],
    skipDates: [...(activePlan?.skipDates ?? [])],
  };
}

function cloneParams(params: DailyEpisodesParams): DailyEpisodesParams {
  return {
    ...params,
    restWeekdays: [...params.restWeekdays],
    skipDates: [...params.skipDates],
  };
}

function runPlanCourse(
  courseInput: CourseInput,
  params: DailyEpisodesParams,
  previewDate: string,
): CorePlanPreview {
  try {
    return planCourse({
      today: previewDate,
      course: courseInput,
      params,
      positionPolicy: POSITION_POLICY,
    });
  } catch (error) {
    if (error instanceof PlannerError) mapPlannerError(error);
    throw error;
  }
}

function buildPreviewDTO(
  changeId: string,
  courseInput: CourseInput,
  params: DailyEpisodesParams,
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
        title: episode.title ?? "",
        startSec: task.startSec,
        endSec: task.endSec,
        plannedMinutes: task.plannedMinutes,
      };
    });
    return {
      date: day.date,
      totalMinutes: day.totalMinutes,
      tasks,
    };
  });

  return {
    changeId,
    courseId: courseInput.id,
    previewDate,
    isReplan: meta.isReplan,
    basePlanVersion: meta.basePlanVersion,
    planVersion: meta.planVersion,
    mode: "daily_episodes",
    dailyEpisodes: params.dailyEpisodes,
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

function assertPreviewCoverage(
  courseInput: CourseInput,
  preview: CorePlanPreview,
): void {
  if (!preview.coverageOk) {
    fail("COVERAGE_MISMATCH", "计划覆盖校验失败，不能应用");
  }

  const episodes = new Map(
    courseInput.episodes.map((episode) => [episode.id, episode]),
  );
  for (const day of preview.days) {
    for (const task of day.tasks) {
      const episode = episodes.get(task.episodeId);
      if (!episode) {
        fail("COVERAGE_MISMATCH", "计划任务引用了不存在的集", {
          episodeId: task.episodeId,
        });
      }
      if (
        episode.available === false ||
        episode.durationSec <= 0 ||
        episode.excludedFromPlan === true
      ) {
        fail("COVERAGE_MISMATCH", "不可排集出现在计划任务中", {
          episodeId: episode.id,
        });
      }
      if (
        !Number.isInteger(task.startSec) ||
        !Number.isInteger(task.endSec) ||
        task.startSec < 0 ||
        task.endSec <= task.startSec ||
        task.endSec > episode.durationSec
      ) {
        fail("COVERAGE_MISMATCH", "计划任务区间不属于对应集", {
          episodeId: episode.id,
          startSec: task.startSec,
          endSec: task.endSec,
          durationSec: episode.durationSec,
        });
      }
    }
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
      null,
      token.params.dailyEpisodes,
      null,
      null,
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
  const originMappings = new Map<string, string[]>();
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
        const newTaskIds = originMappings.get(task.originTaskId) ?? [];
        newTaskIds.push(taskId);
        originMappings.set(task.originTaskId, newTaskIds);
      }
    }
  }

  return { taskCount, originMappings };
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
  courseInput: CourseInput,
  preview: CorePlanPreview,
  originMappings: Map<string, string[]>,
  timestamp: string,
): void {
  const supersedeIds = new Set(preview.supersedeTaskIds);
  const watchedEpisodeIds = new Set(
    courseInput.episodes
      .filter(
        (episode) =>
          episode.watchedCompletely === true &&
          episode.available !== false &&
          episode.durationSec > 0 &&
          episode.excludedFromPlan !== true,
      )
      .map((episode) => episode.id),
  );
  for (const oldTaskId of originMappings.keys()) {
    if (!supersedeIds.has(oldTaskId)) {
      fail("COVERAGE_MISMATCH", "新任务来源不在待替代任务集合中", {
        oldTaskId,
      });
    }
  }
  const byId = taskMap(courseInput);
  for (const oldTaskId of supersedeIds) {
    if (originMappings.has(oldTaskId)) continue;
    const oldTask = byId.get(oldTaskId);
    if (oldTask && watchedEpisodeIds.has(oldTask.episodeId)) continue;
    fail("COVERAGE_MISMATCH", "旧 pending 任务没有生成替代映射", {
      oldTaskId,
    });
  }

  const insert = driver.prepare(
    `INSERT INTO task_supersessions
      (old_task_id,new_task_id,reason,created_at)
     VALUES (?,?,?,?)`,
  );
  for (const [oldTaskId, newTaskIds] of originMappings) {
    for (const newTaskId of newTaskIds) {
      const result = insert.run(
        oldTaskId,
        newTaskId,
        RESCHEDULE_REASON,
        timestamp,
      );
      ensureOneChange(result, "替代映射冲突，请重新预览", {
        courseId: token.courseId,
        oldTaskId,
        newTaskId,
      });
    }
  }
}

export function createPlansService(
  driver: SqliteDriver,
  now: () => Date,
): PlansService {
  const previews = new Map<string, StoredPreview>();
  let sequence = 0;

  function prunePreviews(nowMs: number): void {
    for (const [changeId, token] of previews) {
      if (token.consumed || nowMs > token.expiresAtMs) {
        previews.delete(changeId);
      }
    }
  }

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
    const params = resolveParams(driver, input, previewDate, activePlan);
    const corePreview = runPlanCourse(courseInput, params, previewDate);
    const nextPlanVersion = loadNextPlanVersion(driver, courseId);
    const inputFingerprint = buildInputFingerprint(courseInput);

    prunePreviews(nowMs);
    sequence += 1;
    const changeId = `chg_${nowMs.toString(36)}_${sequence}`;
    previews.set(changeId, {
      courseId,
      courseVersion: Number(courseRow.version),
      previewDate,
      expiresAtMs: nowMs + PREVIEW_TTL_MS,
      consumed: false,
      params: cloneParams(params),
      basePlanId: activePlan?.id ?? null,
      basePlanVersion: activePlan?.version ?? null,
      nextPlanVersion,
      inputFingerprint,
    });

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

  function apply(changeId: string): PlanApplyDTO {
    if (typeof changeId !== "string" || changeId.trim() === "") {
      fail("PREVIEW_EXPIRED", "预览凭证缺失，请重新预览");
    }
    const token = previews.get(changeId);
    if (!token || token.consumed) {
      fail("PREVIEW_EXPIRED", "预览凭证不存在、已使用或已失效");
    }
    token.consumed = true;

    const nowDate = now();
    const nowMs = nowDate.getTime();
    if (nowMs > token.expiresAtMs) {
      fail("PREVIEW_EXPIRED", "预览已超过 10 分钟，请重新预览");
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
      );
      assertPreviewCoverage(courseInput, recomputed);
      if (recomputed.finishDate === null) {
        fail("PLAN_CANNOT_PROGRESS", "计划没有生成任何任务");
      }
      if (recomputed.splitDoneTasks.length !== 0) {
        fail("COVERAGE_MISMATCH", "replan_full 不应生成完成前缀");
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
        courseInput,
        recomputed,
        inserted.originMappings,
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
