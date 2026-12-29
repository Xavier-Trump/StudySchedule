import type { SqliteDriver } from "./driver.ts";
import { BackendError, fail } from "../errors.ts";
import {
  LATEST_SCHEMA_VERSION,
  SCHEMA_MIGRATIONS_DDL,
  SCHEMA_V1_SQL,
  SCHEMA_V2_SQL,
  SCHEMA_V3_SQL,
} from "./schema.ts";

export interface MigrationOptions {
  now?: () => Date;
}

export interface MigrationResult {
  currentVersion: number;
  appliedVersions: number[];
}

interface Migration {
  version: number;
  sql: string;
}

const MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: SCHEMA_V1_SQL },
  { version: 2, sql: SCHEMA_V2_SQL },
  { version: 3, sql: SCHEMA_V3_SQL },
];

export function configureSqliteConnection(driver: SqliteDriver): void {
  driver.exec("PRAGMA foreign_keys = ON");
  driver.exec("PRAGMA busy_timeout = 5000");
  try {
    driver.exec("PRAGMA journal_mode = WAL");
  } catch {
    // The Node adapter may safely run in memory or on a filesystem without WAL.
  }

  const row = driver
    .prepare("PRAGMA foreign_keys")
    .get<{ foreign_keys: number }>();
  if (!row || Number(row.foreign_keys) !== 1) {
    throw new BackendError(
      "DATABASE_CONFIGURATION_FAILED",
      "SQLite foreign_keys 必须开启",
    );
  }
}

function readAppliedVersions(driver: SqliteDriver): number[] {
  return driver
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all<{ version: number }>()
    .map((row) => Number(row.version));
}

export function migrate(
  driver: SqliteDriver,
  options: MigrationOptions = {},
): MigrationResult {
  configureSqliteConnection(driver);
  const now = options.now ?? (() => new Date());

  return driver.transaction(() => {
    driver.exec(SCHEMA_MIGRATIONS_DDL);

    const appliedBefore = readAppliedVersions(driver);
    const highestApplied = appliedBefore.at(-1) ?? 0;
    if (highestApplied > LATEST_SCHEMA_VERSION) {
      fail(
        "SCHEMA_TOO_NEW",
        `数据库 schema 版本 ${highestApplied} 高于当前支持的 ${LATEST_SCHEMA_VERSION}`,
        {
          databaseVersion: highestApplied,
          supportedVersion: LATEST_SCHEMA_VERSION,
        },
      );
    }

    const appliedVersions: number[] = [];
    const insertMigration = driver.prepare(
      "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
    );

    for (const migration of MIGRATIONS) {
      if (appliedBefore.includes(migration.version)) continue;
      driver.exec(migration.sql);
      insertMigration.run(migration.version, now().toISOString());
      appliedVersions.push(migration.version);
    }

    return {
      currentVersion: readAppliedVersions(driver).at(-1) ?? 0,
      appliedVersions,
    };
  });
}

export const runMigrations = migrate;
