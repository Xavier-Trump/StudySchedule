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
  return {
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
