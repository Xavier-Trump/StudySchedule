import { makeStyles } from "../theme.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  isBackendError,
  type BackendServices,
  type CatchUpOverdueResultDTO,
  type CourseDetailDTO,
  type ExtraPreviewDTO,
  type ScheduleDayDTO,
  type ScheduleWarning,
  type TaskDTO,
} from "../../backend/src/index.ts";
import { isCalendarWorkday } from "../../backend/src/services/queue.ts";

interface ScheduleWorkbenchProps {
  backend: BackendServices;
  course: CourseDetailDTO;
  today: string;
  refreshToken: number;
  onChanged: () => Promise<void>;
  onCatchUpRequired: () => Promise<CatchUpOverdueResultDTO>;
}

interface UiError {
  code: string;
  message: string;
}

interface BoardDay {
  date: string;
  tasks: TaskDTO[];
}

type BusyKey =
  | "extra-preview"
  | "extra-apply"
  | `move:${string}`
  | "move-catchup";

const MIN_EXTRA_COUNT = 1;
const MAX_EXTRA_COUNT = 50;
const MAX_BOARD_DAYS = 7;
const BOARD_LOOKAHEAD_DAYS = 20;
const LONG_PRESS_MS = 350;
const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function toUiError(error: unknown): UiError {
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      code?: unknown;
      message?: unknown;
      name?: unknown;
    };
    if (typeof candidate.code === "string" && candidate.code) {
      return {
        code: candidate.code,
        message:
          typeof candidate.message === "string" && candidate.message
            ? candidate.message
            : "操作失败，请重试。",
      };
    }
    if (typeof candidate.message === "string" && candidate.message) {
      return {
        code:
          typeof candidate.name === "string" && candidate.name
            ? candidate.name
            : "ERROR",
        message: candidate.message,
      };
    }
  }
  if (typeof error === "string" && error) {
    return { code: "UNKNOWN", message: error };
  }
  return { code: "UNKNOWN", message: String(error) };
}

function normalizeRestWeekdays(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (weekday): weekday is number =>
      typeof weekday === "number" &&
      Number.isInteger(weekday) &&
      weekday >= 1 &&
      weekday <= 7,
  );
}

function normalizeSkipDates(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (date): date is string => typeof date === "string",
  );
}

function addDays(date: string, days: number): string {
  const parts = date.split("-").map(Number);
  const year = parts[0] ?? 0;
  const month = parts[1] ?? 1;
  const day = parts[2] ?? 1;
  const next = new Date(Date.UTC(year, month - 1, day + days));
  const nextYear = next.getUTCFullYear();
  const nextMonth = String(next.getUTCMonth() + 1).padStart(2, "0");
  const nextDay = String(next.getUTCDate()).padStart(2, "0");
  return `${nextYear}-${nextMonth}-${nextDay}`;
}

function formatDateLabel(date: string): string {
  const parts = date.split("-").map(Number);
  const year = parts[0] ?? 0;
  const month = parts[1] ?? 1;
  const day = parts[2] ?? 1;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return `${month}/${day} ${WEEKDAY_LABELS[weekday] ?? ""}`;
}

function parseExtraCount(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const count = Number(trimmed);
  if (
    !Number.isInteger(count) ||
    count < MIN_EXTRA_COUNT ||
    count > MAX_EXTRA_COUNT
  ) {
    return null;
  }
  return count;
}

function clampExtraCount(value: number): number {
  if (!Number.isFinite(value)) return MIN_EXTRA_COUNT;
  return Math.min(
    MAX_EXTRA_COUNT,
    Math.max(MIN_EXTRA_COUNT, Math.round(value)),
  );
}

function taskStatusLabel(status: TaskDTO["status"]): string {
  if (status === "done") return "已完成";
  if (status === "skipped") return "已跳过";
  if (status === "pending") return "待完成";
  return status;
}

function findPreviewDay(
  preview: ExtraPreviewDTO,
): ScheduleDayDTO | undefined {
  return preview.days.find((day) => day.date === preview.targetDate);
}

function ErrorBox({ error }: { error: UiError }) {
  const styles = useStyles();
  return (
    <View style={styles.errorBox}>
      <Text style={styles.errorCode}>{error.code}</Text>
      <Text style={styles.errorMessage}>{error.message}</Text>
    </View>
  );
}

function PreviewWarnings({ warnings }: { warnings: ScheduleWarning[] }) {
  const styles = useStyles();
  if (warnings.length === 0) return null;
  return (
    <View style={styles.previewWarnings}>
      {warnings.slice(0, 3).map((warning, index) => (
        <Text
          key={`${warning.code}-${index}`}
          style={styles.previewWarningText}
        >
          {warning.code} · {warning.message}
        </Text>
      ))}
      {warnings.length > 3 ? (
        <Text style={styles.previewWarningText}>
          还有 {warnings.length - 3} 条提示。
        </Text>
      ) : null}
    </View>
  );
}

interface ActionButtonProps {
  label: string;
  loadingLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  secondary?: boolean;
  testID?: string;
  onPress: () => void;
}

function ActionButton({
  label,
  loadingLabel,
  loading = false,
  disabled = false,
  secondary = false,
  testID,
  onPress,
}: ActionButtonProps) {
  const styles = useStyles();
  const blocked = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionButton,
        secondary ? styles.actionSecondary : styles.actionPrimary,
        blocked ? styles.actionDisabled : null,
        pressed && !blocked ? styles.actionPressed : null,
      ]}
      testID={testID}
    >
      {loading ? (
        <ActivityIndicator
          color={secondary ? "#164E46" : "#FFFDF8"}
          size="small"
        />
      ) : null}
      <Text
        style={[
          styles.actionText,
          secondary ? styles.actionTextSecondary : null,
        ]}
      >
        {loading ? (loadingLabel ?? "处理中…") : label}
      </Text>
    </Pressable>
  );
}
interface PendingTaskCardProps {
  task: TaskDTO;
  selected: boolean;
  moveDisabled: boolean;
  onSelect: (task: TaskDTO) => void;
}

function PendingTaskCard({
  task,
  selected,
  moveDisabled,
  onSelect,
}: PendingTaskCardProps) {
  const styles = useStyles();
  return (
    <View
      style={[styles.taskCard, selected ? styles.taskCardSelected : null]}
      testID={`movable-task-${task.id}`}
    >
      <Pressable
        accessibilityHint="长按选中后，点目标日期即可移动；点按不会移动"
        accessibilityLabel={`第 ${task.episodeIndex} 集，长按选中后调整日期`}
        accessibilityRole="button"
        delayLongPress={LONG_PRESS_MS}
        disabled={moveDisabled}
        onLongPress={() => onSelect(task)}
        onPress={() => undefined}
        style={({ pressed }) => [
          styles.taskBody,
          pressed && !moveDisabled ? styles.taskPressed : null,
        ]}
        testID={`task-press-${task.id}`}
      >
        <View style={styles.taskHeader}>
          <Text style={styles.taskTitle}>
            第 {task.episodeIndex} 集 · {task.episodeTitle || "未命名"}
          </Text>
          <Text style={[styles.statusBadge, styles.statusPending]}>
            {taskStatusLabel(task.status)}
          </Text>
        </View>
        <Text style={styles.taskMeta}>
          {task.plannedMinutes} 分钟 · {task.startSec}–{task.endSec} 秒
        </Text>
        <Text style={styles.selectHintText}>
          {selected ? "已选中，点其他日期完成移动" : "长按选中，再点目标日期"}
        </Text>
      </Pressable>
    </View>
  );
}


function StaticTaskCard({ task }: { task: TaskDTO }) {
  const styles = useStyles();
  const completed = task.status === "done";
  return (
    <View style={[styles.taskCard, styles.taskCardStatic]}>
      <View style={styles.taskHeader}>
        <Text style={styles.taskTitle}>
          第 {task.episodeIndex} 集 · {task.episodeTitle || "未命名"}
        </Text>
        <Text
          style={[
            styles.statusBadge,
            completed ? styles.statusDone : styles.statusSkipped,
          ]}
        >
          {taskStatusLabel(task.status)}
        </Text>
      </View>
      <Text style={styles.taskMeta}>
        {task.plannedMinutes} 分钟 · {task.startSec}–{task.endSec} 秒
      </Text>
    </View>
  );
}

export default function ScheduleWorkbench({
  backend,
  course,
  today,
  refreshToken,
  onChanged,
  onCatchUpRequired,
}: ScheduleWorkbenchProps) {
  const styles = useStyles();
  const activePlan = course.activePlan;
  const activePlanId = activePlan?.id ?? null;
  const dailyEpisodes = activePlan?.dailyEpisodes ?? null;
  const workdayCalendar = useMemo(
    () => ({
      dailyEpisodes: dailyEpisodes ?? 0,
      restWeekdays: normalizeRestWeekdays(activePlan?.restWeekdays),
      skipDates: normalizeSkipDates(activePlan?.skipDates),
    }),
    [activePlan?.restWeekdays, activePlan?.skipDates, dailyEpisodes],
  );

  const [extraCountText, setExtraCountText] = useState("1");
  const [extraPreview, setExtraPreview] = useState<ExtraPreviewDTO | null>(
    null,
  );
  const [extraError, setExtraError] = useState<UiError | null>(null);
  const [moveError, setMoveError] = useState<UiError | null>(null);
  const [moveNotice, setMoveNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyKey | null>(null);
  const [boardDays, setBoardDays] = useState<BoardDay[]>([]);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState<UiError | null>(null);
  const [selectedTask, setSelectedTask] = useState<TaskDTO | null>(null);
  const [moveSuccessNotice, setMoveSuccessNotice] = useState<string | null>(
    null,
  );

  const mountedRef = useRef(true);
  const busyRef = useRef<BusyKey | null>(null);
  const requestSerialRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const beginBusy = useCallback((key: BusyKey): boolean => {
    if (busyRef.current !== null) return false;
    busyRef.current = key;
    setBusy(key);
    return true;
  }, []);

  const finishBusy = useCallback((key: BusyKey): void => {
    if (busyRef.current !== key) return;
    busyRef.current = null;
    if (mountedRef.current) setBusy(null);
  }, []);

  const loadBoard = useCallback(async (): Promise<void> => {
    if (!mountedRef.current) return;
    const serial = requestSerialRef.current + 1;
    requestSerialRef.current = serial;

    if (!activePlanId) {
      setBoardDays([]);
      setBoardLoading(false);
      setBoardError(null);
      return;
    }

    setBoardLoading(true);
    setBoardError(null);
    try {
      const workdays: string[] = [];
      for (
        let offset = 0;
        offset <= BOARD_LOOKAHEAD_DAYS &&
        workdays.length < MAX_BOARD_DAYS;
        offset += 1
      ) {
        const date = addDays(today, offset);
        if (isCalendarWorkday(date, workdayCalendar)) {
          workdays.push(date);
        }
      }
      const loadedDays = await Promise.all(
        workdays.map(async (date) => ({
          date,
          view: await backend.day.get(date),
        })),
      );
      if (!mountedRef.current || serial !== requestSerialRef.current) return;
      const nextDays = loadedDays.map((loaded) => ({
        date: loaded.date,
        tasks: loaded.view.tasks.filter(
          (task) =>
            task.courseId === course.id && task.planId === activePlanId,
        ),
      }));
      setBoardDays(nextDays);
    } catch (error) {
      if (!mountedRef.current || serial !== requestSerialRef.current) return;
      setBoardDays([]);
      setBoardError(toUiError(error));
    } finally {
      if (mountedRef.current && serial === requestSerialRef.current) {
        setBoardLoading(false);
      }
    }
  }, [activePlanId, backend, course.id, today, workdayCalendar]);

  useEffect(() => {
    if (!activePlanId) {
      requestSerialRef.current += 1;
      setBoardDays([]);
      setBoardError(null);
      setBoardLoading(false);
      setSelectedTask(null);
      return;
    }
    void loadBoard();
  }, [activePlanId, loadBoard, refreshToken]);

  const refreshAfterChange = useCallback(async (): Promise<void> => {
    try {
      await onChanged();
    } catch (error) {
      await loadBoard();
      throw new Error(
        `操作已保存，但刷新工作区失败：${toUiError(error).message}`,
      );
    }
    await loadBoard();
  }, [loadBoard, onChanged]);

  useEffect(() => {
    setExtraPreview(null);
    setExtraError(null);
    setMoveError(null);
    setSelectedTask(null);
    setMoveSuccessNotice(null);
  }, [activePlanId, course.id, course.version, today, refreshToken]);

  useEffect(() => {
    setMoveNotice(null);
  }, [activePlanId, course.id]);

  const applyMove = useCallback(
    async (task: TaskDTO, targetDate: string): Promise<void> => {
      if (targetDate === task.scheduledDate) {
        setSelectedTask(null);
        return;
      }
      const key: BusyKey = `move:${task.id}`;
      if (!beginBusy(key)) return;
      setMoveError(null);
      setMoveNotice(null);
      setMoveSuccessNotice(null);
      try {
        const preview = await backend.schedule.previewMove(
          task.id,
          targetDate,
        );
        const result = await backend.schedule.apply(
          preview.changeId,
          preview.courseVersion,
        );
        if (mountedRef.current) {
          setSelectedTask(null);
          setMoveSuccessNotice(
            result.affectedTaskCount <= 1
              ? `已移到 ${targetDate}。`
              : `已移到 ${targetDate}，后续 ${result.affectedTaskCount - 1} 个待办同步顺移。`,
          );
        }
        await refreshAfterChange();
      } catch (error) {
        if (
          isBackendError(error) &&
          error.code === "VALIDATION_FAILED" &&
          error.details?.reason === "CATCH_UP_REQUIRED"
        ) {
          try {
            const catchUp = await onCatchUpRequired();
            const notice =
              catchUp.skippedPlans.length > 0
                ? "存在无法自动顺延的逾期任务，请重新排期后再选择日期。"
                : "已自动顺延逾期任务，请重新长按选中后再选日期。";
            if (!mountedRef.current) return;
            setSelectedTask(null);
            setMoveNotice(notice);
          } catch (recoveryError) {
            if (mountedRef.current) {
              setMoveError(toUiError(recoveryError));
            }
          }
        } else if (mountedRef.current) {
          setMoveError(toUiError(error));
        }
      } finally {
        finishBusy(key);
      }
    },
    [
      backend,
      beginBusy,
      finishBusy,
      onCatchUpRequired,
      refreshAfterChange,
    ],
  );

  const selectTask = useCallback((task: TaskDTO): void => {
    if (busyRef.current !== null) return;
    setMoveError(null);
    setMoveNotice(null);
    setMoveSuccessNotice(null);
    setSelectedTask((current) => (current?.id === task.id ? null : task));
  }, []);

  const cancelSelection = useCallback((): void => {
    if (busyRef.current !== null) return;
    setSelectedTask(null);
  }, []);

  const handleExtraCountChange = useCallback((value: string): void => {
    const digits = value.replace(/[^0-9]/g, "").slice(0, 2);
    setExtraCountText(
      digits === "" ? "" : String(clampExtraCount(Number(digits))),
    );
    setExtraPreview(null);
    setExtraError(null);
  }, []);

  const adjustExtraCount = useCallback(
    (delta: number): void => {
      const current = parseExtraCount(extraCountText) ?? MIN_EXTRA_COUNT;
      setExtraCountText(String(clampExtraCount(current + delta)));
      setExtraPreview(null);
      setExtraError(null);
    },
    [extraCountText],
  );

  const normalizeExtraCount = useCallback((): void => {
    const parsed = parseExtraCount(extraCountText);
    const numeric = Number(extraCountText);
    setExtraCountText(
      String(
        parsed ??
          clampExtraCount(Number.isFinite(numeric) ? numeric : 1),
      ),
    );
  }, [extraCountText]);

  const handlePreviewExtra = useCallback(async (): Promise<void> => {
    if (!activePlan || busyRef.current !== null) {
      return;
    }
    const count = parseExtraCount(extraCountText);
    if (count === null) {
      setExtraPreview(null);
      setExtraError({
        code: "INVALID_COUNT",
        message: `加餐数量必须是 ${MIN_EXTRA_COUNT} 到 ${MAX_EXTRA_COUNT} 的整数。`,
      });
      return;
    }
    if (!beginBusy("extra-preview")) return;
    setExtraPreview(null);
    setExtraError(null);
    try {
      const preview = await backend.schedule.previewExtra(course.id, count);
      if (mountedRef.current) setExtraPreview(preview);
    } catch (error) {
      if (mountedRef.current) setExtraError(toUiError(error));
    } finally {
      finishBusy("extra-preview");
    }
  }, [
    activePlan,
    backend,
    beginBusy,
    course.id,
    extraCountText,
    finishBusy,
  ]);

  const confirmExtra = useCallback(async (): Promise<void> => {
    if (!extraPreview || busyRef.current !== null) {
      return;
    }
    const preview = extraPreview;
    if (!beginBusy("extra-apply")) return;
    setExtraError(null);
    try {
      await backend.schedule.apply(
        preview.changeId,
        preview.courseVersion,
      );
      if (mountedRef.current) {
        setExtraPreview(null);
        setMoveError(null);
      }
      await refreshAfterChange();
    } catch (error) {
      if (mountedRef.current) {
        setExtraPreview(null);
        setExtraError(toUiError(error));
      }
    } finally {
      finishBusy("extra-apply");
    }
  }, [
    backend,
    beginBusy,
    extraPreview,
    finishBusy,
    refreshAfterChange,
  ]);

  const actionsDisabled = busy !== null || boardLoading;
  const hasPending = boardDays.some((day) =>
    day.tasks.some((task) => task.status === "pending"),
  );
  const currentExtraCount =
    parseExtraCount(extraCountText) ?? MIN_EXTRA_COUNT;
  const extraTargetDay = extraPreview
    ? findPreviewDay(extraPreview)
    : undefined;
  const dailyEpisodesLabel =
    dailyEpisodes === null ? "未设置" : `${dailyEpisodes} 集/日`;

  if (!activePlan) {
    return (
      <View style={styles.root}>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>排期工作台</Text>
          <Text style={styles.emptyText}>
            当前课程还没有生效计划。应用每日集数计划后，才能排期和调整任务日期。
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>临时加餐</Text>
        <Text style={styles.bodyText}>
          只临时增加今天 {currentExtraCount} 集，不改每日基准。
        </Text>
        <View style={styles.stepperRow}>
          <Pressable
            accessibilityLabel="减少加餐数量"
            accessibilityRole="button"
            disabled={actionsDisabled}
            onPress={() => adjustExtraCount(-1)}
            style={({ pressed }) => [
              styles.stepperButton,
              actionsDisabled ? styles.actionDisabled : null,
              pressed && !actionsDisabled ? styles.actionPressed : null,
            ]}
          >
            <Text style={styles.stepperButtonText}>−</Text>
          </Pressable>
          <TextInput
            accessibilityLabel="加餐集数"
            editable={!actionsDisabled}
            keyboardType="number-pad"
            maxLength={2}
            onBlur={normalizeExtraCount}
            onChangeText={handleExtraCountChange}
            selectTextOnFocus
            style={styles.extraInput}
            testID="extra-count-input"
            value={extraCountText}
          />
          <Pressable
            accessibilityLabel="增加加餐数量"
            accessibilityRole="button"
            disabled={actionsDisabled}
            onPress={() => adjustExtraCount(1)}
            style={({ pressed }) => [
              styles.stepperButton,
              actionsDisabled ? styles.actionDisabled : null,
              pressed && !actionsDisabled ? styles.actionPressed : null,
            ]}
          >
            <Text style={styles.stepperButtonText}>+</Text>
          </Pressable>
        </View>
        <Text style={styles.footnote}>
          可在 {MIN_EXTRA_COUNT}–{MAX_EXTRA_COUNT} 集之间选择。预览不会改动数据。
        </Text>
        <ActionButton
          disabled={actionsDisabled}
          label={`预览加餐 ${currentExtraCount} 集`}
          loading={busy === "extra-preview"}
          loadingLabel="生成预览…"
          onPress={() => {
            void handlePreviewExtra();
          }}
          testID="extra-preview-button"
        />

        {extraError ? (
          <View style={styles.blockSpacer}>
            <ErrorBox error={extraError} />
          </View>
        ) : null}

        {extraPreview ? (
          <View style={styles.previewBox} testID="extra-preview">
            <Text style={styles.previewTitle}>加餐预览</Text>
            <Text style={styles.previewText}>
              目标日：{extraPreview.targetDate}
              {extraPreview.targetDate === today ? "（今天）" : ""}
            </Text>
            <Text style={styles.previewText}>
              目标日将排 {extraTargetDay?.episodeCount ?? 0} 集，
              {(extraTargetDay?.overBy ?? 0) > 0
                ? `超过基准 ${extraTargetDay?.overBy ?? 0} 集`
                : "未超过每日基准"}
            </Text>
            <Text style={styles.previewText}>
              完成日期：{extraPreview.finishDate}
            </Text>
            <Text style={styles.previewText}>
              会变动的任务数：{extraPreview.changedTaskIds.length} 个
            </Text>
            <Text style={styles.previewAccent}>
              只临时增加今天 {extraPreview.count} 集，不改每日基准。
            </Text>
            <PreviewWarnings warnings={extraPreview.warnings} />
            <View style={styles.buttonRow}>
              <View style={styles.flexButton}>
                <ActionButton
                  disabled={actionsDisabled}
                  label="确认加餐"
                  loading={busy === "extra-apply"}
                  loadingLabel="应用中…"
                  onPress={() => {
                    void confirmExtra();
                  }}
                  testID="extra-confirm-button"
                />
              </View>
              <View style={styles.flexButton}>
                <ActionButton
                  disabled={actionsDisabled}
                  label="取消预览"
                  onPress={() => {
                    setExtraPreview(null);
                    setExtraError(null);
                  }}
                  secondary
                />
              </View>
            </View>
          </View>
        ) : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>调整任务日期</Text>
        <Text style={styles.bodyText}>
          长按待办卡片选中它，再点目标日期的“移到这里”，会直接移动并顺移后续待办。点按卡片不会移动。
        </Text>
        <View style={styles.totalsRow}>
          <Text style={styles.totalPill}>每日基准 {dailyEpisodesLabel}</Text>
          <Text style={styles.totalPill}>未来 {MAX_BOARD_DAYS} 个工作日</Text>
        </View>

        {boardLoading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color="#164E46" size="small" />
            <Text style={styles.loadingText}>加载日程中…</Text>
          </View>
        ) : null}

        {!boardLoading && boardError ? (
          <View style={styles.blockSpacer}>
            <ErrorBox error={boardError} />
            <View style={styles.retrySpacer}>
              <ActionButton
                disabled={actionsDisabled}
                label="重新加载日程"
                onPress={() => {
                  void loadBoard();
                }}
                secondary
              />
            </View>
          </View>
        ) : null}

        {!boardLoading && !boardError && !hasPending ? (
          <Text style={styles.emptyText}>
            当前生效计划没有可调整的 pending 任务。完成或新建计划后，这里会显示逐日日程板。
          </Text>
        ) : null}

        {!boardLoading && !boardError && hasPending ? (
          <>
            {selectedTask ? (
              <View style={styles.selectionBanner} testID="move-selection-banner">
                <View style={styles.selectionTextWrap}>
                  <Text style={styles.selectionTitle}>
                    已选中第 {selectedTask.episodeIndex} 集
                  </Text>
                  <Text style={styles.selectionHint}>
                    点目标日期的“移到这里”直接移动；再长按一次可取消。
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  onPress={cancelSelection}
                  style={styles.selectionCancel}
                  testID="move-selection-cancel"
                >
                  <Text style={styles.selectionCancelText}>取消</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.board} testID="schedule-board">
              {boardDays.map((day) => {
                const pendingCount = day.tasks.filter(
                  (task) => task.status === "pending",
                ).length;
                const canMoveHere =
                  selectedTask !== null &&
                  selectedTask.scheduledDate !== day.date;
                return (
                  <View
                    key={day.date}
                    style={[
                      styles.dropZone,
                      canMoveHere ? styles.dropZoneTarget : null,
                    ]}
                    testID={`drop-zone-${day.date}`}
                  >
                    <View style={styles.dayHeader}>
                      <View style={styles.dayHeaderText}>
                        <Text style={styles.dayDate}>
                          {formatDateLabel(day.date)}
                          {day.date === today ? " · 今天" : ""}
                        </Text>
                        <Text style={styles.dayMeta}>
                          基准 {dailyEpisodesLabel} · {pendingCount} 个待办
                        </Text>
                      </View>
                      {canMoveHere && selectedTask ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={actionsDisabled}
                          onPress={() => {
                            void applyMove(selectedTask, day.date);
                          }}
                          style={({ pressed }) => [
                            styles.dropButton,
                            actionsDisabled ? styles.dropButtonDisabled : null,
                            pressed && !actionsDisabled
                              ? styles.actionPressed
                              : null,
                          ]}
                          testID={`move-here-${day.date}`}
                        >
                          <Text style={styles.dropButtonText}>移到这里</Text>
                        </Pressable>
                      ) : null}
                    </View>

                    {day.tasks.length === 0 ? (
                      <Text style={styles.dayEmpty}>本日无任务</Text>
                    ) : (
                      day.tasks.map((task) =>
                        task.status === "pending" ? (
                          <PendingTaskCard
                            key={task.id}
                            moveDisabled={actionsDisabled}
                            onSelect={selectTask}
                            selected={selectedTask?.id === task.id}
                            task={task}
                          />
                        ) : (
                          <StaticTaskCard key={task.id} task={task} />
                        ),
                      )
                    )}
                  </View>
                );
              })}
            </View>

            {moveSuccessNotice ? (
              <Text
                style={styles.moveNoticeText}
                testID="move-success-notice"
              >
                {moveSuccessNotice}
              </Text>
            ) : null}

            {moveNotice ? (
              <Text
                style={styles.moveNoticeText}
                testID="move-catchup-notice"
              >
                {moveNotice}
              </Text>
            ) : null}

            {moveError ? (
              <View style={styles.blockSpacer}>
                <ErrorBox error={moveError} />
              </View>
            ) : null}

          </>
        ) : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    gap: 14,
  },
  card: {
    backgroundColor: "#FFFDF8",
    borderColor: "#DCD6C8",
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
  },
  sectionTitle: {
    color: "#17211E",
    fontSize: 18,
    fontWeight: "700",
    marginBottom: 6,
  },
  bodyText: {
    color: "#4A544F",
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 12,
  },
  footnote: {
    color: "#7A6A53",
    fontSize: 11,
    lineHeight: 17,
    marginBottom: 10,
    marginTop: 8,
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
    height: 42,
    justifyContent: "center",
    width: 48,
  },
  stepperButtonText: {
    color: "#164E46",
    fontSize: 22,
    fontWeight: "700",
  },
  extraInput: {
    backgroundColor: "#FFFDF8",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    flex: 1,
    fontSize: 19,
    fontWeight: "700",
    height: 42,
    paddingHorizontal: 8,
    textAlign: "center",
  },
  actionButton: {
    alignItems: "center",
    borderRadius: 10,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 42,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  actionPrimary: {
    backgroundColor: "#164E46",
  },
  actionSecondary: {
    backgroundColor: "#FFFDF8",
    borderColor: "#164E46",
    borderWidth: 1,
  },
  actionDisabled: {
    opacity: 0.45,
  },
  actionPressed: {
    opacity: 0.78,
  },
  actionText: {
    color: "#FFFDF8",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  actionTextSecondary: {
    color: "#164E46",
  },
  blockSpacer: {
    marginTop: 12,
  },
  retrySpacer: {
    marginTop: 8,
  },
  errorBox: {
    backgroundColor: "#FCEDEA",
    borderColor: "#E4B8AE",
    borderRadius: 9,
    borderWidth: 1,
    padding: 10,
  },
  errorCode: {
    color: "#8F2D1D",
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 3,
  },
  errorMessage: {
    color: "#7A2A1D",
    fontSize: 12,
    lineHeight: 18,
  },
  previewBox: {
    backgroundColor: "#F8F5ED",
    borderColor: "#DDD6C8",
    borderRadius: 11,
    borderWidth: 1,
    marginTop: 12,
    padding: 11,
  },
  previewTitle: {
    color: "#164E46",
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 7,
  },
  previewText: {
    color: "#35413C",
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 2,
  },
  moveNoticeText: {
    color: "#35413C",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 12,
  },
  previewAccent: {
    color: "#8A5311",
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 18,
    marginTop: 5,
  },
  previewRoute: {
    color: "#164E46",
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 19,
    marginBottom: 4,
  },
  previewWarnings: {
    backgroundColor: "#FFF6E5",
    borderLeftColor: "#B97A17",
    borderLeftWidth: 3,
    marginTop: 7,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  previewWarningText: {
    color: "#8A5311",
    fontSize: 11,
    lineHeight: 16,
  },
  buttonRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 10,
  },
  flexButton: {
    flex: 1,
  },
  totalsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
    marginBottom: 10,
  },
  totalPill: {
    backgroundColor: "#F2EEE3",
    borderRadius: 20,
    color: "#4A544F",
    fontSize: 11,
    fontWeight: "600",
    overflow: "hidden",
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  loadingRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 9,
    paddingVertical: 8,
  },
  loadingText: {
    color: "#66706B",
    fontSize: 12,
  },
  emptyText: {
    color: "#66706B",
    fontSize: 13,
    lineHeight: 20,
    marginTop: 8,
  },
  dropZone: {
    backgroundColor: "#FBF9F2",
    borderColor: "#DCD6C8",
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 10,
    padding: 10,
  },
  dropZoneTarget: {
    backgroundColor: "#E8F1ED",
    borderColor: "#164E46",
  },
  board: {
    width: "100%",
  },
  dayHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    marginBottom: 7,
  },
  dayHeaderText: {
    flex: 1,
  },
  dayDate: {
    color: "#24302C",
    fontSize: 13,
    fontWeight: "700",
  },
  dayMeta: {
    color: "#66706B",
    fontSize: 10,
    lineHeight: 15,
    marginTop: 2,
  },
  dropButton: {
    backgroundColor: "#164E46",
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  dropButtonDisabled: {
    backgroundColor: "#E9E6DF",
  },
  dropButtonText: {
    color: "#FFFDF8",
    fontSize: 10,
    fontWeight: "700",
  },
  dayEmpty: {
    color: "#7A857F",
    fontSize: 11,
    lineHeight: 16,
    paddingVertical: 4,
  },
  taskCard: {
    backgroundColor: "#FFFDF8",
    borderColor: "#D7D0C1",
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 7,
    padding: 9,
  },
  taskCardStatic: {
    opacity: 0.72,
  },
  taskBody: {
    flex: 1,
  },
  taskCardSelected: {
    borderColor: "#164E46",
    borderWidth: 2,
  },
  taskPressed: {
    opacity: 0.82,
  },
  selectionBanner: {
    alignItems: "center",
    backgroundColor: "#E8F1ED",
    borderColor: "#9FBDB2",
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  selectionTextWrap: {
    flex: 1,
  },
  selectionTitle: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  selectionHint: {
    color: "#4F6C63",
    fontSize: 10,
    lineHeight: 15,
    marginTop: 2,
  },
  selectionCancel: {
    borderColor: "#164E46",
    borderRadius: 7,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  selectionCancelText: {
    color: "#164E46",
    fontSize: 11,
    fontWeight: "700",
  },
  selectHintText: {
    color: "#8A8375",
    fontSize: 10,
    fontWeight: "600",
    marginTop: 6,
  },
  taskHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  taskTitle: {
    color: "#17211E",
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },
  taskMeta: {
    color: "#66706B",
    fontSize: 10,
    lineHeight: 15,
    marginTop: 4,
  },
  statusBadge: {
    borderRadius: 20,
    fontSize: 9,
    fontWeight: "700",
    overflow: "hidden",
    paddingHorizontal: 7,
    paddingVertical: 3,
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
  moveButton: {
    alignSelf: "flex-start",
    backgroundColor: "#EEF5F2",
    borderColor: "#C7D6D0",
    borderRadius: 7,
    borderWidth: 1,
    marginTop: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  moveButtonActive: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  moveButtonDisabled: {
    opacity: 0.45,
  },
  moveButtonText: {
    color: "#164E46",
    fontSize: 10,
    fontWeight: "700",
  },
  moveButtonTextActive: {
    color: "#FFFDF8",
  },
});
