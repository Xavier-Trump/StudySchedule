import type { SqliteDriver, SqliteRow, SqlValue } from "../db/driver.ts";
import { LATEST_SCHEMA_VERSION, SCHEMA_V1_SQL, SCHEMA_V2_SQL, SCHEMA_V3_SQL } from "../db/schema.ts";
import { assertDate, shanghaiToday } from "../dates.ts";
import { fail, isBackendError } from "../errors.ts";
import { PREVIEW_TOKEN_TTL_MS } from "./previewTokenStore.ts";

export const BACKUP_SCHEMA_VERSION = LATEST_SCHEMA_VERSION;
const tables = {
  courses: "courses",
  episodes: "episodes",
  plans: "plans",
  tasks: "tasks",
  taskSupersessions: "task_supersessions",
  watchRecords: "watch_records",
  episodeProgress: "episode_progress",
  taskEvents: "task_events",
  settings: "settings",
  episodeBaselines: "episode_baselines",
} as const;

type Section = keyof typeof tables;
type Payload = Record<Section, SqliteRow[]>;
const sections = Object.keys(tables) as Section[];
const lastExportKey = "backup.last_export";

function invalid(): never {
  fail("IMPORT_INVALID", "备份文件损坏、格式不兼容或数据关系无效。原数据已保留。");
}

// Canonical key order lets different JSON formatters preserve the checksum.
function canonical(value: unknown, depth = 0): string {
  if (depth > 6) invalid();
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonical(item, depth + 1)).join(",") + "]";
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record).sort().map((key) =>
      JSON.stringify(key) + ":" + canonical(record[key], depth + 1),
    );
    return "{" + entries.join(",") + "}";
  }
  return JSON.stringify(value);
}

function snapshot(db: SqliteDriver): Payload {
  const data = {} as Payload;
  for (const key of sections) {
    data[key] = db.prepare("SELECT * FROM main." + tables[key] + " ORDER BY rowid").all();
  }
  return data;
}

// D7 can retire pending work without creating a successor. Preserve that fact
// even after the original baseline has been withdrawn.
function retiredTaskIds(data: Payload): string[] {
  const mapped = new Set(data.taskSupersessions.map((row) => row.old_task_id));
  return data.tasks
    .filter((task) => task.status === "superseded" && !mapped.has(task.id))
    .map((task) => String(task.id))
    .sort();
}

function checkRetirements(data: Payload, retired: unknown) {
  const unmapped = retiredTaskIds(data);
  if (retired !== undefined) {
    if (JSON.stringify(retired) !== JSON.stringify(unmapped)) invalid();
    return;
  }
  // Legacy JSON has no retirement list. A baseline or a later gap plan
  // can explain a missing successor, but a partial mapping cannot.
  const covered = new Set(data.episodeBaselines.map((row) => row.episode_id));
  for (const row of data.watchRecords) {
    if (row.source === "manual") covered.add(row.episode_id);
  }
  const byId = new Map(data.tasks.map((task) => [task.id, task]));
  for (const id of unmapped) {
    const task = byId.get(id);
    if (!task || covered.has(task.episode_id)) continue;
    const directReplacement = data.tasks.some((next) =>
      next.episode_id === task.episode_id && Number(next.plan_version) === Number(task.plan_version) + 1,
    );
    if (directReplacement) invalid();
  }
}

function validateRow(row: SqliteRow, columns: {name: string; type: string}[]) {
  if (!row || typeof row !== "object" || Object.keys(row).length !== columns.length) invalid();
  for (const { name, type } of columns) {
    const value = row[name];
    if (value === null) {
      continue;
    }
    if (type === "INTEGER") {
      if (!Number.isSafeInteger(value)) invalid();
    } else if (typeof value !== "string") invalid();
    if (name === "id" && !String(value).trim()) invalid();
    if (["scheduled_date", "planned_date", "start_date", "deadline", "watched_on"].includes(name)) assertDate(String(value));
    if (name === "skip_dates" || name === "rest_weekdays") {
      const list = JSON.parse(String(value));
      if (!Array.isArray(list)) invalid();
      for (const entry of list) {
        if (name === "skip_dates") assertDate(entry);
        else if (!Number.isInteger(entry) || entry < 1 || entry > 7) invalid();
      }
    }
  }
}

// Reuse the installed schema in a separate in-memory database. Never execute
// table names, column names or SQL supplied by an imported file.
function stage(db: SqliteDriver, payload: Payload) {
  const ddl = [SCHEMA_V1_SQL, SCHEMA_V2_SQL.split("INSERT OR IGNORE")[0], SCHEMA_V3_SQL].join("\n");
  db.exec(ddl.replaceAll("IF NOT EXISTS ", "IF NOT EXISTS restore."));
  for (const section of sections) {
    const table = tables[section];
    const rows = payload[section];
    if (!Array.isArray(rows)) invalid();
    if (!rows.length) continue;
    const columns = db.prepare("PRAGMA restore.table_info(" + table + ")")
      .all<{ name: string; type: string; pk: number }>();
    const sql = "INSERT INTO restore." + table + " VALUES (" + columns.map(() => "?").join(",") + ")";
    const insert = db.prepare(sql);
    for (const row of rows) {
      validateRow(row, columns);
      if (columns.some((column) => column.pk && row[column.name] === null)) invalid();
      insert.run(...columns.map(({name}) => row[name] as SqlValue));
    }
  }
  const checks = [
    "PRAGMA restore.foreign_key_check",
    `SELECT 1 FROM restore.tasks t WHERE t.status='done' AND NOT EXISTS (
       SELECT 1 FROM restore.watch_records w WHERE w.task_id=t.id AND w.source='task'
     ) LIMIT 1`,
    "SELECT 1 FROM restore.tasks t JOIN restore.episodes e ON e.id=t.episode_id JOIN restore.plans p ON p.id=t.plan_id WHERE t.course_id<>e.course_id OR p.course_id<>t.course_id OR p.version<>t.plan_version LIMIT 1",
    "SELECT 1 FROM restore.watch_records w JOIN restore.episodes e ON e.id=w.episode_id LEFT JOIN restore.tasks t ON t.id=w.task_id WHERE e.course_id<>w.course_id OR (w.source='manual' AND (w.task_id IS NOT NULL OR w.start_sec<>0)) OR (w.source='task' AND (t.id IS NULL OR t.episode_id<>w.episode_id OR w.start_sec<>t.start_sec OR w.end_sec<>t.end_sec)) LIMIT 1",
    "SELECT 1 FROM restore.task_supersessions s JOIN restore.tasks a ON a.id=s.old_task_id JOIN restore.tasks b ON b.id=s.new_task_id WHERE a.episode_id<>b.episode_id OR a.status<>'superseded' OR a.plan_version>=b.plan_version LIMIT 1",
    "SELECT 1 FROM (SELECT start_sec, LAG(end_sec) OVER (PARTITION BY episode_id ORDER BY start_sec) AS prev FROM restore.tasks WHERE status<>'superseded') WHERE start_sec<prev LIMIT 1",
  ];
  for (const query of checks) if (db.prepare(query).get()) invalid();
}

function withStagedData(db: SqliteDriver, payload: Payload, apply?: () => void) {
  db.exec("ATTACH DATABASE ':memory:' AS restore");
  try {
    db.transaction(() => {
      stage(db, payload);
      apply?.();
    });
  } finally {
    db.exec("DETACH DATABASE restore");
  }
}

export function createBackupService(
  db: SqliteDriver,
  now: () => Date,
  sha256: (text: string) => string,
  onRestore?: () => void,
) {
  let pending: { id: string; time: number; payload: Payload; fingerprint: string } | null = null;
  let sequence = 0;
  function exportJson() {
    const payload = db.transaction(() => snapshot(db));
    const body = {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: now().toISOString(),
      payload: { ...payload, retiredTaskIds: retiredTaskIds(payload) },
    };
    return JSON.stringify({ ...body, checksum: "sha256:" + sha256(canonical(body)) });
  }
  function preview(text: string) {
    pending = null;
    try {
      if (typeof text !== "string" || text.length > 64 * 1024 * 1024) invalid();
      const { schemaVersion, exportedAt, payload, checksum } = JSON.parse(text);
      if (![2, BACKUP_SCHEMA_VERSION].includes(schemaVersion) || typeof exportedAt !== "string" || !Number.isFinite(Date.parse(exportedAt))) invalid();
      if (checksum !== "sha256:" + sha256(canonical({ schemaVersion, exportedAt, payload }))) invalid();
      if (schemaVersion === 2) payload.episodeBaselines = [];
      const retired = payload.retiredTaskIds;
      delete payload.retiredTaskIds;
      if (Object.keys(payload).length !== sections.length) invalid();
      checkRetirements(payload, retired);
      withStagedData(db, payload);
      const time = now().getTime();
      const changeId = "restore_" + time + "_" + ++sequence;
      const fingerprint = db.transaction(() => sha256(canonical(snapshot(db))));
      pending = { id: changeId, time, payload, fingerprint };
      return { changeId, courses: payload.courses.length as number, episodes: payload.episodes.length as number,
        tasks: payload.tasks.length as number, watchRecords: payload.watchRecords.length as number };
    } catch {
      invalid();
    }
  }
  function apply(changeId: string) {
    if (!pending || pending.id !== changeId) fail("IMPORT_CONFIRMATION_REQUIRED", "请重新选择文件并确认预览");
    const token = pending;
    pending = null;
    const current = now();
    if (current.getTime() - token.time >= PREVIEW_TOKEN_TTL_MS || shanghaiToday(current) !== shanghaiToday(new Date(token.time))) {
      fail("PREVIEW_EXPIRED", "导入预览已过期，请重新选择文件");
    }
    try {
      withStagedData(db, token.payload, () => {
        if (sha256(canonical(snapshot(db))) !== token.fingerprint) {
          fail("PREVIEW_EXPIRED", "本机数据已变化，请重新预览");
        }
        // The SQLite journal preserves the original data until this transaction commits.
        for (const name of Object.values(tables).reverse()) db.exec("DELETE FROM main." + name);
        for (const name of Object.values(tables)) db.exec("INSERT INTO main." + name + " SELECT * FROM restore." + name);
      });
    } catch (error) {
      if (isBackendError(error)) throw error;
      invalid();
    }
    onRestore?.();
  }
  function counts() {
    return db.prepare("SELECT (SELECT COUNT(*) FROM courses) courses, (SELECT COUNT(*) FROM episodes) episodes, (SELECT COUNT(*) FROM tasks) tasks, (SELECT COUNT(*) FROM watch_records) watchRecords")
      .get<{courses:number;episodes:number;tasks:number;watchRecords:number}>()!;
  }
  function markExport() {
    db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)").run(lastExportKey, now().toISOString());
  }
  function lastExport() {
    return db.prepare("SELECT value FROM settings WHERE key=?").get<{value:string}>(lastExportKey)?.value ?? null;
  }
  return { exportJson, preview, apply, counts, markExport, lastExport };
}
