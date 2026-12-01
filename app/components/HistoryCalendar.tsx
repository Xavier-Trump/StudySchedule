import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import type {
  BackendServices,
  CourseDetailDTO,
  CourseSummaryDTO,
} from "../../backend/src/index.ts";
import type {
  HistoryDayDTO,
  HistoryEntryDTO,
  HistoryRangeDTO,
} from "../../backend/src/services/history.ts";

interface HistoryCalendarProps {
  backend: BackendServices;
  course: CourseDetailDTO | null;
  today: string;
  onChanged: () => Promise<void>;
}

interface UiError {
  code: string;
  message: string;
}

interface IsoDateParts {
  year: number;
  month: number;
  day: number;
}

type ButtonTone = "primary" | "secondary" | "danger";

const COLORS = {
  background: "#FFFDF8",
  surface: "#FBF9F2",
  input: "#F8F5ED",
  border: "#DCD6C8",
  inputBorder: "#CFC8B9",
  primary: "#164E46",
  error: "#8F2D1D",
  warning: "#8A5311",
  text: "#17211E",
  muted: "#66706B",
  faint: "#8A928E",
} as const;

const WEEKDAY_HEADERS = ["日", "一", "二", "三", "四", "五", "六"] as const;
const WEEKDAY_LABELS = [
  "周日",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
] as const;
const DAY_SLOT_WIDTH = "14.285714%" as const;
const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

function formatHms(totalSeconds: number): string {
  const safeSeconds = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(
    seconds,
  ).padStart(2, "0")}`;
}

function formatCompactDuration(totalSeconds: number): string {
  const safeSeconds = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;
  if (safeSeconds >= 3600) {
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
  }
  if (safeSeconds >= 60) return `${Math.floor(safeSeconds / 60)}m`;
  return `${safeSeconds}s`;
}

function parseIsoDate(value: string): IsoDateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(
    2,
    "0",
  )}-${String(day).padStart(2, "0")}`;
}

function monthStartFor(date: string): string {
  const parts = parseIsoDate(date);
  if (!parts) return date;
  return formatIsoDate(parts.year, parts.month, 1);
}

function monthEndFor(monthStart: string): string {
  const parts = parseIsoDate(monthStart);
  if (!parts) return monthStart;
  const lastDay = new Date(Date.UTC(parts.year, parts.month, 0));
  return formatIsoDate(
    lastDay.getUTCFullYear(),
    lastDay.getUTCMonth() + 1,
    lastDay.getUTCDate(),
  );
}

function shiftMonth(monthStart: string, offset: number): string {
  const parts = parseIsoDate(monthStart);
  if (!parts) return monthStart;
  const shifted = new Date(
    Date.UTC(parts.year, parts.month - 1 + offset, 1),
  );
  return formatIsoDate(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    1,
  );
}

function buildMonthCells(monthStart: string): Array<string | null> {
  const parts = parseIsoDate(monthStart);
  if (!parts) return [];

  const firstWeekday = new Date(
    Date.UTC(parts.year, parts.month - 1, 1),
  ).getUTCDay();
  const daysInMonth = new Date(
    Date.UTC(parts.year, parts.month, 0),
  ).getUTCDate();
  const cells: Array<string | null> = [];

  for (let index = 0; index < firstWeekday; index += 1) {
    cells.push(null);
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(formatIsoDate(parts.year, parts.month, day));
  }
  while (cells.length % 7 !== 0) {
    cells.push(null);
  }

  return cells;
}

function formatMonthTitle(monthStart: string): string {
  const parts = parseIsoDate(monthStart);
  if (!parts) return monthStart;
  return `${parts.year}年${parts.month}月`;
}

function formatSelectedDateTitle(date: string): string {
  const parts = parseIsoDate(date);
  if (!parts) return date;
  const weekday = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day),
  ).getUTCDay();
  return `${parts.month}月${parts.day}日 · ${
    WEEKDAY_LABELS[weekday] ?? ""
  }`;
}

function parsePositiveInteger(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
  return parsed;
}

function buildDateDrafts(range: HistoryRangeDTO): Record<string, string> {
  const drafts: Record<string, string> = {};
  for (const day of range.days) {
    for (const entry of day.entries) {
      drafts[entry.id] = entry.watchedOn;
    }
  }
  return drafts;
}

function toUiError(error: unknown): UiError {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    const candidate = error as { code: string; message?: unknown };
    return {
      code: candidate.code,
      message:
        typeof candidate.message === "string"
          ? candidate.message
          : String(error),
    };
  }
  if (error instanceof Error) {
    return {
      code: error.name || "ERROR",
      message: error.message || String(error),
    };
  }
  return { code: "UNKNOWN", message: String(error) };
}

function CalendarButton({
  testID,
  label,
  loadingLabel = "处理中…",
  loading = false,
  disabled = false,
  compact = false,
  tone = "primary",
  onPress,
}: {
  testID: string;
  label: string;
  loadingLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  compact?: boolean;
  tone?: ButtonTone;
  onPress: () => void;
}) {
  const blocked = disabled || loading;
  const spinnerColor =
    tone === "primary"
      ? COLORS.background
      : tone === "secondary"
        ? COLORS.primary
        : COLORS.error;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: blocked }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        compact && styles.buttonCompact,
        tone === "primary" && styles.buttonPrimary,
        tone === "secondary" && styles.buttonSecondary,
        tone === "danger" && styles.buttonDanger,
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
          styles.buttonText,
          compact && styles.buttonTextCompact,
          tone === "secondary" && styles.buttonTextSecondary,
          tone === "danger" && styles.buttonTextDanger,
        ]}
      >
        {loading ? loadingLabel : label}
      </Text>
    </Pressable>
  );
}

function InlineError({ error }: { error: UiError }) {
  return (
    <View style={styles.errorBox}>
      <Text selectable style={styles.errorCode}>
        错误码：{error.code}
      </Text>
      <Text selectable style={styles.errorMessage}>
        {error.message}
      </Text>
    </View>
  );
}

export default function HistoryCalendar({
  backend,
  course,
  today,
  onChanged,
}: HistoryCalendarProps) {
  const [monthStart, setMonthStart] = useState(() => monthStartFor(today));
  const [selectedDate, setSelectedDate] = useState(today);
  const [range, setRange] = useState<HistoryRangeDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<UiError | null>(null);
  const [pageError, setPageError] = useState<UiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [entryErrors, setEntryErrors] = useState<Record<string, UiError>>({});
  const [dateDrafts, setDateDrafts] = useState<Record<string, string>>({});
  const [reloadKey, setReloadKey] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [addOrdinalText, setAddOrdinalText] = useState("");
  const [addDateText, setAddDateText] = useState(today);
  const [addError, setAddError] = useState<UiError | null>(null);
  const [addNotice, setAddNotice] = useState<string | null>(null);
  const [courseOptions, setCourseOptions] = useState<CourseSummaryDTO[]>([]);
  const [courseListLoading, setCourseListLoading] = useState(true);
  const [courseListError, setCourseListError] = useState<UiError | null>(
    null,
  );
  const [courseListVersion, setCourseListVersion] = useState(0);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(
    null,
  );
  const [selectedCourse, setSelectedCourse] =
    useState<CourseDetailDTO | null>(null);
  const [courseDetailLoading, setCourseDetailLoading] = useState(false);
  const [courseDetailError, setCourseDetailError] = useState<UiError | null>(
    null,
  );
  const [courseDetailVersion, setCourseDetailVersion] = useState(0);
  const [coursePickerOpen, setCoursePickerOpen] = useState(false);
  const [episodePickerOpen, setEpisodePickerOpen] = useState(false);

  const cells = useMemo(() => buildMonthCells(monthStart), [monthStart]);
  const daysByDate = useMemo(() => {
    const result = new Map<string, HistoryDayDTO>();
    for (const day of range?.days ?? []) {
      result.set(day.date, day);
    }
    return result;
  }, [range]);

  const selectedDay = daysByDate.get(selectedDate) ?? null;
  const selectedEntries = selectedDay?.entries ?? [];
  const selectedCourseSummary =
    courseOptions.find((option) => option.id === selectedCourseId) ?? null;
  const activeCourse =
    selectedCourse && selectedCourse.id === selectedCourseId
      ? selectedCourse
      : null;
  const parsedAddOrdinal = parsePositiveInteger(addOrdinalText);
  const matchedEpisode =
    activeCourse && parsedAddOrdinal !== null
      ? (activeCourse.episodes.find(
          (episode) => episode.ordinal === parsedAddOrdinal,
        ) ?? null)
      : null;
  const isBusy = busyKey !== null;
  const pickerDisabled =
    isBusy || courseListLoading || courseOptions.length === 0;
  const addFieldsDisabled =
    isBusy || courseListLoading || courseDetailLoading || !activeCourse;
  const pickerCourse = activeCourse ?? selectedCourseSummary;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    setRange(null);

    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const next = backend.history.get(
          monthStart,
          monthEndFor(monthStart),
        );
        if (!active) return;
        setRange(next);
        setDateDrafts(buildDateDrafts(next));
      } catch (error) {
        if (active) setLoadError(toUiError(error));
      } finally {
        if (active) setLoading(false);
      }
    });

    return () => {
      active = false;
    };
  }, [backend, monthStart, reloadKey]);

  useEffect(() => {
    let active = true;
    setCourseListLoading(true);
    setCourseListError(null);

    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const options = backend.courses.list();
        if (!active) return;
        setCourseOptions(options);
        setSelectedCourseId((current) => {
          if (
            current !== null &&
            options.some((option) => option.id === current)
          ) {
            return current;
          }
          if (
            course &&
            options.some((option) => option.id === course.id)
          ) {
            return course.id;
          }
          return options[0]?.id ?? null;
        });
      } catch (error) {
        if (!active) return;
        setCourseOptions([]);
        setSelectedCourseId(null);
        setCourseListError(toUiError(error));
      } finally {
        if (active) setCourseListLoading(false);
      }
    });

    return () => {
      active = false;
    };
  }, [backend, course, courseListVersion]);

  useEffect(() => {
    if (selectedCourseId === null) {
      setSelectedCourse(null);
      setCourseDetailError(null);
      setCourseDetailLoading(false);
      return;
    }

    let active = true;
    setSelectedCourse(null);
    setCourseDetailError(null);
    setCourseDetailLoading(true);

    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const detail = backend.courses.get(selectedCourseId);
        if (!active) return;
        if (!detail) {
          setCourseDetailError({
            code: "COURSE_NOT_FOUND",
            message: "所选课程不存在或已删除，请重新选择课程。",
          });
          return;
        }
        setSelectedCourse(detail);
      } catch (error) {
        if (active) setCourseDetailError(toUiError(error));
      } finally {
        if (active) setCourseDetailLoading(false);
      }
    });

    return () => {
      active = false;
    };
  }, [backend, course, selectedCourseId, courseDetailVersion]);

  useEffect(() => {
    setAddOrdinalText("");
    setEpisodePickerOpen(false);
    setAddDateText(selectedDate <= today ? selectedDate : today);
    setAddError(null);
    setAddNotice(null);
  }, [selectedDate, today]);

  function selectDate(date: string) {
    if (isBusy) return;
    setSelectedDate(date);
    setEntryErrors({});
    setPageError(null);
    setNotice(null);
  }

  function moveMonth(offset: number) {
    if (isBusy || loading) return;
    const nextMonthStart = shiftMonth(monthStart, offset);
    const nextSelectedDate =
      nextMonthStart.slice(0, 7) === today.slice(0, 7)
        ? today
        : nextMonthStart;
    setLoading(true);
    setLoadError(null);
    setRange(null);
    setMonthStart(nextMonthStart);
    setSelectedDate(nextSelectedDate);
    setEntryErrors({});
    setPageError(null);
    setNotice(null);
    setAddError(null);
    setAddNotice(null);
  }

  function clearEntryError(recordId: string) {
    setEntryErrors((current) => {
      if (!(recordId in current)) return current;
      const next = { ...current };
      delete next[recordId];
      return next;
    });
  }

  async function refreshAfterWrite(): Promise<UiError | null> {
    let failure: UiError | null = null;

    try {
      const replan =
        course && backend.plans.replanWithActiveSettings(course.id);
      if (replan) {
        setCourseDetailVersion((current) => current + 1);
      }
    } catch (error) {
      const replanError = toUiError(error);
      failure = {
        code: replanError.code,
        message: `历史已更新，但自动重排今日任务失败：${replanError.message}。可回到学习计划手动重新排期。`,
      };
    }

    try {
      const next = backend.history.get(
        monthStart,
        monthEndFor(monthStart),
      );
      setRange(next);
      setDateDrafts(buildDateDrafts(next));
    } catch (error) {
      const currentError = toUiError(error);
      failure = {
        code: currentError.code,
        message: `历史已更新，但刷新当月记录失败：${currentError.message}`,
      };
    }

    try {
      await onChanged();
    } catch (error) {
      const workspaceError = toUiError(error);
      failure = failure
        ? {
            code: workspaceError.code,
            message: `${failure.message}；刷新工作区失败：${workspaceError.code} ${workspaceError.message}`,
          }
        : {
            code: workspaceError.code,
            message: `历史已更新，但刷新工作区失败：${workspaceError.message}`,
          };
    }

    return failure;
  }

  async function saveEntryDate(entry: HistoryEntryDTO) {
    if (isBusy) return;
    const watchedOn = (dateDrafts[entry.id] ?? entry.watchedOn).trim();

    setBusyKey(`save-date:${entry.id}`);
    setPageError(null);
    setNotice(null);
    clearEntryError(entry.id);

    try {
      try {
        backend.history.updateDate(
          entry.id,
          watchedOn,
          entry.version,
        );
      } catch (error) {
        setEntryErrors((current) => ({
          ...current,
          [entry.id]: toUiError(error),
        }));
        return;
      }

      const syncFailure = await refreshAfterWrite();
      setNotice("观看日期已更新。");
      if (syncFailure) setPageError(syncFailure);
    } finally {
      setBusyKey(null);
    }
  }

  function chooseAddCourse(option: CourseSummaryDTO) {
    if (isBusy) return;
    setCoursePickerOpen(false);
    setEpisodePickerOpen(false);
    setSelectedCourseId(option.id);
    setCourseDetailVersion((current) => current + 1);
    setCourseDetailError(null);
    setAddOrdinalText("");
    setAddError(null);
    setAddNotice(null);
  }

  function reloadCourseOptions() {
    if (isBusy) return;
    setCoursePickerOpen(false);
    setCourseListVersion((current) => current + 1);
  }

  function confirmDeleteEntry(entry: HistoryEntryDTO) {
    if (isBusy) return;
    Alert.alert(
      "删除记录",
      `确定删除“第 ${entry.episodeIndex} 集 · ${
        entry.episodeTitle || "未命名"
      }”这条观看记录吗？\n\n删除后记录会消失；若来自任务完成，关联任务会恢复为待完成，并自动重排该课程的今日及以后任务。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "删除",
          style: "destructive",
          onPress: () => {
            void deleteEntry(entry);
          },
        },
      ],
    );
  }

  async function deleteEntry(entry: HistoryEntryDTO) {
    if (isBusy) return;

    setBusyKey(`delete-record:${entry.id}`);
    setPageError(null);
    setNotice(null);
    clearEntryError(entry.id);

    try {
      let taskRestored: boolean;
      try {
        const result = backend.history.removeRecord(
          entry.id,
          entry.version,
        );
        taskRestored = result.taskRestored;
      } catch (error) {
        setEntryErrors((current) => ({
          ...current,
          [entry.id]: toUiError(error),
        }));
        return;
      }

      const syncFailure = await refreshAfterWrite();
      setNotice(
        taskRestored
          ? "记录已删除，关联任务已恢复为待完成，今日及以后任务已自动更新。"
          : "记录已删除，今日及以后任务已自动更新。",
      );
      if (syncFailure) setPageError(syncFailure);
    } finally {
      setBusyKey(null);
    }
  }

  async function addManualEntry() {
    if (isBusy) return;
    setAddError(null);
    setAddNotice(null);
    setPageError(null);

    if (!activeCourse) {
      setAddError({
        code: "COURSE_NOT_FOUND",
        message: "请先选择要补记的课程。",
      });
      return;
    }

    const ordinal = parsePositiveInteger(addOrdinalText);
    if (ordinal === null) {
      setAddError({
        code: "VALIDATION_FAILED",
        message: "请输入有效的集数（正整数）。",
      });
      return;
    }

    const episode =
      activeCourse.episodes.find((item) => item.ordinal === ordinal) ??
      null;
    if (!episode) {
      setAddError({
        code: "VALIDATION_FAILED",
        message: `《${activeCourse.title}》中未找到第 ${ordinal} 集。`,
      });
      return;
    }

    const watchedOn = addDateText.trim();
    if (!parseIsoDate(watchedOn)) {
      setAddError({
        code: "VALIDATION_FAILED",
        message: "观看日期必须是有效的 YYYY-MM-DD。",
      });
      return;
    }
    if (watchedOn > today) {
      setAddError({
        code: "VALIDATION_FAILED",
        message: `观看日期不能晚于今天（北京时间：${today}）。`,
      });
      return;
    }

    setBusyKey("add-manual");
    try {
      try {
        backend.history.addManual(
          activeCourse.id,
          episode.id,
          watchedOn,
        );
      } catch (error) {
        setAddError(toUiError(error));
        return;
      }

      const syncFailure = await refreshAfterWrite();
      setAddOrdinalText("");
      setAddNotice(
        `已补记《${activeCourse.title}》第 ${episode.ordinal} 集，今日及以后任务已自动更新。`,
      );
      if (syncFailure) setPageError(syncFailure);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <View style={styles.root} testID="history-calendar">
      <View style={styles.card}>
        <View style={styles.cardHeading}>
          <Text style={styles.cardTitle}>观看历史</Text>
          <Text style={styles.cardSubtitle}>
            按北京时间回看记录；月份切换只读取当前月。
          </Text>
        </View>

        <View style={styles.monthToolbar}>
          <CalendarButton
            compact
            disabled={isBusy || loading}
            label="‹ 上一月"
            onPress={() => moveMonth(-1)}
            testID="history-prev-month"
            tone="secondary"
          />
          <Text style={styles.monthTitle}>{formatMonthTitle(monthStart)}</Text>
          <CalendarButton
            compact
            disabled={isBusy || loading}
            label="下一月 ›"
            onPress={() => moveMonth(1)}
            testID="history-next-month"
            tone="secondary"
          />
        </View>

        <View style={styles.weekHeader}>
          {WEEKDAY_HEADERS.map((label) => (
            <View key={label} style={styles.weekHeaderSlot}>
              <Text style={styles.weekHeaderText}>{label}</Text>
            </View>
          ))}
        </View>

        {loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={COLORS.primary} size="small" />
            <Text style={styles.loadingText}>正在读取观看记录…</Text>
          </View>
        ) : loadError ? (
          <View style={styles.loadErrorBox}>
            <InlineError error={loadError} />
            <View style={styles.retryButtonWrap}>
              <CalendarButton
                compact
                label="重试加载"
                onPress={() => {
                  setPageError(null);
                  setNotice(null);
                  setLoading(true);
                  setRange(null);
                  setReloadKey((current) => current + 1);
                }}
                testID="history-retry-load"
                tone="secondary"
              />
            </View>
          </View>
        ) : (
          <View style={styles.calendarGrid}>
            {cells.map((date, index) => {
              if (!date) {
                return (
                  <View
                    key={`blank-${index}`}
                    style={styles.daySlot}
                  />
                );
              }

              const day = daysByDate.get(date);
              const count = day?.dayCount ?? 0;
              const duration = day?.dayDurationSec ?? 0;
              const isToday = date === today;
              const isSelected = date === selectedDate;
              const hasEntries = count > 0;

              return (
                <View key={date} style={styles.daySlot}>
                  <Pressable
                    accessibilityLabel={`${date}，${
                      hasEntries
                        ? `${count} 条记录，共 ${formatHms(duration)}`
                        : "没有观看记录"
                    }`}
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: isBusy,
                      selected: isSelected,
                    }}
                    disabled={isBusy}
                    onPress={() => selectDate(date)}
                    style={({ pressed }) => [
                      styles.dayCell,
                      isToday && styles.dayCellToday,
                      isSelected && styles.dayCellSelected,
                      pressed && !isBusy && styles.dayCellPressed,
                    ]}
                    testID={`history-day-${date}`}
                  >
                    <Text
                      style={[
                        styles.dayNumber,
                        isSelected && styles.dayNumberSelected,
                      ]}
                    >
                      {String(Number(date.slice(8, 10)))}
                    </Text>
                    {hasEntries ? (
                      <>
                        <Text
                          style={[
                            styles.daySummary,
                            isSelected && styles.daySummarySelected,
                          ]}
                        >
                          {count}集
                        </Text>
                        <Text
                          style={[
                            styles.dayDuration,
                            isSelected && styles.dayDurationSelected,
                          ]}
                        >
                          {formatCompactDuration(duration)}
                        </Text>
                        <View
                          style={[
                            styles.dayDot,
                            isSelected && styles.dayDotSelected,
                          ]}
                        />
                      </>
                    ) : null}
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}

        {pageError ? (
          <View style={styles.fullWidthFeedback}>
            <InlineError error={pageError} />
          </View>
        ) : null}
        {notice ? (
          <View style={styles.noticeBox}>
            <Text selectable style={styles.noticeText}>
              {notice}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.card}>
        <View style={styles.detailHeading}>
          <Text style={styles.detailTitle}>
            {selectedDate === today ? "今天 · " : ""}
            {formatSelectedDateTitle(selectedDate)}
          </Text>
          <Text style={styles.detailMeta}>
            {selectedDate}
            {" · "}
            {selectedDay
              ? `${selectedDay.dayCount} 条记录 · ${formatHms(
                  selectedDay.dayDurationSec,
                )}`
              : "0 条记录 · 0:00:00"}
          </Text>
        </View>

        {loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={COLORS.primary} size="small" />
            <Text style={styles.loadingText}>正在读取观看记录…</Text>
          </View>
        ) : loadError ? (
          <Text style={styles.emptyText}>历史数据加载失败，请重试。</Text>
        ) : (
          <>
            <Text style={styles.sectionTitle}>观看记录</Text>
            {selectedEntries.length === 0 ? (
              <Text style={styles.emptyText}>这一天没有观看记录</Text>
            ) : (
              selectedEntries.map((entry) => {
                const entryError = entryErrors[entry.id];
                const saveLoading =
                  busyKey === `save-date:${entry.id}`;
                const deleteLoading =
                  busyKey === `delete-record:${entry.id}`;

                return (
                  <View
                    key={entry.id}
                    style={styles.entryCard}
                    testID="history-entry"
                  >
                    <View style={styles.entryHeader}>
                      <View style={styles.entryHeadingText}>
                        <Text style={styles.entryCourse}>
                          {entry.courseTitle}
                        </Text>
                        <Text style={styles.entryTitle}>
                          第 {entry.episodeIndex} 集 ·{" "}
                          {entry.episodeTitle || "未命名"}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.entryFacts}>
                      <Text style={styles.entryFact}>
                        时长{" "}
                        <Text style={styles.entryFactValue}>
                          {formatHms(entry.durationSec)}
                        </Text>
                      </Text>
                      <Text style={styles.entryFact}>
                        观看日期{" "}
                        <Text style={styles.entryFactValue}>
                          {entry.watchedOn}
                        </Text>
                      </Text>
                    </View>

                    <View style={styles.entryEditor}>
                      <Text style={styles.fieldLabel}>修改观看日期</Text>
                      <View style={styles.inlineRow}>
                        <TextInput
                          autoCapitalize="none"
                          autoCorrect={false}
                          editable={!isBusy}
                          maxLength={10}
                          onChangeText={(value) =>
                            setDateDrafts((current) => ({
                              ...current,
                              [entry.id]: value,
                            }))
                          }
                          placeholder="YYYY-MM-DD"
                          placeholderTextColor={COLORS.faint}
                          style={styles.dateInput}
                          testID={`history-date-input-${entry.id}`}
                          value={dateDrafts[entry.id] ?? entry.watchedOn}
                        />
                        <View style={styles.inlineButton}>
                          <CalendarButton
                            compact
                            disabled={isBusy}
                            label="保存日期"
                            loading={saveLoading}
                            loadingLabel="保存中…"
                            onPress={() => {
                              void saveEntryDate(entry);
                            }}
                            testID={`history-save-date-${entry.id}`}
                          />
                        </View>
                      </View>
                    </View>

                    {entryError ? (
                      <View style={styles.entryFeedback}>
                        <InlineError error={entryError} />
                      </View>
                    ) : null}

                    <View style={styles.deleteButtonWrap}>
                      <CalendarButton
                        compact
                        disabled={isBusy}
                        label="删除记录"
                        loading={deleteLoading}
                        loadingLabel="删除中…"
                        onPress={() => confirmDeleteEntry(entry)}
                        testID={`history-delete-${entry.id}`}
                        tone="danger"
                      />
                    </View>
                  </View>
                );
              })
            )}

            <View style={styles.addDivider} />
            <Text style={styles.subheading}>补记已看</Text>
            <Text style={styles.helperText}>
          整集补记会保存为观看记录，并自动重排该课程今日及以后的任务，已看集不再排入。
            </Text>

            <Text style={styles.addFieldLabel}>课程</Text>
            {courseListLoading ? (
              <View style={styles.courseStatusBox}>
                <ActivityIndicator color={COLORS.primary} size="small" />
                <Text style={styles.courseStatusText}>
                  正在读取本地课程…
                </Text>
              </View>
            ) : courseListError ? (
              <View style={styles.courseFeedback}>
                <Text style={styles.courseStatusHint}>
                  课程列表加载失败，暂时无法补记。
                </Text>
                <InlineError error={courseListError} />
                <View style={styles.courseRetryWrap}>
                  <CalendarButton
                    compact
                    disabled={isBusy}
                    label="重试加载课程"
                    onPress={reloadCourseOptions}
                    testID="history-retry-courses"
                    tone="secondary"
                  />
                </View>
              </View>
            ) : courseOptions.length === 0 ? (
              <View style={styles.courseMissingBox}>
                <Text style={styles.courseMissingText}>
                  本地没有已导入课程。请先在 App 中导入课程后再补记。
                </Text>
              </View>
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled: pickerDisabled,
                    expanded: coursePickerOpen,
                  }}
                  disabled={pickerDisabled}
                  onPress={() =>
                    setCoursePickerOpen((current) => !current)
                  }
                  style={({ pressed }) => [
                    styles.coursePickerButton,
                    pickerDisabled && styles.inputDisabled,
                    pressed &&
                      !pickerDisabled &&
                      styles.coursePickerPressed,
                  ]}
                  testID="history-add-course-picker"
                >
                  <View style={styles.coursePickerValueWrap}>
                    <Text
                      numberOfLines={1}
                      style={styles.coursePickerTitle}
                    >
                      {pickerCourse?.title ?? "请选择课程"}
                    </Text>
                    <Text style={styles.coursePickerMeta}>
                      {pickerCourse
                        ? `共 ${pickerCourse.episodeCount} 集`
                        : "本地课程"}
                    </Text>
                  </View>
                  <Text style={styles.coursePickerAction}>
                    {coursePickerOpen ? "收起" : "展开"}
                  </Text>
                </Pressable>

                {coursePickerOpen ? (
                  <View style={styles.courseOptionList}>
                    {courseOptions.map((option, index) => {
                      const isSelected = option.id === selectedCourseId;
                      return (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{
                            disabled: isBusy,
                            selected: isSelected,
                          }}
                          disabled={isBusy}
                          key={option.id}
                          onPress={() => chooseAddCourse(option)}
                          style={({ pressed }) => [
                            styles.courseOption,
                            index === 0 && styles.courseOptionFirst,
                            isSelected && styles.courseOptionSelected,
                            pressed && styles.courseOptionPressed,
                          ]}
                          testID={`history-add-course-option-${option.id}`}
                        >
                          <Text
                            numberOfLines={2}
                            style={[
                              styles.courseOptionTitle,
                              isSelected &&
                                styles.courseOptionTitleSelected,
                            ]}
                          >
                            {option.title}
                          </Text>
                          <Text
                            style={[
                              styles.courseOptionMeta,
                              isSelected &&
                                styles.courseOptionMetaSelected,
                            ]}
                          >
                            共 {option.episodeCount} 集
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}

                {selectedCourseId === null ? (
                  <Text style={styles.courseStatusHint}>
                    请选择要补记的课程。
                  </Text>
                ) : courseDetailError ? (
                  <View style={styles.courseFeedback}>
                    <Text style={styles.courseStatusHint}>
                      所选课程详情加载失败，暂时无法补记。
                    </Text>
                    <InlineError error={courseDetailError} />
                  </View>
                ) : !activeCourse ? (
                  <View style={styles.courseStatusBox}>
                    <ActivityIndicator
                      color={COLORS.primary}
                      size="small"
                    />
                    <Text style={styles.courseStatusText}>
                      正在读取所选课程详情…
                    </Text>
                  </View>
                ) : null}

                {isBusy ? (
                  <Text style={styles.courseStatusHint}>
                    正在处理上一次操作，课程选择暂不可用。
                  </Text>
                ) : null}
              </>
            )}

            <Text style={styles.addFieldLabel}>第几集</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: addFieldsDisabled,
                expanded: episodePickerOpen,
              }}
              disabled={addFieldsDisabled}
              onPress={() => setEpisodePickerOpen(true)}
              style={({ pressed }) => [
                styles.episodeSelectButton,
                addFieldsDisabled && styles.inputDisabled,
                pressed && !addFieldsDisabled && styles.coursePickerPressed,
              ]}
              testID="history-add-episode-input"
            >
              <View
                style={styles.episodeSelectValue}
                testID="history-add-episode-select"
              >
                <Text numberOfLines={1} style={styles.episodeSelectTitle}>
                  {matchedEpisode
                    ? `第 ${matchedEpisode.ordinal} 集 · ${
                        matchedEpisode.title || "未命名"
                      }`
                    : "选择单集"}
                </Text>
                <Text style={styles.episodeSelectMeta}>
                  {matchedEpisode
                    ? `时长 ${formatHms(
                        matchedEpisode.durationSec,
                      )} · 点此更换`
                    : activeCourse
                      ? `从《${activeCourse.title}》的本地目录选择`
                      : "请先选择课程"}
                </Text>
              </View>
              <Text style={styles.episodeSelectAction}>
                {addFieldsDisabled
                  ? "不可用"
                  : matchedEpisode
                    ? "更换 ›"
                    : "展开 ›"}
              </Text>
            </Pressable>

            <Modal
              animationType="fade"
              onRequestClose={() => setEpisodePickerOpen(false)}
              statusBarTranslucent
              transparent
              visible={episodePickerOpen && activeCourse !== null}
            >
              <View style={styles.episodeModalBackdrop}>
                <Pressable
                  accessibilityLabel="关闭单集目录"
                  onPress={() => setEpisodePickerOpen(false)}
                  style={StyleSheet.absoluteFill}
                />
                <View
                  style={styles.episodeModalSheet}
                  testID="history-add-episode-modal"
                >
                  <View style={styles.episodeModalHeader}>
                    <View style={styles.episodeModalHeaderText}>
                      <Text style={styles.episodeModalTitle}>选择单集</Text>
                      <Text
                        numberOfLines={1}
                        style={styles.episodeModalSubtitle}
                      >
                        {activeCourse?.title ?? "本地课程"} · 共{" "}
                        {activeCourse?.episodeCount ?? 0} 集
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setEpisodePickerOpen(false)}
                      style={styles.episodeModalClose}
                      testID="history-add-episode-close"
                    >
                      <Text style={styles.episodeModalCloseText}>关闭</Text>
                    </Pressable>
                  </View>

                  <FlatList
                    contentContainerStyle={styles.episodeModalListContent}
                    data={activeCourse?.episodes ?? []}
                    initialNumToRender={16}
                    keyboardShouldPersistTaps="handled"
                    keyExtractor={(episode) => episode.id}
                    ListEmptyComponent={
                      <Text style={styles.episodeModalEmpty}>
                        这门课没有可用的单集目录。
                      </Text>
                    }
                    renderItem={({ item }) => {
                      const unavailable =
                        !item.available || item.durationSec <= 0;
                      const selected = matchedEpisode?.id === item.id;
                      return (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ disabled: unavailable, selected }}
                          disabled={unavailable}
                          onPress={() => {
                            setAddOrdinalText(String(item.ordinal));
                            setEpisodePickerOpen(false);
                            setAddError(null);
                            setAddNotice(null);
                          }}
                          style={({ pressed }) => [
                            styles.episodeOption,
                            selected && styles.episodeOptionSelected,
                            unavailable && styles.episodeOptionUnavailable,
                            pressed &&
                              !unavailable &&
                              styles.courseOptionPressed,
                          ]}
                          testID={`history-add-episode-option-${item.id}`}
                        >
                          <View
                            style={[
                              styles.episodeOptionIndex,
                              selected && styles.episodeOptionIndexSelected,
                            ]}
                          >
                            <Text
                              style={[
                                styles.episodeOptionIndexText,
                                selected &&
                                  styles.episodeOptionIndexTextSelected,
                              ]}
                            >
                              {String(item.ordinal).padStart(2, "0")}
                            </Text>
                          </View>
                          <View style={styles.episodeOptionBody}>
                            <Text
                              numberOfLines={2}
                              style={styles.episodeOptionTitle}
                            >
                              {item.title || "未命名"}
                            </Text>
                            <Text style={styles.episodeOptionMeta}>
                              第 {item.ordinal} 集 · 时长{" "}
                              {formatHms(item.durationSec)}
                            </Text>
                          </View>
                          <Text
                            style={
                              unavailable
                                ? styles.episodeOptionStatusDisabled
                                : selected
                                  ? styles.episodeOptionStatusSelected
                                  : styles.episodeOptionStatus
                            }
                          >
                            {unavailable
                              ? "不可补记"
                              : selected
                                ? "已选"
                                : "选择"}
                          </Text>
                        </Pressable>
                      );
                    }}
                    style={styles.episodeModalList}
                  />
                </View>
              </View>
            </Modal>

            {activeCourse && parsedAddOrdinal !== null ? (
              matchedEpisode ? (
                <Text style={styles.matchText}>
                  将补记：《{activeCourse.title}》第{" "}
                  {matchedEpisode.ordinal} 集 ·{" "}
                  {matchedEpisode.title || "未命名"}
                </Text>
              ) : (
                <Text style={styles.validationText}>
                  《{activeCourse.title}》中未找到第{" "}
                  {parsedAddOrdinal} 集。
                </Text>
              )
            ) : null}

            <Text style={styles.addFieldLabel}>观看日期</Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              editable={!addFieldsDisabled}
              maxLength={10}
              onChangeText={setAddDateText}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={COLORS.faint}
              style={[
                styles.addInput,
                addFieldsDisabled && styles.inputDisabled,
              ]}
              testID="history-add-date-input"
              value={addDateText}
            />
            <Text style={styles.helperText}>
              不能晚于今天（北京时间：{today}）。
            </Text>

            <CalendarButton
              disabled={addFieldsDisabled}
              label="补记整集已看"
              loading={busyKey === "add-manual"}
              loadingLabel="补记中…"
              onPress={() => {
                void addManualEntry();
              }}
              testID="history-add-button"
            />

            {addError ? (
              <View style={styles.addFeedback}>
                <InlineError error={addError} />
              </View>
            ) : null}
            {addNotice ? (
              <View style={styles.successBox}>
                <Text selectable style={styles.successText}>
                  {addNotice}
                </Text>
              </View>
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 14,
    width: "100%",
  },
  card: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.border,
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
  },
  cardHeading: {
    marginBottom: 12,
  },
  cardTitle: {
    color: COLORS.text,
    fontSize: 19,
    fontWeight: "700",
    marginBottom: 4,
  },
  cardSubtitle: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
  },
  monthToolbar: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  monthTitle: {
    color: COLORS.text,
    flex: 1,
    fontSize: 18,
    fontWeight: "800",
    textAlign: "center",
  },
  weekHeader: {
    flexDirection: "row",
    marginBottom: 2,
    marginTop: 12,
  },
  weekHeaderSlot: {
    alignItems: "center",
    width: DAY_SLOT_WIDTH,
  },
  weekHeaderText: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: "700",
  },
  calendarGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  daySlot: {
    height: 64,
    paddingHorizontal: 2,
    paddingVertical: 2,
    width: DAY_SLOT_WIDTH,
  },
  dayCell: {
    alignItems: "center",
    backgroundColor: COLORS.surface,
    borderColor: "transparent",
    borderRadius: 9,
    borderWidth: 1.5,
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 2,
    paddingVertical: 4,
    position: "relative",
  },
  dayCellToday: {
    borderColor: COLORS.primary,
  },
  dayCellSelected: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  dayCellPressed: {
    opacity: 0.72,
  },
  dayNumber: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: "700",
  },
  dayNumberSelected: {
    color: COLORS.background,
  },
  daySummary: {
    color: COLORS.text,
    fontSize: 9,
    fontWeight: "700",
    lineHeight: 12,
    marginTop: 1,
  },
  daySummarySelected: {
    color: "#D6E7E1",
  },
  dayDuration: {
    color: COLORS.muted,
    fontSize: 8,
    lineHeight: 10,
  },
  dayDurationSelected: {
    color: "#D6E7E1",
  },
  dayDot: {
    backgroundColor: COLORS.primary,
    borderRadius: 3,
    height: 5,
    position: "absolute",
    right: 4,
    top: 4,
    width: 5,
  },
  dayDotSelected: {
    backgroundColor: COLORS.background,
  },
  loadingBox: {
    alignItems: "center",
    backgroundColor: COLORS.input,
    borderRadius: 10,
    flexDirection: "row",
    gap: 9,
    justifyContent: "center",
    marginTop: 8,
    minHeight: 72,
    padding: 12,
  },
  loadingText: {
    color: COLORS.muted,
    fontSize: 13,
  },
  loadErrorBox: {
    marginTop: 8,
  },
  retryButtonWrap: {
    marginTop: 10,
  },
  fullWidthFeedback: {
    marginTop: 12,
  },
  noticeBox: {
    backgroundColor: "#EEF5F2",
    borderRadius: 9,
    marginTop: 12,
    padding: 11,
  },
  noticeText: {
    color: COLORS.primary,
    fontSize: 13,
    lineHeight: 19,
  },
  detailHeading: {
    marginBottom: 6,
  },
  detailTitle: {
    color: COLORS.text,
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 24,
  },
  detailMeta: {
    color: COLORS.muted,
    fontFamily: MONO_FONT,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  sectionTitle: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 1,
    marginTop: 8,
  },
  emptyText: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 12,
  },
  entryCard: {
    backgroundColor: COLORS.surface,
    borderColor: "#D7D0C1",
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
    padding: 12,
  },
  entryHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  entryHeadingText: {
    flex: 1,
  },
  entryCourse: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 2,
  },
  entryTitle: {
    color: COLORS.text,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  entryFacts: {
    gap: 2,
    marginTop: 8,
  },
  entryFact: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
  },
  entryFactValue: {
    color: "#24302C",
    fontFamily: MONO_FONT,
    fontWeight: "600",
  },
  entryEditor: {
    marginTop: 10,
  },
  fieldLabel: {
    color: "#2A3531",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 6,
  },
  inlineRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  dateInput: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.inputBorder,
    borderRadius: 9,
    borderWidth: 1,
    color: COLORS.text,
    flex: 1,
    fontFamily: MONO_FONT,
    fontSize: 13,
    minHeight: 42,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  inlineButton: {
    width: 102,
  },
  entryFeedback: {
    marginTop: 10,
  },
  deleteButtonWrap: {
    marginTop: 10,
  },
  addDivider: {
    borderColor: COLORS.border,
    borderTopWidth: 1,
    marginBottom: 14,
    marginTop: 18,
  },
  subheading: {
    color: COLORS.text,
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 5,
  },
  helperText: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 3,
  },
  courseMissingBox: {
    backgroundColor: "#FFF6E5",
    borderColor: "#E6C68D",
    borderRadius: 9,
    borderWidth: 1,
    marginTop: 10,
    padding: 10,
  },
  courseMissingText: {
    color: COLORS.warning,
    fontSize: 12,
    lineHeight: 18,
  },
  coursePickerButton: {
    alignItems: "center",
    backgroundColor: COLORS.input,
    borderColor: COLORS.inputBorder,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    minHeight: 46,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  coursePickerPressed: {
    opacity: 0.8,
  },
  coursePickerValueWrap: {
    flex: 1,
  },
  coursePickerTitle: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "700",
  },
  coursePickerMeta: {
    color: COLORS.muted,
    fontSize: 11,
    marginTop: 2,
  },
  coursePickerAction: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  courseOptionList: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.inputBorder,
    borderRadius: 9,
    borderWidth: 1,
    marginTop: 6,
    overflow: "hidden",
  },
  courseOption: {
    borderTopColor: COLORS.border,
    borderTopWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  courseOptionFirst: {
    borderTopWidth: 0,
  },
  courseOptionSelected: {
    backgroundColor: "#E7F0EC",
  },
  courseOptionPressed: {
    opacity: 0.78,
  },
  courseOptionTitle: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  courseOptionTitleSelected: {
    color: COLORS.primary,
    fontWeight: "800",
  },
  courseOptionMeta: {
    color: COLORS.muted,
    fontSize: 11,
    marginTop: 2,
  },
  courseOptionMetaSelected: {
    color: COLORS.primary,
  },
  courseStatusBox: {
    alignItems: "center",
    backgroundColor: COLORS.input,
    borderRadius: 9,
    flexDirection: "row",
    gap: 8,
    marginTop: 6,
    padding: 10,
  },
  courseStatusText: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
  },
  courseStatusHint: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 6,
  },
  courseFeedback: {
    marginTop: 6,
  },
  courseRetryWrap: {
    marginTop: 8,
  },
  addFieldLabel: {
    color: "#2A3531",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 6,
    marginTop: 12,
  },
  addInput: {
    backgroundColor: COLORS.input,
    borderColor: COLORS.inputBorder,
    borderRadius: 9,
    borderWidth: 1,
    color: COLORS.text,
    fontFamily: MONO_FONT,
    fontSize: 14,
    minHeight: 44,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  episodeSelectButton: {
    alignItems: "center",
    backgroundColor: COLORS.input,
    borderColor: COLORS.inputBorder,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  episodeSelectValue: {
    flex: 1,
  },
  episodeSelectTitle: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "700",
  },
  episodeSelectMeta: {
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  episodeSelectAction: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  episodeModalBackdrop: {
    backgroundColor: "rgba(23, 33, 30, 0.5)",
    flex: 1,
    justifyContent: "flex-end",
  },
  episodeModalSheet: {
    backgroundColor: COLORS.background,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    height: "78%",
    overflow: "hidden",
  },
  episodeModalHeader: {
    alignItems: "center",
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    paddingBottom: 12,
    paddingHorizontal: 18,
    paddingTop: 18,
  },
  episodeModalHeaderText: {
    flex: 1,
  },
  episodeModalTitle: {
    color: COLORS.text,
    fontSize: 20,
    fontWeight: "800",
  },
  episodeModalSubtitle: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },
  episodeModalClose: {
    alignItems: "center",
    backgroundColor: COLORS.input,
    borderRadius: 10,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 58,
    paddingHorizontal: 12,
  },
  episodeModalCloseText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  episodeModalList: {
    flex: 1,
  },
  episodeModalListContent: {
    paddingBottom: 48,
  },
  episodeModalEmpty: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
    paddingHorizontal: 18,
    paddingVertical: 20,
  },
  episodeOption: {
    alignItems: "center",
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 58,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  episodeOptionSelected: {
    backgroundColor: "#EEF5F2",
  },
  episodeOptionUnavailable: {
    opacity: 0.55,
  },
  episodeOptionIndex: {
    alignItems: "center",
    backgroundColor: COLORS.input,
    borderRadius: 9,
    height: 36,
    justifyContent: "center",
    width: 44,
  },
  episodeOptionIndexSelected: {
    backgroundColor: "#DCEFE6",
  },
  episodeOptionIndexText: {
    color: COLORS.muted,
    fontFamily: MONO_FONT,
    fontSize: 13,
    fontWeight: "700",
  },
  episodeOptionIndexTextSelected: {
    color: COLORS.primary,
  },
  episodeOptionBody: {
    flex: 1,
  },
  episodeOptionTitle: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 19,
  },
  episodeOptionMeta: {
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  episodeOptionStatus: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  episodeOptionStatusSelected: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "800",
  },
  episodeOptionStatusDisabled: {
    color: COLORS.faint,
    fontSize: 11,
    fontWeight: "600",
  },
  inputDisabled: {
    opacity: 0.5,
  },
  matchText: {
    color: COLORS.primary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
  },
  validationText: {
    color: COLORS.warning,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
  },
  addFeedback: {
    marginTop: 12,
  },
  successBox: {
    backgroundColor: "#ECF5F0",
    borderColor: "#C3D9CF",
    borderRadius: 9,
    borderWidth: 1,
    marginTop: 12,
    padding: 11,
  },
  successText: {
    color: COLORS.primary,
    fontSize: 13,
    lineHeight: 19,
  },
  errorBox: {
    backgroundColor: "#FCEDEA",
    borderColor: "#E4B8AE",
    borderRadius: 9,
    borderWidth: 1,
    padding: 11,
  },
  errorCode: {
    color: COLORS.error,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 4,
  },
  errorMessage: {
    color: "#7A2A1D",
    fontSize: 13,
    lineHeight: 19,
  },
  button: {
    alignItems: "center",
    borderRadius: 10,
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  buttonCompact: {
    borderRadius: 9,
    minHeight: 40,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  buttonPrimary: {
    backgroundColor: COLORS.primary,
  },
  buttonSecondary: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.primary,
    borderWidth: 1,
  },
  buttonDanger: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.error,
    borderWidth: 1,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.8,
  },
  buttonText: {
    color: COLORS.background,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "center",
  },
  buttonTextCompact: {
    fontSize: 12,
  },
  buttonTextSecondary: {
    color: COLORS.primary,
  },
  buttonTextDanger: {
    color: COLORS.error,
  },
});
