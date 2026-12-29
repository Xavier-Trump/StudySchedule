import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";

import type {
  ActivePlanSummaryDTO,
  BackendServices,
  DayView,
} from "../../backend/src/index.ts";
import TodayOverview from "../components/TodayOverview.tsx";
import {
  TEST_TODAY,
  makeCourseDetail,
  makeCourseSummary,
  makeDayView,
  makeTask,
  makeWorkspace,
} from "../test/fixtures.ts";

const backend = {} as BackendServices;
const ACTIVE_PLAN = { id: "plan-next" } as ActivePlanSummaryDTO;

function workspaceWithDay(
  courses: ReturnType<typeof makeCourseSummary>[],
  day: DayView,
) {
  return makeWorkspace(backend, {
    courses,
    course: courses[0] ? makeCourseDetail(courses[0].id) : null,
    day,
  });
}

test("按课程顺序汇总同一日视图，跳过单独计数并支持点击和折叠", async () => {
  const courses = [
    makeCourseSummary("a", { title: "课程 A" }),
    makeCourseSummary("b", { title: "课程 B" }),
  ];
  const day = {
    ...makeDayView(TEST_TODAY),
    tasks: [
      makeTask("b-pending", {
        courseId: "b",
        courseTitle: "课程 B",
        plannedMinutes: 20,
      }),
      makeTask("a-done", {
        courseId: "a",
        courseTitle: "课程 A",
        status: "done",
        plannedMinutes: 10,
      }),
      makeTask("a-pending-1", {
        courseId: "a",
        plannedMinutes: 20,
      }),
      makeTask("a-pending-2", {
        courseId: "a",
        plannedMinutes: 30,
      }),
      makeTask("b-skipped", {
        courseId: "b",
        courseTitle: "课程 B",
        status: "skipped",
        plannedMinutes: 15,
      }),
      makeTask("ignored-superseded", {
        courseId: "b",
        status: "superseded" as never,
        plannedMinutes: 999,
      }),
    ],
    warnings: [
      {
        code: "GLOBAL_DAILY_OVERLOAD" as const,
        message: "该日全库计划 70 分钟，超过提醒阈值 60 分钟",
      },
    ],
  };
  const onSelect = jest.fn();
  const view = await render(
    <TodayOverview
      busy={false}
      onSelect={onSelect}
      workspace={workspaceWithDay(courses, day)}
    />,
  );

  expect(screen.getByText("今日全部")).toBeOnTheScreen();
  expect(screen.getByTestId("overview-total-progress")).toHaveTextContent(
    "完成 1/4",
  );
  expect(screen.getByText("待办 3 项")).toBeOnTheScreen();
  expect(screen.getByText("预计剩余 70 分钟")).toBeOnTheScreen();
  expect(screen.getByText("已跳过 1 项")).toBeOnTheScreen();
  expect(screen.getByTestId("overview-global-warning")).toHaveTextContent(
    /该日全库计划 70 分钟/,
  );

  const groups = screen.getAllByTestId(/^today-overview-course-/);
  expect(groups.map((group) => group.props.testID)).toEqual([
    "today-overview-course-a",
    "today-overview-course-b",
  ]);
  const groupA = within(screen.getByTestId("today-overview-course-a"));
  const groupB = within(screen.getByTestId("today-overview-course-b"));
  expect(groupA.getByText(/完成 1\/3/)).toBeOnTheScreen();
  expect(groupA.getByText(/预计剩余 50 分钟/)).toBeOnTheScreen();
  expect(groupB.getByText(/完成 0\/1/)).toBeOnTheScreen();
  expect(groupB.getByText(/已跳过 1 项/)).toBeOnTheScreen();

  await fireEvent.press(screen.getByTestId("today-overview-course-b"));
  expect(onSelect).toHaveBeenCalledWith("b");

  await fireEvent.press(screen.getByTestId("today-overview-toggle"));
  expect(screen.queryByTestId("today-overview-content")).toBeNull();
  expect(screen.getByTestId("overview-total-progress")).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId("today-overview-toggle"));
  expect(screen.getByTestId("today-overview-content")).toBeOnTheScreen();

  await view.rerender(
    <TodayOverview
      busy
      onSelect={onSelect}
      workspace={workspaceWithDay(courses, day)}
    />,
  );
  await fireEvent.press(screen.getByTestId("today-overview-course-a"));
  expect(onSelect).toHaveBeenCalledTimes(1);
});

test("受阻待办保留在待办与剩余分钟中，并显示原因和受阻分钟", async () => {
  const courses = [makeCourseSummary("a", { title: "课程 A" })];
  const day = {
    ...makeDayView(TEST_TODAY),
    tasks: [
      makeTask("normal", {
        courseId: "a",
        plannedMinutes: 20,
      }),
      makeTask("blocked-1", {
        courseId: "a",
        plannedMinutes: 15,
        blockedReason: "EPISODE_UNAVAILABLE",
      }),
      makeTask("blocked-2", {
        courseId: "a",
        plannedMinutes: 10,
        blockedReason: "EPISODE_EXCLUDED",
      }),
      makeTask("blocked-3", {
        courseId: "a",
        plannedMinutes: 5,
        blockedReason: "DURATION_CHANGED",
      }),
    ],
  };

  await render(
    <TodayOverview
      busy={false}
      onSelect={jest.fn()}
      workspace={workspaceWithDay(courses, day)}
    />,
  );

  const group = within(screen.getByTestId("today-overview-course-a"));
  expect(group.getByText(/待办 4 项/)).toBeOnTheScreen();
  expect(group.getByText(/预计剩余 50 分钟/)).toBeOnTheScreen();
  expect(group.getByText(/受阻 3 项 · 30 分钟/)).toBeOnTheScreen();
  expect(group.getByText(/视频不可用/)).toBeOnTheScreen();
  expect(group.getByText(/该集已从计划排除/)).toBeOnTheScreen();
  expect(group.getByText(/视频时长发生变化/)).toBeOnTheScreen();
});

test("区分全部完成、无任务与下一待办日期，并保持课程顺序", async () => {
  const courses = [
    makeCourseSummary("a", { title: "已完成课程" }),
    makeCourseSummary("b", {
      title: "下一学习日课程",
      activePlan: ACTIVE_PLAN,
    }),
    makeCourseSummary("c", { title: "未排期课程" }),
  ];
  const day = {
    ...makeDayView(TEST_TODAY),
    tasks: [
      makeTask("done-1", {
        courseId: "a",
        status: "done",
        plannedMinutes: 20,
      }),
      makeTask("done-2", {
        courseId: "a",
        status: "done",
        plannedMinutes: 30,
      }),
    ],
    nextPendingDate: "2026-12-08",
  };

  await render(
    <TodayOverview
      busy={false}
      onSelect={jest.fn()}
      workspace={workspaceWithDay(courses, day)}
    />,
  );

  expect(screen.getAllByTestId(/^today-overview-course-/)).toHaveLength(2);
  expect(screen.queryByTestId("today-overview-course-c")).toBeNull();
  expect(
    within(screen.getByTestId("today-overview-course-a")).getByText(
      "今日已全部完成",
    ),
  ).toBeOnTheScreen();
  expect(
    within(screen.getByTestId("today-overview-course-b")).getByText(
      "下一个有待办日期：2026-12-08",
    ),
  ).toBeOnTheScreen();
  expect(screen.getByTestId("overview-total-progress")).toHaveTextContent(
    "完成 2/2",
  );
});

test("空日显示下一待办日期或无任务状态", async () => {
  const courses = [makeCourseSummary("a")];
  const withNext = {
    ...makeDayView(TEST_TODAY),
    nextPendingDate: "2026-12-09",
  };
  const view = await render(
    <TodayOverview
      busy={false}
      onSelect={jest.fn()}
      workspace={workspaceWithDay(courses, withNext)}
    />,
  );

  expect(screen.getByTestId("overview-empty")).toHaveTextContent(
    /下一个有待办日期：2026-12-09/,
  );

  await view.rerender(
    <TodayOverview
      busy={false}
      onSelect={jest.fn()}
      workspace={workspaceWithDay(courses, makeDayView(TEST_TODAY))}
    />,
  );
  await waitFor(() => {
    expect(screen.getByTestId("overview-empty")).toHaveTextContent(
      /今日无任务/,
    );
  });
});
