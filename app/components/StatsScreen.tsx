import { makeStyles } from "../theme.tsx";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native";

import type {
  BackendServices,
  StatsSummaryDTO,
} from "../../backend/src/index.ts";
import AnalyticsPanel from "./AnalyticsPanel.tsx";
import {
  toUiError,
  type UiError,
} from "../hooks/useWorkspace.ts";

interface StatsScreenProps {
  backend: BackendServices;
  onOpenDate?: (date: string) => void;
  onAdjust?: (courseId: string) => void;
}

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

const COLORS = {
  background: "#FFFDF8",
  surface: "#FBF9F2",
  border: "#DCD6C8",
  primary: "#164E46",
  primarySoft: "#EEF5F2",
  text: "#17211E",
  muted: "#66706B",
  faint: "#8A938E",
  heroSurface: "#215C53",
  heroText: "#FFFDF8",
  heroMuted: "#D5E6E0",
  error: "#8F2D1D",
  errorSurface: "#FCEDEA",
} as const;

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

function shortDate(date: string): string {
  const parts = date.split("-");
  if (parts.length !== 3) return date;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

function formatWeekRange(start: string, end: string): string {
  return `${shortDate(start)}–${shortDate(end)}`;
}

function formatMonthRange(start: string): string {
  const parts = start.split("-");
  if (parts.length !== 3) return start;
  return `${parts[0]}年${Number(parts[1])}月`;
}

function InlineError({ error }: { error: UiError }) {
  const styles = useStyles();
  return (
    <View style={styles.errorBox}>
      <Text selectable style={styles.errorCode}>
        错误码：{error.code}
      </Text>
      <Text selectable style={styles.errorText}>
        {error.message}
      </Text>
    </View>
  );
}

function MetricCard({
  label,
  range,
  seconds,
  testID,
}: {
  label: string;
  range: string;
  seconds: number;
  testID: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.metricCard}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricRange}>{range}</Text>
      <Text selectable style={styles.metricValue} testID={testID}>
        {formatHms(seconds)}
      </Text>
    </View>
  );
}

export default function StatsScreen({
  backend,
  onOpenDate,
  onAdjust,
}: StatsScreenProps) {
  const styles = useStyles();
  const [summary, setSummary] = useState<StatsSummaryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<UiError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const next = backend.stats.get();
        if (!active) return;
        setSummary(next);
      } catch (loadError) {
        if (active) setError(toUiError(loadError));
      } finally {
        if (active) setLoading(false);
      }
    });

    return () => {
      active = false;
    };
  }, [backend, reloadKey]);

  const courses = summary?.courses ?? [];

  return (
    <View style={styles.root} testID="stats-screen">
      <View style={styles.heroCard} testID="stats-overview">
        <View style={styles.heroHeading}>
          <View style={styles.heroHeadingText}>
            <Text style={styles.heroEyebrow}>ALL COURSES</Text>
            <Text style={styles.heroLabel}>全部课程累计</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={loading}
            onPress={() => setReloadKey((value) => value + 1)}
            style={({ pressed }) => [
              styles.refreshButton,
              loading && styles.refreshButtonDisabled,
              pressed && !loading && styles.refreshButtonPressed,
            ]}
            testID="stats-refresh-button"
          >
            {loading ? (
              <ActivityIndicator color={COLORS.heroText} size="small" />
            ) : (
              <Text style={styles.refreshButtonText}>刷新</Text>
            )}
          </Pressable>
        </View>

        <Text
          adjustsFontSizeToFit
          numberOfLines={1}
          selectable
          style={styles.totalValue}
          testID="stats-total-duration"
        >
          {summary ? formatHms(summary.totalDurationSec) : "0:00:00"}
        </Text>
        <Text style={styles.totalHint}>
          按观看记录区间合并，同一集重叠记录只计一次
        </Text>

        <View style={styles.metricGrid}>
          <MetricCard
            label="本周用时"
            range={
              summary
                ? formatWeekRange(summary.weekStart, summary.weekEnd)
                : "周一至周日"
            }
            seconds={summary?.weekDurationSec ?? 0}
            testID="stats-week-duration"
          />
          <MetricCard
            label="本月用时"
            range={
              summary
                ? formatMonthRange(summary.monthStart)
                : "当前自然月"
            }
            seconds={summary?.monthDurationSec ?? 0}
            testID="stats-month-duration"
          />
        </View>
      </View>

      <AnalyticsPanel
        backend={backend}
        refreshToken={reloadKey}
        onOpenDate={onOpenDate}
        onAdjust={onAdjust}
      />

      <View style={styles.card}>
        <View style={styles.courseHeading}>
          <View style={styles.courseHeadingText}>
            <Text style={styles.cardTitle}>分课程用时</Text>
            <Text style={styles.cardSubtitle}>
              {summary
                ? `${summary.today} · ${courses.length} 门课程`
                : "正在汇总本地观看记录"}
            </Text>
          </View>
          <View style={styles.countPill}>
            <Text style={styles.countPillText}>{courses.length} 门</Text>
          </View>
        </View>

        {loading && !summary ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color={COLORS.primary} />
            <Text style={styles.loadingText}>正在计算学习时长…</Text>
          </View>
        ) : error ? (
          <>
            <InlineError error={error} />
            <Pressable
              accessibilityRole="button"
              onPress={() => setReloadKey((value) => value + 1)}
              style={({ pressed }) => [
                styles.retryButton,
                pressed && styles.refreshButtonPressed,
              ]}
              testID="stats-retry-button"
            >
              <Text style={styles.retryButtonText}>重新读取统计</Text>
            </Pressable>
          </>
        ) : courses.length === 0 ? (
          <View style={styles.emptyBox} testID="stats-empty">
            <Text style={styles.emptyTitle}>还没有可统计的可见课程</Text>
            <Text style={styles.emptyText}>
              先在课程库导入课程；若课程已隐藏，可到“已隐藏课程”中恢复。隐藏课程不计入统计。
            </Text>
          </View>
        ) : (
          <View style={styles.courseList} testID="stats-course-list">
            {courses.map((course) => (
              <View
                key={course.courseId}
                style={styles.courseCard}
                testID={`stats-course-${course.courseId}`}
              >
                <View style={styles.courseTopRow}>
                  <Text
                    numberOfLines={2}
                    style={styles.courseTitle}
                  >
                    {course.title}
                  </Text>
                  <Text
                    selectable
                    style={styles.courseTotal}
                    testID={`stats-course-total-${course.courseId}`}
                  >
                    {formatHms(course.totalDurationSec)}
                  </Text>
                </View>
                <View style={styles.courseMetrics}>
                  <View style={styles.courseMetric}>
                    <Text style={styles.courseMetricLabel}>本周</Text>
                    <Text
                      selectable
                      style={styles.courseMetricValue}
                      testID={`stats-course-week-${course.courseId}`}
                    >
                      {formatHms(course.weekDurationSec)}
                    </Text>
                  </View>
                  <View style={styles.metricDivider} />
                  <View style={styles.courseMetric}>
                    <Text style={styles.courseMetricLabel}>本月</Text>
                    <Text
                      selectable
                      style={styles.courseMetricValue}
                      testID={`stats-course-month-${course.courseId}`}
                    >
                      {formatHms(course.monthDurationSec)}
                    </Text>
                  </View>
                </View>
              </View>
            ))}
          </View>
        )}
      </View>

      <Text style={styles.footnote}>
        统计按北京时间计算，本周从周一开始。已隐藏课程不计入；观看记录改期或删除后，
        重新进入本页或点“刷新”即可更新。
      </Text>
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    gap: 14,
  },
  heroCard: {
    backgroundColor: COLORS.primary,
    borderRadius: 20,
    overflow: "hidden",
    padding: 20,
  },
  heroHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  heroHeadingText: {
    flex: 1,
  },
  heroEyebrow: {
    color: COLORS.heroMuted,
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
  },
  heroLabel: {
    color: COLORS.heroMuted,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 6,
  },
  refreshButton: {
    alignItems: "center",
    backgroundColor: COLORS.heroSurface,
    borderColor: "#6E988E",
    borderRadius: 9,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 34,
    minWidth: 58,
    paddingHorizontal: 10,
  },
  refreshButtonPressed: {
    opacity: 0.75,
  },
  refreshButtonDisabled: {
    opacity: 0.55,
  },
  refreshButtonText: {
    color: COLORS.heroText,
    fontSize: 12,
    fontWeight: "700",
  },
  totalValue: {
    color: COLORS.heroText,
    fontFamily: MONO_FONT,
    fontSize: 38,
    fontWeight: "700",
    letterSpacing: -1.2,
    lineHeight: 46,
    marginTop: 14,
  },
  totalHint: {
    color: COLORS.heroMuted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 3,
  },
  metricGrid: {
    flexDirection: "row",
    gap: 10,
    marginTop: 18,
  },
  metricCard: {
    backgroundColor: COLORS.heroSurface,
    borderRadius: 12,
    flex: 1,
    padding: 12,
  },
  metricLabel: {
    color: COLORS.heroMuted,
    fontSize: 11,
    fontWeight: "700",
  },
  metricRange: {
    color: "#9FC1B8",
    fontFamily: MONO_FONT,
    fontSize: 10,
    marginTop: 3,
  },
  metricValue: {
    color: COLORS.heroText,
    fontFamily: MONO_FONT,
    fontSize: 18,
    fontWeight: "700",
    marginTop: 8,
  },
  card: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.border,
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
  },
  courseHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  courseHeadingText: {
    flex: 1,
  },
  cardTitle: {
    color: COLORS.text,
    fontSize: 19,
    fontWeight: "700",
  },
  cardSubtitle: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  countPill: {
    backgroundColor: COLORS.primarySoft,
    borderRadius: 20,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  countPillText: {
    color: COLORS.primary,
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: "700",
  },
  courseList: {
    gap: 9,
    marginTop: 14,
  },
  courseCard: {
    backgroundColor: COLORS.surface,
    borderColor: "#E5DFD2",
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
  },
  courseTopRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  courseTitle: {
    color: COLORS.text,
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  courseTotal: {
    color: COLORS.primary,
    fontFamily: MONO_FONT,
    fontSize: 17,
    fontWeight: "700",
  },
  courseMetrics: {
    backgroundColor: "#F3EFE5",
    borderRadius: 9,
    flexDirection: "row",
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  courseMetric: {
    flex: 1,
  },
  courseMetricLabel: {
    color: COLORS.faint,
    fontSize: 10,
    fontWeight: "600",
  },
  courseMetricValue: {
    color: "#2A3531",
    fontFamily: MONO_FONT,
    fontSize: 13,
    fontWeight: "700",
    marginTop: 2,
  },
  metricDivider: {
    backgroundColor: "#DDD6C8",
    marginHorizontal: 10,
    width: 1,
  },
  loadingRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 9,
    paddingVertical: 18,
  },
  loadingText: {
    color: COLORS.muted,
    fontSize: 13,
  },
  errorBox: {
    backgroundColor: COLORS.errorSurface,
    borderColor: "#E4B8AE",
    borderRadius: 9,
    borderWidth: 1,
    marginTop: 14,
    padding: 11,
  },
  errorCode: {
    color: COLORS.error,
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 3,
  },
  errorText: {
    color: COLORS.error,
    fontSize: 12,
    lineHeight: 18,
  },
  retryButton: {
    alignItems: "center",
    backgroundColor: COLORS.primary,
    borderRadius: 9,
    justifyContent: "center",
    marginTop: 10,
    minHeight: 42,
    paddingHorizontal: 12,
  },
  retryButtonText: {
    color: COLORS.heroText,
    fontSize: 13,
    fontWeight: "700",
  },
  emptyBox: {
    alignItems: "center",
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    marginTop: 14,
    padding: 22,
  },
  emptyTitle: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: "700",
  },
  emptyText: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 6,
    textAlign: "center",
  },
  footnote: {
    color: "#7A6A53",
    fontSize: 11,
    lineHeight: 17,
    paddingHorizontal: 2,
  },
});
