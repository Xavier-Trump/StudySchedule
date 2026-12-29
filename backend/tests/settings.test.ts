import test from "node:test";
import assert from "node:assert/strict";
import { BackendError } from "../src/errors.ts";
import {
  DEFAULT_SETTINGS,
  getSettings,
  updateSettings,
} from "../src/services/settings.ts";
import { createTestDb } from "./helpers.ts";

test("settings 默认 globalDailyMinutesWarning=480 且返回完整默认设置", () => {
  const driver = createTestDb();
  const settings = getSettings(driver);
  assert.equal(settings.globalDailyMinutesWarning, 480);
  assert.deepEqual(settings, {
    ...DEFAULT_SETTINGS,
    defaultRestWeekdays: [7],
  });
  driver.close();
});

test("settings 接受边界 60、1440 与 null，并持久化", () => {
  const driver = createTestDb();

  assert.equal(
    updateSettings(driver, { globalDailyMinutesWarning: 60 })
      .globalDailyMinutesWarning,
    60,
  );
  assert.equal(getSettings(driver).globalDailyMinutesWarning, 60);

  assert.equal(
    updateSettings(driver, { globalDailyMinutesWarning: 1440 })
      .globalDailyMinutesWarning,
    1440,
  );
  assert.equal(getSettings(driver).globalDailyMinutesWarning, 1440);

  assert.equal(
    updateSettings(driver, { globalDailyMinutesWarning: null })
      .globalDailyMinutesWarning,
    null,
  );
  assert.equal(getSettings(driver).globalDailyMinutesWarning, null);
  driver.close();
});

test("settings 拒绝越界、小数和非整数，并返回结构化错误", () => {
  const driver = createTestDb();
  for (const value of [59, 1441, 60.5, 1440.1, "480", true, {}, [60]]) {
    assert.throws(
      () =>
        updateSettings(driver, {
          globalDailyMinutesWarning: value as never,
        }),
      (error: unknown) => {
        assert.equal(error instanceof BackendError, true);
        const backendError = error as BackendError;
        assert.equal(backendError.code, "VALIDATION_FAILED");
        assert.equal(
          backendError.details.field,
          "globalDailyMinutesWarning",
        );
        return true;
      },
    );
  }
  assert.equal(getSettings(driver).globalDailyMinutesWarning, 480);
  driver.close();
});

test("settings 非法补丁不会部分写入", () => {
  const driver = createTestDb();
  assert.throws(
    () =>
      updateSettings(driver, {
        globalDailyMinutesWarning: 600,
        defaultDailyEpisodes: 0,
      }),
    /设置项 defaultDailyEpisodes 非法/,
  );
  assert.equal(getSettings(driver).globalDailyMinutesWarning, 480);
  driver.close();
});


test("本地外观和提醒持久化，非法时间不会覆盖设置", async () => {
  const { createPreferencesService } = await import("../src/services/preferences.ts");
  const driver = createTestDb();
  try {
    const first = createPreferencesService(driver);
    assert.equal(first.theme(), "system");
    assert.equal(first.reminder().enabled, false);
    first.setTheme("dark");
    first.setReminder(true, "08:15");
    assert.throws(() => first.setReminder(true, "26:88"), {code: "VALIDATION_FAILED"});
    const next = createPreferencesService(driver);
    assert.equal(next.theme(), "dark");
    assert.deepEqual(next.reminder(), { enabled: true, time: "08:15" });
  } finally { driver.close(); }
});
