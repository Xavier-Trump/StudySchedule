export type TaskStatus = "pending" | "done" | "skipped" | "superseded";

export type PlanMode = "daily_minutes" | "daily_episodes" | "deadline";

export type PositionPolicy = "replan_full" | "split_at_position";

export interface TaskInput {
  id: string;
  episodeId: string;
  plannedDate?: string;
  scheduledDate?: string;
  startSec: number;
  endSec: number;
  status: TaskStatus;
  plannedMinutes?: number;
  version?: number;
}

export interface EpisodeInput {
  id: string;
  ordinal: number;
  videoKey?: string;
  title?: string;
  bvid?: string | null;
  cid?: number | null;
  page?: number | null;
  coverUrl?: string | null;
  durationSec: number;
  available?: boolean;
  excludedFromPlan?: boolean;
  watchedCompletely?: boolean;
  positionSec?: number;
  positionUpdatedAt?: string;
  tasks?: TaskInput[];
}

export interface CourseInput {
  id: string;
  title?: string;
  version?: number;
  deleted?: boolean;
  activePlanVersion?: number | null;
  episodes: EpisodeInput[];
}

export interface PlanParamsBase {
  mode: PlanMode;
  speed: number;
  noteFactor: number;
  startDate: string;
  restWeekdays: number[];
  skipDates: string[];
}

export interface DailyMinutesParams extends PlanParamsBase {
  mode: "daily_minutes";
  dailyMinutes: number;
  dailyEpisodes?: null;
  deadline?: null;
  maxDailyMinutes?: null;
}

export interface DailyEpisodesParams extends PlanParamsBase {
  mode: "daily_episodes";
  dailyMinutes?: null;
  dailyEpisodes: number;
  deadline?: null;
  maxDailyMinutes?: null;
}

export interface DeadlineParams extends PlanParamsBase {
  mode: "deadline";
  dailyMinutes?: null;
  dailyEpisodes?: null;
  deadline: string;
  maxDailyMinutes: number;
}

export type PlanParams =
  | DailyMinutesParams
  | DailyEpisodesParams
  | DeadlineParams;

export interface Segment {
  episodeId: string;
  ordinal: number;
  startSec: number;
  endSec: number;
  originTaskId: string | null;
}

export interface EpisodeRemainder {
  episodeId: string;
  ordinal: number;
  segments: Segment[];
}

export interface SplitDoneTask {
  previewId: string;
  oldTaskId: string;
  episodeId: string;
  startSec: number;
  endSec: number;
  plannedMinutes: number;
  plannedDate: string | null;
  scheduledDate: string | null;
}

export interface ClippedTask {
  taskId: string;
  episodeId: string;
  oldStartSec: number;
  oldEndSec: number;
  newStartSec: number;
  newEndSec: number;
}

export type BlockedReason =
  | "EPISODE_UNAVAILABLE"
  | "EPISODE_EXCLUDED"
  | "DURATION_CHANGED";

export interface BlockedTask {
  taskId: string;
  episodeId: string;
  reason: BlockedReason;
  startSec: number;
  endSec: number;
}

export interface PositionIssue {
  taskId: string;
  episodeId: string;
  startSec: number;
  endSec: number;
  positionSec: number;
  kind: "PARTIAL" | "FULLY_PASSED";
}

export interface Warning {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface PlanState {
  segments: Segment[];
  episodeRemainders: EpisodeRemainder[];
  splitDoneTasks: SplitDoneTask[];
  clippedTasks: ClippedTask[];
  blockedTasks: BlockedTask[];
  positionIssues: PositionIssue[];
  keepTaskIds: string[];
  supersedeTaskIds: string[];
  warnings: Warning[];
  plannableEpisodeCount: number;
}

export interface PlannedTask {
  previewId: string;
  episodeId: string;
  ordinal: number;
  startSec: number;
  endSec: number;
  plannedMinutes: number;
  originTaskId: string | null;
  overdue: boolean;
}

export interface PlanDay {
  date: string;
  tasks: PlannedTask[];
  totalVideoSec: number;
  totalMinutes: number;
}

export interface PlanPreview {
  positionPolicy: PositionPolicy;
  mode: PlanMode;
  effectiveStartDate: string;
  effectiveDailyMinutes: number | null;
  days: PlanDay[];
  finishDate: string | null;
  feasible: boolean;
  requiredDailyMinutes: number | null;
  coverageOk: boolean;
  warnings: Warning[];
  splitDoneTasks: SplitDoneTask[];
  clippedTasks: ClippedTask[];
  blockedTasks: BlockedTask[];
  positionIssues: PositionIssue[];
  keepTaskIds: string[];
  supersedeTaskIds: string[];
}

export interface PlannerInput {
  today: string;
  course: CourseInput;
  params: PlanParams;
  positionPolicy?: PositionPolicy;
}
