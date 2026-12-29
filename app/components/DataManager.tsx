import { makeStyles } from "../theme.tsx";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
} from "react-native";

import type { BackendServices } from "../../backend/src/index.ts";
import { openJson, saveJson } from "../modules/study-tools";

interface DataManagerProps {
  backend: BackendServices;
  onRestored: () => void;
}

interface BackupCounts {
  courses: number;
  episodes: number;
  tasks: number;
  watchRecords: number;
}

interface BackupPreview extends BackupCounts {
  changeId: string;
}

interface BackupApi {
  exportJson(): string;
  preview(text: string): BackupPreview;
  apply(changeId: string): void;
  counts(): BackupCounts;
  lastExport(): string | null;
  markExport(): void;
}

interface UiError {
  code: string;
  message: string;
}

type RetryAction = "read-meta" | "refresh-workspace";

interface DataFailure extends UiError {
  title: string;
  retry: RetryAction | null;
}

type BusyAction = "export" | "choose-import" | "apply" | "refresh" | null;

const BACKUP_CONTENT_SUMMARY =
  "全部课程（含隐藏）、单集、各版计划、任务、替代映射、观看历史、播放位置、任务事件、设置和新增偏好。";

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

function backupApi(backend: BackendServices): BackupApi {
  return (backend as BackendServices & { backup: BackupApi }).backup;
}

function exportedAtFrom(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return "未知";
    }
    const envelope = parsed as Record<string, unknown>;
    const value = envelope.exportedAt ?? envelope.exported_at;
    return typeof value === "string" && value.trim()
      ? value
      : "未提供";
  } catch {
    return "未知";
  }
}

function countItems(counts: BackupCounts) {
  return [
    { key: "courses", label: "课程", value: counts.courses },
    { key: "episodes", label: "单集", value: counts.episodes },
    { key: "tasks", label: "任务", value: counts.tasks },
    {
      key: "watchRecords",
      label: "观看历史",
      value: counts.watchRecords,
    },
  ];
}

function CountPills({
  counts,
  prefix = "",
  testID,
}: {
  counts: BackupCounts;
  prefix?: string;
  testID: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.countRow} testID={testID}>
      {countItems(counts).map((item) => (
        <View key={item.key} style={styles.countPill}>
          <Text style={styles.countText}>
            {prefix}
            {item.label} {item.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function ManagerButton({
  testID,
  label,
  loadingLabel = "处理中…",
  busy = false,
  disabled = false,
  tone = "neutral",
  onPress,
}: {
  testID: string;
  label: string;
  loadingLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  tone?: "primary" | "neutral" | "danger" | "warning";
  onPress: () => void;
}) {
  const styles = useStyles();
  const blocked = disabled || busy;
  const spinnerColor =
    tone === "primary" || tone === "danger"
      ? "#FFFDF8"
      : tone === "warning"
        ? "#6D4A1B"
        : "#164E46";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: blocked, busy }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        tone === "primary"
          ? styles.buttonPrimary
          : tone === "danger"
            ? styles.buttonDanger
            : tone === "warning"
              ? styles.buttonWarning
              : styles.buttonNeutral,
        blocked && styles.buttonDisabled,
        pressed && !blocked && styles.buttonPressed,
      ]}
      testID={testID}
    >
      {busy ? (
        <ActivityIndicator color={spinnerColor} size="small" />
      ) : null}
      <Text
        style={[
          styles.buttonText,
          tone === "primary"
            ? styles.buttonTextPrimary
            : tone === "danger"
              ? styles.buttonTextDanger
              : tone === "warning"
                ? styles.buttonTextWarning
                : styles.buttonTextNeutral,
        ]}
      >
        {busy ? loadingLabel : label}
      </Text>
    </Pressable>
  );
}

export default function DataManager({
  backend,
  onRestored,
}: DataManagerProps) {
  const styles = useStyles();
  const [expanded, setExpanded] = useState(false);
  const [metaLoaded, setMetaLoaded] = useState(false);
  const [lastExport, setLastExport] = useState<string | null>(null);
  const [localCounts, setLocalCounts] = useState<BackupCounts | null>(
    null,
  );
  const [exportConfirming, setExportConfirming] = useState(false);
  const [importPreview, setImportPreview] =
    useState<BackupPreview | null>(null);
  const [previewExportedAt, setPreviewExportedAt] = useState<
    string | null
  >(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [failure, setFailure] = useState<DataFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const operationLock = useRef(false);

  const busy = busyAction !== null;

  function showFailure(
    title: string,
    uiError: UiError,
    retry: RetryAction | null = null,
  ) {
    setNotice(null);
    setFailure({ ...uiError, title, retry });
  }

  function showError(
    title: string,
    error: unknown,
    retry: RetryAction | null = null,
  ) {
    showFailure(title, toUiError(error), retry);
  }

  function showNotice(message: string) {
    setFailure(null);
    setNotice(message);
  }

  function readMeta(requireExportTime: boolean): void {
    const backup = backupApi(backend);
    const nextLastExport = backup.lastExport();
    if (
      requireExportTime &&
      (typeof nextLastExport !== "string" ||
        nextLastExport.trim() === "")
    ) {
      throw new Error("后端未返回新的导出时间。");
    }
    setLastExport(nextLastExport);
    const nextLocalCounts = backup.counts();
    setLocalCounts(nextLocalCounts);
    setMetaLoaded(true);
  }

  function refreshMetaSilently() {
    try {
      readMeta(false);
    } catch {
      setMetaLoaded(true);
    }
  }

  function loadMetaOnOpen() {
    try {
      readMeta(false);
      setFailure((current) =>
        current?.retry === "read-meta" ? null : current,
      );
    } catch (caught) {
      setMetaLoaded(true);
      showError("读取备份信息失败", caught, "read-meta");
    }
  }

  function toggleExpanded() {
    if (operationLock.current) return;
    if (!expanded) {
      setExpanded(true);
      loadMetaOnOpen();
    } else {
      setExpanded(false);
    }
  }

  function beginExport() {
    if (operationLock.current) return;
    setImportPreview(null);
    setPreviewExportedAt(null);
    setFailure(null);
    setNotice(null);
    setExportConfirming(true);
  }

  function cancelExport() {
    if (operationLock.current) return;
    setExportConfirming(false);
  }

  async function confirmExport() {
    if (operationLock.current) return;
    operationLock.current = true;
    setBusyAction("export");
    setFailure(null);
    setNotice(null);
    try {
      let exportedText: string;
      try {
        exportedText = backupApi(backend).exportJson();
      } catch (caught) {
        showError("生成备份失败", caught);
        return;
      }

      let saved: boolean;
      try {
        saved = await saveJson(exportedText);
      } catch (caught) {
        showError("保存备份失败", caught);
        return;
      }

      if (!saved) {
        setExportConfirming(false);
        showNotice("已取消保存，上次成功导出时间未更新。");
        return;
      }

      const backup = backupApi(backend);
      try {
        backup.markExport();
      } catch (caught) {
        setExportConfirming(false);
        showError("备份文件已保存，但记录导出时间失败", caught);
        return;
      }

      try {
        readMeta(true);
      } catch (caught) {
        setExportConfirming(false);
        showError("导出已保存，刷新失败", caught, "read-meta");
        return;
      }

      setExportConfirming(false);
      showNotice("备份已导出，上次成功导出时间已更新。");
    } finally {
      operationLock.current = false;
      setBusyAction(null);
    }
  }

  async function chooseImportFile() {
    if (operationLock.current) return;
    operationLock.current = true;
    setBusyAction("choose-import");
    setExportConfirming(false);
    setImportPreview(null);
    setPreviewExportedAt(null);
    setFailure(null);
    setNotice(null);
    try {
      let text: string | null;
      try {
        text = await openJson();
      } catch (caught) {
        showError("选择备份文件失败", caught);
        return;
      }

      if (text === null) {
        showNotice("已取消选择备份文件，本地数据未改动。");
        return;
      }

      const backup = backupApi(backend);
      let preview: BackupPreview;
      try {
        preview = backup.preview(text);
      } catch (caught) {
        showError("备份校验失败", caught);
        return;
      }

      let counts: BackupCounts;
      try {
        counts = backup.counts();
      } catch (caught) {
        showError("读取本机数据量失败", caught);
        return;
      }

      setImportPreview(preview);
      setPreviewExportedAt(exportedAtFrom(text));
      setLocalCounts(counts);
      setMetaLoaded(true);
    } finally {
      operationLock.current = false;
      setBusyAction(null);
    }
  }

  function cancelImport() {
    if (operationLock.current) return;
    setImportPreview(null);
    setPreviewExportedAt(null);
    showNotice("已取消恢复，本地数据未改动。");
  }

  async function confirmRestore() {
    const preview = importPreview;
    if (!preview || operationLock.current) return;
    operationLock.current = true;
    setBusyAction("apply");
    setFailure(null);
    setNotice(null);
    try {
      try {
        await Promise.resolve(
          backupApi(backend).apply(preview.changeId),
        );
      } catch (caught) {
        setImportPreview(null);
        setPreviewExportedAt(null);
        refreshMetaSilently();
        const uiError = toUiError(caught);
        const reason =
          uiError.code === "PREVIEW_EXPIRED" ||
          uiError.code === "VERSION_CONFLICT"
            ? "备份文件或本机数据在预览后发生变化，请重新选择文件并预览。"
            : "本次备份未应用，请重新选择文件并预览。";
        showFailure("恢复备份失败", {
          ...uiError,
          message: `${reason} ${uiError.message}`,
        });
        return;
      }

      setImportPreview(null);
      setPreviewExportedAt(null);

      let workspaceFailure: UiError | null = null;
      try {
        await Promise.resolve(onRestored());
      } catch (caught) {
        workspaceFailure = toUiError(caught);
      }

      let metaFailure: UiError | null = null;
      try {
        readMeta(false);
      } catch (caught) {
        metaFailure = toUiError(caught);
      }

      if (workspaceFailure) {
        showFailure(
          "备份已恢复，但刷新工作区失败",
          workspaceFailure,
          "refresh-workspace",
        );
      } else if (metaFailure) {
        showFailure(
          "备份已恢复，但刷新备份信息失败",
          metaFailure,
          "read-meta",
        );
      } else {
        showNotice("备份已恢复，本机数据已整库替换。");
      }
    } finally {
      operationLock.current = false;
      setBusyAction(null);
    }
  }

  async function retryReadOrRefresh() {
    if (!failure?.retry || operationLock.current) return;
    const retry = failure.retry;
    operationLock.current = true;
    setBusyAction("refresh");
    setFailure(null);
    setNotice(null);
    try {
      if (retry === "read-meta") {
        try {
          readMeta(false);
          showNotice("备份信息已刷新。");
        } catch (caught) {
          showError("读取备份信息失败", caught, "read-meta");
        }
        return;
      }

      try {
        await Promise.resolve(onRestored());
      } catch (caught) {
        showError(
          "刷新工作区失败",
          caught,
          "refresh-workspace",
        );
        return;
      }

      try {
        readMeta(false);
        showNotice("工作区已重新读取。");
      } catch (caught) {
        showError(
          "工作区已刷新，但备份信息刷新失败",
          caught,
          "read-meta",
        );
      }
    } finally {
      operationLock.current = false;
      setBusyAction(null);
    }
  }

  const actionsDisabled =
    busy ||
    exportConfirming ||
    importPreview !== null ||
    Boolean(failure?.retry);

  return (
    <View style={styles.root} testID="data-manager-section">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: busy, expanded }}
        disabled={busy}
        onPress={toggleExpanded}
        style={({ pressed }) => [
          styles.toggle,
          pressed && !busy && styles.buttonPressed,
        ]}
        testID="data-manager-toggle"
      >
        <View style={styles.toggleText}>
          <Text style={styles.title}>数据管理</Text>
          <Text style={styles.subtitle}>
            {expanded
              ? "导出或恢复整库明文 JSON 备份。"
              : "需要时展开，导出或恢复本地备份。"}
          </Text>
        </View>
        <Text style={styles.toggleAction}>
          {expanded ? "收起" : "展开"}
        </Text>
      </Pressable>

      {expanded ? (
        <View style={styles.content} testID="data-manager-content">
          <View style={styles.metaBox}>
            <Text style={styles.metaLabel}>上次成功导出</Text>
            <Text
              selectable
              style={styles.lastExportText}
              testID="data-manager-last-export"
            >
              {!metaLoaded
                ? "正在读取…"
                : lastExport
                  ? lastExport
                  : "尚未成功导出备份"}
            </Text>
          </View>

          {localCounts && !importPreview ? (
            <View style={styles.localCountsBox}>
              <Text style={styles.sectionTitle}>本机当前数据</Text>
              <CountPills
                counts={localCounts}
                testID="data-manager-local-counts"
              />
            </View>
          ) : null}

          <View style={styles.actionRow}>
            <View style={styles.actionCell}>
              <ManagerButton
                disabled={actionsDisabled}
                label="导出备份"
                onPress={beginExport}
                testID="data-export-button"
              />
            </View>
            <View style={styles.actionCell}>
              <ManagerButton
                busy={busyAction === "choose-import"}
                disabled={actionsDisabled}
                label="恢复备份"
                loadingLabel="选择文件中…"
                onPress={() => {
                  void chooseImportFile();
                }}
                testID="data-import-button"
              />
            </View>
          </View>

          <Text style={styles.hintText}>
            备份仅在您主动选择文件时读写本机，不联网、不云同步；恢复仅支持整库替换。
          </Text>

          {exportConfirming ? (
            <View
              style={styles.exportConfirmBox}
              testID="data-export-confirm-panel"
            >
              <Text style={styles.warningTitle}>
                备份未加密，请自行保管
              </Text>
              <Text style={styles.exportWarningText}>
                将导出为明文 JSON 文件，请妥善保存，避免分享给他人。
              </Text>
              <Text style={styles.contentList}>
                包含：{BACKUP_CONTENT_SUMMARY}
              </Text>
              <View style={styles.confirmRow}>
                <View style={styles.actionCell}>
                  <ManagerButton
                    busy={busyAction === "export"}
                    disabled={busy && busyAction !== "export"}
                    label="确认并选择保存位置"
                    loadingLabel="导出中…"
                    onPress={() => {
                      void confirmExport();
                    }}
                    testID="data-export-confirm"
                    tone="warning"
                  />
                </View>
                <View style={styles.actionCell}>
                  <ManagerButton
                    disabled={busy}
                    label="取消"
                    onPress={cancelExport}
                    testID="data-export-cancel"
                  />
                </View>
              </View>
            </View>
          ) : null}

          {importPreview ? (
            <View
              style={styles.previewBox}
              testID="data-import-preview"
            >
              <Text style={styles.previewTitle}>恢复预览</Text>
              <Text style={styles.previewHint}>
                文件校验通过。请核对导出时间与数据量后再确认。
              </Text>

              <View style={styles.previewMetaRow}>
                <Text style={styles.previewMetaLabel}>备份导出时间</Text>
                <Text
                  selectable
                  style={styles.previewMetaValue}
                  testID="backup-preview-exported-at"
                >
                  {previewExportedAt ?? "未知"}
                </Text>
              </View>

              <Text style={styles.previewSectionTitle}>备份包含</Text>
              <CountPills
                counts={importPreview}
                testID="backup-preview-counts"
              />

              <Text style={styles.previewSectionTitle}>
                将被替换的本机数据
              </Text>
              {localCounts ? (
                <CountPills
                  counts={localCounts}
                  prefix="本地 "
                  testID="backup-replaced-counts"
                />
              ) : (
                <Text style={styles.previewHint}>
                  本机数据量暂不可用。
                </Text>
              )}

              <View style={styles.restoreWarningBox}>
                <Text style={styles.restoreWarningTitle}>
                  恢复将整库替换本机全部数据
                </Text>
                <Text style={styles.restoreWarningText}>
                  确认后不会与现有课程或历史合并。应用前会保留可恢复的原库快照；失败或中断后仍只会打开完整旧库或完整新库。
                </Text>
              </View>

              <View style={styles.confirmRow}>
                <View style={styles.actionCell}>
                  <ManagerButton
                    busy={busyAction === "apply"}
                    disabled={busy && busyAction !== "apply"}
                    label="确认整库替换"
                    loadingLabel="恢复中…"
                    onPress={() => {
                      void confirmRestore();
                    }}
                    testID="backup-apply-button"
                    tone="danger"
                  />
                </View>
                <View style={styles.actionCell}>
                  <ManagerButton
                    disabled={busy}
                    label="取消恢复"
                    onPress={cancelImport}
                    testID="backup-cancel-button"
                  />
                </View>
              </View>
            </View>
          ) : null}

          {failure ? (
            <View style={styles.errorBox} testID="data-manager-error">
              <Text style={styles.errorTitle}>{failure.title}</Text>
              <Text selectable style={styles.errorText}>
                {failure.message}
              </Text>
              {failure.retry ? (
                <View style={styles.retryRow}>
                  <ManagerButton
                    busy={busyAction === "refresh"}
                    disabled={busy && busyAction !== "refresh"}
                    label="重试读取"
                    loadingLabel="刷新中…"
                    onPress={() => {
                      void retryReadOrRefresh();
                    }}
                    testID="data-manager-retry"
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {notice ? (
            <View style={styles.noticeBox} testID="data-manager-notice">
              <Text selectable style={styles.noticeText}>
                {notice}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles({
  root: {
    backgroundColor: "#FFFDF8",
    borderColor: "#DCD6C8",
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  toggle: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    minHeight: 62,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  toggleText: {
    flex: 1,
  },
  title: {
    color: "#17211E",
    fontSize: 16,
    fontWeight: "700",
  },
  subtitle: {
    color: "#66706B",
    fontSize: 12,
    lineHeight: 17,
    marginTop: 3,
  },
  toggleAction: {
    color: "#164E46",
    fontSize: 12,
    fontWeight: "700",
  },
  content: {
    borderTopColor: "#E7E0D2",
    borderTopWidth: 1,
    gap: 10,
    padding: 12,
  },
  metaBox: {
    backgroundColor: "#F8F5ED",
    borderColor: "#E1DACB",
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },
  metaLabel: {
    color: "#66706B",
    fontSize: 11,
    fontWeight: "700",
  },
  lastExportText: {
    color: "#24302C",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  localCountsBox: {
    backgroundColor: "#EEF5F2",
    borderColor: "#C7D6D0",
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },
  sectionTitle: {
    color: "#21534A",
    fontSize: 12,
    fontWeight: "700",
  },
  countRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 8,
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
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  actionCell: {
    flexBasis: 120,
    flexGrow: 1,
  },
  confirmRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  button: {
    alignItems: "center",
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  buttonNeutral: {
    backgroundColor: "#EEF5F2",
    borderColor: "#B8CEC6",
  },
  buttonPrimary: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  buttonDanger: {
    backgroundColor: "#8F2D1D",
    borderColor: "#8F2D1D",
  },
  buttonWarning: {
    backgroundColor: "#FFF6E5",
    borderColor: "#D6A85E",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.8,
  },
  buttonText: {
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },
  buttonTextNeutral: {
    color: "#164E46",
  },
  buttonTextPrimary: {
    color: "#FFFDF8",
  },
  buttonTextDanger: {
    color: "#FFFDF8",
  },
  buttonTextWarning: {
    color: "#6D4A1B",
  },
  hintText: {
    color: "#7A6A53",
    fontSize: 11,
    lineHeight: 17,
  },
  exportConfirmBox: {
    backgroundColor: "#FFF6E5",
    borderColor: "#E4C58F",
    borderRadius: 10,
    borderWidth: 1,
    padding: 11,
  },
  warningTitle: {
    color: "#6D4A1B",
    fontSize: 14,
    fontWeight: "800",
  },
  exportWarningText: {
    color: "#7A5B2E",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
  },
  contentList: {
    color: "#6D4A1B",
    fontSize: 11,
    lineHeight: 17,
    marginTop: 8,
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
    lineHeight: 17,
    marginTop: 4,
  },
  previewMetaRow: {
    backgroundColor: "#FFFDF8",
    borderColor: "#E1DACB",
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 9,
    padding: 8,
  },
  previewMetaLabel: {
    color: "#66706B",
    fontSize: 10,
    fontWeight: "700",
  },
  previewMetaValue: {
    color: "#24302C",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 3,
  },
  previewSectionTitle: {
    color: "#4A544F",
    fontSize: 11,
    fontWeight: "700",
    marginTop: 10,
  },
  restoreWarningBox: {
    backgroundColor: "#FCEDEA",
    borderColor: "#E4B8AE",
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 11,
    padding: 9,
  },
  restoreWarningTitle: {
    color: "#8F2D1D",
    fontSize: 12,
    fontWeight: "800",
  },
  restoreWarningText: {
    color: "#7A2A1D",
    fontSize: 11,
    lineHeight: 17,
    marginTop: 4,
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
  retryRow: {
    marginTop: 8,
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
});
