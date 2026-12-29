import {
  act,
  renderHook,
  waitFor,
} from "@testing-library/react-native";
import { useState } from "react";
import { Alert, AppState } from "react-native";

import type {
  BackendServices,
  CourseDetailDTO,
  DayView,
  SequenceGapDTO,
} from "../../backend/src/index.ts";
import type { UndoReceipt } from "../../backend/src/services/tasks.ts";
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
  undoReceipt?: UndoReceipt;
  undoError?: Error;
}

function todayBackend(options: TodayBackendOptions = {}) {
  const complete = jest.fn(async () => {
    if (options.completeError) throw options.completeError;
    const completed = makeTask("task-a", { status: "done" });
    return options.undoReceipt
      ? { ...completed, undo: options.undoReceipt }
      : completed;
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
  const undoCompletion = jest.fn(async (_receipt: UndoReceipt) => {
    if (options.undoError) throw options.undoError;
  });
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
      undoCompletion,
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
    undoCompletion,
    getDay,
    getCourse,
    listCourses,
  };
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function flushPromises() {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
}

function makeUndoReceipt(
  overrides: Partial<UndoReceipt> = {},
): UndoReceipt {
  return {
    taskId: "task-a",
    taskVersion: 2,
    recordId: "wr_task_task-a",
    recordVersion: 1,
    date: TEST_TODAY,
    ...overrides,
  };
}

function mockConfirmAlert() {
  return jest
    .spyOn(Alert, "alert")
    .mockImplementation((_title, _message, buttons) => {
      buttons
        ?.find((button) => button.style === "destructive")
        ?.onPress?.();
    });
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

test("新完成显示 8 秒撤销入口，超时后自动关闭", async () => {
  jest.useFakeTimers();
  const receipt = makeUndoReceipt();
  const { backend } = todayBackend({ undoReceipt: receipt });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-a"),
      "complete",
    );
  });

  expect(result.current.tasks.undoLabel).toBe(
    "《课程 A》第 1 集已完成",
  );

  await act(async () => {
    jest.advanceTimersByTime(7999);
  });
  expect(result.current.tasks.undoLabel).toBe(
    "《课程 A》第 1 集已完成",
  );

  await act(async () => {
    jest.advanceTimersByTime(1);
  });
  expect(result.current.tasks.undoLabel).toBeNull();
});

test("仅最近一次新建完成可撤销，重复完成或下一次任务写入后关闭入口", async () => {
  const receiptA = makeUndoReceipt();
  const receiptB = makeUndoReceipt({
    taskId: "task-b",
    taskVersion: 3,
    recordId: "wr_task_task-b",
  });
  const { backend, ...spies } = todayBackend();
  spies.complete.mockResolvedValueOnce({
    ...makeTask("task-a", { status: "done" }),
    undo: receiptA,
  });
  spies.complete.mockResolvedValueOnce({
    ...makeTask("task-b", {
      status: "done",
      courseTitle: "课程 B",
      episodeIndex: 2,
    }),
    undo: receiptB,
  });
  const taskB = makeTask("task-b", {
    courseTitle: "课程 B",
    episodeIndex: 2,
  });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-a"),
      "complete",
    );
  });
  expect(result.current.tasks.undoLabel).toBe(
    "《课程 A》第 1 集已完成",
  );

  await act(async () => {
    await result.current.tasks.updateTask(
      taskB,
      "complete",
    );
  });
  expect(result.current.tasks.undoLabel).toBe(
    "《课程 B》第 2 集已完成",
  );

  spies.complete.mockResolvedValueOnce(
    { ...taskB, status: "done" },
  );
  await act(async () => {
    await result.current.tasks.updateTask(taskB, "complete");
  });
  expect(result.current.tasks.undoLabel).toBeNull();

  spies.complete.mockResolvedValueOnce({
    ...makeTask("task-a", { status: "done" }),
    undo: receiptA,
  });
  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-a"),
      "complete",
    );
  });
  expect(result.current.tasks.undoLabel).toBe(
    "《课程 A》第 1 集已完成",
  );

  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-c"),
      "defer",
    );
  });
  expect(result.current.tasks.undoLabel).toBeNull();
  expect(spies.undoCompletion).not.toHaveBeenCalled();
});

test("确认框打开后不因倒计时消失；确认后按凭据撤销且不重复写入", async () => {
  jest.useFakeTimers();
  const receipt = makeUndoReceipt();
  const { backend, ...spies } = todayBackend({
    undoReceipt: receipt,
  });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-a"),
      "complete",
    );
  });

  const alert = jest
    .spyOn(Alert, "alert")
    .mockImplementation(() => undefined);
  await act(async () => {
    result.current.tasks.confirmUndo();
  });

  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][1]).toContain("《课程 A》第 1 集");

  await act(async () => {
    jest.advanceTimersByTime(20000);
    await flushPromises();
  });
  expect(result.current.tasks.undoLabel).toBe(
    "《课程 A》第 1 集已完成",
  );

  const undoButton = alert.mock.calls[0][2]?.find(
    (button) => button.style === "destructive",
  );
  expect(undoButton?.text).toBe("撤销");
  await act(async () => {
    undoButton?.onPress?.();
    await flushPromises();
  });

  expect(spies.undoCompletion).toHaveBeenCalledTimes(1);
  expect(spies.undoCompletion).toHaveBeenCalledWith(receipt);
  expect(result.current.tasks.undoLabel).toBeNull();
  expect(result.current.tasks.todayError).toBeNull();
  expect(result.current.busyKey).toBeNull();
  expect(spies.complete).toHaveBeenCalledTimes(1);
  expect(spies.catchUpOverdue).toHaveBeenCalledTimes(1);
  expect(spies.getDay).toHaveBeenCalledTimes(2);
  expect(spies.getDay).toHaveBeenLastCalledWith(TEST_TODAY);
  expect(spies.getCourse).toHaveBeenCalledTimes(2);
  expect(spies.listCourses).toHaveBeenCalledTimes(2);
  expect(result.current.tasks.workbenchRefreshToken).toBe(2);

  await act(async () => {
    undoButton?.onPress?.();
    await flushPromises();
  });
  expect(spies.undoCompletion).toHaveBeenCalledTimes(1);
});

test("确认后凭据失效时关闭入口、提示失败并引导查看日历", async () => {
  const receipt = makeUndoReceipt();
  const { backend, ...spies } = todayBackend({
    undoReceipt: receipt,
    undoError: new Error("任务已被更新，请刷新后重试"),
  });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-a"),
      "complete",
    );
  });
  expect(result.current.tasks.undoLabel).not.toBeNull();

  const alert = mockConfirmAlert();
  await act(async () => {
    result.current.tasks.confirmUndo();
    await flushPromises();
  });

  expect(alert).toHaveBeenCalledTimes(1);
  expect(spies.undoCompletion).toHaveBeenCalledWith(receipt);
  expect(result.current.tasks.undoLabel).toBeNull();
  expect(result.current.tasks.todayError?.message).toContain(
    "无法撤销",
  );
  expect(result.current.tasks.todayError?.message).toContain(
    "学习日历",
  );
  expect(spies.getDay).toHaveBeenCalledTimes(1);
  expect(result.current.busyKey).toBeNull();
});

test("切换课程、跨日、退后台或手动关闭都会清除撤销入口", async () => {
  const receipt = makeUndoReceipt();
  const { backend } = todayBackend({ undoReceipt: receipt });
  const { result } = await renderHook(() => useHarness({ backend }));
  const appStateCalls = (AppState.addEventListener as jest.Mock).mock
    .calls;
  const changeHandler = [...appStateCalls]
    .reverse()
    .find(([event]) => event === "change")?.[1] as
    | ((state: string) => void)
    | undefined;
  expect(changeHandler).toBeDefined();

  async function completeAgain() {
    await act(async () => {
      await result.current.tasks.updateTask(
        makeTask("task-a"),
        "complete",
      );
    });
    expect(result.current.tasks.undoLabel).not.toBeNull();
  }

  await completeAgain();
  await act(async () => {
    changeHandler?.("active");
  });
  expect(result.current.tasks.undoLabel).not.toBeNull();
  await act(async () => {
    changeHandler?.("background");
  });
  expect(result.current.tasks.undoLabel).toBeNull();

  await completeAgain();
  await act(async () => {
    result.current.setWorkspace((current) => ({
      ...current,
      day: makeDayView("2026-12-03"),
    }));
  });
  await waitFor(() => {
    expect(result.current.tasks.undoLabel).toBeNull();
  });

  await completeAgain();
  await act(async () => {
    result.current.setWorkspace((current) => ({
      ...current,
      course: makeCourseDetail("course-b"),
    }));
  });
  await waitFor(() => {
    expect(result.current.tasks.undoLabel).toBeNull();
  });

  await completeAgain();
  await act(async () => {
    result.current.tasks.dismissUndo();
  });
  expect(result.current.tasks.undoLabel).toBeNull();
});

test("完成写入成功但读取失败时保留撤销入口，重试只读且不重复写入", async () => {
  const receipt = makeUndoReceipt();
  const { backend, ...spies } = todayBackend({
    undoReceipt: receipt,
  });
  spies.getDay.mockRejectedValueOnce(new Error("day unavailable"));
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-a"),
      "complete",
    );
  });

  expect(result.current.tasks.todayError?.message).toContain(
    "任务已保存，但刷新今日任务失败：day unavailable",
  );
  expect(result.current.tasks.undoLabel).toBe(
    "《课程 A》第 1 集已完成",
  );
  expect(result.current.tasks.undoLabel).not.toBeNull();

  await act(async () => {
    await result.current.tasks.retryRead();
  });

  expect(spies.complete).toHaveBeenCalledTimes(1);
  expect(spies.catchUpOverdue).toHaveBeenCalledTimes(1);
  expect(spies.undoCompletion).not.toHaveBeenCalled();
  expect(spies.getDay).toHaveBeenCalledTimes(2);
  expect(spies.getDay).toHaveBeenLastCalledWith(TEST_TODAY);
  expect(spies.getCourse).toHaveBeenCalledTimes(2);
  expect(spies.listCourses).toHaveBeenCalledTimes(2);
  expect(result.current.tasks.todayError).toBeNull();
  expect(result.current.tasks.undoLabel).not.toBeNull();
  expect(result.current.busyKey).toBeNull();
  expect(result.current.tasks.workbenchRefreshToken).toBe(2);
});

test("撤销写入成功但刷新失败时提示已保存，并允许只读重试", async () => {
  const receipt = makeUndoReceipt();
  const { backend, ...spies } = todayBackend({
    undoReceipt: receipt,
  });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.tasks.updateTask(
      makeTask("task-a"),
      "complete",
    );
  });

  spies.getDay.mockRejectedValueOnce(new Error("undo read failed"));
  mockConfirmAlert();
  await act(async () => {
    result.current.tasks.confirmUndo();
    await flushPromises();
  });

  expect(spies.undoCompletion).toHaveBeenCalledTimes(1);
  expect(result.current.tasks.undoLabel).toBeNull();
  expect(result.current.tasks.todayError?.message).toContain(
    "撤销已保存，但刷新失败：刷新今日任务失败：undo read failed",
  );

  await act(async () => {
    await result.current.tasks.retryRead();
  });

  expect(spies.complete).toHaveBeenCalledTimes(1);
  expect(spies.catchUpOverdue).toHaveBeenCalledTimes(1);
  expect(spies.undoCompletion).toHaveBeenCalledTimes(1);
  expect(spies.getDay).toHaveBeenCalledTimes(3);
  expect(spies.getCourse).toHaveBeenCalledTimes(3);
  expect(spies.listCourses).toHaveBeenCalledTimes(3);
  expect(result.current.tasks.todayError).toBeNull();
  expect(result.current.busyKey).toBeNull();
});
