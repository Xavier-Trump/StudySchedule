import type { SqliteDriver } from "../db/driver.ts";
import { fail } from "../errors.ts";

export const COURSE_PREFERENCES_PREFIX = "course_preferences.";

export const COURSE_PREFERENCE_KEYS = Object.freeze({
  aliases: `${COURSE_PREFERENCES_PREFIX}aliases`,
  order: `${COURSE_PREFERENCES_PREFIX}order`,
  lastCourseId: `${COURSE_PREFERENCES_PREFIX}last_course_id`,
});

export type ThemeMode = "system" | "light" | "dark";

export interface CoursePreferencesService {
  theme(): ThemeMode;
  setTheme(value: ThemeMode): void;
  reminder(): { enabled: boolean; time: string };
  setReminder(enabled: boolean, time: string): void;
  setAlias(courseId: string, alias: string | null): void;
  setOrder(ids: string[]): void;
  select(courseId: string): void;
  last(): string | null;
}

interface SettingRow {
  value: string;
}

interface CourseIdentityRow {
  id: string;
  deleted_at: string | null;
}

interface CourseOrderRow {
  id: string;
}

function readSetting(driver: SqliteDriver, key: string): string | undefined {
  return driver
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get<SettingRow>(key)?.value;
}

function writeSetting(
  driver: SqliteDriver,
  key: string,
  value: unknown,
): void {
  driver
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, JSON.stringify(value));
}

function decodeSetting(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function validateCourseId(courseId: unknown): string {
  if (typeof courseId !== "string" || courseId.trim() === "") {
    fail("VALIDATION_FAILED", "courseId 必须是非空字符串", {
      field: "courseId",
      value: courseId,
    });
  }
  return courseId;
}

function loadCourseIdentity(
  driver: SqliteDriver,
  courseId: string,
): CourseIdentityRow | undefined {
  return driver
    .prepare("SELECT id, deleted_at FROM courses WHERE id = ?")
    .get<CourseIdentityRow>(courseId);
}

function requireCourse(
  driver: SqliteDriver,
  courseId: string,
  visibleOnly: boolean,
): CourseIdentityRow {
  const row = loadCourseIdentity(driver, courseId);
  if (!row || (visibleOnly && row.deleted_at !== null)) {
    fail(
      "COURSE_NOT_FOUND",
      visibleOnly ? "课程不存在或已隐藏" : "课程不存在",
      { courseId },
    );
  }
  return row;
}

function validateAlias(alias: unknown): string | null {
  if (alias === null) return null;
  if (typeof alias !== "string") {
    fail("VALIDATION_FAILED", "别名必须是字符串或 null", {
      field: "alias",
      value: alias,
    });
  }
  const trimmed = alias.trim();
  if (trimmed.length < 1 || trimmed.length > 200) {
    fail("VALIDATION_FAILED", "别名必须为 1..200 个字符", {
      field: "alias",
      length: trimmed.length,
    });
  }
  return trimmed;
}

function decodeAliases(driver: SqliteDriver): Map<string, string> {
  const decoded = decodeSetting(
    readSetting(driver, COURSE_PREFERENCE_KEYS.aliases),
  );
  const aliases = new Map<string, string>();
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    return aliases;
  }
  const entries = Object.entries(decoded);
  if (entries.length === 0) return aliases;

  const knownCourseIds = new Set(
    driver
      .prepare("SELECT id FROM courses")
      .all<{ id: string }>()
      .map((row) => row.id),
  );
  for (const [courseId, rawAlias] of entries) {
    if (!knownCourseIds.has(courseId) || typeof rawAlias !== "string") {
      continue;
    }
    const alias = rawAlias.trim();
    if (alias.length >= 1 && alias.length <= 200) {
      aliases.set(courseId, alias);
    }
  }
  return aliases;
}

/**
 * Returns the persisted local display names keyed by course ID. Callers can
 * reuse one map for a whole view instead of reloading the setting per row.
 */
export function getCourseAliases(driver: SqliteDriver): Map<string, string> {
  return decodeAliases(driver);
}

export function resolveCourseTitle(
  driver: SqliteDriver,
  courseId: string,
  originalTitle: string,
): string {
  return getCourseAliases(driver).get(courseId) ?? originalTitle;
}

function loadDefaultCourseOrder(driver: SqliteDriver): string[] {
  return driver
    .prepare("SELECT id FROM courses ORDER BY updated_at DESC, id ASC")
    .all<CourseOrderRow>()
    .map((row) => row.id);
}

function decodeStoredOrder(driver: SqliteDriver): string[] | null {
  const decoded = decodeSetting(
    readSetting(driver, COURSE_PREFERENCE_KEYS.order),
  );
  if (!Array.isArray(decoded)) return null;
  const ids: string[] = [];
  for (const value of decoded) {
    if (typeof value === "string" && value.trim() !== "") {
      ids.push(value);
    }
  }
  return ids;
}

function canonicalCourseOrder(
  stored: readonly string[] | null,
  defaultOrder: readonly string[],
): string[] {
  const existing = new Set(defaultOrder);
  const seen = new Set<string>();
  const result: string[] = [];

  for (const id of stored ?? []) {
    if (existing.has(id) && !seen.has(id)) {
      result.push(id);
      seen.add(id);
    }
  }
  for (const id of defaultOrder) {
    if (!seen.has(id)) result.push(id);
  }
  return result;
}

/**
 * Builds the effective order without writing settings. Missing or malformed
 * entries are repaired only at initialization or during an import.
 */
export function getCourseOrder(driver: SqliteDriver): string[] {
  const stored = decodeStoredOrder(driver);
  return canonicalCourseOrder(stored, loadDefaultCourseOrder(driver));
}

export function ensureCourseOrder(driver: SqliteDriver): string[] {
  const order = getCourseOrder(driver);
  if (
    readSetting(driver, COURSE_PREFERENCE_KEYS.order) !==
    JSON.stringify(order)
  ) {
    writeSetting(driver, COURSE_PREFERENCE_KEYS.order, order);
  }
  return order;
}

/**
 * Called inside an import transaction after the course row exists. The order
 * setting is read before insertion by importVideo so a first-time database
 * still appends the new course at the end instead of re-sorting everything.
 */
export function appendCourseToOrder(
  driver: SqliteDriver,
  courseId: string,
): void {
  const order = ensureCourseOrder(driver);
  if (!order.includes(courseId)) {
    order.push(courseId);
    writeSetting(driver, COURSE_PREFERENCE_KEYS.order, order);
  }
}

function validateOrder(ids: unknown): string[] {
  if (!Array.isArray(ids)) {
    fail("VALIDATION_FAILED", "课程顺序必须是课程 ID 数组", {
      field: "ids",
      value: ids,
    });
  }
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "") {
      fail("VALIDATION_FAILED", "课程顺序包含无效的课程 ID", {
        field: "ids",
        value: ids,
      });
    }
  }
  if (new Set(ids).size !== ids.length) {
    fail("VALIDATION_FAILED", "课程顺序不能包含重复的课程 ID", {
      field: "ids",
    });
  }
  return [...(ids as string[])];
}

function saveOrder(driver: SqliteDriver, ids: string[]): void {
  writeSetting(driver, COURSE_PREFERENCE_KEYS.order, ids);
}

function setOrder(driver: SqliteDriver, ids: string[]): void {
  const requested = validateOrder(ids);
  const rows = driver
    .prepare("SELECT id, deleted_at FROM courses ORDER BY id")
    .all<CourseIdentityRow>();
  const allCourseIds = new Set(rows.map((row) => row.id));
  const visibleIds = new Set(
    rows
      .filter((row) => row.deleted_at === null)
      .map((row) => row.id),
  );

  for (const id of requested) {
    if (!allCourseIds.has(id)) {
      fail("VALIDATION_FAILED", "课程顺序包含不存在的课程 ID", {
        field: "ids",
        courseId: id,
      });
    }
  }

  const currentOrder = getCourseOrder(driver);
  const containsEveryCourse = requested.length === allCourseIds.size;
  const containsEveryVisibleCourse =
    requested.length === visibleIds.size &&
    requested.every((id) => visibleIds.has(id));

  if (containsEveryCourse) {
    saveOrder(driver, requested);
    return;
  }

  if (containsEveryVisibleCourse) {
    let visibleIndex = 0;
    const reconciled = currentOrder.map((id) =>
      visibleIds.has(id) ? requested[visibleIndex++] : id,
    );
    saveOrder(driver, reconciled);
    return;
  }

  fail("VALIDATION_FAILED", "课程顺序必须覆盖全部课程或全部可见课程", {
    field: "ids",
  });
}

function setAlias(
  driver: SqliteDriver,
  courseId: string,
  alias: string | null,
): void {
  const validCourseId = validateCourseId(courseId);
  const validAlias = validateAlias(alias);
  requireCourse(driver, validCourseId, false);

  driver.transaction(() => {
    const aliases = decodeAliases(driver);
    if (validAlias === null) {
      aliases.delete(validCourseId);
    } else {
      aliases.set(validCourseId, validAlias);
    }
    const ordered = [...aliases.entries()].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    writeSetting(
      driver,
      COURSE_PREFERENCE_KEYS.aliases,
      Object.fromEntries(ordered),
    );
  });
}

function selectCourse(driver: SqliteDriver, courseId: string): void {
  const validCourseId = validateCourseId(courseId);
  requireCourse(driver, validCourseId, true);
  writeSetting(
    driver,
    COURSE_PREFERENCE_KEYS.lastCourseId,
    validCourseId,
  );
}

function lastCourse(driver: SqliteDriver): string | null {
  const decoded = decodeSetting(
    readSetting(driver, COURSE_PREFERENCE_KEYS.lastCourseId),
  );
  if (typeof decoded !== "string" || decoded.trim() === "") return null;
  const row = loadCourseIdentity(driver, decoded);
  if (!row || row.deleted_at !== null) return null;
  return decoded;
}

export function createPreferencesService(
  driver: SqliteDriver,
): CoursePreferencesService {
  ensureCourseOrder(driver);
  return {
    theme() {
      const saved = decodeSetting(readSetting(driver, "appearance.theme"));
      return saved === "light" || saved === "dark" ? saved : "system";
    },
    setTheme(value) {
      if (!["light", "dark", "system"].includes(value)) fail("VALIDATION_FAILED", "外观设置无效");
      writeSetting(driver, "appearance.theme", value);
    },
    reminder() {
      const enabled = decodeSetting(readSetting(driver, "reminder.enabled")) === true;
      const saved = decodeSetting(readSetting(driver, "reminderTime"));
      const validTime = typeof saved === "string" && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(saved);
      return {enabled: enabled && validTime, time: validTime ? saved : "20:00"};
    },
    setReminder(enabled, time) {
      if (typeof enabled !== "boolean" || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) {
        fail("VALIDATION_FAILED", "提醒时间应为 HH:mm");
      }
      driver.transaction(() => {
        writeSetting(driver, "reminderTime", time);
        writeSetting(driver, "reminder.enabled", enabled);
      });
    },
    setAlias: (courseId, alias) => setAlias(driver, courseId, alias),
    setOrder: (ids) => driver.transaction(() => setOrder(driver, ids)),
    select: (courseId) => selectCourse(driver, courseId),
    last: () => lastCourse(driver),
  };
}
