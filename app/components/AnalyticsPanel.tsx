import { makeStyles, useTheme } from "../theme.tsx";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";

import type { BackendServices } from "../../backend/src/index.ts";
import { toUiError, type UiError } from "../hooks/useWorkspace.ts";
import type {
  AnalyticsCompletionDTO,
  AnalyticsDTO,
  AnalyticsHeatmapDTO,
  AnalyticsHeatmapDayDTO,
  AnalyticsPlanComparisonDTO,
  AnalyticsPredictionDTO,
  AnalyticsTrendDTO,
  AnalyticsWatchDTO,
  AnalyticsWindowDays,
  HeatmapLevel,
  PredictionReason,
} from "../../backend/src/services/analytics.ts";

export interface AnalyticsPanelProps {
  backend: BackendServices;
  refreshToken?: number;
  onOpenDate?: (date: string) => void;
  onAdjust?: (courseId: string) => void;
}

interface CourseChoice {
  courseId: string;
  title: string;
}

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

const COLORS = {
  surface: "#FBF9F2",
  border: "#DCD6C8",
  primary: "#164E46",
  primarySoft: "#EEF5F2",
  text: "#17211E",
  muted: "#66706B",
  faint: "#8A938E",
  card: "#FFFDF8",
  error: "#8F2D1D",
  errorSurface: "#FCEDEA",
  errorBorder: "#E4B8AE",
  warning: "#6B4718",
  warningSurface: "#FFF4DC",
  warningBorder: "#E0B36A",
  good: "#1E6B52",
  goodSurface: "#EAF4EF",
} as const;

const HEAT_COLORS: Record<HeatmapLevel, string> = {
  0: "#EDE9DE",
  1: "#CFE4DB",
  2: "#9CC7B8",
  3: "#5A9E8D",
  4: "#1F5B52",
};

const HEAT_LEGEND: Array<{ level: HeatmapLevel; label: string }> = [
  { level: 0, label: "0" },
  { level: 1, label: ">0 且 <30" },
  { level: 2, label: "30–<60" },
  { level: 3, label: "60–<120" },
  { level: 4, label: "≥120 分钟" },
];

const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

const PREDICTION_REASON_TEXT: Record<PredictionReason, string> = {
  NO_ACTIVE_PLAN: "还没有生效的计划，先制定计划后再预测。",
  PLAN_STALE: "计划已过期，先重新排期后再预测。",
  BLOCKED_TASKS: "有受阻任务，先处理受阻项后再预测。",
  INSUFFICIENT_STUDY_DAYS: "有效学习日不足 3 天，数据不足。",
  ZERO_RECENT_SPEED: "近期没有完成记录，无法估算速度。",
  PLAN_CHANGED: "近期换过速度或模式，样本不可比。",
  NO_FUTURE_WORKDAYS: "之后没有可用的学习日。",
};

function toSafeSeconds(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function formatDuration(totalSeconds: number): string {
  const seconds = toSafeSeconds(totalSeconds);
  if (seconds === 0) return "0 分钟";
  if (seconds < 60) return `${seconds} 秒`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const restSeconds = seconds % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  }
  if (restSeconds > 0) return `${minutes} 分 ${restSeconds} 秒`;
  return `${minutes} 分钟`;
}

function formatPercent(fraction: number): string {
  const value = Number.isFinite(fraction) ? fraction : 0;
  const percent = Math.max(0, Math.min(1, value)) * 100;
  const rounded = Math.round(percent * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

function dateParts(date: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function formatDateCn(date: string): string {
  const parts = dateParts(date);
  if (!parts) return date;
  return `${parts[0]}年${parts[1]}月${parts[2]}日`;
}

function weekdayLabel(date: string): string {
  const parts = dateParts(date);
  if (!parts) return "";
  const weekday = new Date(
    Date.UTC(parts[0], parts[1] - 1, parts[2]),
  ).getUTCDay();
  return `周${WEEKDAY_NAMES[weekday]}`;
}

function heatmapDayLabel(day: AnalyticsHeatmapDayDTO): string {
  const date = formatDateCn(day.date);
  if (day.isFuture) return `${date}，未来日期`;
  if (day.watchedSec <= 0) return `${date}，无观看记录`;
  return `${date}，观看 ${formatDuration(day.watchedSec)}（${day.watchedSec} 秒）`;
}

function MetricBox({
  label,
  value,
  detail,
  testID,
}: {
  label: string;
  value: string;
  detail?: string;
  testID?: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.metricBox}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text selectable style={styles.metricValue} testID={testID}>
        {value}
      </Text>
      {detail ? <Text style={styles.metricDetail}>{detail}</Text> : null}
    </View>
  );
}

function HeatmapSection({
  heatmap,
  onOpenDate,
}: {
  heatmap: AnalyticsHeatmapDTO;
  onOpenDate?: (date: string) => void;
}) {
  const heatColors = useTheme().dark
    ? ["#35443F", "#355F53", "#408775", "#6BB69D", "#A6E6CF"]
    : HEAT_COLORS;
  const styles = useStyles();
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const weeks: AnalyticsHeatmapDayDTO[][] = [];
  for (let index = 0; index < heatmap.days.length; index += 7) {
    weeks.push(heatmap.days.slice(index, index + 7));
  }
  const selected =
    selectedDate === null
      ? null
      : (heatmap.days.find((day) => day.date === selectedDate) ?? null);
  const hasRecords = heatmap.days.some(
    (day) => !day.isFuture && day.watchedSec > 0,
  );

  function monthLabelFor(index: number): string {
    const first = weeks[index]?.[0];
    if (!first) return "";
    const previous = index > 0 ? weeks[index - 1]?.[0] : null;
    if (previous && previous.date.slice(0, 7) === first.date.slice(0, 7)) {
      return "";
    }
    return `${Number(first.date.slice(5, 7))}月`;
  }

  return (
    <View style={styles.section} testID="analytics-heatmap">
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionTitle}>近 12 周观看热力图</Text>
        <Text style={styles.sectionMeta}>
          {formatDateCn(heatmap.from)} – {formatDateCn(heatmap.to)}
        </Text>
      </View>
      <Text style={styles.sectionHint}>
        按上海日期逐日统计有效观看时长，重叠记录已合并。
      </Text>

      <View style={styles.heatmapGrid}>
        <View style={styles.heatmapWeekdayColumn}>
          <View style={styles.heatmapMonthSpacer} />
          {["一", "二", "三", "四", "五", "六", "日"].map((name) => (
            <View key={name} style={styles.heatmapWeekdayCell}>
              <Text style={styles.heatmapWeekdayText}>{name}</Text>
            </View>
          ))}
        </View>
        <View style={styles.heatmapWeeks}>
          {weeks.map((week, weekIndex) => (
            <View key={`week-${weekIndex}`} style={styles.heatmapWeekColumn}>
              <Text style={styles.heatmapMonthLabel}>
                {monthLabelFor(weekIndex)}
              </Text>
              {week.map((day) => (
                <Pressable
                  key={day.date}
                  accessible
                  accessibilityHint={
                    day.isFuture ? undefined : "点按查看当天历史"
                  }
                  accessibilityLabel={heatmapDayLabel(day)}
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled: day.isFuture,
                    selected: day.date === selectedDate,
                  }}
                  accessibilityValue={{
                    text: day.isFuture
                      ? "未来日期"
                      : `${day.watchedSec} 秒`,
                  }}
                  disabled={day.isFuture}
                  onPress={() => {
                    setSelectedDate(day.date);
                    onOpenDate?.(day.date);
                  }}
                  style={[
                    styles.heatmapCell,
                    { backgroundColor: heatColors[day.level] ?? heatColors[0] },
                    day.isFuture && styles.heatmapCellFuture,
                    day.date === selectedDate && styles.heatmapCellSelected,
                  ]}
                  testID={`analytics-heatmap-day-${day.date}`}
                />
              ))}
            </View>
          ))}
        </View>
      </View>

      <View style={styles.heatmapLegend} testID="analytics-heatmap-legend">
        <Text style={styles.legendTitle}>分档</Text>
        {HEAT_LEGEND.map((item) => (
          <View key={item.level} style={styles.legendItem}>
            <View
              style={[
                styles.legendSwatch,
                { backgroundColor: heatColors[item.level] },
              ]}
            />
            <Text style={styles.legendText}>{item.label}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.heatmapNote}>
        色块为观看分钟分档，虚线格为未来日期，浅色格为无观看记录。
      </Text>
      {!hasRecords ? (
        <Text style={styles.heatmapNote} testID="analytics-heatmap-empty">
          最近 12 周暂无观看记录。
        </Text>
      ) : null}
      {selected ? (
        <Text
          style={styles.heatmapSelected}
          testID="analytics-heatmap-selected"
        >
          {formatDateCn(selected.date)} ·{" "}
          {selected.watchedSec > 0
            ? `观看 ${formatDuration(selected.watchedSec)}`
            : "无观看记录"}
        </Text>
      ) : null}
    </View>
  );
}

function TrendSection({
  trend,
  windowDays,
  windowSec,
}: {
  trend: AnalyticsTrendDTO;
  windowDays: AnalyticsWindowDays;
  windowSec: number;
}) {
  const styles = useStyles();
  const maxDaySec = Math.max(1, trend.maxDaySec);
  const lastIndex = trend.days.length - 1;
  return (
    <View style={styles.section} testID="analytics-trend">
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionTitle}>近 {windowDays} 天每日趋势</Text>
        <Text style={styles.sectionMeta}>
          {formatDateCn(trend.from)} – {formatDateCn(trend.to)}
        </Text>
      </View>
      <Text style={styles.sectionHint}>
        按天补零。日柱按观看日逐日去重，窗口合计按整个区间独立去重。
      </Text>

      <View style={styles.trendChart}>
        {trend.days.map((day, index) => {
          const barHeight =
            day.watchedSec <= 0
              ? 2
              : Math.max(4, Math.round((day.watchedSec / maxDaySec) * 92));
          const axisLabel =
            windowDays === 7
              ? weekdayLabel(day.date)
              : index === 0 || index === lastIndex || index % 5 === 0
                ? `${Number(day.date.slice(5, 7))}/${Number(day.date.slice(8, 10))}`
                : "";
          return (
            <View key={day.date} style={styles.trendColumn}>
              <View style={styles.trendBarTrack}>
                <View
                  accessible
                  accessibilityLabel={`${formatDateCn(day.date)}，观看 ${formatDuration(day.watchedSec)}`}
                  accessibilityRole="image"
                  style={[styles.trendBar, { height: barHeight }]}
                  testID={`analytics-trend-bar-${day.date}`}
                />
              </View>
              <Text numberOfLines={1} style={styles.trendAxisLabel}>
                {axisLabel}
              </Text>
            </View>
          );
        })}
      </View>

      <View style={styles.trendSummaryRow}>
        <Text style={styles.trendSummaryText} testID="analytics-trend-sum">
          日柱合计 {formatDuration(trend.sumDailySec)}
        </Text>
        <Text style={styles.trendSummaryText} testID="analytics-trend-window">
          窗口去重 {formatDuration(windowSec)}
        </Text>
        <Text style={styles.trendSummaryText} testID="analytics-trend-max">
          最高一天 {formatDuration(trend.maxDaySec)}
        </Text>
      </View>
      {trend.sumDailySec === 0 ? (
        <Text style={styles.trendEmpty} testID="analytics-trend-empty">
          这个窗口内没有观看记录，日柱已按天补零。
        </Text>
      ) : null}
    </View>
  );
}

function ShareSection({
  watch,
  windowDays,
  titleFor,
}: {
  watch: AnalyticsWatchDTO;
  windowDays: AnalyticsWindowDays;
  titleFor: (courseId: string, fallback: string) => string;
}) {
  const styles = useStyles();
  if (watch.isEmpty) {
    return (
      <View style={styles.section} testID="analytics-share">
        <Text style={styles.sectionTitle}>课程占比</Text>
        <View style={styles.emptyBox} testID="analytics-share-empty">
          <Text style={styles.emptyTitle}>
            近 {windowDays} 天暂无观看记录
          </Text>
          <Text style={styles.emptyText}>
            有观看记录后，这里会显示每门课的窗口时长和占比。
          </Text>
        </View>
      </View>
    );
  }
  return (
    <View style={styles.section} testID="analytics-share">
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionTitle}>课程占比</Text>
        <Text style={styles.sectionMeta}>
          窗口总时长 {formatDuration(watch.windowSec)}
        </Text>
      </View>
      <Text style={styles.sectionHint}>
        每门课的窗口内观看秒数除以可见课程的窗口总秒数。
      </Text>
      <View style={styles.shareList}>
        {watch.courses.map((course) => {
          const shareWidth = `${Math.max(2, Math.round(course.share * 100))}%` as `${number}%`;
          return (
            <View
              key={course.courseId}
              style={styles.shareRow}
              testID={`analytics-share-row-${course.courseId}`}
            >
              <View style={styles.shareTopRow}>
                <Text numberOfLines={1} style={styles.shareName}>
                  {titleFor(course.courseId, course.title)}
                </Text>
                <Text
                  selectable
                  style={styles.sharePercent}
                  testID={`analytics-share-value-${course.courseId}`}
                >
                  {formatPercent(course.share)}
                </Text>
              </View>
              <View style={styles.shareBarTrack}>
                <View
                  style={[styles.shareBarFill, { width: shareWidth }]}
                />
              </View>
              <View style={styles.shareMetaRow}>
                <Text style={styles.shareMetaText}>
                  窗口 {formatDuration(course.windowSec)}
                </Text>
                <Text style={styles.shareMetaText}>
                  累计 {formatDuration(course.totalSec)}
                </Text>
                <Text style={styles.shareMetaText}>
                  本周 {formatDuration(course.weekSec)}
                </Text>
                <Text style={styles.shareMetaText}>
                  本月 {formatDuration(course.monthSec)}
                </Text>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function CompletionSection({
  completion,
}: {
  completion: AnalyticsCompletionDTO;
}) {
  const styles = useStyles();
  return (
    <View style={styles.section} testID="analytics-completion">
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionTitle}>完成率与连续完成天数</Text>
        <Text style={styles.sectionMeta}>
          {formatDateCn(completion.from)} – {formatDateCn(completion.to)}
        </Text>
      </View>
      <View style={styles.completionTop}>
        <View style={styles.completionMain}>
          <Text style={styles.metricLabel}>完成率</Text>
          <Text
            selectable
            style={styles.completionRate}
            testID="analytics-completion-rate"
          >
            {formatPercent(completion.completionRate)}
          </Text>
        </View>
        <View style={styles.completionMain}>
          <Text style={styles.metricLabel}>连续完成天数</Text>
          <Text
            selectable
            style={styles.completionRate}
            testID="analytics-streak"
          >
            {completion.streakDays} 天
          </Text>
        </View>
      </View>
      {!completion.hasStats ? (
        <Text style={styles.completionEmpty} testID="analytics-completion-empty">
          无可统计任务
        </Text>
      ) : null}
      <View style={styles.completionCounts}>
        <Text style={styles.countChip}>
          已完成 {completion.doneCount}
        </Text>
        <Text style={styles.countChip}>
          待办 {completion.pendingCount}
        </Text>
        <Text style={styles.countChip}>
          已跳过 {completion.skippedCount}
        </Text>
        <Text style={styles.countChip}>
          已替代 {completion.supersededCount}
        </Text>
      </View>
      <Text style={styles.sectionHint}>
        完成率按所选日期内的任务排期日统计。已完成除以（已完成 + 待办），已跳过与已替代不计入。
      </Text>
      <Text style={styles.sectionHint}>
        连续天数从今天向前看，休息日与无任务日跳过，今天尚未结束不会立即中断。
        {completion.streakBreakDate
          ? ` 最近阻断日 ${formatDateCn(completion.streakBreakDate)}。`
          : ""}
      </Text>
    </View>
  );
}

function PlanComparisonSection({
  plan,
}: {
  plan: AnalyticsPlanComparisonDTO;
}) {
  const styles = useStyles();
  return (
    <View style={styles.section} testID="analytics-plan-comparison">
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionTitle}>计划与观看对照</Text>
        <Text style={styles.sectionMeta}>
          {formatDateCn(plan.from)} – {formatDateCn(plan.to)}
        </Text>
      </View>
      <View style={styles.metricGrid}>
        <MetricBox
          label="计划任务分钟快照"
          value={`${plan.plannedTaskMinutes} 分钟`}
          testID="analytics-planned-minutes"
        />
        <MetricBox
          label="完成任务分钟快照"
          value={`${plan.completedTaskMinutes} 分钟`}
          testID="analytics-completed-minutes"
        />
        <MetricBox
          label="观看记录覆盖时长"
          value={formatDuration(plan.watchedSec)}
          detail="按观看日统计"
          testID="analytics-watched-coverage"
        />
        <MetricBox
          label="当前剩余分钟"
          value={`${plan.remainingMinutes} 分钟`}
          detail={`${plan.remainingTaskCount} 项待办`}
          testID="analytics-remaining-minutes"
        />
      </View>
      <View style={styles.planExtraRow}>
        <Text style={styles.planExtraText} testID="analytics-blocked">
          受阻 {plan.blockedCount} 项 · {plan.blockedMinutes} 分钟
        </Text>
        <Text style={styles.planExtraText}>
          已跳过 {plan.skippedTaskMinutes} 分钟
        </Text>
      </View>
      <Text style={styles.planWeekText} testID="analytics-due-this-week">
        本周到期仍待办 {plan.dueThisWeekPendingCount} 项 · 按当前排期计算
      </Text>
      <Text style={styles.sectionHint}>
        计划分钟与完成分钟使用任务计划分钟快照；观看记录覆盖时长按观看日统计，两者口径不同。
      </Text>
    </View>
  );
}

function PredictionSection({
  prediction,
  courseId,
  showWarning,
  onDismissWarning,
  onAdjust,
}: {
  prediction: AnalyticsPredictionDTO | null;
  courseId: string | null;
  showWarning: boolean;
  onDismissWarning: () => void;
  onAdjust?: (courseId: string) => void;
}) {
  const styles = useStyles();
  if (prediction === null) {
    return (
      <View
        style={styles.predictionHint}
        testID="analytics-prediction-hint"
      >
        <Text style={styles.sectionHint}>
          选择单门课，查看当前排期结束日、按近期速度预计的结束日和落后预警。
        </Text>
      </View>
    );
  }

  if (prediction.status === "completed") {
    return (
      <View style={styles.section} testID="analytics-prediction">
        <Text style={styles.sectionTitle}>完成预测</Text>
        <Text style={styles.predictionMessage} testID="analytics-prediction-message">
          {prediction.message ?? "这门课的计划任务已全部完成。"}
        </Text>
      </View>
    );
  }

  if (prediction.status === "unavailable") {
    const fallbackMessage =
      (prediction.reason && PREDICTION_REASON_TEXT[prediction.reason]) ??
      "暂时无法预测完成日期。";
    return (
      <View style={styles.section} testID="analytics-prediction">
        <Text style={styles.sectionTitle}>完成预测</Text>
        <Text style={styles.predictionMessage} testID="analytics-prediction-message">
          {prediction.message ?? fallbackMessage}
        </Text>
        {prediction.reason ? (
          <Text style={styles.predictionReason} testID="analytics-prediction-reason">
            原因 {prediction.reason}
          </Text>
        ) : null}
        {prediction.currentFinishDate ? (
          <Text style={styles.sectionHint}>
            当前排期结束日 {formatDateCn(prediction.currentFinishDate)}
          </Text>
        ) : null}
      </View>
    );
  }

  const comparison = prediction.comparison;
  const basisText = comparison
    ? comparison.basis === "deadline"
      ? `比较截止日 ${formatDateCn(comparison.basisDate)}`
      : `比较当前计划结束日 ${formatDateCn(comparison.basisDate)}`
    : "";
  return (
    <View style={styles.section} testID="analytics-prediction">
      <Text style={styles.sectionTitle}>完成预测</Text>
      <View style={styles.predictionDates}>
        <MetricBox
          label="当前排期结束日"
          value={
            prediction.currentFinishDate
              ? formatDateCn(prediction.currentFinishDate)
              : "—"
          }
          testID="analytics-prediction-current-finish"
        />
        <MetricBox
          label="按近期速度预计"
          value={
            prediction.estimatedEndDate
              ? formatDateCn(prediction.estimatedEndDate)
              : "—"
          }
          testID="analytics-prediction-estimated-end"
        />
      </View>
      <Text style={styles.predictionBasis} testID="analytics-prediction-basis">
        估算依据　{prediction.sample.from} 至 {prediction.sample.to} 的 7 个自然日中有{" "}
        {prediction.sample.eligibleStudyDays} 个学习日，完成{" "}
        {prediction.sample.completedMinutes} 分钟，日均{" "}
        {prediction.sample.dailyAverageMinutes} 分钟。
      </Text>
      <Text style={styles.sectionHint}>
        今天已完成 {prediction.sample.todayCompletedMinutes} 分钟，今天可用额度{" "}
        {prediction.sample.todayCapacityMinutes} 分钟。
        {prediction.estimatedAdditionalStudyDays !== null
          ? ` 预计还需 ${prediction.estimatedAdditionalStudyDays} 个学习日。`
          : ""}
      </Text>
      <Text style={styles.sectionHint}>
        按当前剩余 {prediction.remainingMinutes} 分钟、{prediction.remainingTaskCount} 项待办估算。
      </Text>

      {comparison ? (
        <Text
          style={
            comparison.shouldWarn
              ? styles.comparisonWarning
              : styles.comparisonGood
          }
          testID="analytics-comparison-status"
        >
          {comparison.label} · {basisText}
        </Text>
      ) : null}

      {comparison && comparison.shouldWarn && showWarning ? (
        <View
          accessibilityRole="alert"
          style={styles.warningCard}
          testID="analytics-lag-warning"
        >
          <Text style={styles.warningEyebrow}>落后预警</Text>
          <Text style={styles.warningTitle} testID="analytics-lag-days">
            {comparison.label}
          </Text>
          <Text style={styles.warningText}>
            {comparison.basis === "deadline"
              ? `预计结束日晚于截止日 ${formatDateCn(comparison.basisDate)}，晚 ${comparison.delayDays} 天。`
              : `预计结束日晚于当前计划结束日 ${formatDateCn(comparison.basisDate)}，晚 ${comparison.delayDays} 天。`}
          </Text>
          <View style={styles.warningActions}>
            <Pressable
              accessibilityRole="button"
              onPress={onDismissWarning}
              style={({ pressed }) => [
                styles.warningButtonQuiet,
                pressed && styles.pressed,
              ]}
              testID="analytics-lag-keep"
            >
              <Text style={styles.warningButtonQuietText}>保持计划</Text>
            </Pressable>
            {comparison.canPreviewAdjust ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: !onAdjust }}
                disabled={!onAdjust}
                onPress={() => {
                  if (courseId && onAdjust) onAdjust(courseId);
                }}
                style={({ pressed }) => [
                  styles.warningButton,
                  pressed && styles.pressed,
                ]}
                testID="analytics-lag-preview"
              >
                <Text style={styles.warningButtonText}>预览调整</Text>
              </Pressable>
            ) : null}
            {comparison.canEditTarget ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: !onAdjust }}
                disabled={!onAdjust}
                onPress={() => {
                  if (courseId && onAdjust) onAdjust(courseId);
                }}
                style={({ pressed }) => [
                  styles.warningButtonQuiet,
                  pressed && styles.pressed,
                ]}
                testID="analytics-lag-edit-target"
              >
                <Text style={styles.warningButtonQuietText}>修改目标</Text>
              </Pressable>
            ) : null}
          </View>
          <Text style={styles.warningFootnote}>
            预览调整只会打开该课程的计划编辑器，确认预览后才会应用。
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export default function AnalyticsPanel({
  backend,
  refreshToken = 0,
  onOpenDate,
  onAdjust,
}: AnalyticsPanelProps) {
  const styles = useStyles();
  const analyticsApi = backend.analytics;
  const available =
    !!analyticsApi && typeof analyticsApi.get === "function";

  const [windowDays, setWindowDays] = useState<AnalyticsWindowDays>(7);
  const [courseId, setCourseId] = useState<string | null>(null);
  const [data, setData] = useState<AnalyticsDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<UiError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [catalog, setCatalog] = useState<CourseChoice[]>([]);
  const [dismissedWarningKey, setDismissedWarningKey] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (!available) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const listed = backend.courses?.list?.() ?? [];
        if (!active) return;
        setCatalog(
          listed.map((course) => ({
            courseId: course.id,
            title: course.title,
          })),
        );
      } catch {
        // The analytics payload still carries original titles as a fallback.
      }
    });
    return () => {
      active = false;
    };
  }, [backend, available, refreshToken]);

  useEffect(() => {
    if (!available || !analyticsApi) return;
    let active = true;
    setLoading(true);
    setError(null);
    setData(null);
    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const next = analyticsApi.get(courseId, windowDays);
        if (!active) return;
        setData(next);
      } catch (loadError) {
        if (active) setError(toUiError(loadError));
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [
    backend,
    available,
    analyticsApi,
    courseId,
    windowDays,
    reloadKey,
    refreshToken,
  ]);

  const aliasByCourseId = useMemo(() => {
    const map = new Map<string, string>();
    for (const choice of catalog) map.set(choice.courseId, choice.title);
    return map;
  }, [catalog]);

  const fallbackChoices: CourseChoice[] = useMemo(
    () =>
      data
        ? data.watch.courses.map((course) => ({
            courseId: course.courseId,
            title: course.title,
          }))
        : [],
    [data],
  );
  const choices = catalog.length > 0 ? catalog : fallbackChoices;

  function titleForCourse(id: string, fallback: string): string {
    return aliasByCourseId.get(id) ?? fallback;
  }

  if (!available) return null;

  const comparison = data?.prediction?.comparison ?? null;
  const warningKey =
    comparison && data?.prediction
      ? [
          data.courseId ?? "",
          data.windowDays,
          data.prediction.estimatedEndDate ?? "",
          comparison.basisDate,
          comparison.deltaDays,
        ].join("|")
      : null;
  const showWarning = !!comparison?.shouldWarn && dismissedWarningKey !== warningKey;

  return (
    <View style={styles.root} testID="analytics-panel">
      <View style={styles.header}>
        <Text style={styles.eyebrow}>ANALYTICS</Text>
        <Text style={styles.title}>学习分析</Text>
        <Text style={styles.subtitle}>
          按上海时间汇总本地观看记录与当前排期，可切换课程范围与时间窗口。
        </Text>
      </View>

      <View style={styles.controls}>
        <View style={styles.controlBlock}>
          <Text style={styles.controlLabel}>范围</Text>
          <View style={styles.segmented}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: courseId === null }}
              onPress={() => setCourseId(null)}
              style={[
                styles.segment,
                courseId === null && styles.segmentSelected,
              ]}
              testID="analytics-scope-all"
            >
              <Text
                style={[
                  styles.segmentText,
                  courseId === null && styles.segmentTextSelected,
                ]}
              >
                全部课程
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: courseId !== null }}
              onPress={() => {
                if (courseId === null && choices.length > 0) {
                  setCourseId(choices[0].courseId);
                }
              }}
              style={[
                styles.segment,
                courseId !== null && styles.segmentSelected,
              ]}
              testID="analytics-scope-single"
            >
              <Text
                style={[
                  styles.segmentText,
                  courseId !== null && styles.segmentTextSelected,
                ]}
              >
                单门课
              </Text>
            </Pressable>
          </View>
          {courseId !== null ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.courseScroll}
            >
              {choices.map((choice) => (
                <Pressable
                  key={choice.courseId}
                  accessibilityRole="button"
                  accessibilityState={{ selected: courseId === choice.courseId }}
                  onPress={() => setCourseId(choice.courseId)}
                  style={[
                    styles.courseChip,
                    courseId === choice.courseId && styles.courseChipSelected,
                  ]}
                  testID={`analytics-course-option-${choice.courseId}`}
                >
                  <Text
                    style={[
                      styles.courseChipText,
                      courseId === choice.courseId && styles.courseChipTextSelected,
                    ]}
                  >
                    {choice.title}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
        </View>

        <View style={styles.controlBlock}>
          <Text style={styles.controlLabel}>时间窗口</Text>
          <View style={styles.segmented}>
            {([7, 30] as const).map((days) => (
              <Pressable
                key={days}
                accessibilityRole="button"
                accessibilityState={{ selected: windowDays === days }}
                onPress={() => setWindowDays(days)}
                style={[
                  styles.segment,
                  windowDays === days && styles.segmentSelected,
                ]}
                testID={`analytics-window-${days}`}
              >
                <Text
                  style={[
                    styles.segmentText,
                    windowDays === days && styles.segmentTextSelected,
                  ]}
                >
                  近 {days} 天
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>

      {loading ? (
        <View style={styles.loadingRow} testID="analytics-loading">
          <ActivityIndicator color={COLORS.primary} />
          <Text style={styles.loadingText}>正在分析学习记录…</Text>
        </View>
      ) : error ? (
        <View style={styles.errorBox} testID="analytics-error">
          <Text style={styles.errorTitle}>学习分析读取失败</Text>
          <Text style={styles.errorCode}>错误码 {error.code}</Text>
          <Text selectable style={styles.errorText}>
            {error.message}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setReloadKey((value) => value + 1)}
            style={({ pressed }) => [
              styles.retryButton,
              pressed && styles.pressed,
            ]}
            testID="analytics-retry"
          >
            <Text style={styles.retryButtonText}>重新读取分析</Text>
          </Pressable>
        </View>
      ) : data ? (
        <View style={styles.content}>
          <View style={styles.watchSummary} testID="analytics-watch-summary">
            <Text style={styles.watchSummaryTitle}>
              {data.courseId === null
                ? "全部可见课程"
                : titleForCourse(
                    data.courseId,
                    data.courseTitle ?? data.courseId,
                  )}
            </Text>
            <View style={styles.watchSummaryRow}>
              <Text style={styles.watchSummaryItem}>
                窗口 {formatDuration(data.watch.windowSec)}
              </Text>
              <Text style={styles.watchSummaryItem}>
                累计 {formatDuration(data.watch.totalSec)}
              </Text>
              <Text style={styles.watchSummaryItem}>
                本周 {formatDuration(data.watch.weekSec)}
              </Text>
              <Text style={styles.watchSummaryItem}>
                本月 {formatDuration(data.watch.monthSec)}
              </Text>
            </View>
          </View>

          <HeatmapSection heatmap={data.heatmap} onOpenDate={onOpenDate} />
          <TrendSection
            trend={data.trend}
            windowDays={data.windowDays}
            windowSec={data.watch.windowSec}
          />
          {data.courseId === null ? (
            <ShareSection
              watch={data.watch}
              windowDays={data.windowDays}
              titleFor={titleForCourse}
            />
          ) : null}
          <CompletionSection completion={data.completion} />
          <PlanComparisonSection plan={data.plan} />
          <PredictionSection
            prediction={data.prediction}
            courseId={data.courseId}
            showWarning={showWarning}
            onDismissWarning={() => setDismissedWarningKey(warningKey)}
            onAdjust={onAdjust}
          />
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    gap: 14,
  },
  header: {
    paddingHorizontal: 2,
  },
  eyebrow: {
    color: COLORS.faint,
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
  },
  title: {
    color: COLORS.text,
    fontSize: 20,
    fontWeight: "800",
    marginTop: 4,
  },
  subtitle: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  controls: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
    padding: 14,
  },
  controlBlock: {
    gap: 7,
  },
  controlLabel: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: "700",
  },
  segmented: {
    backgroundColor: "#F0ECE1",
    borderRadius: 10,
    flexDirection: "row",
    gap: 4,
    padding: 3,
  },
  segment: {
    alignItems: "center",
    borderRadius: 8,
    flex: 1,
    justifyContent: "center",
    minHeight: 36,
    paddingHorizontal: 8,
  },
  segmentSelected: {
    backgroundColor: COLORS.primary,
  },
  segmentText: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: "600",
  },
  segmentTextSelected: {
    color: "#FFFDF8",
    fontWeight: "800",
  },
  courseScroll: {
    marginTop: 2,
  },
  courseChip: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.border,
    borderRadius: 16,
    borderWidth: 1,
    marginRight: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  courseChipSelected: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  courseChipText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "600",
  },
  courseChipTextSelected: {
    color: "#FFFDF8",
  },
  content: {
    gap: 12,
  },
  watchSummary: {
    backgroundColor: COLORS.primarySoft,
    borderColor: "#C9DED6",
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  watchSummaryTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  watchSummaryRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 4,
  },
  watchSummaryItem: {
    color: COLORS.primary,
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: "700",
  },
  section: {
    backgroundColor: COLORS.card,
    borderColor: COLORS.border,
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
  },
  sectionHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-between",
  },
  sectionTitle: {
    color: COLORS.text,
    fontSize: 17,
    fontWeight: "800",
  },
  sectionMeta: {
    color: COLORS.faint,
    fontFamily: MONO_FONT,
    fontSize: 10,
    marginTop: 3,
  },
  sectionHint: {
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 5,
  },
  heatmapGrid: {
    flexDirection: "row",
    gap: 5,
    marginTop: 12,
  },
  heatmapWeekdayColumn: {
    width: 16,
    gap: 3,
  },
  heatmapMonthSpacer: {
    height: 12,
  },
  heatmapWeekdayCell: {
    alignItems: "center",
    aspectRatio: 1,
    justifyContent: "center",
  },
  heatmapWeekdayText: {
    color: COLORS.faint,
    fontSize: 8,
    lineHeight: 10,
  },
  heatmapWeeks: {
    flex: 1,
    flexDirection: "row",
    gap: 3,
  },
  heatmapWeekColumn: {
    flex: 1,
    gap: 3,
  },
  heatmapMonthLabel: {
    color: COLORS.faint,
    fontSize: 8,
    height: 12,
    lineHeight: 10,
  },
  heatmapCell: {
    aspectRatio: 1,
    borderRadius: 3,
  },
  heatmapCellFuture: {
    backgroundColor: "#F7F5EE",
    borderColor: COLORS.border,
    borderStyle: "dashed",
    borderWidth: 1,
  },
  heatmapCellSelected: {
    borderColor: COLORS.text,
    borderWidth: 2,
  },
  heatmapLegend: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  legendTitle: {
    color: COLORS.faint,
    fontSize: 10,
    fontWeight: "700",
  },
  legendItem: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
  },
  legendSwatch: {
    borderRadius: 2,
    height: 10,
    width: 10,
  },
  legendText: {
    color: COLORS.muted,
    fontSize: 9,
  },
  heatmapNote: {
    color: COLORS.faint,
    fontSize: 10,
    lineHeight: 15,
    marginTop: 5,
  },
  heatmapSelected: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 5,
  },
  trendChart: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: 2,
    marginTop: 12,
  },
  trendColumn: {
    alignItems: "center",
    flex: 1,
    gap: 3,
  },
  trendBarTrack: {
    alignItems: "center",
    height: 96,
    justifyContent: "flex-end",
    width: "100%",
  },
  trendBar: {
    backgroundColor: COLORS.primary,
    borderRadius: 2,
    minWidth: 3,
    width: "100%",
  },
  trendAxisLabel: {
    color: COLORS.faint,
    fontSize: 8,
    lineHeight: 10,
  },
  trendSummaryRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  trendSummaryText: {
    color: COLORS.primary,
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: "700",
  },
  trendEmpty: {
    color: COLORS.muted,
    fontSize: 11,
    marginTop: 5,
  },
  emptyBox: {
    alignItems: "center",
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    marginTop: 10,
    padding: 18,
  },
  emptyTitle: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "700",
  },
  emptyText: {
    color: COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 4,
    textAlign: "center",
  },
  shareList: {
    gap: 10,
    marginTop: 12,
  },
  shareRow: {
    backgroundColor: COLORS.surface,
    borderColor: "#E5DFD2",
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },
  shareTopRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  shareName: {
    color: COLORS.text,
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
  },
  sharePercent: {
    color: COLORS.primary,
    fontFamily: MONO_FONT,
    fontSize: 15,
    fontWeight: "800",
  },
  shareBarTrack: {
    backgroundColor: "#E8E3D6",
    borderRadius: 4,
    height: 6,
    marginTop: 7,
    overflow: "hidden",
  },
  shareBarFill: {
    backgroundColor: COLORS.primary,
    borderRadius: 4,
    height: 6,
  },
  shareMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 6,
  },
  shareMetaText: {
    color: COLORS.muted,
    fontFamily: MONO_FONT,
    fontSize: 9,
  },
  completionTop: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
  },
  completionMain: {
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    flex: 1,
    padding: 10,
  },
  completionRate: {
    color: COLORS.primary,
    fontFamily: MONO_FONT,
    fontSize: 25,
    fontWeight: "800",
    marginTop: 4,
  },
  completionEmpty: {
    color: COLORS.muted,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 6,
  },
  completionCounts: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 10,
  },
  countChip: {
    backgroundColor: "#F0ECE1",
    borderRadius: 8,
    color: COLORS.text,
    fontSize: 11,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  metricGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  metricBox: {
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    flexBasis: "47%",
    flexGrow: 1,
    padding: 10,
  },
  metricLabel: {
    color: COLORS.muted,
    fontSize: 10,
    fontWeight: "700",
  },
  metricValue: {
    color: COLORS.primary,
    fontFamily: MONO_FONT,
    fontSize: 16,
    fontWeight: "800",
    marginTop: 4,
  },
  metricDetail: {
    color: COLORS.faint,
    fontSize: 10,
    marginTop: 2,
  },
  planExtraRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 10,
  },
  planExtraText: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: "600",
  },
  planWeekText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 8,
  },
  predictionHint: {
    paddingHorizontal: 2,
  },
  predictionDates: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  predictionBasis: {
    color: COLORS.text,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
  },
  predictionMessage: {
    color: COLORS.text,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 10,
  },
  predictionReason: {
    color: COLORS.faint,
    fontFamily: MONO_FONT,
    fontSize: 10,
    marginTop: 4,
  },
  comparisonWarning: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 10,
  },
  comparisonGood: {
    color: COLORS.good,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 10,
  },
  warningCard: {
    backgroundColor: COLORS.warningSurface,
    borderColor: COLORS.warningBorder,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
    padding: 12,
  },
  warningEyebrow: {
    color: COLORS.warning,
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
  },
  warningTitle: {
    color: COLORS.warning,
    fontSize: 20,
    fontWeight: "800",
    marginTop: 2,
  },
  warningText: {
    color: COLORS.warning,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 3,
  },
  warningActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  warningButton: {
    backgroundColor: COLORS.primary,
    borderRadius: 8,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 14,
  },
  warningButtonText: {
    color: "#FFFDF8",
    fontSize: 12,
    fontWeight: "800",
  },
  warningButtonQuiet: {
    backgroundColor: "#FFFDF8",
    borderColor: COLORS.warningBorder,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 14,
  },
  warningButtonQuietText: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: "800",
  },
  warningFootnote: {
    color: COLORS.warning,
    fontSize: 10,
    lineHeight: 15,
    marginTop: 6,
  },
  pressed: {
    opacity: 0.72,
  },
  loadingRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 9,
    paddingVertical: 20,
  },
  loadingText: {
    color: COLORS.muted,
    fontSize: 13,
  },
  errorBox: {
    backgroundColor: COLORS.errorSurface,
    borderColor: COLORS.errorBorder,
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
  },
  errorCode: {
    color: COLORS.error,
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 3,
  },
  errorTitle: {
    color: COLORS.error,
    fontSize: 15,
    fontWeight: "800",
    marginBottom: 4,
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
    color: "#FFFDF8",
    fontSize: 13,
    fontWeight: "700",
  },
});
