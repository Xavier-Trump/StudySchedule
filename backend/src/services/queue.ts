import { addDays, isoWeekday } from "../dates.ts";
import { fail } from "../errors.ts";

const MAX_SCHEDULE_GUARD_DAYS = 3660;

export interface QueueTask {
  id: string;
  episodeId: string;
  episodeOrdinal: number;
  startSec: number;
  scheduledDate: string;
  version: number;
  blocked?: boolean;
}

export interface QueueCalendar {
  dailyEpisodes: number;
  restWeekdays: number[];
  skipDates: string[];
}

export type DoneEpisodesByDate = ReadonlyMap<string, number>;

export interface QueueAssignment {
  assignments: Map<string, string>;
  firstDayCapacity: number;
}

export interface ExtraQueueAssignment extends QueueAssignment {
  firstWorkday: string;
}

export interface MoveQueueAssignment extends QueueAssignment {
  targetBucketTaskIds: string[];
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function compareQueueTasks(
  left: QueueTask,
  right: QueueTask,
): number {
  return (
    compareText(left.scheduledDate, right.scheduledDate) ||
    left.episodeOrdinal - right.episodeOrdinal ||
    left.startSec - right.startSec ||
    compareText(left.id, right.id)
  );
}

export function sortPendingQueue(
  tasks: readonly QueueTask[],
): QueueTask[] {
  return [...tasks].sort(compareQueueTasks);
}

export function hasCatchUpPending(
  queue: readonly QueueTask[],
  today: string,
): boolean {
  return queue.some(
    (task) => task.scheduledDate < today && task.blocked !== true,
  );
}

export function isCalendarWorkday(
  date: string,
  calendar: QueueCalendar,
): boolean {
  return (
    !calendar.restWeekdays.includes(isoWeekday(date)) &&
    !calendar.skipDates.includes(date)
  );
}

export function nextWorkdayOnOrAfter(
  date: string,
  calendar: QueueCalendar,
): string {
  let candidate = date;
  for (let offset = 0; offset <= MAX_SCHEDULE_GUARD_DAYS; offset += 1) {
    if (isCalendarWorkday(candidate, calendar)) return candidate;
    candidate = addDays(candidate, 1);
  }
  fail("VALIDATION_FAILED", "休息日与 skipDates 覆盖了全部可用日期", {
    reason: "NO_WORKDAYS",
    fromDate: date,
  });
}

function nextWorkdayAfter(
  date: string,
  calendar: QueueCalendar,
): string {
  return nextWorkdayOnOrAfter(addDays(date, 1), calendar);
}

function availableCapacity(
  date: string,
  calendar: QueueCalendar,
  doneEpisodesByDate: DoneEpisodesByDate,
): number {
  return Math.max(
    0,
    calendar.dailyEpisodes - (doneEpisodesByDate.get(date) ?? 0),
  );
}

/**
 * Reflows every pending task from the first workday on/after today while
 * preserving the caller's queue order. Each day's remaining capacity is
 * reduced by episodes already completed on that date.
 */
export function assignPendingQueue(
  queue: readonly QueueTask[],
  calendar: QueueCalendar,
  today: string,
  doneEpisodesByDate: DoneEpisodesByDate,
): QueueAssignment {
  const assignments = new Map<string, string>();
  let date = nextWorkdayOnOrAfter(today, calendar);
  const firstDayCapacity = availableCapacity(
    date,
    calendar,
    doneEpisodesByDate,
  );
  let capacity = firstDayCapacity;
  let index = 0;

  while (index < queue.length) {
    if (capacity <= 0) {
      date = nextWorkdayAfter(date, calendar);
      capacity = availableCapacity(
        date,
        calendar,
        doneEpisodesByDate,
      );
      continue;
    }

    const take = Math.min(capacity, queue.length - index);
    for (let offset = 0; offset < take; offset += 1) {
      assignments.set(queue[index + offset].id, date);
    }
    index += take;

    if (index < queue.length) {
      date = nextWorkdayAfter(date, calendar);
      capacity = availableCapacity(
        date,
        calendar,
        doneEpisodesByDate,
      );
    }
  }

  return { assignments, firstDayCapacity };
}

/**
 * Reflows every pending task from the first workday on/after today. The
 * one-time extra quota is added only to that first workday.
 */
export function assignExtraQueue(
  queue: readonly QueueTask[],
  calendar: QueueCalendar,
  today: string,
  count: number,
  doneEpisodesByDate: DoneEpisodesByDate,
): ExtraQueueAssignment {
  const assignments = new Map<string, string>();
  const firstWorkday = nextWorkdayOnOrAfter(today, calendar);
  const firstDayCapacity =
    availableCapacity(firstWorkday, calendar, doneEpisodesByDate) + count;

  let date = firstWorkday;
  let isFirstWorkday = true;
  let index = 0;

  while (index < queue.length) {
    const capacity = isFirstWorkday
      ? firstDayCapacity
      : availableCapacity(date, calendar, doneEpisodesByDate);
    if (capacity <= 0) {
      date = nextWorkdayAfter(date, calendar);
      isFirstWorkday = false;
      continue;
    }

    const take = Math.min(capacity, queue.length - index);
    for (let offset = 0; offset < take; offset += 1) {
      assignments.set(queue[index + offset].id, date);
    }
    index += take;

    if (index < queue.length) {
      date = nextWorkdayAfter(date, calendar);
      isFirstWorkday = false;
    }
  }

  return { assignments, firstDayCapacity, firstWorkday };
}

/**
 * Keeps dates before targetDate untouched, fixes the target bucket (target
 * day's existing tasks followed by the moved task), then reflows every later
 * pending task from the next workday.
 */
export function assignMoveQueue(
  queue: readonly QueueTask[],
  calendar: QueueCalendar,
  targetDate: string,
  movedTaskId: string,
  doneEpisodesByDate: DoneEpisodesByDate,
): MoveQueueAssignment {
  const assignments = new Map<string, string>();
  const moved = queue.find((task) => task.id === movedTaskId);
  if (!moved) {
    fail("TASK_NOT_FOUND", "任务不存在", { taskId: movedTaskId });
  }

  for (const task of queue) {
    if (
      task.id !== movedTaskId &&
      task.scheduledDate < targetDate
    ) {
      assignments.set(task.id, task.scheduledDate);
    }
  }

  const targetBucket = queue.filter(
    (task) =>
      task.id !== movedTaskId &&
      task.scheduledDate === targetDate,
  );
  const targetBucketTaskIds = [
    ...targetBucket.map((task) => task.id),
    movedTaskId,
  ];
  for (const taskId of targetBucketTaskIds) {
    assignments.set(taskId, targetDate);
  }

  const remaining = queue.filter(
    (task) =>
      task.id !== movedTaskId &&
      task.scheduledDate > targetDate,
  );

  let date = nextWorkdayAfter(targetDate, calendar);
  let index = 0;
  while (index < remaining.length) {
    const capacity = availableCapacity(
      date,
      calendar,
      doneEpisodesByDate,
    );
    if (capacity <= 0) {
      date = nextWorkdayAfter(date, calendar);
      continue;
    }

    const take = Math.min(capacity, remaining.length - index);
    for (let offset = 0; offset < take; offset += 1) {
      assignments.set(remaining[index + offset].id, date);
    }
    index += take;

    if (index < remaining.length) {
      date = nextWorkdayAfter(date, calendar);
    }
  }

  return {
    assignments,
    firstDayCapacity: targetBucketTaskIds.length,
    targetBucketTaskIds,
  };
}
