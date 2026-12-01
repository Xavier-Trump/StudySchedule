import { fail } from "./errors.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseDate(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    fail("VALIDATION_FAILED", `日期必须是 YYYY-MM-DD: ${date}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    fail("VALIDATION_FAILED", `无效日期: ${date}`);
  }
  return ms;
}

export function formatDate(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function addDays(date: string, days: number): string {
  return formatDate(parseDate(date) + days * DAY_MS);
}

export function diffDays(from: string, to: string): number {
  return Math.round((parseDate(to) - parseDate(from)) / DAY_MS);
}

export function weekdayIso(date: string): number {
  const day = new Date(parseDate(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

export function isWorkday(
  date: string,
  restWeekdays: number[],
  skipDates: string[],
): boolean {
  return !restWeekdays.includes(weekdayIso(date)) && !skipDates.includes(date);
}

export function hasWorkdayWithin(
  startDate: string,
  maxDays: number,
  restWeekdays: number[],
  skipDates: string[],
): boolean {
  for (let offset = 0; offset <= maxDays; offset += 1) {
    if (isWorkday(addDays(startDate, offset), restWeekdays, skipDates)) {
      return true;
    }
  }
  return false;
}

export function nextWorkday(
  date: string,
  restWeekdays: number[],
  skipDates: string[],
  guardDays = 3660,
): string {
  for (let offset = 0; offset <= guardDays; offset += 1) {
    const candidate = addDays(date, offset);
    if (isWorkday(candidate, restWeekdays, skipDates)) {
      return candidate;
    }
  }
  fail("NO_WORKDAYS", "休息日与 skipDates 覆盖了全部可用日期");
}

export function enumerateWorkdays(
  from: string,
  to: string,
  restWeekdays: number[],
  skipDates: string[],
): string[] {
  const result: string[] = [];
  const total = diffDays(from, to);
  if (total < 0) return result;
  for (let offset = 0; offset <= total; offset += 1) {
    const date = addDays(from, offset);
    if (isWorkday(date, restWeekdays, skipDates)) result.push(date);
  }
  return result;
}
