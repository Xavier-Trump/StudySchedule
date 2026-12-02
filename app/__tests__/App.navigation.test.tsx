import {
  render,
  screen,
  userEvent,
  waitFor,
} from "@testing-library/react-native";

import type {
  BackendServices,
  StatsSummaryDTO,
} from "../../backend/src/index.ts";

const mockUseWorkspace = jest.fn();

jest.mock("../hooks/useWorkspace.ts", () => {
  const actual = jest.requireActual("../hooks/useWorkspace.ts");
  return {
    ...actual,
    useWorkspace: (...args: unknown[]) => mockUseWorkspace(...args),
  };
});

jest.mock("../components/CourseActions.tsx", () => () => null);
jest.mock("../components/CoursePager.tsx", () => () => null);
jest.mock("../components/FavoriteImporter.tsx", () => () => null);
jest.mock("../components/HistoryCalendar.tsx", () => () => null);
jest.mock("../components/HiddenCourses.tsx", () => () => null);
jest.mock("../components/ScheduleWorkbench.tsx", () => () => null);

import App from "../App.tsx";
import { makeCatchUp, makeDayView, makeWorkspace } from "../test/fixtures.ts";

const STATS: StatsSummaryDTO = {
  today: "2026-12-02",
  weekStart: "2026-11-30",
  weekEnd: "2026-12-06",
  monthStart: "2026-12-01",
  monthEnd: "2026-12-31",
  totalDurationSec: 3661,
  weekDurationSec: 60,
  monthDurationSec: 120,
  courses: [],
};

test("底部四页切换正确，统计页重新进入会重新读取", async () => {
  const statsGet = jest.fn(() => STATS);
  const backend = {
    stats: { get: statsGet },
  } as unknown as BackendServices;
  const workspace = makeWorkspace(backend, {
    day: makeDayView(),
    catchUp: makeCatchUp(),
  });
  mockUseWorkspace.mockReturnValue({
    bootAttempt: 0,
    boot: { kind: "ready", workspace },
    workspace,
    dailyEpisodesText: "2",
    setDailyEpisodesText: jest.fn(),
    retry: jest.fn(),
    readWorkspace: jest.fn(),
    updateWorkspace: jest.fn(),
    refreshWorkspace: jest.fn(async () => workspace),
  });
  const user = userEvent.setup();

  await render(<App />);
  expect(screen.getByText("今日学习")).toBeOnTheScreen();

  await user.press(screen.getByTestId("screen-courses-tab"));
  expect(screen.getByText("课程库")).toBeOnTheScreen();
  expect(screen.getByTestId("course-library")).toBeOnTheScreen();

  await user.press(screen.getByTestId("screen-calendar-tab"));
  expect(screen.getByText("学习日历")).toBeOnTheScreen();

  await user.press(screen.getByTestId("screen-stats-tab"));
  expect(screen.getByText("学习统计")).toBeOnTheScreen();
  await waitFor(() => {
    expect(statsGet).toHaveBeenCalledTimes(1);
  });
  expect(screen.getByTestId("stats-screen")).toBeOnTheScreen();

  await user.press(screen.getByTestId("screen-study-tab"));
  expect(screen.queryByTestId("stats-screen")).toBeNull();

  await user.press(screen.getByTestId("screen-stats-tab"));
  await waitFor(() => {
    expect(statsGet).toHaveBeenCalledTimes(2);
  });
});
