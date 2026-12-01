import test from "node:test";
import assert from "node:assert/strict";
import {
  createBackend,
  getCalendar,
  getDay,
  getSettings,
  migrate,
  shanghaiToday,
} from "../src/index.ts";
import { NodeSqliteDriver } from "../src/db/nodeSqlite.ts";
import { DATE } from "./helpers.ts";

test("根入口可被同进程导入，工厂绑定注入驱动", () => {
  const driver = new NodeSqliteDriver();
  try {
    migrate(driver);
    const backend = createBackend(driver);

    assert.equal(backend.settings.get().globalDailyMinutesWarning, 480);
    assert.equal(getSettings(driver).globalDailyMinutesWarning, 480);
    assert.deepEqual(backend.day.get(DATE), {
      date: DATE,
      tasks: [],
      totals: {
        plannedMinutes: 0,
        completedMinutes: 0,
        remainingMinutes: 0,
        taskCount: 0,
        doneCount: 0,
      },
      warnings: [],
    });
    assert.equal(backend.calendar.get(DATE, DATE).days.length, 1);
    assert.deepEqual(backend.warnings.getForDay(DATE), []);
    assert.equal(getDay(driver, DATE).date, DATE);
    assert.equal(getCalendar(driver, DATE, DATE).days[0].date, DATE);
    assert.equal(
      shanghaiToday(new Date("2026-11-25T16:00:00.000Z")),
      "2026-11-26",
    );
  } finally {
    driver.close();
  }
});
