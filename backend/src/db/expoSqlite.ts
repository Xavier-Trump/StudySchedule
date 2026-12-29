import type {
  SqliteDriver,
  SqliteRow,
  SqliteRunResult,
  SqliteStatement,
  SqlValue,
} from "./driver.ts";

/**
 * Bind values accepted by the adapter surface. This is a superset of
 * expo-sqlite's public bind type because the `SqliteDriver` port also allows
 * bigint values.
 */
export type ExpoSQLiteBindValue = SqlValue | boolean | ArrayBuffer;

export interface ExpoSQLiteExecuteSyncResultLike<T = SqliteRow> {
  readonly changes: number;
  readonly lastInsertRowId: number;
  getAllSync(): T[];
  getFirstSync(): T | null;
}

export interface ExpoSQLiteStatementLike {
  executeSync<T = SqliteRow>(
    ...params: ExpoSQLiteBindValue[]
  ): ExpoSQLiteExecuteSyncResultLike<T>;
  finalizeSync(): void;
}

export interface ExpoSQLiteDatabaseLike {
  execSync(sql: string): void;
  prepareSync(sql: string): ExpoSQLiteStatementLike;
  withTransactionSync(work: () => void): void;
  closeSync(): void;
}

class ExpoSqliteStatement implements SqliteStatement {
  readonly #database: ExpoSQLiteDatabaseLike;
  readonly #sql: string;
  readonly #assertOpen: () => void;
  #statement: ExpoSQLiteStatementLike | null;

  constructor(
    database: ExpoSQLiteDatabaseLike,
    sql: string,
    assertOpen: () => void,
  ) {
    this.#database = database;
    this.#sql = sql;
    this.#assertOpen = assertOpen;
    this.#statement = database.prepareSync(sql);
  }

  all<T = SqliteRow>(...params: SqlValue[]): T[] {
    return this.#execute<T, T[]>(params, (result) => result.getAllSync());
  }

  get<T = SqliteRow>(...params: SqlValue[]): T | undefined {
    return this.#execute<T, T | undefined>(params, (result) => {
      const row = result.getFirstSync();
      return row === null ? undefined : row;
    });
  }

  run(...params: SqlValue[]): SqliteRunResult {
    return this.#execute(params, (result) => ({
      changes: Number(result.changes),
      lastInsertRowid: Number(result.lastInsertRowId),
    }));
  }

  #execute<T, R>(
    params: SqlValue[],
    read: (result: ExpoSQLiteExecuteSyncResultLike<T>) => R,
  ): R {
    this.#assertOpen();

    // expo-sqlite's prepared statement has a single cursor and is finalized
    // after each run. Re-prepare on reuse so a prepared port statement keeps
    // node:sqlite-like semantics instead of becoming single-use.
    const statement = this.#statement ?? this.#database.prepareSync(this.#sql);
    this.#statement = null;

    let failed = false;
    try {
      const result = statement.executeSync<T>(...params);
      return read(result);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      try {
        statement.finalizeSync();
      } catch (finalizeError) {
        if (!failed) throw finalizeError;
      }
    }
  }
}

/**
 * Synchronous expo-sqlite adapter. This module does not import expo-sqlite;
 * `openExpoDatabase.ts` opens the native database and injects it here.
 */
export class ExpoSqliteDriver implements SqliteDriver {
  readonly #database: ExpoSQLiteDatabaseLike;
  #closed = false;
  #transactionDepth = 0;

  constructor(database: ExpoSQLiteDatabaseLike) {
    this.#database = database;
  }

  exec(sql: string): void {
    this.#assertOpen();
    this.#database.execSync(sql);
  }

  prepare(sql: string): SqliteStatement {
    this.#assertOpen();
    return new ExpoSqliteStatement(this.#database, sql, () =>
      this.#assertOpen(),
    );
  }

  transaction<T>(work: () => T): T {
    this.#assertOpen();

    const depth = this.#transactionDepth++;
    try {
      if (depth === 0) {
        let result!: T;
        this.#database.withTransactionSync(() => {
          result = work();
        });
        return result;
      }
      const name = `study_nested_${depth}`;
      this.exec(`SAVEPOINT ${name}`);
      try {
        const result = work();
        this.exec(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (error) {
        this.exec(`ROLLBACK TO SAVEPOINT ${name}`);
        this.exec(`RELEASE SAVEPOINT ${name}`);
        throw error;
      }
    } finally {
      this.#transactionDepth--;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#database.closeSync();
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new Error("SQLite driver is closed");
    }
  }
}
