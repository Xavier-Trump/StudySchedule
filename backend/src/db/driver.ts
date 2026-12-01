export type SqlValue = string | number | bigint | null | Uint8Array;

export type SqliteRow = Record<string, unknown>;

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  all<T = SqliteRow>(...params: SqlValue[]): T[];
  get<T = SqliteRow>(...params: SqlValue[]): T | undefined;
  run(...params: SqlValue[]): SqliteRunResult;
}

/**
 * The smallest database port needed by the M1a services.
 *
 * The port is synchronous so all read logic can stay in one transaction-like
 * call stack on every platform. A React Native adapter must expose the same
 * API, backed by its own SQLite implementation.
 */
export interface SqliteDriver {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  transaction<T>(work: () => T): T;
  close?(): void;
}
