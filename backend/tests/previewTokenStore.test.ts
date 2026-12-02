import test from "node:test";
import assert from "node:assert/strict";
import {
  createPreviewTokenStore,
  PREVIEW_TOKEN_TTL_MS,
} from "../src/services/previewTokenStore.ts";

const NOW_MS = 1_800_000_000_000;

test("预览凭证沿用已有 ID 形状并保持前缀隔离", () => {
  const plans = createPreviewTokenStore<string>({
    prefix: "chg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });
  const refreshes = createPreviewTokenStore<string>({
    prefix: "chg_refresh_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });
  const schedule = createPreviewTokenStore<string>({
    prefix: "schg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });

  const first = plans.issue("plan", NOW_MS);
  const second = plans.issue("plan", NOW_MS);
  assert.equal(first, `chg_${NOW_MS.toString(36)}_1`);
  assert.equal(second, `chg_${NOW_MS.toString(36)}_2`);
  assert.notEqual(first, second);
  assert.match(
    refreshes.issue("refresh", NOW_MS),
    /^chg_refresh_[0-9a-z]+_1$/,
  );
  assert.match(
    schedule.issue("schedule", NOW_MS),
    /^schg_[0-9a-z]+_1$/,
  );
});

test("不同 store 之间不共享预览凭证", () => {
  const first = createPreviewTokenStore<{ operation: string }>({
    prefix: "chg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });
  const second = createPreviewTokenStore<{ operation: string }>({
    prefix: "chg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });
  const changeId = first.issue({ operation: "first" }, NOW_MS);

  assert.deepEqual(first.get(changeId, NOW_MS), { operation: "first" });
  assert.equal(second.get(changeId, NOW_MS), null);
  assert.equal(second.consume(changeId, NOW_MS), null);
});

test("get 与 consume 在 TTL 精确边界同时失效", () => {
  const store = createPreviewTokenStore<string>({
    prefix: "chg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });
  const getToken = store.issue("get", NOW_MS);
  const consumeToken = store.issue("consume", NOW_MS);
  const boundary = NOW_MS + PREVIEW_TOKEN_TTL_MS;

  assert.equal(store.get(getToken, boundary - 1), "get");
  assert.equal(store.get(getToken, boundary), null);
  assert.equal(store.get(getToken, boundary - 1), null);
  assert.equal(store.consume(consumeToken, boundary), null);
  assert.equal(store.get(consumeToken, boundary - 1), null);
});

test("consume 原子移除凭证且只能成功一次", () => {
  const store = createPreviewTokenStore<{ operation: string }>({
    prefix: "schg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });
  const changeId = store.issue({ operation: "move" }, NOW_MS);

  assert.deepEqual(store.consume(changeId, NOW_MS), {
    operation: "move",
  });
  assert.equal(store.consume(changeId, NOW_MS), null);
  assert.equal(store.get(changeId, NOW_MS), null);
});

test("缺失凭证返回 null，delete 与 prune 会移除凭证", () => {
  const store = createPreviewTokenStore<string>({
    prefix: "chg_",
    ttlMs: PREVIEW_TOKEN_TTL_MS,
  });

  assert.equal(store.get("missing", NOW_MS), null);
  assert.equal(store.consume("missing", NOW_MS), null);

  const deleted = store.issue("deleted", NOW_MS);
  assert.equal(store.delete(deleted), true);
  assert.equal(store.delete(deleted), false);
  assert.equal(store.get(deleted, NOW_MS), null);

  const pruned = store.issue("pruned", NOW_MS);
  store.prune(NOW_MS + PREVIEW_TOKEN_TTL_MS);
  assert.equal(store.get(pruned, NOW_MS), null);
});
