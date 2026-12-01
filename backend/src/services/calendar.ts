import type { SqliteDriver } from "../db/driver.ts";
import {
  assertDate,
  daysBetween,
  enumerateDates,
  isoWeekday,
} from "../dates.ts";
import { fail } from "../errors.ts";
import type {
  CalendarDay,
  CalendarView,
} from "../types.ts";
import { getGlobalDailyMinutesWarning } from "./settings.ts";
import {
  loadTaskRowsInRange,
  type TaskRow,
} from "./taskRows.ts";
import { isGlobalOverloaded } from "./warnings.ts";

export const MAX_CALENDAR_DAYS = 62;

interface RestPlanRow {
  rest_weekdays: string;
  skip_dates: string;
}

interface RestPlan {
  restWeekdays: number[];
  skipDates: string[];
}

function parseStringArray(raw: string): string[] {
  try {
    const decoded: unknown = JSON.parse(raw);
    return Array.isArray(decoded)
      ? decoded.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function parseNumberArray(raw: string): number[] {
  try {
    const decoded: unknown = JSON.parse(raw);
    return Array.isArray(decoded)
      ? decoded.filter(
          (item): item is number =>
            typeof item === "number" && Number.isInteger(item),
        )
      : [];
  } catch {
    return [];
  }
}

function loadActiveRestPlans(driver: SqliteDriver): RestPlan[] {
  return driver
    .prepare(
      `SELECT p.rest_weekdays, p.skip_dates
       FROM plans p
       JOIN courses c ON c.id = p.course_id
       WHERE p.status = 'active' AND c.deleted_at IS NULL`,
    )
    .all<RestPlanRow>()
    .map((row) => ({
      restWeekdays: parseNumberArray(row.rest_weekdays),
      skipDates: parseStringArray(row.skip_dates),
    }));
}

function isRestDay(date: string, plans: readonly RestPlan[]): boolean {
  if (plans.length === 0) return false;
  const weekday = isoWeekday(date);
  return plans.every(
    (plan) =>
      plan.restWeekdays.includes(weekday) || plan.skipDates.includes(date),
  );
}

function aggregateDay(
  date: string,
  tasks: readonly TaskRow[],
  warningMinutes: number | null,
  restPlans: readonly RestPlan[],
): CalendarDay {
  let plannedMinutes = 0;
  let doneMinutes = 0;
  let doneCount = 0;
  let hasPending = false;

  for (const task of tasks) {
    const minutes = Number(task.planned_minutes);
    plannedMinutes += minutes;
    if (task.status === "done") {
      doneMinutes += minutes;
      doneCount += 1;
    } else if (task.status === "pending") {
      hasPending = true;
    }
  }

  return {
    date,
    taskCount: tasks.length,
    doneCount,
    plannedMinutes,
    doneMinutes,
    hasPending,
    isRestDay: isRestDay(date, restPlans),
    globalOverloaded: isGlobalOverloaded(date, tasks, warningMinutes),
  };
}

export function getCalendar(
  driver: SqliteDriver,
  from: string,
  to: string,
): CalendarView {
  assertDate(from, "from");
  assertDate(to, "to");

  const daySpan = daysBetween(from, to);
  if (daySpan < 0) {
    fail("VALIDATION_FAILED", "日历开始日期不能晚于结束日期", {
      field: "from",
      from,
      to,
    });
  }
  const dayCount = daySpan + 1;
  if (dayCount > MAX_CALENDAR_DAYS) {
    fail(
      "VALIDATION_FAILED",
      `日历范围最多 ${MAX_CALENDAR_DAYS} 天`,
      {
        field: "to",
        from,
        to,
        dayCount,
        maxDays: MAX_CALENDAR_DAYS,
      },
    );
  }

  const rows = loadTaskRowsInRange(driver, from, to);
  const tasksByDate = new Map<string, TaskRow[]>();
  for (const row of rows) {
    const dateRows = tasksByDate.get(row.scheduled_date);
    if (dateRows) {
      dateRows.push(row);
    } else {
      tasksByDate.set(row.scheduled_date, [row]);
    }
  }

  const warningMinutes = getGlobalDailyMinutesWarning(driver);
  const restPlans = loadActiveRestPlans(driver);
  return {
    days: enumerateDates(from, to).map((date) =>
      aggregateDay(
        date,
        tasksByDate.get(date) ?? [],
        warningMinutes,
        restPlans,
      ),
    ),
  };
}
