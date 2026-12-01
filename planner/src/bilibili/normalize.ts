export interface VideoSource {
  type: "video";
  bvid: string;
}

export interface SeasonSource {
  type: "season";
  seasonId: number;
  mid: number;
}

export type NormalizedSource = VideoSource | SeasonSource;

export interface NormalizedEpisode {
  videoKey: string;
  index: number;
  title: string;
  bvid: string;
  cid: number;
  page: number;
  durationSec: number;
}

export type NormalizationWarningCode =
  | "INVALID_RESPONSE"
  | "MISSING_FIELD"
  | "INVALID_FIELD"
  | "DUPLICATE_EPISODE"
  | "UNSUPPORTED_FAV_TYPE"
  | "INVALID_FAV_ITEM"
  | "ZERO_DURATION";

export interface NormalizationWarning {
  code: NormalizationWarningCode;
  message: string;
  details: Record<string, unknown>;
}

export interface NormalizedCollection {
  source: NormalizedSource;
  title: string;
  ownerName: string;
  episodes: NormalizedEpisode[];
  warnings: NormalizationWarning[];
}

export interface NormalizedVideoView extends NormalizedCollection {
  source: VideoSource;
}

export interface NormalizedSeasonArchives extends NormalizedCollection {
  source: SeasonSource;
}

export interface FavCandidate {
  source: NormalizedSource;
  title: string;
  coverUrl: string | null;
  ownerName: string | null;
  episodeCount: number | null;
  needsExpansion: true;
  sampleEpisodes: NormalizedEpisode[];
}

export interface NormalizedFavList {
  candidates: FavCandidate[];
  warnings: NormalizationWarning[];
}

type JsonObject = Record<string, unknown>;
type FieldStatus = "ok" | "missing" | "invalid";
type EpisodeData = Omit<NormalizedEpisode, "index">;
type FavKind = "video" | "season" | "unsupported" | "missing";

interface FieldResult<T> {
  value: T | null;
  status: FieldStatus;
  field: string;
}

const BVID_PATTERN = /^BV[0-9A-Za-z]{8,16}$/;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): JsonObject | null {
  return isRecord(value) ? value : null;
}

function addWarning(
  warnings: NormalizationWarning[],
  code: NormalizationWarningCode,
  message: string,
  details: Record<string, unknown>,
): void {
  warnings.push({ code, message, details });
}

function fieldString(record: JsonObject, keys: string[]): FieldResult<string> {
  let present = false;
  for (const key of keys) {
    if (!Object.hasOwn(record, key)) continue;
    present = true;
    const raw = record[key];
    if (typeof raw === "string") {
      const value = raw.trim();
      if (value !== "") return { value, status: "ok", field: key };
    }
  }
  return {
    value: null,
    status: present ? "invalid" : "missing",
    field: keys[0] ?? "value",
  };
}

function fieldInteger(
  record: JsonObject,
  keys: string[],
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): FieldResult<number> {
  let present = false;
  for (const key of keys) {
    if (!Object.hasOwn(record, key)) continue;
    present = true;
    const raw = record[key];
    let value: number | null = null;
    if (typeof raw === "number") {
      value = raw;
    } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
      value = Number(raw.trim());
    }
    if (
      value !== null &&
      Number.isSafeInteger(value) &&
      value >= min &&
      value <= max
    ) {
      return { value, status: "ok", field: key };
    }
  }
  return {
    value: null,
    status: present ? "invalid" : "missing",
    field: keys[0] ?? "value",
  };
}

function fieldFromRecords<T>(
  records: Array<JsonObject | null>,
  read: (record: JsonObject) => FieldResult<T>,
): FieldResult<T> {
  let invalid = false;
  for (const record of records) {
    if (record === null) continue;
    const result = read(record);
    if (result.value !== null) return result;
    if (result.status === "invalid") invalid = true;
  }
  return {
    value: null,
    status: invalid ? "invalid" : "missing",
    field: "value",
  };
}

function arrayField(
  record: JsonObject,
  keys: string[],
): FieldResult<unknown[]> {
  let present = false;
  for (const key of keys) {
    if (!Object.hasOwn(record, key)) continue;
    present = true;
    const raw = record[key];
    if (Array.isArray(raw)) return { value: raw, status: "ok", field: key };
  }
  return {
    value: null,
    status: present ? "invalid" : "missing",
    field: keys[0] ?? "value",
  };
}

function warnField(
  warnings: NormalizationWarning[],
  path: string,
  field: FieldResult<unknown>,
): void {
  const missing = field.status === "missing";
  addWarning(
    warnings,
    missing ? "MISSING_FIELD" : "INVALID_FIELD",
    missing ? `缺少必需字段 ${path}` : `字段 ${path} 的值非法`,
    { path, field: field.field },
  );
}

function readBvid(
  record: JsonObject,
  path: string,
  warnings: NormalizationWarning[],
): string | null {
  const result = fieldString(record, ["bvid"]);
  if (result.value === null) {
    warnField(warnings, `${path}.bvid`, result);
    return null;
  }
  if (!BVID_PATTERN.test(result.value)) {
    addWarning(warnings, "INVALID_FIELD", `字段 ${path}.bvid 不是合法 BVID`, {
      path: `${path}.bvid`,
      value: result.value,
    });
    return null;
  }
  return result.value;
}

function responseData(
  dto: unknown,
  warnings: NormalizationWarning[],
): JsonObject {
  if (!isRecord(dto)) {
    addWarning(warnings, "INVALID_RESPONSE", "B 站响应必须是 JSON 对象", {
      path: "$",
    });
    return {};
  }
  if (!Object.hasOwn(dto, "data")) return dto;
  const data = asRecord(dto.data);
  if (data === null) {
    addWarning(warnings, "INVALID_RESPONSE", "B 站响应的 data 字段非法", {
      path: "data",
    });
    return {};
  }
  return data;
}

function appendEpisode(
  episodes: NormalizedEpisode[],
  seen: Map<string, number>,
  episode: EpisodeData,
  path: string,
  warnings: NormalizationWarning[],
): void {
  const firstIndex = seen.get(episode.videoKey);
  if (firstIndex !== undefined) {
    addWarning(
      warnings,
      "DUPLICATE_EPISODE",
      `重复的 bvid:page 已跳过：${episode.videoKey}`,
      { path, videoKey: episode.videoKey, firstIndex },
    );
    return;
  }
  const index = episodes.length + 1;
  episodes.push({ ...episode, index });
  seen.set(episode.videoKey, index);
}

function pageNumberFor(
  record: JsonObject,
  path: string,
  fallback: number | null,
  warnings: NormalizationWarning[],
): number | null {
  const result = fieldInteger(record, ["page"], 1);
  if (result.value !== null) return result.value;
  if (fallback !== null && result.status === "missing") {
    addWarning(warnings, "MISSING_FIELD", `缺少分 P 序号，已按位置补齐`, {
      path: `${path}.page`,
      fallback,
    });
    return fallback;
  }
  warnField(warnings, `${path}.page`, result);
  return null;
}

function durationFor(
  record: JsonObject,
  path: string,
  warnings: NormalizationWarning[],
): number | null {
  const result = fieldInteger(record, ["duration", "durationSec"], 0);
  if (result.value === null) {
    warnField(warnings, `${path}.duration`, result);
    return null;
  }
  if (result.value === 0) {
    addWarning(warnings, "ZERO_DURATION", `集时长为零，已保留但需上层处理`, {
      path: `${path}.duration`,
    });
  }
  return result.value;
}

function episodeTitleFor(
  record: JsonObject,
  path: string,
  page: number,
  warnings: NormalizationWarning[],
  keys: string[] = ["title", "part"],
): string {
  const result = fieldString(record, keys);
  if (result.value !== null) return result.value;
  const fallback = `第 ${page} 集`;
  warnField(warnings, `${path}.title`, result);
  return fallback;
}

export function normalizeVideoView(dto: unknown): NormalizedVideoView {
  const warnings: NormalizationWarning[] = [];
  const data = responseData(dto, warnings);
  const bvid = readBvid(data, "data", warnings);
  const titleResult = fieldString(data, ["title"]);
  if (titleResult.value === null) {
    warnField(warnings, "data.title", titleResult);
  }

  const owner = asRecord(data.owner) ?? asRecord(data.upper);
  let ownerResult = owner
    ? fieldString(owner, ["name"])
    : fieldString(data, ["owner_name", "ownerName", "author"]);
  if (ownerResult.value === null && owner !== null) {
    ownerResult = fieldString(data, ["owner_name", "ownerName", "author"]);
  }
  if (ownerResult.value === null) {
    warnField(warnings, "data.owner.name", ownerResult);
  }

  const episodes: NormalizedEpisode[] = [];
  const seen = new Map<string, number>();
  const pagesResult = arrayField(data, ["pages"]);
  if (pagesResult.value === null) {
    warnField(warnings, "data.pages", pagesResult);
    return {
      source: { type: "video", bvid: bvid ?? "" },
      title: titleResult.value ?? "",
      ownerName: ownerResult.value ?? "",
      episodes,
      warnings,
    };
  }

  if (bvid === null) {
    return {
      source: { type: "video", bvid: "" },
      title: titleResult.value ?? "",
      ownerName: ownerResult.value ?? "",
      episodes,
      warnings,
    };
  }

  for (let index = 0; index < pagesResult.value.length; index += 1) {
    const path = `data.pages[${index}]`;
    const page = asRecord(pagesResult.value[index]);
    if (page === null) {
      addWarning(warnings, "INVALID_FIELD", `分 P 条目必须是对象`, { path });
      continue;
    }
    const cid = fieldInteger(page, ["cid"], 1);
    if (cid.value === null) {
      warnField(warnings, `${path}.cid`, cid);
      continue;
    }
    const pageNumber = pageNumberFor(page, path, index + 1, warnings);
    if (pageNumber === null) continue;
    const durationSec = durationFor(page, path, warnings);
    if (durationSec === null) continue;
    appendEpisode(
      episodes,
      seen,
      {
        videoKey: `${bvid}:${pageNumber}`,
        title: episodeTitleFor(page, path, pageNumber, warnings, [
          "part",
          "title",
        ]),
        bvid,
        cid: cid.value,
        page: pageNumber,
        durationSec,
      },
      path,
      warnings,
    );
  }

  return {
    source: { type: "video", bvid },
    title: titleResult.value ?? "",
    ownerName: ownerResult.value ?? "",
    episodes,
    warnings,
  };
}

export function normalizeSeasonArchives(
  dto: unknown,
): NormalizedSeasonArchives {
  const warnings: NormalizationWarning[] = [];
  const data = responseData(dto, warnings);
  const info = asRecord(data.info);
  const records = [data, info];

  const seasonId = fieldFromRecords(records, (record) =>
    fieldInteger(record, ["season_id", "seasonId", "id"], 1),
  );
  if (seasonId.value === null) {
    warnField(warnings, "data.season_id", seasonId);
  }

  const owner =
    asRecord(data.owner) ??
    asRecord(info?.owner) ??
    asRecord(data.upper) ??
    asRecord(info?.upper);
  let mid = fieldFromRecords(records, (record) =>
    fieldInteger(record, ["mid", "season_mid"], 1),
  );
  if (mid.value === null && owner !== null) {
    mid = fieldInteger(owner, ["mid"], 1);
  }
  if (mid.value === null) {
    warnField(warnings, "data.mid", mid);
  }

  const titleResult = fieldFromRecords(records, (record) =>
    fieldString(record, ["title", "season_title"]),
  );
  if (titleResult.value === null) {
    warnField(warnings, "data.title", titleResult);
  }

  let ownerResult = fieldFromRecords(records, (record) =>
    fieldString(record, ["owner_name", "ownerName"]),
  );
  if (ownerResult.value === null && owner !== null) {
    ownerResult = fieldString(owner, ["name"]);
  }
  if (ownerResult.value === null) {
    warnField(warnings, "data.owner.name", ownerResult);
  }

  const episodes: NormalizedEpisode[] = [];
  const seen = new Map<string, number>();
  const archives = arrayField(data, [
    "archives",
    "seasons_archives_list",
    "items",
    "medias",
    "list",
  ]);
  if (archives.value === null) {
    warnField(warnings, "data.archives", archives);
    return {
      source: {
        type: "season",
        seasonId: seasonId.value ?? 0,
        mid: mid.value ?? 0,
      },
      title: titleResult.value ?? "",
      ownerName: ownerResult.value ?? "",
      episodes,
      warnings,
    };
  }

  for (let index = 0; index < archives.value.length; index += 1) {
    const path = `data.archives[${index}]`;
    const archive = asRecord(archives.value[index]);
    if (archive === null) {
      addWarning(warnings, "INVALID_FIELD", "合集条目必须是对象", { path });
      continue;
    }
    const archiveBvid = readBvid(archive, path, warnings);
    if (archiveBvid === null) continue;
    const pageNumber = pageNumberFor(archive, path, 1, warnings);
    if (pageNumber === null) continue;
    const cid = fieldInteger(archive, ["cid"], 1);
    if (cid.value === null) {
      warnField(warnings, `${path}.cid`, cid);
      continue;
    }
    const durationSec = durationFor(archive, path, warnings);
    if (durationSec === null) continue;
    appendEpisode(
      episodes,
      seen,
      {
        videoKey: `${archiveBvid}:${pageNumber}`,
        title: episodeTitleFor(archive, path, pageNumber, warnings),
        bvid: archiveBvid,
        cid: cid.value,
        page: pageNumber,
        durationSec,
      },
      path,
      warnings,
    );
  }

  return {
    source: {
      type: "season",
      seasonId: seasonId.value ?? 0,
      mid: mid.value ?? 0,
    },
    title: titleResult.value ?? "",
    ownerName: ownerResult.value ?? "",
    episodes,
    warnings,
  };
}

function favKind(rawType: unknown): FavKind {
  if (rawType === undefined || rawType === null || rawType === "") {
    return "missing";
  }
  if (
    rawType === 2 ||
    rawType === "2" ||
    rawType === "video" ||
    rawType === "archive"
  ) {
    return "video";
  }
  if (
    rawType === 21 ||
    rawType === "21" ||
    rawType === "season" ||
    rawType === "ugc_season" ||
    rawType === "series"
  ) {
    return "season";
  }
  return "unsupported";
}

function typeDetail(rawType: unknown): unknown {
  if (
    typeof rawType === "string" ||
    typeof rawType === "number" ||
    typeof rawType === "boolean"
  ) {
    return rawType;
  }
  return null;
}

export function normalizeFavList(dto: unknown): NormalizedFavList {
  const warnings: NormalizationWarning[] = [];
  const candidates: FavCandidate[] = [];
  const data = responseData(dto, warnings);
  const medias = arrayField(data, ["medias", "items", "list"]);
  if (medias.value === null) {
    warnField(warnings, "data.medias", medias);
    return { candidates, warnings };
  }

  for (let index = 0; index < medias.value.length; index += 1) {
    const path = `data.medias[${index}]`;
    const media = asRecord(medias.value[index]);
    if (media === null) {
      addWarning(warnings, "INVALID_FAV_ITEM", "收藏夹条目必须是对象", {
        path,
      });
      continue;
    }
    const kind = favKind(media.type);
    if (kind === "missing") {
      addWarning(warnings, "INVALID_FAV_ITEM", "收藏夹条目缺少类型", {
        path,
        title: fieldString(media, ["title", "name"]).value,
      });
      continue;
    }
    if (kind === "unsupported") {
      addWarning(
        warnings,
        "UNSUPPORTED_FAV_TYPE",
        "收藏夹条目类型不支持，未生成候选",
        {
          path,
          type: typeDetail(media.type),
          title: fieldString(media, ["title", "name"]).value,
        },
      );
      continue;
    }

    const titleResult = fieldString(media, ["title", "name"]);
    if (titleResult.value === null) {
      warnField(warnings, `${path}.title`, titleResult);
    }
    const owner =
      asRecord(media.upper) ?? asRecord(media.owner) ?? asRecord(media.author);
    const ownerResult = owner
      ? fieldString(owner, ["name", "uname"])
      : fieldString(media, ["owner_name", "ownerName", "author"]);
    const coverResult = fieldString(media, ["cover", "coverUrl", "pic"]);

    if (kind === "video") {
      const bvid = readBvid(media, path, warnings);
      if (bvid === null) {
        addWarning(warnings, "INVALID_FAV_ITEM", "视频候选缺少合法 BVID", {
          path,
        });
        continue;
      }
      candidates.push({
        source: { type: "video", bvid },
        title: titleResult.value ?? "",
        coverUrl: coverResult.value,
        ownerName: ownerResult.value,
        episodeCount: null,
        needsExpansion: true,
        sampleEpisodes: [],
      });
      continue;
    }

    const seasonId = fieldInteger(
      media,
      ["season_id", "seasonId", "sid", "id"],
      1,
    );
    if (seasonId.value === null) {
      warnField(warnings, `${path}.season_id`, seasonId);
      addWarning(warnings, "INVALID_FAV_ITEM", "合集候选缺少合法 seasonId", {
        path,
      });
      continue;
    }
    let mid = fieldInteger(media, ["mid", "season_mid"], 1);
    if (mid.value === null && owner !== null) {
      mid = fieldInteger(owner, ["mid"], 1);
    }
    if (mid.value === null) {
      warnField(warnings, `${path}.mid`, mid);
      addWarning(warnings, "INVALID_FAV_ITEM", "合集候选缺少合法 mid", {
        path,
      });
      continue;
    }
    candidates.push({
      source: {
        type: "season",
        seasonId: seasonId.value,
        mid: mid.value,
      },
      title: titleResult.value ?? "",
      coverUrl: coverResult.value,
      ownerName: ownerResult.value,
      episodeCount: null,
      needsExpansion: true,
      sampleEpisodes: [],
    });
  }

  return { candidates, warnings };
}
