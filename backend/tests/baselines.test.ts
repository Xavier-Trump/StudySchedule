import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { createBackend } from "../src/index.ts";
import { BackendError } from "../src/errors.ts";
import { createHistoryService } from "../src/services/history.ts";
import {
  createBaselineService,
  loadWatchedCompletelyEpisodeIds,
  parseBaselineRanges,
} from "../src/services/baselines.ts";
import {
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
} from "./helpers.ts";

const NOW = new Date("2026-11-25T04:00:00.000Z");
const DATE = "2026-11-25";
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function createBaselineTestDb() {
  const driver = createTestDb();
  driver.exec(`
    CREATE TABLE IF NOT EXISTS episode_baselines (
      episode_id TEXT PRIMARY KEY REFERENCES episodes(id),
      duration_sec INTEGER NOT NULL
    )
  `);
  return driver;
}

function seedEpisodes(
  driver: ReturnType<typeof createTestDb>,
  courseId: string,
  count: number,
  durationSec = 600,
): void {
  for (let ordinal = 1; ordinal <= count; ordinal += 1) {
    insertEpisode(driver, `${courseId}_e${ordinal}`, courseId, {
      ordinal,
      title: `第 ${ordinal} 集`,
      durationSec,
    });
  }
}

function count(driver: ReturnType<typeof createTestDb>, table: string): number {
  return Number(
    (
      driver.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get<{
        count: number;
      }>()
    )?.count ?? 0,
  );
}

function courseState(
  driver: ReturnType<typeof createTestDb>,
  courseId: string,
): { version: number; plan_stale: number } {
  return (
    driver
      .prepare("SELECT version, plan_stale FROM courses WHERE id = ?")
      .get<{ version: number; plan_stale: number }>(courseId) ?? {
      version: 0,
      plan_stale: 0,
    }
  );
}

function expectCode(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) => {
    assert.equal(error instanceof BackendError, true);
    assert.equal((error as BackendError).code, code);
    return true;
  });
}

test("B5 范围解析合并重叠区间，78 集样例与 80 集样例计数正确", () => {
  assert.deepEqual(parseBaselineRanges("1–30,25–48,51–80").ranges, [
    { start: 1, end: 48 },
    { start: 51, end: 80 },
  ]);
  assert.deepEqual(parseBaselineRanges("已看到第 30 集").ranges, [
    { start: 1, end: 30 },
  ]);
  assert.deepEqual(parseBaselineRanges("10-12,1-2,3-4").ranges, [
    { start: 1, end: 4 },
    { start: 10, end: 12 },
  ]);
  assert.equal(parseBaselineRanges("1--3,2-1,abc").invalidInputs.length, 3);

  const driver = createBaselineTestDb();
  insertCourse(driver, "course_b5");
  seedEpisodes(driver, "course_b5", 200);
  const service = createBaselineService(driver, () => new Date(NOW));

  try {
    const preview = service.preview("course_b5", {
      mode: "dated",
      rangeText: "1–30,25–48,51–80",
      watchedOn: DATE,
      expectedVersion: 1,
    });
    assert.deepEqual(preview.ranges, [
      { start: 1, end: 48 },
      { start: 51, end: 80 },
    ]);
    assert.equal(preview.validCount, 78);
    assert.equal(preview.newCount, 78);
    assert.equal(preview.existingCount, 0);
    assert.equal(preview.unavailableCount, 0);
    assert.equal(preview.outOfRangeCount, 0);
    assert.equal(preview.remainingCount, 122);
    assert.equal(preview.canApply, true);
    assert.ok(preview.changeId);

    const first80 = service.preview("course_b5", {
      mode: "dated",
      rangeText: "1-80",
      watchedOn: DATE,
      expectedVersion: 1,
    });
    assert.equal(first80.newCount, 80);
    assert.equal(first80.remainingCount, 120);

    assert.equal(count(driver, "watch_records"), 0);
    assert.equal(count(driver, "episode_baselines"), 0);
    assert.equal(courseState(driver, "course_b5").version, 1);
    assert.equal(courseState(driver, "course_b5").plan_stale, 0);

    if (preview.changeId === null) throw new Error("missing changeId");
    assert.equal(service.cancel(first80.changeId as string), true);
    expectCode(() => service.apply(first80.changeId as string), "PREVIEW_EXPIRED");

    const applied = service.apply(preview.changeId);
    assert.equal(applied.applied, true);
    assert.equal(applied.appliedCount, 78);
    assert.equal(applied.courseVersion, 2);
    assert.equal(count(driver, "watch_records"), 78);
    assert.equal(count(driver, "episode_baselines"), 0);
    assert.equal(courseState(driver, "course_b5").version, 2);

    const records = driver
      .prepare(
        `SELECT e.ordinal
         FROM watch_records w
         JOIN episodes e ON e.id = w.episode_id
         WHERE w.course_id = ?
           AND w.source = 'manual'
           AND w.start_sec = 0
           AND w.end_sec = e.duration_sec
           AND w.watched_on = ?
         ORDER BY e.ordinal`,
      )
      .all<{ ordinal: number }>("course_b5", DATE)
      .map((row) => Number(row.ordinal));
    assert.equal(records.length, 78);
    assert.equal(records.includes(49), false);
    assert.equal(records.includes(50), false);
    assert.equal(records.at(-1), 80);

    const again = service.preview("course_b5", {
      mode: "dated",
      rangeText: "1–30,25–48,51–80",
      watchedOn: DATE,
      expectedVersion: 2,
    });
    assert.equal(again.newCount, 0);
    assert.equal(again.existingCount, 78);
    assert.equal(again.remainingCount, 122);
    const noop = service.apply(again.changeId as string);
    assert.equal(noop.applied, false);
    assert.equal(noop.appliedCount, 0);
    assert.equal(noop.courseVersion, 2);
    assert.equal(count(driver, "watch_records"), 78);

    expectCode(() => service.apply(preview.changeId as string), "PREVIEW_EXPIRED");
  } finally {
    driver.close();
  }
});

test("B5 已有记录保留日期，不可用/零时长/排除与越界逐项说明", () => {
  const driver = createBaselineTestDb();
  insertCourse(driver, "course_mixed");
  insertEpisode(driver, "mixed_e1", "course_mixed", {
    ordinal: 1,
    title: "已经有记录",
    durationSec: 100,
  });
  insertEpisode(driver, "mixed_e2", "course_mixed", {
    ordinal: 2,
    title: "不可用",
    durationSec: 100,
    available: 0,
  });
  insertEpisode(driver, "mixed_e3", "course_mixed", {
    ordinal: 3,
    title: "零时长",
    durationSec: 0,
  });
  insertEpisode(driver, "mixed_e4", "course_mixed", {
    ordinal: 4,
    title: "被排除",
    durationSec: 100,
    excludedFromPlan: 1,
  });
  insertEpisode(driver, "mixed_e5", "course_mixed", {
    ordinal: 5,
    title: "新增一",
    durationSec: 100,
  });
  insertEpisode(driver, "mixed_e6", "course_mixed", {
    ordinal: 6,
    title: "新增二",
    durationSec: 100,
  });
  const history = createHistoryService(driver, () => new Date(NOW));
  const existing = history.addManual("course_mixed", "mixed_e1", "2026-11-20");
  const before = courseState(driver, "course_mixed");
  const service = createBaselineService(driver, () => new Date(NOW));

  try {
    assert.equal(before.version, 2);
    const preview = service.preview("course_mixed", {
      mode: "dated",
      rangeText: "1-20",
      watchedOn: DATE,
      expectedVersion: 2,
    });
    assert.equal(preview.validCount, 3);
    assert.equal(preview.newCount, 2);
    assert.equal(preview.existingCount, 1);
    assert.equal(preview.unavailableCount, 3);
    assert.equal(preview.outOfRangeCount, 14);
    assert.equal(preview.remainingCount, 3);
    assert.deepEqual(
      preview.existingEpisodes.map((episode) => [
        episode.episodeId,
        episode.watchedOn,
        episode.source,
      ]),
      [["mixed_e1", "2026-11-20", "manual"]],
    );
    assert.deepEqual(
      preview.unavailableEpisodes.map((episode) => episode.reasons),
      [
        ["EPISODE_UNAVAILABLE"],
        ["EPISODE_ZERO_DURATION"],
        ["EPISODE_EXCLUDED"],
      ],
    );
    assert.deepEqual(preview.outOfRange, [
      { start: 7, end: 20, count: 14 },
    ]);

    const applied = service.apply(preview.changeId as string);
    assert.equal(applied.appliedCount, 2);
    assert.equal(courseState(driver, "course_mixed").version, 3);
    assert.equal(courseState(driver, "course_mixed").plan_stale, 0);
    assert.equal(count(driver, "watch_records"), 3);
    assert.equal(count(driver, "episode_baselines"), 0);

    const original = driver
      .prepare(
        `SELECT id, watched_on FROM watch_records
         WHERE course_id = ? AND episode_id = ?`,
      )
      .all<{ id: string; watched_on: string }>(
        "course_mixed",
        existing.episodeId,
      );
    assert.equal(original.length, 1);
    assert.equal(original[0].watched_on, "2026-11-20");
    assert.equal(original[0].id, existing.id);

    const state = service.list("course_mixed");
    assert.equal(state.baselineCount, 3);
    assert.equal(state.entries.length, 3);
    assert.equal(
      state.entries.find((entry) => entry.episodeId === "mixed_e1")?.watchedOn,
      "2026-11-20",
    );
  } finally {
    driver.close();
  }
});

test("B5 日期未知模式只写 episode_baselines，支持列表和明确撤回", () => {
  const driver = createBaselineTestDb();
  insertCourse(driver, "course_unknown");
  seedEpisodes(driver, "course_unknown", 5, 321);
  insertPlan(driver, "unknown_plan", "course_unknown", {
    mode: "daily_episodes",
    dailyEpisodes: 2,
  });
  const service = createBaselineService(driver, () => new Date(NOW));

  try {
    const preview = service.preview("course_unknown", {
      mode: "unknown_date",
      rangeText: "1-3",
      expectedVersion: 1,
    });
    assert.equal(preview.watchedOn, null);
    assert.equal(preview.newCount, 3);
    assert.equal(preview.remainingCount, 2);
    assert.equal(count(driver, "episode_baselines"), 0);

    const applied = service.apply(preview.changeId as string);
    assert.equal(applied.appliedCount, 3);
    assert.equal(applied.courseVersion, 2);
    assert.equal(applied.planStale, true);
    assert.equal(count(driver, "episode_baselines"), 3);
    assert.equal(count(driver, "watch_records"), 0);
    assert.deepEqual(
      driver
        .prepare(
          "SELECT episode_id, duration_sec FROM episode_baselines ORDER BY episode_id",
        )
        .all<{ episode_id: string; duration_sec: number }>()
        .map((row) => [row.episode_id, Number(row.duration_sec)]),
      [
        ["course_unknown_e1", 321],
        ["course_unknown_e2", 321],
        ["course_unknown_e3", 321],
      ],
    );
    assert.deepEqual(
      [...loadWatchedCompletelyEpisodeIds(driver, "course_unknown")].sort(),
      ["course_unknown_e1", "course_unknown_e2", "course_unknown_e3"],
    );

    const state = service.list("course_unknown");
    assert.equal(state.baselineCount, 3);
    assert.equal(state.unknownDateEntries.length, 3);
    assert.equal(state.unknownDateEntries[0].watchedOn, null);

    const same = service.preview("course_unknown", {
      mode: "unknown_date",
      rangeText: "1-3",
      expectedVersion: 2,
    });
    assert.equal(same.newCount, 0);
    assert.equal(same.existingCount, 3);
    assert.equal(service.apply(same.changeId as string).appliedCount, 0);
    assert.equal(courseState(driver, "course_unknown").version, 2);

    const withdrawn = service.withdraw("course_unknown", "course_unknown_e2", 2);
    assert.equal(withdrawn.withdrawn, true);
    assert.equal(withdrawn.courseVersion, 3);
    assert.equal(withdrawn.planStale, true);
    assert.equal(count(driver, "episode_baselines"), 2);

    const repeated = service.withdraw("course_unknown", "course_unknown_e2", 3);
    assert.equal(repeated.withdrawn, false);
    assert.equal(repeated.courseVersion, 3);
    expectCode(
      () => service.withdraw("course_unknown", "course_unknown_e2", 2),
      "VERSION_CONFLICT",
    );
    assert.equal(count(driver, "episode_baselines"), 2);
  } finally {
    driver.close();
  }
});

test("B5 预览取消、过期、跨日与版本冲突均不写库", () => {
  const driver = createBaselineTestDb();
  insertCourse(driver, "course_expire");
  seedEpisodes(driver, "course_expire", 3, 60);
  let current = new Date(NOW);
  const service = createBaselineService(driver, () => new Date(current));

  try {
    const cancelled = service.preview("course_expire", {
      mode: "dated",
      rangeText: "1-2",
      watchedOn: DATE,
    });
    assert.equal(service.cancel(cancelled.changeId as string), true);
    assert.equal(service.cancel(cancelled.changeId as string), false);
    expectCode(() => service.apply(cancelled.changeId as string), "PREVIEW_EXPIRED");

    const expiring = service.preview("course_expire", {
      mode: "dated",
      rangeText: "1-2",
      watchedOn: DATE,
    });
    current = new Date(NOW.getTime() + 10 * 60 * 1000);
    expectCode(() => service.apply(expiring.changeId as string), "PREVIEW_EXPIRED");

    current = new Date(NOW);
    const stale = service.preview("course_expire", {
      mode: "dated",
      rangeText: "1-2",
      watchedOn: DATE,
      expectedVersion: 1,
    });
    driver
      .prepare("UPDATE courses SET version = version + 1 WHERE id = ?")
      .run("course_expire");
    expectCode(() => service.apply(stale.changeId as string), "VERSION_CONFLICT");
    assert.equal(count(driver, "watch_records"), 0);
    assert.equal(count(driver, "episode_baselines"), 0);
    assert.equal(courseState(driver, "course_expire").version, 2);

    expectCode(
      () =>
        service.preview("course_expire", {
          mode: "dated",
          rangeText: "1",
          watchedOn: DATE,
          expectedVersion: 1,
        }),
      "VERSION_CONFLICT",
    );

    const invalid = service.preview("course_expire", {
      mode: "unknown_date",
      rangeText: "1--3, 2-1, abc, 0",
      expectedVersion: 2,
    });
    assert.equal(invalid.changeId, null);
    assert.equal(invalid.canApply, false);
    assert.equal(invalid.invalidInputs.length, 4);
    assert.equal(invalid.newCount, 0);
    assert.equal(count(driver, "episode_baselines"), 0);
  } finally {
    driver.close();
  }
});

test("B5 两模式中途写入失败时整批回滚，修复后同凭证可安全重试", () => {
  for (const mode of ["dated", "unknown_date"] as const) {
    const driver = createBaselineTestDb();
    insertCourse(driver, "course_atomic");
    seedEpisodes(driver, "course_atomic", 3, 60);
    const service = createBaselineService(driver, () => new Date(NOW));
    try {
      const preview = service.preview("course_atomic", {
        mode,
        rangeText: "1-3",
        ...(mode === "dated" ? { watchedOn: DATE } : {}),
      });
      if (mode === "unknown_date") {
        driver.exec(`
          CREATE TRIGGER fail_baseline BEFORE INSERT ON episode_baselines
          WHEN NEW.episode_id = 'course_atomic_e2'
          BEGIN SELECT RAISE(ABORT, 'forced baseline failure'); END
        `);
      } else {
        driver.exec(`
          CREATE TRIGGER fail_watch BEFORE INSERT ON watch_records
          WHEN NEW.episode_id = 'course_atomic_e2'
          BEGIN SELECT RAISE(ABORT, 'forced watch failure'); END
        `);
      }

      assert.throws(() => service.apply(preview.changeId as string));
      assert.equal(count(driver, "watch_records"), 0);
      assert.equal(count(driver, "episode_baselines"), 0);
      assert.equal(courseState(driver, "course_atomic").version, 1);

      if (mode === "unknown_date") {
        driver.exec("DROP TRIGGER fail_baseline");
      } else {
        driver.exec("DROP TRIGGER fail_watch");
      }
      const retried = service.apply(preview.changeId as string);
      assert.equal(retried.appliedCount, 3);
      assert.equal(courseState(driver, "course_atomic").version, 2);
    } finally {
      driver.close();
    }
  }
});

test("B5 时长缩短后旧 manual 不再算基线，可按当前时长重新补记且保留旧历史", () => {
  const driver = createBaselineTestDb();
  insertCourse(driver, "course_shortened");
  seedEpisodes(driver, "course_shortened", 1, 600);
  let current = new Date(NOW);
  const backend = createBackend(driver, {
    now: () => new Date(current),
    sha256,
  });

  try {
    const first = backend.history.addManual(
      "course_shortened",
      "course_shortened_e1",
      "2026-11-20",
    );
    assert.equal(backend.baselines.list("course_shortened").baselineCount, 1);
    const oldRecord = driver
      .prepare("SELECT * FROM watch_records WHERE id = ?")
      .get<Record<string, unknown>>(first.id);
    assert.ok(oldRecord);

    driver
      .prepare("UPDATE episodes SET duration_sec = 300 WHERE id = ?")
      .run("course_shortened_e1");
    driver
      .prepare("UPDATE courses SET version = version + 1 WHERE id = ?")
      .run("course_shortened");
    current = new Date(NOW.getTime() + 1000);

    assert.equal(backend.baselines.list("course_shortened").baselineCount, 0);
    assert.equal(backend.stats.get().totalDurationSec, 300);
    const preview = backend.baselines.preview("course_shortened", {
      mode: "dated",
      rangeText: "1",
      watchedOn: "2026-11-20",
      expectedVersion: 3,
    });
    assert.equal(preview.existingCount, 0);
    assert.equal(preview.newCount, 1);

    const applied = backend.baselines.apply(preview.changeId as string);
    assert.equal(applied.appliedCount, 1);
    assert.equal(applied.courseVersion, 4);
    assert.equal(count(driver, "watch_records"), 2);
    assert.equal(backend.baselines.list("course_shortened").baselineCount, 1);
    assert.equal(backend.stats.get().totalDurationSec, 300);
    const entries = backend.history.get("2026-11-20", "2026-11-20").days[0]
      .entries;
    assert.equal(entries.length, 2);
    const oldEntry = entries.find((entry) => entry.id === first.id);
    const newEntry = entries.find((entry) => entry.id !== first.id);
    assert.equal(oldEntry?.endSec, 600);
    assert.equal(newEntry?.startSec, 0);
    assert.equal(newEntry?.endSec, 300);
    assert.deepEqual(
      driver.prepare("SELECT * FROM watch_records WHERE id = ?").get(first.id),
      oldRecord,
    );
  } finally {
    driver.close();
  }
});

test("恢复后缓存的 baselines 代理调用新实例，旧基线预览失效", () => {
  const driver = createBaselineTestDb();
  insertCourse(driver, "course_proxy");
  seedEpisodes(driver, "course_proxy", 1, 600);
  const backend = createBackend(driver, {
    now: () => new Date(NOW),
    sha256,
  });

  try {
    const cached = backend.baselines;
    const oldPreview = cached.preview("course_proxy", {
      mode: "unknown_date",
      rangeText: "1",
    });
    const snapshot = backend.backup.exportJson();
    const restore = backend.backup.preview(snapshot);
    backend.backup.apply(restore.changeId);

    assert.equal(backend.baselines, cached);
    expectCode(
      () => cached.apply(oldPreview.changeId as string),
      "PREVIEW_EXPIRED",
    );
    assert.equal(backend.baselines.list("course_proxy").baselineCount, 0);

    const fresh = cached.preview("course_proxy", {
      mode: "unknown_date",
      rangeText: "1",
    });
    assert.equal(cached.apply(fresh.changeId as string).appliedCount, 1);
  } finally {
    driver.close();
  }
});
