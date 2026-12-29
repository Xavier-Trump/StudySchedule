import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createBackend } from "../src/index.ts";
import { createTestDb, insertCourse, insertEpisode, DATE } from "./helpers.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const now = () => new Date(DATE + "T04:00:00Z");

function fixture() {
  const db = createTestDb();
  insertCourse(db, "math");
  insertCourse(db, "hidden", {deletedAt:now().toISOString()});
  for (let ordinal = 1; ordinal <= 3; ordinal++) {
    insertEpisode(db, "e" + ordinal, "math", {ordinal});
  }
  const api = createBackend(db, {now, sha256});
  api.preferences.setAlias("math", "高数");
  api.plans.apply(api.plans.preview("math").changeId);
  const [task] = api.day.get(DATE).tasks;
  api.tasks.complete(task.id, task.version);
  db.prepare("INSERT INTO episode_baselines VALUES (?,?)").run("e2", 3600);
  api.plans.apply(api.plans.preview("math").changeId);
  return {db,api};
}

test("恢复预览只读，整库替换保留历史、隐藏课、无日期基线、映射和偏好，并使旧预览失效", () => {
  const {db,api} = fixture();
  try {
    const original = api.backup.exportJson();
    const change = api.plans.preview("math");
    api.preferences.setAlias("math", "新名称");
    const preview = api.backup.preview(original);
    assert.equal(preview.courses, 2);
    assert.equal(preview.watchRecords, 1);
    assert.equal(api.courses.get("math")?.title, "新名称");
    api.backup.apply(preview.changeId);
    assert.equal(api.backup.exportJson(), original);
    assert.equal(api.courses.get("math")?.title, "高数");
    assert.equal(api.courses.listHidden().length, 1);
    assert.throws(() => api.plans.apply(change.changeId), {code:"PREVIEW_EXPIRED"});
    assert.throws(() => api.backup.apply(preview.changeId), {code:"IMPORT_CONFIRMATION_REQUIRED"});
  } finally { db.close(); }
});

test("损坏、并发修改和写入中断都保留当前主库", () => {
  const {db,api} = fixture();
  try {
    const original = api.backup.exportJson();
    assert.throws(() => api.backup.preview(original.replace("高数", "篡改")), {code:"IMPORT_INVALID"});
    const stale = api.backup.preview(original);
    api.preferences.setAlias("math", "保留");
    const current = api.backup.exportJson();
    assert.throws(() => api.backup.apply(stale.changeId), {code:"PREVIEW_EXPIRED"});
    const preview = api.backup.preview(original);
    db.exec("CREATE TRIGGER injected_failure BEFORE INSERT ON courses BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    assert.throws(() => api.backup.apply(preview.changeId), {code:"IMPORT_INVALID"});
    assert.equal(api.backup.exportJson(), current);
    assert.equal(api.courses.get("math")?.title, "保留");
  } finally { db.close(); }
});

test("导入拒绝校验和正确但丢失替代映射或完成历史的文件", () => {
  const {db, api} = fixture();
  try {
    const original = api.backup.exportJson();
    for (const key of ["taskSupersessions", "watchRecords"]) {
      const { checksum, ...body } = JSON.parse(original);
      assert.ok(body.payload[key].length > 0);
      body.payload[key] = [];
      const sorted = JSON.stringify(body, (_, value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return value;
        return Object.fromEntries(Object.keys(value).sort().map((name) => [name, value[name]]));
      });
      const text = JSON.stringify({ ...body, checksum: "sha256:" + sha256(sorted) });
      assert.notEqual(JSON.parse(text).checksum, checksum);
      assert.throws(() => api.backup.preview(text), { code: "IMPORT_INVALID" });
      assert.equal(api.backup.exportJson(), original);
    }
  } finally { db.close(); }
});
