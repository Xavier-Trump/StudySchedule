import { NodeSqliteDriver } from "../src/db/nodeSqlite.ts";
import { migrate } from "../src/db/migrate.ts";
import type { SqliteDriver } from "../src/db/driver.ts";
import type { PlanMode, TaskStatus } from "../src/types.ts";

export const DATE = "2026-11-25";
export const NEXT_DATE = "2026-11-26";
export const TIMESTAMP = "2026-11-25T00:00:00+08:00";

export function createTestDb(): NodeSqliteDriver {
  const driver = new NodeSqliteDriver();
  migrate(driver, { now: () => new Date(TIMESTAMP) });
  return driver;
}

export interface CourseOptions {
  title?: string;
  deletedAt?: string | null;
  sourceType?: string;
  sourceId?: string;
  sourceUrl?: string | null;
  coverUrl?: string | null;
  ownerName?: string | null;
  version?: number;
  planStale?: number;
}

export function insertCourse(
  driver: SqliteDriver,
  id: string,
  options: CourseOptions = {},
): void {
  driver
    .prepare(
      `INSERT INTO courses
        (id,title,source_type,source_id,source_url,cover_url,owner_name,
         version,plan_stale,created_at,updated_at,deleted_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      options.title ?? `课程 ${id}`,
      options.sourceType ?? "manual",
      options.sourceId ?? id,
      options.sourceUrl ?? null,
      options.coverUrl ?? null,
      options.ownerName ?? null,
      options.version ?? 1,
      options.planStale ?? 0,
      TIMESTAMP,
      TIMESTAMP,
      options.deletedAt ?? null,
    );
}

export interface EpisodeOptions {
  ordinal?: number;
  title?: string;
  durationSec?: number;
  available?: number;
  excludedFromPlan?: number;
  bvid?: string | null;
  page?: number | null;
  positionSec?: number;
  videoKey?: string;
  cid?: number | null;
  coverUrl?: string | null;
  firstSeenAt?: string;
  lastSeenAt?: string;
}

export function insertEpisode(
  driver: SqliteDriver,
  id: string,
  courseId: string,
  options: EpisodeOptions = {},
): void {
  const ordinal = options.ordinal ?? 1;
  driver
    .prepare(
      `INSERT INTO episodes
        (id,course_id,video_key,ordinal,title,bvid,cid,page,duration_sec,
         cover_url,available,excluded_from_plan,exclude_reason,
         first_seen_at,last_seen_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      courseId,
      options.videoKey ?? `${id}:${ordinal}`,
      ordinal,
      options.title ?? `第 ${ordinal} 集`,
      options.bvid ?? null,
      options.cid ?? null,
      options.page ?? null,
      options.durationSec ?? 3600,
      options.coverUrl ?? null,
      options.available ?? 1,
      options.excludedFromPlan ?? 0,
      null,
      options.firstSeenAt ?? TIMESTAMP,
      options.lastSeenAt ?? TIMESTAMP,
    );

  if (options.positionSec !== undefined) {
    driver
      .prepare(
        `INSERT INTO episode_progress (episode_id, position_sec, updated_at)
         VALUES (?,?,?)`,
      )
      .run(id, options.positionSec, TIMESTAMP);
  }
}

export interface PlanOptions {
  version?: number;
  mode?: PlanMode;
  dailyMinutes?: number | null;
  dailyEpisodes?: number | null;
  deadline?: string | null;
  maxDailyMinutes?: number | null;
  speedMilli?: number;
  noteMilli?: number;
  restWeekdays?: number[];
  skipDates?: string[];
  status?: "active" | "archived";
}

export function insertPlan(
  driver: SqliteDriver,
  id: string,
  courseId: string,
  options: PlanOptions = {},
): void {
  const mode = options.mode ?? "daily_minutes";
  let dailyMinutes: number | null = null;
  let dailyEpisodes: number | null = null;
  let deadline: string | null = null;
  let maxDailyMinutes: number | null = null;

  if (mode === "daily_minutes") {
    dailyMinutes = options.dailyMinutes ?? 90;
  } else if (mode === "daily_episodes") {
    dailyEpisodes = options.dailyEpisodes ?? 2;
  } else {
    dailyMinutes = options.dailyMinutes ?? 90;
    deadline = options.deadline ?? "2026-12-31";
    maxDailyMinutes = options.maxDailyMinutes ?? 90;
  }

  driver
    .prepare(
      `INSERT INTO plans
        (id,course_id,version,mode,daily_minutes,daily_episodes,deadline,
         max_daily_minutes,speed_milli,note_milli,rest_weekdays,skip_dates,
         start_date,status,reason,base_plan_id,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      courseId,
      options.version ?? 1,
      mode,
      dailyMinutes,
      dailyEpisodes,
      deadline,
      maxDailyMinutes,
      options.speedMilli ?? 1000,
      options.noteMilli ?? 1000,
      JSON.stringify(options.restWeekdays ?? []),
      JSON.stringify(options.skipDates ?? []),
      DATE,
      options.status ?? "active",
      null,
      null,
      TIMESTAMP,
    );
}

export interface TaskOptions {
  planVersion?: number;
  plannedDate?: string;
  scheduledDate?: string;
  plannedMinutes?: number;
  status?: TaskStatus;
  skipReason?: string | null;
  completedAt?: string | null;
  completedBy?: "manual" | "position" | null;
  completedPositionSec?: number | null;
  version?: number;
}

export function insertTask(
  driver: SqliteDriver,
  id: string,
  courseId: string,
  planId: string,
  episodeId: string,
  startSec: number,
  endSec: number,
  options: TaskOptions = {},
): void {
  const scheduledDate = options.scheduledDate ?? DATE;
  const plannedMinutes =
    options.plannedMinutes ?? Math.ceil((endSec - startSec) / 60);
  driver
    .prepare(
      `INSERT INTO tasks
        (id,course_id,plan_id,plan_version,episode_id,planned_date,
         scheduled_date,start_sec,end_sec,planned_minutes,status,skip_reason,
         completed_at,completed_by,completed_position_sec,version,
         created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      courseId,
      planId,
      options.planVersion ?? 1,
      episodeId,
      options.plannedDate ?? scheduledDate,
      scheduledDate,
      startSec,
      endSec,
      plannedMinutes,
      options.status ?? "pending",
      options.skipReason ?? null,
      options.completedAt ?? null,
      options.completedBy ?? null,
      options.completedPositionSec ?? null,
      options.version ?? 1,
      TIMESTAMP,
      TIMESTAMP,
    );
}
