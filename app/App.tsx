import { makeStyles, ThemeProvider, ThemePicker, useTheme } from "./theme.tsx";
import { configureReminder, updateToday } from "./modules/study-tools";
import ReminderSettings from "./components/ReminderSettings.tsx";
import SharedImport from "./components/SharedImport.tsx";
import BaselineEditor from "./components/BaselineEditor.tsx";
import DataManager from "./components/DataManager.tsx";
import TodayOverview from "./components/TodayOverview.tsx";
import { StatusBar } from "expo-status-bar";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar as NativeStatusBar,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from "react-native";

import {
  shanghaiToday,
  type CatchUpOverdueResultDTO,
  type PlanMode,
  type SourcePreviewDTO,
  type TaskDTO,
  type Warning,
} from "../backend/src/index.ts";
import CourseLibrary from "./components/CourseLibrary.tsx";
import CoursePager from "./components/CoursePager.tsx";
import FavoriteImporter from "./components/FavoriteImporter.tsx";
import HistoryCalendar from "./components/HistoryCalendar.tsx";
import HiddenCourses from "./components/HiddenCourses.tsx";
import PlanOptions from "./components/PlanOptions.tsx";
import ScheduleWorkbench from "./components/ScheduleWorkbench.tsx";
import StatsScreen from "./components/StatsScreen.tsx";
import {
  clampDailyEpisodes,
  mergeCourseSummaries,
  toUiError,
  useWorkspace,
  type UiError,
  type Workspace,
} from "./hooks/useWorkspace.ts";
import {
  readActivePlanParams,
  usePlanEditor,
} from "./hooks/usePlanEditor.ts";
import { useTodayTasks } from "./hooks/useTodayTasks.ts";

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

const PLAN_MODE_LABELS: Record<PlanMode, string> = {
  daily_minutes: "每天分钟",
  daily_episodes: "每天集数",
  deadline: "截止日期",
};

function planModeLabel(mode: PlanMode | null | undefined): string {
  return mode ? PLAN_MODE_LABELS[mode] : "未设置";
}

function formatRestWeekdays(weekdays: number[]): string {
  if (weekdays.length === 0) return "无";
  const labels = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  return weekdays
    .slice()
    .sort((left, right) => left - right)
    .map((weekday) => labels[weekday] ?? String(weekday))
    .join("、");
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
  const styles = useStyles();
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
  const styles = useStyles();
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
  const styles = useStyles();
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
  const styles = useStyles();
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
  return <ThemeProvider><StudyApp /></ThemeProvider>;
}

function StudyApp() {
  const styles = useStyles();
  const { dark, setMode } = useTheme();
  const [sharedFavorite, setSharedFavorite] = useState<{ url: string } | null>(null);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);
  const importScroll = useRef<"video" | "favorite" | null>(null);
  const importPositions = useRef({ video: 0, favorite: 0 });
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [screen, setScreen] = useState<
    "study" | "courses" | "calendar" | "stats"
  >("study");

  const [historyDate, setHistoryDate] = useState<string>();
  const jumpToEditor = useRef<string | null>(null);
  const [baselineCourse, setBaselineCourse] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourcePreview, setSourcePreview] =
    useState<SourcePreviewDTO | null>(null);
  const [sourcePreviewError, setSourcePreviewError] =
    useState<UiError | null>(null);
  const [importError, setImportError] = useState<UiError | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [libraryNotice, setLibraryNotice] = useState<string | null>(null);

  const {
    boot,
    workspace,
    dailyEpisodesText,
    setDailyEpisodesText,
    retry,
    updateWorkspace,
    refreshWorkspace,
  } = useWorkspace();

  const planResetRef = useRef<() => void>(() => {});
  const invalidatePlanPreviewRef = useRef<() => void>(() => {});
  const todayTasks = useTodayTasks({
    workspace,
    busyKey,
    setBusyKey,
    updateWorkspace,
    refreshWorkspace,
    resetPlanFlow: () => planResetRef.current(),
    invalidateUnappliedPreview: () =>
      invalidatePlanPreviewRef.current(),
  });
  const planEditor = usePlanEditor({
    workspace,
    dailyEpisodesText,
    setDailyEpisodesText,
    busyKey,
    setBusyKey,
    setTodayError: todayTasks.setTodayError,
    updateWorkspace,
  });
  useLayoutEffect(() => {
    planResetRef.current = planEditor.resetPlanFlow;
    invalidatePlanPreviewRef.current =
      planEditor.invalidateUnappliedPreview;
  });

  const {
    planPreview,
    planPreviewApplied,
    planApplyResult,
    planError,
    planInputValid,
    planMode,
    acceptOverdue,
    setAcceptOverdue,
    previewPlan,
    applyPlan,
    resetPlanFlow,
  } = planEditor;
  const {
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
  } = todayTasks;

  const [preferenceFailure, setPreferenceFailure] = useState<string | null>(null);
  const selectedId = workspace?.course?.id;
  const preferences = workspace?.session.backend.preferences;
  useEffect(() => {
    if (!preferences) return;
    setMode(preferences.theme());
    const reminder = preferences.reminder();
    try {
      configureReminder(reminder.enabled, reminder.time);
      setDeviceNotice(null);
    } catch {
      if (reminder.enabled) setDeviceNotice("提醒未能同步，请在课程页重新设置。");
    }
  }, [preferences, settingsRevision, setMode]);

  useEffect(() => {
    const day = workspace?.day;
    if (!day) return;
    const pending = day.tasks.filter((task) => task.status === "pending").length;
    try {
      updateToday(day.date, day.totals.doneCount, pending, day.totals.remainingMinutes);
    } catch {
      // Expo Go only supports the in-app view. The widget can also query SQLite.
    }
  }, [workspace?.day]);

  useEffect(() => {
    const subscription = Linking.addEventListener("url", ({ url }) => {
      if (url !== "studyschedule://today") return;
      setScreen("study");
      scrollRef.current?.scrollTo({ y: 0, animated: false });
    });
    return () => subscription.remove();
  }, []);

  function rememberCourse() {
    setPreferenceFailure(null);
    if (!selectedId || !preferences) return;
    try {
      preferences.select(selectedId);
    } catch {
      setPreferenceFailure("已切换课程，但未能保存下次启动时的选择。");
    }
  }
  useEffect(rememberCourse, [preferences, selectedId]);
  useEffect(() => {
    if (screen !== "study") todayTasks.dismissUndo();
  }, [screen]);

  const activePlan = workspace?.course?.activePlan ?? null;
  const activePlanParams = readActivePlanParams(activePlan);
  const activePlanMode = activePlan
    ? (activePlanParams?.mode ?? "daily_episodes")
    : null;
  const isBusy = busyKey !== null;
  const forecast = useMemo(() => {
    if (screen !== "study" || !workspace?.course?.activePlan) return null;
    try {
      return workspace.session.backend.analytics?.forecast(workspace.course.id);
    } catch {
      // Analytics must not block access to today's tasks.
      return null;
    }
  }, [screen, workspace]);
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
  const [showAllPlanPreviewDays, setShowAllPlanPreviewDays] =
    useState(false);
  const planPreviewMode: PlanMode | null = planPreview
    ? (planPreview?.mode ?? planMode)
    : null;
  const planPreviewEffectiveDailyMinutes =
    planPreview?.effectiveDailyMinutes ?? null;
  const planPreviewRequiredDailyMinutes =
    planPreview?.requiredDailyMinutes ?? null;
  const planPreviewTasks = planPreview
    ? planPreview.days.flatMap((day) => day.tasks)
    : [];
  const planPreviewOverdueTasks = planPreviewTasks.filter(
    (task) =>
      task.overdue === true,
  );
  const hasNonEpisodeOverdueTasks =
    activePlanMode !== null &&
    activePlanMode !== "daily_episodes" &&
    (workspace?.day.overdueCourseIds?.includes(selectedId ?? "") ||
      courseTasks.some((task) => task.status === "pending" && task.overdue));
  useEffect(() => {
    scrollRef.current?.scrollTo({ animated: false, y: 0 });
  }, [screen, workspace?.course?.id]);

  useEffect(() => {
    setShowAllPlanPreviewDays(false);
  }, [planPreview?.changeId]);

  useEffect(() => {
    if (screen !== "courses") setLibraryNotice(null);
  }, [screen]);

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

  async function handleWorkspaceChanged(): Promise<void> {
    todayTasks.dismissUndo();
    const next = await refreshWorkspace();
    if (
      workspace?.course?.version !== next.course?.version
    ) {
      planEditor.invalidateUnappliedPreview();
    }
    bumpWorkbenchRefresh();
  }

  function changeSourceUrl(next: string) {
    setSourceUrl(next);
    setSourcePreview(null);
    setSourcePreviewError(null);
    setImportError(null);
    setImportNotice(null);
  }

  function focusImport(kind: "video" | "favorite", y: number) {
    importPositions.current[kind] = y;
    if (importScroll.current !== kind || screen !== "courses") return;
    importScroll.current = null;
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y, animated: true }));
  }

  function openShared(kind: "video" | "favorite", url: string) {
    importScroll.current = kind;
    if (screen === "courses") focusImport(kind, importPositions.current[kind]);
    setScreen("courses");
    if (kind === "video") {
      changeSourceUrl(url);
      void previewSource(url);
    } else {
      setSharedFavorite({ url });
    }
  }

  async function previewSource(input = sourceUrl) {
    if (!workspace || isBusy) return;
    const url = input.trim();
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

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style={dark ? "light" : "dark"} />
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

        {preferenceFailure ? (
          <View style={styles.infoBox}>
            <Text style={styles.infoBoxText}>{preferenceFailure}</Text>
            <ActionButton label="重试保存" onPress={rememberCourse} testID="remember-retry" />
          </View>
        ) : null}
        {busyKey?.startsWith("course-switch:") ? (
          <Text accessibilityLiveRegion="polite" style={styles.bodyText}>正在切换课程…</Text>
        ) : null}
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
          <>
            {todayError ? <ErrorNotice error={todayError} /> : null}
            <StatsScreen
              backend={boot.workspace.session.backend}
              onOpenDate={(date) => {
                setHistoryDate(date);
                setScreen("calendar");
              }}
              onAdjust={(courseId) => {
                jumpToEditor.current = courseId;
                void selectCourse(courseId);
              }}
            />
          </>
        ) : screen === "calendar" ? (
          <HistoryCalendar
            initialDate={historyDate}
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
            <CourseLibrary
              backend={boot.workspace.session.backend}
              courses={boot.workspace.courses}
              currentId={boot.workspace.course?.id ?? null}
              busy={isBusy}
              onSelect={selectCourse}
              onChanged={handleWorkspaceChanged}
            />

            {preferences ? (
              <>
                <ThemePicker preferences={preferences} />
                <ReminderSettings key={settingsRevision} backend={boot.workspace.session.backend} />
                {deviceNotice ? <Text style={styles.warningText}>{deviceNotice}</Text> : null}
              </>
            ) : null}
            {boot.workspace.session.backend.backup ? (
              <DataManager
                backend={boot.workspace.session.backend}
                onRestored={async () => {
                  todayTasks.dismissUndo();
                  resetPlanFlow();
                  changeSourceUrl("");
                  setSettingsRevision((value) => value + 1);
                  const last = boot.workspace.session.backend.preferences.last();
                  const restored = await refreshWorkspace(last ?? "");
                  setDailyEpisodesText(String(restored.course?.activePlan?.dailyEpisodes ?? restored.settings.defaultDailyEpisodes));
                  bumpWorkbenchRefresh();
                }}
              />
            ) : null}
            <HiddenCourses
              backend={boot.workspace.session.backend}
              courses={workspace?.hiddenCourses ?? []}
              onRestored={restoreCourseToLibrary}
            />

            <View style={styles.card} onLayout={(event) => focusImport("video", event.nativeEvent.layout.y)}>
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

            <View onLayout={(event) => focusImport("favorite", event.nativeEvent.layout.y)}>
              <FavoriteImporter
                backend={boot.workspace.session.backend}
                courses={boot.workspace.courses}
                shared={sharedFavorite}
                onShareConsumed={() => setSharedFavorite(null)}
                onChanged={handleWorkspaceChanged}
              />
            </View>
          </>
        ) : (
          <>
            {workspace ? (
              <TodayOverview workspace={workspace} busy={isBusy} onSelect={selectCourse} />
            ) : null}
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
                        {activePlanMode === "daily_episodes"
                          ? (activePlanParams?.dailyEpisodes ?? "—")
                          : activePlanMode
                            ? (activePlanParams?.dailyMinutes ?? "—")
                            : "—"}
                      </Text>
                      <Text style={styles.courseStatLabel}>
                        {activePlanMode &&
                        activePlanMode !== "daily_episodes"
                          ? "分钟 / 天"
                          : "集 / 天"}
                      </Text>
                    </View>
                  </View>

                  {workspace.course.sequenceGap &&
                  activePlanMode === "daily_episodes" ? (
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

                  {forecast?.estimatedEndDate ? (
                    <Text style={forecast.comparison?.shouldWarn ? styles.warningText : styles.footnote}
                      testID="course-forecast">
                      近 7 天速度预计 {forecast.estimatedEndDate} 完成 · {forecast.comparison?.label}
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

            {workspace?.course && workspace.session.backend.baselines ? (
              <View>
                <ActionButton
                  testID="baseline-toggle"
                  tone="secondary"
                  label={baselineCourse === workspace.course.id ? "收起已看设置" : "批量设置已看范围"}
                  disabled={isBusy}
                  onPress={() => setBaselineCourse(baselineCourse === selectedId ? null : selectedId ?? null)}
                />
                {baselineCourse === workspace.course.id ? (
                  <BaselineEditor
                    key={workspace.course.id}
                    backend={workspace.session.backend}
                    course={workspace.course}
                    onChanged={handleWorkspaceChanged}
                  />
                ) : null}
              </View>
            ) : null}
            {workspace?.course ? (
              <View style={styles.card}
                onLayout={({ nativeEvent }) => {
                  if (jumpToEditor.current !== selectedId) return;
                  jumpToEditor.current = null;
                  const y = nativeEvent.layout.y;
                  requestAnimationFrame(() => scrollRef.current?.scrollTo({ y, animated: true }));
                }}>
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
                      label="计划模式"
                      value={planModeLabel(activePlanMode)}
                    />
                    {activePlanMode === "daily_minutes" ? (
                      <InfoRow
                        label="每天分钟"
                        value={
                          activePlanParams?.dailyMinutes === null ||
                          activePlanParams?.dailyMinutes === undefined
                            ? "未设置"
                            : `${activePlanParams.dailyMinutes} 分钟/天`
                        }
                      />
                    ) : null}
                    {activePlanMode === "daily_episodes" ? (
                      <InfoRow
                        label="每天集数"
                        value={
                          activePlan.dailyEpisodes === null
                            ? "未设置"
                            : `${activePlan.dailyEpisodes} 集/天`
                        }
                      />
                    ) : null}
                    {activePlanMode === "deadline" ? (
                      <>
                        <InfoRow
                          label="最晚学完日"
                          value={activePlanParams?.deadline ?? "未设置"}
                        />
                        <InfoRow
                          label="每天分钟上限"
                          value={
                            activePlanParams?.maxDailyMinutes === null ||
                            activePlanParams?.maxDailyMinutes === undefined
                              ? "未设置"
                              : `${activePlanParams.maxDailyMinutes} 分钟/天`
                          }
                        />
                        <InfoRow
                          label="生效每天分钟"
                          value={
                            activePlanParams?.dailyMinutes === null ||
                            activePlanParams?.dailyMinutes === undefined
                              ? "未设置"
                              : `${activePlanParams.dailyMinutes} 分钟/天`
                          }
                        />
                      </>
                    ) : null}
                    {activePlanParams?.speed !== null &&
                    activePlanParams?.speed !== undefined ? (
                      <InfoRow
                        label="倍速"
                        value={`${activePlanParams.speed}×`}
                      />
                    ) : null}
                    {activePlanParams?.noteFactor !== null &&
                    activePlanParams?.noteFactor !== undefined ? (
                      <InfoRow
                        label="笔记系数"
                        value={String(activePlanParams.noteFactor)}
                      />
                    ) : null}
                    <InfoRow
                      label="每周休息日"
                      value={formatRestWeekdays(
                        activePlanParams?.restWeekdays ?? [],
                      )}
                    />
                    <InfoRow
                      label="单次跳过日期"
                      value={
                        (activePlanParams?.skipDates ?? []).length === 0
                          ? "无"
                          : (activePlanParams?.skipDates ?? []).join("、")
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
                    ? "已有生效计划，已回填生效参数。选择模式并调整参数后先预览，确认应用会保留已完成/已跳过任务，从今天起重排未完成任务。"
                    : `为「${workspace.course.title}」选择计划模式并填写参数，预览每天的任务后再确认应用。`}
                </Text>

                <PlanOptions editor={planEditor} disabled={isBusy} />

                <View style={styles.buttonSpacer} />
                <ActionButton
                  disabled={isBusy || !planInputValid}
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
                    planPreview.courseId !== workspace.course.id ||
                    !planPreview.coverageOk ||
                    (!planPreview.feasible && !acceptOverdue) ||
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

                {planPreview &&
                !planPreview.feasible &&
                planPreviewMode === "deadline" ? (
                  <View
                    style={styles.overdueAcceptBox}
                    testID="overdue-accept-box"
                  >
                    <Text style={styles.warningText}>
                      该计划无法在截止日期前完成，仍会按每天分钟上限排出全部任务。
                    </Text>
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityState={{
                        checked: acceptOverdue,
                        disabled: isBusy,
                      }}
                      disabled={isBusy}
                      onPress={() => setAcceptOverdue(!acceptOverdue)}
                      style={({ pressed }) => [
                        styles.acceptCheckboxRow,
                        pressed && !isBusy && styles.buttonPressed,
                      ]}
                      testID="accept-overdue-checkbox"
                    >
                      <Text style={styles.acceptCheckboxText}>
                        {acceptOverdue ? "☑" : "☐"} 接受超期任务
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                {planPreview ? (
                  <View style={styles.detailBox}>
                    <Text style={styles.subheading} testID="plan-preview-panel">
                      {planPreview.isReplan
                        ? "重新排期预览"
                        : "计划预览"}{" "}
                      · {planModeLabel(planPreviewMode)}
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
                    {planPreviewMode === "deadline" ? (
                      <InfoRow
                        label="所需最低预算"
                        value={
                          planPreviewRequiredDailyMinutes === null
                            ? "当前目标无法达成"
                            : `${planPreviewRequiredDailyMinutes} 分钟/天`
                        }
                      />
                    ) : null}
                    {planPreviewMode === "daily_minutes" ||
                    planPreviewMode === "deadline" ? (
                      <InfoRow
                        label="实际采用预算"
                        value={
                          planPreviewEffectiveDailyMinutes === null
                            ? "—"
                            : `${planPreviewEffectiveDailyMinutes} 分钟/天`
                        }
                      />
                    ) : null}
                    <InfoRow
                      label="预计结束日"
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
                    {planPreviewMode === "deadline" ? (
                      <InfoRow
                        label="超期项"
                        value={`${planPreviewOverdueTasks.length} 个`}
                      />
                    ) : null}
                    {planPreviewMode === "deadline" &&
                    !planPreview.feasible ? (
                      <Text style={styles.validationText}>
                        当前目标无法达成：按每天分钟上限无法在截止日期前学完。可放宽截止日期、提高每天上限，或勾选“接受超期任务”后保存。
                      </Text>
                    ) : null}
                    <Text style={styles.smallLabel}>计划警告</Text>
                    <WarningList warnings={planPreview.warnings} />

                    <Text style={styles.daysHeading}>
                      {showAllPlanPreviewDays
                        ? `全部 ${planPreview.days.length} 天`
                        : `前 ${Math.min(3, planPreview.days.length)} 天（共 ${planPreview.days.length} 天）`}
                    </Text>
                    {planPreview.days.length > 3 ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setShowAllPlanPreviewDays((value) => !value)
                        }
                        style={({ pressed }) =>
                          pressed && styles.buttonPressed
                        }
                        testID="plan-preview-toggle-days"
                      >
                        <Text style={styles.previewToggleText}>
                          {showAllPlanPreviewDays
                            ? "收起后 3 天"
                            : `展开全部 ${planPreview.days.length} 天`}
                        </Text>
                      </Pressable>
                    ) : null}
                    {(showAllPlanPreviewDays
                      ? planPreview.days
                      : planPreview.days.slice(0, 3)
                    ).map((day) => (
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
                        {day.tasks.map((task, index) => {
                          const taskView =
                            task;
                          const episodeIndex =
                            taskView.episodeIndex ??
                            taskView.index ??
                            index + 1;
                          const episodeTitle =
                            taskView.episodeTitle ??
                            taskView.title ??
                            "未命名";
                          const plannedMinutes =
                            taskView.minutes ??
                            taskView.plannedMinutes ??
                            0;
                          return (
                            <View
                              key={`${day.date}-${task.episodeId}-${index}`}
                              style={styles.previewTask}
                            >
                              <Text style={styles.previewTaskTitle}>
                                第 {episodeIndex} 集 ·{" "}
                                {episodeTitle || "未命名"}
                              </Text>
                              <Text style={styles.previewTaskMeta}>
                                {task.startSec}–{task.endSec} 秒 ·{" "}
                                {plannedMinutes} 分钟
                                {taskView.overdue ? " · 超期" : ""}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    ))}
                    <View style={styles.previewActionRow}>
                      <ActionButton
                        disabled={isBusy}
                        label="取消预览"
                        onPress={resetPlanFlow}
                        testID="plan-preview-cancel-button"
                        tone="secondary"
                      />
                    </View>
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

            {workspace?.course &&
            (activePlanMode === null ||
              activePlanMode === "daily_episodes") ? (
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
                    {activePlanMode === null ||
                    activePlanMode === "daily_episodes"
                      ? "当天已完成的集占用当天集数额度；已完成记录会保留在今日。"
                      : "分钟型计划按片段完成，每张任务卡只记录对应的起止区间。"}
                  </Text>

                  {todayError ? (
                    <View style={styles.blockSpacer}>
                      <ErrorNotice error={todayError} />
                      <ActionButton
                        label="重新读取任务"
                        onPress={todayTasks.retryRead}
                        disabled={isBusy}
                        testID="today-retry-read"
                      />
                    </View>
                  ) : null}

                  {courseWarnings.length > 0 ? (
                    <View style={styles.blockSpacer}>
                      <Text style={styles.smallLabel}>今日警告</Text>
                      <WarningList warnings={courseWarnings} />
                    </View>
                  ) : null}

                  {hasNonEpisodeOverdueTasks ? (
                    <View
                      style={styles.overdueReplanBox}
                      testID="overdue-replan-banner"
                    >
                      <Text style={styles.warningText}>
                        当前计划有逾期任务。{planModeLabel(activePlanMode)}
                        计划不会自动顺延，请手动重新排期。
                      </Text>
                      <View style={styles.blockSpacer}>
                        <ActionButton
                          disabled={isBusy}
                          label="预览重新排期"
                          loading={busyKey === "plan-preview"}
                          loadingLabel="计算中…"
                          onPress={() => {
                            void previewPlan();
                          }}
                          testID="overdue-replan-button"
                          tone="secondary"
                        />
                      </View>
                    </View>
                  ) : null}

                  {courseTasks.length === 0 ? (
                    <Text style={styles.emptyText}>
                      {activePlanMode === null ||
                      activePlanMode === "daily_episodes"
                        ? "这门课今天没有安排任务。可在上方调整每天集数并重新排期，或用「加餐」往后多看几集。"
                        : "这门课今天没有安排任务。可在上方调整计划参数并重新排期。"}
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
                            label="起止位置"
                            value={`${task.startSec}–${task.endSec} 秒（${formatHms(task.startSec)}–${formatHms(task.endSec)}）`}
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
                              {activePlanMode !== null &&
                              activePlanMode !== "daily_episodes"
                                ? "请使用上方的手动重排入口。"
                                : ""}
                            </Text>
                          ) : null}

                          {task.status === "pending" ? (
                            <View style={styles.taskPrimaryActions}>
                              <View style={styles.flexButton}>
                                <ActionButton
                                  disabled={isBusy}
                                  label={
                                    activePlanMode === "daily_episodes"
                                      ? "看完了"
                                      : "完成本段"
                                  }
                                  loading={completeBusy}
                                  loadingLabel="保存中…"
                                  onPress={() => {
                                    void updateTask(task, "complete");
                                  }}
                                  testID="task-complete-button"
                                />
                              </View>
                              {activePlanMode === "daily_episodes" ? (
                                <View style={styles.flexButton}>
                                  <ActionButton
                                    disabled={isBusy}
                                    label="移到队尾"
                                    loading={deferBusy}
                                    loadingLabel="排队中…"
                                    onPress={() => {
                                      void updateTask(task, "defer");
                                    }}
                                    testID="task-defer-button"
                                    tone="secondary"
                                  />
                                </View>
                              ) : null}
                            </View>
                          ) : null}

                          {task.status === "pending" &&
                          activePlanMode === "daily_episodes" ? (
                            <Text style={styles.deferHint}>
                              移到队尾后，按每天集数重新安排待办。
                            </Text>
                          ) : null}
                          {task.status === "pending" &&
                          activePlanMode !== null &&
                          activePlanMode !== "daily_episodes" ? (
                            <Text style={styles.deferHint}>
                              完成本段只记录这张任务卡的观看区间。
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
        <SharedImport
          busy={isBusy}
          onVideo={(url) => openShared("video", url)}
          onFavorite={(url) => openShared("favorite", url)}
        />
      ) : null}
      {screen === "study" && todayTasks.undoLabel ? (
        <View style={styles.undoRow} testID="completion-notice">
          <Text style={styles.undoText} numberOfLines={2} accessibilityLiveRegion="polite">
            {todayTasks.undoLabel}
          </Text>
          <Pressable accessibilityRole="button" onPress={todayTasks.confirmUndo}
            disabled={isBusy} testID="completion-undo" hitSlop={8}>
            <Text style={styles.undoLink}>撤销</Text>
          </Pressable>
        </View>
      ) : null}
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
            onPress={() => {
              setHistoryDate(undefined);
              setScreen("calendar");
            }}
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

const useStyles = makeStyles({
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
  undoRow: {
    backgroundColor: "#164E46",
    paddingHorizontal: 20,
    minHeight: 54,
    gap: 16,
    alignItems: "center",
    flexDirection: "row",
  },
  undoText: { flex: 1, color: "#FFFFFF", fontSize: 14 },
  undoLink: { color: "#FFE6A5", fontWeight: "700", paddingVertical: 14 },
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
  overdueAcceptBox: {
    backgroundColor: "#FFF6E5",
    borderColor: "#E8C98F",
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 12,
    padding: 11,
  },
  overdueReplanBox: {
    backgroundColor: "#FFF6E5",
    borderColor: "#E8C98F",
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 12,
    padding: 11,
  },
  acceptCheckboxRow: {
    backgroundColor: "#FFFDF8",
    borderColor: "#B97A17",
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  acceptCheckboxText: {
    color: "#6D4A1B",
    fontSize: 13,
    fontWeight: "700",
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
  previewToggleText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 3,
  },
  previewActionRow: {
    marginTop: 10,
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
