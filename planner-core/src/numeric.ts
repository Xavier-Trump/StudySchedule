import { fail } from "./errors.ts";
import type { PlanParams } from "./types.ts";

export const MIN_SEGMENT_SEC = 60;
export const DEFAULT_LONG_EPISODE_MINUTES = 180;

export function toMilli(value: number, field: string): number {
  if (!Number.isFinite(value)) {
    fail("VALIDATION_FAILED", `${field} 必须是有限数字`);
  }
  const milli = Math.round(value * 1000);
  if (Math.abs(value * 1000 - milli) > 1e-6) {
    fail("VALIDATION_FAILED", `${field} 最多允许 3 位小数`);
  }
  return milli;
}

export function speedMilli(params: PlanParams): number {
  const milli = toMilli(params.speed, "speed");
  if (milli < 500 || milli > 3000) {
    fail("INVALID_PLAN_PARAMS", "speed 必须在 0.5..3.0");
  }
  return milli;
}

export function noteMilli(params: PlanParams): number {
  const milli = toMilli(params.noteFactor, "noteFactor");
  if (milli < 1000 || milli > 3000) {
    fail("INVALID_PLAN_PARAMS", "noteFactor 必须在 1.0..3.0");
  }
  return milli;
}

export function minDailyMinutes(speed: number, noteFactor: number): number {
  const s = toMilli(speed, "speed");
  const n = toMilli(noteFactor, "noteFactor");
  return Math.ceil(n / s);
}

export function dailyBudgetSec(
  dailyMinutes: number,
  speed: number,
  noteFactor: number,
): number {
  const s = toMilli(speed, "speed");
  const n = toMilli(noteFactor, "noteFactor");
  return Math.floor((dailyMinutes * 60 * s) / n);
}

export function plannedMinutesForSeconds(
  seconds: number,
  speed: number,
  noteFactor: number,
): number {
  const s = toMilli(speed, "speed");
  const n = toMilli(noteFactor, "noteFactor");
  return Math.ceil((seconds * n) / (s * 60));
}

export function assertInt(
  value: number,
  field: string,
  min: number,
  max: number,
): void {
  if (typeof value !== "number") {
    fail("VALIDATION_FAILED", `${field} 必须是数字`);
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(
      "INVALID_PLAN_PARAMS",
      `${field} 必须是 ${min}..${max} 的整数`,
    );
  }
}
