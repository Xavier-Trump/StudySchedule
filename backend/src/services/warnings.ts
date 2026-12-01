import type { SqliteDriver } from "../db/driver.ts";
import { assertDate } from "../dates.ts";
import type {
  DailyEpisodeOverloadDetails,
  DailyOverloadDetails,
  GlobalDailyOverloadDetails,
  Warning,
} from "../types.ts";
import { getGlobalDailyMinutesWarning } from "./settings.ts";
import {
  loadTaskRowsForDate,
  type TaskRow,
} from "./taskRows.ts";

interface TaskGroup {
  courseId: string;
  planId: string;
  mode: TaskRow["mode"];
  dailyMinutes: number | null;
  dailyEpisodes: number | null;
  speedMilli: number;
  noteMilli: number;
  tasks: TaskRow[];
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function groupByPlan(tasks: readonly TaskRow[]): TaskGroup[] {
  const groups = new Map<string, TaskGroup>();
  for (const task of tasks) {
    const key = `${task.course_id}\u0000${task.plan_id}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        courseId: task.course_id,
        planId: task.plan_id,
        mode: task.mode,
        dailyMinutes:
          task.daily_minutes === null ? null : Number(task.daily_minutes),
        dailyEpisodes:
          task.daily_episodes === null ? null : Number(task.daily_episodes),
        speedMilli: Number(task.speed_milli),
        noteMilli: Number(task.note_milli),
        tasks: [],
      };
      groups.set(key, group);
    }
    group.tasks.push(task);
  }

  return [...groups.values()].sort(
    (a, b) =>
      compareText(a.courseId, b.courseId) || compareText(a.planId, b.planId),
  );
}

function plannedSeconds(tasks: readonly TaskRow[]): number {
  return tasks.reduce(
    (total, task) =>
      total + (Number(task.end_sec) - Number(task.start_sec)),
    0,
  );
}

function plannedMinutes(
  tasks: readonly Pick<TaskRow, "planned_minutes">[],
): number {
  return tasks.reduce(
    (total, task) => total + Number(task.planned_minutes),
    0,
  );
}

function localWarnings(date: string, tasks: readonly TaskRow[]): Warning[] {
  const warnings: Warning[] = [];

  for (const group of groupByPlan(tasks)) {
    if (group.mode === "daily_episodes") {
      if (group.dailyEpisodes === null) continue;
      const episodes = new Set(group.tasks.map((task) => task.episode_id));
      if (episodes.size <= group.dailyEpisodes) continue;

      const details: DailyEpisodeOverloadDetails = {
        courseId: group.courseId,
        planId: group.planId,
        date,
        plannedEpisodes: episodes.size,
        budgetEpisodes: group.dailyEpisodes,
      };
      warnings.push({
        code: "DAILY_EPISODE_OVERLOAD",
        message: `该计划当日实际安排 ${episodes.size} 集，超过每日 ${group.dailyEpisodes} 集`,
        details,
      });
      continue;
    }

    if (group.dailyMinutes === null) continue;
    const budgetSec = Math.floor(
      (group.dailyMinutes * 60 * group.speedMilli) / group.noteMilli,
    );
    const actualSec = plannedSeconds(group.tasks);
    if (actualSec <= budgetSec) continue;

    const details: DailyOverloadDetails = {
      courseId: group.courseId,
      planId: group.planId,
      date,
      mode: group.mode,
      plannedSec: actualSec,
      budgetSec,
      plannedMinutes: plannedMinutes(group.tasks),
      budgetMinutes: group.dailyMinutes,
    };
    warnings.push({
      code: "DAILY_OVERLOAD",
      message: `该计划今日预计 ${details.plannedMinutes} 分钟，超过每日预算 ${group.dailyMinutes} 分钟`,
      details,
    });
  }

  return warnings;
}

export function globalDailyOverloadDetails(
  date: string,
  tasks: readonly Pick<
    TaskRow,
    "course_id" | "plan_id" | "planned_minutes"
  >[],
  warningMinutes: number | null,
): GlobalDailyOverloadDetails | null {
  if (warningMinutes === null || tasks.length === 0) return null;
  const totalMinutes = plannedMinutes(tasks);
  if (totalMinutes <= warningMinutes) return null;

  return {
    date,
    plannedMinutes: totalMinutes,
    warningMinutes,
    courseCount: new Set(tasks.map((task) => task.course_id)).size,
    planCount: new Set(tasks.map((task) => task.plan_id)).size,
  };
}

export function buildDayWarnings(
  date: string,
  tasks: readonly TaskRow[],
  globalWarningMinutes: number | null,
): Warning[] {
  const warnings = localWarnings(date, tasks);
  const global = globalDailyOverloadDetails(date, tasks, globalWarningMinutes);
  if (global) {
    warnings.push({
      code: "GLOBAL_DAILY_OVERLOAD",
      message: `该日全库计划 ${global.plannedMinutes} 分钟，超过提醒阈值 ${global.warningMinutes} 分钟`,
      details: global,
    });
  }
  return warnings;
}

export function isGlobalOverloaded(
  date: string,
  tasks: readonly TaskRow[],
  warningMinutes: number | null,
): boolean {
  return globalDailyOverloadDetails(date, tasks, warningMinutes) !== null;
}

export function getDayWarnings(
  driver: SqliteDriver,
  date: string,
): Warning[] {
  assertDate(date);
  return buildDayWarnings(
    date,
    loadTaskRowsForDate(driver, date),
    getGlobalDailyMinutesWarning(driver),
  );
}
