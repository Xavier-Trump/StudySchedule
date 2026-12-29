import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Alert, AppState, Linking } from "react-native";

import {
  shanghaiToday,
  type BackendServices,
  type CatchUpOverdueResultDTO,
  type CourseDetailDTO,
  type CourseSummaryDTO,
  type DayView,
  type SequenceGapDTO,
  type TaskDTO,
} from "../../backend/src/index.ts";
import type { UndoReceipt } from "../../backend/src/services/tasks.ts";
import {
  mergeCourseSummaries,
  toUiError,
  type UiError,
  type Workspace,
} from "./useWorkspace.ts";

const UNDO_WINDOW_MS = 8000;

export interface UseTodayTasksOptions {
  workspace: Workspace | null;
  busyKey: string | null;
  setBusyKey: Dispatch<SetStateAction<string | null>>;
  updateWorkspace: (patch: Partial<Workspace>) => void;
  refreshWorkspace: (
    preferredCourseId?: string,
    today?: string,
  ) => Promise<Workspace>;
  resetPlanFlow: () => void;
  invalidateUnappliedPreview: () => void;
}

export interface UseTodayTasksResult {
  todayError: UiError | null;
  setTodayError: (error: UiError | null) => void;
  sequenceError: UiError | null;
  sequenceNotice: string | null;
  workbenchRefreshToken: number;
  bumpWorkbenchRefresh: () => void;
  refreshToday: () => Promise<void>;
  catchUpAndRefresh: (
    preferredCourseId?: string,
  ) => Promise<CatchUpOverdueResultDTO>;
  handleCatchUpRequired: () => Promise<CatchUpOverdueResultDTO>;
  updateTask: (
    task: TaskDTO,
    action: "complete" | "defer",
  ) => Promise<void>;
  openVideo: (task: TaskDTO) => Promise<void>;
  requestSequenceRestore: (gap: SequenceGapDTO) => void;
  restoreSequenceGap: (gap: SequenceGapDTO) => Promise<void>;
  undoLabel: string | null;
  confirmUndo: () => void;
  dismissUndo: () => void;
  retryRead: () => Promise<void>;
}

interface UndoOffer {
  receipt: UndoReceipt;
  label: string;
  courseId: string;
  startDayDate: string | null;
}

interface PendingReadRetry {
  dayDate: string;
  courseId: string | null;
}

interface ReadResults {
  day: DayView | null;
  dayError: UiError | null;
  course: CourseDetailDTO | null;
  courseError: UiError | null;
  courses: CourseSummaryDTO[] | null;
  coursesError: UiError | null;
}

async function readDayAndRelated(
  backend: BackendServices,
  dayDate: string,
  courseId: string | null,
): Promise<ReadResults> {
  let day: DayView | null = null;
  let dayError: UiError | null = null;
  try {
    day = await backend.day.get(dayDate);
  } catch (error) {
    dayError = toUiError(error);
  }

  let course: CourseDetailDTO | null = null;
  let courseError: UiError | null = null;
  if (courseId) {
    try {
      course = await backend.courses.get(courseId);
    } catch (error) {
      courseError = toUiError(error);
    }
  }

  let courses: CourseSummaryDTO[] | null = null;
  let coursesError: UiError | null = null;
  try {
    courses = await backend.courses.list();
  } catch (error) {
    coursesError = toUiError(error);
  }

  return {
    day,
    dayError,
    course,
    courseError,
    courses,
    coursesError,
  };
}

function describeReadProblems(results: ReadResults): string[] {
  const problems: string[] = [];
  if (results.dayError) {
    problems.push(`刷新今日任务失败：${results.dayError.message}`);
  }
  if (results.courseError) {
    problems.push(`刷新当前课程失败：${results.courseError.message}`);
  }
  if (results.coursesError) {
    problems.push(`刷新课程列表失败：${results.coursesError.message}`);
  }
  return problems;
}

function firstReadErrorCode(results: ReadResults): string {
  return (
    results.dayError?.code ??
    results.courseError?.code ??
    results.coursesError?.code ??
    "UNKNOWN"
  );
}

export function useTodayTasks({
  workspace,
  busyKey,
  setBusyKey,
  updateWorkspace,
  refreshWorkspace,
  resetPlanFlow,
  invalidateUnappliedPreview,
}: UseTodayTasksOptions): UseTodayTasksResult {
  const [todayError, setTodayError] = useState<UiError | null>(null);
  const [sequenceError, setSequenceError] = useState<UiError | null>(null);
  const [sequenceNotice, setSequenceNotice] = useState<string | null>(null);
  const [workbenchRefreshToken, setWorkbenchRefreshToken] = useState(0);
  const [undoLabel, setUndoLabel] = useState<string | null>(null);
  const courseId = workspace?.course?.id ?? null;
  const dayDate = workspace?.day.date ?? null;

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const busyKeyRef = useRef(busyKey);
  busyKeyRef.current = busyKey;
  const undoRef = useRef<UndoOffer | null>(null);
  const undoConfirmOpenRef = useRef<UndoOffer | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingReadRetryRef = useRef<PendingReadRetry | null>(null);

  function bumpWorkbenchRefresh() {
    setWorkbenchRefreshToken((value) => value + 1);
  }

  function clearUndoTimer() {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }

  function dismissUndo() {
    clearUndoTimer();
    undoConfirmOpenRef.current = null;
    if (undoRef.current !== null) {
      undoRef.current = null;
      setUndoLabel(null);
    }
  }

  function clearPendingReadRetry() {
    pendingReadRetryRef.current = null;
  }

  function showUndoOffer(
    task: TaskDTO,
    receipt: UndoReceipt | undefined,
  ) {
    if (!receipt) return;
    clearUndoTimer();
    const courseTitle = task.courseTitle.trim() || "未命名课程";
    const offer: UndoOffer = {
      receipt,
      label: `《${courseTitle}》第 ${task.episodeIndex} 集已完成`,
      courseId: task.courseId,
      startDayDate: workspaceRef.current?.day.date ?? dayDate,
    };
    undoRef.current = offer;
    undoConfirmOpenRef.current = null;
    setUndoLabel(offer.label);
    undoTimerRef.current = setTimeout(() => {
      if (undoRef.current === offer) {
        dismissUndo();
      }
    }, UNDO_WINDOW_MS);
  }

  function applyReadResults(
    results: ReadResults,
    readCourseId: string | null,
  ) {
    const current = workspaceRef.current;
    if (!current) return;
    const patch: Partial<Workspace> = {};
    if (results.day) {
      patch.day = results.day;
    }
    if (
      results.course &&
      readCourseId !== null &&
      current.course?.id === readCourseId
    ) {
      patch.course = results.course;
    }
    if (results.courses) {
      patch.courses = mergeCourseSummaries(
        current.courses,
        results.courses,
      );
    }
    if (results.day || patch.course || patch.courses) {
      updateWorkspace(patch);
    }
    if (results.day) {
      invalidateUnappliedPreview();
    }
  }

  async function refreshToday() {
    if (!workspace || busyKey !== null) return;

    dismissUndo();
    setBusyKey("refresh");
    setTodayError(null);
    try {
      const catchUp =
        await workspace.session.backend.tasks.catchUpOverdue();
      updateWorkspace({ catchUp });
      if (
        catchUp.movedTaskCount > 0 ||
        catchUp.skippedPlans.length > 0
      ) {
        resetPlanFlow();
      }
      bumpWorkbenchRefresh();
      const day =
        await workspace.session.backend.day.get(catchUp.today);
      const course = workspace.course
        ? await workspace.session.backend.courses.get(
            workspace.course.id,
          )
        : null;
      const courses =
        await workspace.session.backend.courses.list();
      updateWorkspace({
        day,
        course: course ?? workspace.course,
        courses: mergeCourseSummaries(workspace.courses, courses),
        catchUp,
      });
      clearPendingReadRetry();
    } catch (error) {
      setTodayError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function catchUpAndRefresh(
    preferredCourseId?: string,
  ): Promise<CatchUpOverdueResultDTO> {
    if (!workspace) {
      throw new Error("工作区尚未加载。");
    }
    const catchUp =
      await workspace.session.backend.tasks.catchUpOverdue();
    dismissUndo();
    updateWorkspace({ catchUp });
    if (
      catchUp.movedTaskCount > 0 ||
      catchUp.skippedPlans.length > 0
    ) {
      resetPlanFlow();
    }
    try {
      await refreshWorkspace(preferredCourseId, catchUp.today);
      updateWorkspace({ catchUp });
      bumpWorkbenchRefresh();
      clearPendingReadRetry();
    } catch (error) {
      const refreshError = toUiError(error);
      const message = `自动顺延已完成，但刷新工作区失败：${refreshError.message}`;
      setTodayError({ code: refreshError.code, message });
      throw new Error(message);
    }
    return catchUp;
  }

  async function handleCatchUpRequired(): Promise<CatchUpOverdueResultDTO> {
    return catchUpAndRefresh();
  }

  async function updateTask(
    task: TaskDTO,
    action: "complete" | "defer",
  ) {
    if (!workspace || busyKey !== null) return;

    dismissUndo();
    clearPendingReadRetry();
    const key = `task-${action}:${task.id}`;
    setBusyKey(key);
    setTodayError(null);
    try {
      let undoReceipt: UndoReceipt | undefined;
      try {
        if (action === "complete") {
          const completed = (await workspace.session.backend.tasks.complete(
            task.id,
            task.version,
          )) as (TaskDTO & { undo?: UndoReceipt }) | undefined;
          undoReceipt = completed?.undo;
        } else {
          await workspace.session.backend.tasks.defer(
            task.id,
            task.version,
          );
        }
      } catch (error) {
        setTodayError(toUiError(error));
        return;
      }

      if (action === "complete") {
        showUndoOffer(task, undoReceipt);
      }

      let catchUp: CatchUpOverdueResultDTO | null = null;
      let catchUpError: UiError | null = null;
      try {
        catchUp =
          await workspace.session.backend.tasks.catchUpOverdue();
        updateWorkspace({ catchUp });
        if (
          catchUp.movedTaskCount > 0 ||
          catchUp.skippedPlans.length > 0
        ) {
          resetPlanFlow();
        }
      } catch (error) {
        catchUpError = toUiError(error);
      }

      const readDayDate = catchUp?.today ?? shanghaiToday();
      const readCourseId = workspace.course?.id ?? null;
      const results = await readDayAndRelated(
        workspace.session.backend,
        readDayDate,
        readCourseId,
      );
      applyReadResults(results, readCourseId);
      bumpWorkbenchRefresh();

      const readProblems = describeReadProblems(results);
      const hasReadError = readProblems.length > 0;
      if (catchUpError || hasReadError) {
        const problems: string[] = [
          ...(catchUpError
            ? [`自动顺延失败：${catchUpError.message}`]
            : []),
          ...readProblems,
        ];
        setTodayError({
          code: hasReadError
            ? firstReadErrorCode(results)
            : (catchUpError?.code ?? "UNKNOWN"),
          message: `任务已保存，但${problems.join("；")}`,
        });
        if (hasReadError) {
          pendingReadRetryRef.current = {
            dayDate: readDayDate,
            courseId: readCourseId,
          };
        }
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function performUndo(offer: UndoOffer): Promise<void> {
    const currentWorkspace = workspaceRef.current;
    if (!currentWorkspace || busyKeyRef.current !== null) return;
    if (undoRef.current !== offer) return;
    if (
      currentWorkspace.day.date !== offer.receipt.date &&
      currentWorkspace.day.date !== offer.startDayDate
    ) {
      dismissUndo();
      return;
    }

    clearUndoTimer();
    undoRef.current = null;
    undoConfirmOpenRef.current = null;
    setUndoLabel(null);
    clearPendingReadRetry();
    setBusyKey("undo-complete");
    setTodayError(null);
    try {
      try {
        await currentWorkspace.session.backend.tasks.undoCompletion(
          offer.receipt,
        );
      } catch (error) {
        const uiError = toUiError(error);
        const detail = uiError.message.replace(/[。.\s]+$/u, "");
        setTodayError({
          code: uiError.code,
          message: `无法撤销：${detail}。请到学习日历核对或修正这条记录。`,
        });
        return;
      }

      const readCourseId =
        currentWorkspace.course?.id ?? offer.courseId;
      const results = await readDayAndRelated(
        currentWorkspace.session.backend,
        offer.receipt.date,
        readCourseId,
      );
      applyReadResults(results, readCourseId);
      bumpWorkbenchRefresh();

      if (
        results.dayError ||
        results.courseError ||
        results.coursesError
      ) {
        setTodayError({
          code: firstReadErrorCode(results),
          message: `撤销已保存，但刷新失败：${describeReadProblems(
            results,
          ).join("；")}`,
        });
        pendingReadRetryRef.current = {
          dayDate: offer.receipt.date,
          courseId: readCourseId,
        };
      }
    } finally {
      setBusyKey(null);
    }
  }

  function confirmUndo(): void {
    const offer = undoRef.current;
    if (!offer || busyKeyRef.current !== null) return;
    if (undoConfirmOpenRef.current === offer) return;
    const currentDay = workspaceRef.current?.day.date ?? null;
    if (
      currentDay !== null &&
      currentDay !== offer.receipt.date &&
      currentDay !== offer.startDayDate
    ) {
      dismissUndo();
      return;
    }

    clearUndoTimer();
    undoConfirmOpenRef.current = offer;
    Alert.alert(
      "撤销这次完成？",
      `${offer.label}。撤销会删除本次完成记录，并把原任务恢复为待完成；课程可能需要重新排期。`,
      [
        {
          text: "取消",
          style: "cancel",
          onPress: () => {
            if (undoRef.current === offer) dismissUndo();
          },
        },
        {
          text: "撤销",
          style: "destructive",
          onPress: () => {
            void performUndo(offer);
          },
        },
      ],
      {
        cancelable: true,
        onDismiss: () => {
          if (undoRef.current === offer) dismissUndo();
        },
      },
    );
  }

  async function retryRead(): Promise<void> {
    const currentWorkspace = workspaceRef.current;
    if (!currentWorkspace || busyKeyRef.current !== null) return;
    const pending = pendingReadRetryRef.current;
    const readDayDate = pending?.dayDate ?? currentWorkspace.day.date;
    const readCourseId = currentWorkspace.course?.id ?? null;

    setBusyKey("retry-read");
    setTodayError(null);
    try {
      const results = await readDayAndRelated(
        currentWorkspace.session.backend,
        readDayDate,
        readCourseId,
      );
      applyReadResults(results, readCourseId);
      bumpWorkbenchRefresh();

      if (
        results.dayError ||
        results.courseError ||
        results.coursesError
      ) {
        setTodayError({
          code: firstReadErrorCode(results),
          message: `已保存，但重试刷新失败：${describeReadProblems(
            results,
          ).join("；")}`,
        });
        pendingReadRetryRef.current = {
          dayDate: readDayDate,
          courseId: readCourseId,
        };
      } else {
        pendingReadRetryRef.current = null;
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function openVideo(task: TaskDTO) {
    if (busyKey !== null) return;
    const candidates = [task.appScheme, task.playUrl].filter(
      (value): value is string =>
        typeof value === "string" && value.trim() !== "",
    );

    if (candidates.length === 0) {
      Alert.alert("无法打开视频", "该任务没有可用的视频链接。");
      return;
    }

    setBusyKey(`open-video:${task.id}`);
    try {
      let lastError: unknown = null;
      for (const candidate of candidates) {
        try {
          await Linking.openURL(candidate);
          return;
        } catch (error) {
          lastError = error;
        }
      }

      const uiError = toUiError(lastError);
      Alert.alert(
        "无法打开视频",
        `应用链接和网页链接均无法打开。\n${uiError.code}: ${uiError.message}`,
      );
    } finally {
      setBusyKey(null);
    }
  }

  function requestSequenceRestore(gap: SequenceGapDTO): void {
    if (gap.repair.kind !== "restore_task" || busyKey !== null) return;
    Alert.alert(
      "恢复播放顺序",
      `第 ${gap.earlierEpisodeIndex} 集还没完成，将把它排到当前待办队列最前面。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: `从第 ${gap.earlierEpisodeIndex} 集继续`,
          onPress: () => {
            void restoreSequenceGap(gap);
          },
        },
      ],
    );
  }

  async function restoreSequenceGap(
    gap: SequenceGapDTO,
  ): Promise<void> {
    if (
      !workspace?.course ||
      busyKey !== null ||
      gap.repair.kind !== "restore_task"
    ) {
      return;
    }

    const repair = gap.repair;
    setBusyKey("sequence-restore");
    setSequenceError(null);
    setSequenceNotice(null);
    try {
      await workspace.session.backend.tasks.restoreSequenceGap(
        repair.taskId,
        repair.taskVersion,
      );
      dismissUndo();
      try {
        await refreshWorkspace();
      } catch (error) {
        const refreshError = toUiError(error);
        bumpWorkbenchRefresh();
        setSequenceError({
          code: refreshError.code,
          message: `顺序已恢复，但刷新课程数据失败：${refreshError.message}`,
        });
        return;
      }

      clearPendingReadRetry();
      bumpWorkbenchRefresh();
      setSequenceNotice(
        `第 ${gap.earlierEpisodeIndex} 集已排到待办队列最前面。`,
      );
    } catch (error) {
      setSequenceError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  useEffect(() => {
    setSequenceError(null);
    setSequenceNotice(null);
    dismissUndo();
    clearPendingReadRetry();
  }, [courseId]);

  useEffect(() => {
    const offer = undoRef.current;
    if (!offer || dayDate === null) return;
    if (dayDate !== offer.receipt.date) {
      dismissUndo();
    }
  }, [dayDate]);

  useEffect(() => {
    const subscription = AppState.addEventListener(
      "change",
      (nextState) => {
        if (nextState === "background") {
          dismissUndo();
        }
      },
    );
    return () => subscription.remove();
  }, []);

  useEffect(
    () => () => {
      clearUndoTimer();
    },
    [],
  );

  return {
    todayError,
    setTodayError,
    sequenceError,
    sequenceNotice,
    workbenchRefreshToken,
    bumpWorkbenchRefresh,
    refreshToday,
    catchUpAndRefresh,
    handleCatchUpRequired,
    updateTask,
    openVideo,
    requestSequenceRestore,
    restoreSequenceGap,
    undoLabel,
    confirmUndo,
    dismissUndo,
    retryRead,
  };
}
