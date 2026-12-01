import type { SqliteDriver } from "../db/driver.ts";
import { parseDateMs, shanghaiToday } from "../dates.ts";
import { fail, isBackendError } from "../errors.ts";
import type {
  CatchUpOverdueResultDTO,
  CatchUpSkippedPlanDTO,
  SequenceGapDTO,
  TaskDTO,
} from "../types.ts";
import {
  assignPendingQueue,
  sortPendingQueue,
  type DoneEpisodesByDate,
  type QueueCalendar,
  type QueueTask,
} from "./queue.ts";
import {
  loadTaskRowById,
  toTaskDTO,
} from "./taskRows.ts";

interface ActivePlanRow {
  id: string;
  mode: string;
  daily_episodes: number | null;
  rest_weekdays: string;
  skip_dates: string;
}

interface ActivePlanInfo {
  id: string;
  dailyEpisodes: number;
  restWeekdays: number[];
  skipDates: string[];
}

interface SequenceGapPlanRow {
  id: string;
  mode: string;
  daily_episodes: number | null;
}

interface CatchUpPlanRow extends ActivePlanRow {
  course_id: string;
  course_title: string;
}

interface PendingTaskRow {
  id: string;
  episode_id: string;
  episode_ordinal: number;
  start_sec: number;
  scheduled_date: string;
  version: number;
}

interface CoveringTaskRow {
  start_sec: number;
  end_sec: number;
}

interface EarlierEpisodeRow {
  id: string;
  ordinal: number;
  title: string;
  duration_sec: number;
}

interface PendingEpisodeTaskRow {
  id: string;
  version: number;
}

function validateExpectedVersion(expectedVersion: number): void {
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

function parseJsonArray(
  raw: string,
  field: string,
  planId: string,
): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("VERSION_CONFLICT", "生效计划的参数已损坏，请重新预览", {
      planId,
      field,
    });
  }
  if (!Array.isArray(parsed)) {
    fail("VERSION_CONFLICT", "生效计划的参数已损坏，请重新预览", {
      planId,
      field,
    });
  }
  return parsed;
}

function parseDailyEpisodes(
  row: Pick<ActivePlanRow, "id" | "daily_episodes">,
): number {
  if (
    row.daily_episodes === null ||
    !Number.isInteger(Number(row.daily_episodes)) ||
    Number(row.daily_episodes) < 1
  ) {
    fail("INVALID_TASK_STATE", "生效计划缺少有效的 dailyEpisodes", {
      planId: row.id,
    });
  }
  return Number(row.daily_episodes);
}

function parseActivePlanInfo(row: ActivePlanRow): ActivePlanInfo {
  const dailyEpisodes = parseDailyEpisodes(row);
  if (dailyEpisodes > 50) {
    fail("INVALID_TASK_STATE", "生效计划的 dailyEpisodes 超出范围", {
      planId: row.id,
      value: dailyEpisodes,
    });
  }
  const restWeekdays = parseJsonArray(
    row.rest_weekdays,
    "restWeekdays",
    row.id,
  );
  if (
    restWeekdays.some(
      (value) =>
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > 7,
    ) ||
    new Set(restWeekdays).size !== restWeekdays.length
  ) {
    fail("VERSION_CONFLICT", "生效计划的休息日参数已损坏", {
      planId: row.id,
      field: "restWeekdays",
    });
  }
  const skipDates = parseJsonArray(row.skip_dates, "skipDates", row.id);
  for (const value of skipDates) {
    if (typeof value !== "string") {
      fail("VERSION_CONFLICT", "生效计划的 skipDates 参数已损坏", {
        planId: row.id,
        field: "skipDates",
      });
    }
    try {
      parseDateMs(value);
    } catch {
      fail("VERSION_CONFLICT", "生效计划的 skipDates 包含无效日期", {
        planId: row.id,
        field: "skipDates",
        value,
      });
    }
  }

  return {
    id: row.id,
    dailyEpisodes,
    restWeekdays: restWeekdays as number[],
    skipDates: skipDates as string[],
  };
}

function loadActivePlan(
  driver: SqliteDriver,
  courseId: string,
): ActivePlanInfo | null {
  const row = driver
    .prepare(
      `SELECT
         id,mode,daily_episodes,rest_weekdays,skip_dates
       FROM plans
       WHERE course_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .get<ActivePlanRow>(courseId);
  if (!row) return null;
  if (row.mode !== "daily_episodes") {
    fail("UNSUPPORTED_MODE", "只有 daily_episodes 计划支持顺延排队", {
      planId: row.id,
      mode: row.mode,
      supportedMode: "daily_episodes",
    });
  }
  return parseActivePlanInfo(row);
}

function loadCatchUpPlans(
  driver: SqliteDriver,
  today: string,
): CatchUpPlanRow[] {
  return driver
    .prepare(
      `SELECT
         p.id,
         p.course_id,
         c.title AS course_title,
         p.mode,
         p.daily_episodes,
         p.rest_weekdays,
         p.skip_dates
       FROM plans p
       JOIN courses c ON c.id = p.course_id
       WHERE p.status = 'active'
         AND p.mode = 'daily_episodes'
         AND c.deleted_at IS NULL
         AND EXISTS (
           SELECT 1
           FROM tasks t
           JOIN episodes e ON e.id = t.episode_id
           WHERE t.plan_id = p.id
             AND t.status = 'pending'
             AND t.scheduled_date < ?
             AND e.available = 1
             AND e.duration_sec > 0
             AND e.excluded_from_plan = 0
             AND t.start_sec < e.duration_sec
         )
       ORDER BY p.id`,
    )
    .all<CatchUpPlanRow>(today);
}

function loadPendingQueue(
  driver: SqliteDriver,
  planId: string,
): QueueTask[] {
  const rows = driver
    .prepare(
      `SELECT
         t.id,
         t.episode_id,
         e.ordinal AS episode_ordinal,
         t.start_sec,
         t.scheduled_date,
         t.version
       FROM tasks t
       JOIN episodes e ON e.id = t.episode_id
       WHERE t.plan_id = ? AND t.status = 'pending'
       ORDER BY
         t.scheduled_date,
         e.ordinal,
         t.start_sec,
         t.id`,
    )
    .all<PendingTaskRow>(planId);

  return sortPendingQueue(
    rows.map((row) => ({
      id: row.id,
      episodeId: row.episode_id,
      episodeOrdinal: Number(row.episode_ordinal),
      startSec: Number(row.start_sec),
      scheduledDate: row.scheduled_date,
      version: Number(row.version),
    })),
  );
}

function loadCatchUpPendingQueue(
  driver: SqliteDriver,
  planId: string,
): QueueTask[] {
  const rows = driver
    .prepare(
      `SELECT
         t.id,
         t.episode_id,
         e.ordinal AS episode_ordinal,
         t.start_sec,
         t.scheduled_date,
         t.version
       FROM tasks t
       JOIN episodes e ON e.id = t.episode_id
       WHERE t.plan_id = ?
         AND t.status = 'pending'
         AND e.available = 1
         AND e.duration_sec > 0
         AND e.excluded_from_plan = 0
         AND t.start_sec < e.duration_sec
       ORDER BY
         t.scheduled_date,
         e.ordinal,
         t.start_sec,
         t.id`,
    )
    .all<PendingTaskRow>(planId);

  return sortPendingQueue(
    rows.map((row) => ({
      id: row.id,
      episodeId: row.episode_id,
      episodeOrdinal: Number(row.episode_ordinal),
      startSec: Number(row.start_sec),
      scheduledDate: row.scheduled_date,
      version: Number(row.version),
    })),
  );
}

interface DuplicatePendingEpisode {
  episodeId: string;
  taskIds: string[];
}

function findDuplicatePendingEpisode(
  queue: readonly QueueTask[],
): DuplicatePendingEpisode | null {
  const seen = new Set<string>();
  for (const task of queue) {
    if (seen.has(task.episodeId)) {
      return {
        episodeId: task.episodeId,
        taskIds: queue
          .filter((item) => item.episodeId === task.episodeId)
          .map((item) => item.id),
      };
    }
    seen.add(task.episodeId);
  }
  return null;
}

function loadDoneEpisodesByDate(
  driver: SqliteDriver,
  courseId: string,
): DoneEpisodesByDate {
  const rows = driver
    .prepare(
      `SELECT scheduled_date, COUNT(DISTINCT episode_id) AS count
       FROM tasks
       WHERE course_id = ?
         AND status = 'done'
       GROUP BY scheduled_date`,
    )
    .all<{ scheduled_date: string; count: number }>(courseId);
  return new Map(
    rows.map((row) => [row.scheduled_date, Number(row.count)]),
  );
}

function isEpisodeResolved(
  driver: SqliteDriver,
  episodeId: string,
  durationSec: number,
): boolean {
  const manual = driver
    .prepare(
      `SELECT 1 AS found
       FROM watch_records
       WHERE episode_id = ?
         AND source = 'manual'
         AND start_sec <= 0
         AND end_sec >= ?
       LIMIT 1`,
    )
    .get<{ found: number }>(episodeId, durationSec);
  if (manual) return true;

  const intervals = driver
    .prepare(
      `SELECT start_sec, end_sec
       FROM tasks
       WHERE episode_id = ?
         AND status IN ('done','skipped')
       ORDER BY start_sec, end_sec, id`,
    )
    .all<CoveringTaskRow>(episodeId);

  let coveredUntil = 0;
  for (const interval of intervals) {
    const start = Math.max(0, Number(interval.start_sec));
    const end = Math.min(durationSec, Number(interval.end_sec));
    if (start >= durationSec || end <= start) continue;
    if (start > coveredUntil) return false;
    if (end > coveredUntil) {
      coveredUntil = end;
    }
    if (coveredUntil >= durationSec) return true;
  }
  return false;
}

export function getSequenceGap(
  driver: SqliteDriver,
  courseId: string,
): SequenceGapDTO | null {
  const planRow = driver
    .prepare(
      `SELECT
         id,mode,daily_episodes
       FROM plans
       WHERE course_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .get<SequenceGapPlanRow>(courseId);
  if (!planRow || planRow.mode !== "daily_episodes") return null;

  parseDailyEpisodes(planRow);
  const pending = loadPendingQueue(driver, planRow.id);
  const queueHead = pending[0];
  if (!queueHead) return null;

  const earlierEpisodes = driver
    .prepare(
      `SELECT id,ordinal,title,duration_sec
       FROM episodes
       WHERE course_id = ?
         AND available = 1
         AND duration_sec > 0
         AND excluded_from_plan = 0
         AND ordinal < ?
       ORDER BY ordinal, id`,
    )
    .all<EarlierEpisodeRow>(courseId, queueHead.episodeOrdinal);

  for (const episode of earlierEpisodes) {
    const durationSec = Number(episode.duration_sec);
    if (isEpisodeResolved(driver, episode.id, durationSec)) continue;

    const pendingForEpisode = driver
      .prepare(
        `SELECT id,version
         FROM tasks
         WHERE plan_id = ?
           AND episode_id = ?
           AND status = 'pending'
         ORDER BY start_sec, id`,
      )
      .all<PendingEpisodeTaskRow>(planRow.id, episode.id);
    const episodeIndex = Number(episode.ordinal);
    let repair: SequenceGapDTO["repair"];
    let message: string;

    if (pendingForEpisode.length === 1) {
      const task = pendingForEpisode[0];
      repair = {
        kind: "restore_task",
        taskId: task.id,
        taskVersion: Number(task.version),
      };
      message =
        `第 ${episodeIndex} 集还没完成，当前队列先从第 ` +
        `${queueHead.episodeOrdinal} 集开始。`;
    } else if (pendingForEpisode.length === 0) {
      repair = { kind: "replan", reason: "MISSING_TASK" };
      message =
        `第 ${episodeIndex} 集还没完成，但当前计划中没有它的待办任务。`;
    } else {
      repair = {
        kind: "replan",
        reason: "MULTIPLE_PENDING_SEGMENTS",
      };
      message =
        `第 ${episodeIndex} 集还没完成，但当前计划中有多个待办片段。`;
    }

    return {
      code: "OUT_OF_ORDER",
      courseId,
      planId: planRow.id,
      earlierEpisodeId: episode.id,
      earlierEpisodeIndex: episodeIndex,
      earlierEpisodeTitle: episode.title,
      earliestPendingEpisodeIndex: queueHead.episodeOrdinal,
      earliestPendingScheduledDate: queueHead.scheduledDate,
      message,
      repair,
    };
  }

  return null;
}

function normalizeSkipReason(reason: string | null | undefined): string | null {
  if (reason === undefined || reason === null) return null;
  if (typeof reason !== "string") {
    fail("VALIDATION_FAILED", "跳过原因必须是字符串或 null", {
      field: "reason",
      value: reason,
    });
  }
  const trimmed = reason.trim();
  return trimmed === "" ? null : trimmed;
}

function reloadTask(driver: SqliteDriver, taskId: string): TaskDTO {
  const row = loadTaskRowById(driver, taskId);
  if (!row) {
    fail("TASK_NOT_FOUND", "任务不存在", { taskId });
  }
  return toTaskDTO(row);
}

export function catchUpOverdue(
  driver: SqliteDriver,
  now: () => Date,
): CatchUpOverdueResultDTO {
  return driver.transaction(() => {
    const nowDate = now();
    const today = shanghaiToday(nowDate);
    const timestamp = nowDate.toISOString();
    const plans = loadCatchUpPlans(driver, today);
    const update = driver.prepare(
      `UPDATE tasks
       SET scheduled_date = ?,
           version = version + 1,
           updated_at = ?
       WHERE id = ?
         AND plan_id = ?
         AND status = 'pending'
         AND version = ?`,
    );
    const insertEvent = driver.prepare(
      `INSERT INTO task_events
        (id,task_id,episode_id,type,payload_json,created_at)
       VALUES (?,?,?,?,?,?)`,
    );

    let affectedPlanCount = 0;
    let reflowedTaskCount = 0;
    let movedTaskCount = 0;
    const skippedPlans: CatchUpSkippedPlanDTO[] = [];
    const changedCourseIds = new Set<string>();

    for (const planRow of plans) {
      const queue = loadCatchUpPendingQueue(driver, planRow.id);
      const duplicate = findDuplicatePendingEpisode(queue);
      if (duplicate) {
        skippedPlans.push({
          courseId: planRow.course_id,
          courseTitle: planRow.course_title,
          planId: planRow.id,
          reason: "DUPLICATE_PENDING_EPISODE",
          details: {
            episodeId: duplicate.episodeId,
            taskIds: duplicate.taskIds,
          },
        });
        continue;
      }

      let activePlan: ActivePlanInfo;
      let assignments: Map<string, string>;
      try {
        activePlan = parseActivePlanInfo(planRow);
        const calendar: QueueCalendar = {
          dailyEpisodes: activePlan.dailyEpisodes,
          restWeekdays: activePlan.restWeekdays,
          skipDates: activePlan.skipDates,
        };
        assignments = assignPendingQueue(
          queue,
          calendar,
          today,
          loadDoneEpisodesByDate(driver, planRow.course_id),
        ).assignments;
      } catch (error) {
        if (
          isBackendError(error) &&
          (error.code === "VERSION_CONFLICT" ||
            error.code === "INVALID_TASK_STATE" ||
            (error.code === "VALIDATION_FAILED" &&
              error.details?.reason === "NO_WORKDAYS"))
        ) {
          skippedPlans.push({
            courseId: planRow.course_id,
            courseTitle: planRow.course_title,
            planId: planRow.id,
            reason: "INVALID_PLAN_CONFIG",
            details: { message: error.message },
          });
          continue;
        }
        throw error;
      }
      let planChanged = false;

      for (const task of queue) {
        const scheduledDate = assignments.get(task.id);
        if (scheduledDate === undefined) {
          fail("VERSION_CONFLICT", "队列重铺缺少任务日期", {
            taskId: task.id,
            planId: activePlan.id,
          });
        }
        const newVersion = task.version + 1;
        const result = update.run(
          scheduledDate,
          timestamp,
          task.id,
          activePlan.id,
          task.version,
        );
        if (result.changes !== 1) {
          fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
            taskId: task.id,
            expectedVersion: task.version,
          });
        }
        reflowedTaskCount += 1;

        if (scheduledDate !== task.scheduledDate) {
          planChanged = true;
          const payload = {
            courseId: planRow.course_id,
            planId: activePlan.id,
            taskId: task.id,
            oldScheduledDate: task.scheduledDate,
            newScheduledDate: scheduledDate,
            action: "auto_defer",
            targetDate: today,
          };
          const event = insertEvent.run(
            `evt_${task.id}_auto_defer_${newVersion}`,
            task.id,
            task.episodeId,
            "auto_defer",
            JSON.stringify(payload),
            timestamp,
          );
          if (event.changes !== 1) {
            fail("VERSION_CONFLICT", "任务事件写入失败，请刷新后重试", {
              taskId: task.id,
              newVersion,
            });
          }
          movedTaskCount += 1;
        }
      }

      affectedPlanCount += 1;
      if (planChanged) {
        changedCourseIds.add(planRow.course_id);
      }
    }

    for (const courseId of changedCourseIds) {
      const courseUpdate = driver
        .prepare(
          `UPDATE courses
           SET version = version + 1
           WHERE id = ? AND deleted_at IS NULL`,
        )
        .run(courseId);
      if (courseUpdate.changes !== 1) {
        fail("VERSION_CONFLICT", "课程已被更新，请刷新后重试", {
          courseId,
        });
      }
    }

    return {
      today,
      affectedPlanCount,
      reflowedTaskCount,
      movedTaskCount,
      skippedPlans,
    };
  });
}

export function deferTask(
  driver: SqliteDriver,
  taskId: string,
  expectedVersion: number,
  now: () => Date,
): TaskDTO {
  validateExpectedVersion(expectedVersion);

  return driver.transaction(() => {
    const current = loadTaskRowById(driver, taskId);
    if (!current) {
      fail("TASK_NOT_FOUND", "任务不存在", { taskId });
    }
    if (current.status !== "pending") {
      fail("INVALID_TASK_STATE", "只有 pending 任务可以顺延排队", {
        taskId,
        status: current.status,
      });
    }
    if (Number(current.version) !== expectedVersion) {
      fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
        taskId,
        expectedVersion,
        actualVersion: Number(current.version),
      });
    }

    const activePlan = loadActivePlan(driver, current.course_id);
    if (!activePlan || current.plan_id !== activePlan.id) {
      fail("INVALID_TASK_STATE", "任务不属于当前生效计划", {
        taskId,
        planId: current.plan_id,
        activePlanId: activePlan?.id ?? null,
      });
    }

    const pending = loadPendingQueue(driver, activePlan.id);
    const seenEpisodes = new Map<string, string>();
    for (const task of pending) {
      const existingTaskId = seenEpisodes.get(task.episodeId);
      if (existingTaskId !== undefined) {
        fail(
          "INVALID_TASK_STATE",
          "同一集存在多个 pending 任务，无法安全执行队列顺延",
          {
            planId: activePlan.id,
            episodeId: task.episodeId,
            taskIds: [existingTaskId, task.id],
          },
        );
      }
      seenEpisodes.set(task.episodeId, task.id);
    }

    const targetIndex = pending.findIndex((task) => task.id === taskId);
    if (targetIndex < 0) {
      fail("INVALID_TASK_STATE", "目标任务不在当前生效计划队列中", {
        taskId,
        planId: activePlan.id,
      });
    }
    const target = pending[targetIndex];
    const queue = [
      ...pending.slice(0, targetIndex),
      ...pending.slice(targetIndex + 1),
      target,
    ];
    const nowDate = now();
    const today = shanghaiToday(nowDate);
    const calendar: QueueCalendar = {
      dailyEpisodes: activePlan.dailyEpisodes,
      restWeekdays: activePlan.restWeekdays,
      skipDates: activePlan.skipDates,
    };
    const { assignments } = assignPendingQueue(
      queue,
      calendar,
      today,
      loadDoneEpisodesByDate(driver, current.course_id),
    );
    const timestamp = nowDate.toISOString();
    const update = driver.prepare(
      `UPDATE tasks
       SET scheduled_date = ?,
           version = version + 1,
           updated_at = ?
       WHERE id = ?
         AND plan_id = ?
         AND status = 'pending'
         AND version = ?`,
    );
    const insertEvent = driver.prepare(
      `INSERT INTO task_events
        (id,task_id,episode_id,type,payload_json,created_at)
       VALUES (?,?,?,?,?,?)`,
    );

    for (const task of queue) {
      const scheduledDate = assignments.get(task.id);
      if (scheduledDate === undefined) {
        fail("VERSION_CONFLICT", "队列重铺缺少任务日期", {
          taskId: task.id,
          planId: activePlan.id,
        });
      }
      const newVersion = task.version + 1;
      const result = update.run(
        scheduledDate,
        timestamp,
        task.id,
        activePlan.id,
        task.version,
      );
      if (result.changes !== 1) {
        fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
          taskId: task.id,
          expectedVersion: task.version,
        });
      }

      if (scheduledDate !== task.scheduledDate) {
        const payload = {
          courseId: current.course_id,
          planId: activePlan.id,
          taskId: task.id,
          oldScheduledDate: task.scheduledDate,
          newScheduledDate: scheduledDate,
          action: "defer",
          targetDate: today,
        };
        const event = insertEvent.run(
          `evt_${task.id}_defer_${newVersion}`,
          task.id,
          task.episodeId,
          "defer",
          JSON.stringify(payload),
          timestamp,
        );
        if (event.changes !== 1) {
          fail("VERSION_CONFLICT", "任务事件写入失败，请刷新后重试", {
            taskId: task.id,
            newVersion,
          });
        }
      }
    }

    return reloadTask(driver, taskId);
  });
}

export function restoreSequenceGap(
  driver: SqliteDriver,
  taskId: string,
  expectedVersion: number,
  now: () => Date,
): TaskDTO {
  validateExpectedVersion(expectedVersion);

  return driver.transaction(() => {
    const current = loadTaskRowById(driver, taskId);
    if (!current) {
      fail("TASK_NOT_FOUND", "任务不存在", { taskId });
    }
    if (Number(current.version) !== expectedVersion) {
      fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
        taskId,
        expectedVersion,
        actualVersion: Number(current.version),
      });
    }
    if (current.status !== "pending") {
      fail("INVALID_TASK_STATE", "只有 pending 任务可以修复顺序", {
        taskId,
        status: current.status,
      });
    }

    const activePlan = loadActivePlan(driver, current.course_id);
    if (!activePlan || current.plan_id !== activePlan.id) {
      fail("INVALID_TASK_STATE", "任务不属于当前生效计划", {
        taskId,
        planId: current.plan_id,
        activePlanId: activePlan?.id ?? null,
      });
    }

    const gap = getSequenceGap(driver, current.course_id);
    if (!gap) {
      return toTaskDTO(current);
    }
    if (
      gap.earlierEpisodeId !== current.episode_id ||
      gap.earlierEpisodeIndex !== Number(current.episode_ordinal) ||
      gap.repair.kind !== "restore_task" ||
      gap.repair.taskId !== taskId
    ) {
      fail("INVALID_TASK_STATE", "顺序缺口已变化，请刷新后重试", {
        taskId,
        gap,
      });
    }

    const pending = loadPendingQueue(driver, activePlan.id);
    const target = pending.find((task) => task.id === taskId);
    if (!target) {
      fail("INVALID_TASK_STATE", "目标任务不在当前生效计划队列中", {
        taskId,
        planId: activePlan.id,
      });
    }
    const queue = [
      target,
      ...pending.filter((task) => task.id !== taskId),
    ];
    const nowDate = now();
    const today = shanghaiToday(nowDate);
    const calendar: QueueCalendar = {
      dailyEpisodes: activePlan.dailyEpisodes,
      restWeekdays: activePlan.restWeekdays,
      skipDates: activePlan.skipDates,
    };
    const { assignments } = assignPendingQueue(
      queue,
      calendar,
      today,
      loadDoneEpisodesByDate(driver, current.course_id),
    );
    const timestamp = nowDate.toISOString();
    const update = driver.prepare(
      `UPDATE tasks
       SET scheduled_date = ?,
           version = version + 1,
           updated_at = ?
       WHERE id = ?
         AND plan_id = ?
         AND status = 'pending'
         AND version = ?`,
    );
    const insertEvent = driver.prepare(
      `INSERT INTO task_events
        (id,task_id,episode_id,type,payload_json,created_at)
       VALUES (?,?,?,?,?,?)`,
    );

    for (const task of queue) {
      const scheduledDate = assignments.get(task.id);
      if (scheduledDate === undefined) {
        fail("VERSION_CONFLICT", "队列重铺缺少任务日期", {
          taskId: task.id,
          planId: activePlan.id,
        });
      }
      const newVersion = task.version + 1;
      const result = update.run(
        scheduledDate,
        timestamp,
        task.id,
        activePlan.id,
        task.version,
      );
      if (result.changes !== 1) {
        fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
          taskId: task.id,
          expectedVersion: task.version,
        });
      }

      if (scheduledDate !== task.scheduledDate) {
        const payload = {
          courseId: current.course_id,
          planId: activePlan.id,
          taskId: task.id,
          oldScheduledDate: task.scheduledDate,
          newScheduledDate: scheduledDate,
          action: "sequence_restore",
          targetDate: today,
        };
        const event = insertEvent.run(
          `evt_${task.id}_sequence_restore_${newVersion}`,
          task.id,
          task.episodeId,
          "sequence_restore",
          JSON.stringify(payload),
          timestamp,
        );
        if (event.changes !== 1) {
          fail("VERSION_CONFLICT", "任务事件写入失败，请刷新后重试", {
            taskId: task.id,
            newVersion,
          });
        }
      }
    }

    return reloadTask(driver, taskId);
  });
}

export function completeTask(
  driver: SqliteDriver,
  taskId: string,
  expectedVersion: number,
  now: () => Date,
): TaskDTO {
  validateExpectedVersion(expectedVersion);
  return driver.transaction(() => {
    const current = loadTaskRowById(driver, taskId);
    if (!current) {
      fail("TASK_NOT_FOUND", "任务不存在", { taskId });
    }
    if (current.status === "done") {
      return toTaskDTO(current);
    }
    if (Number(current.version) !== expectedVersion) {
      fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
        taskId,
        expectedVersion,
        actualVersion: Number(current.version),
      });
    }
    if (current.status !== "pending") {
      fail("INVALID_TASK_STATE", "只有 pending 任务可以标记完成", {
        taskId,
        status: current.status,
      });
    }

    const nowDate = now();
    const timestamp = nowDate.toISOString();
    const result = driver
      .prepare(
        `UPDATE tasks
         SET status = 'done',
             skip_reason = NULL,
             completed_at = ?,
             completed_by = 'manual',
             completed_position_sec = NULL,
             version = version + 1,
             updated_at = ?
         WHERE id = ? AND version = ? AND status = 'pending'`,
      )
      .run(timestamp, timestamp, taskId, expectedVersion);
    if (result.changes !== 1) {
      fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
        taskId,
        expectedVersion,
      });
    }

    const watched = driver
      .prepare(
        `INSERT OR IGNORE INTO watch_records
          (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
           source,version,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        `wr_task_${taskId}`,
        current.course_id,
        current.episode_id,
        taskId,
        shanghaiToday(nowDate),
        Number(current.start_sec),
        Number(current.end_sec),
        "task",
        1,
        timestamp,
        timestamp,
      );
    if (watched.changes !== 0 && watched.changes !== 1) {
      fail("VERSION_CONFLICT", "学习历史写入异常，请重试", {
        taskId,
        changes: watched.changes,
      });
    }

    return reloadTask(driver, taskId);
  });
}

export function skipTask(
  driver: SqliteDriver,
  taskId: string,
  expectedVersion: number,
  reason?: string | null,
  now: () => Date = () => new Date(),
): TaskDTO {
  validateExpectedVersion(expectedVersion);
  const skipReason = normalizeSkipReason(reason);
  const current = loadTaskRowById(driver, taskId);
  if (!current) {
    fail("TASK_NOT_FOUND", "任务不存在", { taskId });
  }
  if (current.status === "skipped") {
    return toTaskDTO(current);
  }
  if (Number(current.version) !== expectedVersion) {
    fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
      taskId,
      expectedVersion,
      actualVersion: Number(current.version),
    });
  }
  if (current.status !== "pending") {
    fail("INVALID_TASK_STATE", "只有 pending 任务可以跳过", {
      taskId,
      status: current.status,
    });
  }

  const timestamp = now().toISOString();
  const result = driver
    .prepare(
      `UPDATE tasks
       SET status = 'skipped',
           skip_reason = ?,
           completed_at = NULL,
           completed_by = NULL,
           completed_position_sec = NULL,
           version = version + 1,
           updated_at = ?
       WHERE id = ? AND version = ? AND status = 'pending'`,
    )
    .run(skipReason, timestamp, taskId, expectedVersion);
  if (result.changes !== 1) {
    fail("VERSION_CONFLICT", "任务已被更新，请刷新后重试", {
      taskId,
      expectedVersion,
    });
  }
  return reloadTask(driver, taskId);
}
