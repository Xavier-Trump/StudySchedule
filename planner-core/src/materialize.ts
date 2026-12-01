import type { PlanPreview, TaskInput } from "./types.ts";

export interface MaterializedTasks {
  splitDone: TaskInput[];
  pending: TaskInput[];
}

export function materializePreview(preview: PlanPreview): MaterializedTasks {
  const splitDone: TaskInput[] = preview.splitDoneTasks.map((split) => ({
    id: split.previewId,
    episodeId: split.episodeId,
    plannedDate: split.plannedDate ?? preview.effectiveStartDate,
    scheduledDate: split.scheduledDate ?? preview.effectiveStartDate,
    startSec: split.startSec,
    endSec: split.endSec,
    status: "done",
    plannedMinutes: split.plannedMinutes,
    version: 1,
  }));
  const pending: TaskInput[] = preview.days.flatMap((day) =>
    day.tasks.map((task) => ({
      id: task.previewId,
      episodeId: task.episodeId,
      plannedDate: day.date,
      scheduledDate: day.date,
      startSec: task.startSec,
      endSec: task.endSec,
      status: "pending" as const,
      plannedMinutes: task.plannedMinutes,
      version: 1,
    })),
  );
  return { splitDone, pending };
}
