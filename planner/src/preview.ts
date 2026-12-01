import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.ts";
import type { PlannerInput } from "./types.ts";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(object).sort()) {
      result[key] = canonicalize(object[key]);
    }
    return result;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function computePreviewHash(input: PlannerInput): string {
  const params = input.params;
  const tasks = input.course.episodes
    .flatMap((episode) =>
      (episode.tasks ?? []).map((task) => ({
        id: task.id,
        status: task.status,
        version: task.version ?? 1,
        scheduledDate: task.scheduledDate ?? null,
        startSec: task.startSec,
        endSec: task.endSec,
      })),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const episodes = input.course.episodes
    .map((episode) => ({
      id: episode.id,
      ordinal: episode.ordinal,
      durationSec: episode.durationSec,
      available: episode.available !== false,
      excludedFromPlan: episode.excludedFromPlan === true,
      positionSec: episode.positionSec ?? 0,
      positionUpdatedAt: episode.positionUpdatedAt ?? null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const material = {
    previewDate: input.today,
    courseId: input.course.id,
    courseVersion: input.course.version ?? 1,
    basePlanVersion: input.course.activePlanVersion ?? null,
    params: {
      mode: params.mode,
      dailyMinutes: params.dailyMinutes ?? null,
      dailyEpisodes: params.dailyEpisodes ?? null,
      deadline: params.deadline ?? null,
      maxDailyMinutes: params.maxDailyMinutes ?? null,
      speed: params.speed,
      noteFactor: params.noteFactor,
      startDate: params.startDate,
      restWeekdays: [...params.restWeekdays],
      skipDates: [...params.skipDates],
    },
    positionPolicy: input.positionPolicy ?? "replan_full",
    tasks,
    episodes,
  };
  return createHash("sha256").update(canonicalJson(material)).digest("hex");
}

interface PreviewEntry {
  hash: string;
  previewDate: string;
  expiresAt: number;
  consumedByKey: string | null;
  consumedAt: number | null;
  result: unknown;
}

const PREVIEW_TTL_MS = 10 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export class PreviewRegistry {
  private entries = new Map<string, PreviewEntry>();

  issue(
    input: PlannerInput,
    now: Date = new Date(),
  ): { changeId: string; expiresAt: string } {
    const changeId = `chg_${randomUUID()}`;
    const expiresAt = now.getTime() + PREVIEW_TTL_MS;
    this.entries.set(changeId, {
      hash: computePreviewHash(input),
      previewDate: input.today,
      expiresAt,
      consumedByKey: null,
      consumedAt: null,
      result: null,
    });
    return { changeId, expiresAt: new Date(expiresAt).toISOString() };
  }

  private getUsable(
    changeId: string,
    input: PlannerInput,
    now: Date,
  ): PreviewEntry {
    const entry = this.entries.get(changeId);
    if (!entry) fail("PREVIEW_EXPIRED", "预览不存在或已失效");
    if (now.getTime() > entry.expiresAt) {
      fail("PREVIEW_EXPIRED", "预览已超过 10 分钟");
    }
    if (entry.previewDate !== input.today) {
      fail("PREVIEW_EXPIRED", "预览已跨日");
    }
    if (entry.hash !== computePreviewHash(input)) {
      fail("PREVIEW_EXPIRED", "预览后输入已变化");
    }
    return entry;
  }

  apply(
    changeId: string,
    idempotencyKey: string,
    input: PlannerInput,
    now: Date = new Date(),
  ): { replayed: boolean; result: unknown } {
    const existing = this.entries.get(changeId);
    if (
      existing &&
      existing.consumedByKey === idempotencyKey &&
      existing.consumedAt !== null &&
      existing.result !== null
    ) {
      if (now.getTime() > existing.consumedAt + IDEMPOTENCY_TTL_MS) {
        fail("PREVIEW_EXPIRED", "幂等记录已超过 24 小时");
      }
      if (existing.hash !== computePreviewHash(input)) {
        fail("IDEMPOTENCY_CONFLICT", "同一幂等键不能用于不同请求体");
      }
      return { replayed: true, result: existing.result };
    }
    const entry = this.getUsable(changeId, input, now);
    if (entry.consumedByKey !== null) {
      if (entry.consumedByKey === idempotencyKey) {
        return { replayed: true, result: entry.result };
      }
      fail("PREVIEW_EXPIRED", "该 changeId 已被另一个幂等键消费");
    }
    entry.consumedByKey = idempotencyKey;
    entry.consumedAt = now.getTime();
    entry.result = { changeId, applied: true };
    return { replayed: false, result: entry.result };
  }
}
