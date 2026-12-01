import { fail } from "./errors.ts";

export interface Interval {
  startSec: number;
  endSec: number;
}

export function assertValidInterval(startSec: number, endSec: number): void {
  if (!Number.isInteger(startSec) || !Number.isInteger(endSec)) {
    fail("VALIDATION_FAILED", "区间端点必须是整数秒");
  }
  if (startSec < 0 || endSec <= startSec) {
    fail(
      "VALIDATION_FAILED",
      `非法区间 [${startSec}, ${endSec})：要求 0 <= start < end`,
    );
  }
}

export function intervalsOverlap(a: Interval, b: Interval): boolean {
  return a.startSec < b.endSec && b.startSec < a.endSec;
}

export function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = intervals
    .map((interval) => ({ ...interval }))
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const merged: Interval[] = [sorted[0]];
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index];
    const last = merged[merged.length - 1];
    if (current.startSec <= last.endSec) {
      last.endSec = Math.max(last.endSec, current.endSec);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

export function subtractIntervals(
  startSec: number,
  endSec: number,
  covered: Interval[],
): Interval[] {
  assertValidInterval(startSec, endSec);
  const merged = mergeIntervals(
    covered
      .map((interval) => ({
        startSec: Math.max(startSec, interval.startSec),
        endSec: Math.min(endSec, interval.endSec),
      }))
      .filter((interval) => interval.endSec > interval.startSec),
  );
  const gaps: Interval[] = [];
  let cursor = startSec;
  for (const interval of merged) {
    if (interval.startSec > cursor) {
      gaps.push({ startSec: cursor, endSec: interval.startSec });
    }
    cursor = Math.max(cursor, interval.endSec);
  }
  if (cursor < endSec) gaps.push({ startSec: cursor, endSec });
  return gaps;
}

export function unionLength(intervals: Interval[]): number {
  return mergeIntervals(intervals).reduce(
    (total, interval) => total + interval.endSec - interval.startSec,
    0,
  );
}

export function assertNoOverlap(
  intervals: Array<Interval & { label?: string }>,
): void {
  const sorted = [...intervals].sort(
    (a, b) => a.startSec - b.startSec || a.endSec - b.endSec,
  );
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1];
    const current = sorted[index];
    if (intervalsOverlap(previous, current)) {
      fail("UNRESOLVED_OVERLAP", "同一集的非 superseded 任务区间重叠", {
        previous: previous.label ?? previous,
        current: current.label ?? current,
      });
    }
  }
}
