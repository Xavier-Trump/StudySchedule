import { makeStyles } from "../theme.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import type {
  BackendServices,
  CourseSummaryDTO,
  FavoriteCandidateDTO,
  FavoritePreviewDTO,
  Warning,
} from "../../backend/src/index.ts";

interface FavoriteImporterProps {
  shared?: {url:string} | null;
  onShareConsumed?: () => void;
  backend: BackendServices;
  courses: CourseSummaryDTO[];
  onChanged: () => Promise<void>;
}

interface UiError {
  code: string;
  message: string;
}

interface FavoriteState {
  sourceUrl: string;
  folderTitle: string;
  totalItems: number;
  candidates: FavoriteCandidateDTO[];
  nextCursor: string | null;
  truncated: boolean;
  warnings: Warning[];
}

interface ImportFailure {
  title: string;
  message: string;
}

interface ImportResult {
  created: number;
  existing: number;
  failures: ImportFailure[];
}

interface ImportProgress {
  current: number;
  total: number;
}

const FAVORITE_PAGE_SIZE = 20;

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

function normalizeBvid(bvid: string): string {
  return bvid.trim();
}

function collectExistingBvids(courses: CourseSummaryDTO[]): Set<string> {
  const existing = new Set<string>();
  for (const course of courses) {
    const sourceMatch = course.sourceUrl?.match(
      /\/video\/(BV[0-9A-Za-z]+)/i,
    );
    if (sourceMatch?.[1]) {
      existing.add(normalizeBvid(sourceMatch[1]));
    }
    if (course.id.startsWith("c_video_")) {
      const idBvid = course.id.slice("c_video_".length);
      if (/^BV[0-9A-Za-z]+$/i.test(idBvid)) {
        existing.add(normalizeBvid(idBvid));
      }
    }
  }
  return existing;
}

function dedupeCandidates(
  candidates: FavoriteCandidateDTO[],
): FavoriteCandidateDTO[] {
  const seen = new Set<string>();
  const result: FavoriteCandidateDTO[] = [];
  for (const candidate of candidates) {
    const key = normalizeBvid(candidate.bvid);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

function mergeWarnings(
  previous: Warning[],
  next: Warning[],
): Warning[] {
  const merged = [...previous];
  const seen = new Set(
    previous.map((warning) => `${warning.code}|${warning.message}`),
  );
  for (const warning of next) {
    const key = `${warning.code}|${warning.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(warning);
  }
  return merged;
}

function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  const paddedSeconds = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${paddedSeconds}`;
  }
  return `${String(minutes).padStart(2, "0")}:${paddedSeconds}`;
}

function candidateCanImport(
  candidate: FavoriteCandidateDTO,
  existingBvids: Set<string>,
  importedBvids: Set<string>,
): boolean {
  const key = normalizeBvid(candidate.bvid);
  return (
    candidate.available &&
    !existingBvids.has(key) &&
    !importedBvids.has(key)
  );
}

function isPrivateFavoriteError(error: UiError): boolean {
  return (
    error.code === "AUTH_REQUIRED" ||
    /不是公开|私有|公开且|改为公开/.test(error.message)
  );
}

function ImporterButton({
  testID,
  label,
  loading = false,
  loadingLabel,
  disabled = false,
  tone = "primary",
  onPress,
}: {
  testID: string;
  label: string;
  loading?: boolean;
  loadingLabel?: string;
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
        styles.button,
        tone === "primary"
          ? styles.buttonPrimary
          : styles.buttonSecondary,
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
          tone === "secondary" && styles.buttonTextSecondary,
        ]}
      >
        {loading ? loadingLabel ?? label : label}
      </Text>
    </Pressable>
  );
}

function FavoriteErrorNotice({
  error,
  title,
}: {
  error: UiError;
  title?: string;
}) {
  const styles = useStyles();
  const isAuth = isPrivateFavoriteError(error);
  return (
    <View style={styles.errorBox}>
      <Text style={styles.errorTitle}>
        {title ?? (isAuth ? "该收藏夹不是公开的" : "收藏夹操作失败")}
      </Text>
      <Text selectable style={styles.errorText}>
        {isAuth
          ? "请改为公开收藏夹，或在上方粘贴单门视频链接导入。"
          : error.message}
      </Text>
    </View>
  );
}

export default function FavoriteImporter({
  shared,
  onShareConsumed,
  backend,
  courses,
  onChanged,
}: FavoriteImporterProps) {
  const styles = useStyles();
  const [url, setUrl] = useState("");
  const [favorite, setFavorite] = useState<FavoriteState | null>(null);
  const [selectedBvids, setSelectedBvids] = useState<Set<string>>(
    () => new Set(),
  );
  const [importedBvids, setImportedBvids] = useState<Set<string>>(
    () => new Set(),
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [loadMoreLoading, setLoadMoreLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [previewError, setPreviewError] = useState<UiError | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<UiError | null>(
    null,
  );
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [importResult, setImportResult] =
    useState<ImportResult | null>(null);
  const requestLock = useRef(false);

  const existingBvids = useMemo(
    () => collectExistingBvids(courses),
    [courses],
  );
  const busy = previewLoading || loadMoreLoading || importing;

  function resetPreviewState() {
    setFavorite(null);
    setSelectedBvids(new Set());
    setImportedBvids(new Set());
    setPreviewError(null);
    setLoadMoreError(null);
    setRefreshError(null);
    setProgress(null);
    setImportResult(null);
  }

  function changeUrl(next: string) {
    setUrl(next);
    resetPreviewState();
  }

  useEffect(() => {
    if (!shared || busy || requestLock.current) return;
    setUrl(shared.url);
    onShareConsumed?.();
    void previewFavorite(shared.url);
  }, [shared, busy]);

  async function previewFavorite(input = url) {
    if (busy || requestLock.current) return;
    const trimmed = input.trim();
    if (!trimmed) {
      setPreviewError({
        code: "VALIDATION_FAILED",
        message: "请先粘贴公开收藏夹链接。",
      });
      return;
    }

    requestLock.current = true;
    setPreviewLoading(true);
    setFavorite(null);
    setSelectedBvids(new Set());
    setImportedBvids(new Set());
    setPreviewError(null);
    setLoadMoreError(null);
    setRefreshError(null);
    setProgress(null);
    setImportResult(null);
    try {
      const preview = await backend.sources.previewFavorite(
        trimmed,
        null,
        FAVORITE_PAGE_SIZE,
      );
      const candidates = dedupeCandidates(preview.candidates);
      setFavorite({
        sourceUrl: trimmed,
        folderTitle: preview.folderTitle,
        totalItems: preview.totalItems,
        candidates,
        nextCursor: preview.nextCursor,
        truncated: preview.truncated,
        warnings: preview.warnings,
      });
      setSelectedBvids(
        new Set(
          candidates
            .filter((candidate) =>
              candidateCanImport(candidate, existingBvids, new Set()),
            )
            .map((candidate) => candidate.bvid),
        ),
      );
    } catch (error) {
      setPreviewError(toUiError(error));
    } finally {
      requestLock.current = false;
      setPreviewLoading(false);
    }
  }

  async function loadMore() {
    if (
      !favorite ||
      !favorite.nextCursor ||
      busy ||
      requestLock.current
    ) {
      return;
    }

    requestLock.current = true;
    setLoadMoreLoading(true);
    setLoadMoreError(null);
    try {
      const preview = await backend.sources.previewFavorite(
        favorite.sourceUrl,
        favorite.nextCursor,
        FAVORITE_PAGE_SIZE,
      );
      const loadedKeys = new Set(
        favorite.candidates.map((candidate) =>
          normalizeBvid(candidate.bvid),
        ),
      );
      const appended = dedupeCandidates(preview.candidates).filter(
        (candidate) => {
          const key = normalizeBvid(candidate.bvid);
          if (loadedKeys.has(key)) return false;
          loadedKeys.add(key);
          return true;
        },
      );
      setFavorite({
        sourceUrl: favorite.sourceUrl,
        folderTitle: preview.folderTitle,
        totalItems: preview.totalItems,
        candidates: [...favorite.candidates, ...appended],
        nextCursor: preview.nextCursor,
        truncated: favorite.truncated || preview.truncated,
        warnings: mergeWarnings(favorite.warnings, preview.warnings),
      });
      setSelectedBvids((current) => {
        const next = new Set(current);
        for (const candidate of appended) {
          if (
            candidateCanImport(
              candidate,
              existingBvids,
              importedBvids,
            )
          ) {
            next.add(candidate.bvid);
          }
        }
        return next;
      });
    } catch (error) {
      setLoadMoreError(toUiError(error));
    } finally {
      requestLock.current = false;
      setLoadMoreLoading(false);
    }
  }

  function selectAllImportable() {
    if (!favorite || busy) return;
    setSelectedBvids(
      new Set(
        favorite.candidates
          .filter((candidate) =>
            candidateCanImport(
              candidate,
              existingBvids,
              importedBvids,
            ),
          )
          .map((candidate) => candidate.bvid),
      ),
    );
  }

  function clearSelection() {
    if (busy) return;
    setSelectedBvids(new Set());
  }

  function toggleCandidate(candidate: FavoriteCandidateDTO) {
    if (
      busy ||
      !candidateCanImport(candidate, existingBvids, importedBvids)
    ) {
      return;
    }
    setSelectedBvids((current) => {
      const next = new Set(current);
      if (next.has(candidate.bvid)) {
        next.delete(candidate.bvid);
      } else {
        next.add(candidate.bvid);
      }
      return next;
    });
  }

  async function importSelected() {
    if (!favorite || busy || requestLock.current) return;
    const targets = favorite.candidates.filter(
      (candidate) =>
        selectedBvids.has(candidate.bvid) &&
        candidateCanImport(candidate, existingBvids, importedBvids),
    );
    if (targets.length === 0) return;

    requestLock.current = true;
    setImporting(true);
    setPreviewError(null);
    setRefreshError(null);
    setImportResult(null);
    setProgress({ current: 1, total: targets.length });

    let created = 0;
    let existing = 0;
    let changed = false;
    const failures: ImportFailure[] = [];

    for (let index = 0; index < targets.length; index += 1) {
      const candidate = targets[index];
      if (!candidate) continue;
      setProgress({ current: index + 1, total: targets.length });
      try {
        const imported = await backend.courses.importVideo({
          url: `https://www.bilibili.com/video/${candidate.bvid}`,
          title: candidate.title,
        });
        if (imported.alreadyImported) {
          existing += 1;
        } else {
          created += 1;
        }
        changed = true;
        setImportedBvids((current) => {
          const next = new Set(current);
          next.add(normalizeBvid(candidate.bvid));
          return next;
        });
        setSelectedBvids((current) => {
          const next = new Set(current);
          next.delete(candidate.bvid);
          return next;
        });
      } catch (error) {
        failures.push({
          title: candidate.title,
          message: toUiError(error).message,
        });
      }
    }

    setProgress(null);
    setImportResult({ created, existing, failures });
    if (changed) {
      try {
        await onChanged();
      } catch (error) {
        setRefreshError(
          `课程已导入，但刷新课程库失败：${
            toUiError(error).message
          }`,
        );
      }
    }
    setImporting(false);
    requestLock.current = false;
  }

  const importableCount = favorite
    ? favorite.candidates.filter((candidate) =>
        candidateCanImport(candidate, existingBvids, importedBvids),
      ).length
    : 0;
  const selectedCount = favorite
    ? favorite.candidates.filter(
        (candidate) =>
          selectedBvids.has(candidate.bvid) &&
          candidateCanImport(
            candidate,
            existingBvids,
            importedBvids,
          ),
      ).length
    : 0;

  return (
    <View style={styles.card} testID="favorite-importer">
      <Text style={styles.cardTitle}>公开收藏夹批量导入</Text>
      <Text style={styles.cardSubtitle}>
        粘贴 space.bilibili.com 的公开收藏夹链接，先预览候选视频，再逐门导入。
      </Text>
      <TextInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        keyboardType="url"
        onChangeText={changeUrl}
        placeholder="https://space.bilibili.com/123456/favlist?fid=789"
        placeholderTextColor="#8A928E"
        returnKeyType="go"
        style={styles.textInput}
        testID="favorite-url-input"
        value={url}
      />
      <ImporterButton
        disabled={busy || url.trim() === ""}
        label="预览收藏夹"
        loading={previewLoading}
        loadingLabel="正在读取收藏夹…"
        onPress={() => {
          void previewFavorite();
        }}
        testID="favorite-preview-button"
      />

      {previewError ? (
        <View style={styles.blockSpacer}>
          <FavoriteErrorNotice error={previewError} />
        </View>
      ) : null}

      {favorite ? (
        <>
          <View style={styles.summaryBox}>
            <View style={styles.summaryHeading}>
              <Text style={styles.summaryTitle}>
                {favorite.folderTitle}
              </Text>
              <View style={styles.countPill}>
                <Text style={styles.countPillText}>
                  共 {favorite.totalItems} 条
                </Text>
              </View>
            </View>
            <Text style={styles.summaryMeta}>
              已加载 {favorite.candidates.length} 条 · 可导入{" "}
              {importableCount} 条
            </Text>
          </View>

          {favorite.warnings.length > 0 ? (
            <View style={styles.warningBox}>
              {favorite.warnings.map((warning, index) => (
                <Text
                  key={`${warning.code}-${index}`}
                  selectable
                  style={styles.warningText}
                >
                  · {warning.message}
                </Text>
              ))}
            </View>
          ) : null}

          <View style={styles.selectionRow}>
            <View style={styles.selectionCell}>
              <ImporterButton
                disabled={busy || importableCount === 0}
                label="全选可导入"
                onPress={selectAllImportable}
                testID="favorite-select-all"
                tone="secondary"
              />
            </View>
            <View style={styles.selectionCell}>
              <ImporterButton
                disabled={busy || selectedCount === 0}
                label="清空"
                onPress={clearSelection}
                testID="favorite-select-clear"
                tone="secondary"
              />
            </View>
          </View>

          {favorite.candidates.length === 0 ? (
            <Text style={styles.emptyText}>
              收藏夹为空，或没有可导入的视频候选。
            </Text>
          ) : (
            <View style={styles.candidateList}>
              {favorite.candidates.map((candidate) => {
                const key = normalizeBvid(candidate.bvid);
                const imported = importedBvids.has(key);
                const exists = !imported && existingBvids.has(key);
                const unavailable = !candidate.available;
                const blocked = imported || exists || unavailable;
                const selected =
                  !blocked && selectedBvids.has(candidate.bvid);
                const statusParts: string[] = [];
                if (imported) statusParts.push("已导入");
                else if (exists) statusParts.push("已在课程库");
                if (unavailable) statusParts.push("视频已失效");
                return (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{
                      checked: selected,
                      disabled: blocked || busy,
                    }}
                    disabled={blocked || busy}
                    key={candidate.bvid}
                    onPress={() => toggleCandidate(candidate)}
                    style={({ pressed }) => [
                      styles.candidate,
                      selected && styles.candidateSelected,
                      blocked && styles.candidateBlocked,
                      pressed && !blocked && !busy && styles.buttonPressed,
                    ]}
                    testID={`favorite-candidate-${candidate.bvid}`}
                  >
                    <View
                      style={[
                        styles.checkbox,
                        selected && styles.checkboxSelected,
                      ]}
                    >
                      {selected ? (
                        <Text style={styles.checkboxMark}>✓</Text>
                      ) : null}
                    </View>
                    <View style={styles.candidateBody}>
                      <Text style={styles.candidateTitle}>
                        {candidate.title}
                      </Text>
                      <Text style={styles.candidateMeta}>
                        {candidate.ownerName || "未知 UP 主"} ·{" "}
                        {formatDuration(candidate.durationSec)}
                      </Text>
                      {statusParts.length > 0 ? (
                        <Text style={styles.candidateStatus}>
                          {statusParts.join(" · ")}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}

          {loadMoreError ? (
            <View style={styles.blockSpacer}>
              <FavoriteErrorNotice
                error={loadMoreError}
                title="加载更多失败"
              />
            </View>
          ) : null}

          {favorite.nextCursor ? (
            <View style={styles.blockSpacer}>
              <ImporterButton
                disabled={busy}
                label="加载更多"
                loading={loadMoreLoading}
                loadingLabel="加载中…"
                onPress={() => {
                  void loadMore();
                }}
                testID="favorite-load-more"
                tone="secondary"
              />
            </View>
          ) : favorite.candidates.length > 0 ? (
            <Text style={styles.allLoadedText}>
              {favorite.truncated
                ? "已达到 200 条预览上限；其余条目未加载。"
                : "已加载全部候选。"}
            </Text>
          ) : null}

          <View style={styles.blockSpacer}>
            <ImporterButton
              disabled={busy || selectedCount === 0}
              label={`导入选中 ${selectedCount} 门`}
              loading={importing}
              loadingLabel="正在导入…"
              onPress={() => {
                void importSelected();
              }}
              testID="favorite-import-button"
            />
          </View>

          <View testID="favorite-import-progress">
            {importing && progress ? (
              <Text style={styles.progressText}>
                正在导入 {progress.current}/{progress.total}
              </Text>
            ) : null}
          </View>

          {importResult ? (
            <View style={styles.resultBox}>
              <Text style={styles.resultTitle}>导入结果</Text>
              <Text selectable style={styles.resultSummary}>
                新导入 {importResult.created} 门 · 已在课程库{" "}
                {importResult.existing} 门 · 失败{" "}
                {importResult.failures.length} 门
              </Text>
              {importResult.failures.slice(0, 3).map((failure, index) => (
                <Text
                  key={`${failure.title}-${failure.message}-${index}`}
                  selectable
                  style={styles.failureText}
                >
                  《{failure.title}》：{failure.message}
                </Text>
              ))}
              {importResult.failures.length > 3 ? (
                <Text style={styles.failureText}>
                  另有 {importResult.failures.length - 3} 条失败原因未展开。
                </Text>
              ) : null}
            </View>
          ) : null}

          {refreshError ? (
            <View style={styles.blockSpacer}>
              <View style={styles.errorBox}>
                <Text style={styles.errorTitle}>刷新课程库失败</Text>
                <Text selectable style={styles.errorText}>
                  {refreshError}
                </Text>
              </View>
            </View>
          ) : null}
        </>
      ) : null}

      <Text style={styles.footnote}>
        只支持公开收藏夹；已失效或已在本地的视频不会重复导入。导入完成后可在课程库继续管理。
      </Text>
    </View>
  );
}

const useStyles = makeStyles({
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
  textInput: {
    backgroundColor: "#F8F5ED",
    borderColor: "#CFC8B9",
    borderRadius: 10,
    borderWidth: 1,
    color: "#17211E",
    fontSize: 13,
    marginBottom: 12,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  button: {
    alignItems: "center",
    borderRadius: 10,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  buttonPrimary: {
    backgroundColor: "#164E46",
  },
  buttonSecondary: {
    backgroundColor: "#FFFDF8",
    borderColor: "#164E46",
    borderWidth: 1,
  },
  buttonText: {
    color: "#FFFDF8",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  buttonTextSecondary: {
    color: "#164E46",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.8,
  },
  blockSpacer: {
    marginTop: 12,
  },
  summaryBox: {
    backgroundColor: "#EEF5F2",
    borderRadius: 10,
    marginTop: 14,
    padding: 12,
  },
  summaryHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  summaryTitle: {
    color: "#164E46",
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 22,
  },
  countPill: {
    backgroundColor: "#DCEBE4",
    borderRadius: 20,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  countPillText: {
    color: "#164E46",
    fontSize: 11,
    fontWeight: "700",
  },
  summaryMeta: {
    color: "#4A625B",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 7,
  },
  warningBox: {
    backgroundColor: "#FFF6E5",
    borderLeftColor: "#B97A17",
    borderLeftWidth: 3,
    marginTop: 10,
    paddingHorizontal: 9,
    paddingVertical: 8,
  },
  warningText: {
    color: "#6D4A1B",
    fontSize: 12,
    lineHeight: 18,
  },
  selectionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 12,
  },
  selectionCell: {
    flexBasis: 120,
    flexGrow: 1,
  },
  candidateList: {
    gap: 8,
    marginTop: 12,
  },
  candidate: {
    alignItems: "flex-start",
    backgroundColor: "#FAF7EF",
    borderColor: "#E1DACB",
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: 56,
    paddingHorizontal: 11,
    paddingVertical: 10,
  },
  candidateSelected: {
    backgroundColor: "#EEF5F2",
    borderColor: "#9EBDB2",
  },
  candidateBlocked: {
    opacity: 0.62,
  },
  checkbox: {
    alignItems: "center",
    backgroundColor: "#FFFDF8",
    borderColor: "#B8B1A4",
    borderRadius: 6,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    marginTop: 1,
    width: 24,
  },
  checkboxSelected: {
    backgroundColor: "#164E46",
    borderColor: "#164E46",
  },
  checkboxMark: {
    color: "#FFFDF8",
    fontSize: 14,
    fontWeight: "800",
  },
  candidateBody: {
    flex: 1,
  },
  candidateTitle: {
    color: "#17211E",
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 19,
  },
  candidateMeta: {
    color: "#66706B",
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
  candidateStatus: {
    color: "#8A5311",
    fontSize: 11,
    fontWeight: "700",
    lineHeight: 16,
    marginTop: 3,
  },
  emptyText: {
    color: "#66706B",
    fontSize: 13,
    lineHeight: 20,
    marginTop: 12,
  },
  allLoadedText: {
    color: "#66706B",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
  },
  progressText: {
    color: "#164E46",
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 19,
    marginTop: 9,
  },
  resultBox: {
    backgroundColor: "#ECF5F0",
    borderColor: "#C3D9CF",
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 12,
    padding: 11,
  },
  resultTitle: {
    color: "#164E46",
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 5,
  },
  resultSummary: {
    color: "#164E46",
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 19,
  },
  failureText: {
    color: "#8A5311",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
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
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 5,
  },
  errorText: {
    color: "#7A2A1D",
    fontSize: 12,
    lineHeight: 18,
  },
  footnote: {
    color: "#7A6A53",
    fontSize: 11,
    lineHeight: 17,
    marginTop: 14,
  },
});
