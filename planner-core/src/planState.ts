import { fail, warning } from "./errors.ts";
import { parseDate } from "./date.ts";
import {
  assertNoOverlap,
  assertValidInterval,
  mergeIntervals,
  subtractIntervals,
  type Interval,
} from "./intervals.ts";
import type {
  BlockedReason,
  BlockedTask,
  ClippedTask,
  CourseInput,
  EpisodeInput,
  EpisodeRemainder,
  PlanState,
  PositionIssue,
  PositionPolicy,
  Segment,
  SplitDoneTask,
  TaskInput,
  Warning,
} from "./types.ts";

interface BuildPlanStateOptions {
  positionPolicy?: PositionPolicy;
}

function addWarning(warnings: Warning[], next: Warning): void {
  const duplicate = warnings.some(
    (item) =>
      item.code === next.code &&
      JSON.stringify(item.details ?? {}) === JSON.stringify(next.details ?? {}),
  );
  if (!duplicate) warnings.push(next);
}

function taskLabel(task: TaskInput): string {
  return `${task.id}[${task.startSec},${task.endSec})`;
}

function validateEpisode(episode: EpisodeInput): void {
  if (!episode || typeof episode !== "object" || Array.isArray(episode)) {
    fail("VALIDATION_FAILED", "Episode 必须是对象");
  }
  if (typeof episode.id !== "string" || episode.id.length === 0) {
    fail("VALIDATION_FAILED", "Episode ID 必须是非空字符串");
  }
  if (!Number.isInteger(episode.ordinal) || episode.ordinal < 1) {
    fail("VALIDATION_FAILED", "Episode ordinal 必须是 >= 1 的整数");
  }
  if (!Number.isInteger(episode.durationSec) || episode.durationSec < 0) {
    fail("VALIDATION_FAILED", "Episode durationSec 必须是 >= 0 的整数");
  }
  const position = episode.positionSec ?? 0;
  if (!Number.isInteger(position) || position < 0) {
    fail("VALIDATION_FAILED", "positionSec 必须是 >= 0 的整数");
  }
  if (
    episode.available !== undefined &&
    typeof episode.available !== "boolean"
  ) {
    fail("VALIDATION_FAILED", "Episode available 必须是布尔值");
  }
  if (
    episode.excludedFromPlan !== undefined &&
    typeof episode.excludedFromPlan !== "boolean"
  ) {
    fail("VALIDATION_FAILED", "Episode excludedFromPlan 必须是布尔值");
  }
  if (
    episode.watchedCompletely !== undefined &&
    typeof episode.watchedCompletely !== "boolean"
  ) {
    fail("VALIDATION_FAILED", "Episode watchedCompletely 必须是布尔值");
  }
  if (
    episode.tasks !== undefined &&
    !Array.isArray(episode.tasks)
  ) {
    fail("VALIDATION_FAILED", "Episode tasks 必须是数组");
  }
  if (episode.title !== undefined && typeof episode.title !== "string") {
    fail("VALIDATION_FAILED", "Episode title 必须是字符串");
  }
  if (
    episode.videoKey !== undefined &&
    typeof episode.videoKey !== "string"
  ) {
    fail("VALIDATION_FAILED", "Episode videoKey 必须是字符串");
  }
}

function validateTask(task: TaskInput, episode: EpisodeInput): void {
  if (!task || typeof task !== "object" || Array.isArray(task)) {
    fail("VALIDATION_FAILED", "Task 必须是对象");
  }
  if (typeof task.id !== "string" || task.id.length === 0) {
    fail("VALIDATION_FAILED", "Task ID 必须是非空字符串");
  }
  if (task.episodeId !== episode.id) {
    fail("VALIDATION_FAILED", `Task ${task.id} 的 Episode 归属不一致`, {
      taskId: task.id,
      expectedEpisodeId: episode.id,
      actualEpisodeId: task.episodeId,
    });
  }
  if (
    task.status !== "pending" &&
    task.status !== "done" &&
    task.status !== "skipped" &&
    task.status !== "superseded"
  ) {
    fail("VALIDATION_FAILED", `Task ${task.id} 的 status 非法`, {
      taskId: task.id,
      status: task.status,
    });
  }
  assertValidInterval(task.startSec, task.endSec);
  if (task.plannedDate !== undefined) {
    if (typeof task.plannedDate !== "string") {
      fail("VALIDATION_FAILED", "Task plannedDate 必须是 YYYY-MM-DD");
    }
    parseDate(task.plannedDate);
  }
  if (task.scheduledDate !== undefined) {
    if (typeof task.scheduledDate !== "string") {
      fail("VALIDATION_FAILED", "Task scheduledDate 必须是 YYYY-MM-DD");
    }
    parseDate(task.scheduledDate);
  }
  if (
    task.plannedMinutes !== undefined &&
    (!Number.isInteger(task.plannedMinutes) || task.plannedMinutes < 0)
  ) {
    fail("VALIDATION_FAILED", "Task plannedMinutes 必须是 >= 0 的整数");
  }
  if (
    task.version !== undefined &&
    (!Number.isInteger(task.version) || task.version < 1)
  ) {
    fail("VALIDATION_FAILED", "Task version 必须是 >= 1 的整数");
  }
}

function blockedReasonFor(
  episode: EpisodeInput,
  task: TaskInput,
): BlockedReason {
  if (episode.available === false || episode.durationSec <= 0) {
    return "EPISODE_UNAVAILABLE";
  }
  if (episode.excludedFromPlan === true) {
    return "EPISODE_EXCLUDED";
  }
  if (task.startSec >= episode.durationSec) {
    return "DURATION_CHANGED";
  }
  return "EPISODE_UNAVAILABLE";
}

function splitPlannedMinutes(
  task: TaskInput,
  splitStartSec: number,
  splitEndSec: number,
): number {
  const originalLength = task.endSec - task.startSec;
  const splitLength = splitEndSec - splitStartSec;
  if (
    typeof task.plannedMinutes !== "number" ||
    task.plannedMinutes <= 0 ||
    originalLength <= 0
  ) {
    fail(
      "VALIDATION_FAILED",
      "split_at_position 需要旧任务的非零 plannedMinutes 快照",
      { taskId: task.id },
    );
  }
  return Math.max(
    1,
    Math.ceil((task.plannedMinutes * splitLength) / originalLength),
  );
}

export function buildPlanState(
  course: CourseInput,
  options: BuildPlanStateOptions = {},
): PlanState {
  if (!course || typeof course !== "object" || Array.isArray(course)) {
    fail("VALIDATION_FAILED", "course 必须是对象");
  }
  if (typeof course.id !== "string" || course.id.length === 0) {
    fail("VALIDATION_FAILED", "Course ID 必须是非空字符串");
  }
  if (!Array.isArray(course.episodes)) {
    fail("VALIDATION_FAILED", "course.episodes 必须是数组");
  }
  if (course.deleted !== undefined && typeof course.deleted !== "boolean") {
    fail("VALIDATION_FAILED", "course.deleted 必须是布尔值");
  }
  if (
    course.version !== undefined &&
    (!Number.isInteger(course.version) || course.version < 1)
  ) {
    fail("VALIDATION_FAILED", "course.version 必须是 >= 1 的整数");
  }
  if (
    course.activePlanVersion !== undefined &&
    course.activePlanVersion !== null &&
    (!Number.isInteger(course.activePlanVersion) ||
      course.activePlanVersion < 1)
  ) {
    fail("VALIDATION_FAILED", "course.activePlanVersion 必须是 >= 1 的整数或 null");
  }

  const positionPolicy = options.positionPolicy ?? "replan_full";
  if (positionPolicy !== "replan_full" && positionPolicy !== "split_at_position") {
    fail("VALIDATION_FAILED", `未知 positionPolicy: ${positionPolicy}`);
  }

  for (const episode of course.episodes) {
    validateEpisode(episode);
  }
  const episodes = [...course.episodes].sort(
    (a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id),
  );
  const ordinals = new Set<number>();
  const episodeIds = new Set<string>();
  const videoKeys = new Set<string>();
  const taskIds = new Set<string>();
  for (const episode of episodes) {
    if (episodeIds.has(episode.id)) {
      fail("VALIDATION_FAILED", `重复 Episode ID: ${episode.id}`);
    }
    if (ordinals.has(episode.ordinal)) {
      fail("VALIDATION_FAILED", `重复 Episode ordinal: ${episode.ordinal}`);
    }
    episodeIds.add(episode.id);
    ordinals.add(episode.ordinal);
    if (episode.videoKey !== undefined) {
      if (videoKeys.has(episode.videoKey)) {
        fail("VALIDATION_FAILED", `重复 Episode videoKey: ${episode.videoKey}`);
      }
      videoKeys.add(episode.videoKey);
    }
    for (const task of episode.tasks ?? []) {
      validateTask(task, episode);
      if (taskIds.has(task.id)) {
        fail("VALIDATION_FAILED", `重复 Task ID: ${task.id}`);
      }
      taskIds.add(task.id);
    }
  }

  const segments: Segment[] = [];
  const episodeRemainders: EpisodeRemainder[] = [];
  const splitDoneTasks: SplitDoneTask[] = [];
  const clippedTasks: ClippedTask[] = [];
  const blockedTasks: BlockedTask[] = [];
  const positionIssues: PositionIssue[] = [];
  const keepTaskIds: string[] = [];
  const supersedeTaskIds: string[] = [];
  const warnings: Warning[] = [];
  let plannableEpisodeCount = 0;

  for (const episode of episodes) {
    const tasks = episode.tasks ?? [];
    const activeTasks = tasks.filter((task) => task.status !== "superseded");
    const watchedCompletely = episode.watchedCompletely === true;
    if (!watchedCompletely) {
      assertNoOverlap(
        activeTasks.map((task) => ({
          startSec: task.startSec,
          endSec: task.endSec,
          label: taskLabel(task),
        })),
      );
    }

    const duration = episode.durationSec;
    const plannable =
      episode.available !== false && duration > 0 && episode.excludedFromPlan !== true;
    const doneAndSkipped = activeTasks.filter(
      (task) => task.status === "done" || task.status === "skipped",
    );
    for (const task of doneAndSkipped) keepTaskIds.push(task.id);

    if (!plannable) {
      if (episode.available === false) {
        addWarning(warnings, warning("UNAVAILABLE_EPISODES", "存在不可用集", {
          episodeId: episode.id,
        }));
      }
      if (duration === 0) {
        addWarning(warnings, warning("ZERO_DURATION_EPISODES", "存在零时长集", {
          episodeId: episode.id,
        }));
      }
      if (episode.excludedFromPlan === true) {
        addWarning(warnings, warning("EPISODE_EXCLUDED", "存在被排除集", {
          episodeId: episode.id,
        }));
      }
      for (const task of activeTasks) {
        if (task.status !== "pending") continue;
        blockedTasks.push({
          taskId: task.id,
          episodeId: episode.id,
          reason: blockedReasonFor(episode, task),
          startSec: task.startSec,
          endSec: task.endSec,
        });
      }
      continue;
    }

    plannableEpisodeCount += 1;
    if (watchedCompletely) {
      for (const task of activeTasks) {
        if (task.status === "pending") {
          supersedeTaskIds.push(task.id);
        }
      }
      continue;
    }

    const resolved: Interval[] = mergeIntervals(
      doneAndSkipped
        .map((task) => ({
          startSec: Math.max(0, task.startSec),
          endSec: Math.min(duration, task.endSec),
        }))
        .filter((interval) => interval.endSec > interval.startSec),
    );

    const adjustedPending: Segment[] = [];
    const splitCovered: Interval[] = [];
    const pending = activeTasks.filter((task) => task.status === "pending");

    for (const task of pending) {
      if (task.startSec >= duration) {
        blockedTasks.push({
          taskId: task.id,
          episodeId: episode.id,
          reason: "DURATION_CHANGED",
          startSec: task.startSec,
          endSec: task.endSec,
        });
        continue;
      }

      let startSec = task.startSec;
      let endSec = task.endSec;
      if (endSec > duration) {
        endSec = duration;
        clippedTasks.push({
          taskId: task.id,
          episodeId: episode.id,
          oldStartSec: task.startSec,
          oldEndSec: task.endSec,
          newStartSec: startSec,
          newEndSec: endSec,
        });
        addWarning(
          warnings,
          warning("TASK_CLIPPED_TO_DURATION", "任务区间已按新时长裁剪", {
            taskId: task.id,
            episodeId: episode.id,
            oldEndSec: task.endSec,
            newEndSec: endSec,
          }),
        );
      }

      supersedeTaskIds.push(task.id);
      const position = Math.min(episode.positionSec ?? 0, duration);

      if (
        positionPolicy === "split_at_position" &&
        startSec < position &&
        position < endSec
      ) {
        const doneEnd = position;
        splitDoneTasks.push({
          previewId: `split:${task.id}:${startSec}:${doneEnd}`,
          oldTaskId: task.id,
          episodeId: episode.id,
          startSec,
          endSec: doneEnd,
          plannedMinutes: splitPlannedMinutes(task, startSec, doneEnd),
          plannedDate: task.plannedDate ?? null,
          scheduledDate: task.scheduledDate ?? null,
        });
        splitCovered.push({ startSec, endSec: doneEnd });
        positionIssues.push({
          taskId: task.id,
          episodeId: episode.id,
          startSec,
          endSec,
          positionSec: position,
          kind: "PARTIAL",
        });
        adjustedPending.push({
          episodeId: episode.id,
          ordinal: episode.ordinal,
          startSec: doneEnd,
          endSec,
          originTaskId: task.id,
        });
        continue;
      }

      adjustedPending.push({
        episodeId: episode.id,
        ordinal: episode.ordinal,
        startSec,
        endSec,
        originTaskId: task.id,
      });

      if (positionPolicy === "split_at_position" && position >= endSec) {
        positionIssues.push({
          taskId: task.id,
          episodeId: episode.id,
          startSec,
          endSec,
          positionSec: position,
          kind: "FULLY_PASSED",
        });
        addWarning(
          warnings,
          warning(
            "PASSED_SEGMENTS_PENDING",
            "续播位置已超过该任务终点，任务仍保持 pending",
            { taskId: task.id, episodeId: episode.id },
          ),
        );
      }
    }

    const covered: Interval[] = [
      ...resolved,
      ...adjustedPending.map((segment) => ({
        startSec: segment.startSec,
        endSec: segment.endSec,
      })),
      ...splitCovered,
    ];
    assertNoOverlap(
      covered.map((interval, index) => ({ ...interval, label: `covered#${index}` })),
    );
    const gaps = subtractIntervals(0, duration, covered);
    const episodeSegments: Segment[] = [
      ...adjustedPending,
      ...gaps.map((gap) => ({
        episodeId: episode.id,
        ordinal: episode.ordinal,
        startSec: gap.startSec,
        endSec: gap.endSec,
        originTaskId: null,
      })),
    ].sort(
      (a, b) => a.startSec - b.startSec || a.endSec - b.endSec,
    );
    assertNoOverlap(
      episodeSegments.map((segment) => ({
        startSec: segment.startSec,
        endSec: segment.endSec,
        label: `${segment.episodeId}:${segment.startSec}-${segment.endSec}`,
      })),
    );
    segments.push(...episodeSegments);
    if (episodeSegments.length > 0) {
      episodeRemainders.push({
        episodeId: episode.id,
        ordinal: episode.ordinal,
        segments: episodeSegments,
      });
    }
  }

  if (blockedTasks.length > 0) {
    addWarning(
      warnings,
      warning("BLOCKED_PENDING_TASKS", "存在无法进入计划的 pending 任务", {
        count: blockedTasks.length,
      }),
    );
  }

  segments.sort(
    (a, b) => a.ordinal - b.ordinal || a.startSec - b.startSec,
  );
  episodeRemainders.sort((a, b) => a.ordinal - b.ordinal);
  keepTaskIds.sort();
  supersedeTaskIds.sort();
  blockedTasks.sort(
    (a, b) => a.episodeId.localeCompare(b.episodeId) || a.startSec - b.startSec,
  );
  clippedTasks.sort(
    (a, b) => a.episodeId.localeCompare(b.episodeId) || a.oldStartSec - b.oldStartSec,
  );

  return {
    segments,
    episodeRemainders,
    splitDoneTasks,
    clippedTasks,
    blockedTasks,
    positionIssues,
    keepTaskIds,
    supersedeTaskIds,
    warnings,
    plannableEpisodeCount,
  };
}
