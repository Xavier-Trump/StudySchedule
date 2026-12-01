import test from "node:test";
import assert from "node:assert/strict";
import {
  ExpoSqliteDriver,
  type ExpoSQLiteBindValue,
  type ExpoSQLiteDatabaseLike,
  type ExpoSQLiteExecuteSyncResultLike,
  type ExpoSQLiteStatementLike,
} from "../src/db/expoSqlite.ts";

interface FakeExecutionPlan {
  rows?: unknown[];
  changes?: number;
  lastInsertRowId?: number;
  executeError?: Error;
  readError?: Error;
}

type FakePlanFactory = (
  sql: string,
  params: ExpoSQLiteBindValue[],
) => FakeExecutionPlan;

class FakeStatement implements ExpoSQLiteStatementLike {
  readonly sql: string;
  readonly executions: ExpoSQLiteBindValue[][] = [];
  finalizeCount = 0;
  #planFactory: FakePlanFactory;

  constructor(sql: string, planFactory: FakePlanFactory) {
    this.sql = sql;
    this.#planFactory = planFactory;
  }

  executeSync<T = Record<string, unknown>>(
    ...params: ExpoSQLiteBindValue[]
  ): ExpoSQLiteExecuteSyncResultLike<T> {
    if (this.finalizeCount > 0) {
      throw new Error("statement executed after finalize");
    }

    this.executions.push(params);
    const plan = this.#planFactory(this.sql, params);
    if (plan.executeError) throw plan.executeError;

    const rows = (plan.rows ?? []) as T[];
    return {
      changes: plan.changes ?? 0,
      lastInsertRowId: plan.lastInsertRowId ?? 0,
      getAllSync: () => {
        if (this.finalizeCount > 0) {
          throw new Error("result read after finalize");
        }
        if (plan.readError) throw plan.readError;
        return rows;
      },
      getFirstSync: () => {
        if (this.finalizeCount > 0) {
          throw new Error("result read after finalize");
        }
        if (plan.readError) throw plan.readError;
        return rows[0] ?? null;
      },
    };
  }

  finalizeSync(): void {
    this.finalizeCount += 1;
  }
}

class FakeDatabase implements ExpoSQLiteDatabaseLike {
  readonly execCalls: string[] = [];
  readonly prepareCalls: string[] = [];
  readonly statements: FakeStatement[] = [];
  readonly transactionOutcomes: ("commit" | "rollback")[] = [];
  closeCalls = 0;
  #planFactory: FakePlanFactory;

  constructor(planFactory: FakePlanFactory = () => ({})) {
    this.#planFactory = planFactory;
  }

  execSync(sql: string): void {
    this.execCalls.push(sql);
  }

  prepareSync(sql: string): FakeStatement {
    this.prepareCalls.push(sql);
    const statement = new FakeStatement(sql, this.#planFactory);
    this.statements.push(statement);
    return statement;
  }

  withTransactionSync(work: () => void): void {
    try {
      work();
      this.transactionOutcomes.push("commit");
    } catch (error) {
      this.transactionOutcomes.push("rollback");
      throw error;
    }
  }

  closeSync(): void {
    this.closeCalls += 1;
  }
}

function createDriver(planFactory: FakePlanFactory = () => ({})) {
  const database = new FakeDatabase(planFactory);
  return { database, driver: new ExpoSqliteDriver(database) };
}

test("exec 委托 execSync，close 幂等且关闭后拒绝访问", () => {
  const { database, driver } = createDriver();

  driver.exec("PRAGMA foreign_keys = ON");
  const statement = driver.prepare("SELECT 1");
  assert.deepEqual(database.execCalls, ["PRAGMA foreign_keys = ON"]);
  assert.deepEqual(database.prepareCalls, ["SELECT 1"]);

  driver.close();
  driver.close();
  assert.equal(database.closeCalls, 1);
  assert.throws(() => driver.exec("SELECT 1"), /closed/);
  assert.throws(() => driver.prepare("SELECT 1"), /closed/);
  assert.throws(() => driver.transaction(() => "unreachable"), /closed/);
  assert.throws(() => statement.get(), /closed/);
});

test("all 在 finalize 前读取全部行并传递绑定参数", () => {
  const { database, driver } = createDriver((_sql, params) => ({
    rows:
      params[0] === "empty"
        ? []
        : [
            { id: 1, title: "第一集" },
            { id: 2, title: "第二集" },
          ],
  }));
  const blob = Uint8Array.from([1, 2, 3]);
  const statement = driver.prepare("SELECT * FROM episodes WHERE course = ?");

  assert.deepEqual(statement.all("c1", null, blob), [
    { id: 1, title: "第一集" },
    { id: 2, title: "第二集" },
  ]);
  assert.deepEqual(statement.all("empty"), []);

  assert.equal(database.statements.length, 2);
  assert.deepEqual(database.statements[0].executions, [["c1", null, blob]]);
  assert.deepEqual(database.statements[1].executions, [["empty"]]);
  assert.equal(database.statements[0].finalizeCount, 1);
  assert.equal(database.statements[1].finalizeCount, 1);
});

test("get 返回首行或 undefined，并在读取后 finalize", () => {
  const { database, driver } = createDriver((_sql, params) => ({
    rows: params[0] === "missing" ? [] : [{ id: "t1" }],
  }));

  assert.deepEqual(
    driver.prepare("SELECT * FROM tasks WHERE id = ?").get("t1"),
    { id: "t1" },
  );
  assert.equal(
    driver.prepare("SELECT * FROM tasks WHERE id = ?").get("missing"),
    undefined,
  );
  assert.equal(database.statements[0].finalizeCount, 1);
  assert.equal(database.statements[1].finalizeCount, 1);
});

test("run 映射 changes/lastInsertRowId，复用语句会重新 prepare", () => {
  const { database, driver } = createDriver((_sql, params) => ({
    changes: 1,
    lastInsertRowId: params[0] === "first" ? 41 : 42,
  }));
  const statement = driver.prepare(
    "INSERT INTO schema_migrations (version) VALUES (?)",
  );

  assert.deepEqual(statement.run("first"), {
    changes: 1,
    lastInsertRowid: 41,
  });
  assert.deepEqual(statement.run("second"), {
    changes: 1,
    lastInsertRowid: 42,
  });

  assert.deepEqual(database.prepareCalls, [
    "INSERT INTO schema_migrations (version) VALUES (?)",
    "INSERT INTO schema_migrations (version) VALUES (?)",
  ]);
  assert.deepEqual(database.statements[0].executions, [["first"]]);
  assert.deepEqual(database.statements[1].executions, [["second"]]);
  assert.equal(database.statements[0].finalizeCount, 1);
  assert.equal(database.statements[1].finalizeCount, 1);
});

test("执行或读取失败时仍 finalize，并保留原始错误", () => {
  const { database, driver } = createDriver((sql) => {
    if (sql === "bad execute") {
      return { executeError: new Error("execute failed") };
    }
    return { readError: new Error("read failed") };
  });

  assert.throws(
    () => driver.prepare("bad execute").run(),
    /execute failed/,
  );
  assert.throws(
    () => driver.prepare("bad read").all(),
    /read failed/,
  );

  assert.equal(database.statements[0].finalizeCount, 1);
  assert.equal(database.statements[1].finalizeCount, 1);
});

test("transaction 返回回调结果，提交与回滚交给 withTransactionSync", () => {
  const { database, driver } = createDriver();

  let callbackCount = 0;
  const result = driver.transaction(() => {
    callbackCount += 1;
    return "committed";
  });

  assert.equal(result, "committed");
  assert.equal(callbackCount, 1);
  assert.deepEqual(database.transactionOutcomes, ["commit"]);

  assert.throws(
    () =>
      driver.transaction(() => {
        throw new Error("transaction failed");
      }),
    /transaction failed/,
  );
  assert.deepEqual(database.transactionOutcomes, ["commit", "rollback"]);
});
