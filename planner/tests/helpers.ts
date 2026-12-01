import type {
  CourseInput,
  DailyEpisodesParams,
  DailyMinutesParams,
  DeadlineParams,
  EpisodeInput,
  TaskInput,
  TaskStatus,
} from "../src/types.ts";

export const TODAY = "2026-11-25";

export function episode(
  id: string,
  ordinal: number,
  durationSec: number,
  options: Partial<EpisodeInput> = {},
): EpisodeInput {
  return {
    id,
    ordinal,
    title: `第 ${ordinal} 集`,
    durationSec,
    available: true,
    excludedFromPlan: false,
    positionSec: 0,
    tasks: [],
    ...options,
  };
}

export function task(
  id: string,
  episodeId: string,
  startSec: number,
  endSec: number,
  status: TaskStatus = "pending",
  options: Partial<TaskInput> = {},
): TaskInput {
  return {
    id,
    episodeId,
    plannedDate: TODAY,
    scheduledDate: TODAY,
    startSec,
    endSec,
    status,
    plannedMinutes: Math.ceil((endSec - startSec) / 60),
    version: 1,
    ...options,
  };
}

export function course(
  episodes: EpisodeInput[],
  options: Partial<CourseInput> = {},
): CourseInput {
  return {
    id: "c_01",
    title: "测试课程",
    version: 1,
    activePlanVersion: null,
    episodes,
    ...options,
  };
}

export function minutesParams(
  dailyMinutes: number,
  options: Partial<DailyMinutesParams> = {},
): DailyMinutesParams {
  return {
    mode: "daily_minutes",
    dailyMinutes,
    speed: 1,
    noteFactor: 1,
    startDate: TODAY,
    restWeekdays: [],
    skipDates: [],
    ...options,
  };
}

export function episodeParams(
  dailyEpisodes: number,
  options: Partial<DailyEpisodesParams> = {},
): DailyEpisodesParams {
  return {
    mode: "daily_episodes",
    dailyEpisodes,
    speed: 1,
    noteFactor: 1,
    startDate: TODAY,
    restWeekdays: [],
    skipDates: [],
    ...options,
  };
}

export function deadlineParams(
  deadline: string,
  maxDailyMinutes: number,
  options: Partial<DeadlineParams> = {},
): DeadlineParams {
  return {
    mode: "deadline",
    deadline,
    maxDailyMinutes,
    speed: 1,
    noteFactor: 1,
    startDate: TODAY,
    restWeekdays: [],
    skipDates: [],
    ...options,
  };
}

export function allTasks(courseInput: CourseInput): TaskInput[] {
  return courseInput.episodes.flatMap((item) => item.tasks ?? []);
}
