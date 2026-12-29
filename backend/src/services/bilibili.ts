import { BackendError, fail, isBackendError } from "../errors.ts";
import type {
  FavoriteCandidateDTO,
  SourceEpisodeDTO,
  Warning,
} from "../types.ts";

export const MAX_SOURCE_EPISODES = 1000;
export const MAX_FAVORITE_CANDIDATES = 200;
export const DEFAULT_FAVORITE_LIMIT = 20;
export const MAX_FAVORITE_LIMIT = 50;
export const MAX_UPSTREAM_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 15_000;

const BVID_PATTERN = /^BV[0-9A-Za-z]{8,16}$/;
const VIDEO_PATH_PATTERN = /^\/video\/(BV[0-9A-Za-z]{8,16})\/?$/;
const SPACE_FAVORITE_PATH_PATTERN = /^\/([^/]+)\/favlist\/?$/;
const M_FAVORITE_PATH_PATTERN = /^\/favlist\/?$/;
const M_SPACE_FAVORITE_PATH_PATTERN = /^\/space\/([^/]+)\/favlist\/?$/;
const MAX_REDIRECTS = 6;
const UPSTREAM_USER_AGENT =
  "KaoyanStudyPlanner/0.2.3 (metadata-only; no login; in-process client)";

export interface FetchResponseLike {
  status: number;
  url?: string;
  headers?:
    | { get(name: string): string | null }
    | Record<string, string | undefined>;
  text?: () => Promise<string>;
  body?: { cancel?: () => unknown } | null;
}

export interface FetchRequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  redirect?: "follow" | "manual" | "error";
  credentials?: "omit" | "same-origin" | "include";
  signal?: AbortSignal;
}

export type FetchLike = (
  input: string,
  init?: FetchRequestInitLike,
) => Promise<FetchResponseLike>;

export interface ResolvedVideoInput {
  bvid: string;
  canonicalUrl: string;
  hadPageParam: boolean;
  fromShortLink: boolean;
}

export interface ResolvedFavoriteInput {
  mediaId: string;
  mid: string | null;
}

export interface NormalizedFavoritePage {
  mediaId: string;
  folderTitle: string;
  totalItems: number;
  candidates: FavoriteCandidateDTO[];
  hasMore: boolean;
  warnings: Warning[];
}

export type NormalizedSourceEpisode = SourceEpisodeDTO & { cid: number };

export interface NormalizedVideoMetadata {
  bvid: string;
  title: string;
  ownerName: string;
  coverUrl: string;
  episodes: NormalizedSourceEpisode[];
  totalDurationSec: number;
  warnings: Warning[];
}

type JsonObject = Record<string, unknown>;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBilibiliHost(hostname: string): boolean {
  return hostname === "bilibili.com" || hostname.endsWith(".bilibili.com");
}

function parseHttpsUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    fail("INVALID_SOURCE_URL", "请输入有效的 B 站视频链接", {
      field: "url",
    });
  }

  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    fail("INVALID_SOURCE_URL", "只支持 HTTPS 的 B 站公开视频链接", {
      field: "url",
    });
  }
  return url;
}

function videoBvidFromPath(pathname: string): string | null {
  const match = VIDEO_PATH_PATTERN.exec(pathname);
  return match?.[1] ?? null;
}

export function isBvid(value: string): boolean {
  return BVID_PATTERN.test(value);
}

export function resolveDirectVideoUrl(raw: string): ResolvedVideoInput | null {
  if (typeof raw !== "string" || raw.trim() === "") {
    fail("INVALID_SOURCE_URL", "视频链接不能为空", { field: "url" });
  }

  const url = parseHttpsUrl(raw);
  const hostname = url.hostname.toLowerCase();
  if (hostname === "b23.tv") return null;

  if (hostname !== "www.bilibili.com" && hostname !== "m.bilibili.com") {
    fail(
      isBilibiliHost(hostname) ? "UNSUPPORTED_SOURCE" : "INVALID_SOURCE_URL",
      isBilibiliHost(hostname)
        ? "目前只支持 B 站单视频或多 P 视频链接"
        : "只允许 B 站官方视频域名，拒绝任意或内网 URL",
      { field: "url" },
    );
  }

  const bvid = videoBvidFromPath(url.pathname);
  if (bvid === null) {
    const path = url.pathname;
    fail(
      path.startsWith("/video/") ? "INVALID_SOURCE_URL" : "UNSUPPORTED_SOURCE",
      path.startsWith("/video/")
        ? "链接中的 BV 号格式非法"
        : "目前只支持 B 站视频 /video/BV... 路径",
      { field: "url", path },
    );
  }

  return {
    bvid,
    canonicalUrl: `https://www.bilibili.com/video/${bvid}`,
    hadPageParam: url.searchParams.has("p"),
    fromShortLink: false,
  };
}

function parseFavoriteNumericId(
  raw: string | null,
  field: "fid" | "mid",
): number {
  if (raw === null || !/^\d+$/.test(raw.trim())) {
    fail("INVALID_SOURCE_URL", `收藏夹链接缺少有效的 ${field}`, {
      field,
    });
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 1) {
    fail("INVALID_SOURCE_URL", `${field} 必须是正整数`, { field });
  }
  return value;
}

/**
 * Accepts only public HTTPS favorite-folder links on the Bilibili space and
 * mobile hosts. The raw input is never included in error details.
 */
export function resolveFavoriteInput(raw: string): ResolvedFavoriteInput {
  if (typeof raw !== "string" || raw.trim() === "") {
    fail("INVALID_SOURCE_URL", "收藏夹链接不能为空", {
      field: "input",
    });
  }

  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    fail("INVALID_SOURCE_URL", "请输入有效的 B 站公开收藏夹链接", {
      field: "input",
    });
  }

  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    fail(
      "INVALID_SOURCE_URL",
      "只支持 HTTPS 的 B 站公开收藏夹链接",
      { field: "input" },
    );
  }

  const hostname = url.hostname.toLowerCase();
  if (!isBilibiliHost(hostname)) {
    fail(
      "INVALID_SOURCE_URL",
      "只允许 B 站官方收藏夹域名，拒绝任意或内网 URL",
      { field: "input" },
    );
  }

  let mid: number | null = null;
  if (hostname === "space.bilibili.com") {
    const match = SPACE_FAVORITE_PATH_PATTERN.exec(url.pathname);
    if (!match) {
      fail(
        "UNSUPPORTED_SOURCE",
        "目前只支持 B 站公开收藏夹 /{mid}/favlist 路径",
        { field: "input" },
      );
    }
    mid = parseFavoriteNumericId(match[1], "mid");
  } else if (hostname === "m.bilibili.com") {
    const directMatch = M_FAVORITE_PATH_PATTERN.exec(url.pathname);
    const midMatch = SPACE_FAVORITE_PATH_PATTERN.exec(url.pathname);
    const spaceMatch = M_SPACE_FAVORITE_PATH_PATTERN.exec(url.pathname);
    if (!directMatch && !midMatch && !spaceMatch) {
      fail(
        "UNSUPPORTED_SOURCE",
        "目前只支持 m.bilibili.com 的公开收藏夹页面",
        { field: "input" },
      );
    }
    const matchedMid = midMatch?.[1] ?? spaceMatch?.[1] ?? null;
    if (matchedMid !== null) {
      mid = parseFavoriteNumericId(matchedMid, "mid");
    }
  } else {
    fail(
      "UNSUPPORTED_SOURCE",
      "目前只支持 space.bilibili.com 或 m.bilibili.com 的收藏夹链接",
      { field: "input" },
    );
  }

  const mediaId = parseFavoriteNumericId(
    url.searchParams.get("fid"),
    "fid",
  );
  return {
    mediaId: String(mediaId),
    mid: mid === null ? null : String(mid),
  };
}

function headerValue(
  response: FetchResponseLike,
  name: string,
): string | null {
  const headers = response.headers;
  if (!headers) return null;
  if (typeof headers.get === "function") {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value ?? null;
  }
  return null;
}

async function withTimeout<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new BackendError(
          "UPSTREAM_UNREACHABLE",
          "B 站请求超时，请检查网络后重试",
          { timeoutMs },
        ),
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([work(controller.signal), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function upstreamFailure(error: unknown): never {
  if (isBackendError(error)) throw error;
  if (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  ) {
    fail("UPSTREAM_UNREACHABLE", "B 站请求已中止或超时", {
      reason: error.name,
    });
  }
  fail("UPSTREAM_UNREACHABLE", "无法连接到 B 站，请稍后重试", {
    reason: error instanceof Error ? error.name : "unknown",
  });
}

async function runUpstream<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  try {
    return await withTimeout(timeoutMs, work);
  } catch (error) {
    return upstreamFailure(error);
  }
}

async function readLimitedText(
  response: FetchResponseLike,
): Promise<string> {
  const contentLength = headerValue(response, "content-length");
  if (contentLength !== null && /^\d+$/.test(contentLength)) {
    if (Number(contentLength) > MAX_UPSTREAM_RESPONSE_BYTES) {
      fail(
        "SOURCE_TOO_LARGE",
        "B 站响应超过 2 MiB 安全上限",
        { limitBytes: MAX_UPSTREAM_RESPONSE_BYTES },
      );
    }
  }
  if (typeof response.text !== "function") {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应没有可读取的文本正文");
  }
  const text = await response.text();
  if (utf8ByteLengthExceeds(text, MAX_UPSTREAM_RESPONSE_BYTES)) {
    fail(
      "SOURCE_TOO_LARGE",
      "B 站响应超过 2 MiB 安全上限",
      { limitBytes: MAX_UPSTREAM_RESPONSE_BYTES },
    );
  }
  return text;
}

/**
 * Counts UTF-8 bytes without TextEncoder so the same path works in Hermes.
 * Early exits once the limit is exceeded to avoid large temporary arrays.
 */
function utf8ByteLengthExceeds(text: string, limit: number): boolean {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > limit) return true;
  }
  return false;
}

function parseJsonResponse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回的不是有效 JSON");
  }
}

function integerField(
  record: JsonObject,
  key: string,
  minimum: number,
): number | null {
  const raw = record[key];
  let value: number | null = null;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  }
  if (
    value === null ||
    !Number.isSafeInteger(value) ||
    value < minimum
  ) {
    return null;
  }
  return value;
}

function trimmedString(
  record: JsonObject,
  key: string,
): string | null {
  const raw = record[key];
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return value === "" ? null : value;
}

function normalizeHttpsAssetUrl(raw: string): string {
  const value = raw.startsWith("//") ? `https:${raw}` : raw;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站封面地址非法");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站封面地址协议非法");
  }
  url.protocol = "https:";
  return url.toString();
}

function warning(
  code: Warning["code"],
  message: string,
  details: Record<string, unknown>,
): Warning {
  return { code, message, details };
}

export function normalizeVideoViewPayload(
  payload: unknown,
  requestedBvid: string,
): NormalizedVideoMetadata {
  if (!isRecord(payload)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应必须是 JSON 对象");
  }

  const rawCode = payload.code;
  const code =
    typeof rawCode === "number"
      ? rawCode
      : typeof rawCode === "string" && /^-?\d+$/.test(rawCode.trim())
        ? Number(rawCode.trim())
        : null;
  if (code === null || !Number.isSafeInteger(code)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应缺少有效的 code");
  }
  if (code !== 0) {
    const message =
      typeof payload.message === "string" && payload.message.trim() !== ""
        ? payload.message.trim()
        : "B 站拒绝返回视频信息";
    fail("UPSTREAM_REJECTED", message, { upstreamCode: code });
  }

  const data = payload.data;
  if (!isRecord(data)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应的 data 字段非法");
  }

  const bvid = trimmedString(data, "bvid");
  if (
    bvid === null ||
    !BVID_PATTERN.test(bvid) ||
    bvid !== requestedBvid
  ) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回的 BV 号与请求不一致", {
      field: "data.bvid",
    });
  }

  const title = trimmedString(data, "title");
  if (title === null) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回缺少视频标题", {
      field: "data.title",
    });
  }

  const owner = data.owner;
  const ownerName = isRecord(owner)
    ? trimmedString(owner, "name")
    : null;
  if (ownerName === null) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回缺少 UP 主名称", {
      field: "data.owner.name",
    });
  }

  const rawCover = trimmedString(data, "pic");
  if (rawCover === null) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回缺少封面地址", {
      field: "data.pic",
    });
  }
  const coverUrl = normalizeHttpsAssetUrl(rawCover);

  const pages = data.pages;
  if (!Array.isArray(pages)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回的 pages 必须是数组", {
      field: "data.pages",
    });
  }
  if (pages.length > MAX_SOURCE_EPISODES) {
    fail(
      "SOURCE_TOO_LARGE",
      `单门课程最多 ${MAX_SOURCE_EPISODES} 集`,
      { episodeCount: pages.length, maxEpisodes: MAX_SOURCE_EPISODES },
    );
  }

  const warnings: Warning[] = [];
  const episodes: NormalizedSourceEpisode[] = [];
  const seen = new Map<string, number>();

  for (let index = 0; index < pages.length; index += 1) {
    const path = `data.pages[${index}]`;
    const page = pages[index];
    if (!isRecord(page)) {
      warnings.push(
        warning(
          "SOURCE_EPISODE_SKIPPED",
          "分 P 条目不是对象，已跳过",
          { path },
        ),
      );
      continue;
    }

    const cid = integerField(page, "cid", 1);
    const pageNumber = integerField(page, "page", 1);
    const part = trimmedString(page, "part");
    const durationSec = integerField(page, "duration", 0);
    if (
      cid === null ||
      pageNumber === null ||
      part === null ||
      durationSec === null
    ) {
      warnings.push(
        warning(
          "SOURCE_EPISODE_SKIPPED",
          "分 P 条目的 cid/page/part/duration 非法，已跳过",
          { path },
        ),
      );
      continue;
    }

    const videoKey = `${bvid}:${pageNumber}`;
    const firstIndex = seen.get(videoKey);
    if (firstIndex !== undefined) {
      warnings.push(
        warning(
          "SOURCE_DUPLICATE_EPISODE",
          `重复的 bvid:page 已跳过：${videoKey}`,
          { path, videoKey, firstIndex },
        ),
      );
      continue;
    }

    if (durationSec === 0) {
      warnings.push(
        warning(
          "ZERO_DURATION_EPISODES",
          `分 P ${pageNumber} 时长为零，将保留但不可排期`,
          { path, videoKey },
        ),
      );
    }

    seen.set(videoKey, episodes.length + 1);
    episodes.push({
      videoKey,
      index: episodes.length + 1,
      title: part,
      bvid,
      page: pageNumber,
      durationSec,
      cid,
    });
  }

  if (episodes.length === 0) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应中没有合法的分 P");
  }
  if (episodes.length > MAX_SOURCE_EPISODES) {
    fail(
      "SOURCE_TOO_LARGE",
      `单门课程最多 ${MAX_SOURCE_EPISODES} 集`,
      { episodeCount: episodes.length, maxEpisodes: MAX_SOURCE_EPISODES },
    );
  }

  let totalDurationSec = 0;
  for (const episode of episodes) {
    totalDurationSec += episode.durationSec;
    if (!Number.isSafeInteger(totalDurationSec)) {
      fail("UPSTREAM_INVALID_RESPONSE", "B 站分 P 总时长超出安全范围");
    }
  }

  return {
    bvid,
    title,
    ownerName,
    coverUrl,
    episodes,
    totalDurationSec,
    warnings,
  };
}

function mapHttpStatus(response: FetchResponseLike): number {
  const status = response.status;
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回了非法 HTTP 状态");
  }
  return status;
}

function failForHttpStatus(status: number, bvid?: string): never {
  if (status === 401 || status === 403 || status === 412 || status === 429) {
    fail("UPSTREAM_REJECTED", "B 站拒绝了公开元数据请求", {
      status,
    });
  }
  fail("UPSTREAM_UNREACHABLE", `B 站请求失败（HTTP ${status}）`, {
    status,
    ...(bvid ? { bvid } : {}),
  });
}

export function defaultFetch(): FetchLike {
  const candidate = (globalThis as { fetch?: unknown }).fetch;
  if (typeof candidate !== "function") {
    fail("UPSTREAM_UNREACHABLE", "当前运行环境没有可用的 fetch");
  }
  return candidate as FetchLike;
}

export async function fetchVideoMetadata(
  bvid: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<NormalizedVideoMetadata> {
  if (!BVID_PATTERN.test(bvid)) {
    fail("INVALID_SOURCE_URL", "BV 号格式非法", { field: "bvid" });
  }
  const endpoint =
    "https://api.bilibili.com/x/web-interface/view?bvid=" +
    encodeURIComponent(bvid);

  const text = await runUpstream(timeoutMs, async (signal) => {
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Referer: "https://www.bilibili.com/",
        "User-Agent": UPSTREAM_USER_AGENT,
      },
      credentials: "omit",
      redirect: "manual",
      signal,
    });
    const status = mapHttpStatus(response);
    if (status < 200 || status >= 300) {
      failForHttpStatus(status, bvid);
    }
    return readLimitedText(response);
  });

  const payload = parseJsonResponse(text);
  return normalizeVideoViewPayload(payload, bvid);
}

function favoriteWarningDetails(
  mediaId: string,
  bvid: string | null,
): Record<string, unknown> {
  return {
    bvid,
    source:
      bvid !== null && BVID_PATTERN.test(bvid)
        ? { type: "video", bvid }
        : { type: "fav", mediaId },
    mediaId,
  };
}

function favoriteCoverUrl(value: string | null): string | null {
  if (value === null) return null;
  try {
    return normalizeHttpsAssetUrl(value);
  } catch {
    return null;
  }
}

function favoriteHasMore(
  record: JsonObject,
  mediaCountOnPage: number,
  page: number,
  limit: number,
  totalItems: number,
): boolean {
  const raw = record.has_more;
  if (raw === true || raw === 1 || raw === "1") return true;
  if (raw === false || raw === 0 || raw === "0") return false;
  return (page - 1) * limit + mediaCountOnPage < totalItems;
}

function favoriteAttrIsInvalid(record: JsonObject): boolean {
  const raw = record.attr;
  return raw === 1 || raw === "1";
}

export function normalizeFavoritePagePayload(
  payload: unknown,
  mediaId: string,
  page: number,
  limit: number,
): NormalizedFavoritePage {
  if (!isRecord(payload)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应必须是 JSON 对象");
  }

  const rawCode = payload.code;
  const code =
    typeof rawCode === "number"
      ? rawCode
      : typeof rawCode === "string" && /^-?\d+$/.test(rawCode.trim())
        ? Number(rawCode.trim())
        : null;
  if (code === null || !Number.isSafeInteger(code)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应缺少有效的 code");
  }
  if (code !== 0) {
    if (code === -404) {
      fail(
        "FAVORITE_NOT_FOUND",
        "收藏夹不存在或已删除，请检查链接",
        { mediaId, upstreamCode: code },
      );
    }
    if (code === -101 || code === -403 || code === 11010) {
      fail(
        "AUTH_REQUIRED",
        "该收藏夹不是公开的，请改为公开收藏夹，或在上方粘贴单门视频链接导入",
        {
          fallback: "manual_import",
          mediaId,
          upstreamCode: code,
        },
      );
    }
    if (code === -352 || code === -412) {
      fail(
        "UPSTREAM_RATE_LIMITED",
        "B 站暂时限制了收藏夹请求，请稍后重试",
        { mediaId, upstreamCode: code },
      );
    }
    fail(
      "UPSTREAM_REJECTED",
      "B 站拒绝了收藏夹请求，请确认收藏夹为公开且链接有效",
      { mediaId, upstreamCode: code },
    );
  }

  const data = payload.data;
  if (!isRecord(data)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应的 data 字段非法");
  }
  const info = data.info;
  if (!isRecord(info)) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站响应缺少收藏夹信息", {
      field: "data.info",
    });
  }

  const folderTitle = trimmedString(info, "title") ?? "未命名收藏夹";
  const totalItems = integerField(info, "media_count", 0);
  if (totalItems === null) {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回的收藏夹条目总数非法", {
      field: "data.info.media_count",
    });
  }

  const rawMedias = data.medias;
  let medias: unknown[];
  if (rawMedias === undefined || rawMedias === null) {
    medias = [];
  } else if (Array.isArray(rawMedias)) {
    medias = rawMedias;
  } else {
    fail("UPSTREAM_INVALID_RESPONSE", "B 站返回的 medias 必须是数组", {
      field: "data.medias",
    });
  }

  const warnings: Warning[] = [];
  const candidates: FavoriteCandidateDTO[] = [];
  const seenBvids = new Map<string, number>();

  for (const media of medias) {
    if (!isRecord(media)) {
      warnings.push(
        warning(
          "FAVORITE_ITEM_SKIPPED",
          "收藏夹条目不是对象，已跳过",
          favoriteWarningDetails(mediaId, null),
        ),
      );
      continue;
    }

    const entryType = integerField(media, "type", 0);
    const rawBvid = trimmedString(media, "bvid");
    if (
      entryType !== 2 ||
      rawBvid === null ||
      !BVID_PATTERN.test(rawBvid)
    ) {
      warnings.push(
        warning(
          "FAVORITE_ITEM_SKIPPED",
          entryType !== 2
            ? "收藏夹条目不是视频，已跳过"
            : "收藏夹条目缺少有效 BV 号，已跳过",
          {
            ...favoriteWarningDetails(mediaId, rawBvid),
            ...(entryType === null ? {} : { entryType }),
          },
        ),
      );
      continue;
    }

    const firstIndex = seenBvids.get(rawBvid);
    if (firstIndex !== undefined) {
      warnings.push(
        warning(
          "SOURCE_DUPLICATE_EPISODE",
          "收藏夹同页出现重复 BV 号，已跳过",
          {
            ...favoriteWarningDetails(mediaId, rawBvid),
            firstIndex,
          },
        ),
      );
      continue;
    }

    const title = trimmedString(media, "title") ?? "未命名视频";
    const upper = media.upper;
    const ownerName =
      (isRecord(upper) ? trimmedString(upper, "name") : null) ??
      "未知 UP 主";
    const coverRaw = trimmedString(media, "cover");
    const durationSec = integerField(media, "duration", 0) ?? 0;
    const available =
      !favoriteAttrIsInvalid(media) && !title.includes("已失效");

    seenBvids.set(rawBvid, candidates.length + 1);
    candidates.push({
      bvid: rawBvid,
      title,
      ownerName,
      coverUrl: favoriteCoverUrl(coverRaw),
      durationSec,
      available,
    });
  }

  if (page === 1 && totalItems === 0) {
    warnings.push(
      warning(
        "FAVORITE_EMPTY",
        "收藏夹为空或没有可导入的视频候选",
        { mediaId, totalItems },
      ),
    );
  }

  return {
    mediaId,
    folderTitle,
    totalItems,
    candidates,
    hasMore: favoriteHasMore(
      data,
      medias.length,
      page,
      limit,
      totalItems,
    ),
    warnings,
  };
}

function mapFavoriteHttpStatus(status: number, mediaId: string): void {
  if (status === 401 || status === 403) {
    fail(
      "AUTH_REQUIRED",
      "该收藏夹不是公开的，请改为公开收藏夹，或在上方粘贴单门视频链接导入",
      {
        fallback: "manual_import",
        mediaId,
        status,
      },
    );
  }
  if (status === 404 || status === 410) {
    fail("FAVORITE_NOT_FOUND", "收藏夹不存在或已删除，请检查链接", {
      mediaId,
      status,
    });
  }
  if (status === 412 || status === 429) {
    fail(
      "UPSTREAM_RATE_LIMITED",
      "B 站暂时限制了收藏夹请求，请稍后重试",
      { mediaId, status },
    );
  }
  fail("UPSTREAM_UNREACHABLE", `B 站收藏夹请求失败（HTTP ${status}）`, {
    mediaId,
    status,
  });
}

export async function fetchFavoritePage(
  mediaId: string,
  page: number,
  limit: number,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<NormalizedFavoritePage> {
  if (!/^\d+$/.test(mediaId)) {
    fail("VALIDATION_FAILED", "mediaId 必须是正整数", {
      field: "mediaId",
    });
  }
  if (!Number.isInteger(page) || page < 1) {
    fail("VALIDATION_FAILED", "收藏夹页码必须是正整数", {
      field: "page",
    });
  }
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_FAVORITE_LIMIT
  ) {
    fail(
      "VALIDATION_FAILED",
      `limit 必须是 1..${MAX_FAVORITE_LIMIT} 的整数`,
      { field: "limit", value: limit, max: MAX_FAVORITE_LIMIT },
    );
  }

  const endpoint =
    "https://api.bilibili.com/x/v3/fav/resource/list" +
    `?media_id=${encodeURIComponent(mediaId)}` +
    `&pn=${page}&ps=${limit}` +
    "&keyword=&order=mtime&type=0&tid=0&platform=web";

  const text = await runUpstream(timeoutMs, async (signal) => {
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Referer: "https://www.bilibili.com/",
        "User-Agent": UPSTREAM_USER_AGENT,
      },
      credentials: "omit",
      redirect: "manual",
      signal,
    });
    const status = mapHttpStatus(response);
    if (status < 200 || status >= 300) {
      mapFavoriteHttpStatus(status, mediaId);
    }
    return readLimitedText(response);
  });

  const payload = parseJsonResponse(text);
  return normalizeFavoritePagePayload(payload, mediaId, page, limit);
}

function parseShortLinkDestination(raw: string): ResolvedVideoInput {
  const url = parseHttpsUrl(raw);
  const hostname = url.hostname.toLowerCase();
  if (!isBilibiliHost(hostname)) {
    fail(
      "INVALID_SOURCE_URL",
      "B 站短链最终跳转到了非 B 站域名，已拒绝",
      { field: "url", host: hostname },
    );
  }
  const bvid = videoBvidFromPath(url.pathname);
  if (bvid === null) {
    fail(
      url.pathname.startsWith("/video/")
        ? "INVALID_SOURCE_URL"
        : "UNSUPPORTED_SOURCE",
      url.pathname.startsWith("/video/")
        ? "短链最终跳转的 BV 号格式非法"
        : "短链最终跳转目标不是单视频或多 P 视频",
      { field: "url", path: url.pathname },
    );
  }
  return {
    bvid,
    canonicalUrl: `https://www.bilibili.com/video/${bvid}`,
    hadPageParam: url.searchParams.has("p"),
    fromShortLink: true,
  };
}

function parseReportedShortLinkUrl(raw: string, current: URL): URL {
  try {
    return new URL(raw, current);
  } catch {
    fail("INVALID_SOURCE_URL", "B 站短链返回了无法识别的最终地址");
  }
}

function validateRedirectTarget(raw: string, current: URL): string {
  let target: URL;
  try {
    target = new URL(raw, current);
  } catch {
    fail("INVALID_SOURCE_URL", "B 站短链返回了非法重定向地址");
  }
  const hostname = target.hostname.toLowerCase();
  if (
    target.protocol !== "https:" ||
    target.username !== "" ||
    target.password !== "" ||
    target.port !== "" ||
    (hostname !== "b23.tv" && !isBilibiliHost(hostname))
  ) {
    fail(
      "INVALID_SOURCE_URL",
      "B 站短链跳转到了未授权域名，已拒绝继续请求",
      { field: "url", host: hostname },
    );
  }
  return target.toString();
}

export async function resolveVideoInputUrl(
  raw: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<ResolvedVideoInput> {
  const direct = resolveDirectVideoUrl(raw);
  if (direct !== null) return direct;

  let current = parseHttpsUrl(raw);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const requestUrl = current.toString();
    const response = await runUpstream(timeoutMs, (signal) =>
      fetchImpl(requestUrl, {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "User-Agent": UPSTREAM_USER_AGENT,
        },
        credentials: "omit",
        redirect: "manual",
        signal,
      }),
    );
    const status = mapHttpStatus(response);

    if (
      status === 301 ||
      status === 302 ||
      status === 303 ||
      status === 307 ||
      status === 308
    ) {
      if (redirects === MAX_REDIRECTS) {
        fail("INVALID_SOURCE_URL", "B 站短链重定向次数过多");
      }
      const location = headerValue(response, "location");
      if (location === null || location.trim() === "") {
        fail("INVALID_SOURCE_URL", "B 站短链没有返回有效的跳转地址");
      }
      const target = new URL(validateRedirectTarget(location, current));
      if (isBilibiliHost(target.hostname.toLowerCase())) {
        return parseShortLinkDestination(target.toString());
      }
      current = target;
      continue;
    }

    if (status < 200 || status >= 300) {
      if (status === 404 || status === 410) {
        fail("INVALID_SOURCE_URL", "B 站短链不存在或已失效", { status });
      }
      failForHttpStatus(status);
    }

    const reportedUrl =
      typeof response.url === "string" && response.url.trim() !== ""
        ? parseReportedShortLinkUrl(response.url, current)
        : current;
    const reportedHost = reportedUrl.hostname.toLowerCase();
    if (reportedHost === "b23.tv") {
      fail(
        "INVALID_SOURCE_URL",
        "B 站短链没有跳转到可识别的视频地址",
        { field: "url" },
      );
    }
    return parseShortLinkDestination(reportedUrl.toString());
  }

  fail("INVALID_SOURCE_URL", "B 站短链重定向次数过多");
}
