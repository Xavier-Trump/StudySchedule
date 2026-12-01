import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  normalizeFavList,
  normalizeSeasonArchives,
  normalizeVideoView,
} from "../src/bilibili/normalize.ts";

const FIXTURE_FILES = [
  "video-view.json",
  "season-archives.json",
  "favlist.json",
] as const;

const FORBIDDEN_FIXTURE_KEY_PARTS = [
  "cookie",
  "sessdata",
  "bili_jct",
  "buvid",
  "token",
  "authorization",
  "danmaku",
  "subtitle",
  "comment",
  "stream",
  "download",
  "playurl",
  "play_url",
];

const FORBIDDEN_FIXTURE_VALUE_PARTS = [
  "cookie",
  "sessdata",
  "bili_jct",
  "buvid",
  "authorization",
  "bearer ",
  "token=",
  "http://",
  "https://",
  "file://",
  "\\\\",
];

async function readFixture(name: string): Promise<unknown> {
  const url = new URL(`../fixtures/bilibili/${name}`, import.meta.url);
  const text = await readFile(url, "utf8");
  return JSON.parse(text) as unknown;
}

function assertSanitizedKeys(value: unknown, path = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSanitizedKeys(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    const lowered = key.toLowerCase();
    assert.ok(
      !FORBIDDEN_FIXTURE_KEY_PARTS.some((part) => lowered.includes(part)),
      `fixture 不得包含敏感字段: ${path}.${key}`,
    );
    assertSanitizedKeys(child, `${path}.${key}`);
  }
}

function assertSanitizedValues(value: unknown, path = "$"): void {
  if (typeof value === "string") {
    const lowered = value.toLowerCase();
    for (const part of FORBIDDEN_FIXTURE_VALUE_PARTS) {
      assert.ok(
        !lowered.includes(part),
        `fixture 字符串不得包含敏感内容: ${path} -> ${value}`,
      );
    }
    assert.ok(
      !/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value),
      `fixture 字符串不得包含邮箱地址: ${path} -> ${value}`,
    );
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSanitizedValues(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    assertSanitizedValues(child, `${path}.${key}`);
  }
}

test("三个 B 站脱敏 fixture 均可解析", async () => {
  for (const name of FIXTURE_FILES) {
    const dto = await readFixture(name);
    assert.ok(typeof dto === "object" && dto !== null, `${name} 应为 JSON 对象`);
    assertSanitizedKeys(dto);
    assertSanitizedValues(dto);
  }
});

test("视频 view 多 P 顺序稳定且时长精确", async () => {
  const dto = await readFixture("video-view.json");
  const first = normalizeVideoView(dto);
  const second = normalizeVideoView(dto);

  assert.deepEqual(first.source, {
    type: "video",
    bvid: "BV1M0M0M0M0M",
  });
  assert.equal(first.title, "示例课程：数据结构基础（虚构）");
  assert.equal(first.ownerName, "示例UP主");
  assert.deepEqual(first.warnings, []);
  assert.deepEqual(first.episodes, [
    {
      videoKey: "BV1M0M0M0M0M:1",
      index: 1,
      title: "第 1 讲 线性表",
      bvid: "BV1M0M0M0M0M",
      cid: 900000101,
      page: 1,
      durationSec: 754,
    },
    {
      videoKey: "BV1M0M0M0M0M:2",
      index: 2,
      title: "第 2 讲 栈与队列",
      bvid: "BV1M0M0M0M0M",
      cid: 900000102,
      page: 2,
      durationSec: 901,
    },
    {
      videoKey: "BV1M0M0M0M0M:3",
      index: 3,
      title: "第 3 讲 树与二叉树",
      bvid: "BV1M0M0M0M0M",
      cid: 900000103,
      page: 3,
      durationSec: 1203,
    },
  ]);
  assert.deepEqual(
    second.episodes.map((episode) => episode.videoKey),
    first.episodes.map((episode) => episode.videoKey),
  );
  assert.deepEqual(
    second.episodes.map((episode) => episode.durationSec),
    [754, 901, 1203],
  );
});

test("合集 episodes 数量与时长正确", async () => {
  const dto = await readFixture("season-archives.json");
  const result = normalizeSeasonArchives(dto);

  assert.deepEqual(result.source, {
    type: "season",
    seasonId: 880000001,
    mid: 900000001,
  });
  assert.equal(result.title, "示例合集：操作系统导论（虚构）");
  assert.equal(result.ownerName, "示例UP主");
  assert.equal(result.episodes.length, 3);
  assert.deepEqual(
    result.episodes.map((episode) => episode.durationSec),
    [1800, 2400, 3125],
  );
  assert.deepEqual(
    result.episodes.map((episode) => episode.index),
    [1, 2, 3],
  );
});

test("收藏夹不支持的条目产生结构化 warning", async () => {
  const dto = await readFixture("favlist.json");
  const result = normalizeFavList(dto);

  assert.equal(result.candidates.length, 2);
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.source.type),
    ["video", "season"],
  );
  assert.deepEqual(result.candidates[0].source, {
    type: "video",
    bvid: "BV1M0M0M0M0M",
  });
  assert.deepEqual(result.candidates[1].source, {
    type: "season",
    seasonId: 880000001,
    mid: 900000001,
  });
  assert.ok(
    result.warnings.some(
      (warning) =>
        warning.code === "UNSUPPORTED_FAV_TYPE" &&
        warning.details.path === "data.medias[2]",
    ),
    "音频等非视频/合集类型必须产生 UNSUPPORTED_FAV_TYPE",
  );
  assert.ok(
    result.warnings.some(
      (warning) =>
        warning.code === "INVALID_FAV_ITEM" &&
        warning.details.path === "data.medias[3]",
    ),
    "缺少 bvid 的视频条目必须产生 INVALID_FAV_ITEM",
  );
  assert.ok(
    result.warnings.some(
      (warning) =>
        warning.code === "MISSING_FIELD" &&
        warning.details.path === "data.medias[3].bvid",
    ),
    "缺少 bvid 时必须同时给出具体字段 warning",
  );
});

test("同一合集按 bvid:page 去重并保留首次出现顺序", async () => {
  const dto = await readFixture("season-archives.json");
  const result = normalizeSeasonArchives(dto);
  const keys = result.episodes.map((episode) => episode.videoKey);

  assert.deepEqual(keys, [
    "BV1M0M0M0M0M:1",
    "BV1M0M0M0M1:1",
    "BV1M0M0M0M2:2",
  ]);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(result.episodes[1].title, "第 2 讲 调度策略");
  assert.equal(result.episodes[1].durationSec, 2400);
  assert.ok(
    result.warnings.some(
      (warning) =>
        warning.code === "DUPLICATE_EPISODE" &&
        warning.details.videoKey === "BV1M0M0M0M1:1" &&
        warning.details.firstIndex === 2,
    ),
    "重复条目必须产生 DUPLICATE_EPISODE，并指向首次出现的 index",
  );
});

test("收藏夹合集缺少 mid 时不生成不可展开候选", () => {
  const result = normalizeFavList({
    data: {
      medias: [
        {
          type: 21,
          season_id: 880000001,
          title: "缺少 mid 的合集",
        },
      ],
    },
  });
  assert.equal(result.candidates.length, 0);
  assert.ok(
    result.warnings.some(
      (warning) =>
        warning.code === "INVALID_FAV_ITEM" &&
        warning.details.path === "data.medias[0]",
    ),
  );
});
