import type {
  ActivePlanSummaryDTO,
  BackendServices,
  CatchUpOverdueResultDTO,
  CourseDetailDTO,
  CourseSummaryDTO,
  DayView,
  PlanApplyDTO,
  PlanParamsDTO,
  PlanPreviewDTO,
  Settings,
  TaskDTO,
} from "../../backend/src/index.ts";
import type {
  AppSession,
  Workspace,
} from "../hooks/useWorkspace.ts";

export const TEST_TODAY = "2026-12-02";

export function makeSettings(
  overrides: Partial<Settings> = {},
): Settings {
  return {
    defaultSpeed: 1,
    defaultNoteFactor: 1,
    defaultDailyMinutes: 90,
    defaultDailyEpisodes: 2,
    defaultRestWeekdays: [7],
    globalDailyMinutesWarning: 480,
    longEpisodeMinutes: 180,
    reminderTime: "20:00",
    ...overrides,
  };
}

export function makePlanParams(
  overrides: Partial<PlanParamsDTO> = {},
): PlanParamsDTO {
  return {
    mode: "daily_episodes",
    dailyMinutes: null,
    dailyEpisodes: 2,
    deadline: null,
    maxDailyMinutes: null,
    speed: 1,
    noteFactor: 1,
    startDate: TEST_TODAY,
    restWeekdays: [7],
    skipDates: [],
    ...overrides,
  };
}

export function makeActivePlanSummary(
  overrides: Partial<ActivePlanSummaryDTO> = {},
): ActivePlanSummaryDTO {
  const defaults = makePlanParams();
  const summary: ActivePlanSummaryDTO = {
    id: "plan-a",
    version: 1,
    ...defaults,
    finishDate: "2026-12-10",
    params: makePlanParams(),
    ...overrides,
  };
  if (overrides.params === undefined) {
    summary.params = makePlanParams({
      mode: summary.mode,
      dailyMinutes: summary.dailyMinutes,
      dailyEpisodes: summary.dailyEpisodes,
      deadline: summary.deadline,
      maxDailyMinutes: summary.maxDailyMinutes,
      speed: summary.speed,
      noteFactor: summary.noteFactor,
      startDate: summary.startDate,
      restWeekdays: [...summary.restWeekdays],
      skipDates: [...summary.skipDates],
    });
  }
  return summary;
}

export function makeDayView(
  date: string = TEST_TODAY,
): DayView {
  return {
    date,
    tasks: [],
    totals: {
      plannedMinutes: 0,
      completedMinutes: 0,
      remainingMinutes: 0,
      taskCount: 0,
      doneCount: 0,
    },
    warnings: [],
  };
}

export function makeCourseSummary(
  id: string,
  overrides: Partial<CourseSummaryDTO> = {},
): CourseSummaryDTO {
  return {
    id,
    title: `课程 ${id}`,
    sourceType: "video",
    sourceUrl: null,
    ownerName: null,
    coverUrl: null,
    episodeCount: 0,
    plannableCount: 0,
    version: 1,
    planStale: false,
    activePlan: null,
    ...overrides,
  };
}

export function makeCourseDetail(
  id: string,
  overrides: Partial<CourseDetailDTO> = {},
): CourseDetailDTO {
  return {
    ...makeCourseSummary(id),
    episodes: [],
    sequenceGap: null,
    ...overrides,
  };
}

export function makeSession(backend: BackendServices): AppSession {
  return {
    backend,
    migration: {
      currentVersion: 2,
      appliedVersions: [],
    },
  };
}

export function makeWorkspace(
  backend: BackendServices,
  overrides: Partial<Workspace> = {},
): Workspace {
  return {
    session: makeSession(backend),
    settings: makeSettings(),
    courses: [],
    hiddenCourses: [],
    course: null,
    day: makeDayView(),
    catchUp: null,
    ...overrides,
  };
}

export function makeCatchUp(
  overrides: Partial<CatchUpOverdueResultDTO> = {},
): CatchUpOverdueResultDTO {
  return {
    today: TEST_TODAY,
    affectedPlanCount: 0,
    reflowedTaskCount: 0,
    movedTaskCount: 0,
    skippedPlans: [],
    ...overrides,
  };
}

export function makeTask(
  id: string,
  overrides: Partial<TaskDTO> = {},
): TaskDTO {
  return {
    id,
    courseId: "course-a",
    courseTitle: "课程 A",
    planId: "plan-a",
    planVersion: 1,
    episodeId: `episode-${id}`,
    episodeIndex: 1,
    videoKey: `video-${id}`,
    episodeTitle: `单集 ${id}`,
    episodeDurationSec: 600,
    plannedDate: TEST_TODAY,
    scheduledDate: TEST_TODAY,
    startSec: 0,
    endSec: 600,
    resumeSec: null,
    plannedMinutes: 10,
    status: "pending",
    blockedReason: null,
    skipReason: null,
    overdue: false,
    completedAt: null,
    completedBy: null,
    completedPositionSec: null,
    playUrl: `https://www.bilibili.com/video/BV1TEST${id}`,
    appScheme: null,
    version: 1,
    ...overrides,
  };
}

export function makePlanPreview(
  overrides: Partial<PlanPreviewDTO> = {},
): PlanPreviewDTO {
  const params = makePlanParams();
  return {
    changeId: "change-a",
    courseId: "course-a",
    previewDate: TEST_TODAY,
    isReplan: false,
    basePlanVersion: null,
    planVersion: 1,
    mode: params.mode,
    positionPolicy: "replan_full",
    dailyMinutes: params.dailyMinutes,
    dailyEpisodes: params.dailyEpisodes,
    deadline: params.deadline,
    maxDailyMinutes: params.maxDailyMinutes,
    speed: params.speed,
    noteFactor: params.noteFactor,
    restWeekdays: [...params.restWeekdays],
    skipDates: [...params.skipDates],
    params,
    effectiveDailyMinutes: null,
    requiredDailyMinutes: null,
    effectiveStartDate: TEST_TODAY,
    finishDate: "2026-12-10",
    totalEpisodes: 4,
    totalVideoSec: 2400,
    keptTaskCount: 0,
    supersededTaskCount: 0,
    newTaskCount: 4,
    blockedTaskCount: 0,
    feasible: true,
    coverageOk: true,
    days: [],
    positionIssues: [],
    splitDoneTasks: [],
    clippedTasks: [],
    blockedTasks: [],
    keepTaskIds: [],
    supersedeTaskIds: [],
    warnings: [],
    ...overrides,
  };
}

export function makePlanApply(
  overrides: Partial<PlanApplyDTO> = {},
): PlanApplyDTO {
  return {
    planId: "plan-a",
    planVersion: 1,
    taskCount: 4,
    finishDate: "2026-12-10",
    keptTaskCount: 0,
    supersededTaskCount: 0,
    ...overrides,
  };
}
