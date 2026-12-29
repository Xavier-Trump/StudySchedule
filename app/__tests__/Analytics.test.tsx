import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";

import type {
  BackendServices,
  StatsSummaryDTO,
} from "../../backend/src/index.ts";
import {
  type AnalyticsDTO,
  type AnalyticsHeatmapDayDTO,
  type AnalyticsPredictionDTO,
} from "../../backend/src/services/analytics.ts";
import StatsScreen from "../components/StatsScreen.tsx";

const TODAY = "2026-12-02";

const STATS: StatsSummaryDTO = {
  today: TODAY,
  weekStart: "2026-11-30",
  weekEnd: "2026-12-06",
  monthStart: "2026-12-01",
  monthEnd: "2026-12-31",
  totalDurationSec: 7200,
  weekDurationSec: 1800,
  monthDurationSec: 1800,
  courses: [
    {
      courseId: "c1",
      title: "我的数学",
      totalDurationSec: 3600,
      weekDurationSec: 900,
      monthDurationSec: 900,
    },
    {
      courseId: "c2",
      title: "我的英语",
      totalDurationSec: 3600,
      weekDurationSec: 900,
      monthDurationSec: 900,
    },
  ],
};

function parseUtc(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function addDays(date: string, delta: number): string {
  const value = parseUtc(date);
  value.setUTCDate(value.getUTCDate() + delta);
  return value.toISOString().slice(0, 10);
}

function heatLevel(seconds: number): AnalyticsHeatmapDayDTO["level"] {
  if (seconds <= 0) return 0;
  if (seconds < 30 * 60) return 1;
  if (seconds < 60 * 60) return 2;
  if (seconds < 120 * 60) return 3;
  return 4;
}

const HEAT_VALUES: Record<string, number> = {
  "2026-11-27": 60,
  "2026-11-28": 7200,
  "2026-11-29": 3600,
  "2026-11-30": 1800,
  "2026-12-01": 600,
};

function buildHeatmapDays(today: string): AnalyticsHeatmapDayDTO[] {
  const dow = parseUtc(today).getUTCDay();
  const monday = addDays(today, -((dow + 6) % 7));
  const from = addDays(monday, -77);
  return Array.from({ length: 84 }, (_, index) => {
    const date = addDays(from, index);
    const watchedSec = HEAT_VALUES[date] ?? 0;
    return {
      date,
      watchedSec,
      level: heatLevel(watchedSec),
      isFuture: date > today,
    };
  });
}

function buildTrend(windowDays: 7 | 30) {
  const days = Array.from({ length: windowDays }, (_, index) => ({
    date: addDays(TODAY, index - (windowDays - 1)),
    watchedSec: 0,
  }));
  if (windowDays === 7) {
    const values = [0, 60, 600, 1200, 600, 600, 4140];
    days.forEach((day, index) => {
      day.watchedSec = values[index] ?? 0;
    });
  } else {
    days[days.length - 1].watchedSec = 7200;
  }
  const sumDailySec = days.reduce((sum, day) => sum + day.watchedSec, 0);
  const maxDaySec = days.reduce(
    (max, day) => Math.max(max, day.watchedSec),
    0,
  );
  return {
    windowDays,
    from: days[0].date,
    to: days[days.length - 1].date,
    sumDailySec,
    maxDaySec,
    days,
  };
}

function makePrediction(): AnalyticsPredictionDTO {
  return {
    status: "ok",
    reason: null,
    message: null,
    currentFinishDate: "2026-12-15",
    estimatedEndDate: "2026-12-19",
    estimatedAdditionalStudyDays: 4,
    remainingMinutes: 120,
    remainingTaskCount: 4,
    sample: {
      from: "2026-11-25",
      to: "2026-12-01",
      days: 7,
      eligibleStudyDays: 5,
      completedMinutes: 150,
      completedTaskCount: 6,
      dailyAverageMinutes: 30,
      todayIsStudyDay: true,
      todayCompletedMinutes: 0,
      todayCapacityMinutes: 30,
    },
    activePlan: {
      planId: "plan-1",
      planVersion: 3,
      mode: "daily_episodes",
      startDate: "2026-11-20",
      deadline: "2026-12-15",
      currentFinishDate: "2026-12-15",
      restWeekdays: [6, 7],
      skipDates: [],
      speed: 1,
      noteFactor: 1,
    },
    comparison: {
      basis: "deadline",
      basisDate: "2026-12-15",
      deltaDays: 4,
      delayDays: 4,
      aheadDays: 0,
      state: "behind",
      label: "预计晚 4 天",
      shouldWarn: true,
      canPreviewAdjust: true,
      canEditTarget: true,
    },
  };
}

function makeAnalytics(overrides: Partial<AnalyticsDTO> = {}): AnalyticsDTO {
  return {
    today: TODAY,
    courseId: null,
    courseTitle: null,
    windowDays: 7,
    heatmap: {
      from: "2026-09-14",
      to: "2026-12-06",
      today: TODAY,
      weekCount: 12,
      days: buildHeatmapDays(TODAY),
    },
    watch: {
      today: TODAY,
      windowDays: 7,
      windowStart: "2026-11-26",
      windowEnd: TODAY,
      weekStart: "2026-11-30",
      weekEnd: "2026-12-06",
      monthStart: "2026-12-01",
      monthEnd: "2026-12-31",
      totalSec: 7200,
      weekSec: 1800,
      monthSec: 1800,
      windowSec: 7200,
      isEmpty: false,
      courses: [
        {
          courseId: "c1",
          title: "数学原名",
          windowSec: 1800,
          share: 0.25,
          totalSec: 3600,
          weekSec: 900,
          monthSec: 900,
        },
        {
          courseId: "c2",
          title: "英语原名",
          windowSec: 5400,
          share: 0.75,
          totalSec: 3600,
          weekSec: 900,
          monthSec: 900,
        },
      ],
    },
    trend: buildTrend(7),
    completion: {
      from: "2026-11-26",
      to: TODAY,
      doneCount: 3,
      pendingCount: 1,
      skippedCount: 1,
      supersededCount: 1,
      denominator: 4,
      completionRate: 0.75,
      hasStats: true,
      streakDays: 4,
      streakBreakDate: null,
    },
    plan: {
      from: "2026-11-26",
      to: TODAY,
      plannedTaskMinutes: 120,
      completedTaskMinutes: 90,
      skippedTaskMinutes: 15,
      watchedSec: 7200,
      remainingMinutes: 120,
      remainingTaskCount: 4,
      blockedCount: 1,
      blockedMinutes: 30,
      dueThisWeekPendingCount: 2,
      weekStart: "2026-11-30",
      weekEnd: "2026-12-06",
    },
    prediction: null,
    ...overrides,
  };
}

function makeBackend(analyticsGet?: jest.Mock) {
  const statsGet = jest.fn(() => STATS);
  const coursesList = jest.fn(() => [
    { id: "c1", title: "我的数学" },
    { id: "c2", title: "我的英语" },
  ]);
  const backend = {
    stats: { get: statsGet },
    analytics: analyticsGet ? { get: analyticsGet } : undefined,
    courses: { list: coursesList },
  } as unknown as BackendServices;
  return { backend, statsGet, coursesList };
}

test("没有 analytics 的旧后端仍渲染原有统计页", async () => {
  const statsGet = jest.fn(() => STATS);
  const backend = { stats: { get: statsGet } } as unknown as BackendServices;

  await render(<StatsScreen backend={backend} />);
  await waitFor(() => expect(statsGet).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByTestId("stats-total-duration")).toHaveTextContent(
      "2:00:00",
    ),
  );
  expect(screen.getByTestId("stats-screen")).toBeOnTheScreen();
  expect(screen.queryByTestId("analytics-panel")).toBeNull();
  expect(screen.queryByTestId("analytics-loading")).toBeNull();
});

test("热力图显示 84 天、分档与无障碍数值，点日期进入当天历史", async () => {
  const analyticsGet = jest.fn(() => makeAnalytics());
  const { backend } = makeBackend(analyticsGet);
  const onOpenDate = jest.fn();

  await render(<StatsScreen backend={backend} onOpenDate={onOpenDate} />);
  await screen.findByTestId("analytics-heatmap");

  expect(screen.getAllByTestId(/^analytics-heatmap-day-/)).toHaveLength(84);
  const day = screen.getByTestId("analytics-heatmap-day-2026-12-01");
  expect(day.props.accessibilityLabel).toContain("2026年12月1日");
  expect(day.props.accessibilityLabel).toContain("10 分钟");
  expect(day.props.accessibilityLabel).toContain("600 秒");
  expect(day.props.accessibilityValue?.text).toBe("600 秒");

  const empty = screen.getByTestId("analytics-heatmap-day-2026-11-26");
  expect(empty.props.accessibilityLabel).toContain("无观看记录");

  const future = screen.getByTestId("analytics-heatmap-day-2026-12-03");
  expect(future.props.accessibilityLabel).toContain("未来日期");
  expect(future.props.accessibilityState?.disabled).toBe(true);

  await fireEvent.press(day);
  expect(onOpenDate).toHaveBeenCalledWith("2026-12-01");
  expect(
    screen.getByTestId("analytics-heatmap-selected"),
  ).toHaveTextContent(/2026年12月1日/);
});

test("可切换近 7/30 天与单门课，课程展示使用 courses.list() 的别名", async () => {
  const analyticsGet = jest.fn(
    (courseId: string | null, windowDays: 7 | 30) =>
      makeAnalytics({ courseId, windowDays }),
  );
  const { backend } = makeBackend(analyticsGet);

  await render(<StatsScreen backend={backend} />);
  await waitFor(() => expect(analyticsGet).toHaveBeenCalledWith(null, 7));
  await waitFor(() =>
    expect(
      within(screen.getByTestId("analytics-share-row-c1")).getByText(
        "我的数学",
      ),
    ).toBeOnTheScreen(),
  );
  expect(screen.queryByText("数学原名")).toBeNull();
  expect(screen.getByTestId("analytics-share-value-c1")).toHaveTextContent(
    "25%",
  );
  expect(screen.getByTestId("analytics-share-value-c2")).toHaveTextContent(
    "75%",
  );

  await fireEvent.press(screen.getByTestId("analytics-window-30"));
  await waitFor(() =>
    expect(analyticsGet).toHaveBeenLastCalledWith(null, 30),
  );

  await fireEvent.press(screen.getByTestId("analytics-scope-single"));
  await waitFor(() =>
    expect(analyticsGet).toHaveBeenLastCalledWith("c1", 30),
  );

  await fireEvent.press(screen.getByTestId("analytics-course-option-c2"));
  await waitFor(() =>
    expect(analyticsGet).toHaveBeenLastCalledWith("c2", 30),
  );
});

test("分析读取失败显示错误并可重试", async () => {
  let calls = 0;
  const analyticsGet = jest.fn(() => {
    calls += 1;
    if (calls === 1) throw new Error("读取失败模拟");
    return makeAnalytics();
  });
  const { backend } = makeBackend(analyticsGet);

  await render(<StatsScreen backend={backend} />);
  expect(await screen.findByTestId("analytics-error")).toBeOnTheScreen();
  expect(screen.getByText("读取失败模拟")).toBeOnTheScreen();
  expect(screen.queryByTestId("analytics-heatmap")).toBeNull();

  await fireEvent.press(screen.getByTestId("analytics-retry"));
  await waitFor(() => expect(analyticsGet).toHaveBeenCalledTimes(2));
  expect(await screen.findByTestId("analytics-heatmap")).toBeOnTheScreen();
});

test("完成率、计划对照、完成预测和落后预警按后端结果展示", async () => {
  const analyticsGet = jest.fn(() =>
    makeAnalytics({
      courseId: "c1",
      courseTitle: "数学原名",
      prediction: makePrediction(),
    }),
  );
  const { backend } = makeBackend(analyticsGet);
  const onAdjust = jest.fn();

  await render(<StatsScreen backend={backend} onAdjust={onAdjust} />);
  await screen.findByTestId("analytics-completion");

  expect(screen.getByTestId("analytics-completion-rate")).toHaveTextContent(
    "75%",
  );
  expect(screen.getByTestId("analytics-streak")).toHaveTextContent("4 天");
  expect(screen.getByText("待办 1")).toBeOnTheScreen();
  expect(screen.getByText("已跳过 1")).toBeOnTheScreen();
  expect(screen.getByText("已替代 1")).toBeOnTheScreen();

  expect(screen.getByTestId("analytics-planned-minutes")).toHaveTextContent(
    "120 分钟",
  );
  expect(screen.getByTestId("analytics-completed-minutes")).toHaveTextContent(
    "90 分钟",
  );
  expect(screen.getByTestId("analytics-watched-coverage")).toHaveTextContent(
    "2 小时",
  );
  expect(screen.getByTestId("analytics-remaining-minutes")).toHaveTextContent(
    "120 分钟",
  );
  expect(screen.getByTestId("analytics-due-this-week")).toHaveTextContent(
    /按当前排期计算/,
  );

  expect(
    screen.getByTestId("analytics-prediction-current-finish"),
  ).toHaveTextContent("2026年12月15日");
  expect(
    screen.getByTestId("analytics-prediction-estimated-end"),
  ).toHaveTextContent("2026年12月19日");
  expect(screen.getByTestId("analytics-prediction-basis")).toHaveTextContent(
    /5 个学习日/,
  );
  expect(screen.getByTestId("analytics-lag-warning")).toBeOnTheScreen();
  expect(screen.getByTestId("analytics-lag-days")).toHaveTextContent(
    "预计晚 4 天",
  );

  await fireEvent.press(screen.getByTestId("analytics-lag-preview"));
  expect(onAdjust).toHaveBeenCalledWith("c1");
  expect(screen.getByTestId("analytics-lag-edit-target")).toBeOnTheScreen();

  await fireEvent.press(screen.getByTestId("analytics-lag-keep"));
  expect(screen.queryByTestId("analytics-lag-warning")).toBeNull();
});

test("零总量显示空态，无法预测时显示具体原因", async () => {
  const base = makeAnalytics();
  const empty = makeAnalytics({
    heatmap: {
      ...base.heatmap,
      days: base.heatmap.days.map((day) => ({
        ...day,
        watchedSec: 0,
        level: 0,
      })),
    },
    trend: {
      ...base.trend,
      sumDailySec: 0,
      maxDaySec: 0,
      days: base.trend.days.map((day) => ({ ...day, watchedSec: 0 })),
    },
    watch: {
      ...base.watch,
      windowSec: 0,
      isEmpty: true,
      courses: base.watch.courses.map((course) => ({
        ...course,
        windowSec: 0,
        share: 0,
      })),
    },
    completion: {
      ...base.completion,
      doneCount: 0,
      pendingCount: 0,
      skippedCount: 0,
      supersededCount: 0,
      denominator: 0,
      completionRate: 0,
      hasStats: false,
      streakDays: 0,
    },
    prediction: {
      ...makePrediction(),
      status: "unavailable",
      reason: "INSUFFICIENT_STUDY_DAYS",
      message: "有效学习日不足 3 天，数据不足。",
      currentFinishDate: "2026-12-15",
      estimatedEndDate: null,
      estimatedAdditionalStudyDays: null,
      comparison: null,
    },
  });
  const analyticsGet = jest.fn(() => empty);
  const { backend } = makeBackend(analyticsGet);

  await render(<StatsScreen backend={backend} />);
  await screen.findByTestId("analytics-share-empty");

  expect(screen.getByText("近 7 天暂无观看记录")).toBeOnTheScreen();
  expect(screen.getByTestId("analytics-heatmap-empty")).toBeOnTheScreen();
  expect(screen.getByTestId("analytics-completion-rate")).toHaveTextContent(
    "0%",
  );
  expect(screen.getByTestId("analytics-completion-empty")).toHaveTextContent(
    "无可统计任务",
  );
  expect(screen.getByTestId("analytics-prediction-message")).toHaveTextContent(
    "有效学习日不足 3 天，数据不足。",
  );
  expect(screen.queryByTestId("analytics-lag-warning")).toBeNull();
});

test("全部课程视图不渲染完成预测，切换单门课后出现", async () => {
  const analyticsGet = jest.fn((courseId: string | null) =>
    makeAnalytics({
      courseId,
      prediction: courseId === null ? null : makePrediction(),
    }),
  );
  const { backend } = makeBackend(analyticsGet);

  await render(<StatsScreen backend={backend} />);
  await screen.findByTestId("analytics-prediction-hint");
  expect(screen.queryByTestId("analytics-prediction")).toBeNull();

  await fireEvent.press(screen.getByTestId("analytics-scope-single"));
  expect(await screen.findByTestId("analytics-prediction")).toBeOnTheScreen();
  expect(screen.queryByTestId("analytics-prediction-hint")).toBeNull();
  await waitFor(() =>
    expect(analyticsGet).toHaveBeenLastCalledWith("c1", 7),
  );
});
