import { fail } from "./errors.ts";
import { buildPlanState } from "./planState.ts";
import { assertPreviewDaysPartitionState } from "./coverage.ts";
import type { CourseInput, PlanPreview, PositionPolicy } from "./types.ts";

export interface SupersessionMapping {
  oldTaskId: string;
  newTaskId: string;
  reason: "REPLAN" | "POSITION_SPLIT" | "DURATION_CLIPPED";
}

function sortedUniqueIds(ids: string[], field: string): string[] {
  if (!Array.isArray(ids)) {
    fail("COVERAGE_MISMATCH", `${field} 必须是数组`);
  }
  const sorted = [...ids].sort();
  if (sorted.some((id) => typeof id !== "string" || id.length === 0)) {
    fail("COVERAGE_MISMATCH", `${field} 含非法任务 ID`);
  }
  if (new Set(sorted).size !== sorted.length) {
    fail("COVERAGE_MISMATCH", `${field} 含重复任务 ID`);
  }
  return sorted;
}

function assertSameIdSet(
  field: string,
  expected: string[],
  actual: string[],
): void {
  const left = sortedUniqueIds(expected, `state.${field}`);
  const right = sortedUniqueIds(actual, `preview.${field}`);
  if (
    left.length !== right.length ||
    left.some((id, index) => id !== right[index])
  ) {
    fail("COVERAGE_MISMATCH", `${field} 与重建后的规划状态不一致`, {
      expected: left,
      actual: right,
    });
  }
}

function assertSameMetadata(
  field: string,
  expected: unknown[],
  actual: unknown[],
): void {
  if (!Array.isArray(expected) || !Array.isArray(actual)) {
    fail("COVERAGE_MISMATCH", `${field} 必须是数组`);
  }
  const left = expected.map((item) => JSON.stringify(item)).sort();
  const right = actual.map((item) => JSON.stringify(item)).sort();
  if (
    left.length !== right.length ||
    left.some((item, index) => item !== right[index])
  ) {
    fail("COVERAGE_MISMATCH", `${field} 与重建后的规划状态不一致`, {
      expected: left,
      actual: right,
    });
  }
}

function assertPreviewMetadataMatchesState(
  preview: PlanPreview,
  state: ReturnType<typeof buildPlanState>,
): void {
  if (
    !preview ||
    !Array.isArray(preview.clippedTasks) ||
    !Array.isArray(preview.splitDoneTasks) ||
    !Array.isArray(preview.blockedTasks)
  ) {
    fail("COVERAGE_MISMATCH", "预览元数据数组缺失");
  }
  assertSameMetadata(
    "clippedTasks",
    state.clippedTasks.map((task) => ({
      taskId: task.taskId,
      episodeId: task.episodeId,
      oldStartSec: task.oldStartSec,
      oldEndSec: task.oldEndSec,
      newStartSec: task.newStartSec,
      newEndSec: task.newEndSec,
    })),
    preview.clippedTasks.map((task) => ({
      taskId: task.taskId,
      episodeId: task.episodeId,
      oldStartSec: task.oldStartSec,
      oldEndSec: task.oldEndSec,
      newStartSec: task.newStartSec,
      newEndSec: task.newEndSec,
    })),
  );
  assertSameMetadata(
    "splitDoneTasks",
    state.splitDoneTasks.map((task) => ({
      oldTaskId: task.oldTaskId,
      episodeId: task.episodeId,
      startSec: task.startSec,
      endSec: task.endSec,
      plannedMinutes: task.plannedMinutes,
      plannedDate: task.plannedDate,
      scheduledDate: task.scheduledDate,
    })),
    preview.splitDoneTasks.map((task) => ({
      oldTaskId: task.oldTaskId,
      episodeId: task.episodeId,
      startSec: task.startSec,
      endSec: task.endSec,
      plannedMinutes: task.plannedMinutes,
      plannedDate: task.plannedDate,
      scheduledDate: task.scheduledDate,
    })),
  );
  assertSameMetadata(
    "blockedTasks",
    state.blockedTasks.map((task) => ({
      taskId: task.taskId,
      episodeId: task.episodeId,
      reason: task.reason,
      startSec: task.startSec,
      endSec: task.endSec,
    })),
    preview.blockedTasks.map((task) => ({
      taskId: task.taskId,
      episodeId: task.episodeId,
      reason: task.reason,
      startSec: task.startSec,
      endSec: task.endSec,
    })),
  );
}

export function buildSupersessionMappings(
  preview: PlanPreview,
): SupersessionMapping[] {
  if (
    !preview ||
    !Array.isArray(preview.supersedeTaskIds) ||
    !Array.isArray(preview.clippedTasks) ||
    !Array.isArray(preview.splitDoneTasks) ||
    !Array.isArray(preview.days)
  ) {
    fail("COVERAGE_MISMATCH", "预览结构不完整");
  }
  const superseded = new Set(preview.supersedeTaskIds);
  const mappings: SupersessionMapping[] = [];
  const seenNewTask = new Map<string, string>();
  const seenPair = new Set<string>();

  const add = (
    oldTaskId: string,
    newTaskId: string,
    reason: SupersessionMapping["reason"],
  ) => {
    if (!oldTaskId || !newTaskId) {
      fail("COVERAGE_MISMATCH", "替代映射缺少任务 ID");
    }
    if (!superseded.has(oldTaskId)) {
      fail("COVERAGE_MISMATCH", "新任务映射到了未标记 superseded 的旧任务", {
        oldTaskId,
        newTaskId,
      });
    }
    const existing = seenNewTask.get(newTaskId);
    if (existing !== undefined && existing !== oldTaskId) {
      fail("COVERAGE_MISMATCH", "同一新任务不能映射到两个旧任务", {
        newTaskId,
        firstOldTaskId: existing,
        secondOldTaskId: oldTaskId,
      });
    }
    const pairKey = `${oldTaskId}\u0000${newTaskId}`;
    if (seenPair.has(pairKey)) {
      fail("COVERAGE_MISMATCH", "重复的旧任务到新任务替代映射", {
        oldTaskId,
        newTaskId,
      });
    }
    seenPair.add(pairKey);
    seenNewTask.set(newTaskId, oldTaskId);
    mappings.push({ oldTaskId, newTaskId, reason });
  };

  const clipped = new Set(preview.clippedTasks.map((task) => task.taskId));
  for (const day of preview.days) {
    for (const task of day.tasks) {
      if (task.originTaskId === null) continue;
      add(
        task.originTaskId,
        task.previewId,
        clipped.has(task.originTaskId) ? "DURATION_CLIPPED" : "REPLAN",
      );
    }
  }
  for (const split of preview.splitDoneTasks) {
    add(split.oldTaskId, split.previewId, "POSITION_SPLIT");
  }

  const mappedOld = new Set(mappings.map((item) => item.oldTaskId));
  for (const oldTaskId of superseded) {
    if (!mappedOld.has(oldTaskId)) {
      fail("COVERAGE_MISMATCH", "被 supersede 的旧任务没有任何新任务覆盖", {
        oldTaskId,
      });
    }
  }
  return mappings;
}

export function assertSupersessionCoverage(
  course: CourseInput,
  preview: PlanPreview,
  positionPolicy: PositionPolicy = preview.positionPolicy,
): SupersessionMapping[] {
  if (preview.positionPolicy !== positionPolicy) {
    fail("COVERAGE_MISMATCH", "positionPolicy 与预览声明不一致", {
      expected: positionPolicy,
      actual: preview.positionPolicy,
    });
  }
  const state = buildPlanState(course, { positionPolicy });
  assertSameIdSet(
    "supersedeTaskIds",
    state.supersedeTaskIds,
    preview.supersedeTaskIds,
  );
  assertSameIdSet("keepTaskIds", state.keepTaskIds, preview.keepTaskIds);
  assertPreviewMetadataMatchesState(preview, state);
  assertPreviewDaysPartitionState(state, preview.days);

  // Only the rebuilt state can confirm which pending tasks were superseded
  // by a whole-episode record. Blocked tasks never enter this set.
  const requiresMapping = new Set(state.supersedeTaskIds);
  for (const episode of course.episodes) {
    if (episode.watchedCompletely !== true) continue;
    for (const task of episode.tasks ?? []) {
      if (task.status === "pending") requiresMapping.delete(task.id);
    }
  }

  const expectedOrigins = new Set(
    state.segments.map((segment) => segment.originTaskId),
  );
  for (const split of state.splitDoneTasks) expectedOrigins.add(split.oldTaskId);
  for (const oldTaskId of requiresMapping) {
    if (!expectedOrigins.has(oldTaskId)) {
      fail("COVERAGE_MISMATCH", "旧任务没有对应的新任务来源", { oldTaskId });
    }
  }
  return buildSupersessionMappings({
    ...preview,
    supersedeTaskIds: [...requiresMapping],
  });
}
