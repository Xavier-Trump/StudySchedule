import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { TaskDTO } from "../../backend/src/index.ts";
import type { Workspace } from "../hooks/useWorkspace.ts";

interface TodayOverviewProps { workspace: Workspace; busy: boolean; onSelect: (id: string) => void; }
interface CourseGroup { id: string; title: string; tasks: TaskDTO[]; }

function blockedReasonLabel(reason: TaskDTO["blockedReason"]): string {
  switch (reason) {
    case "EPISODE_UNAVAILABLE":
      return "视频不可用";
    case "EPISODE_EXCLUDED":
      return "该集已从计划排除";
    case "DURATION_CHANGED":
      return "视频时长发生变化";
    default:
      return "其他原因";
  }
}

function isSuperseded(task: TaskDTO): boolean {
  return (task.status as string) === "superseded";
}

function summarize(tasks: readonly TaskDTO[]) {
  const visible = tasks.filter((task) => !isSuperseded(task));
  const pendingTasks = visible.filter((task) => task.status === "pending");
  const done = visible.filter((task) => task.status === "done").length;
  const skipped = visible.filter((task) => task.status === "skipped").length;
  const blockedTasks = pendingTasks.filter((task) => task.blockedReason);
  const reasonCounts = new Map<string, number>();
  for (const task of blockedTasks) {
    const label = blockedReasonLabel(task.blockedReason);
    reasonCounts.set(label, (reasonCounts.get(label) ?? 0) + 1);
  }
  return {
    done, pending: pendingTasks.length, skipped, actionable: done + pendingTasks.length,
    remainingMinutes: pendingTasks.reduce((total, task) => total + task.plannedMinutes, 0),
    blocked: blockedTasks.length,
    blockedMinutes: blockedTasks.reduce((total, task) => total + task.plannedMinutes, 0),
    blockedReasons: [...reasonCounts.entries()]
      .map(([label, count]) => (count > 1 ? `${label} ×${count}` : label))
      .join("、"),
  };
}

export default function TodayOverview({
  workspace,
  busy,
  onSelect,
}: TodayOverviewProps) {
  const [expanded, setExpanded] = useState(true);
  const day = workspace.day;
  const nextPendingDate =
    (day as Workspace["day"] & { nextPendingDate?: string | null })
      .nextPendingDate ?? null;
  const tasks = day.tasks.filter((task) => !isSuperseded(task));
  const taskMap = new Map<string, TaskDTO[]>();
  for (const task of tasks) {
    taskMap.set(task.courseId, [...(taskMap.get(task.courseId) ?? []), task]);
  }
  const groups: CourseGroup[] = workspace.courses
    .filter((course) => taskMap.has(course.id) || course.activePlan !== null)
    .map((course) => ({
      id: course.id,
      title: course.title,
      tasks: taskMap.get(course.id) ?? [],
    }));
  const knownIds = new Set(workspace.courses.map((course) => course.id));
  for (const [courseId, groupTasks] of taskMap) {
    if (!knownIds.has(courseId)) groups.push({ id: courseId, title: groupTasks[0]?.courseTitle ?? "未命名课程", tasks: groupTasks });
  }
  const total = summarize(tasks);
  const globalWarnings = day.warnings.filter(
    (warning) => warning.code === "GLOBAL_DAILY_OVERLOAD",
  );
  const totalProgress =
    total.actionable > 0
      ? `完成 ${total.done}/${total.actionable}`
      : total.skipped > 0
        ? "无可执行任务"
        : "今日无任务";

  return (
    <View style={styles.root} testID="today-overview">
      <View style={styles.header}>
        <View style={styles.flex}>
          <Text style={styles.kicker}>今日总览 · {day.date}</Text>
          <Text style={styles.title}>今日全部</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
          style={({ pressed }) => [styles.toggle, pressed && styles.pressed]} testID="today-overview-toggle">
          <Text style={styles.toggleText}>
            {expanded ? "收起" : "展开"}
          </Text>
        </Pressable>
      </View>

      <View style={styles.summaryRow}>
        <Text style={styles.pillStrong} testID="overview-total-progress">
          {totalProgress}
        </Text>
        <Text style={styles.pill}>待办 {total.pending} 项</Text>
        <Text style={styles.pill}>预计剩余 {total.remainingMinutes} 分钟</Text>
        {total.skipped > 0 ? (
          <Text style={styles.pill}>已跳过 {total.skipped} 项</Text>
        ) : null}
      </View>

      {globalWarnings.length > 0 ? (
        <View style={styles.warningBox} testID="overview-global-warning">
          <Text style={styles.warningTitle}>全局负荷提醒</Text>
          {globalWarnings.map((warning, index) => (
            <Text key={index} style={styles.warningText}>{warning.message}</Text>
          ))}
        </View>
      ) : null}

      {expanded ? (
        <View style={styles.content} testID="today-overview-content">
          {groups.length === 0 ? (
            <View style={styles.emptyBox} testID="overview-empty">
              <Text style={styles.emptyTitle}>{total.skipped > 0 || nextPendingDate ? "今日没有可执行任务" : "今日无任务"}</Text>
              <Text style={styles.emptyText}>{nextPendingDate ? `下一个有待办日期：${nextPendingDate}` : "当前没有待办或已排期课程。"}</Text>
            </View>
          ) : (
            groups.map((group) => {
              const summary = summarize(group.tasks);
              const percent = summary.actionable > 0 ? Math.round((summary.done / summary.actionable) * 100) : 0;
              const progressLabel =
                summary.actionable > 0
                  ? `完成 ${summary.done}/${summary.actionable}`
                  : summary.skipped > 0
                    ? "无可执行任务"
                    : "今日无任务";
              return (
                <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }}
                  disabled={busy} key={group.id}
                  onPress={() => onSelect(group.id)}
                  style={({ pressed }) => [styles.group, busy && styles.disabled, pressed && !busy && styles.pressed]}
                  testID={`today-overview-course-${group.id}`}>
                  <View style={styles.groupTop}>
                    <Text style={styles.groupTitle}>{group.title}</Text>
                    <Text style={styles.openText}>{busy ? "处理中…" : "进入 ›"}</Text>
                  </View>
                  <Text style={styles.groupMeta}>
                    {progressLabel} · 待办 {summary.pending} 项 · 预计剩余 {summary.remainingMinutes} 分钟
                    {summary.skipped > 0 ? ` · 已跳过 ${summary.skipped} 项` : ""}
                  </Text>
                  {summary.actionable > 0 ? (
                    <View style={styles.bar}>
                      <View style={[styles.barFill, { width: `${percent}%` }]} />
                    </View>
                  ) : null}
                  {summary.blocked > 0 ? (
                    <Text style={styles.blockedText}>
                      受阻 {summary.blocked} 项 · {summary.blockedMinutes}{" "}
                      分钟 · {summary.blockedReasons}
                    </Text>
                  ) : null}
                  {summary.actionable === 0 ? (
                    <Text style={styles.emptyText}>
                      {nextPendingDate
                        ? `下一个有待办日期：${nextPendingDate}`
                        : "今日没有可执行任务，暂无后续排期。"}
                    </Text>
                  ) : null}
                  {summary.done > 0 && summary.pending === 0 ? (
                    <Text style={styles.doneText}>今日已全部完成</Text>
                  ) : null}
                </Pressable>
              );
            })
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: "#FFFDF8", borderColor: "#DCD6C8", borderRadius: 16, borderWidth: 1, padding: 16 },
  header: { alignItems: "center", flexDirection: "row", gap: 10, justifyContent: "space-between" },
  flex: { flex: 1 },
  kicker: { color: "#8A938E", fontSize: 10, fontWeight: "700", letterSpacing: 0.8 },
  title: { color: "#17211E", fontSize: 22, fontWeight: "800", marginTop: 2 },
  toggle: { backgroundColor: "#EEF5F2", borderRadius: 20, minHeight: 36, paddingHorizontal: 12, paddingVertical: 8 },
  toggleText: { color: "#164E46", fontSize: 12, fontWeight: "700" },
  summaryRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 12 },
  pill: { backgroundColor: "#F4EFE3", borderRadius: 20, color: "#5B655F", fontSize: 11, fontWeight: "600", overflow: "hidden", paddingHorizontal: 9, paddingVertical: 5 },
  pillStrong: { backgroundColor: "#164E46", borderRadius: 20, color: "#FFFDF8", fontSize: 11, fontWeight: "700", overflow: "hidden", paddingHorizontal: 9, paddingVertical: 5 },
  warningBox: { backgroundColor: "#FFF6E5", borderColor: "#E8C98F", borderRadius: 10, borderWidth: 1, gap: 3, marginTop: 10, padding: 10 },
  warningTitle: { color: "#6D4A1B", fontSize: 12, fontWeight: "800" },
  warningText: { color: "#7A5B2E", fontSize: 12, lineHeight: 17 },
  content: { gap: 8, marginTop: 10 },
  group: { backgroundColor: "#FAF7EF", borderColor: "#E1DACB", borderRadius: 11, borderWidth: 1, padding: 11 },
  groupTop: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between" },
  groupTitle: { color: "#17211E", flex: 1, fontSize: 14, fontWeight: "700" },
  openText: { color: "#164E46", fontSize: 11, fontWeight: "700" },
  groupMeta: { color: "#66706B", fontSize: 11, lineHeight: 17, marginTop: 5 },
  bar: { backgroundColor: "#E7E0D2", borderRadius: 4, height: 5, marginTop: 8, overflow: "hidden" },
  barFill: { backgroundColor: "#164E46", borderRadius: 4, height: 5 },
  blockedText: { color: "#8A5311", fontSize: 11, fontWeight: "600", lineHeight: 17, marginTop: 7 },
  doneText: { color: "#164E46", fontSize: 11, fontWeight: "700", marginTop: 7 },
  emptyBox: { alignItems: "center", backgroundColor: "#FAF7EF", borderRadius: 10, padding: 14 },
  emptyTitle: { color: "#24302C", fontSize: 13, fontWeight: "700" },
  emptyText: { color: "#66706B", fontSize: 11, lineHeight: 17, marginTop: 4, textAlign: "center" },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
});
