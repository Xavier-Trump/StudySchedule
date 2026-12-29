export const LATEST_SCHEMA_VERSION = 3;

export const SCHEMA_MIGRATIONS_DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
`;

export const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_url TEXT,
  cover_url TEXT,
  owner_name TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  plan_stale INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  video_key TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  title TEXT NOT NULL,
  bvid TEXT,
  cid INTEGER,
  page INTEGER,
  duration_sec INTEGER NOT NULL CHECK (duration_sec >= 0),
  cover_url TEXT,
  available INTEGER NOT NULL DEFAULT 1,
  excluded_from_plan INTEGER NOT NULL DEFAULT 0,
  exclude_reason TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (course_id, video_key),
  UNIQUE (course_id, ordinal)
);

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('daily_minutes','daily_episodes','deadline')),
  daily_minutes INTEGER CHECK (daily_minutes IS NULL OR daily_minutes BETWEEN 1 AND 1440),
  daily_episodes INTEGER CHECK (daily_episodes IS NULL OR daily_episodes BETWEEN 1 AND 50),
  deadline TEXT,
  max_daily_minutes INTEGER CHECK (max_daily_minutes IS NULL OR max_daily_minutes BETWEEN 1 AND 1440),
  speed_milli INTEGER NOT NULL CHECK (speed_milli BETWEEN 500 AND 3000),
  note_milli INTEGER NOT NULL CHECK (note_milli BETWEEN 1000 AND 3000),
  rest_weekdays TEXT NOT NULL DEFAULT '[]',
  skip_dates TEXT NOT NULL DEFAULT '[]',
  start_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  reason TEXT,
  base_plan_id TEXT,
  created_at TEXT NOT NULL,
  CHECK (
    (mode = 'daily_minutes'
      AND daily_minutes IS NOT NULL AND daily_episodes IS NULL
      AND deadline IS NULL AND max_daily_minutes IS NULL)
    OR
    (mode = 'daily_episodes'
      AND daily_minutes IS NULL AND daily_episodes IS NOT NULL
      AND deadline IS NULL AND max_daily_minutes IS NULL)
    OR
    (mode = 'deadline'
      AND daily_minutes IS NOT NULL AND daily_episodes IS NULL
      AND deadline IS NOT NULL AND max_daily_minutes IS NOT NULL)
  ),
  UNIQUE (course_id, version)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  plan_id TEXT NOT NULL REFERENCES plans(id),
  plan_version INTEGER NOT NULL,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  planned_date TEXT NOT NULL,
  scheduled_date TEXT NOT NULL,
  start_sec INTEGER NOT NULL CHECK (start_sec >= 0),
  end_sec INTEGER NOT NULL CHECK (end_sec > start_sec),
  planned_minutes INTEGER NOT NULL CHECK (planned_minutes >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending','done','skipped','superseded')),
  skip_reason TEXT,
  completed_at TEXT,
  completed_by TEXT CHECK (completed_by IN ('manual','position')),
  completed_position_sec INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (plan_id, episode_id, start_sec)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_plans_active_course
  ON plans(course_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS task_supersessions (
  old_task_id TEXT NOT NULL REFERENCES tasks(id),
  new_task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (old_task_id, new_task_id)
);

CREATE TABLE IF NOT EXISTS episode_progress (
  episode_id TEXT PRIMARY KEY REFERENCES episodes(id),
  position_sec INTEGER NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  episode_id TEXT,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_tasks_scheduled_day ON tasks(scheduled_date, status);
CREATE INDEX IF NOT EXISTS ix_tasks_course_day ON tasks(course_id, scheduled_date);
CREATE INDEX IF NOT EXISTS ix_tasks_plan_status ON tasks(plan_id, status);
CREATE INDEX IF NOT EXISTS ix_tasks_episode_status ON tasks(episode_id, status);
CREATE INDEX IF NOT EXISTS ix_task_events_task ON task_events(task_id, created_at);
`;

export const SCHEMA_V2_SQL = `
CREATE TABLE IF NOT EXISTS watch_records (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  task_id TEXT UNIQUE REFERENCES tasks(id),
  watched_on TEXT NOT NULL,
  start_sec INTEGER NOT NULL CHECK (start_sec >= 0),
  end_sec INTEGER NOT NULL CHECK (end_sec > start_sec),
  source TEXT NOT NULL CHECK (source IN ('task','manual')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_watch_records_watched_on
  ON watch_records(watched_on, id);

CREATE INDEX IF NOT EXISTS ix_watch_records_course_watched_on
  ON watch_records(course_id, watched_on);

INSERT OR IGNORE INTO watch_records
  (id,course_id,episode_id,task_id,watched_on,start_sec,end_sec,
   source,version,created_at,updated_at)
SELECT
  'wr_task_' || t.id,
  t.course_id,
  t.episode_id,
  t.id,
  COALESCE(date(t.completed_at, '+8 hours'), t.scheduled_date),
  t.start_sec,
  t.end_sec,
  'task',
  1,
  COALESCE(t.completed_at, t.updated_at),
  COALESCE(t.completed_at, t.updated_at)
FROM tasks t
WHERE t.status = 'done';
`;

export const SCHEMA_V3_SQL = `
CREATE TABLE IF NOT EXISTS episode_baselines (
  episode_id TEXT PRIMARY KEY REFERENCES episodes(id),
  duration_sec INTEGER NOT NULL CHECK (duration_sec > 0)
);
`;
