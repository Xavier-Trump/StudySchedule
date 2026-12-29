import { getCourseAliases } from "./preferences.ts";
import type { SqliteDriver } from "../db/driver.ts";
import {
  addDays,
  daysBetween,
  enumerateDates,
  formatDateMs,
  isoWeekday,
  parseDateMs,
  shanghaiToday,
} from "../dates.ts";
import { fail } from "../errors.ts";
import type { PlanMode, TaskStatus } from "../types.ts";

export type AnalyticsWindowDays = 7 | 30;
export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;
export type PredictionStatus = "ok" | "completed" | "unavailable";
export type PredictionReason =
  | "NO_ACTIVE_PLAN"
  | "PLAN_STALE"
  | "BLOCKED_TASKS"
  | "INSUFFICIENT_STUDY_DAYS"
  | "ZERO_RECENT_SPEED"
  | "PLAN_CHANGED"
  | "NO_FUTURE_WORKDAYS";
export type ComparisonState = "behind" | "on_track" | "ahead";
export type ComparisonBasis = "deadline" | "current_finish_date";

export interface AnalyticsHeatmapDayDTO {
  date: string;
  watchedSec: number;
  level: HeatmapLevel;
  isFuture: boolean;
}

export interface AnalyticsHeatmapDTO {
  from: string;
  to: string;
  today: string;
  weekCount: 12;
  days: AnalyticsHeatmapDayDTO[];
}

export interface AnalyticsTrendDayDTO {
  date: string;
  watchedSec: number;
}

export interface AnalyticsTrendDTO {
  windowDays: AnalyticsWindowDays;
  from: string;
  to: string;
  sumDailySec: number;
  maxDaySec: number;
  days: AnalyticsTrendDayDTO[];
}

export interface AnalyticsCourseWatchDTO {
  courseId: string;
  title: string;
  windowSec: number;
  share: number;
  totalSec: number;
  weekSec: number;
  monthSec: number;
}

export interface AnalyticsWatchDTO {
  today: string;
  windowDays: AnalyticsWindowDays;
  windowStart: string;
  windowEnd: string;
  weekStart: string;
  weekEnd: string;
  monthStart: string;
  monthEnd: string;
  totalSec: number;
  weekSec: number;
  monthSec: number;
  windowSec: number;
  isEmpty: boolean;
  courses: AnalyticsCourseWatchDTO[];
}

export interface AnalyticsCompletionDTO {
  from: string;
  to: string;
  doneCount: number;
  pendingCount: number;
  skippedCount: number;
  supersededCount: number;
  denominator: number;
  completionRate: number;
  hasStats: boolean;
  streakDays: number;
  streakBreakDate: string | null;
}

export interface AnalyticsPlanComparisonDTO {
  from: string;
  to: string;
  plannedTaskMinutes: number;
  completedTaskMinutes: number;
  skippedTaskMinutes: number;
  watchedSec: number;
  remainingMinutes: number;
  remainingTaskCount: number;
  blockedCount: number;
  blockedMinutes: number;
  dueThisWeekPendingCount: number;
  weekStart: string;
  weekEnd: string;
}

export interface AnalyticsPredictionPlanDTO {
  planId: string;
  planVersion: number;
  mode: PlanMode;
  startDate: string;
  deadline: string | null;
  currentFinishDate: string;
  restWeekdays: number[];
  skipDates: string[];
  speed: number;
  noteFactor: number;
}

export interface AnalyticsPredictionSampleDTO {
  from: string;
  to: string;
  days: 7;
  eligibleStudyDays: number;
  completedMinutes: number;
  completedTaskCount: number;
  dailyAverageMinutes: number;
  todayIsStudyDay: boolean;
  todayCompletedMinutes: number;
  todayCapacityMinutes: number;
}

export interface AnalyticsComparisonDTO {
  basis: ComparisonBasis;
  basisDate: string;
  deltaDays: number;
  delayDays: number;
  aheadDays: number;
  state: ComparisonState;
  label: string;
  shouldWarn: boolean;
  canPreviewAdjust: boolean;
  canEditTarget: boolean;
}

export interface AnalyticsPredictionDTO {
  status: PredictionStatus;
  reason: PredictionReason | null;
  message: string | null;
  currentFinishDate: string | null;
  estimatedEndDate: string | null;
  estimatedAdditionalStudyDays: number | null;
  remainingMinutes: number;
  remainingTaskCount: number;
  sample: AnalyticsPredictionSampleDTO;
  activePlan: AnalyticsPredictionPlanDTO | null;
  comparison: AnalyticsComparisonDTO | null;
}

export interface AnalyticsDTO {
  today: string;
  courseId: string | null;
  courseTitle: string | null;
  windowDays: AnalyticsWindowDays;
  heatmap: AnalyticsHeatmapDTO;
  watch: AnalyticsWatchDTO;
  trend: AnalyticsTrendDTO;
  completion: AnalyticsCompletionDTO;
  plan: AnalyticsPlanComparisonDTO;
  prediction: AnalyticsPredictionDTO | null;
}

export interface AnalyticsService {
  forecast(courseId: string): AnalyticsPredictionDTO;
  get(courseId: string | null, windowDays: 7 | 30): AnalyticsDTO;
}

interface CourseRow {
  id: string;
  title: string;
  plan_stale: number;
}

interface WatchRecordRow {
  course_id: string;
  episode_id: string;
  watched_on: string;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

interface TaskAnalyticsRow {
  id: string;
  course_id: string;
  plan_id: string;
  episode_id: string;
  scheduled_date: string;
  start_sec: number;
  end_sec: number;
  planned_minutes: number;
  status: TaskStatus;
  completed_at: string | null;
  duration_sec: number;
  available: number;
  excluded_from_plan: number;
  mode: PlanMode;
  deadline: string | null;
  speed_milli: number;
  note_milli: number;
}

interface ActivePlanRow {
  id: string;
  course_id: string;
  version: number;
  mode: PlanMode;
  deadline: string | null;
  speed_milli: number;
  note_milli: number;
  rest_weekdays: string;
  skip_dates: string;
  start_date: string;
}

interface ActivePlanInfo {
  id: string;
  courseId: string;
  version: number;
  mode: PlanMode;
  deadline: string | null;
  speedMilli: number;
  noteMilli: number;
  restWeekdays: number[];
  skipDates: string[];
  startDate: string;
}

interface DateBounds {
  from: string;
  to: string;
}

interface Interval {
  start: number;
  end: number;
}

interface WatchInterval extends Interval {
  watchedOn: string;
}

interface CourseWatchTotals {
  totalSec: number;
  weekSec: number;
  monthSec: number;
  windowSec: number;
}

interface WatchComputation {
  watch: AnalyticsWatchDTO;
  dailySecByDate: Map<string, number>;
}

interface TaskMetrics {
  completion: AnalyticsCompletionDTO;
  plan: AnalyticsPlanComparisonDTO;
  remainingMinutes: number;
  remainingTaskCount: number;
  blockedCount: number;
}

const HEATMAP_WEEK_COUNT = 12;
const HEATMAP_DAY_COUNT = HEATMAP_WEEK_COUNT * 7;
const PREDICTION_SAMPLE_DAYS = 7;
const MIN_STUDY_DAYS_FOR_PREDICTION = 3;
const MAX_PROJECTION_DAYS = 366000;
const BAND_30_MIN_SEC = 30 * 60;
const BAND_60_MIN_SEC = 60 * 60;
const BAND_120_MIN_SEC = 120 * 60;

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function validateWindowDays(windowDays: unknown): asserts windowDays is 7 | 30 {
  if (windowDays !== 7 && windowDays !== 30) {
    fail("VALIDATION_FAILED", "windowDays 必须是 7 或 30", {
      field: "windowDays",
      value: windowDays,
    });
  }
}

function validateCourseId(courseId: unknown): asserts courseId is string | null {
  if (
    courseId !== null &&
    (typeof courseId !== "string" || courseId.trim() === "")
  ) {
    fail("VALIDATION_FAILED", "courseId 必须是非空字符串或 null", {
      field: "courseId",
      value: courseId,
    });
  }
}

function weekBounds(today: string): DateBounds {
  const from = addDays(today, 1 - isoWeekday(today));
  return { from, to: addDays(from, 6) };
}

function monthBounds(today: string): DateBounds {
  const date = new Date(parseDateMs(today));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  return {
    from: formatDateMs(Date.UTC(year, month, 1)),
    to: formatDateMs(Date.UTC(year, month + 1, 0)),
  };
}

function heatLevel(watchedSec: number): HeatmapLevel {
  if (watchedSec <= 0) return 0;
  if (watchedSec < BAND_30_MIN_SEC) return 1;
  if (watchedSec < BAND_60_MIN_SEC) return 2;
  if (watchedSec < BAND_120_MIN_SEC) return 3;
  return 4;
}

function clipWatchRow(row: WatchRecordRow): Interval | null {
  const start = Number(row.start_sec);
  const end = Number(row.end_sec);
  const duration = Number(row.duration_sec);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    !Number.isInteger(duration)
  ) {
    return null;
  }
  const clippedStart = Math.max(0, start);
  const clippedEnd = Math.min(end, duration);
  if (clippedEnd <= clippedStart) return null;
  return { start: clippedStart, end: clippedEnd };
}

function unionSeconds(intervals: readonly Interval[]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  let total = 0;
  let currentStart = sorted[0].start;
  let currentEnd = sorted[0].end;
  for (let index = 1; index < sorted.length; index += 1) {
    const interval = sorted[index];
    if (interval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, interval.end);
    } else {
      total += currentEnd - currentStart;
      currentStart = interval.start;
      currentEnd = interval.end;
    }
  }
  total += currentEnd - currentStart;
  return total;
}

function unionSecondsInRange(
  intervals: readonly WatchInterval[],
  range: DateBounds,
): number {
  const filtered: Interval[] = [];
  for (const interval of intervals) {
    if (interval.watchedOn < range.from || interval.watchedOn > range.to) {
      continue;
    }
    filtered.push(interval);
  }
  return unionSeconds(filtered);
}

function loadVisibleCourses(
  driver: SqliteDriver,
  courseId: string | null,
): CourseRow[] {
  if (courseId === null) {
    return driver
      .prepare(
        `SELECT id,title,plan_stale
         FROM courses
         WHERE deleted_at IS NULL
         ORDER BY id`,
      )
      .all<CourseRow>();
  }
  const row = driver
    .prepare(
      `SELECT id,title,plan_stale
       FROM courses
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .get<CourseRow>(courseId);
  if (!row) {
    fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
  }
  return [row];
}

function computeWatch(
  driver: SqliteDriver,
  courses: readonly CourseRow[],
  courseId: string | null,
  today: string,
  windowDays: AnalyticsWindowDays,
  windowStart: string,
  week: DateBounds,
  month: DateBounds,
): WatchComputation {
  const totalsByCourse = new Map<string, CourseWatchTotals>();
  for (const course of courses) {
    totalsByCourse.set(course.id, {
      totalSec: 0,
      weekSec: 0,
      monthSec: 0,
      windowSec: 0,
    });
  }

  const baseSql = `SELECT
     w.course_id,
     w.episode_id,
     w.watched_on,
     w.start_sec,
     w.end_sec,
     e.duration_sec
   FROM watch_records w
   JOIN courses c ON c.id = w.course_id
   JOIN episodes e ON e.id = w.episode_id
   WHERE c.deleted_at IS NULL`;
  const records =
    courseId === null
      ? driver.prepare(baseSql).all<WatchRecordRow>()
      : driver
          .prepare(`${baseSql} AND w.course_id = ?`)
          .all<WatchRecordRow>(courseId);

  const groups = new Map<
    string,
    { courseId: string; intervals: WatchInterval[] }
  >();
  for (const record of records) {
    const interval = clipWatchRow(record);
    if (!interval) continue;
    const key = `${record.course_id}\u0000${record.episode_id}`;
    let group = groups.get(key);
    if (!group) {
      group = { courseId: record.course_id, intervals: [] };
      groups.set(key, group);
    }
    group.intervals.push({
      watchedOn: record.watched_on,
      start: interval.start,
      end: interval.end,
    });
  }

  const windowRange: DateBounds = { from: windowStart, to: today };
  const dailySecByDate = new Map<string, number>();
  for (const group of groups.values()) {
    const totals = totalsByCourse.get(group.courseId);
    if (!totals) continue;
    totals.totalSec += unionSeconds(group.intervals);
    totals.weekSec += unionSecondsInRange(group.intervals, week);
    totals.monthSec += unionSecondsInRange(group.intervals, month);
    totals.windowSec += unionSecondsInRange(group.intervals, windowRange);

    const intervalsByDate = new Map<string, Interval[]>();
    for (const interval of group.intervals) {
      const dayIntervals = intervalsByDate.get(interval.watchedOn) ?? [];
      dayIntervals.push(interval);
      intervalsByDate.set(interval.watchedOn, dayIntervals);
    }
    for (const [date, intervals] of intervalsByDate) {
      dailySecByDate.set(
        date,
        (dailySecByDate.get(date) ?? 0) + unionSeconds(intervals),
      );
    }
  }

  const totalWindowSec = courses.reduce(
    (total, course) => total + (totalsByCourse.get(course.id)?.windowSec ?? 0),
    0,
  );
  const courseItems = courses
    .map((course) => {
      const totals = totalsByCourse.get(course.id) ?? {
        totalSec: 0,
        weekSec: 0,
        monthSec: 0,
        windowSec: 0,
      };
      return {
        courseId: course.id,
        title: course.title,
        windowSec: totals.windowSec,
        share: totalWindowSec > 0 ? totals.windowSec / totalWindowSec : 0,
        totalSec: totals.totalSec,
        weekSec: totals.weekSec,
        monthSec: totals.monthSec,
      };
    })
    .sort(
      (left, right) =>
        right.windowSec - left.windowSec ||
        right.totalSec - left.totalSec ||
        compareText(left.courseId, right.courseId),
    );

  const totalSec = courseItems.reduce((sum, item) => sum + item.totalSec, 0);
  const weekSec = courseItems.reduce((sum, item) => sum + item.weekSec, 0);
  const monthSec = courseItems.reduce((sum, item) => sum + item.monthSec, 0);
  const windowSec = courseItems.reduce((sum, item) => sum + item.windowSec, 0);

  return {
    watch: {
      today,
      windowDays,
      windowStart,
      windowEnd: today,
      weekStart: week.from,
      weekEnd: week.to,
      monthStart: month.from,
      monthEnd: month.to,
      totalSec,
      weekSec,
      monthSec,
      windowSec,
      isEmpty: windowSec === 0,
      courses: courseItems,
    },
    dailySecByDate,
  };
}

function buildHeatmap(
  today: string,
  dailySecByDate: ReadonlyMap<string, number>,
): AnalyticsHeatmapDTO {
  const currentMonday = addDays(today, 1 - isoWeekday(today));
  const from = addDays(currentMonday, -(HEATMAP_WEEK_COUNT - 1) * 7);
  const to = addDays(currentMonday, 6);
  const days = enumerateDates(from, to).map(
    (date): AnalyticsHeatmapDayDTO => {
      const isFuture = date > today;
      const watchedSec = isFuture ? 0 : (dailySecByDate.get(date) ?? 0);
      return {
        date,
        watchedSec,
        level: heatLevel(watchedSec),
        isFuture,
      };
    },
  );
  if (days.length !== HEATMAP_DAY_COUNT) {
    fail("VALIDATION_FAILED", "热力图日期范围异常", {
      from,
      to,
      dayCount: days.length,
    });
  }
  return {
    from,
    to,
    today,
    weekCount: 12,
    days,
  };
}

function buildTrend(
  today: string,
  windowDays: AnalyticsWindowDays,
  windowStart: string,
  dailySecByDate: ReadonlyMap<string, number>,
): AnalyticsTrendDTO {
  const days = enumerateDates(windowStart, today).map(
    (date): AnalyticsTrendDayDTO => ({
      date,
      watchedSec: dailySecByDate.get(date) ?? 0,
    }),
  );
  let sumDailySec = 0;
  let maxDaySec = 0;
  for (const day of days) {
    sumDailySec += day.watchedSec;
    if (day.watchedSec > maxDaySec) maxDaySec = day.watchedSec;
  }
  return {
    windowDays,
    from: windowStart,
    to: today,
    sumDailySec,
    maxDaySec,
    days,
  };
}

function loadTaskRows(
  driver: SqliteDriver,
  courseId: string | null,
): TaskAnalyticsRow[] {
  const baseSql = `SELECT
     t.id,
     t.course_id,
     t.plan_id,
     t.episode_id,
     t.scheduled_date,
     t.start_sec,
     t.end_sec,
     t.planned_minutes,
     t.status,
     t.completed_at,
     e.duration_sec,
     e.available,
     e.excluded_from_plan,
     p.mode,
     p.deadline,
     p.speed_milli,
     p.note_milli
   FROM tasks t
   JOIN courses c ON c.id = t.course_id
   JOIN episodes e ON e.id = t.episode_id
   JOIN plans p ON p.id = t.plan_id
   WHERE c.deleted_at IS NULL`;
  if (courseId === null) {
    return driver.prepare(baseSql).all<TaskAnalyticsRow>();
  }
  return driver
    .prepare(`${baseSql} AND t.course_id = ?`)
    .all<TaskAnalyticsRow>(courseId);
}

function isBlockedPending(row: TaskAnalyticsRow): boolean {
  if (row.status !== "pending") return false;
  if (Number(row.available) === 0 || Number(row.duration_sec) <= 0) {
    return true;
  }
  if (Number(row.excluded_from_plan) === 1) return true;
  return Number(row.start_sec) >= Number(row.duration_sec);
}

function computeTaskMetrics(
  tasks: readonly TaskAnalyticsRow[],
  today: string,
  windowStart: string,
  week: DateBounds,
): TaskMetrics {
  let doneCount = 0;
  let pendingCount = 0;
  let skippedCount = 0;
  let supersededCount = 0;
  let plannedTaskMinutes = 0;
  let completedTaskMinutes = 0;
  let skippedTaskMinutes = 0;
  let remainingMinutes = 0;
  let remainingTaskCount = 0;
  let blockedCount = 0;
  let blockedMinutes = 0;
  let dueThisWeekPendingCount = 0;
  const streakByDate = new Map<
    string,
    { total: number; pending: number }
  >();

  for (const row of tasks) {
    const minutes = Number(row.planned_minutes);
    if (row.scheduled_date >= windowStart && row.scheduled_date <= today) {
      if (row.status === "done") {
        doneCount += 1;
      } else if (row.status === "pending") {
        pendingCount += 1;
      } else if (row.status === "skipped") {
        skippedCount += 1;
      } else if (row.status === "superseded") {
        supersededCount += 1;
      }
    }

    if (row.status === "superseded") continue;

    if (row.scheduled_date >= windowStart && row.scheduled_date <= today) {
      plannedTaskMinutes += minutes;
      if (row.status === "done") {
        completedTaskMinutes += minutes;
      } else if (row.status === "skipped") {
        skippedTaskMinutes += minutes;
      }
    }

    if (row.status === "pending") {
      remainingMinutes += minutes;
      remainingTaskCount += 1;
      if (isBlockedPending(row)) {
        blockedCount += 1;
        blockedMinutes += minutes;
      }
      if (row.scheduled_date >= week.from && row.scheduled_date <= week.to) {
        dueThisWeekPendingCount += 1;
      }
    }

    if (row.scheduled_date <= today) {
      const day = streakByDate.get(row.scheduled_date) ?? {
        total: 0,
        pending: 0,
      };
      day.total += 1;
      if (row.status === "pending") day.pending += 1;
      streakByDate.set(row.scheduled_date, day);
    }
  }

  const denominator = doneCount + pendingCount;
  const completionRate = denominator > 0 ? doneCount / denominator : 0;

  let streakDays = 0;
  let streakBreakDate: string | null = null;
  const dates = [...streakByDate.keys()].sort().reverse();
  for (const date of dates) {
    const day = streakByDate.get(date);
    if (!day) continue;
    if (date === today) {
      if (day.pending === 0 && day.total > 0) streakDays += 1;
      continue;
    }
    if (day.pending > 0) {
      streakBreakDate = date;
      break;
    }
    if (day.total > 0) streakDays += 1;
  }

  return {
    completion: {
      from: windowStart,
      to: today,
      doneCount,
      pendingCount,
      skippedCount,
      supersededCount,
      denominator,
      completionRate,
      hasStats: denominator > 0,
      streakDays,
      streakBreakDate,
    },
    plan: {
      from: windowStart,
      to: today,
      plannedTaskMinutes,
      completedTaskMinutes,
      skippedTaskMinutes,
      watchedSec: 0,
      remainingMinutes,
      remainingTaskCount,
      blockedCount,
      blockedMinutes,
      dueThisWeekPendingCount,
      weekStart: week.from,
      weekEnd: week.to,
    },
    remainingMinutes,
    remainingTaskCount,
    blockedCount,
  };
}

function parseRestWeekdays(raw: string): number[] {
  try {
    const decoded: unknown = JSON.parse(raw);
    if (!Array.isArray(decoded)) return [];
    const result: number[] = [];
    for (const value of decoded) {
      if (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 1 &&
        value <= 7 &&
        !result.includes(value)
      ) {
        result.push(value);
      }
    }
    return result;
  } catch {
    return [];
  }
}

function parseSkipDates(raw: string): string[] {
  try {
    const decoded: unknown = JSON.parse(raw);
    if (!Array.isArray(decoded)) return [];
    const result: string[] = [];
    for (const value of decoded) {
      if (typeof value !== "string") continue;
      try {
        parseDateMs(value);
      } catch {
        continue;
      }
      if (!result.includes(value)) result.push(value);
    }
    return result;
  } catch {
    return [];
  }
}

function loadActivePlan(
  driver: SqliteDriver,
  courseId: string,
): ActivePlanInfo | null {
  const row = driver
    .prepare(
      `SELECT
         id,course_id,version,mode,deadline,speed_milli,note_milli,
         rest_weekdays,skip_dates,start_date
       FROM plans
       WHERE course_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .get<ActivePlanRow>(courseId);
  if (!row) return null;
  return {
    id: row.id,
    courseId: row.course_id,
    version: Number(row.version),
    mode: row.mode,
    deadline: row.deadline,
    speedMilli: Number(row.speed_milli),
    noteMilli: Number(row.note_milli),
    restWeekdays: parseRestWeekdays(row.rest_weekdays),
    skipDates: parseSkipDates(row.skip_dates),
    startDate: row.start_date,
  };
}

function shanghaiDateOfTimestamp(timestamp: string | null): string | null {
  if (timestamp === null || timestamp.trim() === "") return null;
  const trimmed = timestamp.trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return shanghaiToday(parsed);
  }
  const datePrefix = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (!datePrefix) return null;
  try {
    parseDateMs(datePrefix[1]);
  } catch {
    return null;
  }
  return datePrefix[1];
}

function emptySample(
  today: string,
): AnalyticsPredictionSampleDTO {
  const from = addDays(today, -PREDICTION_SAMPLE_DAYS);
  const to = addDays(today, -1);
  return {
    from,
    to,
    days: 7,
    eligibleStudyDays: 0,
    completedMinutes: 0,
    completedTaskCount: 0,
    dailyAverageMinutes: 0,
    todayIsStudyDay: false,
    todayCompletedMinutes: 0,
    todayCapacityMinutes: 0,
  };
}

function nthStudyDayAfter(
  today: string,
  count: number,
  isStudyDay: (date: string) => boolean,
): string | null {
  if (count <= 0) return today;
  let found = 0;
  for (let offset = 1; offset <= MAX_PROJECTION_DAYS; offset += 1) {
    const date = addDays(today, offset);
    if (!isStudyDay(date)) continue;
    found += 1;
    if (found === count) return date;
  }
  return null;
}

function buildPrediction(
  today: string,
  tasks: readonly TaskAnalyticsRow[],
  activePlan: ActivePlanInfo | null,
  planStale: boolean,
  remainingMinutes: number,
  remainingTaskCount: number,
  blockedCount: number,
): AnalyticsPredictionDTO {
  if (!activePlan) {
    return {
      status: "unavailable",
      reason: "NO_ACTIVE_PLAN",
      message: "还没有生效计划",
      currentFinishDate: null,
      estimatedEndDate: null,
      estimatedAdditionalStudyDays: null,
      remainingMinutes,
      remainingTaskCount,
      sample: emptySample(today),
      activePlan: null,
      comparison: null,
    };
  }

  let finishDate: string | null = null;
  for (const row of tasks) {
    if (row.plan_id !== activePlan.id || row.status === "superseded") continue;
    if (finishDate === null || row.scheduled_date > finishDate) {
      finishDate = row.scheduled_date;
    }
  }
  const currentFinishDate = finishDate ?? activePlan.startDate;
  const activePlanDto: AnalyticsPredictionPlanDTO = {
    planId: activePlan.id,
    planVersion: activePlan.version,
    mode: activePlan.mode,
    startDate: activePlan.startDate,
    deadline: activePlan.deadline,
    currentFinishDate,
    restWeekdays: [...activePlan.restWeekdays],
    skipDates: [...activePlan.skipDates],
    speed: activePlan.speedMilli / 1000,
    noteFactor: activePlan.noteMilli / 1000,
  };

  const isStudyDay = (date: string): boolean =>
    date >= activePlan.startDate &&
    !activePlan.restWeekdays.includes(isoWeekday(date)) &&
    !activePlan.skipDates.includes(date);

  const sampleFrom = addDays(today, -PREDICTION_SAMPLE_DAYS);
  const sampleTo = addDays(today, -1);
  const eligibleDates = new Set<string>();
  for (const date of enumerateDates(sampleFrom, sampleTo)) {
    if (isStudyDay(date)) eligibleDates.add(date);
  }

  let completedMinutes = 0;
  let completedTaskCount = 0;
  let todayCompletedMinutes = 0;
  let incomparable = false;
  for (const row of tasks) {
    if (row.status !== "done") continue;
    const completedDate = shanghaiDateOfTimestamp(row.completed_at);
    if (completedDate === null) continue;
    if (completedDate === today) {
      todayCompletedMinutes += Number(row.planned_minutes);
    }
    if (completedDate < sampleFrom || completedDate > sampleTo) continue;
    if (
      row.mode !== activePlan.mode ||
      Number(row.speed_milli) !== activePlan.speedMilli ||
      Number(row.note_milli) !== activePlan.noteMilli
    ) {
      incomparable = true;
    }
    if (eligibleDates.has(completedDate)) {
      completedMinutes += Number(row.planned_minutes);
      completedTaskCount += 1;
    }
  }

  const eligibleStudyDays = eligibleDates.size;
  const dailyAverageMinutes =
    eligibleStudyDays > 0 ? completedMinutes / eligibleStudyDays : 0;
  const todayIsStudyDay = isStudyDay(today);
  const todayCapacityMinutes = todayIsStudyDay
    ? Math.max(0, dailyAverageMinutes - todayCompletedMinutes)
    : 0;
  const sample: AnalyticsPredictionSampleDTO = {
    from: sampleFrom,
    to: sampleTo,
    days: 7,
    eligibleStudyDays,
    completedMinutes,
    completedTaskCount,
    dailyAverageMinutes,
    todayIsStudyDay,
    todayCompletedMinutes,
    todayCapacityMinutes,
  };

  const unavailable = (
    reason: PredictionReason,
    message: string,
  ): AnalyticsPredictionDTO => ({
    status: "unavailable",
    reason,
    message,
    currentFinishDate,
    estimatedEndDate: null,
    estimatedAdditionalStudyDays: null,
    remainingMinutes,
    remainingTaskCount,
    sample,
    activePlan: activePlanDto,
    comparison: null,
  });

  if (planStale) {
    return unavailable("PLAN_STALE", "课程内容有更新，当前计划待重排");
  }
  if (blockedCount > 0) {
    return unavailable("BLOCKED_TASKS", "存在受阻任务，请先处理");
  }
  if (remainingTaskCount === 0) {
    return {
      status: "completed",
      reason: null,
      message: "已全部完成",
      currentFinishDate,
      estimatedEndDate: null,
      estimatedAdditionalStudyDays: null,
      remainingMinutes,
      remainingTaskCount,
      sample,
      activePlan: activePlanDto,
      comparison: null,
    };
  }
  if (incomparable) {
    return unavailable("PLAN_CHANGED", "近期调整过计划参数，样本不可比");
  }
  if (eligibleStudyDays < MIN_STUDY_DAYS_FOR_PREDICTION) {
    return unavailable(
      "INSUFFICIENT_STUDY_DAYS",
      "近 7 天有效学习日不足 3 天",
    );
  }
  if (completedMinutes <= 0) {
    return unavailable(
      "ZERO_RECENT_SPEED",
      "近 7 天没有完成记录，无法估算速度",
    );
  }

  let estimatedEndDate: string;
  let estimatedAdditionalStudyDays: number;
  if (remainingMinutes <= todayCapacityMinutes + 1e-9) {
    estimatedEndDate = today;
    estimatedAdditionalStudyDays = 0;
  } else {
    const remainingAfterToday = remainingMinutes - todayCapacityMinutes;
    estimatedAdditionalStudyDays = Math.max(
      1,
      Math.ceil(
        (remainingAfterToday * eligibleStudyDays) / completedMinutes - 1e-9,
      ),
    );
    const found = nthStudyDayAfter(
      today,
      estimatedAdditionalStudyDays,
      isStudyDay,
    );
    if (found === null) {
      return unavailable(
        "NO_FUTURE_WORKDAYS",
        "当前计划日历没有可用的未来学习日",
      );
    }
    estimatedEndDate = found;
  }

  const basis: ComparisonBasis =
    activePlan.mode === "deadline" && activePlan.deadline !== null
      ? "deadline"
      : "current_finish_date";
  const basisDate =
    basis === "deadline"
      ? (activePlan.deadline as string)
      : currentFinishDate;
  const deltaDays = daysBetween(basisDate, estimatedEndDate);
  const delayDays = Math.max(0, deltaDays);
  const aheadDays = Math.max(0, -deltaDays);
  const state: ComparisonState =
    deltaDays > 0 ? "behind" : deltaDays < 0 ? "ahead" : "on_track";
  let label: string;
  if (basis === "deadline") {
    label =
      deltaDays > 0
        ? `预计晚 ${deltaDays} 天`
        : deltaDays < 0
          ? `预计提前 ${-deltaDays} 天`
          : "预计按期完成";
  } else {
    label =
      deltaDays > 0
        ? `预计比当前计划晚 ${deltaDays} 天`
        : deltaDays < 0
          ? `预计比当前计划提前 ${-deltaDays} 天`
          : "与当前计划一致";
  }
  const shouldWarn = deltaDays > 0;
  const comparison: AnalyticsComparisonDTO = {
    basis,
    basisDate,
    deltaDays,
    delayDays,
    aheadDays,
    state,
    label,
    shouldWarn,
    canPreviewAdjust: shouldWarn,
    canEditTarget: activePlan.mode === "deadline",
  };

  return {
    status: "ok",
    reason: null,
    message: null,
    currentFinishDate,
    estimatedEndDate,
    estimatedAdditionalStudyDays,
    remainingMinutes,
    remainingTaskCount,
    sample,
    activePlan: activePlanDto,
    comparison,
  };
}

export function createAnalyticsService(
  driver: SqliteDriver,
  now: () => Date,
): AnalyticsService {
  return {
    forecast(courseId) {
      const today = shanghaiToday(now());
      const [course] = loadVisibleCourses(driver, courseId);
      const tasks = loadTaskRows(driver, courseId);
      const metrics = computeTaskMetrics(tasks, today, addDays(today, -6), weekBounds(today));
      return buildPrediction(
        today, tasks, loadActivePlan(driver, courseId), Boolean(course.plan_stale),
        metrics.remainingMinutes, metrics.remainingTaskCount, metrics.blockedCount,
      );
    },
    get(courseId: string | null, windowDays: 7 | 30): AnalyticsDTO {
      validateCourseId(courseId);
      validateWindowDays(windowDays);

      const today = shanghaiToday(now());
      const week = weekBounds(today);
      const month = monthBounds(today);
      const windowStart = addDays(today, -(windowDays - 1));

      const courses = loadVisibleCourses(driver, courseId);
      const aliases = getCourseAliases(driver);
      for (const course of courses) course.title = aliases.get(course.id) ?? course.title;
      const watchComputation = computeWatch(
        driver,
        courses,
        courseId,
        today,
        windowDays,
        windowStart,
        week,
        month,
      );
      const taskRows = loadTaskRows(driver, courseId);
      const metrics = computeTaskMetrics(taskRows, today, windowStart, week);

      let prediction: AnalyticsPredictionDTO | null = null;
      if (courseId !== null) {
        const course = courses[0];
        const activePlan = loadActivePlan(driver, courseId);
        prediction = buildPrediction(
          today,
          taskRows,
          activePlan,
          Number(course.plan_stale) === 1,
          metrics.remainingMinutes,
          metrics.remainingTaskCount,
          metrics.blockedCount,
        );
      }

      const watch = watchComputation.watch;
      return {
        today,
        courseId,
        courseTitle: courseId === null ? null : courses[0].title,
        windowDays,
        heatmap: buildHeatmap(today, watchComputation.dailySecByDate),
        watch,
        trend: buildTrend(
          today,
          windowDays,
          windowStart,
          watchComputation.dailySecByDate,
        ),
        completion: metrics.completion,
        plan: {
          ...metrics.plan,
          watchedSec: watch.windowSec,
        },
        prediction,
      };
    },
  };
}
