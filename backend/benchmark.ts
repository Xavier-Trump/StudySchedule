import { performance } from "node:perf_hooks";
import { NodeSqliteDriver } from "./src/db/nodeSqlite.ts";
import { migrate } from "./src/db/migrate.ts";
import { createBackend } from "./src/index.ts";

const COURSES = 20;
const EPISODES = 500;
const DONE = 300;
const DURATION = 600;
const TODAY = "2026-11-25";
const NOW = new Date("2026-11-25T04:00:00.000Z");
const TIMESTAMP = "2026-01-01T00:00:00.000Z";
const RUNS = Number(process.env.BENCH_RUNS ?? 10);

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function seed(driver: NodeSqliteDriver): void {
  const courseSql = `INSERT INTO courses
    (id,title,source_type,source_id,source_url,cover_url,owner_name,version,
     plan_stale,created_at,updated_at,deleted_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`;
  const episodeSql = `INSERT INTO episodes
    (id,course_id,video_key,ordinal,title,bvid,cid,page,duration_sec,cover_url,
     available,excluded_from_plan,exclude_reason,first_seen_at,last_seen_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
  const planSql = `INSERT INTO plans
    (id,course_id,version,mode,daily_minutes,daily_episodes,deadline,
     max_daily_minutes,speed_milli,note_milli,rest_weekdays,skip_dates,
     start_date,status,reason,base_plan_id,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
  const taskSql = `INSERT INTO tasks
    (id,course_id,plan_id,plan_version,episode_id,planned_date,scheduled_date,
     start_sec,end_sec,planned_minutes,status,skip_reason,completed_at,
     completed_by,completed_position_sec,version,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
  const historySql = `INSERT INTO watch_records
    (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,source,
     version,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`;
  const insertCourse = driver.prepare(courseSql);
  const insertEpisode = driver.prepare(episodeSql);
  const insertPlan = driver.prepare(planSql);
  const insertTask = driver.prepare(taskSql);
  const insertHistory = driver.prepare(historySql);

  driver.transaction(() => {
    for (let c = 0; c < COURSES; c += 1) {
      const courseId = `bench_c${c}`;
      const planId = `bench_p${c}`;
      insertCourse.run(courseId, `Benchmark ${c}`, "manual", courseId, null,
        null, null, 1, 0, TIMESTAMP, TIMESTAMP, null);
      insertPlan.run(planId, courseId, 1, "daily_minutes", 120, null, null,
        null, 1000, 1000, "[7]", "[]", "2026-10-01", "active", null, null,
        TIMESTAMP);
      for (let index = 1; index <= EPISODES; index += 1) {
        const episodeId = `${courseId}_e${index}`;
        insertEpisode.run(episodeId, courseId, `${courseId}:${index}`, index,
          `第 ${index} 集`, null, null, null, DURATION, null, 1, 0, null,
          TIMESTAMP, TIMESTAMP);
        const done = index <= DONE;
        const scheduled = done
          ? addDays(TODAY, -((index - 1) % 30))
          : addDays(TODAY, (index - DONE - 1) % 20);
        const taskId = `bench_t${c}_${index}`;
        insertTask.run(taskId, courseId, planId, 1, episodeId, scheduled,
          scheduled, 0, DURATION, 10, done ? "done" : "pending", null,
          done ? `${scheduled}T04:00:00.000Z` : null, done ? "manual" : null,
          null, 1, TIMESTAMP, TIMESTAMP);
        if (done) {
          insertHistory.run(`bench_wr${c}_${index}`, courseId, episodeId,
            taskId, scheduled, 0, DURATION, "task", 1, TIMESTAMP, TIMESTAMP);
        }
      }
    }
  });
}

function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface Case {
  name: string;
  run: () => unknown;
  check: (value: unknown) => boolean;
}

const driver = new NodeSqliteDriver();
migrate(driver, { now: () => new Date(TIMESTAMP) });
seed(driver);
const backend = createBackend(driver, { now: () => new Date(NOW) });
const cases: Case[] = [
  { name: "day.get", run: () => backend.day.get(TODAY),
    check: (value) => (value as { tasks: unknown[] }).tasks.length > 0 },
  { name: "calendar.get (month)",
    run: () => backend.calendar.get("2026-11-01", "2026-11-30"),
    check: (value) => (value as { days: unknown[] }).days.length === 30 },
  { name: "history.get", run: () => backend.history.get(addDays(TODAY, -29), TODAY),
    check: (value) => (value as { days: Array<{ entries: unknown[] }> })
      .days.reduce((sum, day) => sum + day.entries.length, 0) >= 5000 },
  { name: "stats.get", run: () => backend.stats.get(),
    check: (value) => (value as { courses: unknown[] }).courses.length === COURSES },
  { name: "analytics.get(null,30)", run: () => backend.analytics.get(null, 30),
    check: (value) => (value as { windowDays: number }).windowDays === 30 },
];

const results = cases.map((item) => {
  const samples: number[] = [];
  let value: unknown;
  for (let run = 0; run < RUNS; run += 1) {
    const started = performance.now();
    value = item.run();
    samples.push(performance.now() - started);
  }
  if (!item.check(value)) throw new Error(`${item.name} returned invalid data`);
  return {
    name: item.name,
    medianMs: Number(median(samples).toFixed(2)),
    maxMs: Number(Math.max(...samples).toFixed(2)),
    samplesMs: samples.map((sample) => Number(sample.toFixed(2))),
  };
});

console.log(JSON.stringify({
  runtime: { node: process.version, platform: process.platform, arch: process.arch },
  dataset: {
    courses: COURSES, episodes: COURSES * EPISODES, tasks: COURSES * EPISODES,
    doneTasks: COURSES * DONE, pendingTasks: COURSES * (EPISODES - DONE),
    historyRecords: COURSES * DONE, sqlite: ":memory:", runs: RUNS,
  },
  results,
}, null, 2));
driver.close();
