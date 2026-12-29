import { makeStyles } from "../theme.tsx";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import type {
  BackendServices,
  CourseDetailDTO,
} from "../../backend/src/index.ts";
import type {
  BaselineEpisodeItem,
  BaselineMode,
  BaselinePreviewDTO,
  BaselineService,
  BaselineStateDTO,
  BaselineStateEntryDTO,
} from "../../backend/src/services/baselines.ts";

export interface BaselineEditorProps {
  backend: BackendServices;
  course: CourseDetailDTO;
  onChanged: () => Promise<void>;
}

interface UiFailure {
  code: string;
  message: string;
  title: string;
}

type BusyKind = "preview" | "apply" | "withdraw" | null;

function baselineService(backend: BackendServices): BaselineService {
  return (
    backend as BackendServices & { baselines: BaselineService }
  ).baselines;
}

function toUiError(error: unknown): { code: string; message: string } {
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      code?: unknown;
      message?: unknown;
      name?: unknown;
    };
    if (typeof candidate.message === "string" && candidate.message) {
      return {
        code:
          typeof candidate.code === "string" && candidate.code
            ? candidate.code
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

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return remainder === 0 ? `${minutes} 分钟` : `${minutes} 分 ${remainder} 秒`;
}

function formatOrdinalRanges(episodes: readonly BaselineEpisodeItem[]): string {
  const ordinals = [
    ...new Set(episodes.map((episode) => episode.ordinal)),
  ].sort((left, right) => left - right);
  if (ordinals.length === 0) return "无";
  const parts: string[] = [];
  let start = ordinals[0];
  let end = ordinals[0];
  for (const ordinal of ordinals.slice(1)) {
    if (ordinal === end + 1) {
      end = ordinal;
    } else {
      parts.push(start === end ? `第 ${start} 集` : `第 ${start}–${end} 集`);
      start = ordinal;
      end = ordinal;
    }
  }
  parts.push(start === end ? `第 ${start} 集` : `第 ${start}–${end} 集`);
  return parts.join("、");
}

function summarizeEntries(
  entries: readonly { ordinal: number; watchedOn: string | null }[],
): string {
  return entries
    .map((entry) => {
      const date = entry.watchedOn === null ? "日期未知" : entry.watchedOn;
      return `第 ${entry.ordinal} 集（${date}）`;
    })
    .join("、");
}

function ActionButton({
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
  tone?: "neutral" | "primary" | "danger";
  onPress: () => void;
}) {
  const styles = useStyles();
  const blocked = disabled || loading;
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
        blocked && styles.disabled,
        pressed && !blocked && styles.pressed,
      ]}
      testID={testID}
    >
      {loading ? (
        <ActivityIndicator
          color={tone === "primary" ? "#FFFDF8" : "#164E46"}
          size="small"
        />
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

export default function BaselineEditor({
  backend,
  course,
  onChanged,
}: BaselineEditorProps) {
  const styles = useStyles();
  const api = baselineService(backend);
  const [mode, setMode] = useState<BaselineMode>("dated");
  const [rangeText, setRangeText] = useState("");
  const [watchedOn, setWatchedOn] = useState("");
  const [preview, setPreview] = useState<BaselinePreviewDTO | null>(null);
  const [state, setState] = useState<BaselineStateDTO | null>(null);
  const [stateError, setStateError] = useState<string | null>(null);
  const [failure, setFailure] = useState<UiFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyKind>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const requestLock = useRef(false);
  const disabled = busy !== null;

  useEffect(() => {
    let active = true;
    setStateError(null);
    try {
      const next = api.list(course.id);
      if (active) setState(next);
    } catch (caught) {
      if (active) setStateError(toUiError(caught).message);
    }
    return () => {
      active = false;
    };
  }, [api, course.id, course.version, reloadToken]);

  function changeMode(next: BaselineMode) {
    if (disabled || next === mode) return;
    setMode(next);
    setPreview(null);
    setFailure(null);
    setNotice(null);
  }

  function changeRangeText(next: string) {
    setRangeText(next);
    if (preview) setPreview(null);
    setFailure(null);
  }

  function changeWatchedOn(next: string) {
    setWatchedOn(next);
    if (preview) setPreview(null);
    setFailure(null);
  }

  async function previewRanges() {
    if (disabled || requestLock.current) return;
    requestLock.current = true;
    setBusy("preview");
    setFailure(null);
    setNotice(null);
    try {
      const next = await api.preview(course.id, {
        mode,
        rangeText,
        watchedOn: mode === "dated" ? watchedOn.trim() : null,
        expectedVersion: course.version,
      });
      setPreview(next);
    } catch (caught) {
      const uiError = toUiError(caught);
      setFailure({ ...uiError, title: "预览已看范围失败" });
      setPreview(null);
    } finally {
      requestLock.current = false;
      setBusy(null);
    }
  }

  function cancelPreview() {
    if (disabled || !preview) return;
    if (preview.changeId) api.cancel(preview.changeId);
    setPreview(null);
    setFailure(null);
    setNotice("已取消预览，未写入任何数据。");
  }

  async function applyPreview() {
    if (!preview?.changeId || disabled || requestLock.current) return;
    const changeId = preview.changeId;
    requestLock.current = true;
    setBusy("apply");
    setFailure(null);
    setNotice(null);
    let appliedCount = 0;
    try {
      const result = await api.apply(changeId);
      appliedCount = result.appliedCount;
      setPreview(null);
      setNotice(
        result.appliedCount > 0
          ? mode === "dated"
            ? `已按 ${preview.watchedOn ?? watchedOn} 补记 ${result.appliedCount} 集。`
            : `已标记 ${result.appliedCount} 集为日期未知的已看基线。`
          : "没有新增已看记录，未修改数据。",
      );
    } catch (caught) {
      const uiError = toUiError(caught);
      setFailure({ ...uiError, title: "确认已看范围失败" });
      if (uiError.code === "PREVIEW_EXPIRED" || uiError.code === "VERSION_CONFLICT") {
        setPreview(null);
      }
      requestLock.current = false;
      setBusy(null);
      return;
    }

    try {
      await onChanged();
      setState(api.list(course.id));
      setReloadToken((value) => value + 1);
    } catch (caught) {
      const uiError = toUiError(caught);
      setFailure({
        ...uiError,
        title: `已保存 ${appliedCount} 集，但刷新失败`,
      });
    } finally {
      requestLock.current = false;
      setBusy(null);
    }
  }

  async function withdrawUnknown(entry: BaselineStateEntryDTO) {
    if (disabled || requestLock.current) return;
    requestLock.current = true;
    setBusy("withdraw");
    setFailure(null);
    setNotice(null);
    try {
      const result = await api.withdraw(
        course.id,
        entry.episodeId,
        state?.courseVersion ?? course.version,
      );
      setNotice(
        result.withdrawn
          ? `已撤回第 ${entry.ordinal} 集的日期未知基线。该集会在下一次排期时重新参与。`
          : "该基线已不存在，无需重复撤回。",
      );
    } catch (caught) {
      const uiError = toUiError(caught);
      setFailure({ ...uiError, title: "撤回日期未知基线失败" });
      requestLock.current = false;
      setBusy(null);
      return;
    }
    try {
      await onChanged();
      setState(api.list(course.id));
      setReloadToken((value) => value + 1);
    } catch (caught) {
      const uiError = toUiError(caught);
      setFailure({ ...uiError, title: "已撤回，但刷新失败" });
    } finally {
      requestLock.current = false;
      setBusy(null);
    }
  }

  function askWithdrawUnknown(entry: BaselineStateEntryDTO) {
    if (disabled) return;
    Alert.alert(
      "撤回无日期基线",
      `确认撤回第 ${entry.ordinal} 集“${entry.title}”的日期未知基线？撤回后仅影响下一次排期，不会修改已有任务。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "确认撤回",
          style: "destructive",
          onPress: () => {
            void withdrawUnknown(entry);
          },
        },
      ],
    );
  }

  const unknownEntries = state?.unknownDateEntries ?? [];
  const validPreview = preview !== null && preview.invalidInputs.length === 0;

  return (
    <View style={styles.root} testID="baseline-editor">
      <View style={styles.headingRow}>
        <Text style={styles.heading}>批量设置已看范围</Text>
        <Text style={styles.baselineCount} testID="baseline-count">
          {state ? `已看基线 ${state.baselineCount} 集` : "读取中…"}
        </Text>
      </View>
      <Text style={styles.hintText}>
        按课程目录序号设置已经完整看过的集。预览后确认才会写入；取消和失败不会改动课程。
      </Text>

      <Text style={styles.fieldLabel}>标记方式</Text>
      <View style={styles.modeRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{
            disabled,
            selected: mode === "dated",
          }}
          disabled={disabled}
          onPress={() => changeMode("dated")}
          style={({ pressed }) => [
            styles.modeChip,
            mode === "dated" && styles.modeChipActive,
            disabled && styles.disabled,
            pressed && !disabled && styles.pressed,
          ]}
          testID="baseline-mode-dated"
        >
          <Text
            style={[
              styles.modeChipText,
              mode === "dated" && styles.modeChipTextActive,
            ]}
          >
            知道观看日期
          </Text>
          <Text
            style={[
              styles.modeChipSubtext,
              mode === "dated" && styles.modeChipTextActive,
            ]}
          >
            计入观看历史与统计
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{
            disabled,
            selected: mode === "unknown_date",
          }}
          disabled={disabled}
          onPress={() => changeMode("unknown_date")}
          style={({ pressed }) => [
            styles.modeChip,
            mode === "unknown_date" && styles.modeChipActive,
            disabled && styles.disabled,
            pressed && !disabled && styles.pressed,
          ]}
          testID="baseline-mode-unknown-date"
        >
          <Text
            style={[
              styles.modeChipText,
              mode === "unknown_date" && styles.modeChipTextActive,
            ]}
          >
            日期未知
          </Text>
          <Text
            style={[
              styles.modeChipSubtext,
              mode === "unknown_date" && styles.modeChipTextActive,
            ]}
          >
            仅用于排期，不计入统计
          </Text>
        </Pressable>
      </View>

      <Text style={styles.fieldLabel}>已看范围（课程目录序号）</Text>
      <TextInput
        accessibilityLabel="已看范围"
        autoCapitalize="none"
        editable={!disabled}
        multiline
        onChangeText={changeRangeText}
        placeholder="例如 1–30,25–48,51–80"
        placeholderTextColor="#8A928E"
        style={[styles.textInput, styles.rangeInput]}
        testID="baseline-range-input"
        value={rangeText}
      />
      <Text style={styles.hintText}>
        重叠范围会先合并。也可输入“已看到第 30 集”，表示第 1–30 集。
      </Text>

      {mode === "dated" ? (
        <>
          <Text style={styles.fieldLabel}>真实观看日期（YYYY-MM-DD）</Text>
          <TextInput
            accessibilityLabel="真实观看日期"
            autoCapitalize="none"
            editable={!disabled}
            maxLength={10}
            onChangeText={changeWatchedOn}
            placeholder="例如 2026-11-20"
            placeholderTextColor="#8A928E"
            style={styles.textInput}
            testID="baseline-watched-on-input"
            value={watchedOn}
          />
          <Text style={styles.hintText}>
            确认后会把所选各集按这一天记入观看历史，并计入对应日期的观看统计。
          </Text>
        </>
      ) : (
        <Text style={styles.hintText}>
          日期未知只记录“排期时略过”，不写观看历史，也不计入观看统计。可在下方逐集明确撤回。
        </Text>
      )}

      <View style={styles.previewButtonRow}>
        <ActionButton
          disabled={disabled}
          label="预览已看范围"
          loading={busy === "preview"}
          loadingLabel="正在预览…"
          onPress={() => {
            void previewRanges();
          }}
          testID="baseline-preview-button"
          tone="primary"
        />
      </View>

      {failure ? (
        <View style={styles.errorBox} testID="baseline-error">
          <Text style={styles.errorTitle}>{failure.title}</Text>
          <Text style={styles.errorText}>{failure.message}</Text>
        </View>
      ) : null}
      {notice ? (
        <View style={styles.noticeBox} testID="baseline-notice">
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}

      {preview ? (
        <View style={styles.previewBox} testID="baseline-preview">
          <Text style={styles.previewTitle}>预览结果</Text>
          <Text style={styles.previewHint}>
            合并后范围：{preview.ranges.length === 0
              ? "无"
              : preview.ranges
                  .map((range) =>
                    range.start === range.end
                      ? String(range.start)
                      : `${range.start}–${range.end}`,
                  )
                  .join("、")}
          </Text>

          <View style={styles.countRow}>
            <Text style={styles.countPill} testID="baseline-count-valid">
              有效 {preview.validCount}
            </Text>
            <Text style={styles.countPill} testID="baseline-count-new">
              新增 {preview.newCount}
            </Text>
            <Text style={styles.countPill} testID="baseline-count-existing">
              已有 {preview.existingCount}
            </Text>
            <Text style={styles.countPill} testID="baseline-count-unavailable">
              不可用 {preview.unavailableCount}
            </Text>
            <Text style={styles.countPill} testID="baseline-count-out-of-range">
              越界 {preview.outOfRangeCount}
            </Text>
            <Text style={styles.countPill} testID="baseline-count-remaining">
              剩余 {preview.remainingCount}
            </Text>
          </View>

          <Text
            style={
              preview.mode === "dated"
                ? styles.historyNotice
                : styles.unknownNotice
            }
            testID="baseline-preview-mode-note"
          >
            {preview.mode === "dated"
              ? `将按 ${preview.watchedOn ?? watchedOn} 补记 ${preview.newCount} 集到观看历史，并计入该日期的观看统计。已有记录保留原日期。`
              : `将把 ${preview.newCount} 集标为日期未知的已看基线，仅用于下一次排期，不会写入观看历史或计入观看统计。`}
          </Text>

          {preview.invalidInputs.length > 0 ? (
            <View style={styles.detailGroup} testID="baseline-invalid-list">
              <Text style={styles.detailTitle}>需要修正的输入</Text>
              {preview.invalidInputs.map((item, index) => (
                <Text
                  key={`${item.token}-${index}`}
                  style={styles.detailError}
                >
                  {item.token ? `“${item.token}”` : "输入为空"}：{item.message}
                </Text>
              ))}
            </View>
          ) : null}

          {preview.newEpisodes.length > 0 ? (
            <View style={styles.detailGroup} testID="baseline-new-list">
              <Text style={styles.detailTitle}>将新增</Text>
              <Text style={styles.detailText}>
                {formatOrdinalRanges(preview.newEpisodes)}
              </Text>
            </View>
          ) : null}

          {preview.existingEpisodes.length > 0 ? (
            <View style={styles.detailGroup} testID="baseline-existing-list">
              <Text style={styles.detailTitle}>已有记录（原日期保留）</Text>
              <Text style={styles.detailText}>
                {summarizeEntries(preview.existingEpisodes)}
              </Text>
            </View>
          ) : null}

          {preview.unavailableEpisodes.length > 0 ? (
            <View style={styles.detailGroup} testID="baseline-unavailable-list">
              <Text style={styles.detailTitle}>不可用或不参与排期</Text>
              {preview.unavailableEpisodes.map((episode) => (
                <Text key={episode.episodeId} style={styles.detailWarning}>
                  第 {episode.ordinal} 集 · {episode.title}：{episode.message}
                </Text>
              ))}
            </View>
          ) : null}

          {preview.outOfRange.length > 0 ? (
            <View style={styles.detailGroup} testID="baseline-out-of-range-list">
              <Text style={styles.detailTitle}>越界序号</Text>
              <Text style={styles.detailWarning}>
                {preview.outOfRange
                  .map((range) =>
                    range.start === range.end
                      ? `第 ${range.start} 集（${range.count} 项）`
                      : `第 ${range.start}–${range.end} 集（${range.count} 项）`,
                  )
                  .join("、")}
              </Text>
            </View>
          ) : null}

          {validPreview && preview.newCount === 0 ? (
            <Text style={styles.noteText}>
              所选范围没有新增已看集，确认不会修改任何数据。
            </Text>
          ) : null}
          {validPreview && preview.remainingCount === 0 ? (
            <Text style={styles.completeText}>
              没有剩余内容，无需生成新计划。
            </Text>
          ) : null}

          <View style={styles.confirmRow}>
            <View style={styles.confirmCell}>
              <ActionButton
                disabled={disabled}
                label="取消"
                onPress={cancelPreview}
                testID="baseline-cancel-button"
              />
            </View>
            <View style={styles.confirmCell}>
              <ActionButton
                disabled={!preview.changeId || disabled}
                label={
                  preview.mode === "dated" ? "确认补记" : "确认标记"
                }
                loading={busy === "apply"}
                loadingLabel="正在保存…"
                onPress={() => {
                  void applyPreview();
                }}
                testID="baseline-apply-button"
                tone="primary"
              />
            </View>
          </View>
        </View>
      ) : null}

      <View style={styles.stateSection} testID="baseline-state">
        <Text style={styles.fieldLabel}>日期未知的已看基线</Text>
        {stateError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>读取失败：{stateError}</Text>
            <ActionButton
              label="重试"
              onPress={() => setReloadToken((value) => value + 1)}
              testID="baseline-state-retry"
            />
          </View>
        ) : null}
        {state && unknownEntries.length === 0 ? (
          <Text style={styles.hintText}>暂无日期未知的已看基线。</Text>
        ) : null}
        {unknownEntries.length > 0 ? (
          <View style={styles.baselineList} testID="baseline-unknown-list">
            {unknownEntries.map((entry) => (
              <View key={entry.episodeId} style={styles.baselineRow}>
                <View style={styles.baselineInfo}>
                  <Text style={styles.baselineTitle}>
                    第 {entry.ordinal} 集 · {entry.title}
                  </Text>
                  <Text style={styles.baselineMeta}>
                    日期未知 · {formatDuration(entry.durationSec)} ·{" "}
                    {entry.active
                      ? "仅用于排期"
                      : "原时长已变化，不再生效，可撤回"}
                  </Text>
                </View>
                <Pressable
                  accessibilityLabel={`撤回第 ${entry.ordinal} 集无日期基线`}
                  accessibilityRole="button"
                  accessibilityState={{ disabled }}
                  disabled={disabled}
                  onPress={() => askWithdrawUnknown(entry)}
                  style={({ pressed }) => [
                    styles.withdrawButton,
                    disabled && styles.disabled,
                    pressed && !disabled && styles.pressed,
                  ]}
                  testID={`baseline-withdraw-${entry.episodeId}`}
                >
                  <Text style={styles.withdrawButtonText}>
                    {busy === "withdraw" ? "撤回中…" : "撤回"}
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    gap: 8,
    paddingBottom: 12,
    paddingHorizontal: 12,
    paddingTop: 12,
  },
  headingRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  heading: {
    color: "#17211E",
    fontSize: 16,
    fontWeight: "800",
  },
  baselineCount: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  hintText: {
    color: "#66706B",
    fontSize: 12,
    lineHeight: 18,
  },
  fieldLabel: {
    color: "#2A3531",
    fontSize: 13,
    fontWeight: "700",
    marginTop: 4,
  },
  modeRow: {
    flexDirection: "row",
    gap: 8,
  },
  modeChip: {
    alignItems: "center",
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    flex: 1,
    justifyContent: "center",
    minHeight: 56,
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  modeChipActive: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  modeChipText: {
    color: "#2A3531",
    fontSize: 13,
    fontWeight: "700",
  },
  modeChipSubtext: {
    color: "#66706B",
    fontSize: 10,
    lineHeight: 15,
    marginTop: 2,
    textAlign: "center",
  },
  modeChipTextActive: {
    color: "#FFFDF8",
  },
  textInput: {
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    fontSize: 13,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  rangeInput: {
    minHeight: 68,
    textAlignVertical: "top",
  },
  previewButtonRow: {
    marginTop: 2,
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
  actionButtonPrimary: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  actionButtonDanger: {
    backgroundColor: "#FFFDF8",
    borderColor: "#D9AEA5",
  },
  actionButtonText: {
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
  },
  actionButtonTextNeutral: {
    color: "#164E46",
  },
  actionButtonTextPrimary: {
    color: "#FFFDF8",
  },
  actionButtonTextDanger: {
    color: "#8F2D1D",
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.8,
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
    color: "#4A544F",
    fontSize: 11,
    fontWeight: "600",
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  historyNotice: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 18,
    marginTop: 9,
  },
  unknownNotice: {
    color: "#8A5311",
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 18,
    marginTop: 9,
  },
  detailGroup: {
    backgroundColor: "#FFFDF8",
    borderColor: "#E1DACB",
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 8,
    padding: 8,
  },
  detailTitle: {
    color: "#17211E",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 4,
  },
  detailText: {
    color: "#3C4641",
    fontSize: 11,
    lineHeight: 17,
  },
  detailWarning: {
    color: "#6D4A1B",
    fontSize: 11,
    lineHeight: 17,
  },
  detailError: {
    color: "#8F2D1D",
    fontSize: 11,
    lineHeight: 17,
  },
  noteText: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 17,
    marginTop: 8,
  },
  completeText: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 18,
    marginTop: 8,
  },
  confirmRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  confirmCell: {
    flexBasis: 110,
    flexGrow: 1,
  },
  stateSection: {
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    marginTop: 4,
    paddingTop: 4,
  },
  baselineList: {
    gap: 6,
  },
  baselineRow: {
    alignItems: "center",
    backgroundColor: "#FFFDF8",
    borderColor: "#E1DACB",
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    padding: 8,
  },
  baselineInfo: {
    flex: 1,
  },
  baselineTitle: {
    color: "#17211E",
    fontSize: 12,
    fontWeight: "700",
  },
  baselineMeta: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  withdrawButton: {
    backgroundColor: "#FFFDF8",
    borderColor: "#D9AEA5",
    borderRadius: 8,
    borderWidth: 1,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  withdrawButtonText: {
    color: "#8F2D1D",
    fontSize: 12,
    fontWeight: "700",
  },
});
