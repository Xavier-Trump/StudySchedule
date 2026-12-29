import type { SqliteDriver } from "../db/driver.ts";
import { assertDate } from "../dates.ts";
import type { DayTotals, DayView } from "../types.ts";
import {
  loadTaskRowsForDate,
  toTaskDTO,
} from "./taskRows.ts";
import { getGlobalDailyMinutesWarning } from "./settings.ts";
import { buildDayWarnings } from "./warnings.ts";

function totalsFor(tasks: ReturnType<typeof loadTaskRowsForDate>): DayTotals {
  let plannedMinutes = 0;
  let completedMinutes = 0;
  let remainingMinutes = 0;
  let doneCount = 0;

  for (const task of tasks) {
    const minutes = Number(task.planned_minutes);
    plannedMinutes += minutes;
    if (task.status === "done") {
      completedMinutes += minutes;
      doneCount += 1;
    } else if (task.status === "pending") {
      remainingMinutes += minutes;
    }
  }

  return {
    plannedMinutes,
    completedMinutes,
    remainingMinutes,
    taskCount: tasks.length,
    doneCount,
  };
}

/**
 * Read-only day view. Visibility is deliberately independent of plan status:
 * archived-plan pending/done/skipped rows remain visible, while superseded
 * tasks and tasks belonging to soft-deleted courses are excluded.
 */
export function getDay(driver: SqliteDriver, date: string): DayView {
  assertDate(date);

  const rows = loadTaskRowsForDate(driver, date);
  const nextPendingDate = rows.some((row) => row.status === "pending")
    ? null
    : driver.prepare(
        `SELECT MIN(t.scheduled_date) AS nextDate FROM tasks t
         JOIN courses c ON c.id = t.course_id
         WHERE c.deleted_at IS NULL AND t.status = 'pending' AND t.scheduled_date > ?`,
      ).get<{nextDate: string | null}>(date)?.nextDate;
  const overdueCourseIds = driver.prepare(
    `SELECT DISTINCT t.course_id FROM tasks t
     JOIN courses c ON c.id = t.course_id
     JOIN plans p ON p.id = t.plan_id
     WHERE c.deleted_at IS NULL AND t.status = 'pending' AND t.scheduled_date < ?
       AND p.mode <> 'daily_episodes' ORDER BY t.course_id`,
  ).all<{ course_id: string }>(date).map((row) => row.course_id);
  return {
    ...(overdueCourseIds.length ? { overdueCourseIds } : {}),
    ...(nextPendingDate ? { nextPendingDate } : {}),
    date,
    tasks: rows.map(toTaskDTO),
    totals: totalsFor(rows),
    warnings: buildDayWarnings(
      date,
      rows,
      getGlobalDailyMinutesWarning(driver),
    ),
  };
}

export const getDayView = getDay;
