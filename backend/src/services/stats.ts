import type { SqliteDriver } from "../db/driver.ts";
import {
  addDays,
  assertDate,
  formatDateMs,
  isoWeekday,
  parseDateMs,
  shanghaiToday,
} from "../dates.ts";
import { getCourseAliases } from "./preferences.ts";

export interface StatsCourseDTO {
  courseId: string;
  title: string;
  totalDurationSec: number;
  weekDurationSec: number;
  monthDurationSec: number;
}

export interface StatsSummaryDTO {
  today: string;
  weekStart: string;
  weekEnd: string;
  monthStart: string;
  monthEnd: string;
  totalDurationSec: number;
  weekDurationSec: number;
  monthDurationSec: number;
  courses: StatsCourseDTO[];
}

export interface StatsService {
  get(): StatsSummaryDTO;
}

interface CourseRow {
  id: string;
  title: string;
  updated_at: string;
}

interface WatchRecordRow {
  course_id: string;
  episode_id: string;
  watched_on: string;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

interface EpisodeRecords {
  courseId: string;
  records: WatchRecordRow[];
}

interface Interval {
  start: number;
  end: number;
}

interface DateRange {
  from: string;
  to: string;
}

interface CourseDurations {
  totalDurationSec: number;
  weekDurationSec: number;
  monthDurationSec: number;
}

function clipInterval(row: WatchRecordRow): Interval | null {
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

function unionDuration(
  records: readonly WatchRecordRow[],
  range?: DateRange,
): number {
  const intervals: Interval[] = [];
  for (const record of records) {
    if (
      range &&
      (record.watched_on < range.from || record.watched_on > range.to)
    ) {
      continue;
    }
    const interval = clipInterval(record);
    if (interval) intervals.push(interval);
  }

  intervals.sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );

  let total = 0;
  let currentStart = 0;
  let currentEnd = 0;
  for (const interval of intervals) {
    if (currentEnd <= currentStart) {
      currentStart = interval.start;
      currentEnd = interval.end;
    } else if (interval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, interval.end);
    } else {
      total += currentEnd - currentStart;
      currentStart = interval.start;
      currentEnd = interval.end;
    }
  }
  if (currentEnd > currentStart) total += currentEnd - currentStart;
  return total;
}

function weekBounds(today: string): DateRange {
  const from = addDays(today, 1 - isoWeekday(today));
  return { from, to: addDays(from, 6) };
}

function monthBounds(today: string): DateRange {
  const date = new Date(parseDateMs(today));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  return {
    from: formatDateMs(Date.UTC(year, month, 1)),
    to: formatDateMs(Date.UTC(year, month + 1, 0)),
  };
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function getStats(
  driver: SqliteDriver,
  today: string = shanghaiToday(),
): StatsSummaryDTO {
  assertDate(today, "today");
  const week = weekBounds(today);
  const month = monthBounds(today);

  const courseRows = driver
    .prepare(
      `SELECT id, title, updated_at
       FROM courses
       WHERE deleted_at IS NULL`,
    )
    .all<CourseRow>();
  const aliases = getCourseAliases(driver);
  const records = driver
    .prepare(
      `SELECT
         w.course_id,
         w.episode_id,
         w.watched_on,
         w.start_sec,
         w.end_sec,
         e.duration_sec
       FROM watch_records w
       JOIN courses c ON c.id = w.course_id
       JOIN episodes e ON e.id = w.episode_id
       WHERE c.deleted_at IS NULL`,
    )
    .all<WatchRecordRow>();

  const durationsByCourse = new Map<string, CourseDurations>();
  for (const course of courseRows) {
    durationsByCourse.set(course.id, {
      totalDurationSec: 0,
      weekDurationSec: 0,
      monthDurationSec: 0,
    });
  }

  const recordsByEpisode = new Map<string, EpisodeRecords>();
  for (const record of records) {
    const key = `${record.course_id}\u0000${record.episode_id}`;
    const group = recordsByEpisode.get(key);
    if (group) {
      group.records.push(record);
    } else {
      recordsByEpisode.set(key, {
        courseId: record.course_id,
        records: [record],
      });
    }
  }

  for (const group of recordsByEpisode.values()) {
    const courseDurations = durationsByCourse.get(group.courseId);
    if (!courseDurations) continue;
    courseDurations.totalDurationSec += unionDuration(group.records);
    courseDurations.weekDurationSec += unionDuration(
      group.records,
      week,
    );
    courseDurations.monthDurationSec += unionDuration(
      group.records,
      month,
    );
  }

  let totalDurationSec = 0;
  let weekDurationSec = 0;
  let monthDurationSec = 0;
  const courses = courseRows
    .map((course) => {
      const durations = durationsByCourse.get(course.id) ?? {
        totalDurationSec: 0,
        weekDurationSec: 0,
        monthDurationSec: 0,
      };
      totalDurationSec += durations.totalDurationSec;
      weekDurationSec += durations.weekDurationSec;
      monthDurationSec += durations.monthDurationSec;
      return {
        courseId: course.id,
        title: aliases.get(course.id) ?? course.title,
        ...durations,
        updatedAt: course.updated_at,
      };
    })
    .sort(
      (left, right) =>
        right.totalDurationSec - left.totalDurationSec ||
        compareText(right.updatedAt, left.updatedAt) ||
        compareText(left.courseId, right.courseId),
    )
    .map(({ updatedAt: _updatedAt, ...course }) => course);

  return {
    today,
    weekStart: week.from,
    weekEnd: week.to,
    monthStart: month.from,
    monthEnd: month.to,
    totalDurationSec,
    weekDurationSec,
    monthDurationSec,
    courses,
  };
}

export function createStatsService(
  driver: SqliteDriver,
  now: () => Date,
): StatsService {
  return {
    get: () => getStats(driver, shanghaiToday(now())),
  };
}
