import { fail } from "./errors.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const SHANGHAI_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function parseDateMs(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    fail("VALIDATION_FAILED", `日期必须是 YYYY-MM-DD: ${date}`, {
      field: "date",
      value: date,
    });
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const parsed = new Date(ms);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    fail("VALIDATION_FAILED", `无效日期: ${date}`, {
      field: "date",
      value: date,
    });
  }
  return ms;
}

export function assertDate(date: string, field = "date"): void {
  try {
    parseDateMs(date);
  } catch (error) {
    if (error instanceof Error) {
      fail("VALIDATION_FAILED", error.message, {
        field,
        value: date,
      });
    }
    throw error;
  }
}

export function formatDateMs(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function addDays(date: string, days: number): string {
  return formatDateMs(parseDateMs(date) + days * DAY_MS);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((parseDateMs(to) - parseDateMs(from)) / DAY_MS);
}

export function enumerateDates(from: string, to: string): string[] {
  const count = daysBetween(from, to);
  if (count < 0) return [];
  const dates: string[] = [];
  for (let offset = 0; offset <= count; offset += 1) {
    dates.push(addDays(from, offset));
  }
  return dates;
}

export function isoWeekday(date: string): number {
  const day = new Date(parseDateMs(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

/**
 * Converts an instant to its Asia/Shanghai calendar date without parsing a
 * UTC date string or relying on the host time zone.
 */
export function shanghaiToday(now: Date = new Date()): string {
  const parts = SHANGHAI_DATE_FORMATTER.formatToParts(now);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`;
}
