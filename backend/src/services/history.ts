import { getCourseAliases } from "./preferences.ts";
import type { SqliteDriver, SqliteRunResult } from "../db/driver.ts";
import {
  assertDate,
  daysBetween,
  enumerateDates,
  shanghaiToday,
} from "../dates.ts";
import { fail } from "../errors.ts";
import type { UndoReceipt } from "./tasks.ts";

export const MAX_HISTORY_DAYS = 62;
export const MIN_HISTORY_WATCHED_ON = "2000-01-01";

export type HistorySource = "task" | "manual";

export interface HistoryEntryDTO {
  id: string;
  courseId: string;
  courseTitle: string;
  episodeId: string;
  episodeIndex: number;
  episodeTitle: string;
  taskId: string | null;
  source: HistorySource;
  watchedOn: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  version: number;
}

export interface HistoryDayDTO {
  date: string;
  entries: HistoryEntryDTO[];
  dayCount: number;
  dayDurationSec: number;
}

export interface HistoryRangeDTO {
  from: string;
  to: string;
  days: HistoryDayDTO[];
}

export interface RemoveRecordResult {
  removed: true;
  taskRestored: boolean;
}

export interface HistoryService {
  get(from: string, to: string): HistoryRangeDTO;
  addManual(
    courseId: string,
    episodeId: string,
    watchedOn: string,
  ): HistoryEntryDTO;
  updateDate(
    recordId: string,
    watchedOn: string,
    expectedVersion: number,
  ): HistoryEntryDTO;
  removeRecord(
    recordId: string,
    expectedVersion: number,
  ): RemoveRecordResult;
}

interface CourseRow {
  id: string;
}

interface EpisodeRow {
  id: string;
  course_id: string;
  duration_sec: number;
  available: number;
}

interface TaskRow {
  id: string;
  status: string;
}

interface UndoTaskRow {
  id: string;
  course_id: string;
  episode_id: string;
  start_sec: number;
  end_sec: number;
  status: string;
  skip_reason: string | null;
  completed_at: string | null;
  completed_by: "manual" | "position" | null;
  completed_position_sec: number | null;
  version: number;
}

interface WatchRecordRow {
  id: string;
  course_id: string;
  course_title: string;
  episode_id: string;
  episode_ordinal: number;
  episode_title: string;
  task_id: string | null;
  source: HistorySource;
  watched_on: string;
  start_sec: number;
  end_sec: number;
  version: number;
  created_at: string;
  updated_at: string;
}

const ENTRY_SELECT = `
SELECT
  w.id,
  w.course_id,
  c.title AS course_title,
  w.episode_id,
  e.ordinal AS episode_ordinal,
  e.title AS episode_title,
  w.task_id,
  w.source,
  w.watched_on,
  w.start_sec,
  w.end_sec,
  w.version,
  w.created_at,
  w.updated_at
FROM watch_records w
JOIN courses c ON c.id = w.course_id
JOIN episodes e ON e.id = w.episode_id
`;

function validateRecordId(recordId: unknown): asserts recordId is string {
  if (typeof recordId !== "string" || recordId.trim() === "") {
    fail("VALIDATION_FAILED", "recordId 必须是非空字符串", {
      field: "recordId",
      value: recordId,
    });
  }
}

function validateExpectedVersion(
  expectedVersion: unknown,
  field = "expectedVersion",
): asserts expectedVersion is number {
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    fail("VALIDATION_FAILED", `${field} 必须是 >= 1 的整数`, {
      field,
      value: expectedVersion,
    });
  }
}

function validateUndoReceipt(receipt: UndoReceipt): void {
  if (typeof receipt !== "object" || receipt === null) {
    fail("VALIDATION_FAILED", "撤销凭据无效", {
      field: "receipt",
      value: receipt,
    });
  }
  if (typeof receipt.taskId !== "string" || receipt.taskId.trim() === "") {
    fail("VALIDATION_FAILED", "taskId 必须是非空字符串", {
      field: "taskId",
      value: receipt.taskId,
    });
  }
  validateRecordId(receipt.recordId);
  validateExpectedVersion(receipt.taskVersion, "taskVersion");
  validateExpectedVersion(receipt.recordVersion, "recordVersion");
  if (typeof receipt.date !== "string") {
    fail("VALIDATION_FAILED", "date 必须是 YYYY-MM-DD", {
      field: "date",
      value: receipt.date,
    });
  }
  assertDate(receipt.date, "date");
}

function validateWatchedOn(watchedOn: string, nowDate: Date): string {
  if (typeof watchedOn !== "string") {
    fail("VALIDATION_FAILED", "watchedOn 必须是 YYYY-MM-DD", {
      field: "watchedOn",
      value: watchedOn,
    });
  }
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

function toEntry(row: WatchRecordRow, aliases: ReadonlyMap<string, string>): HistoryEntryDTO {
  const startSec = Number(row.start_sec);
  const endSec = Number(row.end_sec);
  return {
    id: row.id,
    courseId: row.course_id,
    courseTitle: aliases.get(row.course_id) ?? row.course_title,
    episodeId: row.episode_id,
    episodeIndex: Number(row.episode_ordinal),
    episodeTitle: row.episode_title,
    taskId: row.task_id,
    source: row.source,
    watchedOn: row.watched_on,
    startSec,
    endSec,
    durationSec: endSec - startSec,
    version: Number(row.version),
  };
}

function loadEntry(
  driver: SqliteDriver,
  recordId: string,
): HistoryEntryDTO {
  const row = driver
    .prepare(`${ENTRY_SELECT} WHERE w.id = ?`)
    .get<WatchRecordRow>(recordId);
  if (!row) {
    fail("VALIDATION_FAILED", "历史记录不存在", {
      recordId,
      reason: "HISTORY_NOT_FOUND",
    });
  }
  return toEntry(row, getCourseAliases(driver));
}

function loadEntryRow(
  driver: SqliteDriver,
  recordId: string,
): WatchRecordRow | undefined {
  return driver
    .prepare(`${ENTRY_SELECT} WHERE w.id = ?`)
    .get<WatchRecordRow>(recordId);
}

function loadEntryRowOrFail(
  driver: SqliteDriver,
  recordId: string,
): WatchRecordRow {
  const row = loadEntryRow(driver, recordId);
  if (!row) {
    fail("VALIDATION_FAILED", "历史记录不存在", {
      recordId,
      reason: "HISTORY_NOT_FOUND",
    });
  }
  return row;
}

function assertCurrentRecordVersion(
  current: WatchRecordRow,
  expectedVersion: number,
): void {
  if (Number(current.version) !== expectedVersion) {
    fail("VERSION_CONFLICT", "历史记录已被更新，请刷新后重试", {
      recordId: current.id,
      expectedVersion,
      actualVersion: Number(current.version),
    });
  }
}

function bumpCourseVersion(
  driver: SqliteDriver,
  courseId: string,
  timestamp: string,
): void {
  const result = driver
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
  if (result.changes !== 1) {
    fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
  }
}

function ensureOneChange(
  result: SqliteRunResult,
  message: string,
  details: Record<string, unknown>,
): void {
  if (result.changes !== 1) {
    fail("VERSION_CONFLICT", message, details);
  }
}

function removeRecordInTransaction(
  driver: SqliteDriver,
  recordId: string,
  expectedVersion: number,
  now: () => Date,
): RemoveRecordResult {
  const current = loadEntryRowOrFail(driver, recordId);
  assertCurrentRecordVersion(current, expectedVersion);

  const timestamp = now().toISOString();
  const deleted = driver
    .prepare(
      `DELETE FROM watch_records
       WHERE id = ? AND version = ?`,
    )
    .run(recordId, expectedVersion);
  ensureOneChange(deleted, "历史记录已被更新，请刷新后重试", {
    recordId,
    expectedVersion,
  });

  let taskRestored = false;
  if (current.task_id !== null) {
    const task = driver
      .prepare("SELECT id,status FROM tasks WHERE id = ?")
      .get<TaskRow>(current.task_id);
    if (task?.status === "done") {
      const restored = driver
        .prepare(
          `UPDATE tasks
           SET status = 'pending',
               skip_reason = NULL,
               completed_at = NULL,
               completed_by = NULL,
               completed_position_sec = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND status = 'done'`,
        )
        .run(timestamp, current.task_id);
      if (restored.changes !== 1) {
        fail("VERSION_CONFLICT", "任务状态已变化，请刷新后重试", {
          recordId,
          taskId: current.task_id,
        });
      }
      taskRestored = true;
    }
  }

  bumpCourseVersion(driver, current.course_id, timestamp);
  return { removed: true, taskRestored };
}

export function undoCompletion(
  driver: SqliteDriver,
  receipt: UndoReceipt,
  now: () => Date,
): void {
  validateUndoReceipt(receipt);
  const { taskId, taskVersion, recordId, recordVersion, date } = receipt;

  driver.transaction(() => {
    const nowDate = now();
    const today = shanghaiToday(nowDate);
    if (date !== today) {
      fail("VERSION_CONFLICT", "撤销凭据已跨日失效，请到日历查看", {
        reason: "UNDO_EXPIRED",
        taskId,
        recordId,
        receiptDate: date,
        today,
      });
    }

    const task = driver
      .prepare(
        `SELECT
           id,course_id,episode_id,start_sec,end_sec,status,skip_reason,
           completed_at,completed_by,completed_position_sec,version
         FROM tasks
         WHERE id = ?`,
      )
      .get<UndoTaskRow>(taskId);
    if (!task) {
      fail("TASK_NOT_FOUND", "任务不存在", { taskId });
    }
    if (Number(task.version) !== taskVersion) {
      fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
        taskId,
        expectedVersion: taskVersion,
        actualVersion: Number(task.version),
      });
    }
    if (task.status !== "done") {
      fail("INVALID_TASK_STATE", "只有 done 任务可以撤销完成", {
        taskId,
        status: task.status,
      });
    }

    const record = loadEntryRowOrFail(driver, recordId);
    assertCurrentRecordVersion(record, recordVersion);

    let completedOn: string;
    try {
      if (task.completed_at === null) {
        throw new Error("missing completed_at");
      }
      completedOn = shanghaiToday(new Date(task.completed_at));
    } catch {
      fail("VERSION_CONFLICT", "撤销凭据与当前完成记录不匹配，请到日历查看", {
        reason: "UNDO_COMPLETION_MISMATCH",
        taskId,
        recordId,
      });
    }

    if (
      record.source !== "task" ||
      record.task_id !== taskId ||
      record.course_id !== task.course_id ||
      record.episode_id !== task.episode_id ||
      Number(record.start_sec) !== Number(task.start_sec) ||
      Number(record.end_sec) !== Number(task.end_sec) ||
      record.watched_on !== date ||
      completedOn !== date ||
      record.created_at !== task.completed_at ||
      task.skip_reason !== null ||
      task.completed_by !== "manual" ||
      task.completed_position_sec !== null
    ) {
      fail("VERSION_CONFLICT", "撤销凭据与当前完成记录不匹配，请到日历查看", {
        reason: "UNDO_COMPLETION_MISMATCH",
        taskId,
        recordId,
      });
    }

    removeRecordInTransaction(
      driver,
      recordId,
      recordVersion,
      () => nowDate,
    );
  });
}

export function createHistoryService(
  driver: SqliteDriver,
  now: () => Date,
): HistoryService {
  let sequence = 0;

  function get(from: string, to: string): HistoryRangeDTO {
    assertDate(from, "from");
    assertDate(to, "to");
    const span = daysBetween(from, to);
    if (span < 0) {
      fail("VALIDATION_FAILED", "历史开始日期不能晚于结束日期", {
        field: "from",
        from,
        to,
      });
    }
    const dayCount = span + 1;
    if (dayCount > MAX_HISTORY_DAYS) {
      fail(
        "VALIDATION_FAILED",
        `历史范围最多 ${MAX_HISTORY_DAYS} 天`,
        {
          field: "to",
          from,
          to,
          dayCount,
          maxDays: MAX_HISTORY_DAYS,
        },
      );
    }

    const rows = driver
      .prepare(
        `${ENTRY_SELECT}
         WHERE c.deleted_at IS NULL
           AND w.watched_on BETWEEN ? AND ?
         ORDER BY w.watched_on, e.ordinal, w.start_sec, w.id`,
      )
      .all<WatchRecordRow>(from, to);

    const aliases = getCourseAliases(driver);
    const entriesByDate = new Map<string, HistoryEntryDTO[]>();
    for (const row of rows) {
      const entries = entriesByDate.get(row.watched_on) ?? [];
      entries.push(toEntry(row, aliases));
      entriesByDate.set(row.watched_on, entries);
    }

    return {
      from,
      to,
      days: enumerateDates(from, to).map((date) => {
        const entries = entriesByDate.get(date) ?? [];
        return {
          date,
          entries,
          dayCount: entries.length,
          dayDurationSec: entries.reduce(
            (total, entry) => total + entry.durationSec,
            0,
          ),
        };
      }),
    };
  }

  function addManual(
    courseId: string,
    episodeId: string,
    watchedOn: string,
  ): HistoryEntryDTO {
    return driver.transaction(() => {
      const nowDate = now();
      const validWatchedOn = validateWatchedOn(watchedOn, nowDate);
      const course = driver
        .prepare(
          "SELECT id FROM courses WHERE id = ? AND deleted_at IS NULL",
        )
        .get<CourseRow>(courseId);
      if (!course) {
        fail("COURSE_NOT_FOUND", "课程不存在或已删除", { courseId });
      }

      const episode = driver
        .prepare(
          `SELECT id,course_id,duration_sec,available
           FROM episodes
           WHERE id = ?`,
        )
        .get<EpisodeRow>(episodeId);
      if (!episode || episode.course_id !== courseId) {
        fail("VALIDATION_FAILED", "补记的集不属于该课程", {
          courseId,
          episodeId,
          reason: "EPISODE_NOT_FOUND",
        });
      }
      const durationSec = Number(episode.duration_sec);
      if (Number(episode.available) !== 1 || durationSec <= 0) {
        fail("VALIDATION_FAILED", "该集当前不可补记", {
          courseId,
          episodeId,
          reason: "EPISODE_UNAVAILABLE",
        });
      }

      const existing = driver
        .prepare(
          `${ENTRY_SELECT}
           WHERE w.course_id = ?
             AND w.episode_id = ?
             AND w.start_sec = 0
             AND w.end_sec >= ?
           ORDER BY w.created_at, w.id
           LIMIT 1`,
        )
        .get<WatchRecordRow>(courseId, episodeId, durationSec);
      if (existing) return toEntry(existing, getCourseAliases(driver));

      const timestamp = nowDate.toISOString();
      sequence += 1;
      const recordId =
        `wr_manual_${episodeId}_${nowDate.getTime().toString(36)}_` +
        sequence.toString(36);
      const inserted = driver
        .prepare(
          `INSERT INTO watch_records
            (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
             source,version,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          recordId,
          courseId,
          episodeId,
          null,
          validWatchedOn,
          0,
          durationSec,
          "manual",
          1,
          timestamp,
          timestamp,
        );
      ensureOneChange(inserted, "历史记录写入失败，请重试", {
        courseId,
        episodeId,
        recordId,
      });
      bumpCourseVersion(driver, courseId, timestamp);
      return loadEntry(driver, recordId);
    });
  }

  function updateDate(
    recordId: string,
    watchedOn: string,
    expectedVersion: number,
  ): HistoryEntryDTO {
    validateRecordId(recordId);
    validateExpectedVersion(expectedVersion);
    return driver.transaction(() => {
      const nowDate = now();
      const validWatchedOn = validateWatchedOn(watchedOn, nowDate);
      const current = loadEntryRow(driver, recordId);
      if (!current) {
        fail("VALIDATION_FAILED", "历史记录不存在", {
          recordId,
          reason: "HISTORY_NOT_FOUND",
        });
      }
      if (Number(current.version) !== expectedVersion) {
        fail("VERSION_CONFLICT", "历史记录已被更新，请刷新后重试", {
          recordId,
          expectedVersion,
          actualVersion: Number(current.version),
        });
      }

      const timestamp = nowDate.toISOString();
      const updated = driver
        .prepare(
          `UPDATE watch_records
           SET watched_on = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND version = ?`,
        )
        .run(validWatchedOn, timestamp, recordId, expectedVersion);
      ensureOneChange(updated, "历史记录已被更新，请刷新后重试", {
        recordId,
        expectedVersion,
      });
      return loadEntry(driver, recordId);
    });
  }

  function removeRecord(
    recordId: string,
    expectedVersion: number,
  ): RemoveRecordResult {
    validateRecordId(recordId);
    validateExpectedVersion(expectedVersion);
    return driver.transaction(() =>
      removeRecordInTransaction(
        driver,
        recordId,
        expectedVersion,
        now,
      ),
    );
  }

  return { get, addManual, updateDate, removeRecord };
}
