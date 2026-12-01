import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const docsPath = new URL("../../docs/schedule-spec.md", import.meta.url);
const spec = readFileSync(docsPath, "utf8");
const sqlBlocks = [...spec.matchAll(/```sql\r?\n([\s\S]*?)```/g)].map(
  (match) => match[1],
);
const ddl = sqlBlocks.find((block) => block.includes("CREATE TABLE plans"));
if (!ddl) throw new Error("schedule-spec.md 中找不到 plans DDL");

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(ddl);
  db.prepare(
    `INSERT INTO courses
      (id,title,source_type,source_id,source_url,owner_name,version,plan_stale,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "c1",
    "测试课程",
    "manual",
    "",
    "",
    "",
    1,
    0,
    "2026-11-25T00:00:00+08:00",
    "2026-11-25T00:00:00+08:00",
  );
  return db;
}

const basePlan = {
  id: "p1",
  course_id: "c1",
  version: 1,
  speed_milli: 1000,
  note_milli: 1000,
  rest_weekdays: "[]",
  skip_dates: "[]",
  start_date: "2026-11-25",
  status: "active",
  created_at: "2026-11-25T00:00:00+08:00",
};

function insertPlan(
  db: DatabaseSync,
  values: Record<string, unknown>,
): void {
  const row = { ...basePlan, ...values };
  const columns = Object.keys(row);
  db.prepare(
    `INSERT INTO plans (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
  ).run(...columns.map((column) => row[column] as string | number | null));
}

test("黄金 38：计划模式字段互斥由表级 CHECK 强制", () => {
  const db = freshDb();
  insertPlan(db, { mode: "daily_minutes", daily_minutes: 60 });
  db.exec("DELETE FROM plans");
  insertPlan(db, { mode: "daily_episodes", daily_episodes: 2 });
  db.exec("DELETE FROM plans");
  insertPlan(db, {
    mode: "deadline",
    daily_minutes: 90,
    deadline: "2026-12-20",
    max_daily_minutes: 90,
  });
  db.exec("DELETE FROM plans");

  assert.throws(
    () =>
      insertPlan(db, {
        mode: "daily_episodes",
        daily_minutes: 90,
        daily_episodes: 2,
      }),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      insertPlan(db, {
        mode: "daily_minutes",
        daily_minutes: 60,
        max_daily_minutes: 90,
      }),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      insertPlan(db, {
        mode: "deadline",
        daily_minutes: 90,
        deadline: "2026-12-20",
      }),
    /CHECK constraint failed/,
  );
});

test("task_supersessions.new_task_id 唯一，禁止新任务双来源", () => {
  const db = freshDb();
  insertPlan(db, { mode: "daily_minutes", daily_minutes: 60 });
  db.prepare(
    `INSERT INTO episodes
      (id,course_id,video_key,ordinal,title,duration_sec,first_seen_at,last_seen_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    "e1",
    "c1",
    "BV1:1",
    1,
    "第1集",
    600,
    "2026-11-25",
    "2026-11-25",
  );
  const insertTask = db.prepare(
    `INSERT INTO tasks
      (id,course_id,plan_id,plan_version,episode_id,planned_date,scheduled_date,start_sec,end_sec,planned_minutes,status,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const ids = ["t1", "t2", "t3"];
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    const start = index * 100;
    insertTask.run(
      id,
      "c1",
      "p1",
      1,
      "e1",
      "2026-11-25",
      "2026-11-25",
      start,
      start + 100,
      10,
      "pending",
      "2026-11-25",
      "2026-11-25",
    );
  }
  db.prepare(
    "INSERT INTO task_supersessions (old_task_id,new_task_id,reason,created_at) VALUES (?,?,?,?)",
  ).run("t1", "t3", "REPLAN", "2026-11-25");
  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO task_supersessions (old_task_id,new_task_id,reason,created_at) VALUES (?,?,?,?)",
        )
        .run("t2", "t3", "REPLAN", "2026-11-25"),
    /UNIQUE constraint failed/,
  );
});
