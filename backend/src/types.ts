export type PlanMode = "daily_minutes" | "daily_episodes" | "deadline";

export type TaskStatus = "pending" | "done" | "skipped" | "superseded";

export type BlockedReason =
  | "EPISODE_UNAVAILABLE"
  | "EPISODE_EXCLUDED"
  | "DURATION_CHANGED";

export type WarningCode =
  | "DEADLINE_INFEASIBLE"
  | "DAILY_OVERLOAD"
  | "DAILY_EPISODE_OVERLOAD"
  | "GLOBAL_DAILY_OVERLOAD"
  | "OUT_OF_ORDER"
  | "PLAN_STALE"
  | "UNAVAILABLE_EPISODES"
  | "ZERO_DURATION_EPISODES"
  | "EPISODE_EXCLUDED"
  | "LONG_EPISODE"
  | "NEW_EPISODES_UNSCHEDULED"
  | "PASSED_SEGMENTS_PENDING"
  | "START_DATE_IGNORED"
  | "OVERDUE_TASKS_REPLANNED"
  | "BLOCKED_PENDING_TASKS"
  | "TASK_CLIPPED_TO_DURATION"
  | "COVERAGE_MISMATCH"
  | "ALL_PAGES_IMPORTED"
  | "SOURCE_EPISODE_SKIPPED"
  | "SOURCE_DUPLICATE_EPISODE"
  | "FAVORITE_EMPTY"
  | "FAVORITE_ITEM_SKIPPED";

export interface DailyOverloadDetails {
  courseId: string;
  planId: string;
  date: string;
  mode: "daily_minutes" | "deadline";
  plannedSec: number;
  budgetSec: number;
  plannedMinutes: number;
  budgetMinutes: number;
}

export interface DailyEpisodeOverloadDetails {
  courseId: string;
  planId: string;
  date: string;
  plannedEpisodes: number;
  budgetEpisodes: number;
}

export interface GlobalDailyOverloadDetails {
  date: string;
  plannedMinutes: number;
  warningMinutes: number;
  courseCount: number;
  planCount: number;
}

export type WarningDetails =
  | DailyOverloadDetails
  | DailyEpisodeOverloadDetails
  | GlobalDailyOverloadDetails
  | Record<string, unknown>;

export interface Warning {
  code: WarningCode;
  message: string;
  details?: WarningDetails;
}

export interface TaskDTO {
  id: string;
  courseId: string;
  courseTitle: string;
  planId: string;
  planVersion: number;
  episodeId: string;
  episodeIndex: number;
  videoKey: string;
  episodeTitle: string;
  episodeDurationSec: number;
  plannedDate: string;
  scheduledDate: string;
  startSec: number;
  endSec: number;
  resumeSec: number | null;
  plannedMinutes: number;
  status: Exclude<TaskStatus, "superseded">;
  blockedReason: BlockedReason | null;
  skipReason: string | null;
  overdue: boolean;
  completedAt: string | null;
  completedBy: "manual" | "position" | null;
  completedPositionSec: number | null;
  playUrl: string | null;
  appScheme: string | null;
  version: number;
}

export interface CatchUpOverdueResultDTO {
  today: string;
  affectedPlanCount: number;
  reflowedTaskCount: number;
  movedTaskCount: number;
  skippedPlans: CatchUpSkippedPlanDTO[];
}

export interface CatchUpSkippedPlanDTO {
  courseId: string;
  courseTitle: string;
  planId: string;
  reason: "DUPLICATE_PENDING_EPISODE" | "INVALID_PLAN_CONFIG";
  details?: Record<string, unknown>;
}

export interface DayTotals {
  plannedMinutes: number;
  completedMinutes: number;
  remainingMinutes: number;
  taskCount: number;
  doneCount: number;
}

export interface DayView {
  nextPendingDate?: string | null;
  overdueCourseIds?: string[];
  date: string;
  tasks: TaskDTO[];
  totals: DayTotals;
  warnings: Warning[];
}

export interface CalendarDay {
  date: string;
  taskCount: number;
  doneCount: number;
  plannedMinutes: number;
  doneMinutes: number;
  hasPending: boolean;
  isRestDay: boolean;
  globalOverloaded: boolean;
}

export interface CalendarView {
  days: CalendarDay[];
}

export interface SourceEpisodeDTO {
  videoKey: string;
  index: number;
  title: string;
  bvid: string;
  page: number;
  durationSec: number;
}

export interface VideoSourceDTO {
  type: "video";
  bvid: string;
}

export interface SourcePreviewDTO {
  source: VideoSourceDTO;
  canonicalUrl: string;
  title: string;
  ownerName: string;
  coverUrl: string;
  episodeCount: number;
  totalDurationSec: number;
  episodes: SourceEpisodeDTO[];
  warnings: Warning[];
}

export interface FavoriteCandidateDTO {
  bvid: string;
  title: string;
  ownerName: string;
  coverUrl: string | null;
  durationSec: number;
  available: boolean;
}

export interface FavoritePreviewDTO {
  mediaId: string;
  folderTitle: string;
  totalItems: number;
  candidates: FavoriteCandidateDTO[];
  nextCursor: string | null;
  truncated: boolean;
  warnings: Warning[];
}

export interface CourseRefreshChangeDTO {
  episodeId: string | null;
  videoKey: string;
  title: string;
  oldDurationSec: number | null;
  newDurationSec: number | null;
}

export interface CourseRefreshCourseChangeDTO {
  titleChanged: boolean;
  ownerChanged: boolean;
  coverChanged: boolean;
  oldTitle: string;
  newTitle: string;
  oldOwnerName: string | null;
  newOwnerName: string;
  oldCoverUrl: string | null;
  newCoverUrl: string;
}

export interface CourseRefreshDiffDTO {
  added: CourseRefreshChangeDTO[];
  readded: CourseRefreshChangeDTO[];
  removed: CourseRefreshChangeDTO[];
  durationChanged: CourseRefreshChangeDTO[];
  metadataChanged: CourseRefreshChangeDTO[];
  courseMetadata: CourseRefreshCourseChangeDTO | null;
}

export interface CourseRefreshPreviewDTO {
  changeId: string;
  courseId: string;
  baseVersion: number;
  courseTitle: string;
  diff: CourseRefreshDiffDTO;
  requiresReschedule: boolean;
  warnings: Warning[];
}

export interface CourseRefreshApplyDTO {
  courseId: string;
  applied: CourseRefreshDiffDTO;
  courseVersion: number;
  planStale: boolean;
  requiresReschedule: boolean;
  warnings: Warning[];
}

export interface ActivePlanSummaryDTO {
  id: string;
  version: number;
  mode: PlanMode;
  dailyMinutes: number | null;
  dailyEpisodes: number | null;
  deadline: string | null;
  maxDailyMinutes: number | null;
  speed: number;
  noteFactor: number;
  startDate: string;
  finishDate: string;
  restWeekdays: number[];
  skipDates: string[];
  params: PlanParamsDTO;
}

export interface CourseSummaryDTO {
  id: string;
  title: string;
  originalTitle?: string;
  sourceType: string;
  sourceUrl: string | null;
  ownerName: string | null;
  coverUrl: string | null;
  episodeCount: number;
  plannableCount: number;
  version: number;
  planStale: boolean;
  activePlan: ActivePlanSummaryDTO | null;
  sortIndex?: number;
}

export interface CourseEpisodeDTO {
  id: string;
  ordinal: number;
  videoKey: string;
  title: string;
  bvid: string | null;
  page: number | null;
  durationSec: number;
  available: boolean;
  excludedFromPlan: boolean;
}

export type SequenceGapDTO = {
  code: "OUT_OF_ORDER";
  courseId: string;
  planId: string;
  earlierEpisodeId: string;
  earlierEpisodeIndex: number;
  earlierEpisodeTitle: string;
  earliestPendingEpisodeIndex: number;
  earliestPendingScheduledDate: string;
  message: string;
  repair:
    | { kind: "restore_task"; taskId: string; taskVersion: number }
    | {
        kind: "replan";
        reason: "MISSING_TASK" | "MULTIPLE_PENDING_SEGMENTS";
      };
};

export interface CourseDetailDTO extends CourseSummaryDTO {
  episodes: CourseEpisodeDTO[];
  sequenceGap: SequenceGapDTO | null;
  alreadyImported?: boolean;
}

export interface HiddenCourseSummaryDTO extends CourseSummaryDTO {
  hiddenAt: string;
}

export interface RestoreCourseResultDTO {
  restored: true;
  course: CourseDetailDTO;
}

export interface PlanPreviewTaskDTO {
  episodeId: string;
  index: number;
  episodeIndex: number;
  title: string;
  episodeTitle: string;
  startSec: number;
  endSec: number;
  plannedMinutes: number;
  minutes: number;
  overdue: boolean;
}

export interface PlanPreviewDayDTO {
  date: string;
  totalMinutes: number;
  totalVideoSec: number;
  tasks: PlanPreviewTaskDTO[];
}

export interface PlanParamsDTO {
  mode: PlanMode;
  dailyMinutes: number | null;
  dailyEpisodes: number | null;
  deadline: string | null;
  maxDailyMinutes: number | null;
  speed: number;
  noteFactor: number;
  startDate: string;
  restWeekdays: number[];
  skipDates: string[];
}

export interface PlanPositionIssueDTO {
  taskId: string;
  episodeId: string;
  startSec: number;
  endSec: number;
  positionSec: number;
  kind: "PARTIAL" | "FULLY_PASSED";
}

export interface PlanSplitDoneTaskDTO {
  oldTaskId: string;
  episodeId: string;
  startSec: number;
  endSec: number;
  plannedMinutes: number;
}

export interface PlanClippedTaskDTO {
  taskId: string;
  episodeId: string;
  oldStartSec: number;
  oldEndSec: number;
  newStartSec: number;
  newEndSec: number;
}

export interface PlanBlockedTaskDTO {
  taskId: string;
  episodeId: string;
  reason: BlockedReason;
  startSec: number;
  endSec: number;
}

export interface PlanPreviewDTO {
  changeId: string;
  courseId: string;
  previewDate: string;
  isReplan: boolean;
  basePlanVersion: number | null;
  planVersion: number;
  mode: PlanMode;
  positionPolicy: "replan_full";
  dailyMinutes: number | null;
  dailyEpisodes: number | null;
  deadline: string | null;
  maxDailyMinutes: number | null;
  speed: number;
  noteFactor: number;
  restWeekdays: number[];
  skipDates: string[];
  params: PlanParamsDTO;
  effectiveDailyMinutes: number | null;
  requiredDailyMinutes: number | null;
  effectiveStartDate: string;
  finishDate: string;
  totalEpisodes: number;
  totalVideoSec: number;
  keptTaskCount: number;
  supersededTaskCount: number;
  newTaskCount: number;
  blockedTaskCount: number;
  feasible: boolean;
  coverageOk: boolean;
  days: PlanPreviewDayDTO[];
  positionIssues: PlanPositionIssueDTO[];
  splitDoneTasks: PlanSplitDoneTaskDTO[];
  clippedTasks: PlanClippedTaskDTO[];
  blockedTasks: PlanBlockedTaskDTO[];
  keepTaskIds: string[];
  supersedeTaskIds: string[];
  warnings: Warning[];
}

export interface PlanApplyDTO {
  planId: string;
  planVersion: number;
  taskCount: number;
  finishDate: string;
  keptTaskCount: number;
  supersededTaskCount: number;
}
