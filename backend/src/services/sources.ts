import type {
  FavoritePreviewDTO,
  SourcePreviewDTO,
  Warning,
} from "../types.ts";
import { fail } from "../errors.ts";
import {
  DEFAULT_FAVORITE_LIMIT,
  MAX_FAVORITE_CANDIDATES,
  MAX_FAVORITE_LIMIT,
  fetchFavoritePage,
  fetchVideoMetadata,
  resolveFavoriteInput,
  resolveVideoInputUrl,
  type FetchLike,
} from "./bilibili.ts";

export async function previewVideo(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<SourcePreviewDTO> {
  const resolved = await resolveVideoInputUrl(url, fetchImpl, timeoutMs);
  const metadata = await fetchVideoMetadata(
    resolved.bvid,
    fetchImpl,
    timeoutMs,
  );

  const warnings: Warning[] = [...metadata.warnings];
  if (resolved.hadPageParam || metadata.episodes.length > 1) {
    warnings.push({
      code: "ALL_PAGES_IMPORTED",
      message: "将导入全部分 P（已忽略 p 参数）",
      details: { episodeCount: metadata.episodes.length },
    });
  }

  return {
    source: { type: "video", bvid: resolved.bvid },
    canonicalUrl: resolved.canonicalUrl,
    title: metadata.title,
    ownerName: metadata.ownerName,
    coverUrl: metadata.coverUrl,
    episodeCount: metadata.episodes.length,
    totalDurationSec: metadata.totalDurationSec,
    episodes: metadata.episodes.map((episode) => ({
      videoKey: episode.videoKey,
      index: episode.index,
      title: episode.title,
      bvid: episode.bvid,
      page: episode.page,
      durationSec: episode.durationSec,
    })),
    warnings,
  };
}

function resolveFavoritePage(
  cursor: string | null | undefined,
  limit: number | undefined,
): { page: number; pageSize: number } {
  let page = 1;
  if (cursor !== undefined && cursor !== null) {
    if (
      typeof cursor !== "string" ||
      !/^\d+$/.test(cursor.trim())
    ) {
      fail("VALIDATION_FAILED", "cursor 必须是正整数页码", {
        field: "cursor",
      });
    }
    page = Number(cursor.trim());
    if (!Number.isSafeInteger(page) || page < 1) {
      fail("VALIDATION_FAILED", "cursor 必须是正整数页码", {
        field: "cursor",
      });
    }
  }

  const pageSize = limit === undefined ? DEFAULT_FAVORITE_LIMIT : limit;
  if (
    typeof pageSize !== "number" ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_FAVORITE_LIMIT
  ) {
    fail(
      "VALIDATION_FAILED",
      `limit 必须是 1..${MAX_FAVORITE_LIMIT} 的整数`,
      { field: "limit", value: limit, max: MAX_FAVORITE_LIMIT },
    );
  }

  if ((page - 1) * pageSize >= MAX_FAVORITE_CANDIDATES) {
    fail(
      "VALIDATION_FAILED",
      `单个收藏夹最多预览 ${MAX_FAVORITE_CANDIDATES} 个候选`,
      {
        field: "cursor",
        page,
        limit: pageSize,
        maxCandidates: MAX_FAVORITE_CANDIDATES,
      },
    );
  }

  return { page, pageSize };
}

export async function previewFavorite(
  input: string,
  cursor: string | null | undefined,
  limit: number | undefined,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<FavoritePreviewDTO> {
  const { page, pageSize } = resolveFavoritePage(cursor, limit);
  const resolved = resolveFavoriteInput(input);
  const pageData = await fetchFavoritePage(
    resolved.mediaId,
    page,
    pageSize,
    fetchImpl,
    timeoutMs,
  );
  const remainingCandidates =
    MAX_FAVORITE_CANDIDATES - (page - 1) * pageSize;
  const candidates = pageData.candidates.slice(
    0,
    remainingCandidates,
  );
  const hasNextPage =
    pageData.hasMore &&
    page * pageSize < MAX_FAVORITE_CANDIDATES;
  const truncated =
    pageData.hasMore &&
    page * pageSize >= MAX_FAVORITE_CANDIDATES;

  return {
    mediaId: resolved.mediaId,
    folderTitle: pageData.folderTitle,
    totalItems: pageData.totalItems,
    candidates,
    nextCursor: hasNextPage ? String(page + 1) : null,
    truncated,
    warnings: pageData.warnings,
  };
}
