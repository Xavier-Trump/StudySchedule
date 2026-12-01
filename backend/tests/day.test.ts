import test from "node:test";
import assert from "node:assert/strict";
import { getDay } from "../src/services/day.ts";
import {
  DATE,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

test("无 bvid 的手动课程仍返回 resumeSec，只将深链置空", () => {
  const driver = createTestDb();
  insertCourse(driver, "manual");
  insertEpisode(driver, "e1", "manual", {
    durationSec: 3600,
    bvid: null,
    page: null,
    positionSec: 120,
  });
  insertPlan(driver, "p1", "manual");
  insertTask(driver, "t1", "manual", "p1", "e1", 0, 600);

  const task = getDay(driver, DATE).tasks[0];
  assert.equal(task.resumeSec, 120);
  assert.equal(task.playUrl, null);
  assert.equal(task.appScheme, null);
  driver.close();
});

test("有 bvid 时 resumeSec 与深链使用同一有效位置", () => {
  const driver = createTestDb();
  insertCourse(driver, "video");
  insertEpisode(driver, "e1", "video", {
    durationSec: 3600,
    bvid: "BV1example",
    page: 3,
    positionSec: 750,
  });
  insertPlan(driver, "p1", "video");
  insertTask(driver, "t1", "video", "p1", "e1", 600, 1200);

  const task = getDay(driver, DATE).tasks[0];
  assert.equal(task.resumeSec, 750);
  assert.equal(
    task.playUrl,
    "https://www.bilibili.com/video/BV1example?p=3&t=750",
  );
  assert.equal(task.appScheme, "bilibili://video/BV1example?p=3&t=750");
  driver.close();
});
