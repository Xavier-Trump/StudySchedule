import { fail } from "./errors.ts";
import type { PlanDay, PlanState } from "./types.ts";

interface PreviewTask {
  previewId: string;
  episodeId: string;
  startSec: number;
  endSec: number;
  originTaskId: string | null;
}

export function assertPreviewDaysPartitionState(
  state: PlanState,
  days: PlanDay[],
): void {
  if (!Array.isArray(days)) {
    fail("COVERAGE_MISMATCH", "预览 days 必须是数组");
  }

  const previewIds = new Set<string>();
  const buckets = state.segments.map(() => [] as PreviewTask[]);
  const segmentsByEpisodeAndOrigin = new Map<
    string,
    Map<string | null, number[]>
  >();
  for (let index = 0; index < state.segments.length; index += 1) {
    const segment = state.segments[index];
    let byOrigin = segmentsByEpisodeAndOrigin.get(segment.episodeId);
    if (!byOrigin) {
      byOrigin = new Map<string | null, number[]>();
      segmentsByEpisodeAndOrigin.set(segment.episodeId, byOrigin);
    }
    const indexes = byOrigin.get(segment.originTaskId);
    if (indexes) {
      indexes.push(index);
    } else {
      byOrigin.set(segment.originTaskId, [index]);
    }
  }

  for (const day of days) {
    if (!day || !Array.isArray(day.tasks)) {
      fail("COVERAGE_MISMATCH", "预览日任务结构非法");
    }
    for (const task of day.tasks as PreviewTask[]) {
      if (
        !task ||
        typeof task.previewId !== "string" ||
        task.previewId.length === 0 ||
        typeof task.episodeId !== "string"
      ) {
        fail("COVERAGE_MISMATCH", "预览任务缺少稳定标识");
      }
      if (previewIds.has(task.previewId)) {
        fail("COVERAGE_MISMATCH", "预览任务 ID 重复", {
          previewId: task.previewId,
        });
      }
      previewIds.add(task.previewId);
      if (
        !Number.isInteger(task.startSec) ||
        !Number.isInteger(task.endSec) ||
        task.startSec < 0 ||
        task.endSec <= task.startSec
      ) {
        fail("COVERAGE_MISMATCH", "预览任务区间非法", {
          previewId: task.previewId,
          startSec: task.startSec,
          endSec: task.endSec,
        });
      }

      let matchIndex = -1;
      const candidateIndexes =
        segmentsByEpisodeAndOrigin
          .get(task.episodeId)
          ?.get(task.originTaskId) ?? [];
      for (const index of candidateIndexes) {
        const segment = state.segments[index];
        if (
          task.startSec >= segment.startSec &&
          task.endSec <= segment.endSec
        ) {
          if (matchIndex !== -1) {
            fail("COVERAGE_MISMATCH", "预览任务跨越了多个规划分段", {
              previewId: task.previewId,
            });
          }
          matchIndex = index;
        }
      }
      if (matchIndex === -1) {
        fail("COVERAGE_MISMATCH", "预览任务不在任何规划分段内", {
          previewId: task.previewId,
          episodeId: task.episodeId,
          originTaskId: task.originTaskId,
          startSec: task.startSec,
          endSec: task.endSec,
        });
      }
      buckets[matchIndex].push(task);
    }
  }

  for (let index = 0; index < state.segments.length; index += 1) {
    const segment = state.segments[index];
    const tasks = buckets[index].sort(
      (a, b) => a.startSec - b.startSec || a.endSec - b.endSec,
    );
    if (tasks.length === 0) {
      fail("COVERAGE_MISMATCH", "规划分段没有被任务覆盖", {
        segment,
      });
    }
    let cursor = segment.startSec;
    for (const task of tasks) {
      if (task.startSec !== cursor) {
        fail("COVERAGE_MISMATCH", "预览任务存在重叠、空洞或乱序", {
          segment,
          previewId: task.previewId,
          expectedStartSec: cursor,
          actualStartSec: task.startSec,
        });
      }
      cursor = task.endSec;
    }
    if (cursor !== segment.endSec) {
      fail("COVERAGE_MISMATCH", "规划分段没有被精确覆盖", {
        segment,
        actualEndSec: cursor,
      });
    }
  }
}
