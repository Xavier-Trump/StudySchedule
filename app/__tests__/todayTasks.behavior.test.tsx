import {
  act,
  renderHook,
  waitFor,
} from "@testing-library/react-native";
import { useState } from "react";

import type {
  BackendServices,
  CourseDetailDTO,
  DayView,
  SequenceGapDTO,
} from "../../backend/src/index.ts";
import {
  useTodayTasks,
  type UseTodayTasksResult,
} from "../hooks/useTodayTasks.ts";
import type { Workspace } from "../hooks/useWorkspace.ts";
import {
  TEST_TODAY,
  makeCatchUp,
  makeCourseDetail,
  makeCourseSummary,
  makeDayView,
  makeTask,
  makeWorkspace,
} from "../test/fixtures.ts";

interface TodayBackendOptions {
  catchUp?: ReturnType<typeof makeCatchUp>;
  day?: DayView;
  dayError?: Error;
  completeError?: Error;
  deferError?: Error;
  restoreError?: Error;
}

function todayBackend(options: TodayBackendOptions = {}) {
  const complete = jest.fn(async () => {
    if (options.completeError) throw options.completeError;
    return makeTask("task-a", { status: "done" });
  });
  const defer = jest.fn(async () => {
    if (options.deferError) throw options.deferError;
    return makeTask("task-a");
  });
  const catchUpOverdue = jest.fn(async () =>
    options.catchUp ?? makeCatchUp(),
  );
  const restoreSequenceGap = jest.fn(
    async (_taskId: string, _taskVersion: number) => {
      if (options.restoreError) throw options.restoreError;
      return makeTask("task-gap");
    },
  );
  const getDay = jest.fn(async (date: string) => {
    if (options.dayError) throw options.dayError;
    return options.day ?? makeDayView(date);
  });
  const getCourse = jest.fn(async (courseId: string) =>
    makeCourseDetail(courseId),
  );
  const listCourses = jest.fn(async () => [
    makeCourseSummary("course-a"),
  ]);
  const backend = {
    tasks: {
      complete,
      defer,
      catchUpOverdue,
      restoreSequenceGap,
    },
    day: { get: getDay },
    courses: { get: getCourse, list: listCourses },
  } as unknown as BackendServices;

  return {
    backend,
    complete,
    defer,
    catchUpOverdue,
    restoreSequenceGap,
    getDay,
    getCourse,
    listCourses,
  };
}

interface HarnessOptions {
  backend: BackendServices;
  initialWorkspace?: Workspace;
  refreshWorkspace?: jest.Mock<Promise<Workspace>, [string?, string?]>;
  resetPlanFlow?: () => void;
  invalidateUnappliedPreview?: () => void;
}

function useHarness({
  backend,
  initialWorkspace,
  refreshWorkspace,
  resetPlanFlow = () => undefined,
  invalidateUnappliedPreview = () => undefined,
}: HarnessOptions) {
  const [workspace, setWorkspace] = useState(
    () =>
      initialWorkspace ??
      makeWorkspace(backend, {
        courses: [makeCourseSummary("course-a")],
        course: makeCourseDetail("course-a"),
        day: makeDayView(TEST_TODAY),
      }),
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const refresh =
    refreshWorkspace ??
    jest.fn(async () => workspace);
  const tasks = useTodayTasks({
    workspace,
    busyKey,
    setBusyKey,
    updateWorkspace: (patch) => {
      setWorkspace((current) => ({ ...current, ...patch }));
    },
    refreshWorkspace: refresh,
    resetPlanFlow,
    invalidateUnappliedPreview,
  });

  return {
    tasks,
    workspace,
    setWorkspace,
    busyKey,
    refreshWorkspace: refresh,
  };
}

function restoreGap(): SequenceGapDTO {
  return {
    code: "OUT_OF_ORDER",
    courseId: "course-a",
    planId: "plan-a",
    earlierEpisodeId: "episode-1",
    earlierEpisodeIndex: 1,
    earlierEpisodeTitle: "第一集",
    earliestPendingEpisodeIndex: 2,
    earliestPendingScheduledDate: TEST_TODAY,
    message: "第一集未完成",
    repair: {
      kind: "restore_task",
      taskId: "task-gap",
      taskVersion: 1,
    },
  };
}

test("完成任务后使用 catchUp.today 刷新当天、课程与列表", async () => {
  const task = makeTask("task-a");
  const { backend, ...spies } = todayBackend({
    catchUp: makeCatchUp({
      today: "2026-12-03",
      movedTaskCount: 1,
    }),
    day: makeDayView("2026-12-03"),
  });
  const resetPlanFlow = jest.fn();
  const invalidateUnappliedPreview = jest.fn();

  const { result } = await renderHook(() =>
    useHarness({
      backend,
      resetPlanFlow,
      invalidateUnappliedPreview,
    }),
  );

  await act(async () => {
    await result.current.tasks.updateTask(task, "complete");
  });

  expect(spies.complete).toHaveBeenCalledWith("task-a", 1);
  expect(spies.catchUpOverdue).toHaveBeenCalledTimes(1);
  expect(spies.getDay).toHaveBeenCalledWith("2026-12-03");
  expect(spies.getCourse).toHaveBeenCalledWith("course-a");
  expect(spies.listCourses).toHaveBeenCalledTimes(1);
  expect(spies.complete.mock.invocationCallOrder[0]).toBeLessThan(
    spies.catchUpOverdue.mock.invocationCallOrder[0],
  );
  expect(resetPlanFlow).toHaveBeenCalledTimes(1);
  expect(invalidateUnappliedPreview).toHaveBeenCalledTimes(1);
  expect(result.current.workspace.day.date).toBe("2026-12-03");
  expect(result.current.workspace.catchUp?.today).toBe("2026-12-03");
  expect(result.current.tasks.workbenchRefreshToken).toBe(1);
  expect(result.current.busyKey).toBeNull();
  expect(result.current.tasks.todayError).toBeNull();
});

test("跳过任务仍执行队列顺延；当天刷新失败时保留已保存提示", async () => {
  const task = makeTask("task-a");
  const dayError = new Error("day unavailable");
  const { backend, ...spies } = todayBackend({
    catchUp: makeCatchUp({ today: "2026-12-03" }),
    dayError,
  });

  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.tasks.updateTask(task, "defer");
  });

  expect(spies.defer).toHaveBeenCalledWith("task-a", 1);
  expect(spies.complete).not.toHaveBeenCalled();
  expect(spies.getDay).toHaveBeenCalledWith("2026-12-03");
  expect(result.current.tasks.todayError?.code).toBe("Error");
  expect(result.current.tasks.todayError?.message).toContain(
    "任务已保存，但刷新今日任务失败：day unavailable",
  );
  expect(result.current.tasks.workbenchRefreshToken).toBe(1);
  expect(result.current.busyKey).toBeNull();
});

test("顺序恢复成功后刷新工作区、递增看板令牌并显示提示", async () => {
  const { backend, ...spies } = todayBackend();
  const currentWorkspace = makeWorkspace(backend, {
    courses: [makeCourseSummary("course-a")],
    course: makeCourseDetail("course-a"),
  });
  const refreshWorkspace = jest.fn(
    async (_preferredCourseId?: string, _today?: string) =>
      currentWorkspace,
  );

  const { result } = await renderHook(() =>
    useHarness({
      backend,
      initialWorkspace: currentWorkspace,
      refreshWorkspace,
    }),
  );

  await act(async () => {
    await result.current.tasks.restoreSequenceGap(restoreGap());
  });

  expect(spies.restoreSequenceGap).toHaveBeenCalledWith(
    "task-gap",
    1,
  );
  expect(refreshWorkspace).toHaveBeenCalledTimes(1);
  expect(result.current.tasks.sequenceNotice).toBe(
    "第 1 集已排到待办队列最前面。",
  );
  expect(result.current.tasks.sequenceError).toBeNull();
  expect(result.current.tasks.workbenchRefreshToken).toBe(1);
  expect(result.current.busyKey).toBeNull();
});

test("顺序恢复失败不会误报成功，切课后清理提示", async () => {
  const { backend } = todayBackend({
    restoreError: new Error("restore failed"),
  });
  const refreshWorkspace = jest.fn();
  const { result } = await renderHook(() =>
    useHarness({
      backend,
      refreshWorkspace,
    }),
  );

  await act(async () => {
    await result.current.tasks.restoreSequenceGap(restoreGap());
  });

  expect(refreshWorkspace).not.toHaveBeenCalled();
  expect(result.current.tasks.sequenceNotice).toBeNull();
  expect(result.current.tasks.sequenceError).toEqual({
    code: "Error",
    message: "restore failed",
  });
  expect(result.current.busyKey).toBeNull();

  await act(async () => {
    const nextCourse: CourseDetailDTO = makeCourseDetail("course-b");
    result.current.setWorkspace((current) => ({
      ...current,
      course: nextCourse,
    }));
  });

  await waitFor(() => {
    expect(result.current.tasks.sequenceError).toBeNull();
    expect(result.current.tasks.sequenceNotice).toBeNull();
  });
});

test("catchUpAndRefresh 使用后端 today 刷新，并暴露统一入口", async () => {
  const catchUp = makeCatchUp({
    today: "2026-12-04",
    movedTaskCount: 2,
  });
  const { backend, catchUpOverdue } = todayBackend({ catchUp });
  const currentWorkspace = makeWorkspace(backend, {
    courses: [makeCourseSummary("course-a")],
    course: makeCourseDetail("course-a"),
  });
  const refreshWorkspace = jest.fn(
    async (_preferredCourseId?: string, _today?: string) =>
      currentWorkspace,
  );
  const resetPlanFlow = jest.fn();
  const { result } = await renderHook(() =>
    useHarness({
      backend,
      initialWorkspace: currentWorkspace,
      refreshWorkspace,
      resetPlanFlow,
    }),
  );

  let returned!: Awaited<
    ReturnType<UseTodayTasksResult["handleCatchUpRequired"]>
  >;
  await act(async () => {
    returned = await result.current.tasks.handleCatchUpRequired();
  });

  expect(catchUpOverdue).toHaveBeenCalledTimes(1);
  expect(refreshWorkspace).toHaveBeenCalledWith(
    undefined,
    "2026-12-04",
  );
  expect(returned).toEqual(catchUp);
  expect(resetPlanFlow).toHaveBeenCalledTimes(1);
  expect(result.current.tasks.workbenchRefreshToken).toBe(1);
  expect(result.current.busyKey).toBeNull();
});
