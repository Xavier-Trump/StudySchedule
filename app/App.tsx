import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar as NativeStatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from "react-native";

import {
  shanghaiToday,
  type CatchUpOverdueResultDTO,
  type CourseDetailDTO,
  type CourseSummaryDTO,
  type DayView,
  type PlanApplyDTO,
  type PlanPreviewDTO,
  type SequenceGapDTO,
  type SourcePreviewDTO,
  type TaskDTO,
  type Warning,
} from "../backend/src/index.ts";
import CourseActions from "./components/CourseActions.tsx";
import CoursePager from "./components/CoursePager.tsx";
import FavoriteImporter from "./components/FavoriteImporter.tsx";
import HistoryCalendar from "./components/HistoryCalendar.tsx";
import HiddenCourses from "./components/HiddenCourses.tsx";
import ScheduleWorkbench from "./components/ScheduleWorkbench.tsx";
import StatsScreen from "./components/StatsScreen.tsx";
import {
  MAX_DAILY_EPISODES,
  MIN_DAILY_EPISODES,
  clampDailyEpisodes,
  mergeCourseSummaries,
  toUiError,
  useWorkspace,
  type UiError,
  type Workspace,
} from "./hooks/useWorkspace.ts";

function warningMatchesCourse(
  warning: Warning,
  courseId: string | null,
): boolean {
  const details = warning.details;
  if (details && typeof details === "object" && !Array.isArray(details)) {
    const warningCourseId = (details as Record<string, unknown>).courseId;
    if (typeof warningCourseId === "string") {
      return warningCourseId === courseId;
    }
  }
  return true;
}

function formatHms(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(
    seconds,
  ).padStart(2, "0")}`;
}

function parseDailyEpisodes(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_DAILY_EPISODES ||
    parsed > MAX_DAILY_EPISODES
  ) {
    return null;
  }
  return parsed;
}

function taskStatusLabel(status: TaskDTO["status"]): string {
  switch (status) {
    case "pending":
      return "待完成 pending";
    case "done":
      return "已完成 done";
    case "skipped":
      return "已跳过 skipped";
  }
}

function blockedReasonLabel(reason: TaskDTO["blockedReason"]): string {
  switch (reason) {
    case "EPISODE_UNAVAILABLE":
      return "视频不可用";
    case "EPISODE_EXCLUDED":
      return "该集已从计划排除";
    case "DURATION_CHANGED":
      return "视频时长发生变化";
    default:
      return "";
  }
}

function formatCatchUpSkippedBanner(
  skippedPlans: CatchUpOverdueResultDTO["skippedPlans"],
): string {
  const hasInvalidConfig = skippedPlans.some(
    (plan) => plan.reason === "INVALID_PLAN_CONFIG",
  );
  const hasDuplicateEpisode = skippedPlans.some(
    (plan) => plan.reason === "DUPLICATE_PENDING_EPISODE",
  );
  const reason =
    hasInvalidConfig && hasDuplicateEpisode
      ? "计划参数异常或同一集有多个待办片段"
      : hasInvalidConfig
        ? "计划参数异常"
        : "同一集有多个待办片段";
  const titlesByCourse = new Map<string, string>();
  for (const plan of skippedPlans) {
    if (!titlesByCourse.has(plan.courseId)) {
      titlesByCourse.set(
        plan.courseId,
        plan.courseTitle.trim() || "未命名课程",
      );
    }
  }
  const titles = [...titlesByCourse.values()];
  const courseLabel = titles
    .slice(0, 2)
    .map((title) => `《${title}》`)
    .join("");
  const prefix =
    titles.length <= 2
      ? courseLabel
      : `《${titles[0]}》等 ${titles.length} 门课程`;
  return `${prefix}的逾期任务未自动顺延（${reason}），请重新排期。`;
}

function ActionButton({
  testID,
  label,
  loadingLabel = "处理中…",
  loading = false,
  disabled = false,
  tone = "primary",
  onPress,
}: {
  testID: string;
  label: string;
  loadingLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  tone?: "primary" | "secondary";
  onPress: () => void;
}) {
  const blocked = disabled || loading;
  const spinnerColor = tone === "primary" ? "#FFFDF8" : "#164E46";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: blocked }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionButton,
        tone === "primary"
          ? styles.actionButtonPrimary
          : styles.actionButtonSecondary,
        blocked && styles.buttonDisabled,
        pressed && !blocked && styles.buttonPressed,
      ]}
      testID={testID}
    >
      {loading ? (
        <ActivityIndicator color={spinnerColor} size="small" />
      ) : null}
      <Text
        style={[
          styles.actionButtonText,
          tone === "secondary" && styles.actionButtonTextSecondary,
        ]}
      >
        {loading ? loadingLabel : label}
      </Text>
    </Pressable>
  );
}

function ErrorNotice({ error }: { error: UiError }) {
  return (
    <View style={styles.errorBox}>
      <Text selectable style={styles.errorCode}>
        错误码：{error.code}
      </Text>
      <Text selectable style={styles.errorText}>
        {error.message}
      </Text>
      {error.code === "PLAN_ALREADY_EXISTS" ? (
        <Text style={styles.errorHint}>
          计划状态已变化，请重新预览。
        </Text>
      ) : null}
    </View>
  );
}

function InfoRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text
        selectable
        style={[styles.infoValue, mono && styles.mono]}
      >
        {value}
      </Text>
    </View>
  );
}

function WarningList({ warnings }: { warnings: Warning[] }) {
  if (warnings.length === 0) {
    return <Text style={styles.okText}>无警告</Text>;
  }

  return (
    <View style={styles.warningList}>
      {warnings.map((warning, index) => (
        <View
          key={`${warning.code}-${index}`}
          style={styles.warningItem}
        >
          <Text selectable style={styles.warningCode}>
            {warning.code}
          </Text>
          <Text selectable style={styles.warningMessage}>
            {warning.message}
          </Text>
        </View>
      ))}
    </View>
  );
}

export default function App() {
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [screen, setScreen] = useState<
    "study" | "courses" | "calendar" | "stats"
  >("study");

  const [sourceUrl, setSourceUrl] = useState("");
  const [sourcePreview, setSourcePreview] =
    useState<SourcePreviewDTO | null>(null);
  const [sourcePreviewError, setSourcePreviewError] =
    useState<UiError | null>(null);
  const [importError, setImportError] = useState<UiError | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [libraryNotice, setLibraryNotice] = useState<string | null>(null);

  const [planPreview, setPlanPreview] =
    useState<PlanPreviewDTO | null>(null);
  const [planPreviewApplied, setPlanPreviewApplied] = useState(false);
  const [planApplyResult, setPlanApplyResult] =
    useState<PlanApplyDTO | null>(null);
  const [planError, setPlanError] = useState<UiError | null>(null);
  const [todayError, setTodayError] = useState<UiError | null>(null);
  const [sequenceError, setSequenceError] = useState<UiError | null>(null);
  const [sequenceNotice, setSequenceNotice] = useState<string | null>(null);
  const [workbenchRefreshToken, setWorkbenchRefreshToken] = useState(0);

  const {
    boot,
    workspace,
    dailyEpisodesText,
    setDailyEpisodesText,
    retry,
    updateWorkspace,
    refreshWorkspace,
  } = useWorkspace({ onSelectedCourseChanged: resetPlanFlow });

  const activePlan = workspace?.course?.activePlan ?? null;
  const isBusy = busyKey !== null;
  const courseTasks = workspace?.course
    ? workspace.day.tasks.filter(
        (task) => task.courseId === workspace.course?.id,
      )
    : [];
  const coursePendingTasks = courseTasks.filter(
    (task) => task.status === "pending",
  );
  const coursePlannedMinutes = courseTasks.reduce(
    (total, task) => total + task.plannedMinutes,
    0,
  );
  const courseWarnings = workspace?.course
    ? workspace.day.warnings.filter((warning) =>
        warningMatchesCourse(warning, workspace.course?.id ?? null),
      )
    : [];
  const otherCoursePendingCount = workspace
    ? workspace.day.tasks.filter(
        (task) =>
          task.status === "pending" &&
          task.courseId !== workspace.course?.id,
      ).length
    : 0;
  const parsedDailyEpisodes = parseDailyEpisodes(dailyEpisodesText);
  const numericalDailyEpisodes = Number(dailyEpisodesText);
  const stepperValue =
    parsedDailyEpisodes ??
    clampDailyEpisodes(
      Number.isFinite(numericalDailyEpisodes)
        ? numericalDailyEpisodes
        : (workspace?.settings.defaultDailyEpisodes ??
            MIN_DAILY_EPISODES),
    );

  useEffect(() => {
    scrollRef.current?.scrollTo({ animated: false, y: 0 });
  }, [screen, workspace?.course?.id]);

  useEffect(() => {
    if (screen !== "courses") setLibraryNotice(null);
  }, [screen]);

  useEffect(() => {
    setSequenceError(null);
    setSequenceNotice(null);
  }, [workspace?.course?.id]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (
        nextState === "active" &&
        workspace &&
        workspace.day.date !== shanghaiToday() &&
        !isBusy
      ) {
        void refreshToday();
      }
    });
    return () => subscription.remove();
  }, [workspace?.day.date, workspace?.course?.id, isBusy]);

  async function restoreCourseToLibrary(courseId: string) {
    const restoredCourse = workspace?.hiddenCourses.find(
      (course) => course.id === courseId,
    );
    const restoredLabel = restoredCourse
      ? `《${restoredCourse.title}》`
      : "课程";
    await refreshWorkspace(courseId);
    setLibraryNotice(
      `${restoredLabel}已恢复并设为当前课程。任务、计划和学习历史均已保留。`,
    );
    setScreen("courses");
  }

  async function selectCourse(courseId: string, goToStudy = true) {
    if (!workspace || isBusy) return;
    if (workspace.course?.id === courseId) {
      if (goToStudy) openStudyScreen();
      return;
    }

    setBusyKey(`course-switch:${courseId}`);
    setTodayError(null);
    try {
      const course = await workspace.session.backend.courses.get(courseId);
      if (!course) {
        throw new Error("课程不存在或已被删除。");
      }
      updateWorkspace({ course });
      setDailyEpisodesText(
        String(
          clampDailyEpisodes(
            course.activePlan?.dailyEpisodes ??
              workspace.settings.defaultDailyEpisodes,
          ),
        ),
      );
      resetPlanFlow();
      if (goToStudy) {
        setScreen("study");
        if (workspace.day.date !== shanghaiToday()) {
          void catchUpAndRefresh(courseId).catch((error: unknown) => {
            setTodayError(toUiError(error));
          });
        }
      }
    } catch (error) {
      setTodayError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  function resetPlanFlow() {
    setPlanPreview(null);
    setPlanPreviewApplied(false);
    setPlanApplyResult(null);
    setPlanError(null);
  }

  async function handleWorkspaceChanged(): Promise<void> {
    await refreshWorkspace();
    setWorkbenchRefreshToken((value) => value + 1);
  }

  function changeDailyEpisodesText(next: string) {
    const digits = next.replace(/[^0-9]/g, "").slice(0, 2);
    setDailyEpisodesText(digits);
    resetPlanFlow();
  }

  function adjustDailyEpisodes(delta: number) {
    const next = Math.min(
      MAX_DAILY_EPISODES,
      Math.max(
        MIN_DAILY_EPISODES,
        clampDailyEpisodes(stepperValue + delta),
      ),
    );
    setDailyEpisodesText(String(next));
    resetPlanFlow();
  }

  function commitDailyEpisodesInput() {
    setDailyEpisodesText(
      String(
        clampDailyEpisodes(
          Number.isFinite(numericalDailyEpisodes)
            ? numericalDailyEpisodes
            : (workspace?.settings.defaultDailyEpisodes ??
                MIN_DAILY_EPISODES),
        ),
      ),
    );
  }

  function changeSourceUrl(next: string) {
    setSourceUrl(next);
    setSourcePreview(null);
    setSourcePreviewError(null);
    setImportError(null);
    setImportNotice(null);
  }

  async function previewSource() {
    if (!workspace || isBusy) return;
    const url = sourceUrl.trim();
    if (!url) {
      setSourcePreviewError({
        code: "VALIDATION_FAILED",
        message: "请先粘贴 B 站视频链接。",
      });
      return;
    }

    setBusyKey("source-preview");
    setSourcePreview(null);
    setSourcePreviewError(null);
    setImportError(null);
    setImportNotice(null);
    try {
      const preview =
        await workspace.session.backend.sources.previewVideo(url);
      setSourcePreview(preview);
    } catch (error) {
      setSourcePreviewError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function importCourse() {
    if (!workspace || !sourcePreview || isBusy) return;

    setBusyKey("import-course");
    setImportError(null);
    setImportNotice(null);
    try {
      const imported =
        await workspace.session.backend.courses.importVideo({
          url: sourcePreview.canonicalUrl,
          title: sourcePreview.title,
        });
      const settings = await workspace.session.backend.settings.get();
      const courses = await workspace.session.backend.courses.list();
      const mergedCourses = mergeCourseSummaries(workspace.courses, courses);

      updateWorkspace({
        course: imported,
        settings,
        courses: mergedCourses,
      });
      setDailyEpisodesText(
        String(
          clampDailyEpisodes(
            imported.activePlan?.dailyEpisodes ??
              settings.defaultDailyEpisodes,
          ),
        ),
      );
      resetPlanFlow();
      setTodayError(null);

      if (imported.alreadyImported) {
        setImportNotice(
          `这门课此前已导入（alreadyImported=true），已选中现有课程。点上方课程卡进入学习页。`,
        );
      } else {
        setImportNotice(
          `课程导入成功。点上方课程卡进入学习页，再设置每天集数并应用计划。`,
        );
      }
    } catch (error) {
      setImportError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function previewPlan() {
    if (!workspace?.course || isBusy) return;
    const dailyEpisodes = parseDailyEpisodes(dailyEpisodesText);
    if (dailyEpisodes === null) {
      setPlanError({
        code: "VALIDATION_FAILED",
        message: `每天集数必须是 ${MIN_DAILY_EPISODES}–${MAX_DAILY_EPISODES} 的整数。`,
      });
      return;
    }

    setBusyKey("plan-preview");
    setPlanPreview(null);
    setPlanPreviewApplied(false);
    setPlanApplyResult(null);
    setPlanError(null);
    try {
      const preview =
        await workspace.session.backend.plans.preview(
          workspace.course.id,
          { dailyEpisodes },
        );
      setPlanPreview(preview);
    } catch (error) {
      setPlanError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function applyPlan() {
    if (!workspace?.course || !planPreview || isBusy) return;

    setBusyKey("plan-apply");
    setPlanError(null);
    setTodayError(null);

    let result: PlanApplyDTO;
    try {
      result = await workspace.session.backend.plans.apply(
        planPreview.changeId,
      );
      setPlanApplyResult(result);
      setPlanPreviewApplied(true);
      setPlanPreview(null);
    } catch (error) {
      setPlanError(toUiError(error));
      setPlanPreview(null);
      setBusyKey(null);
      return;
    }

    try {
      const day = await workspace.session.backend.day.get(shanghaiToday());
      const course = await workspace.session.backend.courses.get(
        workspace.course.id,
      );
      const courses = await workspace.session.backend.courses.list();
      updateWorkspace({
        day,
        course: course ?? workspace.course,
        courses: mergeCourseSummaries(workspace.courses, courses),
      });
    } catch (error) {
      const refreshError = toUiError(error);
      setTodayError({
        code: refreshError.code,
        message: `计划已应用，但刷新今日数据失败：${refreshError.message}`,
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function refreshToday() {
    if (!workspace || isBusy) return;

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
      setWorkbenchRefreshToken((value) => value + 1);
      const day = await workspace.session.backend.day.get(catchUp.today);
      const course = workspace.course
        ? await workspace.session.backend.courses.get(workspace.course.id)
        : null;
      const courses = await workspace.session.backend.courses.list();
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

  async function handleCatchUpRequired(): Promise<CatchUpOverdueResultDTO> {
    return catchUpAndRefresh();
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
      setWorkbenchRefreshToken((value) => value + 1);
    } catch (error) {
      const refreshError = toUiError(error);
      const message = `自动顺延已完成，但刷新工作区失败：${refreshError.message}`;
      setTodayError({ code: refreshError.code, message });
      throw new Error(message);
    }
    return catchUp;
  }

  function openStudyScreen() {
    setScreen("study");
    if (
      workspace &&
      workspace.day.date !== shanghaiToday() &&
      !isBusy
    ) {
      void refreshToday();
    }
  }

  async function updateTask(
    task: TaskDTO,
    action: "complete" | "defer",
  ) {
    if (!workspace || isBusy) return;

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
        courses = await workspace.session.backend.courses.list();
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
        if (planPreview && !planPreviewApplied) {
          setPlanPreview(null);
          setPlanError(null);
        }
      }
      setWorkbenchRefreshToken((value) => value + 1);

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
    if (isBusy) return;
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
    if (gap.repair.kind !== "restore_task" || isBusy) return;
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

  async function restoreSequenceGap(gap: SequenceGapDTO): Promise<void> {
    if (
      !workspace?.course ||
      isBusy ||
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
        setWorkbenchRefreshToken((value) => value + 1);
        setSequenceError({
          code: refreshError.code,
          message: `顺序已恢复，但刷新课程数据失败：${refreshError.message}`,
        });
        return;
      }

      setWorkbenchRefreshToken((value) => value + 1);
      setSequenceNotice(
        `第 ${gap.earlierEpisodeIndex} 集已排到待办队列最前面。`,
      );
    } catch (error) {
      setSequenceError(toUiError(error));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <ScrollView
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        ref={scrollRef}
        style={styles.scroll}
      >
        <View style={styles.header}>
          <View style={styles.headerTopRow}>
            <Text style={styles.eyebrow}>KAOYAN STUDY · LOCAL FIRST</Text>
            {boot.kind === "ready" ? (
              <Text style={styles.headerDate}>{boot.workspace.day.date}</Text>
            ) : null}
          </View>
          <Text style={styles.title}>
            {screen === "study"
              ? "今日学习"
              : screen === "courses"
                ? "课程库"
                : screen === "calendar"
                  ? "学习日历"
                  : "学习统计"}
          </Text>
          <Text style={styles.subtitle}>
            {screen === "study"
              ? "一门课一页，按课程分别安排和完成今天的学习任务。"
              : screen === "courses"
                ? "管理本地课程；导入新链接不会覆盖已有课程。"
                : screen === "calendar"
                  ? "按北京时间回看每天看过哪些课、学了多少分钟。"
                  : "按观看历史汇总全部课程与单门课程的累计、本周和本月用时。"}
          </Text>
        </View>

        {boot.kind === "loading" ? (
          <View style={styles.card}>
            <View style={styles.loadingRow}>
              <ActivityIndicator color="#164E46" />
              <Text style={styles.bodyText}>
                正在打开 kaoyan.db 并执行数据库迁移…
              </Text>
            </View>
          </View>
        ) : boot.kind === "error" ? (
          <View style={styles.card}>
            <Text style={styles.errorTitle}>应用初始化失败</Text>
            <ErrorNotice error={boot.error} />
            <View style={styles.buttonSpacer} />
            <ActionButton
              label="重试初始化"
              onPress={retry}
              testID="retry-init-button"
            />
          </View>
        ) : screen === "stats" ? (
          <StatsScreen backend={boot.workspace.session.backend} />
        ) : screen === "calendar" ? (
          <HistoryCalendar
            backend={boot.workspace.session.backend}
            course={boot.workspace.course}
            onChanged={handleWorkspaceChanged}
            today={boot.workspace.day.date}
          />
        ) : screen === "courses" ? (
          <>
            {todayError ? <ErrorNotice error={todayError} /> : null}
            {libraryNotice ? (
              <View style={styles.infoBox}>
                <Text selectable style={styles.infoBoxText}>
                  {libraryNotice}
                </Text>
              </View>
            ) : null}
            <View style={styles.card} testID="course-library">
              <View style={styles.libraryHeading}>
                <View style={styles.libraryHeadingText}>
                  <Text style={styles.cardTitle}>我的课程</Text>
                  <Text style={styles.cardSubtitle}>
                    一门课一页。点任意课程回到学习页继续安排。
                  </Text>
                </View>
                <View style={styles.libraryCountPill}>
                  <Text style={styles.libraryCountText}>
                    {(workspace?.courses ?? []).length} 门
                  </Text>
                </View>
              </View>

              {(workspace?.courses ?? []).length === 0 ? (
                <Text style={styles.emptyText}>
                  {(workspace?.hiddenCourses ?? []).length > 0
                    ? "当前没有显示中的课程。可在下方“已隐藏课程”中恢复。"
                    : "还没有课程。先在下方粘贴 B 站链接并导入第一门课。"}
                </Text>
              ) : (
                (workspace?.courses ?? []).map((course, index) => {
                  const isCurrent = course.id === workspace?.course?.id;
                  return (
                    <View
                      key={course.id}
                      style={[
                        styles.libraryItem,
                        isCurrent && styles.libraryItemActive,
                      ]}
                      testID={`course-card-${course.id}`}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{
                          disabled: isBusy,
                          selected: isCurrent,
                        }}
                        disabled={isBusy}
                        onPress={() => {
                          void selectCourse(course.id, true);
                        }}
                        style={({ pressed }) => [
                          styles.libraryMain,
                          pressed && !isBusy && styles.buttonPressed,
                        ]}
                        testID={`course-library-item-${course.id}`}
                      >
                        <Text
                          style={[
                            styles.libraryIndex,
                            isCurrent && styles.libraryIndexActive,
                          ]}
                        >
                          {String(index + 1).padStart(2, "0")}
                        </Text>
                        <View style={styles.libraryItemBody}>
                          <Text style={styles.libraryItemTitle}>
                            {course.title}
                          </Text>
                          <Text style={styles.libraryItemMeta}>
                            {course.episodeCount} 集 ·{" "}
                            {course.plannableCount} 可排
                            {course.activePlan
                              ? ` · 计划至 ${course.activePlan.finishDate}`
                              : " · 尚未排期"}
                          </Text>
                        </View>
                        <Text
                          style={
                            isCurrent
                              ? styles.libraryCurrentBadge
                              : styles.libraryOpenBadge
                          }
                        >
                          {isCurrent ? "当前" : "进入 ›"}
                        </Text>
                      </Pressable>
                      <CourseActions
                        backend={boot.workspace.session.backend}
                        course={course}
                        onChanged={handleWorkspaceChanged}
                      />
                    </View>
                  );
                })
              )}
            </View>

            <HiddenCourses
              backend={boot.workspace.session.backend}
              courses={workspace?.hiddenCourses ?? []}
              onRestored={restoreCourseToLibrary}
            />

            <View style={styles.card}>
              <Text style={styles.cardTitle}>添加新课程</Text>
              <Text style={styles.cardSubtitle}>
                粘贴单个 B 站视频链接。全部解析和导入均由同进程后端完成。
              </Text>
              <TextInput
                autoCapitalize="none"
                autoCorrect={false}
                editable={!isBusy}
                keyboardType="url"
                onChangeText={changeSourceUrl}
                placeholder="https://www.bilibili.com/video/BV19E411D78Q/"
                placeholderTextColor="#8A928E"
                returnKeyType="go"
                style={styles.textInput}
                testID="playlist-url-input"
                value={sourceUrl}
              />
              <ActionButton
                disabled={isBusy || sourceUrl.trim() === ""}
                label="预览链接"
                loading={busyKey === "source-preview"}
                loadingLabel="解析中…"
                onPress={() => {
                  void previewSource();
                }}
                testID="preview-button"
              />
              <View style={styles.buttonSpacer} />
              <ActionButton
                disabled={isBusy || !sourcePreview}
                label="导入课程"
                loading={busyKey === "import-course"}
                loadingLabel="导入中…"
                onPress={() => {
                  void importCourse();
                }}
                testID="import-course-button"
              />

              {sourcePreviewError ? (
                <View style={styles.blockSpacer}>
                  <ErrorNotice error={sourcePreviewError} />
                </View>
              ) : null}

              {importError ? (
                <View style={styles.blockSpacer}>
                  <ErrorNotice error={importError} />
                </View>
              ) : null}

              {importNotice ? (
                <View style={styles.infoBox}>
                  <Text selectable style={styles.infoBoxText}>
                    {importNotice}
                  </Text>
                </View>
              ) : null}

              {sourcePreview ? (
                <View style={styles.detailBox}>
                  <Text style={styles.subheading}>链接预览</Text>
                  <InfoRow label="标题" value={sourcePreview.title} />
                  <InfoRow
                    label="UP 主"
                    value={sourcePreview.ownerName || "未知"}
                  />
                  <InfoRow
                    label="集数"
                    value={`${sourcePreview.episodeCount} 集`}
                  />
                  <InfoRow
                    label="总时长"
                    value={formatHms(sourcePreview.totalDurationSec)}
                  />
                  <InfoRow
                    label="canonicalUrl"
                    mono
                    value={sourcePreview.canonicalUrl}
                  />
                  <Text style={styles.smallLabel}>解析警告</Text>
                  <WarningList warnings={sourcePreview.warnings} />
                </View>
              ) : null}

              <Text style={styles.footnote}>
                导入只会新增或复用本地课程，不会覆盖已有课程。
              </Text>
            </View>

            <FavoriteImporter
              backend={boot.workspace.session.backend}
              courses={workspace?.courses ?? []}
              onChanged={handleWorkspaceChanged}
            />
          </>
        ) : (
          <>
            {workspace &&
            workspace.catchUp &&
            workspace.catchUp.skippedPlans.length > 0 ? (
              <View
                style={styles.sequenceGapBanner}
                testID="catchup-skipped-banner"
              >
                <Text style={styles.sequenceGapText}>
                  {formatCatchUpSkippedBanner(
                    workspace.catchUp.skippedPlans,
                  )}
                </Text>
              </View>
            ) : null}

            {workspace?.course ? (
              <View
                style={styles.courseDeck}
                testID={`course-page-${workspace.course.id}`}
              >
                <CoursePager
                  courses={workspace.courses}
                  disabled={isBusy}
                  onAdd={() => setScreen("courses")}
                  onSelect={(courseId) => {
                    void selectCourse(courseId);
                  }}
                  selectedCourseId={workspace.course.id}
                />
                <View style={styles.courseHero}>
                  <View style={styles.courseHeroHeading}>
                    <View style={styles.courseHeroHeadingText}>
                      <Text style={styles.courseKicker}>
                        课程{" "}
                        {Math.max(
                          1,
                          workspace.courses.findIndex(
                            (course) => course.id === workspace.course?.id,
                          ) + 1,
                        )}{" "}
                        / {workspace.courses.length}
                      </Text>
                      <Text style={styles.courseHeroTitle}>
                        {workspace.course.title}
                      </Text>
                      <Text style={styles.courseHeroMeta}>
                        {workspace.course.ownerName
                          ? `${workspace.course.ownerName} · `
                          : ""}
                        {workspace.course.episodeCount} 集 ·{" "}
                        {workspace.course.plannableCount} 可排
                      </Text>
                    </View>
                    <View
                      style={
                        activePlan
                          ? styles.planDateBadge
                          : styles.planDateBadgeMuted
                      }
                    >
                      <Text
                        style={
                          activePlan
                            ? styles.planDateBadgeText
                            : styles.planDateBadgeTextMuted
                        }
                      >
                        {activePlan
                          ? `至 ${activePlan.finishDate.slice(5)}`
                          : "未排期"}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.courseStatRow}>
                    <View style={styles.courseStatCard}>
                      <Text style={styles.courseStatValue}>
                        {coursePendingTasks.length}
                      </Text>
                      <Text style={styles.courseStatLabel}>今日待学</Text>
                    </View>
                    <View style={styles.courseStatCard}>
                      <Text style={styles.courseStatValue}>
                        {coursePlannedMinutes}
                      </Text>
                      <Text style={styles.courseStatLabel}>计划分钟</Text>
                    </View>
                    <View style={styles.courseStatCard}>
                      <Text style={styles.courseStatValue}>
                        {activePlan?.dailyEpisodes ?? "—"}
                      </Text>
                      <Text style={styles.courseStatLabel}>集 / 天</Text>
                    </View>
                  </View>

                  {workspace.course.sequenceGap ? (
                    <View
                      style={styles.sequenceGapBanner}
                      testID="sequence-gap-banner"
                    >
                      <Text style={styles.sequenceGapText}>
                        {workspace.course.sequenceGap.message}
                      </Text>
                      {workspace.course.sequenceGap.repair.kind ===
                      "restore_task" ? (
                        <ActionButton
                          disabled={isBusy}
                          label={`从第 ${workspace.course.sequenceGap.earlierEpisodeIndex} 集继续`}
                          loading={busyKey === "sequence-restore"}
                          loadingLabel="恢复中…"
                          onPress={() => {
                            const gap = workspace.course?.sequenceGap;
                            if (gap) requestSequenceRestore(gap);
                          }}
                          testID="sequence-gap-restore-button"
                          tone="secondary"
                        />
                      ) : (
                        <>
                          <Text style={styles.sequenceGapHint}>
                            需要预览重新排期后再确认应用，不会自动改动现有任务。
                          </Text>
                          <ActionButton
                            disabled={isBusy}
                            label="预览重新排期"
                            loading={busyKey === "plan-preview"}
                            loadingLabel="计算中…"
                            onPress={() => {
                              void previewPlan();
                            }}
                            testID="sequence-gap-replan-button"
                            tone="secondary"
                          />
                        </>
                      )}
                    </View>
                  ) : null}

                  {sequenceError ? (
                    <View style={styles.blockSpacer}>
                      <ErrorNotice error={sequenceError} />
                    </View>
                  ) : null}

                  {sequenceNotice ? (
                    <Text style={styles.sequenceNoticeText}>
                      {sequenceNotice}
                    </Text>
                  ) : null}

                  {workspace.course.planStale ? (
                    <Text style={styles.warningText}>
                      课程已变化，建议重新排期。
                    </Text>
                  ) : null}
                  {otherCoursePendingCount > 0 ? (
                    <Text style={styles.otherCoursesHint}>
                      其他课程今日另有 {otherCoursePendingCount} 个待完成任务，切到对应页即可查看。
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : (
              <View style={styles.emptyCourseCard}>
                <Text style={styles.emptyCourseTitle}>还没有课程</Text>
                <Text style={styles.emptyCourseText}>
                  先到课程库粘贴一个 B 站视频链接，导入后这里会出现这门课自己的学习页。
                </Text>
                <ActionButton
                  label="去课程库添加"
                  onPress={() => setScreen("courses")}
                  testID="empty-go-courses-button"
                />
              </View>
            )}

            {workspace?.course ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>学习计划</Text>
                {activePlan ? (
                  <View
                    style={styles.currentPlanBox}
                    testID="current-plan-summary"
                  >
                    <Text style={styles.currentPlanTitle}>
                      当前生效计划
                    </Text>
                    <InfoRow
                      label="每天集数"
                      value={
                        activePlan.dailyEpisodes === null
                          ? "未设置"
                          : `${activePlan.dailyEpisodes} 集/天`
                      }
                    />
                    <InfoRow
                      label="开始日期"
                      value={activePlan.startDate}
                    />
                    <InfoRow
                      label="完成日期"
                      value={activePlan.finishDate}
                    />
                  </View>
                ) : null}
                <Text style={styles.cardSubtitle}>
                  {activePlan
                    ? "已有生效计划。调整每天集数并确认后，会保留已完成/已跳过任务，从今天起重排未完成任务；分集和日期全部由后端生成。"
                    : `为「${workspace.course.title}」设置每天学习集数并预览。分集和日期全部来自后端计划器。`}
                </Text>

                <Text style={styles.fieldLabel}>
                  每天学习集数（{MIN_DAILY_EPISODES}–
                  {MAX_DAILY_EPISODES}）
                </Text>
                <View style={styles.stepperRow}>
                  <Pressable
                    accessibilityLabel="减少每天学习集数"
                    accessibilityRole="button"
                    disabled={isBusy || stepperValue <= MIN_DAILY_EPISODES}
                    onPress={() => adjustDailyEpisodes(-1)}
                    style={({ pressed }) => [
                      styles.stepperButton,
                      (isBusy ||
                        stepperValue <= MIN_DAILY_EPISODES) &&
                        styles.buttonDisabled,
                      pressed && styles.buttonPressed,
                    ]}
                    testID="daily-episodes-decrease"
                  >
                    <Text style={styles.stepperButtonText}>−</Text>
                  </Pressable>
                  <TextInput
                    editable={!isBusy}
                    keyboardType="number-pad"
                    maxLength={2}
                    onBlur={commitDailyEpisodesInput}
                    onChangeText={changeDailyEpisodesText}
                    selectTextOnFocus
                    style={styles.episodesInput}
                    testID="daily-episodes-input"
                    value={dailyEpisodesText}
                  />
                  <Pressable
                    accessibilityLabel="增加每天学习集数"
                    accessibilityRole="button"
                    disabled={isBusy || stepperValue >= MAX_DAILY_EPISODES}
                    onPress={() => adjustDailyEpisodes(1)}
                    style={({ pressed }) => [
                      styles.stepperButton,
                      (isBusy ||
                        stepperValue >= MAX_DAILY_EPISODES) &&
                        styles.buttonDisabled,
                      pressed && styles.buttonPressed,
                    ]}
                    testID="daily-episodes-increase"
                  >
                    <Text style={styles.stepperButtonText}>＋</Text>
                  </Pressable>
                </View>
                {parsedDailyEpisodes === null ? (
                  <Text style={styles.validationText}>
                    请输入 {MIN_DAILY_EPISODES}–
                    {MAX_DAILY_EPISODES} 的整数。
                  </Text>
                ) : null}

                <View style={styles.buttonSpacer} />
                <ActionButton
                  disabled={isBusy || parsedDailyEpisodes === null}
                  label={activePlan ? "预览重新排期" : "预览计划"}
                  loading={busyKey === "plan-preview"}
                  loadingLabel="计算中…"
                  onPress={() => {
                    void previewPlan();
                  }}
                  testID="plan-preview-button"
                />
                <View style={styles.buttonSpacer} />
                <ActionButton
                  disabled={
                    isBusy ||
                    !planPreview ||
                    !planPreview.coverageOk ||
                    planPreviewApplied
                  }
                  label={
                    planPreviewApplied
                      ? activePlan
                        ? "重新排期已应用"
                        : "计划已应用"
                      : activePlan
                        ? "确认重新排期"
                        : "应用计划"
                  }
                  loading={busyKey === "plan-apply"}
                  loadingLabel={
                    activePlan ? "重新排期中…" : "应用中…"
                  }
                  onPress={() => {
                    void applyPlan();
                  }}
                  testID="plan-apply-button"
                />

                {planError ? (
                  <View style={styles.blockSpacer}>
                    <ErrorNotice error={planError} />
                  </View>
                ) : null}

                {planPreview && !planPreview.coverageOk ? (
                  <Text style={styles.validationText}>
                    服务端覆盖校验未通过，不能应用该预览，请调整后重新预览。
                  </Text>
                ) : null}

                {planPreview ? (
                  <View style={styles.detailBox}>
                    <Text style={styles.subheading}>
                      {planPreview.isReplan
                        ? "重新排期预览"
                        : "计划预览"}
                    </Text>
                    {planPreview.isReplan ? (
                      <View
                        style={styles.replanSummary}
                        testID="replan-preview-summary"
                      >
                        {planPreview.newTaskCount > 0 ? (
                          <InfoRow
                            label="新排任务"
                            value={`${planPreview.newTaskCount} 个`}
                          />
                        ) : null}
                        {planPreview.keptTaskCount > 0 ? (
                          <InfoRow
                            label="保留任务（已完成/已跳过）"
                            value={`${planPreview.keptTaskCount} 个`}
                          />
                        ) : null}
                        {planPreview.supersededTaskCount > 0 ? (
                          <InfoRow
                            label="被替换的未完成任务"
                            value={`${planPreview.supersededTaskCount} 个`}
                          />
                        ) : null}
                        {planPreview.blockedTaskCount > 0 ? (
                          <InfoRow
                            label="阻塞任务"
                            value={`${planPreview.blockedTaskCount} 个`}
                          />
                        ) : null}
                      </View>
                    ) : null}
                    <InfoRow
                      label="生效开始"
                      value={planPreview.effectiveStartDate}
                    />
                    <InfoRow
                      label="预计完成"
                      value={planPreview.finishDate}
                    />
                    <InfoRow
                      label={
                        planPreview.isReplan
                          ? "本次涉及集数"
                          : "总集数"
                      }
                      value={`${planPreview.totalEpisodes} 集`}
                    />
                    <InfoRow
                      label="总视频时长"
                      value={formatHms(planPreview.totalVideoSec)}
                    />
                    <InfoRow
                      label="可行性"
                      value={
                        planPreview.feasible ? "可行" : "不可行"
                      }
                    />
                    <InfoRow
                      label="覆盖校验"
                      value={
                        planPreview.coverageOk ? "通过" : "未通过"
                      }
                    />
                    <InfoRow
                      label="计划总天数"
                      value={`${planPreview.days.length} 天`}
                    />
                    <Text style={styles.smallLabel}>计划警告</Text>
                    <WarningList warnings={planPreview.warnings} />

                    <Text style={styles.daysHeading}>
                      前 {Math.min(3, planPreview.days.length)} 天（共{" "}
                      {planPreview.days.length} 天）
                    </Text>
                    {planPreview.days.slice(0, 3).map((day) => (
                      <View
                        key={day.date}
                        style={styles.previewDay}
                      >
                        <View style={styles.previewDayHeader}>
                          <Text style={styles.previewDayDate}>
                            {day.date}
                          </Text>
                          <Text style={styles.previewDayMinutes}>
                            {day.totalMinutes} 分钟
                          </Text>
                        </View>
                        {day.tasks.map((task, index) => (
                          <View
                            key={`${day.date}-${task.episodeId}-${index}`}
                            style={styles.previewTask}
                          >
                            <Text style={styles.previewTaskTitle}>
                              第 {task.index} 集 · {task.title || "未命名"}
                            </Text>
                            <Text style={styles.previewTaskMeta}>
                              {task.startSec}–{task.endSec} 秒 ·{" "}
                              {task.plannedMinutes} 分钟
                            </Text>
                          </View>
                        ))}
                      </View>
                    ))}
                  </View>
                ) : null}

                {planApplyResult ? (
                  <View style={styles.successBox}>
                    <Text style={styles.successTitle}>
                      {todayError
                        ? "计划已应用，但今日任务刷新失败"
                        : "计划已应用，今日任务已刷新"}
                    </Text>
                    <InfoRow
                      label="任务数"
                      value={`${planApplyResult.taskCount} 个`}
                    />
                    <InfoRow
                      label="保留任务（已完成/已跳过）"
                      value={`${planApplyResult.keptTaskCount} 个`}
                    />
                    <InfoRow
                      label="被替换的未完成任务"
                      value={`${planApplyResult.supersededTaskCount} 个`}
                    />
                    <InfoRow
                      label="完成日期"
                      value={planApplyResult.finishDate}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}

            {workspace?.course ? (
              <ScheduleWorkbench
                backend={workspace.session.backend}
                course={workspace.course}
                onCatchUpRequired={handleCatchUpRequired}
                onChanged={handleWorkspaceChanged}
                refreshToken={workbenchRefreshToken}
                today={workspace.day.date}
              />
            ) : null}

            <View style={styles.card}>
              <Text style={styles.cardTitle}>
                今日任务 · {workspace?.course?.title ?? "当前课程"}
              </Text>
              <Text style={styles.cardSubtitle}>
                {workspace?.day.date ?? shanghaiToday()} · 只显示这门课的任务；状态以服务端返回为准。
              </Text>
              <ActionButton
                disabled={isBusy}
                label="刷新今日任务"
                loading={busyKey === "refresh"}
                loadingLabel="刷新中…"
                onPress={() => {
                  void refreshToday();
                }}
                testID="refresh-button"
              />

              {workspace ? (
                <>
                  <View style={styles.totalsRow}>
                    <Text style={styles.totalsText}>
                      {coursePendingTasks.length} 个待完成
                    </Text>
                    <Text style={styles.totalsText}>
                      计划 {coursePlannedMinutes} 分钟
                    </Text>
                    <Text style={styles.totalsText}>
                      已完成{" "}
                      {
                        courseTasks.filter((task) => task.status === "done")
                          .length
                      }{" "}
                      个
                    </Text>
                  </View>
                  <Text style={styles.footnote}>
                    当天已完成的集占用当天集数额度；已完成记录会保留在今日。
                  </Text>

                  {todayError ? (
                    <View style={styles.blockSpacer}>
                      <ErrorNotice error={todayError} />
                    </View>
                  ) : null}

                  {courseWarnings.length > 0 ? (
                    <View style={styles.blockSpacer}>
                      <Text style={styles.smallLabel}>今日警告</Text>
                      <WarningList warnings={courseWarnings} />
                    </View>
                  ) : null}

                  {courseTasks.length === 0 ? (
                    <Text style={styles.emptyText}>
                      这门课今天没有安排任务。可在上方调整每天集数并重新排期，或用「加餐」往后多看几集。
                    </Text>
                  ) : (
                    courseTasks.map((task) => {
                      const completeBusy =
                        busyKey === `task-complete:${task.id}`;
                      const deferBusy =
                        busyKey === `task-defer:${task.id}`;
                      const openBusy =
                        busyKey === `open-video:${task.id}`;
                      const hasVideoLink = Boolean(
                        task.appScheme || task.playUrl,
                      );

                      return (
                        <View
                          key={task.id}
                          style={styles.taskCard}
                          testID="today-task-card"
                        >
                          <View style={styles.taskHeader}>
                            <View style={styles.taskHeaderText}>
                              <Text style={styles.taskTitle}>
                                第 {task.episodeIndex} 集 ·{" "}
                                {task.episodeTitle || "未命名"}
                              </Text>
                            </View>
                            <Text
                              style={[
                                styles.statusBadge,
                                task.status === "done"
                                  ? styles.statusDone
                                  : task.status === "skipped"
                                    ? styles.statusSkipped
                                    : styles.statusPending,
                              ]}
                            >
                              {taskStatusLabel(task.status)}
                            </Text>
                          </View>
                          <InfoRow
                            label="片段"
                            value={`${task.startSec}–${task.endSec} 秒`}
                          />
                          <InfoRow
                            label="计划时长"
                            value={`${task.plannedMinutes} 分钟`}
                          />
                          {task.resumeSec !== null ? (
                            <InfoRow
                              label="续播位置"
                              value={`${task.resumeSec} 秒`}
                            />
                          ) : null}
                          {task.blockedReason ? (
                            <Text style={styles.warningText}>
                              阻塞原因：{task.blockedReason}
                              {blockedReasonLabel(task.blockedReason)
                                ? `（${blockedReasonLabel(
                                    task.blockedReason,
                                  )}）`
                                : ""}
                            </Text>
                          ) : null}
                          {task.skipReason ? (
                            <Text style={styles.bodyText}>
                              跳过原因：{task.skipReason}
                            </Text>
                          ) : null}
                          {task.overdue ? (
                            <Text style={styles.warningText}>
                              该任务为逾期任务。
                            </Text>
                          ) : null}

                          {task.status === "pending" ? (
                            <View style={styles.taskPrimaryActions}>
                              <View style={styles.flexButton}>
                                <ActionButton
                                  disabled={isBusy}
                                  label="看完了"
                                  loading={completeBusy}
                                  loadingLabel="保存中…"
                                  onPress={() => {
                                    void updateTask(task, "complete");
                                  }}
                                  testID="task-complete-button"
                                />
                              </View>
                              <View style={styles.flexButton}>
                                <ActionButton
                                  disabled={isBusy}
                                  label="跳过"
                                  loading={deferBusy}
                                  loadingLabel="排队中…"
                                  onPress={() => {
                                    void updateTask(task, "defer");
                                  }}
                                  testID="task-defer-button"
                                  tone="secondary"
                                />
                              </View>
                            </View>
                          ) : null}

                          {task.status === "pending" ? (
                            <Text style={styles.deferHint}>
                              跳过会把本集排到队尾，下一集补进今天。
                            </Text>
                          ) : null}

                          <View style={styles.taskOpenAction}>
                            <ActionButton
                              disabled={isBusy || !hasVideoLink}
                              label={
                                hasVideoLink ? "打开视频" : "无视频链接"
                              }
                              loading={openBusy}
                              loadingLabel="打开中…"
                              onPress={() => {
                                void openVideo(task);
                              }}
                              testID="open-video-button"
                              tone="secondary"
                            />
                          </View>
                        </View>
                      );
                    })
                  )}
                </>
              ) : null}
            </View>

          </>
        )}
      </ScrollView>
      {workspace ? (
        <View style={styles.bottomNav} testID="bottom-nav">
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: screen === "study" }}
            onPress={openStudyScreen}
            style={({ pressed }) => [
              styles.bottomNavItem,
              screen === "study" && styles.bottomNavItemActive,
              pressed && styles.buttonPressed,
            ]}
            testID="screen-study-tab"
          >
            <Text
              style={[
                styles.bottomNavIcon,
                screen === "study" && styles.bottomNavTextActive,
              ]}
            >
              ◉
            </Text>
            <Text
              style={[
                styles.bottomNavLabel,
                screen === "study" && styles.bottomNavTextActive,
              ]}
            >
              学习
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: screen === "courses" }}
            onPress={() => setScreen("courses")}
            style={({ pressed }) => [
              styles.bottomNavItem,
              screen === "courses" && styles.bottomNavItemActive,
              pressed && styles.buttonPressed,
            ]}
            testID="screen-courses-tab"
          >
            <Text
              style={[
                styles.bottomNavIcon,
                screen === "courses" && styles.bottomNavTextActive,
              ]}
            >
              ☰
            </Text>
            <Text
              style={[
                styles.bottomNavLabel,
                screen === "courses" && styles.bottomNavTextActive,
              ]}
            >
              课程
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: screen === "calendar" }}
            onPress={() => setScreen("calendar")}
            style={({ pressed }) => [
              styles.bottomNavItem,
              screen === "calendar" && styles.bottomNavItemActive,
              pressed && styles.buttonPressed,
            ]}
            testID="screen-calendar-tab"
          >
            <Text
              style={[
                styles.bottomNavIcon,
                screen === "calendar" && styles.bottomNavTextActive,
              ]}
            >
              ▦
            </Text>
            <Text
              style={[
                styles.bottomNavLabel,
                screen === "calendar" && styles.bottomNavTextActive,
              ]}
            >
              日历
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: screen === "stats" }}
            onPress={() => setScreen("stats")}
            style={({ pressed }) => [
              styles.bottomNavItem,
              screen === "stats" && styles.bottomNavItemActive,
              pressed && styles.buttonPressed,
            ]}
            testID="screen-stats-tab"
          >
            <Text
              style={[
                styles.bottomNavIcon,
                screen === "stats" && styles.bottomNavTextActive,
              ]}
            >
              ▥
            </Text>
            <Text
              style={[
                styles.bottomNavLabel,
                screen === "stats" && styles.bottomNavTextActive,
              ]}
            >
              统计
            </Text>
          </Pressable>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const monoFont = Platform.select({
  android: "monospace",
  default: "Courier",
});

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
    backgroundColor: "#F3F0E8",
    paddingTop:
      Platform.OS === "android"
        ? (NativeStatusBar.currentHeight ?? 0)
        : 0,
  },
  content: {
    paddingHorizontal: 18,
    paddingTop: 20,
    paddingBottom: 28,
    gap: 14,
  },
  header: {
    marginBottom: 2,
  },
  headerTopRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  eyebrow: {
    color: "#66706B",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1,
  },
  headerDate: {
    backgroundColor: "#E8E4D8",
    borderRadius: 20,
    color: "#4A544F",
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: "700",
    overflow: "hidden",
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  title: {
    color: "#17211E",
    fontSize: 30,
    fontWeight: "800",
    letterSpacing: -0.5,
  },
  subtitle: {
    color: "#66706B",
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
  },
  courseDeck: {
    backgroundColor: "#FFFDF8",
    borderColor: "#DCD6C8",
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
  },
  courseHero: {
    padding: 18,
  },
  courseHeroHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  courseHeroHeadingText: {
    flex: 1,
  },
  courseKicker: {
    color: "#8A938E",
    fontFamily: monoFont,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.2,
    marginBottom: 6,
  },
  courseHeroTitle: {
    color: "#17211E",
    fontSize: 26,
    fontWeight: "800",
    letterSpacing: -0.4,
    lineHeight: 32,
  },
  courseHeroMeta: {
    color: "#66706B",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 6,
  },
  planDateBadge: {
    backgroundColor: "#E7F1EC",
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  planDateBadgeMuted: {
    backgroundColor: "#F0EDE4",
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  planDateBadgeText: {
    color: "#164E46",
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: "700",
  },
  planDateBadgeTextMuted: {
    color: "#7A857F",
    fontSize: 11,
    fontWeight: "600",
  },
  courseStatRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 16,
  },
  courseStatCard: {
    backgroundColor: "#F6F2E8",
    borderRadius: 12,
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  courseStatValue: {
    color: "#164E46",
    fontFamily: monoFont,
    fontSize: 24,
    fontWeight: "700",
  },
  courseStatLabel: {
    color: "#66706B",
    fontSize: 10,
    fontWeight: "600",
    marginTop: 2,
  },
  otherCoursesHint: {
    backgroundColor: "#F4EFE3",
    borderRadius: 9,
    color: "#7A6A53",
    fontSize: 11,
    lineHeight: 17,
    marginTop: 12,
    overflow: "hidden",
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  sequenceGapBanner: {
    backgroundColor: "#FFF6E5",
    borderColor: "#E8C98F",
    borderRadius: 10,
    borderWidth: 1,
    gap: 9,
    marginTop: 12,
    padding: 11,
  },
  sequenceGapText: {
    color: "#6D4A1B",
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 19,
  },
  sequenceGapHint: {
    color: "#7A5B2E",
    fontSize: 12,
    lineHeight: 18,
  },
  sequenceNoticeText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 18,
    marginTop: 8,
  },
  emptyCourseCard: {
    alignItems: "center",
    backgroundColor: "#FFFDF8",
    borderColor: "#DCD6C8",
    borderRadius: 18,
    borderWidth: 1,
    padding: 24,
  },
  emptyCourseTitle: {
    color: "#17211E",
    fontSize: 22,
    fontWeight: "800",
    marginBottom: 8,
  },
  emptyCourseText: {
    color: "#66706B",
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 16,
    textAlign: "center",
  },
  libraryHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  libraryHeadingText: {
    flex: 1,
  },
  libraryCountPill: {
    backgroundColor: "#E7F1EC",
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  libraryCountText: {
    color: "#164E46",
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: "700",
  },
  libraryItem: {
    backgroundColor: "#FAF7EF",
    borderColor: "#E1DACB",
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
    minHeight: 64,
    overflow: "hidden",
  },
  libraryItemActive: {
    backgroundColor: "#EEF5F2",
    borderColor: "#9EBDB2",
  },
  libraryMain: {
    alignItems: "center",
    flexDirection: "row",
    gap: 11,
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  libraryIndex: {
    color: "#A2AAA6",
    fontFamily: monoFont,
    fontSize: 16,
    fontWeight: "700",
  },
  libraryIndexActive: {
    color: "#164E46",
  },
  libraryItemBody: {
    flex: 1,
  },
  libraryItemTitle: {
    color: "#17211E",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  libraryItemMeta: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  libraryCurrentBadge: {
    backgroundColor: "#164E46",
    borderRadius: 20,
    color: "#FFFDF8",
    fontSize: 10,
    fontWeight: "700",
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  libraryOpenBadge: {
    color: "#7D8782",
    fontSize: 11,
    fontWeight: "600",
  },
  card: {
    backgroundColor: "#FFFDF8",
    borderColor: "#DCD6C8",
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
  },
  cardTitle: {
    color: "#17211E",
    fontSize: 19,
    fontWeight: "700",
    marginBottom: 6,
  },
  cardSubtitle: {
    color: "#66706B",
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 12,
  },
  subheading: {
    color: "#17211E",
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 8,
  },
  fieldLabel: {
    color: "#2A3531",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 8,
  },
  smallLabel: {
    color: "#5B655F",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.3,
    marginBottom: 6,
    marginTop: 8,
  },
  textInput: {
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    fontFamily: monoFont,
    fontSize: 13,
    marginBottom: 12,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  actionButton: {
    alignItems: "center",
    borderRadius: 10,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  actionButtonPrimary: {
    backgroundColor: "#164E46",
  },
  actionButtonSecondary: {
    backgroundColor: "#FFFDF8",
    borderColor: "#164E46",
    borderWidth: 1,
  },
  actionButtonText: {
    color: "#FFFDF8",
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  actionButtonTextSecondary: {
    color: "#164E46",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.8,
  },
  buttonSpacer: {
    height: 10,
  },
  blockSpacer: {
    marginTop: 12,
  },
  detailBox: {
    backgroundColor: "#F8F5ED",
    borderColor: "#E1DACB",
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 14,
    padding: 12,
  },
  courseBox: {
    borderColor: "#C7D6D0",
    borderLeftWidth: 3,
    marginTop: 14,
    paddingLeft: 11,
  },
  currentPlanBox: {
    backgroundColor: "#EEF5F2",
    borderColor: "#C7D6D0",
    borderRadius: 9,
    borderWidth: 1,
    marginBottom: 12,
    marginTop: 4,
    padding: 11,
  },
  currentPlanTitle: {
    color: "#164E46",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 5,
  },
  replanSummary: {
    backgroundColor: "#FFFDF8",
    borderColor: "#D7D0C1",
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 10,
    padding: 9,
  },
  infoBox: {
    backgroundColor: "#EEF5F2",
    borderRadius: 9,
    marginTop: 12,
    padding: 11,
  },
  infoBoxText: {
    color: "#21534A",
    fontSize: 13,
    lineHeight: 19,
  },
  infoRow: {
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    paddingVertical: 3,
  },
  infoLabel: {
    color: "#66706B",
    flexShrink: 0,
    fontSize: 12,
    lineHeight: 18,
  },
  infoValue: {
    color: "#24302C",
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    textAlign: "right",
  },
  mono: {
    fontFamily: monoFont,
    fontSize: 12,
  },
  warningList: {
    gap: 7,
    marginTop: 4,
  },
  warningItem: {
    backgroundColor: "#FFF6E5",
    borderLeftColor: "#B97A17",
    borderLeftWidth: 3,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  warningCode: {
    color: "#8A5311",
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 2,
  },
  warningMessage: {
    color: "#6D4A1B",
    fontSize: 12,
    lineHeight: 17,
  },
  warningText: {
    color: "#8A5311",
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 18,
    marginTop: 7,
  },
  okText: {
    color: "#164E46",
    fontSize: 13,
    fontWeight: "600",
    marginTop: 4,
  },
  errorBox: {
    backgroundColor: "#FCEDEA",
    borderColor: "#E4B8AE",
    borderRadius: 9,
    borderWidth: 1,
    padding: 11,
  },
  errorTitle: {
    color: "#8F2D1D",
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 10,
  },
  errorCode: {
    color: "#8F2D1D",
    fontFamily: monoFont,
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 4,
  },
  errorText: {
    color: "#7A2A1D",
    fontSize: 13,
    lineHeight: 19,
  },
  errorHint: {
    color: "#7A2A1D",
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 19,
    marginTop: 7,
  },
  successBox: {
    backgroundColor: "#ECF5F0",
    borderColor: "#C3D9CF",
    borderRadius: 9,
    borderWidth: 1,
    marginTop: 14,
    padding: 11,
  },
  successTitle: {
    color: "#164E46",
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 7,
  },
  validationText: {
    color: "#8A5311",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 7,
  },
  loadingRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  bodyText: {
    color: "#4A544F",
    fontSize: 13,
    lineHeight: 19,
    marginTop: 8,
  },
  footnote: {
    color: "#7A6A53",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 14,
  },
  stepperRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  stepperButton: {
    alignItems: "center",
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
    borderRadius: 10,
    borderWidth: 1,
    height: 46,
    justifyContent: "center",
    width: 52,
  },
  stepperButtonText: {
    color: "#164E46",
    fontSize: 22,
    fontWeight: "700",
  },
  episodesInput: {
    backgroundColor: "#FFFDF8",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    flex: 1,
    fontSize: 20,
    fontWeight: "700",
    height: 46,
    paddingHorizontal: 8,
    textAlign: "center",
  },
  daysHeading: {
    color: "#2A3531",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 7,
    marginTop: 12,
  },
  previewDay: {
    borderColor: "#DDD6C8",
    borderTopWidth: 1,
    paddingVertical: 8,
  },
  previewDayHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 5,
  },
  previewDayDate: {
    color: "#24302C",
    fontFamily: monoFont,
    fontSize: 12,
    fontWeight: "700",
  },
  previewDayMinutes: {
    color: "#66706B",
    fontSize: 12,
  },
  previewTask: {
    backgroundColor: "#FFFDF8",
    borderRadius: 7,
    marginBottom: 5,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  previewTaskTitle: {
    color: "#24302C",
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 17,
  },
  previewTaskMeta: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  totalsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  totalsText: {
    backgroundColor: "#F2EEE3",
    borderRadius: 20,
    color: "#4A544F",
    fontSize: 11,
    fontWeight: "600",
    overflow: "hidden",
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  emptyText: {
    color: "#66706B",
    fontSize: 13,
    lineHeight: 20,
    marginTop: 14,
  },
  taskCard: {
    backgroundColor: "#FBF9F2",
    borderColor: "#D7D0C1",
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 12,
    padding: 12,
  },
  taskHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    marginBottom: 7,
  },
  taskHeaderText: {
    flex: 1,
  },
  taskTitle: {
    color: "#17211E",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  statusBadge: {
    borderRadius: 20,
    fontSize: 10,
    fontWeight: "700",
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  statusPending: {
    backgroundColor: "#FFF0D4",
    color: "#8A5311",
  },
  statusDone: {
    backgroundColor: "#DCEFE6",
    color: "#164E46",
  },
  statusSkipped: {
    backgroundColor: "#E9E6DF",
    color: "#5A625E",
  },
  taskPrimaryActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 11,
  },
  flexButton: {
    flex: 1,
  },
  deferHint: {
    color: "#6D746F",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 6,
  },
  taskOpenAction: {
    marginTop: 8,
  },
  bottomNav: {
    backgroundColor: "#FFFDF8",
    borderTopColor: "#DCD6C8",
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 4,
    paddingBottom: 48,
    paddingHorizontal: 10,
    paddingTop: 6,
  },
  bottomNavItem: {
    alignItems: "center",
    borderRadius: 12,
    flex: 1,
    justifyContent: "center",
    minHeight: 52,
    paddingVertical: 4,
  },
  bottomNavItemActive: {
    backgroundColor: "#EEF5F2",
  },
  bottomNavIcon: {
    color: "#9AA39F",
    fontSize: 18,
    lineHeight: 22,
  },
  bottomNavLabel: {
    color: "#7D8782",
    fontSize: 11,
    fontWeight: "600",
    marginTop: 1,
  },
  bottomNavTextActive: {
    color: "#164E46",
  },
});
