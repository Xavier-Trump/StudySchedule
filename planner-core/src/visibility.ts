import type { CourseInput, EpisodeInput, TaskInput } from "./types.ts";

export interface VisibleTask {
  courseId: string;
  courseTitle: string;
  episodeId: string;
  episodeOrdinal: number;
  task: TaskInput;
}

export function visibleTasksForDay(
  courses: CourseInput[],
  date: string,
): VisibleTask[] {
  const result: VisibleTask[] = [];
  for (const course of courses) {
    if (course.deleted) continue;
    for (const episode of course.episodes) {
      for (const task of episode.tasks ?? []) {
        if (
          task.status === "superseded" ||
          task.scheduledDate !== date
        ) {
          continue;
        }
        result.push({
          courseId: course.id,
          courseTitle: course.title ?? "",
          episodeId: episode.id,
          episodeOrdinal: episode.ordinal,
          task,
        });
      }
    }
  }
  return result.sort(
    (a, b) =>
      a.courseId.localeCompare(b.courseId) ||
      a.episodeOrdinal - b.episodeOrdinal ||
      a.task.startSec - b.task.startSec,
  );
}

export function resumeSec(
  task: TaskInput,
  episode: EpisodeInput,
): number | null {
  if (
    episode.available === false ||
    episode.durationSec <= 0 ||
    task.startSec >= episode.durationSec
  ) {
    return null;
  }
  const position = Math.min(
    Math.max(0, episode.positionSec ?? 0),
    episode.durationSec,
  );
  if (position >= task.startSec && position < task.endSec) return position;
  return task.startSec;
}

export function blockedReason(
  task: TaskInput,
  episode: EpisodeInput,
): string | null {
  if (task.status !== "pending") return null;
  if (episode.available === false || episode.durationSec <= 0) {
    return "EPISODE_UNAVAILABLE";
  }
  if (episode.excludedFromPlan === true) return "EPISODE_EXCLUDED";
  if (task.startSec >= episode.durationSec) return "DURATION_CHANGED";
  return null;
}

export function advancePosition(
  episode: EpisodeInput,
  reportedPositionSec: number,
): number {
  if (!Number.isInteger(reportedPositionSec) || reportedPositionSec < 0) {
    throw new Error("reportedPositionSec 必须是 >= 0 的整数");
  }
  return Math.max(episode.positionSec ?? 0, reportedPositionSec);
}

export interface DeepLinks {
  resumeSec: number | null;
  appScheme: string | null;
  playUrl: string | null;
}

export function buildDeepLinks(
  task: TaskInput,
  episode: EpisodeInput,
): DeepLinks {
  const resume = resumeSec(task, episode);
  if (resume === null || !episode.bvid) {
    return { resumeSec: null, appScheme: null, playUrl: null };
  }
  const page = episode.page ?? 1;
  return {
    resumeSec: resume,
    appScheme: `bilibili://video/${episode.bvid}?p=${page}&t=${resume}`,
    playUrl: `https://www.bilibili.com/video/${episode.bvid}?p=${page}&t=${resume}`,
  };
}
