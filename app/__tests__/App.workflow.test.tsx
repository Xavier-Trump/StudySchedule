import {
  render,
  screen,
  userEvent,
  waitFor,
} from "@testing-library/react-native";

import type { BackendServices } from "../../backend/src/index.ts";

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
import {
  TEST_TODAY,
  makeCatchUp,
  makeCourseDetail,
  makeCourseSummary,
  makeDayView,
  makePlanPreview,
  makeTask,
  makeWorkspace,
} from "../test/fixtures.ts";

test("完成任务时 App 会通过 hook 桥接丢弃未应用的计划预览", async () => {
  const task = makeTask("task-1");
  const activePlan = {
    id: "plan-a",
    version: 1,
    mode: "daily_episodes" as const,
    dailyEpisodes: 2,
    startDate: TEST_TODAY,
    finishDate: "2026-12-10",
    restWeekdays: [7],
    skipDates: [],
  };
  const course = makeCourseDetail("course-a", { activePlan });
  const day = {
    ...makeDayView(TEST_TODAY),
    tasks: [task],
    totals: {
      plannedMinutes: 10,
      completedMinutes: 0,
      remainingMinutes: 10,
      taskCount: 1,
      doneCount: 0,
    },
  };
  const preview = makePlanPreview({
    isReplan: true,
    basePlanVersion: 1,
    planVersion: 2,
  });
  const backend = {
    plans: {
      preview: jest.fn(async () => preview),
      apply: jest.fn(),
    },
    tasks: {
      complete: jest.fn(async () => undefined),
      catchUpOverdue: jest.fn(async () => makeCatchUp()),
    },
    day: {
      get: jest.fn(async (date: string) => makeDayView(date)),
    },
    courses: {
      get: jest.fn(async () => course),
      list: jest.fn(async () => [
        makeCourseSummary("course-a", { activePlan }),
      ]),
    },
  } as unknown as BackendServices;
  const workspace = makeWorkspace(backend, {
    courses: [makeCourseSummary("course-a", { activePlan })],
    course,
    day,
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
  expect(screen.getByText("移到队尾")).toBeOnTheScreen();
  await user.press(screen.getByTestId("plan-preview-button"));
  await waitFor(() => {
    expect(screen.getByTestId("replan-preview-summary")).toBeOnTheScreen();
  });

  await user.press(screen.getByTestId("task-complete-button"));
  await waitFor(() => {
    expect(backend.tasks.complete).toHaveBeenCalledWith(
      "task-1",
      1,
    );
    expect(screen.queryByTestId("replan-preview-summary")).toBeNull();
  });
});
