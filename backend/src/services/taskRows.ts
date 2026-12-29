import type { SqliteDriver } from "../db/driver.ts";
import type {
  BlockedReason,
  PlanMode,
  TaskDTO,
  TaskStatus,
} from "../types.ts";
import { getCourseAliases } from "./preferences.ts";

export interface TaskRow {
  id: string;
  course_id: string;
  course_title: string;
  plan_id: string;
  plan_version: number;
  episode_id: string;
  episode_ordinal: number;
  video_key: string;
  episode_title: string;
  duration_sec: number;
  bvid: string | null;
  page: number | null;
  available: number;
  excluded_from_plan: number;
  planned_date: string;
  scheduled_date: string;
  start_sec: number;
  end_sec: number;
  planned_minutes: number;
  status: Exclude<TaskStatus, "superseded">;
  skip_reason: string | null;
  completed_at: string | null;
  completed_by: "manual" | "position" | null;
  completed_position_sec: number | null;
  version: number;
  position_sec: number | null;
  mode: PlanMode;
  daily_minutes: number | null;
  daily_episodes: number | null;
  deadline: string | null;
  speed_milli: number;
  note_milli: number;
}

const TASK_SELECT_FROM = `
SELECT
  t.id,
  t.course_id,
  c.title AS course_title,
  t.plan_id,
  t.plan_version,
  t.episode_id,
  e.ordinal AS episode_ordinal,
  e.video_key,
  e.title AS episode_title,
  e.duration_sec,
  e.bvid,
  e.page,
  e.available,
  e.excluded_from_plan,
  t.planned_date,
  t.scheduled_date,
  t.start_sec,
  t.end_sec,
  t.planned_minutes,
  t.status,
  t.skip_reason,
  t.completed_at,
  t.completed_by,
  t.completed_position_sec,
  t.version,
  ep.position_sec,
  p.mode,
  p.daily_minutes,
  p.daily_episodes,
  p.deadline,
  p.speed_milli,
  p.note_milli
FROM tasks t
JOIN courses c ON c.id = t.course_id
JOIN plans p ON p.id = t.plan_id
JOIN episodes e ON e.id = t.episode_id
LEFT JOIN episode_progress ep ON ep.episode_id = e.id
`;

const TASK_RANGE_WHERE = `
WHERE c.deleted_at IS NULL
  AND t.status IN ('pending','done','skipped')
  AND t.scheduled_date BETWEEN ? AND ?
ORDER BY t.course_id, e.ordinal, t.start_sec, t.id
`;

function withCourseAliases(
  driver: SqliteDriver,
  rows: TaskRow[],
): TaskRow[] {
  const aliases = getCourseAliases(driver);
  if (aliases.size === 0) return rows;
  return rows.map((row) => {
    const alias = aliases.get(row.course_id);
    return alias === undefined ? row : { ...row, course_title: alias };
  });
}

export function loadTaskRowsInRange(
  driver: SqliteDriver,
  from: string,
  to: string,
): TaskRow[] {
  const rows = driver
    .prepare(`${TASK_SELECT_FROM}${TASK_RANGE_WHERE}`)
    .all<TaskRow>(from, to);
  return withCourseAliases(driver, rows);
}

export function loadTaskRowById(
  driver: SqliteDriver,
  taskId: string,
): TaskRow | undefined {
  const row = driver
    .prepare(`${TASK_SELECT_FROM} WHERE t.id = ?`)
    .get<TaskRow>(taskId);
  return row === undefined ? undefined : withCourseAliases(driver, [row])[0];
}

export function loadTaskRowsForDate(
  driver: SqliteDriver,
  date: string,
): TaskRow[] {
  return loadTaskRowsInRange(driver, date, date);
}

function deriveBlockedReason(row: TaskRow): BlockedReason | null {
  if (row.status !== "pending") return null;
  if (row.available === 0 || row.duration_sec <= 0) {
    return "EPISODE_UNAVAILABLE";
  }
  if (row.excluded_from_plan === 1) return "EPISODE_EXCLUDED";
  if (row.start_sec >= row.duration_sec) return "DURATION_CHANGED";
  return null;
}

function deriveResumeSec(row: TaskRow): number | null {
  if (
    row.available === 0 ||
    row.duration_sec <= 0 ||
    row.start_sec >= row.duration_sec
  ) {
    return null;
  }

  const position = Math.min(
    Math.max(0, Number(row.position_sec ?? 0)),
    row.duration_sec,
  );
  if (position >= row.start_sec && position < row.end_sec) return position;
  return row.start_sec;
}

function deepLinks(row: TaskRow): {
  resumeSec: number | null;
  playUrl: string | null;
  appScheme: string | null;
} {
  const resumeSec = deriveResumeSec(row);
  if (!row.bvid) {
    return { resumeSec, playUrl: null, appScheme: null };
  }
  if (resumeSec === null) {
    return { resumeSec: null, playUrl: null, appScheme: null };
  }
  const page = row.page ?? 1;
  return {
    resumeSec,
    playUrl: `https://www.bilibili.com/video/${row.bvid}?p=${page}&t=${resumeSec}`,
    appScheme: `bilibili://video/${row.bvid}?p=${page}&t=${resumeSec}`,
  };
}

export function toTaskDTO(row: TaskRow): TaskDTO {
  const links = deepLinks(row);
  return {
    id: row.id,
    courseId: row.course_id,
    courseTitle: row.course_title,
    planId: row.plan_id,
    planVersion: Number(row.plan_version),
    episodeId: row.episode_id,
    episodeIndex: Number(row.episode_ordinal),
    videoKey: row.video_key,
    episodeTitle: row.episode_title,
    episodeDurationSec: Number(row.duration_sec),
    plannedDate: row.planned_date,
    scheduledDate: row.scheduled_date,
    startSec: Number(row.start_sec),
    endSec: Number(row.end_sec),
    resumeSec: links.resumeSec,
    plannedMinutes: Number(row.planned_minutes),
    status: row.status,
    blockedReason: deriveBlockedReason(row),
    skipReason: row.skip_reason,
    overdue:
      row.mode === "deadline" &&
      row.deadline !== null &&
      row.scheduled_date > row.deadline,
    completedAt: row.completed_at,
    completedBy: row.completed_by,
    completedPositionSec:
      row.completed_position_sec === null
        ? null
        : Number(row.completed_position_sec),
    playUrl: links.playUrl,
    appScheme: links.appScheme,
    version: Number(row.version),
  };
}
