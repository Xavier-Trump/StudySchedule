import { makeStyles } from "../theme.tsx";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  Text,
  View,
} from "react-native";

import type {
  BackendServices,
  CourseRefreshChangeDTO,
  CourseRefreshPreviewDTO,
  CourseSummaryDTO,
} from "../../backend/src/index.ts";

interface CourseActionsProps {
  backend: BackendServices;
  course: CourseSummaryDTO;
  onChanged: () => Promise<void>;
}

interface UiError {
  code: string;
  message: string;
}

interface ActionError extends UiError {
  title: string;
}

type BusyAction = "preview" | "apply" | "delete" | null;

function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null) return "—";
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = String(safeSeconds % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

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

function CourseActionButton({
  testID,
  label,
  loadingLabel = "处理中…",
  loading = false,
  disabled = false,
  tone = "neutral",
  onPress,
}: {
  testID: string;
  label: string;
  loadingLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  tone?: "neutral" | "danger" | "primary";
  onPress: () => void;
}) {
  const styles = useStyles();
  const blocked = disabled || loading;
  const spinnerColor =
    tone === "primary" ? "#FFFDF8" : "#164E46";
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
          : tone === "danger"
            ? styles.actionButtonDanger
            : styles.actionButtonNeutral,
        blocked && styles.actionButtonDisabled,
        pressed && !blocked && styles.actionButtonPressed,
      ]}
      testID={testID}
    >
      {loading ? (
        <ActivityIndicator color={spinnerColor} size="small" />
      ) : null}
      <Text
        style={[
          styles.actionButtonText,
          tone === "primary"
            ? styles.actionButtonTextPrimary
            : tone === "danger"
              ? styles.actionButtonTextDanger
              : styles.actionButtonTextNeutral,
        ]}
      >
        {loading ? loadingLabel : label}
      </Text>
    </Pressable>
  );
}

export default function CourseActions({
  backend,
  course,
  onChanged,
}: CourseActionsProps) {
  const styles = useStyles();
  const [busy, setBusy] = useState<BusyAction>(null);
  const [preview, setPreview] =
    useState<CourseRefreshPreviewDTO | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requestLock = useRef(false);

  const disabled = busy !== null;

  async function previewRefresh() {
    if (disabled || requestLock.current) return;
    requestLock.current = true;
    setBusy("preview");
    setPreview(null);
    setError(null);
    setNotice(null);
    try {
      const next = await backend.courses.refreshPreview(
        course.id,
        course.version,
      );
      setPreview(next);
    } catch (caught) {
      const uiError = toUiError(caught);
      setError({ ...uiError, title: "刷新预览失败" });
    } finally {
      requestLock.current = false;
      setBusy(null);
    }
  }

  function cancelPreview() {
    if (disabled) return;
    setPreview(null);
    setError(null);
  }

  async function applyRefresh() {
    if (!preview || disabled || requestLock.current) return;
    requestLock.current = true;
    setBusy("apply");
    setError(null);
    setNotice(null);
    try {
      const result = await backend.courses.refreshApply(
        preview.changeId,
        preview.baseVersion,
      );
      setPreview(null);
      setNotice(
        result.planStale || result.requiresReschedule
          ? "课程已更新，课程内容有变化，需重新排期；任务与学习历史未自动改动。"
          : "课程已更新，未自动重排任务。",
      );
      try {
        await onChanged();
      } catch (caught) {
        const uiError = toUiError(caught);
        setError({
          ...uiError,
          title: "刷新课程库失败",
          message: `课程已更新，但刷新课程库失败：${uiError.message}`,
        });
      }
    } catch (caught) {
      const uiError = toUiError(caught);
      setError({ ...uiError, title: "更新课程失败" });
      if (
        uiError.code === "PREVIEW_EXPIRED" ||
        uiError.code === "VERSION_CONFLICT"
      ) {
        setPreview(null);
      }
    } finally {
      requestLock.current = false;
      setBusy(null);
    }
  }

  async function removeCourse() {
    if (disabled || requestLock.current) return;
    requestLock.current = true;
    setBusy("delete");
    setError(null);
    setNotice(null);
    try {
      await backend.courses.remove(course.id, course.version);
      try {
        await onChanged();
      } catch (caught) {
        const uiError = toUiError(caught);
        setError({
          ...uiError,
          title: "刷新课程库失败",
          message: `课程已隐藏，但刷新课程库失败：${uiError.message}`,
        });
      }
    } catch (caught) {
      const uiError = toUiError(caught);
      setError({ ...uiError, title: "隐藏课程失败" });
    } finally {
      requestLock.current = false;
      setBusy(null);
    }
  }

  function confirmRemoveCourse() {
    if (disabled) return;
    Alert.alert(
      "隐藏课程",
      "从课程库/学习页隐藏；任务、计划、学习历史仍保留；可在“已隐藏课程”中恢复。",
      [
        { text: "取消", style: "cancel" },
        {
          text: "隐藏课程",
          style: "destructive",
          onPress: () => {
            void removeCourse();
          },
        },
      ],
    );
  }

  const counts = preview
    ? [
        { label: "新增", value: preview.diff.added.length },
        { label: "恢复", value: preview.diff.readded.length },
        { label: "失效", value: preview.diff.removed.length },
        {
          label: "时长变化",
          value: preview.diff.durationChanged.length,
        },
        {
          label: "其他元数据变化",
          value: preview.diff.metadataChanged.length,
        },
        {
          label: "课程资料",
          value: preview.diff.courseMetadata ? 1 : 0,
        },
      ]
    : [];
  const changeGroups = preview
    ? [
        {
          key: "added",
          label: "新增分集",
          changes: preview.diff.added,
          detail: (change: CourseRefreshChangeDTO) =>
            `时长 ${formatDuration(change.newDurationSec)}`,
        },
        {
          key: "readded",
          label: "恢复分集",
          changes: preview.diff.readded,
          detail: (change: CourseRefreshChangeDTO) =>
            `时长 ${formatDuration(change.oldDurationSec)} → ${formatDuration(change.newDurationSec)}`,
        },
        {
          key: "removed",
          label: "失效分集",
          changes: preview.diff.removed,
          detail: (change: CourseRefreshChangeDTO) =>
            `原时长 ${formatDuration(change.oldDurationSec)}`,
        },
        {
          key: "duration",
          label: "时长变化",
          changes: preview.diff.durationChanged,
          detail: (change: CourseRefreshChangeDTO) =>
            `${formatDuration(change.oldDurationSec)} → ${formatDuration(change.newDurationSec)}`,
        },
        {
          key: "metadata",
          label: "标题变化",
          changes: preview.diff.metadataChanged,
          detail: () => "分集标题已更新",
        },
      ].filter((group) => group.changes.length > 0)
    : [];
  const courseMetadata = preview?.diff.courseMetadata ?? null;
  const hasChanges = changeGroups.length > 0 || courseMetadata !== null;

  return (
    <View style={styles.root}>
      <View style={styles.actionRow}>
        <View style={styles.actionCell}>
          <CourseActionButton
            disabled={disabled}
            label="刷新课程"
            loading={busy === "preview"}
            loadingLabel="刷新中…"
            onPress={() => {
              void previewRefresh();
            }}
            testID={`course-refresh-${course.id}`}
          />
        </View>
        <View style={styles.actionCell}>
          <CourseActionButton
            disabled={disabled}
            label="隐藏课程"
            loading={busy === "delete"}
            loadingLabel="隐藏中…"
            onPress={confirmRemoveCourse}
            testID={`course-delete-${course.id}`}
            tone="danger"
          />
        </View>
      </View>

      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorTitle}>{error.title}</Text>
          <Text selectable style={styles.errorText}>
            {error.message}
          </Text>
        </View>
      ) : null}

      {notice ? (
        <View style={styles.noticeBox}>
          <Text selectable style={styles.noticeText}>
            {notice}
          </Text>
        </View>
      ) : null}

      {preview ? (
        <View
          style={styles.previewBox}
          testID={`course-refresh-preview-${course.id}`}
        >
          <Text style={styles.previewTitle}>刷新预览</Text>
          <Text style={styles.previewHint}>
            仅预览远端变化，本次不会写入课程或任务。
          </Text>
          <View style={styles.countRow}>
            {counts.map((count) => (
              <View key={count.label} style={styles.countPill}>
                <Text style={styles.countText}>
                  {count.label} {count.value}
                </Text>
              </View>
            ))}
          </View>
          {preview.requiresReschedule ? (
            <Text style={styles.warningText}>
              需重新排期。确认更新只更新课程元数据，不会自动重排任务。
            </Text>
          ) : (
            <Text style={styles.noteText}>
              确认更新只更新课程元数据，不会自动重排任务。
            </Text>
          )}
          {hasChanges ? (
            <View style={styles.changeList}>
              {courseMetadata ? (
                <View style={styles.changeGroup}>
                  <Text style={styles.changeGroupTitle}>课程资料变化</Text>
                  {courseMetadata.titleChanged ? (
                    <View style={styles.changeRow}>
                      <Text style={styles.changeTitle}>课程名</Text>
                      <Text style={styles.changeDetail}>
                        {courseMetadata.oldTitle} → {courseMetadata.newTitle}
                      </Text>
                    </View>
                  ) : null}
                  {courseMetadata.ownerChanged ? (
                    <View style={styles.changeRow}>
                      <Text style={styles.changeTitle}>UP 主</Text>
                      <Text style={styles.changeDetail}>
                        {courseMetadata.oldOwnerName ?? "未知"} →{" "}
                        {courseMetadata.newOwnerName}
                      </Text>
                    </View>
                  ) : null}
                  {courseMetadata.coverChanged ? (
                    <View style={styles.changeRow}>
                      <Text style={styles.changeTitle}>封面</Text>
                      <Text style={styles.changeDetail}>封面已更新</Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
              {changeGroups.map((group) => (
                <View key={group.key} style={styles.changeGroup}>
                  <Text style={styles.changeGroupTitle}>
                    {group.label} · {group.changes.length}
                  </Text>
                  {group.changes.slice(0, 6).map((change, index) => (
                    <View
                      key={`${group.key}-${change.episodeId ?? change.videoKey}-${index}`}
                      style={styles.changeRow}
                    >
                      <Text style={styles.changeTitle}>
                        {change.title || "未命名分集"}
                      </Text>
                      <Text style={styles.changeDetail}>
                        {group.detail(change)}
                      </Text>
                    </View>
                  ))}
                  {group.changes.length > 6 ? (
                    <Text style={styles.changeMore}>
                      另有 {group.changes.length - 6} 项
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ) : (
            <Text style={styles.noteText}>远端暂无变化，无需更新。</Text>
          )}
          {preview.warnings.length > 0 ? (
            <View style={styles.warningList}>
              {preview.warnings.map((warning, index) => (
                <Text
                  key={`${warning.code}-${index}`}
                  selectable
                  style={styles.warningItem}
                >
                  · {warning.message}
                </Text>
              ))}
            </View>
          ) : null}
          <View style={styles.confirmRow}>
            <View style={styles.actionCell}>
              <CourseActionButton
                disabled={disabled || !hasChanges}
                label={hasChanges ? "确认更新" : "无变化"}
                loading={busy === "apply"}
                loadingLabel="更新中…"
                onPress={() => {
                  void applyRefresh();
                }}
                testID={`course-refresh-confirm-${course.id}`}
                tone="primary"
              />
            </View>
            <View style={styles.actionCell}>
              <CourseActionButton
                disabled={disabled}
                label="取消"
                onPress={cancelPreview}
                testID={`course-refresh-cancel-${course.id}`}
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    gap: 8,
    paddingBottom: 11,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  actionCell: {
    flexBasis: 120,
    flexGrow: 1,
  },
  actionButton: {
    alignItems: "center",
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  actionButtonNeutral: {
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
  },
  actionButtonDanger: {
    backgroundColor: "#FFFDF8",
    borderColor: "#D9AEA5",
  },
  actionButtonPrimary: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  actionButtonDisabled: {
    opacity: 0.45,
  },
  actionButtonPressed: {
    opacity: 0.8,
  },
  actionButtonText: {
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
  },
  actionButtonTextNeutral: {
    color: "#164E46",
  },
  actionButtonTextDanger: {
    color: "#8F2D1D",
  },
  actionButtonTextPrimary: {
    color: "#FFFDF8",
  },
  errorBox: {
    backgroundColor: "#FCEDEA",
    borderColor: "#E4B8AE",
    borderRadius: 9,
    borderWidth: 1,
    padding: 10,
  },
  errorTitle: {
    color: "#8F2D1D",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 4,
  },
  errorText: {
    color: "#7A2A1D",
    fontSize: 12,
    lineHeight: 18,
  },
  noticeBox: {
    backgroundColor: "#ECF5F0",
    borderColor: "#C3D9CF",
    borderRadius: 9,
    borderWidth: 1,
    padding: 10,
  },
  noticeText: {
    color: "#164E46",
    fontSize: 12,
    lineHeight: 18,
  },
  previewBox: {
    backgroundColor: "#F8F5ED",
    borderColor: "#E1DACB",
    borderRadius: 10,
    borderWidth: 1,
    padding: 11,
  },
  previewTitle: {
    color: "#17211E",
    fontSize: 14,
    fontWeight: "700",
  },
  previewHint: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  countRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 9,
  },
  countPill: {
    backgroundColor: "#FFFDF8",
    borderColor: "#D7D0C1",
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  countText: {
    color: "#4A544F",
    fontSize: 11,
    fontWeight: "600",
  },
  warningText: {
    color: "#8A5311",
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 18,
    marginTop: 9,
  },
  noteText: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 17,
    marginTop: 9,
  },
  warningList: {
    gap: 4,
    marginTop: 7,
  },
  warningItem: {
    color: "#6D4A1B",
    fontSize: 11,
    lineHeight: 17,
  },
  changeList: {
    gap: 8,
    marginTop: 9,
  },
  changeGroup: {
    backgroundColor: "#FFFDF8",
    borderColor: "#E1DACB",
    borderRadius: 8,
    borderWidth: 1,
    padding: 8,
  },
  changeGroupTitle: {
    color: "#17211E",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 5,
  },
  changeRow: {
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    paddingVertical: 2,
  },
  changeTitle: {
    color: "#3C4641",
    flexShrink: 1,
    fontSize: 11,
    lineHeight: 16,
  },
  changeDetail: {
    color: "#6D4A1B",
    fontSize: 11,
    lineHeight: 16,
  },
  changeMore: {
    color: "#66706B",
    fontSize: 10,
    marginTop: 3,
  },
  confirmRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
});
