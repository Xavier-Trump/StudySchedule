import { warning } from "./errors.ts";
import type { CourseInput, PlanPreview, Warning } from "./types.ts";

export function dailyOverloadWarnings(
  preview: PlanPreview,
  course: CourseInput,
  effectiveDailyMinutes: number,
): Warning[] {
  const blockedMinutes = new Map<string, number>();
  const blockedIds = new Set(preview.blockedTasks.map((task) => task.taskId));
  for (const episode of course.episodes) {
    for (const task of episode.tasks ?? []) {
      if (
        task.status === "pending" &&
        blockedIds.has(task.id) &&
        task.scheduledDate
      ) {
        blockedMinutes.set(
          task.scheduledDate,
          (blockedMinutes.get(task.scheduledDate) ?? 0) +
            (task.plannedMinutes ?? Math.ceil((task.endSec - task.startSec) / 60)),
        );
      }
    }
  }

  const result: Warning[] = [];
  for (const day of preview.days) {
    const blocked = blockedMinutes.get(day.date) ?? 0;
    if (blocked === 0) continue;
    const total = blocked + day.totalMinutes;
    if (total > effectiveDailyMinutes) {
      result.push(
        warning("DAILY_OVERLOAD", "blocked 任务与新计划同日导致超载", {
          date: day.date,
          plannedMinutes: total,
          budgetMinutes: effectiveDailyMinutes,
        }),
      );
    }
  }
  return result;
}
