import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { Alert, Linking } from "react-native";

import {
  shanghaiToday,
  type CatchUpOverdueResultDTO,
  type CourseDetailDTO,
  type CourseSummaryDTO,
  type DayView,
  type SequenceGapDTO,
  type TaskDTO,
} from "../../backend/src/index.ts";
import {
  mergeCourseSummaries,
  toUiError,
  type UiError,
  type Workspace,
} from "./useWorkspace.ts";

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
  const courseId = workspace?.course?.id ?? null;

  function bumpWorkbenchRefresh() {
    setWorkbenchRefreshToken((value) => value + 1);
  }

  async function refreshToday() {
    if (!workspace || busyKey !== null) return;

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

    const key = `task-${action}:${task.id}`;
    setBusyKey(key);
    setTodayError(null);
    try {
      try {
        if (action === "complete") {
          await workspace.session.backend.tasks.complete(
            task.id,
            task.version,
          );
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

      let day: DayView | null = null;
      let dayError: UiError | null = null;
      try {
        const dayDate = catchUp?.today ?? shanghaiToday();
        day = await workspace.session.backend.day.get(dayDate);
      } catch (error) {
        dayError = toUiError(error);
      }

      let course: CourseDetailDTO | null = null;
      let courseError: UiError | null = null;
      if (workspace.course) {
        try {
          course =
            await workspace.session.backend.courses.get(
              workspace.course.id,
            );
        } catch (error) {
          courseError = toUiError(error);
        }
      }

      let courses: CourseSummaryDTO[] | null = null;
      let coursesError: UiError | null = null;
      try {
        courses =
          await workspace.session.backend.courses.list();
      } catch (error) {
        coursesError = toUiError(error);
      }

      const patch: Partial<Workspace> = {
        catchUp: catchUp ?? workspace.catchUp,
      };
      if (day) patch.day = day;
      if (course) patch.course = course;
      if (courses) {
        patch.courses = mergeCourseSummaries(
          workspace.courses,
          courses,
        );
      }
      updateWorkspace(patch);
      if (day) {
        invalidateUnappliedPreview();
      }
      bumpWorkbenchRefresh();

      if (catchUpError || dayError || courseError || coursesError) {
        const problems: string[] = [];
        if (catchUpError) {
          problems.push(`自动顺延失败：${catchUpError.message}`);
        }
        if (dayError) {
          problems.push(`刷新今日任务失败：${dayError.message}`);
        }
        if (courseError) {
          problems.push(`刷新当前课程失败：${courseError.message}`);
        }
        if (coursesError) {
          problems.push(`刷新课程列表失败：${coursesError.message}`);
        }
        setTodayError({
          code:
            dayError?.code ??
            courseError?.code ??
            coursesError?.code ??
            catchUpError?.code ??
            "UNKNOWN",
          message: `任务已保存，但${problems.join("；")}`,
        });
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
  }, [courseId]);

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
  };
}
