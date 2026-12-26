import { DEFAULT_LONG_EPISODE_MINUTES } from "../../../planner-core/src/numeric.ts";
import type { SqliteDriver } from "../db/driver.ts";
import { fail } from "../errors.ts";

export interface Settings {
  defaultSpeed: number;
  defaultNoteFactor: number;
  defaultDailyMinutes: number;
  defaultDailyEpisodes: number;
  defaultRestWeekdays: number[];
  globalDailyMinutesWarning: number | null;
  longEpisodeMinutes: number;
  reminderTime: string;
}

export type SettingsPatch = Partial<Settings>;

export type DefaultSettings = Readonly<
  Omit<Settings, "defaultRestWeekdays">
> & {
  readonly defaultRestWeekdays: readonly number[];
};

export const DEFAULT_SETTINGS: DefaultSettings = Object.freeze({
  defaultSpeed: 1,
  defaultNoteFactor: 1,
  defaultDailyMinutes: 90,
  defaultDailyEpisodes: 2,
  defaultRestWeekdays: Object.freeze([7]),
  globalDailyMinutesWarning: 480,
  longEpisodeMinutes: DEFAULT_LONG_EPISODE_MINUTES,
  reminderTime: "20:00",
});

const SETTINGS_KEYS = new Set<keyof Settings>([
  "defaultSpeed",
  "defaultNoteFactor",
  "defaultDailyMinutes",
  "defaultDailyEpisodes",
  "defaultRestWeekdays",
  "globalDailyMinutesWarning",
  "longEpisodeMinutes",
  "reminderTime",
]);

interface SettingRow {
  key: string;
  value: string;
}

function hasAtMostThreeDecimals(value: number): boolean {
  return Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6;
}

function settingError(
  field: keyof Settings,
  value: unknown,
  reason: string,
): never {
  fail("VALIDATION_FAILED", `设置项 ${field} 非法: ${reason}`, {
    field,
    value,
  });
}

function validateSetting<K extends keyof Settings>(
  field: K,
  value: unknown,
): Settings[K] {
  switch (field) {
    case "defaultSpeed":
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0.5 ||
        value > 3 ||
        !hasAtMostThreeDecimals(value)
      ) {
        settingError(field, value, "必须是 0.5..3.0 且最多 3 位小数的数字");
      }
      return value as Settings[K];
    case "defaultNoteFactor":
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 1 ||
        value > 3 ||
        !hasAtMostThreeDecimals(value)
      ) {
        settingError(field, value, "必须是 1.0..3.0 且最多 3 位小数的数字");
      }
      return value as Settings[K];
    case "defaultDailyMinutes":
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > 1440
      ) {
        settingError(field, value, "必须是 1..1440 的整数");
      }
      return value as Settings[K];
    case "defaultDailyEpisodes":
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > 50
      ) {
        settingError(field, value, "必须是 1..50 的整数");
      }
      return value as Settings[K];
    case "defaultRestWeekdays": {
      if (!Array.isArray(value)) {
        settingError(field, value, "必须是 1..7 的整数数组");
      }
      const days = value as unknown[];
      if (
        days.some(
          (day) =>
            typeof day !== "number" ||
            !Number.isInteger(day) ||
            day < 1 ||
            day > 7,
        ) ||
        new Set(days).size !== days.length
      ) {
        settingError(field, value, "必须是 1..7 的无重复整数数组");
      }
      return [...(days as number[])] as Settings[K];
    }
    case "globalDailyMinutesWarning":
      if (
        value !== null &&
        (typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 60 ||
          value > 1440)
      ) {
        settingError(field, value, "必须是 60..1440 的整数或 null");
      }
      return value as Settings[K];
    case "longEpisodeMinutes":
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > 1440
      ) {
        settingError(field, value, "必须是 1..1440 的整数");
      }
      return value as Settings[K];
    case "reminderTime":
      if (
        typeof value !== "string" ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)
      ) {
        settingError(field, value, "必须是 HH:mm");
      }
      return value as Settings[K];
    default:
      settingError(field, value, "未知设置项");
  }
}

function decodeStoredValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function defaultSettings(): Settings {
  return {
    ...DEFAULT_SETTINGS,
    defaultRestWeekdays: [...DEFAULT_SETTINGS.defaultRestWeekdays],
  };
}

export function getSettings(driver: SqliteDriver): Settings {
  const settings = defaultSettings();
  const rows = driver
    .prepare("SELECT key, value FROM settings")
    .all<SettingRow>();

  for (const row of rows) {
    if (!SETTINGS_KEYS.has(row.key as keyof Settings)) continue;
    const field = row.key as keyof Settings;
    const decoded = decodeStoredValue(row.value);
    try {
      (settings as unknown as Record<string, unknown>)[field] = validateSetting(
        field,
        decoded,
      );
    } catch {
      // Invalid imported state must not make the whole today screen unreadable.
      // The safe default remains in place and PATCH repairs the row.
    }
  }

  return settings;
}

export function updateSettings(
  driver: SqliteDriver,
  patch: SettingsPatch,
): Settings {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    fail("VALIDATION_FAILED", "设置更新必须是对象", {
      field: "settings",
      value: patch,
    });
  }

  const entries = Object.entries(patch);
  const validated: Array<[keyof Settings, unknown]> = [];
  for (const [key, value] of entries) {
    if (!SETTINGS_KEYS.has(key as keyof Settings)) {
      fail("VALIDATION_FAILED", `未知设置项: ${key}`, {
        field: key,
        value,
      });
    }
    const field = key as keyof Settings;
    validated.push([field, validateSetting(field, value)]);
  }

  driver.transaction(() => {
    const upsert = driver.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    for (const [field, value] of validated) {
      upsert.run(field, JSON.stringify(value));
    }
  });

  return getSettings(driver);
}

export function getGlobalDailyMinutesWarning(
  driver: SqliteDriver,
): number | null {
  return getSettings(driver).globalDailyMinutesWarning;
}

export function setGlobalDailyMinutesWarning(
  driver: SqliteDriver,
  value: number | null,
): Settings {
  return updateSettings(driver, { globalDailyMinutesWarning: value });
}
