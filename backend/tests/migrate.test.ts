import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeSqliteDriver } from "../src/db/nodeSqlite.ts";
import { migrate } from "../src/db/migrate.ts";
import {
  DATE,
  TIMESTAMP,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

test("迁移可重复执行，schema_migrations 只记录一次", () => {
  const driver = new NodeSqliteDriver();
  const first = migrate(driver, {
    now: () => new Date(TIMESTAMP),
  });
  const second = migrate(driver, {
    now: () => new Date("2026-12-01T00:00:00+08:00"),
  });

  assert.deepEqual(first.appliedVersions, [1, 2, 3]);
  assert.deepEqual(second.appliedVersions, []);
  assert.equal(first.currentVersion, 3);
  assert.equal(second.currentVersion, 3);

  const rows = driver
    .prepare("SELECT version, applied_at FROM schema_migrations")
    .all<{ version: number; applied_at: string }>();
  assert.equal(rows.length, 3);
  assert.equal(rows[2].version, 3);
  assert.equal(rows[0].version, 1);
  assert.equal(rows[0].applied_at, new Date(TIMESTAMP).toISOString());
  assert.equal(rows[1].version, 2);

  const tables = new Set(
    driver
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all<{ name: string }>()
      .map((row) => row.name),
  );
  for (const required of [
    "courses",
    "episodes",
    "plans",
    "tasks",
    "task_supersessions",
    "episode_progress",
    "task_events",
    "watch_records",
    "settings",
    "schema_migrations",
    "episode_baselines",
  ]) {
    assert.equal(tables.has(required), true, `missing table ${required}`);
  }
  driver.close();
});

test("foreign_keys 开启，外键行为符合 DDL，软删除不清除任务", () => {
  const driver = createTestDb();
  assert.equal(
    Number(
      driver.prepare("PRAGMA foreign_keys").get<{ foreign_keys: number }>()
        ?.foreign_keys,
    ),
    1,
  );

  insertCourse(driver, "c1");
  insertEpisode(driver, "e1", "c1");
  insertPlan(driver, "p1", "c1");
  insertTask(driver, "t1", "c1", "p1", "e1", 0, 60);

  assert.throws(
    () => driver.prepare("DELETE FROM courses WHERE id = ?").run("c1"),
    /FOREIGN KEY constraint failed/i,
  );
  assert.throws(
    () => driver.prepare("DELETE FROM episodes WHERE id = ?").run("e1"),
    /FOREIGN KEY constraint failed/i,
  );
  assert.throws(
    () =>
      driver
        .prepare(
          `INSERT INTO episodes
            (id,course_id,video_key,ordinal,title,duration_sec,
             first_seen_at,last_seen_at)
           VALUES (?,?,?,?,?,?,?,?)`,
        )
        .run("e_bad", "missing", "bad:1", 9, "bad", 60, TIMESTAMP, TIMESTAMP),
    /FOREIGN KEY constraint failed/i,
  );

  driver
    .prepare("UPDATE courses SET deleted_at = ? WHERE id = ?")
    .run(TIMESTAMP, "c1");
  assert.equal(
    Number(
      driver
        .prepare("SELECT COUNT(*) AS count FROM tasks WHERE id = ?")
        .get<{ count: number }>("t1")?.count,
    ),
    1,
  );
  driver.close();
});

test("文件型数据库启用 WAL 与 busy_timeout", () => {
  const directory = mkdtempSync(join(tmpdir(), "kaoyan-backend-"));
  const path = join(directory, "test.db");
  const driver = new NodeSqliteDriver(path);
  try {
    migrate(driver);
    const journal = driver
      .prepare("PRAGMA journal_mode")
      .get<{ journal_mode: string }>();
    const timeout = driver
      .prepare("PRAGMA busy_timeout")
      .get<{ timeout: number }>();
    assert.equal(journal?.journal_mode.toLowerCase(), "wal");
    assert.equal(Number(timeout?.timeout), 5000);
  } finally {
    driver.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("迁移内的 DDL 与 schema_migrations 同事务", () => {
  const driver = new NodeSqliteDriver();
  const original = driver.exec.bind(driver);
  let failed = false;
  driver.exec = (sql: string) => {
    if (!failed && sql.includes("CREATE TABLE IF NOT EXISTS plans")) {
      failed = true;
      throw new Error("simulated migration failure");
    }
    original(sql);
  };

  assert.throws(() => migrate(driver), /simulated migration failure/);
  const tables = driver
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('courses','schema_migrations','plans')",
    )
    .all<{ name: string }>();
  assert.deepEqual(tables, []);
  driver.close();
});

test("软删除课程的任务仍保留在库中", () => {
  const driver = createTestDb();
  insertCourse(driver, "c1", { deletedAt: TIMESTAMP });
  insertEpisode(driver, "e1", "c1");
  insertPlan(driver, "p1", "c1");
  insertTask(driver, "t1", "c1", "p1", "e1", 0, 60, {
    scheduledDate: DATE,
  });
  const task = driver
    .prepare("SELECT id FROM tasks WHERE id = ?")
    .get<{ id: string }>("t1");
  assert.equal(task?.id, "t1");
  driver.close();
});
