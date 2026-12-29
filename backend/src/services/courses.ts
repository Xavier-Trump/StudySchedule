import type { SqliteDriver } from "../db/driver.ts";
import { shanghaiToday } from "../dates.ts";
import { fail } from "../errors.ts";
import type {
  ActivePlanSummaryDTO,
  CourseDetailDTO,
  CourseEpisodeDTO,
  CourseRefreshApplyDTO,
  CourseRefreshChangeDTO,
  CourseRefreshCourseChangeDTO,
  CourseRefreshDiffDTO,
  CourseRefreshPreviewDTO,
  CourseSummaryDTO,
  HiddenCourseSummaryDTO,
  PlanMode,
  PlanParamsDTO,
  RestoreCourseResultDTO,
  Warning,
} from "../types.ts";
import {
  fetchVideoMetadata,
  isBvid,
  resolveVideoInputUrl,
  type FetchLike,
  type NormalizedVideoMetadata,
} from "./bilibili.ts";
import {
  createPreviewTokenStore,
  PREVIEW_TOKEN_TTL_MS,
} from "./previewTokenStore.ts";
import {
  appendCourseToOrder,
  ensureCourseOrder,
  getCourseAliases,
  getCourseOrder,
} from "./preferences.ts";
import { getSequenceGap } from "./tasks.ts";

interface CourseRow {
  id: string;
  title: string;
  source_type: string;
  source_id: string;
  source_url: string | null;
  cover_url: string | null;
  owner_name: string | null;
  version: number;
  plan_stale: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface CountRow {
  episode_count: number;
  plannable_count: number;
}

interface CourseSummaryContext {
  aliases: ReadonlyMap<string, string>;
  sortIndexes: ReadonlyMap<string, number>;
}

interface ActivePlanRow {
  id: string;
  version: number;
  mode: string;
  daily_minutes: number | null;
  daily_episodes: number | null;
  deadline: string | null;
  max_daily_minutes: number | null;
  speed_milli: number;
  note_milli: number;
  start_date: string;
  finish_date: string;
  rest_weekdays: string;
  skip_dates: string;
}

interface EpisodeRow {
  id: string;
  ordinal: number;
  video_key: string;
  title: string;
  bvid: string | null;
  page: number | null;
  duration_sec: number;
  available: number;
  excluded_from_plan: number;
}

interface DeletedCourseRow {
  deleted_at: string | null;
}

interface CourseVersionRow {
  version: number;
  deleted_at: string | null;
}

interface RefreshEpisodeRow {
  id: string;
  ordinal: number;
  video_key: string;
  title: string;
  bvid: string | null;
  page: number | null;
  cid: number | null;
  duration_sec: number;
  cover_url: string | null;
  available: number;
  excluded_from_plan: number;
}

interface ActivePlanIdRow {
  id: string;
}

interface RefreshOrderRow {
  id: string;
  page: number | null;
  ordinal: number;
}

interface RefreshRemoteEpisode {
  videoKey: string;
  title: string;
  bvid: string;
  page: number;
  cid: number;
  durationSec: number;
}

interface StoredRefreshPreview {
  courseId: string;
  baseVersion: number;
  sourceId: string;
  previewDate: string;
  diff: CourseRefreshDiffDTO;
  requiresReschedule: boolean;
  warnings: Warning[];
  remote: {
    title: string;
    ownerName: string;
    coverUrl: string;
    episodes: RefreshRemoteEpisode[];
  };
}

export interface CoursesService {
  list(): CourseSummaryDTO[];
  listHidden(): HiddenCourseSummaryDTO[];
  get(courseId: string): CourseDetailDTO | null;
  importVideo(
    input: ImportVideoInput,
    fetchImpl: FetchLike,
    timeoutMs: number,
  ): Promise<CourseDetailDTO>;
  remove(
    courseId: string,
    expectedVersion: number,
  ): { deleted: true };
  restore(
    courseId: string,
    expectedVersion: number,
  ): RestoreCourseResultDTO;
  refreshPreview(
    courseId: string,
    expectedVersion: number,
    fetchImpl: FetchLike,
    timeoutMs: number,
  ): Promise<CourseRefreshPreviewDTO>;
  refreshApply(
    changeId: string,
    expectedVersion: number,
  ): CourseRefreshApplyDTO;
}

export interface ImportVideoInput {
  url: string;
  title?: string;
}

function loadCourseRow(
  driver: SqliteDriver,
  courseId: string,
): CourseRow | undefined {
  return driver
    .prepare(
      `SELECT
         id,title,source_type,source_id,source_url,cover_url,owner_name,
         version,plan_stale,created_at,updated_at,deleted_at
       FROM courses
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .get<CourseRow>(courseId);
}

function rejectIfCourseWasDeleted(
  driver: SqliteDriver,
  courseId: string,
): void {
  const row = driver
    .prepare("SELECT deleted_at FROM courses WHERE id = ?")
    .get<DeletedCourseRow>(courseId);
  if (row && row.deleted_at !== null) {
    fail("COURSE_NOT_FOUND", "该课程已隐藏，请前往课程库恢复", {
      courseId,
    });
  }
}

function loadCounts(driver: SqliteDriver, courseId: string): CountRow {
  const row = driver
    .prepare(
      `SELECT
         COUNT(*) AS episode_count,
         COALESCE(SUM(
           CASE
             WHEN available = 1
              AND duration_sec > 0
              AND excluded_from_plan = 0
             THEN 1 ELSE 0
           END
         ), 0) AS plannable_count
       FROM episodes
       WHERE course_id = ?`,
    )
    .get<CountRow>(courseId);
  return {
    episode_count: Number(row?.episode_count ?? 0),
    plannable_count: Number(row?.plannable_count ?? 0),
  };
}

function loadActivePlan(
  driver: SqliteDriver,
  courseId: string,
): ActivePlanSummaryDTO | null {
  const row = driver
    .prepare(
      `SELECT
         p.id,
         p.version,
         p.mode,
         p.daily_minutes,
         p.daily_episodes,
         p.deadline,
         p.max_daily_minutes,
         p.speed_milli,
         p.note_milli,
         p.start_date,
         p.rest_weekdays,
         p.skip_dates,
         COALESCE(MAX(t.scheduled_date), p.start_date) AS finish_date
       FROM plans p
       LEFT JOIN tasks t ON t.plan_id = p.id
       WHERE p.course_id = ? AND p.status = 'active'
       GROUP BY
         p.id, p.version, p.mode, p.daily_minutes, p.daily_episodes,
         p.deadline, p.max_daily_minutes, p.speed_milli, p.note_milli,
         p.start_date,
         p.rest_weekdays, p.skip_dates
       LIMIT 1`,
    )
    .get<ActivePlanRow>(courseId);
  if (!row) return null;
  const dailyMinutes =
    row.daily_minutes === null ? null : Number(row.daily_minutes);
  const dailyEpisodes =
    row.daily_episodes === null ? null : Number(row.daily_episodes);
  const maxDailyMinutes =
    row.max_daily_minutes === null ? null : Number(row.max_daily_minutes);
  const speed = Number(row.speed_milli) / 1000;
  const noteFactor = Number(row.note_milli) / 1000;
  const restWeekdays = parseSafeNumberArray(row.rest_weekdays);
  const skipDates = parseSafeStringArray(row.skip_dates);
  const params: PlanParamsDTO = {
    mode: row.mode as PlanMode,
    dailyMinutes,
    dailyEpisodes,
    deadline: row.deadline,
    maxDailyMinutes,
    speed,
    noteFactor,
    startDate: row.start_date,
    restWeekdays: [...restWeekdays],
    skipDates: [...skipDates],
  };
  return {
    id: row.id,
    version: Number(row.version),
    mode: row.mode as PlanMode,
    dailyMinutes,
    dailyEpisodes,
    deadline: row.deadline,
    maxDailyMinutes,
    speed,
    noteFactor,
    startDate: row.start_date,
    finishDate: row.finish_date,
    restWeekdays,
    skipDates,
    params,
  };
}

function parseSafeNumberArray(raw: string): number[] {
  try {
    const decoded: unknown = JSON.parse(raw);
    return Array.isArray(decoded)
      ? decoded.filter(
          (item): item is number =>
            typeof item === "number" && Number.isInteger(item),
        )
      : [];
  } catch {
    return [];
  }
}

function parseSafeStringArray(raw: string): string[] {
  try {
    const decoded: unknown = JSON.parse(raw);
    return Array.isArray(decoded)
      ? decoded.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function loadCourseSummaryContext(
  driver: SqliteDriver,
): CourseSummaryContext {
  const order = getCourseOrder(driver);
  return {
    aliases: getCourseAliases(driver),
    sortIndexes: new Map(
      order.map((courseId, index) => [courseId, index]),
    ),
  };
}

function courseSummary(
  driver: SqliteDriver,
  row: CourseRow,
  context: CourseSummaryContext,
): CourseSummaryDTO {
  const counts = loadCounts(driver, row.id);
  const alias = context.aliases.get(row.id);
  const summary: CourseSummaryDTO = {
    id: row.id,
    title: alias ?? row.title,
    sourceType: row.source_type,
    sourceUrl: row.source_url,
    ownerName: row.owner_name,
    coverUrl: row.cover_url,
    episodeCount: counts.episode_count,
    plannableCount: counts.plannable_count,
    version: Number(row.version),
    planStale: Number(row.plan_stale) === 1,
    activePlan: loadActivePlan(driver, row.id),
    sortIndex: context.sortIndexes.get(row.id) ?? 0,
  };
  if (alias !== undefined) summary.originalTitle = row.title;
  return summary;
}

function loadEpisodes(
  driver: SqliteDriver,
  courseId: string,
): CourseEpisodeDTO[] {
  return driver
    .prepare(
      `SELECT
         id,ordinal,video_key,title,bvid,page,duration_sec,
         available,excluded_from_plan
       FROM episodes
       WHERE course_id = ?
       ORDER BY ordinal, id`,
    )
    .all<EpisodeRow>(courseId)
    .map((row) => ({
      id: row.id,
      ordinal: Number(row.ordinal),
      videoKey: row.video_key,
      title: row.title,
      bvid: row.bvid,
      page: row.page === null ? null : Number(row.page),
      durationSec: Number(row.duration_sec),
      available: Number(row.available) === 1,
      excludedFromPlan: Number(row.excluded_from_plan) === 1,
    }));
}

export function getCourse(
  driver: SqliteDriver,
  courseId: string,
): CourseDetailDTO | null {
  const row = loadCourseRow(driver, courseId);
  if (!row) return null;
  return {
    ...courseSummary(driver, row, loadCourseSummaryContext(driver)),
    episodes: loadEpisodes(driver, courseId),
    sequenceGap: getSequenceGap(driver, courseId),
  };
}

export function listCourses(driver: SqliteDriver): CourseSummaryDTO[] {
  const rows = driver
    .prepare(
      `SELECT
         id,title,source_type,source_id,source_url,cover_url,owner_name,
         version,plan_stale,created_at,updated_at,deleted_at
       FROM courses
       WHERE deleted_at IS NULL
       ORDER BY updated_at DESC, id ASC`,
    )
    .all<CourseRow>();
  const context = loadCourseSummaryContext(driver);
  return rows
    .map((row) => courseSummary(driver, row, context))
    .sort(
      (left, right) =>
        (left.sortIndex ?? 0) - (right.sortIndex ?? 0),
    );
}

export function listHiddenCourses(
  driver: SqliteDriver,
): HiddenCourseSummaryDTO[] {
  const rows = driver
    .prepare(
      `SELECT
         id,title,source_type,source_id,source_url,cover_url,owner_name,
         version,plan_stale,created_at,updated_at,deleted_at
       FROM courses
       WHERE deleted_at IS NOT NULL
       ORDER BY deleted_at DESC, id ASC`,
    )
    .all<CourseRow>();
  const context = loadCourseSummaryContext(driver);
  return rows
    .map((row) => {
      if (row.deleted_at === null) {
        fail("COURSE_NOT_FOUND", "隐藏课程数据不一致", { courseId: row.id });
      }
      return {
        ...courseSummary(driver, row, context),
        hiddenAt: row.deleted_at,
      };
    });
}

function validateRequestedTitle(title: unknown): string | undefined {
  if (title === undefined) return undefined;
  if (typeof title !== "string") {
    fail("VALIDATION_FAILED", "课程标题必须是字符串", {
      field: "title",
      value: title,
    });
  }
  const trimmed = title.trim();
  if (trimmed.length < 1 || trimmed.length > 200) {
    fail("VALIDATION_FAILED", "课程标题必须为 1..200 个字符", {
      field: "title",
      length: trimmed.length,
    });
  }
  return trimmed;
}

function validateInput(input: ImportVideoInput): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("VALIDATION_FAILED", "课程导入参数必须是对象");
  }
  if (typeof input.url !== "string" || input.url.trim() === "") {
    fail("INVALID_SOURCE_URL", "视频链接不能为空", { field: "url" });
  }
}

function insertVideoCourse(
  driver: SqliteDriver,
  courseId: string,
  bvid: string,
  canonicalUrl: string,
  title: string,
  metadata: NormalizedVideoMetadata,
  timestamp: string,
): CourseDetailDTO {
  ensureCourseOrder(driver);
  driver
    .prepare(
      `INSERT INTO courses
        (id,title,source_type,source_id,source_url,cover_url,owner_name,
         version,plan_stale,created_at,updated_at,deleted_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      courseId,
      title,
      "video",
      bvid,
      canonicalUrl,
      metadata.coverUrl,
      metadata.ownerName,
      1,
      0,
      timestamp,
      timestamp,
      null,
    );

  const insertEpisode = driver.prepare(
    `INSERT INTO episodes
      (id,course_id,video_key,ordinal,title,bvid,cid,page,duration_sec,
       cover_url,available,excluded_from_plan,exclude_reason,
       first_seen_at,last_seen_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  for (const episode of metadata.episodes) {
    insertEpisode.run(
      `ep_${bvid}_${episode.page}`,
      courseId,
      episode.videoKey,
      episode.index,
      episode.title,
      bvid,
      episode.cid,
      episode.page,
      episode.durationSec,
      metadata.coverUrl,
      episode.durationSec > 0 ? 1 : 0,
      0,
      null,
      timestamp,
      timestamp,
    );
  }

  appendCourseToOrder(driver, courseId);
  const created = getCourse(driver, courseId);
  if (!created) {
    fail("COURSE_NOT_FOUND", "课程写入后无法读取", { courseId });
  }
  return created;
}

export async function importVideo(
  driver: SqliteDriver,
  input: ImportVideoInput,
  fetchImpl: FetchLike,
  timeoutMs: number,
  now: () => Date,
): Promise<CourseDetailDTO> {
  validateInput(input);
  const requestedTitle = validateRequestedTitle(input.title);
  const resolved = await resolveVideoInputUrl(
    input.url,
    fetchImpl,
    timeoutMs,
  );
  const courseId = `c_video_${resolved.bvid}`;

  const existing = getCourse(driver, courseId);
  if (existing) return { ...existing, alreadyImported: true };
  rejectIfCourseWasDeleted(driver, courseId);

  const metadata = await fetchVideoMetadata(
    resolved.bvid,
    fetchImpl,
    timeoutMs,
  );
  const title = requestedTitle ?? metadata.title;
  if (title.length < 1 || title.length > 200) {
    fail("VALIDATION_FAILED", "课程标题必须为 1..200 个字符", {
      field: "title",
      length: title.length,
    });
  }
  const timestamp = now().toISOString();

  return driver.transaction(() => {
    const alreadyImported = getCourse(driver, courseId);
    if (alreadyImported) {
      return { ...alreadyImported, alreadyImported: true };
    }
    rejectIfCourseWasDeleted(driver, courseId);
    const created = insertVideoCourse(
      driver,
      courseId,
      resolved.bvid,
      resolved.canonicalUrl,
      title,
      metadata,
      timestamp,
    );
    return { ...created, alreadyImported: false };
  });
}

function validateCourseIdInput(courseId: unknown): asserts courseId is string {
  if (typeof courseId !== "string" || courseId.trim() === "") {
    fail("VALIDATION_FAILED", "courseId 必须是非空字符串", {
      field: "courseId",
      value: courseId,
    });
  }
}

function validateExpectedVersionInput(
  expectedVersion: unknown,
): asserts expectedVersion is number {
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    fail("VALIDATION_FAILED", "expectedVersion 必须是 >= 1 的整数", {
      field: "expectedVersion",
      value: expectedVersion,
    });
  }
}

function validateChangeIdInput(changeId: unknown): asserts changeId is string {
  if (typeof changeId !== "string" || changeId.trim() === "") {
    fail("PREVIEW_EXPIRED", "预览凭证缺失，请重新预览");
  }
}

function ensureOneChange(
  changes: number,
  message: string,
  details: Record<string, unknown>,
): void {
  if (changes !== 1) {
    fail("VERSION_CONFLICT", message, details);
  }
}

function loadRefreshEpisodes(
  driver: SqliteDriver,
  courseId: string,
): RefreshEpisodeRow[] {
  return driver
    .prepare(
      `SELECT
         id,ordinal,video_key,title,bvid,page,cid,duration_sec,
         cover_url,available,excluded_from_plan
       FROM episodes
       WHERE course_id = ?
       ORDER BY ordinal, id`,
    )
    .all<RefreshEpisodeRow>(courseId);
}

function courseHasActivePlan(
  driver: SqliteDriver,
  courseId: string,
): boolean {
  return (
    driver
      .prepare(
        `SELECT id FROM plans
         WHERE course_id = ? AND status = 'active'
         LIMIT 1`,
      )
      .get<ActivePlanIdRow>(courseId) !== undefined
  );
}

function refreshChange(
  episodeId: string | null,
  videoKey: string,
  title: string,
  oldDurationSec: number | null,
  newDurationSec: number | null,
): CourseRefreshChangeDTO {
  return {
    episodeId,
    videoKey,
    title,
    oldDurationSec,
    newDurationSec,
  };
}

function buildRefreshDiff(
  localCourse: CourseRow,
  localEpisodes: RefreshEpisodeRow[],
  metadata: NormalizedVideoMetadata,
): CourseRefreshDiffDTO {
  const remoteByKey = new Map(
    metadata.episodes.map((episode) => [episode.videoKey, episode]),
  );
  const localByKey = new Map(
    localEpisodes.map((episode) => [episode.video_key, episode]),
  );

  const titleChanged = localCourse.title !== metadata.title;
  const ownerChanged =
    (localCourse.owner_name ?? "") !== metadata.ownerName;
  const coverChanged =
    localCourse.cover_url !== metadata.coverUrl;
  const courseMetadata: CourseRefreshCourseChangeDTO | null =
    titleChanged || ownerChanged || coverChanged
      ? {
          titleChanged,
          ownerChanged,
          coverChanged,
          oldTitle: localCourse.title,
          newTitle: metadata.title,
          oldOwnerName: localCourse.owner_name,
          newOwnerName: metadata.ownerName,
          oldCoverUrl: localCourse.cover_url,
          newCoverUrl: metadata.coverUrl,
        }
      : null;

  const diff: CourseRefreshDiffDTO = {
    added: [],
    readded: [],
    removed: [],
    durationChanged: [],
    metadataChanged: [],
    courseMetadata,
  };

  for (const remote of metadata.episodes) {
    const local = localByKey.get(remote.videoKey);
    if (!local) {
      diff.added.push(
        refreshChange(
          null,
          remote.videoKey,
          remote.title,
          null,
          remote.durationSec,
        ),
      );
      continue;
    }

    const localDuration = Number(local.duration_sec);
    if (Number(local.available) === 0 && remote.durationSec > 0) {
      diff.readded.push(
        refreshChange(
          local.id,
          remote.videoKey,
          remote.title,
          localDuration,
          remote.durationSec,
        ),
      );
      continue;
    }

    if (localDuration !== remote.durationSec) {
      diff.durationChanged.push(
        refreshChange(
          local.id,
          remote.videoKey,
          remote.title,
          localDuration,
          remote.durationSec,
        ),
      );
    }
    if (local.title !== remote.title) {
      diff.metadataChanged.push(
        refreshChange(
          local.id,
          remote.videoKey,
          remote.title,
          localDuration,
          remote.durationSec,
        ),
      );
    }
  }

  for (const local of localEpisodes) {
    if (
      remoteByKey.has(local.video_key) ||
      Number(local.available) === 0
    ) {
      continue;
    }
    diff.removed.push(
      refreshChange(
        local.id,
        local.video_key,
        local.title,
        Number(local.duration_sec),
        null,
      ),
    );
  }

  return diff;
}

function refreshRequiresReschedule(diff: CourseRefreshDiffDTO): boolean {
  return (
    diff.added.length > 0 ||
    diff.readded.length > 0 ||
    diff.removed.length > 0 ||
    diff.durationChanged.length > 0
  );
}

function buildRefreshWarnings(
  courseId: string,
  metadataWarnings: Warning[],
  diff: CourseRefreshDiffDTO,
  hasActivePlan: boolean,
): Warning[] {
  const warnings: Warning[] = [...metadataWarnings];
  if (!refreshRequiresReschedule(diff) || !hasActivePlan) {
    return warnings;
  }
  warnings.push({
    code: "PLAN_STALE",
    message: "课程分集有更新，当前计划可能过期",
    details: {
      courseId,
      added: diff.added.length,
      readded: diff.readded.length,
      removed: diff.removed.length,
      durationChanged: diff.durationChanged.length,
    },
  });
  if (diff.added.length > 0) {
    warnings.push({
      code: "NEW_EPISODES_UNSCHEDULED",
      message: "新增分集尚未排入当前计划，请重新预览计划",
      details: { courseId, addedCount: diff.added.length },
    });
  }
  return warnings;
}

function insertRefreshEpisodes(
  driver: SqliteDriver,
  token: StoredRefreshPreview,
  localEpisodes: RefreshEpisodeRow[],
  timestamp: string,
): void {
  if (token.diff.added.length === 0) return;
  const remoteByKey = new Map(
    token.remote.episodes.map((episode) => [
      episode.videoKey,
      episode,
    ]),
  );
  let nextOrdinal =
    localEpisodes.reduce(
      (maximum, episode) => Math.max(maximum, Number(episode.ordinal)),
      0,
    ) + 1;
  const insert = driver.prepare(
    `INSERT INTO episodes
      (id,course_id,video_key,ordinal,title,bvid,cid,page,duration_sec,
       cover_url,available,excluded_from_plan,exclude_reason,
       first_seen_at,last_seen_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );

  for (const change of token.diff.added) {
    const remote = remoteByKey.get(change.videoKey);
    if (!remote) {
      fail("COVERAGE_MISMATCH", "刷新预览缺少新增分集元数据", {
        courseId: token.courseId,
        videoKey: change.videoKey,
      });
    }
    const episodeId = `ep_${remote.bvid}_${remote.page}`;
    const existing = driver
      .prepare("SELECT id FROM episodes WHERE id = ?")
      .get<{ id: string }>(episodeId);
    if (existing) {
      fail("VERSION_CONFLICT", "新增分集 ID 已存在，请重新预览", {
        courseId: token.courseId,
        episodeId,
      });
    }

    const result = insert.run(
      episodeId,
      token.courseId,
      remote.videoKey,
      nextOrdinal,
      remote.title,
      remote.bvid,
      remote.cid,
      remote.page,
      remote.durationSec,
      token.remote.coverUrl,
      remote.durationSec > 0 ? 1 : 0,
      0,
      null,
      timestamp,
      timestamp,
    );
    if (result.changes !== 1) {
      fail("VERSION_CONFLICT", "新增分集写入失败，请重新预览", {
        courseId: token.courseId,
        episodeId,
      });
    }
    nextOrdinal += 1;
  }
}

function reindexVideoEpisodes(
  driver: SqliteDriver,
  courseId: string,
): void {
  const rows = driver
    .prepare(
      `SELECT id,page,ordinal
       FROM episodes
       WHERE course_id = ?
       ORDER BY ordinal, id`,
    )
    .all<RefreshOrderRow>(courseId);
  if (rows.length === 0) return;

  const pages = rows.map((row) =>
    row.page === null ? null : Number(row.page),
  );
  const usePageOrder =
    pages.every(
      (page) =>
        page !== null &&
        Number.isInteger(page) &&
        page > 0,
    ) &&
    new Set(pages).size === pages.length;

  driver
    .prepare(
      "UPDATE episodes SET ordinal = ordinal + 1000000 WHERE course_id = ?",
    )
    .run(courseId);
  const update = driver.prepare(
    "UPDATE episodes SET ordinal = ? WHERE id = ? AND course_id = ?",
  );
  rows.forEach((row, index) => {
    const ordinal = usePageOrder ? Number(pages[index]) : index + 1;
    update.run(ordinal, row.id, courseId);
  });
}

function applyRefreshTransaction(
  driver: SqliteDriver,
  token: StoredRefreshPreview,
  timestamp: string,
): CourseRefreshApplyDTO {
  const localEpisodes = loadRefreshEpisodes(driver, token.courseId);
  const remoteByKey = new Map(
    token.remote.episodes.map((episode) => [
      episode.videoKey,
      episode,
    ]),
  );
  const updatePresent = driver.prepare(
    `UPDATE episodes
     SET title = ?,
         duration_sec = ?,
         cover_url = ?,
         available = ?,
         last_seen_at = ?
     WHERE id = ? AND course_id = ?`,
  );
  const markRemoved = driver.prepare(
    `UPDATE episodes
     SET available = 0
     WHERE id = ? AND course_id = ?`,
  );

  for (const local of localEpisodes) {
    const remote = remoteByKey.get(local.video_key);
    if (remote) {
      updatePresent.run(
        remote.title,
        remote.durationSec,
        token.remote.coverUrl,
        remote.durationSec > 0 ? 1 : 0,
        timestamp,
        local.id,
        token.courseId,
      );
    } else {
      markRemoved.run(local.id, token.courseId);
    }
  }

  insertRefreshEpisodes(driver, token, localEpisodes, timestamp);
  if (
    token.diff.added.length > 0 ||
    token.diff.removed.length > 0
  ) {
    reindexVideoEpisodes(driver, token.courseId);
  }

  const structural = token.requiresReschedule;
  const updated = driver
    .prepare(
      `UPDATE courses
       SET title = ?,
           cover_url = ?,
           owner_name = ?,
           version = version + 1,
           updated_at = ?,
           plan_stale = CASE
             WHEN EXISTS (
               SELECT 1
               FROM plans
               WHERE plans.course_id = courses.id
                 AND plans.status = 'active'
             ) AND ? = 1
             THEN 1
             ELSE plan_stale
           END
       WHERE id = ? AND version = ? AND deleted_at IS NULL`,
    )
    .run(
      token.remote.title,
      token.remote.coverUrl,
      token.remote.ownerName,
      timestamp,
      structural ? 1 : 0,
      token.courseId,
      token.baseVersion,
    );
  ensureOneChange(updated.changes, "课程已被更新，请重新预览", {
    courseId: token.courseId,
    expectedVersion: token.baseVersion,
  });

  const row = driver
    .prepare("SELECT version,plan_stale FROM courses WHERE id = ?")
    .get<{ version: number; plan_stale: number }>(token.courseId);
  if (!row) {
    fail("COURSE_NOT_FOUND", "课程不存在或已删除", {
      courseId: token.courseId,
    });
  }
  return {
    courseId: token.courseId,
    applied: token.diff,
    courseVersion: Number(row.version),
    planStale: Number(row.plan_stale) === 1,
    requiresReschedule: structural,
    warnings: token.warnings,
  };
}

export function removeCourse(
  driver: SqliteDriver,
  courseId: string,
  expectedVersion: number,
  now: () => Date = () => new Date(),
): { deleted: true } {
  validateCourseIdInput(courseId);
  validateExpectedVersionInput(expectedVersion);
  return driver.transaction(() => {
    const row = driver
      .prepare(
        "SELECT version,deleted_at FROM courses WHERE id = ?",
      )
      .get<CourseVersionRow>(courseId);
    if (!row || row.deleted_at !== null) {
      fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
    }
    if (Number(row.version) !== expectedVersion) {
      fail("VERSION_CONFLICT", "课程已被更新，请刷新后重试", {
        courseId,
        expectedVersion,
        actualVersion: Number(row.version),
      });
    }

    const timestamp = now().toISOString();
    const deleted = driver
      .prepare(
        `UPDATE courses
         SET deleted_at = ?,
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND version = ? AND deleted_at IS NULL`,
      )
      .run(timestamp, timestamp, courseId, expectedVersion);
    ensureOneChange(deleted.changes, "课程已被更新，请刷新后重试", {
      courseId,
      expectedVersion,
    });
    return { deleted: true as const };
  });
}

export function restoreCourse(
  driver: SqliteDriver,
  courseId: string,
  expectedVersion: number,
  now: () => Date = () => new Date(),
): RestoreCourseResultDTO {
  validateCourseIdInput(courseId);
  validateExpectedVersionInput(expectedVersion);
  return driver.transaction(() => {
    const row = driver
      .prepare(
        "SELECT version,deleted_at FROM courses WHERE id = ?",
      )
      .get<CourseVersionRow>(courseId);
    if (!row || row.deleted_at === null) {
      fail("COURSE_NOT_FOUND", "课程不存在或未隐藏", { courseId });
    }
    if (Number(row.version) !== expectedVersion) {
      fail("VERSION_CONFLICT", "课程已被更新，请刷新后重试", {
        courseId,
        expectedVersion,
        actualVersion: Number(row.version),
      });
    }

    const timestamp = now().toISOString();
    const restored = driver
      .prepare(
        `UPDATE courses
         SET deleted_at = NULL,
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND version = ? AND deleted_at IS NOT NULL`,
      )
      .run(timestamp, courseId, expectedVersion);
    ensureOneChange(restored.changes, "课程已被更新，请刷新后重试", {
      courseId,
      expectedVersion,
    });

    const course = getCourse(driver, courseId);
    if (!course) {
      fail("COURSE_NOT_FOUND", "课程恢复后无法读取", { courseId });
    }
    return { restored: true as const, course };
  });
}

export function createCoursesService(
  driver: SqliteDriver,
  now: () => Date,
): CoursesService {
  const previews = createPreviewTokenStore<StoredRefreshPreview>({
    prefix: "chg_refresh_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });

  async function refreshPreview(
    courseId: string,
    expectedVersion: number,
    fetchImpl: FetchLike,
    timeoutMs: number,
  ): Promise<CourseRefreshPreviewDTO> {
    validateCourseIdInput(courseId);
    validateExpectedVersionInput(expectedVersion);
    const nowDate = now();
    const nowMs = nowDate.getTime();
    const row = loadCourseRow(driver, courseId);
    if (!row) {
      fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
    }
    if (row.source_type !== "video" || !isBvid(row.source_id)) {
      fail("UNSUPPORTED_SOURCE", "只有 B 站视频课程支持刷新", {
        courseId,
        sourceType: row.source_type,
      });
    }
    if (Number(row.version) !== expectedVersion) {
      fail("VERSION_CONFLICT", "课程已被更新，请刷新后重试", {
        courseId,
        expectedVersion,
        actualVersion: Number(row.version),
      });
    }

    const localEpisodes = loadRefreshEpisodes(driver, courseId);
    const hasActivePlan = courseHasActivePlan(driver, courseId);
    const metadata = await fetchVideoMetadata(
      row.source_id,
      fetchImpl,
      timeoutMs,
    );
    const diff = buildRefreshDiff(row, localEpisodes, metadata);
    const requiresReschedule = refreshRequiresReschedule(diff);
    const warnings = buildRefreshWarnings(
      courseId,
      metadata.warnings,
      diff,
      hasActivePlan,
    );

    previews.prune(nowMs);
    const changeId = previews.issue(
      {
        courseId,
        baseVersion: expectedVersion,
        sourceId: row.source_id,
        previewDate: shanghaiToday(nowDate),
        diff,
        requiresReschedule,
        warnings,
        remote: {
          title: metadata.title,
          ownerName: metadata.ownerName,
          coverUrl: metadata.coverUrl,
          episodes: metadata.episodes.map((episode) => ({
            videoKey: episode.videoKey,
            title: episode.title,
            bvid: episode.bvid,
            page: episode.page,
            cid: episode.cid,
            durationSec: episode.durationSec,
          })),
        },
      },
      nowMs,
    );

    return {
      changeId,
      courseId,
      baseVersion: expectedVersion,
      courseTitle: metadata.title,
      diff,
      requiresReschedule,
      warnings,
    };
  }

  function refreshApply(
    changeId: string,
    expectedVersion: number,
  ): CourseRefreshApplyDTO {
    validateChangeIdInput(changeId);
    validateExpectedVersionInput(expectedVersion);
    const nowDate = now();
    const nowMs = nowDate.getTime();
    const tokenExisted = previews.hasStored(changeId);
    const token = previews.consume(changeId, nowMs);
    if (!token) {
      if (tokenExisted) {
        fail("PREVIEW_EXPIRED", "预览已超过 10 分钟，请重新预览");
      }
      fail("PREVIEW_EXPIRED", "预览凭证不存在、已使用或已失效");
    }
    if (shanghaiToday(nowDate) !== token.previewDate) {
      fail("PREVIEW_EXPIRED", "预览已跨日，请重新预览");
    }

    return driver.transaction(() => {
      const row = loadCourseRow(driver, token.courseId);
      if (!row) {
        fail("VERSION_CONFLICT", "课程在预览后已被删除，请重新预览", {
          courseId: token.courseId,
          expectedVersion: token.baseVersion,
        });
      }
      if (
        Number(row.version) !== expectedVersion ||
        expectedVersion !== token.baseVersion ||
        row.source_id !== token.sourceId
      ) {
        fail("VERSION_CONFLICT", "课程已被更新，请重新预览", {
          courseId: token.courseId,
          expectedVersion,
          actualVersion: Number(row.version),
        });
      }
      if (row.source_type !== "video" || !isBvid(row.source_id)) {
        fail("UNSUPPORTED_SOURCE", "只有 B 站视频课程支持刷新", {
          courseId: token.courseId,
          sourceType: row.source_type,
        });
      }
      return applyRefreshTransaction(
        driver,
        token,
        nowDate.toISOString(),
      );
    });
  }

  return {
    list: () => listCourses(driver),
    listHidden: () => listHiddenCourses(driver),
    get: (courseId) => getCourse(driver, courseId),
    importVideo: (input, fetchImpl, timeoutMs) =>
      importVideo(driver, input, fetchImpl, timeoutMs, now),
    remove: (courseId, expectedVersion) =>
      removeCourse(driver, courseId, expectedVersion, now),
    restore: (courseId, expectedVersion) =>
      restoreCourse(driver, courseId, expectedVersion, now),
    refreshPreview: (courseId, expectedVersion, fetchImpl, timeoutMs) =>
      refreshPreview(courseId, expectedVersion, fetchImpl, timeoutMs),
    refreshApply: (changeId, expectedVersion) =>
      refreshApply(changeId, expectedVersion),
  };
}
