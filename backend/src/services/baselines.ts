import type { SqliteDriver } from "../db/driver.ts";
import { assertDate, shanghaiToday } from "../dates.ts";
import { fail, isBackendError } from "../errors.ts";
import {
  createHistoryService,
  MIN_HISTORY_WATCHED_ON,
} from "./history.ts";
import {
  createPreviewTokenStore,
  PREVIEW_TOKEN_TTL_MS,
} from "./previewTokenStore.ts";

export type BaselineMode = "dated" | "unknown_date";

export type BaselineBlockedReason =
  | "EPISODE_UNAVAILABLE"
  | "EPISODE_ZERO_DURATION"
  | "EPISODE_EXCLUDED";

export interface BaselineRange {
  start: number;
  end: number;
}

export interface BaselineEpisodeItem {
  episodeId: string;
  ordinal: number;
  title: string;
  durationSec: number;
}

export interface BaselineExistingEpisode extends BaselineEpisodeItem {
  source: "task" | "manual" | "unknown_date";
  watchedOn: string | null;
}

export interface BaselineUnavailableEpisode extends BaselineEpisodeItem {
  reasons: BaselineBlockedReason[];
  message: string;
}

export interface BaselineOutOfRange {
  start: number;
  end: number;
  count: number;
}

export interface BaselineInvalidInput {
  token: string;
  message: string;
}

export interface BaselinePreviewInput {
  mode: BaselineMode;
  rangeText: string;
  watchedOn?: string | null;
  expectedVersion?: number;
}

export interface BaselinePreviewDTO {
  changeId: string | null;
  courseId: string;
  courseVersion: number;
  previewDate: string;
  mode: BaselineMode;
  watchedOn: string | null;
  rangeText: string;
  ranges: BaselineRange[];
  validEpisodes: BaselineEpisodeItem[];
  newEpisodes: BaselineEpisodeItem[];
  existingEpisodes: BaselineExistingEpisode[];
  unavailableEpisodes: BaselineUnavailableEpisode[];
  outOfRange: BaselineOutOfRange[];
  invalidInputs: BaselineInvalidInput[];
  totalEpisodeCount: number;
  validCount: number;
  newCount: number;
  existingCount: number;
  unavailableCount: number;
  outOfRangeCount: number;
  remainingCount: number;
  canApply: boolean;
}

export interface BaselineApplyDTO {
  courseId: string;
  mode: BaselineMode;
  applied: boolean;
  requestedCount: number;
  appliedCount: number;
  skippedCount: number;
  courseVersion: number;
  planStale: boolean;
}

export interface BaselineStateEntryDTO extends BaselineEpisodeItem {
  source: "dated_manual" | "unknown_date";
  watchedOn: string | null;
  recordId: string | null;
  active: boolean;
}

export interface BaselineStateDTO {
  courseId: string;
  courseVersion: number;
  planStale: boolean;
  baselineCount: number;
  baselineEpisodeIds: string[];
  entries: BaselineStateEntryDTO[];
  unknownDateEntries: BaselineStateEntryDTO[];
}

export interface BaselineWithdrawDTO {
  courseId: string;
  episodeId: string;
  withdrawn: boolean;
  courseVersion: number;
  planStale: boolean;
}

export interface BaselineService {
  preview(courseId: string, input: BaselinePreviewInput): BaselinePreviewDTO;
  apply(changeId: string): BaselineApplyDTO;
  cancel(changeId: string): boolean;
  list(courseId: string): BaselineStateDTO;
  withdraw(
    courseId: string,
    episodeId: string,
    expectedVersion: number,
  ): BaselineWithdrawDTO;
}

interface CourseRow {
  id: string;
  version: number;
  plan_stale: number;
}

interface EpisodeRow {
  id: string;
  ordinal: number;
  title: string;
  duration_sec: number;
  available: number;
  excluded_from_plan: number;
}

interface ExistingRecordRow {
  id: string;
  episode_id: string;
  source: "task" | "manual";
  watched_on: string;
  start_sec: number;
  end_sec: number;
}

interface UnknownBaselineRow {
  episode_id: string;
  duration_sec: number;
}

interface StoredBaselinePreview {
  courseId: string;
  courseVersion: number;
  previewDate: string;
  mode: BaselineMode;
  watchedOn: string | null;
  newEpisodes: BaselineEpisodeItem[];
  catalogueSignature: string;
}

const BASELINE_PREVIEW_PREFIX = "chg_baseline_";
const MAX_RANGE_ITEM = 1_000_000;

function validateCourseId(courseId: unknown): asserts courseId is string {
  if (typeof courseId !== "string" || courseId.trim() === "") {
    fail("VALIDATION_FAILED", "courseId 必须是非空字符串", {
      field: "courseId",
      value: courseId,
    });
  }
}

function validateEpisodeId(episodeId: unknown): asserts episodeId is string {
  if (typeof episodeId !== "string" || episodeId.trim() === "") {
    fail("VALIDATION_FAILED", "episodeId 必须是非空字符串", {
      field: "episodeId",
      value: episodeId,
    });
  }
}

function validateExpectedVersion(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1
  ) {
    fail("VALIDATION_FAILED", "expectedVersion 必须是 >= 1 的整数", {
      field: "expectedVersion",
      value,
    });
  }
  return value;
}

function loadCourse(driver: SqliteDriver, courseId: string): CourseRow | undefined {
  return driver
    .prepare(
      `SELECT id, version, plan_stale
       FROM courses
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .get<CourseRow>(courseId);
}

function loadEpisodes(
  driver: SqliteDriver,
  courseId: string,
): EpisodeRow[] {
  return driver
    .prepare(
      `SELECT id, ordinal, title, duration_sec, available, excluded_from_plan
       FROM episodes
       WHERE course_id = ?
       ORDER BY ordinal, id`,
    )
    .all<EpisodeRow>(courseId);
}

function toEpisodeItem(row: EpisodeRow): BaselineEpisodeItem {
  return {
    episodeId: row.id,
    ordinal: Number(row.ordinal),
    title: row.title,
    durationSec: Number(row.duration_sec),
  };
}

function catalogueSignature(rows: readonly EpisodeRow[]): string {
  return JSON.stringify(
    rows.map((row) => [
      row.id,
      Number(row.ordinal),
      Number(row.duration_sec),
      Number(row.available),
      Number(row.excluded_from_plan),
    ]),
  );
}

function hasBaselineTable(driver: SqliteDriver): boolean {
  return (
    driver
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'episode_baselines'",
      )
      .get<{ name: string }>() !== undefined
  );
}

function loadUnknownBaselines(
  driver: SqliteDriver,
  courseId: string,
): UnknownBaselineRow[] {
  if (!hasBaselineTable(driver)) return [];
  return driver
    .prepare(
      `SELECT b.episode_id, b.duration_sec
       FROM episode_baselines b
       JOIN episodes e ON e.id = b.episode_id
       WHERE e.course_id = ?`,
    )
    .all<UnknownBaselineRow>(courseId);
}

function loadFullWatchRecords(
  driver: SqliteDriver,
  courseId: string,
): ExistingRecordRow[] {
  return driver
    .prepare(
      `SELECT w.id, w.episode_id, w.source, w.watched_on,
              w.start_sec, w.end_sec
       FROM watch_records w
       JOIN episodes e ON e.id = w.episode_id
       WHERE w.course_id = ?
         AND w.start_sec = 0
         AND w.end_sec >= e.duration_sec
       ORDER BY w.created_at, w.id`,
    )
    .all<ExistingRecordRow>(courseId);
}

function earliestFullRecordByEpisode(
  rows: readonly ExistingRecordRow[],
): Map<string, ExistingRecordRow> {
  const result = new Map<string, ExistingRecordRow>();
  for (const row of rows) {
    if (!result.has(row.episode_id)) result.set(row.episode_id, row);
  }
  return result;
}

/**
 * Planner integration helper. A complete manual history record and an
 * unknown-date baseline (at the same duration as the current episode) both
 * make an episode watched completely for scheduling.
 */
export function loadWatchedCompletelyEpisodeIds(
  driver: SqliteDriver,
  courseId: string,
): Set<string> {
  const result = new Set<string>();
  const manualRows = driver
    .prepare(
      `SELECT w.episode_id
       FROM watch_records w
       JOIN episodes e ON e.id = w.episode_id
       WHERE w.course_id = ?
         AND w.source = 'manual'
         AND w.start_sec = 0
         AND w.end_sec = e.duration_sec
       GROUP BY w.episode_id`,
    )
    .all<{ episode_id: string }>(courseId);
  for (const row of manualRows) result.add(row.episode_id);

  if (hasBaselineTable(driver)) {
    const baselineRows = driver
      .prepare(
        `SELECT b.episode_id
         FROM episode_baselines b
         JOIN episodes e ON e.id = b.episode_id
         WHERE e.course_id = ?
           AND b.duration_sec = e.duration_sec`,
      )
      .all<{ episode_id: string }>(courseId);
    for (const row of baselineRows) result.add(row.episode_id);
  }
  return result;
}

function mergeRanges(ranges: readonly BaselineRange[]): BaselineRange[] {
  const sorted = [...ranges].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: BaselineRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function parsePositiveOrdinal(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_RANGE_ITEM
  ) {
    return null;
  }
  return value;
}

/**
 * Parses comma/whitespace separated catalogue ordinals such as
 * "1–30,25–48,51–80". A single number means that one episode. The literal
 * phrase "已看到第 N 集" is accepted as the prefix range 1..N.
 */
export function parseBaselineRanges(rangeText: string): {
  ranges: BaselineRange[];
  invalidInputs: BaselineInvalidInput[];
} {
  if (typeof rangeText !== "string") {
    return {
      ranges: [],
      invalidInputs: [{ token: "", message: "范围必须是文本" }],
    };
  }
  const trimmed = rangeText.trim();
  if (trimmed === "") {
    return {
      ranges: [],
      invalidInputs: [{ token: "", message: "请输入已看范围" }],
    };
  }
  const through = /^已看到第?\s*(\d+)\s*集[。.!！]?$/.exec(trimmed);
  if (through) {
    const end = parsePositiveOrdinal(through[1]);
    if (end !== null) {
      return { ranges: [{ start: 1, end }], invalidInputs: [] };
    }
  }

  const normalized = trimmed
    .replace(
      /(\d)\s*(?:-|–|—|~|～|至|到)\s*(\d)/g,
      "$1-$2",
    )
    .replace(/(\d)\s*(?:-|–|—|~|～|至|到)\s*(\d)/g, "$1-$2");
  const tokens = normalized
    .split(/[\s,，、;；]+/)
    .map((token) => token.trim())
    .filter((token) => token !== "");
  const ranges: BaselineRange[] = [];
  const invalidInputs: BaselineInvalidInput[] = [];
  for (const token of tokens) {
    const single = /^\d+$/.test(token)
      ? parsePositiveOrdinal(token)
      : null;
    if (single !== null) {
      ranges.push({ start: single, end: single });
      continue;
    }
    const match = /^(\d+)-(\d+)$/.exec(token);
    if (!match) {
      invalidInputs.push({
        token,
        message: "无法识别，请使用如 1–30,25–48 的格式",
      });
      continue;
    }
    const start = parsePositiveOrdinal(match[1]);
    const end = parsePositiveOrdinal(match[2]);
    if (start === null || end === null) {
      invalidInputs.push({
        token,
        message: "序号必须是 1–1000000 的整数",
      });
      continue;
    }
    if (start > end) {
      invalidInputs.push({ token, message: "范围起点不能大于终点" });
      continue;
    }
    ranges.push({ start, end });
  }
  if (tokens.length === 0) {
    invalidInputs.push({ token: trimmed, message: "请输入已看范围" });
  }
  return { ranges: mergeRanges(ranges), invalidInputs };
}

function episodeIsInRanges(
  ordinal: number,
  ranges: readonly BaselineRange[],
): boolean {
  return ranges.some(
    (range) => ordinal >= range.start && ordinal <= range.end,
  );
}

function collectOutOfRange(
  ranges: readonly BaselineRange[],
  episodes: readonly EpisodeRow[],
): BaselineOutOfRange[] {
  const output: BaselineOutOfRange[] = [];
  for (const range of ranges) {
    let cursor = range.start;
    for (const episode of episodes) {
      const ordinal = Number(episode.ordinal);
      if (ordinal < range.start) continue;
      if (ordinal > range.end) break;
      if (ordinal > cursor) {
        output.push({
          start: cursor,
          end: ordinal - 1,
          count: ordinal - cursor,
        });
      }
      cursor = ordinal + 1;
    }
    if (cursor <= range.end) {
      output.push({
        start: cursor,
        end: range.end,
        count: range.end - cursor + 1,
      });
    }
  }
  return output;
}

function blockedReasons(row: EpisodeRow): BaselineBlockedReason[] {
  const reasons: BaselineBlockedReason[] = [];
  if (Number(row.available) !== 1) reasons.push("EPISODE_UNAVAILABLE");
  if (Number(row.duration_sec) <= 0) reasons.push("EPISODE_ZERO_DURATION");
  if (Number(row.excluded_from_plan) === 1) reasons.push("EPISODE_EXCLUDED");
  return reasons;
}

function normalizeWatchedOn(value: unknown, nowDate: Date): string {
  if (typeof value !== "string" || value.trim() === "") {
    fail("VALIDATION_FAILED", "真实观看日期不能为空", {
      field: "watchedOn",
      value,
    });
  }
  const watchedOn = value.trim();
  assertDate(watchedOn, "watchedOn");
  if (watchedOn < MIN_HISTORY_WATCHED_ON) {
    fail("VALIDATION_FAILED", "watchedOn 不能早于 2000-01-01", {
      field: "watchedOn",
      value: watchedOn,
      min: MIN_HISTORY_WATCHED_ON,
    });
  }
  const today = shanghaiToday(nowDate);
  if (watchedOn > today) {
    fail("VALIDATION_FAILED", "watchedOn 不能晚于上海今天", {
      field: "watchedOn",
      value: watchedOn,
      today,
    });
  }
  return watchedOn;
}

interface BaselineAnalysis {
  ranges: BaselineRange[];
  validEpisodes: BaselineEpisodeItem[];
  newEpisodes: BaselineEpisodeItem[];
  existingEpisodes: BaselineExistingEpisode[];
  unavailableEpisodes: BaselineUnavailableEpisode[];
  outOfRange: BaselineOutOfRange[];
  invalidInputs: BaselineInvalidInput[];
  totalEpisodeCount: number;
  validCount: number;
  newCount: number;
  existingCount: number;
  unavailableCount: number;
  outOfRangeCount: number;
  remainingCount: number;
}

function analyzePreview(
  driver: SqliteDriver,
  courseId: string,
  rangeText: string,
  mode: BaselineMode,
): BaselineAnalysis {
  const parsed = parseBaselineRanges(rangeText);
  const episodes = loadEpisodes(driver, courseId);
  const selected = episodes.filter((episode) =>
    episodeIsInRanges(Number(episode.ordinal), parsed.ranges),
  );
  const fullRecords = earliestFullRecordByEpisode(
    loadFullWatchRecords(driver, courseId),
  );
  const unknownBaselines = new Map(
    loadUnknownBaselines(driver, courseId)
      .filter(
        (baseline) => Number(baseline.duration_sec) > 0,
      )
      .map((baseline) => [baseline.episode_id, baseline]),
  );

  const validEpisodes: BaselineEpisodeItem[] = [];
  const newEpisodes: BaselineEpisodeItem[] = [];
  const existingEpisodes: BaselineExistingEpisode[] = [];
  const unavailableEpisodes: BaselineUnavailableEpisode[] = [];
  for (const episode of selected) {
    const reasons = blockedReasons(episode);
    if (reasons.length > 0) {
      unavailableEpisodes.push({
        ...toEpisodeItem(episode),
        reasons,
        message: reasons
          .map((reason) => {
            if (reason === "EPISODE_UNAVAILABLE") return "不可用";
            if (reason === "EPISODE_ZERO_DURATION") return "时长为零";
            return "已从计划排除";
          })
          .join("、"),
      });
      continue;
    }

    const item = toEpisodeItem(episode);
    validEpisodes.push(item);
    const full = fullRecords.get(episode.id);
    const unknown = unknownBaselines.get(episode.id);
    if (full) {
      existingEpisodes.push({
        ...item,
        source: full.source,
        watchedOn: full.watched_on,
      });
    } else if (
      unknown &&
      Number(unknown.duration_sec) === Number(episode.duration_sec)
    ) {
      existingEpisodes.push({
        ...item,
        source: "unknown_date",
        watchedOn: null,
      });
    } else {
      newEpisodes.push(item);
    }
  }

  const outOfRange = collectOutOfRange(parsed.ranges, episodes);
  const outOfRangeCount = outOfRange.reduce(
    (total, range) => total + range.count,
    0,
  );
  const effectiveBaselineIds = loadWatchedCompletelyEpisodeIds(driver, courseId);
  for (const item of newEpisodes) effectiveBaselineIds.add(item.episodeId);

  return {
    ranges: parsed.ranges,
    validEpisodes,
    newEpisodes,
    existingEpisodes,
    unavailableEpisodes,
    outOfRange,
    invalidInputs: parsed.invalidInputs,
    totalEpisodeCount: episodes.length,
    validCount: validEpisodes.length,
    newCount: newEpisodes.length,
    existingCount: existingEpisodes.length,
    unavailableCount: unavailableEpisodes.length,
    outOfRangeCount,
    remainingCount: Math.max(
      0,
      episodes.length - effectiveBaselineIds.size,
    ),
  };
}

function loadCourseState(driver: SqliteDriver, courseId: string): {
  version: number;
  planStale: boolean;
} {
  const row = loadCourse(driver, courseId);
  if (!row) {
    fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
  }
  return {
    version: Number(row.version),
    planStale: Number(row.plan_stale) === 1,
  };
}

function bumpCourseForBaseline(
  driver: SqliteDriver,
  courseId: string,
  timestamp: string,
): { courseVersion: number; planStale: boolean } {
  const updated = driver
    .prepare(
      `UPDATE courses
       SET version = version + 1,
           updated_at = ?,
           plan_stale = CASE
             WHEN EXISTS (
               SELECT 1
               FROM plans
               WHERE plans.course_id = courses.id
                 AND plans.status = 'active'
             )
             THEN 1
             ELSE plan_stale
           END
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .run(timestamp, courseId);
  if (updated.changes !== 1) {
    fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
  }
  const state = loadCourseState(driver, courseId);
  return {
    courseVersion: state.version,
    planStale: state.planStale,
  };
}

function loadBaselineState(
  driver: SqliteDriver,
  courseId: string,
): BaselineStateDTO {
  const course = loadCourseState(driver, courseId);
  const episodes = loadEpisodes(driver, courseId);
  const episodeById = new Map(episodes.map((episode) => [episode.id, episode]));
  const entries: BaselineStateEntryDTO[] = [];
  const datedRows = driver
    .prepare(
      `SELECT w.id, w.episode_id, w.watched_on
       FROM watch_records w
       JOIN episodes e ON e.id = w.episode_id
       WHERE w.course_id = ?
         AND w.source = 'manual'
         AND w.start_sec = 0
         AND w.end_sec = e.duration_sec
       ORDER BY e.ordinal, w.created_at, w.id`,
    )
    .all<{
      id: string;
      episode_id: string;
      watched_on: string;
    }>(courseId);
  const datedSeen = new Set<string>();
  for (const row of datedRows) {
    if (datedSeen.has(row.episode_id)) continue;
    const episode = episodeById.get(row.episode_id);
    if (!episode) continue;
    datedSeen.add(row.episode_id);
    entries.push({
      ...toEpisodeItem(episode),
      source: "dated_manual",
      watchedOn: row.watched_on,
      recordId: row.id,
      active: true,
    });
  }

  const unknownEntries: BaselineStateEntryDTO[] = [];
  for (const baseline of loadUnknownBaselines(driver, courseId)) {
    const episode = episodeById.get(baseline.episode_id);
    if (!episode) continue;
    const entry: BaselineStateEntryDTO = {
      ...toEpisodeItem(episode),
      source: "unknown_date",
      watchedOn: null,
      recordId: null,
      active:
        Number(baseline.duration_sec) === Number(episode.duration_sec),
    };
    entries.push(entry);
    unknownEntries.push(entry);
  }
  entries.sort(
    (left, right) =>
      left.ordinal - right.ordinal ||
      left.source.localeCompare(right.source),
  );

  const baselineEpisodeIds = [
    ...loadWatchedCompletelyEpisodeIds(driver, courseId),
  ].sort();
  return {
    courseId,
    courseVersion: course.version,
    planStale: course.planStale,
    baselineCount: baselineEpisodeIds.length,
    baselineEpisodeIds,
    entries,
    unknownDateEntries: unknownEntries,
  };
}

export function createBaselineService(
  driver: SqliteDriver,
  now: () => Date,
): BaselineService {
  const previews = createPreviewTokenStore<StoredBaselinePreview>({
    prefix: BASELINE_PREVIEW_PREFIX,
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });
  const history = createHistoryService(driver, now);

  function preview(
    courseId: string,
    input: BaselinePreviewInput,
  ): BaselinePreviewDTO {
    validateCourseId(courseId);
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      fail("VALIDATION_FAILED", "已看范围预览参数必须是对象", {
        field: "input",
      });
    }
    if (input.mode !== "dated" && input.mode !== "unknown_date") {
      fail("VALIDATION_FAILED", "mode 必须是 dated 或 unknown_date", {
        field: "mode",
        value: input.mode,
      });
    }
    if (typeof input.rangeText !== "string") {
      fail("VALIDATION_FAILED", "rangeText 必须是字符串", {
        field: "rangeText",
        value: input.rangeText,
      });
    }
    if (input.rangeText.length > 10_000) {
      fail("VALIDATION_FAILED", "rangeText 过长", {
        field: "rangeText",
        length: input.rangeText.length,
      });
    }

    const nowDate = now();
    const nowMs = nowDate.getTime();
    const previewDate = shanghaiToday(nowDate);
    const course = loadCourseState(driver, courseId);
    if (input.expectedVersion !== undefined) {
      const expected = validateExpectedVersion(input.expectedVersion);
      if (expected !== course.version) {
        fail("VERSION_CONFLICT", "课程已被更新，请刷新后重新预览", {
          courseId,
          expectedVersion: expected,
          actualVersion: course.version,
        });
      }
    }
    let watchedOn: string | null = null;
    if (input.mode === "dated") {
      watchedOn = normalizeWatchedOn(input.watchedOn, nowDate);
    } else if (input.watchedOn !== undefined && input.watchedOn !== null) {
      fail("VALIDATION_FAILED", "日期未知模式不能填写 watchedOn", {
        field: "watchedOn",
      });
    }

    const analysis = analyzePreview(
      driver,
      courseId,
      input.rangeText,
      input.mode,
    );
    const canApply =
      analysis.invalidInputs.length === 0 && analysis.ranges.length > 0;
    let changeId: string | null = null;
    if (canApply) {
      previews.prune(nowMs);
      changeId = previews.issue(
        {
          courseId,
          courseVersion: course.version,
          previewDate,
          mode: input.mode,
          watchedOn,
          newEpisodes: analysis.newEpisodes.map((item) => ({ ...item })),
          catalogueSignature: catalogueSignature(
            loadEpisodes(driver, courseId),
          ),
        },
        nowMs,
      );
    }
    return {
      changeId,
      courseId,
      courseVersion: course.version,
      previewDate,
      mode: input.mode,
      watchedOn,
      rangeText: input.rangeText,
      ...analysis,
      canApply,
    };
  }

  function apply(changeId: string): BaselineApplyDTO {
    if (typeof changeId !== "string" || changeId.trim() === "") {
      fail("PREVIEW_EXPIRED", "预览凭证缺失，请重新预览");
    }
    const nowDate = now();
    const nowMs = nowDate.getTime();
    const tokenExisted = previews.hasStored(changeId);
    const token = previews.get(changeId, nowMs);
    if (!token) {
      if (tokenExisted) {
        fail("PREVIEW_EXPIRED", "预览已超过 10 分钟，请重新预览");
      }
      fail("PREVIEW_EXPIRED", "预览凭证不存在、已使用或已失效");
    }
    if (shanghaiToday(nowDate) !== token.previewDate) {
      previews.delete(changeId);
      fail("PREVIEW_EXPIRED", "预览已跨日，请重新预览");
    }

    let result: BaselineApplyDTO;
    try {
      result = driver.transaction(() => {
        const course = loadCourse(driver, token.courseId);
        if (!course) {
          fail("VERSION_CONFLICT", "课程在预览后已被删除，请重新预览", {
            courseId: token.courseId,
            expectedVersion: token.courseVersion,
          });
        }
        if (Number(course.version) !== token.courseVersion) {
          fail("VERSION_CONFLICT", "课程已被更新，请刷新后重新预览", {
            courseId: token.courseId,
            expectedVersion: token.courseVersion,
            actualVersion: Number(course.version),
          });
        }
        const currentEpisodes = loadEpisodes(driver, token.courseId);
        if (
          catalogueSignature(currentEpisodes) !== token.catalogueSignature
        ) {
          fail("VERSION_CONFLICT", "课程目录已变化，请重新预览", {
            courseId: token.courseId,
            expectedVersion: token.courseVersion,
          });
        }

        const beforeVersion = Number(course.version);
        let appliedCount = 0;
        if (token.mode === "dated") {
          if (token.watchedOn === null) {
            fail("VALIDATION_FAILED", "真实观看日期不能为空");
          }
          for (const episode of token.newEpisodes) {
            const existing = driver
              .prepare(
                `SELECT w.id
                 FROM watch_records w
                 JOIN episodes e ON e.id = w.episode_id
                 WHERE w.course_id = ?
                   AND w.episode_id = ?
                   AND w.start_sec = 0
                   AND w.end_sec >= e.duration_sec
                 LIMIT 1`,
              )
              .get<{ id: string }>(
                token.courseId,
                episode.episodeId,
              );
            if (existing) continue;
            history.addManual(
              token.courseId,
              episode.episodeId,
              token.watchedOn,
            );
            appliedCount += 1;
          }
          const afterHistory = loadCourseState(driver, token.courseId);
          const historyVersionDelta =
            afterHistory.version - beforeVersion;
          if (historyVersionDelta > 1) {
            const normalized = driver
              .prepare(
                `UPDATE courses
                 SET version = ?
                 WHERE id = ? AND version = ?`,
              )
              .run(
                beforeVersion + 1,
                token.courseId,
                afterHistory.version,
              );
            if (normalized.changes !== 1) {
              fail("VERSION_CONFLICT", "课程版本已变化，请重新预览", {
                courseId: token.courseId,
              });
            }
          }
        } else {
          const upsert = driver.prepare(
            `INSERT INTO episode_baselines (episode_id, duration_sec)
             VALUES (?, ?)
             ON CONFLICT(episode_id) DO UPDATE SET
               duration_sec = excluded.duration_sec
             WHERE episode_baselines.duration_sec <> excluded.duration_sec`,
          );
          for (const episode of token.newEpisodes) {
            const result = upsert.run(
              episode.episodeId,
              episode.durationSec,
            );
            appliedCount += result.changes > 0 ? 1 : 0;
          }
          if (appliedCount > 0) {
            bumpCourseForBaseline(
              driver,
              token.courseId,
              nowDate.toISOString(),
            );
          }
        }

        const finalState = loadCourseState(driver, token.courseId);
        return {
          courseId: token.courseId,
          mode: token.mode,
          applied: appliedCount > 0,
          requestedCount: token.newEpisodes.length,
          appliedCount,
          skippedCount: token.newEpisodes.length - appliedCount,
          courseVersion: finalState.version,
          planStale: finalState.planStale,
        };
      });
    } catch (error) {
      if (isBackendError(error) && error.code === "VERSION_CONFLICT") {
        previews.delete(changeId);
      }
      throw error;
    }
    previews.delete(changeId);
    return result;
  }

  function cancel(changeId: string): boolean {
    if (typeof changeId !== "string" || changeId.trim() === "") {
      return false;
    }
    return previews.delete(changeId);
  }

  function list(courseId: string): BaselineStateDTO {
    validateCourseId(courseId);
    return loadBaselineState(driver, courseId);
  }

  function withdraw(
    courseId: string,
    episodeId: string,
    expectedVersion: number,
  ): BaselineWithdrawDTO {
    validateCourseId(courseId);
    validateEpisodeId(episodeId);
    const expected = validateExpectedVersion(expectedVersion);
    return driver.transaction(() => {
      const course = loadCourse(driver, courseId);
      if (!course) {
        fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
      }
      if (Number(course.version) !== expected) {
        fail("VERSION_CONFLICT", "课程已被更新，请刷新后重试", {
          courseId,
          expectedVersion: expected,
          actualVersion: Number(course.version),
        });
      }
      const baseline = hasBaselineTable(driver)
        ? driver
            .prepare(
              `SELECT b.episode_id, b.duration_sec
               FROM episode_baselines b
               JOIN episodes e ON e.id = b.episode_id
               WHERE b.episode_id = ? AND e.course_id = ?`,
            )
            .get<UnknownBaselineRow>(episodeId, courseId)
        : undefined;
      if (!baseline) {
        return {
          courseId,
          episodeId,
          withdrawn: false,
          courseVersion: Number(course.version),
          planStale: Number(course.plan_stale) === 1,
        };
      }
      const deleted = driver
        .prepare("DELETE FROM episode_baselines WHERE episode_id = ?")
        .run(episodeId);
      if (deleted.changes !== 1) {
        fail("VERSION_CONFLICT", "基线已变化，请刷新后重试", {
          courseId,
          episodeId,
        });
      }
      const state = bumpCourseForBaseline(
        driver,
        courseId,
        now().toISOString(),
      );
      return {
        courseId,
        episodeId,
        withdrawn: true,
        courseVersion: state.courseVersion,
        planStale: state.planStale,
      };
    });
  }

  return { preview, apply, cancel, list, withdraw };
}
