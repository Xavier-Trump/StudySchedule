import {
  act,
  renderHook,
  waitFor,
} from "@testing-library/react-native";
import { useState } from "react";

import type {
  BackendServices,
  DayView,
  PlanApplyDTO,
  PlanPreviewDTO,
} from "../../backend/src/index.ts";
import {
  usePlanEditor,
  type UsePlanEditorOptions,
} from "../hooks/usePlanEditor.ts";
import {
  makeCourseDetail,
  makeCourseSummary,
  makeDayView,
  makePlanApply,
  makePlanPreview,
  makeWorkspace,
} from "../test/fixtures.ts";

interface PlanBackendOptions {
  preview?: PlanPreviewDTO;
  applyResult?: PlanApplyDTO;
  day?: DayView;
  previewError?: Error;
  applyError?: Error;
  dayError?: Error;
}

function planBackend(options: PlanBackendOptions = {}) {
  const preview = jest.fn(async () => {
    if (options.previewError) throw options.previewError;
    return options.preview ?? makePlanPreview();
  });
  const apply = jest.fn(async () => {
    if (options.applyError) throw options.applyError;
    return options.applyResult ?? makePlanApply();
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
    plans: { preview, apply },
    day: { get: getDay },
    courses: { get: getCourse, list: listCourses },
  } as unknown as BackendServices;

  return {
    backend,
    preview,
    apply,
    getDay,
    getCourse,
    listCourses,
  };
}

interface HarnessOptions {
  backend: BackendServices;
  initialText?: string;
  onTodayError?: (error: unknown) => void;
  onUpdateWorkspace?: (patch: unknown) => void;
}

function useHarness({
  backend,
  initialText = "2",
  onTodayError = () => undefined,
  onUpdateWorkspace = () => undefined,
}: HarnessOptions) {
  const [workspace, setWorkspace] = useState(() =>
    makeWorkspace(backend, {
      courses: [makeCourseSummary("course-a")],
      course: makeCourseDetail("course-a"),
    }),
  );
  const [dailyEpisodesText, setDailyEpisodesText] =
    useState(initialText);
  const [busyKey, setBusyKey] =
    useState<UsePlanEditorOptions["busyKey"]>(null);
  const [todayError, setTodayErrorState] = useState<unknown>(null);

  const editor = usePlanEditor({
    workspace,
    dailyEpisodesText,
    setDailyEpisodesText,
    busyKey,
    setBusyKey,
    setTodayError: (error) => {
      setTodayErrorState(error);
      onTodayError(error);
    },
    updateWorkspace: (patch) => {
      onUpdateWorkspace(patch);
      setWorkspace((current) => ({ ...current, ...patch }));
    },
  });

  return {
    editor,
    dailyEpisodesText,
    setDailyEpisodesText,
    busyKey,
    todayError,
    setWorkspace,
  };
}

test("非法集数在本地报错且不请求计划预览", async () => {
  const { backend, preview } = planBackend();
  const { result } = await renderHook(() =>
    useHarness({ backend, initialText: "0" }),
  );

  await act(async () => {
    await result.current.editor.previewPlan();
  });

  expect(preview).not.toHaveBeenCalled();
  expect(result.current.editor.planError).toEqual({
    code: "VALIDATION_FAILED",
    message: "每天集数必须是 1–10 的整数。",
  });
});

test("预览使用当前集数，输入变化会丢弃旧预览", async () => {
  const preview = makePlanPreview({ changeId: "change-preview" });
  const { backend, preview: previewRequest } = planBackend({ preview });
  const { result } = await renderHook(() =>
    useHarness({ backend, initialText: "3" }),
  );

  await act(async () => {
    await result.current.editor.previewPlan();
  });

  expect(previewRequest).toHaveBeenCalledWith(
    "course-a",
    expect.objectContaining({
      mode: "daily_episodes",
      dailyEpisodes: 3,
      dailyMinutes: null,
      deadline: null,
      maxDailyMinutes: null,
      speed: 1,
      noteFactor: 1,
      restWeekdays: [7],
      skipDates: [],
    }),
  );
  expect(result.current.editor.planPreview?.changeId).toBe(
    "change-preview",
  );
  expect(result.current.busyKey).toBeNull();

  await act(async () => {
    result.current.editor.changeDailyEpisodesText("2");
  });

  expect(result.current.editor.planPreview).toBeNull();
  expect(result.current.editor.planError).toBeNull();
});

test("应用预览成功后刷新工作区并保留应用结果", async () => {
  const applyResult = makePlanApply({
    planId: "plan-applied",
    taskCount: 6,
  });
  const { backend, apply, getDay, getCourse, listCourses } =
    planBackend({ applyResult });
  const onUpdateWorkspace = jest.fn();
  const { result } = await renderHook(() =>
    useHarness({ backend, onUpdateWorkspace }),
  );

  await act(async () => {
    await result.current.editor.previewPlan();
  });
  await act(async () => {
    await result.current.editor.applyPlan();
  });

  expect(apply).toHaveBeenCalledWith("change-a");
  expect(getDay).toHaveBeenCalledTimes(1);
  expect(getCourse).toHaveBeenCalledWith("course-a");
  expect(listCourses).toHaveBeenCalledTimes(1);
  expect(onUpdateWorkspace).toHaveBeenCalledWith(
    expect.objectContaining({
      day: expect.objectContaining({ date: expect.any(String) }),
      course: expect.objectContaining({ id: "course-a" }),
    }),
  );
  expect(result.current.editor.planApplyResult).toEqual(applyResult);
  expect(result.current.editor.planPreviewApplied).toBe(true);
  expect(result.current.editor.planPreview).toBeNull();
  expect(result.current.editor.planError).toBeNull();
  expect(result.current.busyKey).toBeNull();
});

test("覆盖校验未通过的预览不能应用", async () => {
  const preview = makePlanPreview({ coverageOk: false });
  const { backend, apply } = planBackend({ preview });
  const { result } = await renderHook(() =>
    useHarness({ backend }),
  );

  await act(async () => {
    await result.current.editor.previewPlan();
  });
  await act(async () => {
    await result.current.editor.applyPlan();
  });

  expect(apply).not.toHaveBeenCalled();
  expect(result.current.editor.planPreview).toEqual(preview);
  expect(result.current.editor.planApplyResult).toBeNull();
  expect(result.current.busyKey).toBeNull();
});

test("课程切换瞬间的旧课程预览不能应用", async () => {
  const preview = makePlanPreview({ courseId: "course-b" });
  const { backend, apply } = planBackend({ preview });
  const { result } = await renderHook(() =>
    useHarness({ backend }),
  );

  await act(async () => {
    await result.current.editor.previewPlan();
  });
  await act(async () => {
    await result.current.editor.applyPlan();
  });

  expect(apply).not.toHaveBeenCalled();
  expect(result.current.editor.planPreview).toBeNull();
  expect(result.current.editor.planApplyResult).toBeNull();
  expect(result.current.busyKey).toBeNull();
});

test("任务变化只丢弃未应用预览；应用刷新失败写入今日错误", async () => {
  const { backend } = planBackend({
    dayError: new Error("day unavailable"),
  });
  const onTodayError = jest.fn();
  const { result } = await renderHook(() =>
    useHarness({ backend, onTodayError }),
  );

  await act(async () => {
    await result.current.editor.previewPlan();
  });
  expect(result.current.editor.planPreview).not.toBeNull();

  await act(async () => {
    result.current.editor.invalidateUnappliedPreview();
  });
  expect(result.current.editor.planPreview).toBeNull();

  await act(async () => {
    await result.current.editor.previewPlan();
  });
  await act(async () => {
    await result.current.editor.applyPlan();
  });

  await waitFor(() => {
    expect(onTodayError).toHaveBeenCalledWith({
      code: "Error",
      message: "计划已应用，但刷新今日数据失败：day unavailable",
    });
  });
  expect(result.current.editor.planPreviewApplied).toBe(true);
  expect(result.current.editor.planApplyResult?.planId).toBe(
    "plan-a",
  );
});

test("切换课程自动清空计划和预览状态", async () => {
  const { backend } = planBackend();
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    await result.current.editor.previewPlan();
  });
  expect(result.current.editor.planPreview).not.toBeNull();

  await act(async () => {
    result.current.setWorkspace((current) => ({
      ...current,
      course: makeCourseDetail("course-b"),
    }));
  });

  await waitFor(() => {
    expect(result.current.editor.planPreview).toBeNull();
    expect(result.current.editor.planError).toBeNull();
    expect(result.current.editor.planApplyResult).toBeNull();
  });
});

test("每天分钟模式发送分钟参数与共用参数", async () => {
  const preview = {
    ...makePlanPreview(),
    mode: "daily_minutes",
    dailyEpisodes: null,
    dailyMinutes: 30,
    effectiveDailyMinutes: 30,
    requiredDailyMinutes: null,
  } as unknown as PlanPreviewDTO;
  const { backend, preview: previewRequest } = planBackend({ preview });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    result.current.editor.changePlanMode("daily_minutes");
    result.current.editor.changeDailyMinutesText("30");
    result.current.editor.changeSpeedText("1.25");
    result.current.editor.changeNoteFactorText("1.3");
  });
  await act(async () => {
    await result.current.editor.previewPlan();
  });

  expect(previewRequest).toHaveBeenCalledWith(
    "course-a",
    expect.objectContaining({
      mode: "daily_minutes",
      dailyMinutes: 30,
      dailyEpisodes: null,
      deadline: null,
      maxDailyMinutes: null,
      speed: 1.25,
      noteFactor: 1.3,
    }),
  );
  expect(
    (result.current.editor.planPreview as unknown as {
      effectiveDailyMinutes?: number | null;
    })?.effectiveDailyMinutes,
  ).toBe(30);
});

test("切换模式清空互斥字段与上一次预览", async () => {
  const { backend, preview: previewRequest } = planBackend();
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    result.current.editor.changePlanMode("daily_minutes");
    result.current.editor.changeDailyMinutesText("45");
  });
  await act(async () => {
    await result.current.editor.previewPlan();
  });
  expect(result.current.editor.planPreview).not.toBeNull();

  await act(async () => {
    result.current.editor.changePlanMode("daily_episodes");
  });
  expect(result.current.editor.planPreview).toBeNull();
  expect(result.current.editor.dailyMinutesText).toBe("");
  expect(result.current.editor.planMode).toBe("daily_episodes");

  await act(async () => {
    result.current.editor.changeDailyEpisodesText("2");
  });
  await act(async () => {
    await result.current.editor.previewPlan();
  });

  expect(previewRequest).toHaveBeenLastCalledWith(
    "course-a",
    expect.objectContaining({
      mode: "daily_episodes",
      dailyEpisodes: 2,
      dailyMinutes: null,
    }),
  );
});

test("截止日期模式发送 deadline 与 maxDailyMinutes", async () => {
  const preview = {
    ...makePlanPreview(),
    mode: "deadline",
    dailyEpisodes: null,
    dailyMinutes: 60,
    deadline: "2027-01-15",
    maxDailyMinutes: 60,
    effectiveDailyMinutes: 60,
    requiredDailyMinutes: 45,
  } as unknown as PlanPreviewDTO;
  const { backend, preview: previewRequest } = planBackend({ preview });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    result.current.editor.changePlanMode("deadline");
    result.current.editor.changeDeadlineText("2027-01-15");
    result.current.editor.changeMaxDailyMinutesText("60");
  });
  await act(async () => {
    await result.current.editor.previewPlan();
  });

  expect(previewRequest).toHaveBeenCalledWith(
    "course-a",
    expect.objectContaining({
      mode: "deadline",
      dailyMinutes: null,
      dailyEpisodes: null,
      deadline: "2027-01-15",
      maxDailyMinutes: 60,
    }),
  );
});

test("休息日与跳过日期去重后随任一模式发送", async () => {
  const { backend, preview: previewRequest } = planBackend();
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    result.current.editor.toggleRestWeekday(1);
    result.current.editor.changeSkipDatesText(
      "2026-12-07, 2026-12-07, 2026-12-08",
    );
  });
  await act(async () => {
    await result.current.editor.previewPlan();
  });

  expect(previewRequest).toHaveBeenCalledWith(
    "course-a",
    expect.objectContaining({
      restWeekdays: [1, 7],
      skipDates: ["2026-12-07", "2026-12-08"],
    }),
  );
});

test("截止日期不可行时未接受超期禁止应用，确认后才传 acceptOverdue", async () => {
  const preview = {
    ...makePlanPreview(),
    mode: "deadline",
    dailyEpisodes: null,
    dailyMinutes: 45,
    effectiveDailyMinutes: 45,
    requiredDailyMinutes: 120,
    feasible: false,
  } as unknown as PlanPreviewDTO;
  const { backend, apply } = planBackend({ preview });
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    result.current.editor.changePlanMode("deadline");
    result.current.editor.changeDeadlineText("2027-01-10");
    result.current.editor.changeMaxDailyMinutesText("45");
  });
  await act(async () => {
    await result.current.editor.previewPlan();
  });
  await act(async () => {
    await result.current.editor.applyPlan();
  });

  expect(apply).not.toHaveBeenCalled();
  expect(result.current.editor.planError?.code).toBe(
    "DEADLINE_INFEASIBLE",
  );

  await act(async () => {
    result.current.editor.setAcceptOverdue(true);
  });
  await act(async () => {
    await result.current.editor.applyPlan();
  });

  expect(apply).toHaveBeenCalledWith("change-a", true);
  expect(result.current.editor.planPreviewApplied).toBe(true);
});

test("每天分钟非法输入在本地报错且不请求预览", async () => {
  const { backend, preview } = planBackend();
  const { result } = await renderHook(() => useHarness({ backend }));

  await act(async () => {
    result.current.editor.changePlanMode("daily_minutes");
    result.current.editor.changeDailyMinutesText("0");
  });
  await act(async () => {
    await result.current.editor.previewPlan();
  });

  expect(preview).not.toHaveBeenCalled();
  expect(result.current.editor.planError).toEqual({
    code: "VALIDATION_FAILED",
    message: "每天分钟必须是 1–1440 的整数。",
  });
});
