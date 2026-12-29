import { makeStyles } from "../theme.tsx";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { resolveDirectVideoUrl, resolveFavoriteInput } from "../../backend/src/services/bilibili.ts";
import { onShare, takeShare } from "../modules/study-tools";

interface SharedImportProps { onVideo: (url: string) => void; onFavorite: (url: string) => void; busy: boolean; }
type CandidateKind = "video" | "favorite";
interface Candidate { key: string; kind: CandidateKind; url: string; label: string; }
interface SharePanel { candidates: Candidate[]; ignored: number; privateBlocked: boolean; error: string | null; }
type Classified = Candidate | { kind: "invalid"; message: string } | { kind: "private" };

const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#@$&*+=%]+/gi;
const PRIVATE_HINT = /私密收藏夹|仅自己可见|private\s+favou?rites?/i;
const PRIVATE_QUERY = /[?&](?:type|privacy|visibility)=private(?:&|#|$)|[?&](?:is_private|private)=1(?:&|#|$)/i;
const DUPLICATE_WINDOW_MS = 3000;

function toMessage(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const candidate = error as { message?: unknown };
    if (typeof candidate.message === "string" && candidate.message) return candidate.message;
  }
  return typeof error === "string" && error ? error : "链接无法识别。";
}

function extractUrls(text: string): string[] {
  return (text.match(URL_PATTERN) ?? []).map((url) => url.replace(/[.]+$/, ""));
}

function classifyUrl(rawUrl: string, shareText: string): Classified {
  try {
    const video = resolveDirectVideoUrl(rawUrl);
    if (video === null) {
      return { key: `video-short:${rawUrl}`, kind: "video", url: rawUrl, label: "视频短链 · 预览时解析" };
    }
    return { key: `video:${video.bvid}`, kind: "video", url: video.canonicalUrl, label: `视频 · ${video.bvid}` };
  } catch (videoError) {
    try {
      const favorite = resolveFavoriteInput(rawUrl);
      if (PRIVATE_HINT.test(shareText) || PRIVATE_QUERY.test(rawUrl)) return { kind: "private" };
      return { key: `favorite:${favorite.mid ?? ""}:${favorite.mediaId}`, kind: "favorite", url: rawUrl.trim(), label: `收藏夹 · ${favorite.mediaId}` };
    } catch {
      return { kind: "invalid", message: toMessage(videoError) };
    }
  }
}

function parseShare(text: string): SharePanel {
  const urls = extractUrls(text);
  if (urls.length === 0) {
    return { candidates: [], ignored: 0, privateBlocked: false, error: "分享内容中没有可识别的 B 站链接。" };
  }
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  let privateBlocked = false;
  let error: string | null = null;
  for (const url of urls) {
    const result = classifyUrl(url, text);
    if (result.kind === "invalid") { ignored += 1; error ??= result.message; }
    else if (result.kind === "private") { ignored += 1; privateBlocked = true; }
    else if (!seen.has(result.key)) { seen.add(result.key); candidates.push(result); }
  }
  return { candidates, ignored, privateBlocked, error };
}

export default function SharedImport({ onVideo, onFavorite, busy }: SharedImportProps) {
  const styles = useStyles();
  const [panel, setPanel] = useState<SharePanel | null>(null);
  const lastIntake = useRef<{ text: string; at: number } | null>(null);
  const selectionLock = useRef(false);

  useEffect(() => {
    let active = true;
    const intake = () => {
      if (!active) return;
      let text: string | null = null;
      try { text = takeShare(); } catch { return; }
      const trimmed = text?.trim() ?? "";
      if (!trimmed) return;
      const now = Date.now();
      const last = lastIntake.current;
      if (last?.text === trimmed && now - last.at < DUPLICATE_WINDOW_MS) return;
      lastIntake.current = { text: trimmed, at: now };
      selectionLock.current = false;
      setPanel(parseShare(trimmed));
    };

    let unsubscribe = () => {};
    try { unsubscribe = onShare(intake); } catch {}
    intake();
    return () => { active = false; unsubscribe(); };
  }, []);

  function close() {
    setPanel(null);
    selectionLock.current = false;
  }

  function choose(candidate: Candidate) {
    if (busy || selectionLock.current) return;
    selectionLock.current = true;
    setPanel(null);
    if (candidate.kind === "video") onVideo(candidate.url);
    else onFavorite(candidate.url);
  }

  if (!panel) return null;
  const hasChoices = panel.candidates.length > 0;
  const hasFavorite = panel.candidates.some((c) => c.kind === "favorite");
  const errorMessage = panel.privateBlocked
    ? "暂不支持私密收藏夹，请分享公开收藏夹或单视频链接。"
    : (panel.error ?? "分享内容中没有可识别的 B 站链接。");

  return (
    <View style={styles.root} testID="shared-import-panel">
      <View style={styles.header}>
        <Text style={styles.title}>从分享导入</Text>
        <Pressable accessibilityLabel="关闭分享面板" accessibilityRole="button" onPress={close}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]} testID="shared-import-close">
          <Text style={styles.closeText}>关闭</Text>
        </Pressable>
      </View>

      {hasChoices ? (
        <>
          <Text style={styles.message} testID="shared-import-message">
            {panel.candidates.length > 1
              ? `识别到 ${panel.candidates.length} 个链接，请选择要预览的一项。`
              : "已识别 B 站链接，点选后预览。"}
            {panel.ignored > 0 ? ` 另有 ${panel.ignored} 个无效或不支持的链接已忽略。` : ""}
          </Text>
          <ScrollView style={{ maxHeight: 180 }} keyboardShouldPersistTaps="handled">
          {panel.candidates.map((candidate, index) => (
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }}
              disabled={busy} key={candidate.key}
              onPress={() => choose(candidate)}
              style={({ pressed }) => [styles.option, busy && styles.disabled, pressed && !busy && styles.pressed]}
              testID={`shared-import-option-${index}`}>
              <Text style={styles.optionText}>{candidate.label}</Text>
              <Text style={styles.optionAction}>{busy ? "处理中…" : "预览 ›"}</Text>
            </Pressable>
          ))}
          </ScrollView>
          {hasFavorite ? (
            <Text style={styles.note}>收藏夹仅支持公开链接，私密或不可访问时会在预览阶段提示。</Text>
          ) : null}
        </>
      ) : (
        <View style={styles.errorBox}>
          <Text style={styles.errorTitle}>无法使用这次分享</Text>
          <Text selectable style={styles.message}>{errorMessage}</Text>
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles({
  root: { backgroundColor: "#FFFDF8", borderColor: "#DCD6C8", borderRadius: 14, borderWidth: 1, elevation: 6, padding: 12, zIndex: 10 },
  header: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  title: { color: "#17211E", fontSize: 14, fontWeight: "800" },
  close: { minHeight: 32, paddingHorizontal: 8, paddingVertical: 6 },
  closeText: { color: "#66706B", fontSize: 12, fontWeight: "700" },
  message: { color: "#4A544F", fontSize: 12, lineHeight: 18, marginTop: 6 },
  option: { alignItems: "center", backgroundColor: "#EEF5F2", borderColor: "#B8CEC6", borderRadius: 9, borderWidth: 1, flexDirection: "row", gap: 8, justifyContent: "space-between", marginTop: 8, minHeight: 42, paddingHorizontal: 11, paddingVertical: 8 },
  optionText: { color: "#164E46", flex: 1, fontSize: 12, fontWeight: "700" },
  optionAction: { color: "#164E46", fontSize: 11, fontWeight: "700" },
  note: { color: "#7A6A53", fontSize: 10, lineHeight: 15, marginTop: 7 },
  errorBox: { backgroundColor: "#FFF6E5", borderColor: "#E8C98F", borderRadius: 9, borderWidth: 1, marginTop: 8, padding: 9 },
  errorTitle: { color: "#8A5311", fontSize: 12, fontWeight: "800" },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
});
