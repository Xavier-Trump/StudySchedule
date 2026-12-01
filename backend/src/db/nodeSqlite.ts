import { DatabaseSync } from "node:sqlite";
import type {
  SqliteDriver,
  SqliteRunResult,
  SqliteStatement,
  SqlValue,
} from "./driver.ts";

interface NodeStatement {
  all(...params: SqlValue[]): unknown[];
  get(...params: SqlValue[]): unknown;
  run(...params: SqlValue[]): {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  };
}

interface NodeDatabase {
  exec(sql: string): void;
  prepare(sql: string): NodeStatement;
  close(): void;
}

class NodeSqliteStatement implements SqliteStatement {
  readonly #statement: NodeStatement;

  constructor(statement: NodeStatement) {
    this.#statement = statement;
  }

  all<T = Record<string, unknown>>(...params: SqlValue[]): T[] {
    return this.#statement.all(...params) as T[];
  }

  get<T = Record<string, unknown>>(...params: SqlValue[]): T | undefined {
    const row = this.#statement.get(...params);
    return row === undefined || row === null ? undefined : (row as T);
  }

  run(...params: SqlValue[]): SqliteRunResult {
    const result = this.#statement.run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowid:
        typeof result.lastInsertRowid === "bigint"
          ? Number(result.lastInsertRowid)
          : result.lastInsertRowid,
    };
  }
}

/**
 * Node 24 `node:sqlite` adapter. This is for tests and local tooling only.
 * React Native must provide its own `SqliteDriver`.
 */
export class NodeSqliteDriver implements SqliteDriver {
  readonly #database: NodeDatabase;
  #transactionDepth = 0;
  #closed = false;

  constructor(fileName = ":memory:") {
    this.#database = new DatabaseSync(fileName) as unknown as NodeDatabase;

    this.#database.exec("PRAGMA foreign_keys = ON");
    this.#database.exec("PRAGMA busy_timeout = 5000");
    try {
      this.#database.exec("PRAGMA journal_mode = WAL");
    } catch {
      // Some embedded/local SQLite configurations do not support WAL.
    }
  }

  exec(sql: string): void {
    this.#assertOpen();
    this.#database.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    this.#assertOpen();
    return new NodeSqliteStatement(this.#database.prepare(sql));
  }

  transaction<T>(work: () => T): T {
    this.#assertOpen();

    if (this.#transactionDepth > 0) {
      const savepoint = `backend_sp_${this.#transactionDepth}`;
      this.#database.exec(`SAVEPOINT ${savepoint}`);
      this.#transactionDepth += 1;
      try {
        const result = work();
        this.#database.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        try {
          this.#database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          this.#database.exec(`RELEASE SAVEPOINT ${savepoint}`);
        } catch {
          // Preserve the original failure for the caller.
        }
        throw error;
      } finally {
        this.#transactionDepth -= 1;
      }
    }

    this.#database.exec("BEGIN IMMEDIATE");
    this.#transactionDepth = 1;
    try {
      const result = work();
      this.#database.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.#database.exec("ROLLBACK");
      } catch {
        // Preserve the original failure for the caller.
      }
      throw error;
    } finally {
      this.#transactionDepth = 0;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#database.close();
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new Error("SQLite driver is closed");
    }
  }
}
