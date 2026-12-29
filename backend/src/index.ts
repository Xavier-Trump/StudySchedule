import { createAnalyticsService } from "./services/analytics.ts";
import { createBaselineService } from "./services/baselines.ts";
import { createBackupService } from "./services/backup.ts";
import { createPreferencesService } from "./services/preferences.ts";
import type { UndoReceipt } from "./services/tasks.ts";
import { undoCompletion } from "./services/history.ts";
import type { SqliteDriver } from "./db/driver.ts";
import { getCalendar } from "./services/calendar.ts";
import {
  createCoursesService,
  type CoursesService,
  type ImportVideoInput,
} from "./services/courses.ts";
import { getDay } from "./services/day.ts";
import {
  createPlansService,
  type PlanPreviewInput,
} from "./services/plans.ts";
import {
  createHistoryService,
  type HistoryEntryDTO,
  type HistoryDayDTO,
  type HistoryRangeDTO,
  type HistoryService,
  type RemoveRecordResult,
} from "./services/history.ts";
import {
  createScheduleService,
  type ExtraPreviewDTO,
  type MovePreviewDTO,
  type ScheduleApplyDTO,
  type ScheduleDayDTO,
  type SchedulePreviewDTO,
  type ScheduleService,
  type ScheduleWarning,
} from "./services/schedule.ts";
import {
  getGlobalDailyMinutesWarning,
  getSettings,
  setGlobalDailyMinutesWarning,
  updateSettings,
  type SettingsPatch,
} from "./services/settings.ts";
import {
  createStatsService,
  type StatsSummaryDTO,
} from "./services/stats.ts";
import { previewFavorite, previewVideo } from "./services/sources.ts";
import {
  catchUpOverdue,
  completeTask,
  deferTask,
  restoreSequenceGap,
  skipTask,
} from "./services/tasks.ts";
import { getDayWarnings } from "./services/warnings.ts";
import {
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  defaultFetch,
  type FetchLike,
  type FetchRequestInitLike,
  type FetchResponseLike,
} from "./services/bilibili.ts";

export { BackendError, isBackendError } from "./errors.ts";
export type { BackendErrorCode } from "./errors.ts";

export type {
  SqliteDriver,
  SqliteRow,
  SqliteRunResult,
  SqliteStatement,
  SqlValue,
} from "./db/driver.ts";
export {
  LATEST_SCHEMA_VERSION,
  SCHEMA_MIGRATIONS_DDL,
  SCHEMA_V1_SQL,
} from "./db/schema.ts";
export {
  configureSqliteConnection,
  migrate,
  runMigrations,
} from "./db/migrate.ts";
export { shanghaiToday } from "./dates.ts";
export type {
  MigrationOptions,
  MigrationResult,
} from "./db/migrate.ts";

export {
  DEFAULT_SETTINGS,
  getGlobalDailyMinutesWarning,
  getSettings,
  setGlobalDailyMinutesWarning,
  updateSettings,
} from "./services/settings.ts";
export type {
  Settings,
  SettingsPatch,
} from "./services/settings.ts";

export { getDay, getDayView } from "./services/day.ts";
export {
  getCalendar,
  MAX_CALENDAR_DAYS,
} from "./services/calendar.ts";
export {
  buildDayWarnings,
  getDayWarnings,
  globalDailyOverloadDetails,
  isGlobalOverloaded,
} from "./services/warnings.ts";

export type {
  BlockedReason,
  CalendarDay,
  CalendarView,
  ActivePlanSummaryDTO,
  CatchUpOverdueResultDTO,
  CatchUpSkippedPlanDTO,
  CourseDetailDTO,
  CourseEpisodeDTO,
  CourseRefreshApplyDTO,
  CourseRefreshChangeDTO,
  CourseRefreshCourseChangeDTO,
  CourseRefreshDiffDTO,
  CourseRefreshPreviewDTO,
  CourseSummaryDTO,
  DailyEpisodeOverloadDetails,
  DailyOverloadDetails,
  DayTotals,
  DayView,
  FavoriteCandidateDTO,
  FavoritePreviewDTO,
  GlobalDailyOverloadDetails,
  HiddenCourseSummaryDTO,
  PlanApplyDTO,
  PlanBlockedTaskDTO,
  PlanClippedTaskDTO,
  PlanMode,
  PlanParamsDTO,
  PlanPositionIssueDTO,
  PlanPreviewDTO,
  PlanPreviewDayDTO,
  PlanPreviewTaskDTO,
  PlanSplitDoneTaskDTO,
  RestoreCourseResultDTO,
  SequenceGapDTO,
  SourceEpisodeDTO,
  SourcePreviewDTO,
  TaskDTO,
  TaskStatus,
  VideoSourceDTO,
  Warning,
  WarningCode,
  WarningDetails,
} from "./types.ts";
export type {
  CoursesService,
} from "./services/courses.ts";
export type {
  FetchLike,
  FetchRequestInitLike,
  FetchResponseLike,
} from "./services/bilibili.ts";
export {
  DEFAULT_FAVORITE_LIMIT,
  MAX_FAVORITE_CANDIDATES,
  MAX_FAVORITE_LIMIT,
} from "./services/bilibili.ts";
export type { ImportVideoInput } from "./services/courses.ts";
export type { PlanPreviewInput } from "./services/plans.ts";
export type {
  HistoryEntryDTO,
  HistoryDayDTO,
  HistoryRangeDTO,
  HistoryService,
  RemoveRecordResult,
} from "./services/history.ts";
export {
  createStatsService,
  getStats,
} from "./services/stats.ts";
export type {
  StatsCourseDTO,
  StatsService,
  StatsSummaryDTO,
} from "./services/stats.ts";
export type {
  ExtraPreviewDTO,
  MovePreviewDTO,
  ScheduleApplyDTO,
  ScheduleDayDTO,
  SchedulePreviewDTO,
  ScheduleService,
  ScheduleWarning,
} from "./services/schedule.ts";

export interface BackendOptions {
  sha256?: (text: string) => string;
  fetch?: FetchLike;
  now?: () => Date;
  fetchTimeoutMs?: number;
}

export interface BackendServices {
  analytics: ReturnType<typeof createAnalyticsService>;
  backup: ReturnType<typeof createBackupService>;
  baselines: ReturnType<typeof createBaselineService>;
  preferences: ReturnType<typeof createPreferencesService>;
  settings: {
    get(): ReturnType<typeof getSettings>;
    update(patch: SettingsPatch): ReturnType<typeof getSettings>;
    getGlobalDailyMinutesWarning(): ReturnType<
      typeof getGlobalDailyMinutesWarning
    >;
    setGlobalDailyMinutesWarning(
      value: number | null,
    ): ReturnType<typeof getSettings>;
  };
  day: {
    get(date: string): ReturnType<typeof getDay>;
  };
  calendar: {
    get(from: string, to: string): ReturnType<typeof getCalendar>;
  };
  warnings: {
    getForDay(date: string): ReturnType<typeof getDayWarnings>;
  };
  sources: {
    previewVideo(url: string): ReturnType<typeof previewVideo>;
    previewFavorite(
      input: string,
      cursor?: string | null,
      limit?: number,
    ): ReturnType<typeof previewFavorite>;
  };
  courses: {
    list(): ReturnType<CoursesService["list"]>;
    listHidden(): ReturnType<CoursesService["listHidden"]>;
    get(courseId: string): ReturnType<CoursesService["get"]>;
    importVideo(
      input: ImportVideoInput,
    ): ReturnType<CoursesService["importVideo"]>;
    remove(
      courseId: string,
      expectedVersion: number,
    ): ReturnType<CoursesService["remove"]>;
    restore(
      courseId: string,
      expectedVersion: number,
    ): ReturnType<CoursesService["restore"]>;
    refreshPreview(
      courseId: string,
      expectedVersion: number,
    ): ReturnType<CoursesService["refreshPreview"]>;
    refreshApply(
      changeId: string,
      expectedVersion: number,
    ): ReturnType<CoursesService["refreshApply"]>;
  };
  plans: {
    preview(
      courseId: string,
      input?: PlanPreviewInput,
    ): ReturnType<ReturnType<typeof createPlansService>["preview"]>;
    apply(
      changeId: string,
      acceptOverdue?: boolean,
    ): ReturnType<ReturnType<typeof createPlansService>["apply"]>;
    replanWithActiveSettings(
      courseId: string,
    ): ReturnType<
      ReturnType<typeof createPlansService>["replanWithActiveSettings"]
    >;
  };
  history: {
    get(
      from: string,
      to: string,
    ): ReturnType<HistoryService["get"]>;
    addManual(
      courseId: string,
      episodeId: string,
      watchedOn: string,
    ): ReturnType<HistoryService["addManual"]>;
    updateDate(
      recordId: string,
      watchedOn: string,
      expectedVersion: number,
    ): ReturnType<HistoryService["updateDate"]>;
    removeRecord(
      recordId: string,
      expectedVersion: number,
    ): ReturnType<HistoryService["removeRecord"]>;
  };
  stats: {
    get(): StatsSummaryDTO;
  };
  schedule: {
    previewExtra(
      courseId: string,
      count: number,
    ): ReturnType<ScheduleService["previewExtra"]>;
    previewMove(
      taskId: string,
      targetDate: string,
    ): ReturnType<ScheduleService["previewMove"]>;
    apply(
      changeId: string,
      expectedCourseVersion: number,
    ): ReturnType<ScheduleService["apply"]>;
  };
  tasks: {
    undoCompletion(receipt: UndoReceipt): void;
    catchUpOverdue(): ReturnType<typeof catchUpOverdue>;
    complete(
      taskId: string,
      expectedVersion: number,
    ): ReturnType<typeof completeTask>;
    skip(
      taskId: string,
      expectedVersion: number,
      reason?: string | null,
    ): ReturnType<typeof skipTask>;
    defer(
      taskId: string,
      expectedVersion: number,
    ): ReturnType<typeof deferTask>;
    restoreSequenceGap(
      taskId: string,
      expectedVersion: number,
    ): ReturnType<typeof restoreSequenceGap>;
  };
}

/**
 * Binds the services to an injected SQLite port. The caller owns
 * opening, migrating, and closing the database.
 */
export function createBackend(
  driver: SqliteDriver,
  options: BackendOptions = {},
): BackendServices {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("backend options 必须是对象");
  }
  const now = options.now ?? (() => new Date());
  const fetchTimeoutMs =
    options.fetchTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  if (
    typeof fetchTimeoutMs !== "number" ||
    !Number.isFinite(fetchTimeoutMs) ||
    fetchTimeoutMs <= 0
  ) {
    throw new TypeError("fetchTimeoutMs 必须是正数");
  }

  let fetchImpl: FetchLike | undefined;
  function resolvedFetch(): FetchLike {
    if (options.fetch) return options.fetch;
    if (!fetchImpl) fetchImpl = defaultFetch();
    return fetchImpl;
  }

  let plans = createPlansService(driver, now);
  const history = createHistoryService(driver, now);
  const stats = createStatsService(driver, now);
  let schedule = createScheduleService(driver, now);
  let courses = createCoursesService(driver, now);

  let baselines = createBaselineService(driver, now);
  const sha256 = options.sha256 ?? (() => { throw new Error("当前环境未提供备份校验功能"); });
  const backup = createBackupService(driver, now, sha256, () => {
    // Discard every pre-restore preview, including tokens for identically versioned rows.
    plans = createPlansService(driver, now);
    courses = createCoursesService(driver, now);
    schedule = createScheduleService(driver, now);
    baselines = createBaselineService(driver, now);
  });
  return {
    analytics: createAnalyticsService(driver, now),
    backup,
    baselines: {
      preview: (courseId, input) => baselines.preview(courseId, input),
      apply: (changeId) => baselines.apply(changeId),
      cancel: (changeId) => baselines.cancel(changeId),
      list: (courseId) => baselines.list(courseId),
      withdraw: (courseId, episodeId, expectedVersion) =>
        baselines.withdraw(courseId, episodeId, expectedVersion),
    },
    preferences: createPreferencesService(driver),
    settings: {
      get: () => getSettings(driver),
      update: (patch) => updateSettings(driver, patch),
      getGlobalDailyMinutesWarning: () =>
        getGlobalDailyMinutesWarning(driver),
      setGlobalDailyMinutesWarning: (value) =>
        setGlobalDailyMinutesWarning(driver, value),
    },
    day: {
      get: (date) => getDay(driver, date),
    },
    calendar: {
      get: (from, to) => getCalendar(driver, from, to),
    },
    warnings: {
      getForDay: (date) => getDayWarnings(driver, date),
    },
    sources: {
      previewVideo: (url) =>
        previewVideo(url, resolvedFetch(), fetchTimeoutMs),
      previewFavorite: (input, cursor, limit) =>
        previewFavorite(
          input,
          cursor,
          limit,
          resolvedFetch(),
          fetchTimeoutMs,
        ),
    },
    courses: {
      list: () => courses.list(),
      listHidden: () => courses.listHidden(),
      get: (courseId) => courses.get(courseId),
      importVideo: (input) =>
        courses.importVideo(input, resolvedFetch(), fetchTimeoutMs),
      remove: (courseId, expectedVersion) =>
        courses.remove(courseId, expectedVersion),
      restore: (courseId, expectedVersion) =>
        courses.restore(courseId, expectedVersion),
      refreshPreview: (courseId, expectedVersion) =>
        courses.refreshPreview(
          courseId,
          expectedVersion,
          resolvedFetch(),
          fetchTimeoutMs,
        ),
      refreshApply: (changeId, expectedVersion) =>
        courses.refreshApply(changeId, expectedVersion),
    },
    plans: {
      preview: (courseId, input) => plans.preview(courseId, input),
      apply: (changeId, acceptOverdue) =>
        plans.apply(changeId, acceptOverdue),
      replanWithActiveSettings: (courseId) =>
        plans.replanWithActiveSettings(courseId),
    },
    history: {
      get: (from, to) => history.get(from, to),
      addManual: (courseId, episodeId, watchedOn) =>
        history.addManual(courseId, episodeId, watchedOn),
      updateDate: (recordId, watchedOn, expectedVersion) =>
        history.updateDate(recordId, watchedOn, expectedVersion),
      removeRecord: (recordId, expectedVersion) =>
        history.removeRecord(recordId, expectedVersion),
    },
    stats: {
      get: () => stats.get(),
    },
    schedule: {
      previewExtra: (courseId, count) =>
        schedule.previewExtra(courseId, count),
      previewMove: (taskId, targetDate) =>
        schedule.previewMove(taskId, targetDate),
      apply: (changeId, expectedCourseVersion) =>
        schedule.apply(changeId, expectedCourseVersion),
    },
    tasks: {
      undoCompletion: (receipt) => undoCompletion(driver, receipt, now),
      catchUpOverdue: () => catchUpOverdue(driver, now),
      complete: (taskId, expectedVersion) =>
        completeTask(driver, taskId, expectedVersion, now),
      defer: (taskId, expectedVersion) =>
        deferTask(driver, taskId, expectedVersion, now),
      restoreSequenceGap: (taskId, expectedVersion) =>
        restoreSequenceGap(driver, taskId, expectedVersion, now),
      skip: (taskId, expectedVersion, reason) =>
        skipTask(driver, taskId, expectedVersion, reason, now),
    },
  };
}
