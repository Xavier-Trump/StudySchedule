import test from "node:test";
import assert from "node:assert/strict";
import {
  createBackend,
  type FetchLike,
  type FetchRequestInitLike,
  type FetchResponseLike,
} from "../src/index.ts";
import { BackendError } from "../src/errors.ts";
import {
  MAX_UPSTREAM_RESPONSE_BYTES,
  normalizeVideoViewPayload,
} from "../src/services/bilibili.ts";
import {
  COURSE_PREFERENCE_KEYS,
  createPreferencesService,
} from "../src/services/preferences.ts";
import { getCourse, listCourses } from "../src/services/courses.ts";
import { getStats } from "../src/services/stats.ts";
import {
  DATE,
  createTestDb,
  insertCourse,
  insertEpisode,
  insertPlan,
  insertTask,
} from "./helpers.ts";

const BVID = "BV19E411D78Q";
const NOW = new Date("2026-11-25T04:00:00.000Z");
const TIMESTAMP = NOW.toISOString();

interface FakeCall {
  url: string;
  init?: FetchRequestInitLike;
}

function jsonResponse(
  value: unknown,
  options: { status?: number; headers?: Record<string, string> } = {},
): FetchResponseLike {
  return {
    status: options.status ?? 200,
    headers: options.headers,
    text: async () => JSON.stringify(value),
  };
}

function page(
  pageNumber: number,
  duration: number,
  title = `第 ${pageNumber} 集`,
) {
  return {
    cid: 1000 + pageNumber,
    page: pageNumber,
    part: title,
    duration,
  };
}

function apiPayload(pages: unknown[] = [page(1, 60), page(2, 120)]) {
  return {
    code: 0,
    message: "0",
    data: {
      bvid: BVID,
      title: "王道计算机考研 计算机网络",
      owner: { name: "王道论坛" },
      pic: "http://i0.hdslb.com/bfs/archive/cover.jpg",
      pages,
    },
  };
}

async function expectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal(error instanceof BackendError, true);
    assert.equal((error as BackendError).code, code);
    return true;
  });
}

function backendWithFetch(fetchImpl: FetchLike, timeoutMs = 100) {
  const driver = createTestDb();
  const backend = createBackend(driver, {
    fetch: fetchImpl,
    now: () => new Date(NOW),
    fetchTimeoutMs: timeoutMs,
  });
  return { driver, backend };
}

test("视频 URL 白名单、p 参数忽略与固定 API 请求头", async () => {
  const calls: FakeCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(apiPayload());
  };
  const { driver, backend } = backendWithFetch(fetchImpl);

  try {
    const preview = await backend.sources.previewVideo(
      `https://www.bilibili.com/video/${BVID}/?p=2`,
    );
    assert.equal(preview.source.bvid, BVID);
    assert.equal(
      preview.canonicalUrl,
      `https://www.bilibili.com/video/${BVID}`,
    );
    assert.equal(preview.title, "王道计算机考研 计算机网络");
    assert.equal(preview.ownerName, "王道论坛");
    assert.equal(preview.coverUrl.startsWith("https:"), true);
    assert.equal(preview.episodeCount, 2);
    assert.equal(preview.totalDurationSec, 180);
    assert.equal(preview.episodes[0].videoKey, `${BVID}:1`);
    assert.equal(
      preview.warnings.some((item) => item.code === "ALL_PAGES_IMPORTED"),
      true,
    );

    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      `https://api.bilibili.com/x/web-interface/view?bvid=${BVID}`,
    );
    assert.equal(calls[0].init?.method, "GET");
    assert.equal(calls[0].init?.credentials, "omit");
    assert.equal(calls[0].init?.redirect, "manual");
    assert.equal(calls[0].init?.headers?.Accept, "application/json");
    assert.equal(
      calls[0].init?.headers?.Referer,
      "https://www.bilibili.com/",
    );
    assert.match(
      calls[0].init?.headers?.["User-Agent"] ?? "",
      /KaoyanStudyPlanner/,
    );
    assert.doesNotMatch(
      calls[0].init?.headers?.["User-Agent"] ?? "",
      /Chrome|Mozilla/,
    );
    assert.equal(
      Object.keys(calls[0].init?.headers ?? {}).some(
        (key) => key.toLowerCase() === "cookie",
      ),
      false,
    );
  } finally {
    driver.close();
  }
});

test("拒绝非白名单、内网与不支持路径，且不发起请求", async () => {
  let calls = 0;
  const fetchImpl: FetchLike = async () => {
    calls += 1;
    return jsonResponse(apiPayload());
  };
  const { driver, backend } = backendWithFetch(fetchImpl);

  try {
    await expectCode(
      backend.sources.previewVideo(`http://www.bilibili.com/video/${BVID}`),
      "INVALID_SOURCE_URL",
    );
    await expectCode(
      backend.sources.previewVideo(`https://localhost/video/${BVID}`),
      "INVALID_SOURCE_URL",
    );
    await expectCode(
      backend.sources.previewVideo(`https://127.0.0.1/video/${BVID}`),
      "INVALID_SOURCE_URL",
    );
    await expectCode(
      backend.sources.previewVideo(
        "https://www.bilibili.com/bangumi/play/ep123",
      ),
      "UNSUPPORTED_SOURCE",
    );
    assert.equal(calls, 0);
  } finally {
    driver.close();
  }
});

test("b23 短链安全跟随重定向并拒绝非 B 站最终域名", async () => {
  const b23Calls: FakeCall[] = [];
  const validFetch: FetchLike = async (url, init) => {
    b23Calls.push({ url, init });
    if (url === "https://b23.tv/abc123") {
      return {
        status: 302,
        headers: {
          location: `https://m.bilibili.com/video/${BVID}?p=3`,
        },
        text: async () => "",
      };
    }
    return jsonResponse(apiPayload());
  };
  const valid = backendWithFetch(validFetch);
  try {
    const preview = await valid.backend.sources.previewVideo(
      "https://b23.tv/abc123",
    );
    assert.equal(preview.source.bvid, BVID);
    assert.equal(b23Calls.length, 2);
    assert.equal(
      b23Calls[1].url,
      `https://api.bilibili.com/x/web-interface/view?bvid=${BVID}`,
    );
  } finally {
    valid.driver.close();
  }

  let rejectedCalls = 0;
  const rejectedFetch: FetchLike = async () => {
    rejectedCalls += 1;
    return {
      status: 302,
      headers: { location: `https://evil.example/video/${BVID}` },
      text: async () => "",
    };
  };
  const rejected = backendWithFetch(rejectedFetch);
  try {
    await expectCode(
      rejected.backend.sources.previewVideo("https://b23.tv/not-bili"),
      "INVALID_SOURCE_URL",
    );
    assert.equal(rejectedCalls, 1);
  } finally {
    rejected.driver.close();
  }

  let internalCalls = 0;
  const internalFetch: FetchLike = async () => {
    internalCalls += 1;
    return {
      status: 302,
      headers: { location: "http://127.0.0.1/private" },
      text: async () => "",
    };
  };
  const internal = backendWithFetch(internalFetch);
  try {
    await expectCode(
      internal.backend.sources.previewVideo("https://b23.tv/internal"),
      "INVALID_SOURCE_URL",
    );
    assert.equal(internalCalls, 1);
  } finally {
    internal.driver.close();
  }
});

test("94 分 P 归一化保持上游顺序与总时长", () => {
  const pages = Array.from({ length: 94 }, (_, index) =>
    page(
      index + 1,
      index === 93 ? 1394 : 1342,
      `1.${index + 1} 计算机网络课程`,
    ),
  );
  const normalized = normalizeVideoViewPayload(apiPayload(pages), BVID);
  assert.equal(normalized.episodes.length, 94);
  assert.equal(normalized.totalDurationSec, 126200);
  assert.deepEqual(
    normalized.episodes.map((episode) => episode.index),
    Array.from({ length: 94 }, (_, index) => index + 1),
  );
  assert.deepEqual(
    normalized.episodes.map((episode) => episode.page),
    Array.from({ length: 94 }, (_, index) => index + 1),
  );
});

test("非法分 P 跳过、重复去重、零时长保留并告警", () => {
  const payload = apiPayload([
    page(1, 100, "正常一"),
    null,
    { cid: 2, page: 2, part: "缺 duration" },
    { cid: 3, page: 0, part: "非法页码", duration: 100 },
    { cid: 4, page: 4, part: "   ", duration: 100 },
    { cid: 5, page: 5, part: "负时长", duration: -1 },
    page(1, 200, "重复页码"),
    page(2, 0, "零时长"),
  ]);
  const normalized = normalizeVideoViewPayload(payload, BVID);

  assert.equal(normalized.episodes.length, 2);
  assert.equal(normalized.episodes[0].videoKey, `${BVID}:1`);
  assert.equal(normalized.episodes[0].durationSec, 100);
  assert.equal(normalized.episodes[1].videoKey, `${BVID}:2`);
  assert.equal(normalized.episodes[1].durationSec, 0);
  assert.equal(normalized.totalDurationSec, 100);
  assert.equal(
    normalized.warnings.filter(
      (item) => item.code === "SOURCE_EPISODE_SKIPPED",
    ).length,
    5,
  );
  assert.equal(
    normalized.warnings.some(
      (item) => item.code === "SOURCE_DUPLICATE_EPISODE",
    ),
    true,
  );
  assert.equal(
    normalized.warnings.some(
      (item) => item.code === "ZERO_DURATION_EPISODES",
    ),
    true,
  );
});

test("超过 1000 集返回 SOURCE_TOO_LARGE", () => {
  const pages = Array.from({ length: 1001 }, (_, index) =>
    page(index + 1, 1),
  );
  assert.throws(
    () => normalizeVideoViewPayload(apiPayload(pages), BVID),
    (error: unknown) =>
      error instanceof BackendError && error.code === "SOURCE_TOO_LARGE",
  );
});

test("上游 HTTP、JSON、code、2 MiB 与超时错误结构化映射", async () => {
  {
    const { driver, backend } = backendWithFetch(
      async () => jsonResponse({}, { status: 500 }),
    );
    try {
      await expectCode(
        backend.sources.previewVideo(`https://www.bilibili.com/video/${BVID}`),
        "UPSTREAM_UNREACHABLE",
      );
    } finally {
      driver.close();
    }
  }

  {
    const { driver, backend } = backendWithFetch(
      async () => jsonResponse({}, { status: 403 }),
    );
    try {
      await expectCode(
        backend.sources.previewVideo(`https://www.bilibili.com/video/${BVID}`),
        "UPSTREAM_REJECTED",
      );
    } finally {
      driver.close();
    }
  }

  {
    const { driver, backend } = backendWithFetch(async () => ({
      status: 200,
      text: async () => "{not-json",
    }));
    try {
      await expectCode(
        backend.sources.previewVideo(`https://www.bilibili.com/video/${BVID}`),
        "UPSTREAM_INVALID_RESPONSE",
      );
    } finally {
      driver.close();
    }
  }

  {
    const { driver, backend } = backendWithFetch(async () =>
      jsonResponse({
        code: -400,
        message: "请求错误",
        data: null,
      }),
    );
    try {
      await expectCode(
        backend.sources.previewVideo(`https://www.bilibili.com/video/${BVID}`),
        "UPSTREAM_REJECTED",
      );
    } finally {
      driver.close();
    }
  }

  {
    const oversized = "x".repeat(MAX_UPSTREAM_RESPONSE_BYTES + 1);
    const { driver, backend } = backendWithFetch(async () => ({
      status: 200,
      text: async () => oversized,
    }));
    try {
      await expectCode(
        backend.sources.previewVideo(`https://www.bilibili.com/video/${BVID}`),
        "SOURCE_TOO_LARGE",
      );
    } finally {
      driver.close();
    }
  }

  {
    const hangingFetch: FetchLike = (_url, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    const { driver, backend } = backendWithFetch(hangingFetch, 20);
    try {
      await expectCode(
        backend.sources.previewVideo(`https://www.bilibili.com/video/${BVID}`),
        "UPSTREAM_UNREACHABLE",
      );
    } finally {
      driver.close();
    }
  }
});

test("2 MiB 上限按 UTF-8 字节而非字符数判断", async () => {
  const multibyteButUnderCharLimit = "中".repeat(700_000);
  assert.ok(multibyteButUnderCharLimit.length < MAX_UPSTREAM_RESPONSE_BYTES);

  const { driver, backend } = backendWithFetch(async () => ({
    status: 200,
    text: async () => multibyteButUnderCharLimit,
  }));
  try {
    await expectCode(
      backend.sources.previewVideo(`https://www.bilibili.com/video/${BVID}`),
      "SOURCE_TOO_LARGE",
    );
  } finally {
    driver.close();
  }
});

test("importVideo 事务落库、顺序时长、零时长可用性与重复导入", async () => {
  const calls: FakeCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(
      apiPayload([
        page(5, 500, "五"),
        page(2, 0, "二"),
        page(1, 100, "一"),
      ]),
    );
  };
  const { driver, backend } = backendWithFetch(fetchImpl);
  const url = `https://www.bilibili.com/video/${BVID}`;

  try {
    const first = await backend.courses.importVideo({
      url,
      title: "  我的网络课程  ",
    });
    assert.equal(first.id, `c_video_${BVID}`);
    assert.equal(first.title, "我的网络课程");
    assert.equal(first.sourceType, "video");
    assert.equal(first.sourceUrl, url);
    assert.equal(first.ownerName, "王道论坛");
    assert.equal(first.episodeCount, 3);
    assert.equal(first.plannableCount, 2);
    assert.equal(first.version, 1);
    assert.equal(first.planStale, false);
    assert.equal(first.activePlan, null);
    assert.equal(first.alreadyImported, false);
    assert.deepEqual(
      first.episodes.map((episode) => episode.ordinal),
      [1, 2, 3],
    );
    assert.deepEqual(
      first.episodes.map((episode) => episode.page),
      [5, 2, 1],
    );
    assert.deepEqual(
      first.episodes.map((episode) => episode.id),
      [
        `ep_${BVID}_5`,
        `ep_${BVID}_2`,
        `ep_${BVID}_1`,
      ],
    );
    assert.deepEqual(
      first.episodes.map((episode) => episode.durationSec),
      [500, 0, 100],
    );
    assert.deepEqual(
      first.episodes.map((episode) => episode.available),
      [true, false, true],
    );

    const rows = driver
      .prepare(
        `SELECT first_seen_at,last_seen_at
         FROM episodes WHERE course_id = ? ORDER BY ordinal`,
      )
      .all<{ first_seen_at: string; last_seen_at: string }>(
        `c_video_${BVID}`,
      );
    assert.equal(rows.length, 3);
    assert.equal(
      rows.every(
        (row) =>
          row.first_seen_at === TIMESTAMP && row.last_seen_at === TIMESTAMP,
      ),
      true,
    );

    const callCount = calls.length;
    const second = await backend.courses.importVideo({ url });
    assert.equal(second.alreadyImported, true);
    assert.equal(second.title, "我的网络课程");
    assert.equal(second.version, 1);
    assert.equal(second.episodes.length, 3);
    assert.equal(calls.length, callCount);
    assert.equal(
      driver.prepare("SELECT COUNT(*) AS n FROM courses").get<{ n: number }>()
        ?.n,
      1,
    );
    assert.equal(
      driver.prepare("SELECT COUNT(*) AS n FROM episodes").get<{ n: number }>()
        ?.n,
      3,
    );
    assert.equal(backend.courses.get(`c_video_${BVID}`)?.title, "我的网络课程");
    assert.equal(backend.courses.list().length, 1);
  } finally {
    driver.close();
  }
});

function favoriteItem(overrides: Record<string, unknown> = {}) {
  return {
    type: 2,
    bvid: BVID,
    title: "公开视频",
    cover: "//i0.hdslb.com/bfs/archive/fav.jpg",
    duration: 600,
    attr: 0,
    upper: { name: "公开 UP 主" },
    ...overrides,
  };
}

function favoritePayload(
  items: unknown[],
  options: {
    title?: string;
    mediaCount?: number;
    hasMore?: boolean;
    code?: number;
    message?: string;
  } = {},
) {
  return {
    code: options.code ?? 0,
    message: options.message ?? "0",
    data: {
      info: {
        title: options.title ?? "公开收藏夹",
        media_count: options.mediaCount ?? items.length,
      },
      medias: items,
      has_more: options.hasMore ?? false,
    },
  };
}

test("公开收藏夹 URL、固定请求头、无 Cookie 与候选归一化", async () => {
  const calls: FakeCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(
      favoritePayload([
        favoriteItem(),
        favoriteItem({
          bvid: "BV1xx411c7mD",
          title: "已失效的旧视频",
          attr: 1,
          cover: "https://i0.hdslb.com/bfs/archive/old.jpg",
        }),
      ]),
    );
  };
  const { driver, backend } = backendWithFetch(fetchImpl);

  try {
    const preview = await backend.sources.previewFavorite(
      "https://space.bilibili.com/12098841/favlist?fid=987654",
    );
    assert.equal(preview.mediaId, "987654");
    assert.equal(preview.folderTitle, "公开收藏夹");
    assert.equal(preview.totalItems, 2);
    assert.equal(preview.nextCursor, null);
    assert.equal(preview.truncated, false);
    assert.equal(preview.candidates.length, 2);
    assert.deepEqual(preview.candidates[0], {
      bvid: BVID,
      title: "公开视频",
      ownerName: "公开 UP 主",
      coverUrl: "https://i0.hdslb.com/bfs/archive/fav.jpg",
      durationSec: 600,
      available: true,
    });
    assert.equal(preview.candidates[1].available, false);

    assert.equal(
      calls[0].url,
      "https://api.bilibili.com/x/v3/fav/resource/list" +
        "?media_id=987654&pn=1&ps=20" +
        "&keyword=&order=mtime&type=0&tid=0&platform=web",
    );
    assert.equal(calls[0].init?.method, "GET");
    assert.equal(calls[0].init?.credentials, "omit");
    assert.equal(calls[0].init?.redirect, "manual");
    assert.equal(calls[0].init?.headers?.Accept, "application/json");
    assert.equal(
      calls[0].init?.headers?.Referer,
      "https://www.bilibili.com/",
    );
    assert.match(
      calls[0].init?.headers?.["User-Agent"] ?? "",
      /KaoyanStudyPlanner/,
    );
    assert.equal(
      Object.keys(calls[0].init?.headers ?? {}).some(
        (key) => key.toLowerCase() === "cookie",
      ),
      false,
    );

    const mobile = await backend.sources.previewFavorite(
      "https://m.bilibili.com/12098841/favlist?fid=987654",
    );
    assert.equal(mobile.mediaId, "987654");
    assert.equal(calls.length, 2);
    assert.equal(
      calls[1].url.includes("media_id=987654&pn=1&ps=20"),
      true,
    );
  } finally {
    driver.close();
  }
});

test("收藏夹 URL、limit 与 cursor 白名单校验且不发起请求", async () => {
  let calls = 0;
  const fetchImpl: FetchLike = async () => {
    calls += 1;
    return jsonResponse(favoritePayload([]));
  };
  const { driver, backend } = backendWithFetch(fetchImpl);
  const valid = "https://space.bilibili.com/1/favlist?fid=2";

  try {
    const invalidUrls: Array<[string, string]> = [
      [
        "http://space.bilibili.com/1/favlist?fid=2",
        "INVALID_SOURCE_URL",
      ],
      [
        "https://example.com/1/favlist?fid=2",
        "INVALID_SOURCE_URL",
      ],
      [
        "https://127.0.0.1/1/favlist?fid=2",
        "INVALID_SOURCE_URL",
      ],
      [
        "https://space.bilibili.com/abc/favlist?fid=2",
        "INVALID_SOURCE_URL",
      ],
      [
        "https://space.bilibili.com/1/favlist",
        "INVALID_SOURCE_URL",
      ],
      [
        "https://space.bilibili.com/1/favlist?fid=0",
        "INVALID_SOURCE_URL",
      ],
      [
        "https://www.bilibili.com/video/BV19E411D78Q",
        "UNSUPPORTED_SOURCE",
      ],
      [
        "https://space.bilibili.com/1/video",
        "UNSUPPORTED_SOURCE",
      ],
    ];
    for (const [input, code] of invalidUrls) {
      await expectCode(
        backend.sources.previewFavorite(input),
        code,
      );
    }

    await expectCode(
      backend.sources.previewFavorite(valid, null, 0),
      "VALIDATION_FAILED",
    );
    await expectCode(
      backend.sources.previewFavorite(valid, null, 51),
      "VALIDATION_FAILED",
    );
    await expectCode(
      backend.sources.previewFavorite(valid, null, 20.5),
      "VALIDATION_FAILED",
    );
    await expectCode(
      backend.sources.previewFavorite(valid, "abc", 20),
      "VALIDATION_FAILED",
    );
    await expectCode(
      backend.sources.previewFavorite(valid, "11", 20),
      "VALIDATION_FAILED",
    );
    assert.equal(calls, 0);
  } finally {
    driver.close();
  }
});

test("收藏夹分页 cursor、has_more 与 200 条总上限", async () => {
  const pages: number[] = [];
  const fetchImpl: FetchLike = async (url) => {
    const parsed = new URL(url);
    const page = Number(parsed.searchParams.get("pn"));
    const size = Number(parsed.searchParams.get("ps"));
    pages.push(page);
    if (page === 1) {
      return jsonResponse(
        favoritePayload(
          Array.from({ length: size }, (_, index) =>
            favoriteItem({
              bvid: `BV1xx411c${String(index).padStart(2, "0")}`,
              title: `第 ${index + 1} 条`,
            }),
          ),
          { mediaCount: 25, hasMore: true },
        ),
      );
    }
    if (page === 2) {
      return jsonResponse(
        favoritePayload(
          Array.from({ length: 5 }, (_, index) =>
            favoriteItem({
              bvid: `BV1yy411c${String(index).padStart(2, "0")}`,
            }),
          ),
          { mediaCount: 25, hasMore: false },
        ),
      );
    }
    return jsonResponse(
      favoritePayload(
        Array.from({ length: size }, (_, index) =>
          favoriteItem({
            bvid: `BV1zz411c${String(index).padStart(2, "0")}`,
          }),
        ),
        { mediaCount: 500, hasMore: true },
      ),
    );
  };
  const { driver, backend } = backendWithFetch(fetchImpl);
  const valid = "https://space.bilibili.com/1/favlist?fid=2";

  try {
    const first = await backend.sources.previewFavorite(valid);
    assert.equal(first.candidates.length, 20);
    assert.equal(first.nextCursor, "2");
    assert.equal(first.truncated, false);
    assert.equal(first.totalItems, 25);

    const second = await backend.sources.previewFavorite(
      valid,
      first.nextCursor,
    );
    assert.equal(second.candidates.length, 5);
    assert.equal(second.nextCursor, null);
    assert.equal(second.truncated, false);
    assert.deepEqual(pages, [1, 2]);

    const atCap = await backend.sources.previewFavorite(valid, "10", 20);
    assert.equal(atCap.candidates.length, 20);
    assert.equal(atCap.nextCursor, null);
    assert.equal(atCap.truncated, true);

    const largePage = await backend.sources.previewFavorite(
      valid,
      "4",
      50,
    );
    assert.equal(largePage.candidates.length, 50);
    assert.equal(largePage.nextCursor, null);
    assert.equal(largePage.truncated, true);

    const clippedPage = await backend.sources.previewFavorite(
      valid,
      "11",
      19,
    );
    assert.equal(clippedPage.candidates.length, 10);
    assert.equal(clippedPage.nextCursor, null);
    assert.equal(clippedPage.truncated, true);
    assert.deepEqual(pages, [1, 2, 10, 4, 11]);
  } finally {
    driver.close();
  }
});

test("空收藏夹、私有/无权限与不存在分别返回稳定结果", async () => {
  {
    const { driver, backend } = backendWithFetch(async () =>
      jsonResponse(
        favoritePayload([], {
          title: "空收藏夹",
          mediaCount: 0,
          hasMore: false,
        }),
      ),
    );
    try {
      const preview = await backend.sources.previewFavorite(
        "https://space.bilibili.com/1/favlist?fid=2",
      );
      assert.deepEqual(preview.candidates, []);
      assert.equal(preview.nextCursor, null);
      assert.equal(preview.totalItems, 0);
      assert.equal(
        preview.warnings.some(
          (warning) => warning.code === "FAVORITE_EMPTY",
        ),
        true,
      );
    } finally {
      driver.close();
    }
  }

  for (const [response, code] of [
    [
      jsonResponse(
        favoritePayload([], { code: -403, message: "访问权限不足" }),
      ),
      "AUTH_REQUIRED",
    ],
    [
      jsonResponse({}, { status: 403 }),
      "AUTH_REQUIRED",
    ],
    [
      jsonResponse(
        favoritePayload([], { code: -404, message: "啥都木有" }),
      ),
      "FAVORITE_NOT_FOUND",
    ],
    [
      jsonResponse({}, { status: 404 }),
      "FAVORITE_NOT_FOUND",
    ],
    [
      jsonResponse({}, { status: 429 }),
      "UPSTREAM_RATE_LIMITED",
    ],
    [
      jsonResponse(
        favoritePayload([], { code: -412, message: "请求被拦截" }),
      ),
      "UPSTREAM_RATE_LIMITED",
    ],
  ] as const) {
    const { driver, backend } = backendWithFetch(
      async () => response,
    );
    try {
      await assert.rejects(
        backend.sources.previewFavorite(
          "https://space.bilibili.com/1/favlist?fid=2",
        ),
        (error: unknown) => {
          assert.equal(error instanceof BackendError, true);
          assert.equal((error as BackendError).code, code);
          if (code === "AUTH_REQUIRED") {
            assert.equal(
              (error as BackendError).details.fallback,
              "manual_import",
            );
            assert.equal(
              (error as BackendError).message,
              "该收藏夹不是公开的，请改为公开收藏夹，或在上方粘贴单门视频链接导入",
            );
          }
          return true;
        },
      );
    } finally {
      driver.close();
    }
  }
});

test("失效、非视频、非法 BV 号与同页重复 bvid 均显式告警", async () => {
  const { driver, backend } = backendWithFetch(async () =>
    jsonResponse(
      favoritePayload([
        favoriteItem({
          type: 1,
          bvid: "BV1type411c7m",
          title: "番剧条目",
        }),
        favoriteItem({
          bvid: "not-a-bvid",
          title: "非法 BV",
        }),
        favoriteItem({
          bvid: "BV1attr411c7m",
          title: "正常标题",
          attr: 1,
          cover: "",
        }),
        favoriteItem({
          bvid: "BV1gone411c7m",
          title: "已失效的视频标题",
          attr: 0,
        }),
        favoriteItem({
          bvid: "BV1live411c7m",
          title: "正常视频",
        }),
        favoriteItem({
          bvid: "BV1live411c7m",
          title: "重复出现",
        }),
      ]),
    ),
  );

  try {
    const preview = await backend.sources.previewFavorite(
      "https://space.bilibili.com/1/favlist?fid=2",
    );
    assert.deepEqual(
      preview.candidates.map((candidate) => [
        candidate.bvid,
        candidate.available,
      ]),
      [
        ["BV1attr411c7m", false],
        ["BV1gone411c7m", false],
        ["BV1live411c7m", true],
      ],
    );
    assert.equal(preview.candidates[0].coverUrl, null);

    const skipped = preview.warnings.filter(
      (warning) => warning.code === "FAVORITE_ITEM_SKIPPED",
    );
    assert.equal(skipped.length, 2);
    assert.equal(skipped[0].details?.bvid, "BV1type411c7m");
    assert.deepEqual(skipped[0].details?.source, {
      type: "video",
      bvid: "BV1type411c7m",
    });
    assert.equal(skipped[1].details?.bvid, "not-a-bvid");
    assert.deepEqual(skipped[1].details?.source, {
      type: "fav",
      mediaId: "2",
    });
    assert.equal(
      preview.warnings.some(
        (warning) => warning.code === "SOURCE_DUPLICATE_EPISODE",
      ),
      true,
    );
  } finally {
    driver.close();
  }
});

test("课程偏好：别名去空白、允许重名并传播到列表、详情、任务和统计", () => {
  const driver = createTestDb();
  insertCourse(driver, "alias_course", { title: "远端原标题" });
  insertCourse(driver, "alias_other", { title: "另一门课" });
  insertEpisode(driver, "alias_episode", "alias_course", {
    title: "第一集",
    durationSec: 600,
  });
  insertPlan(driver, "alias_plan", "alias_course", {
    mode: "daily_episodes",
    dailyEpisodes: 1,
  });
  insertTask(
    driver,
    "alias_task",
    "alias_course",
    "alias_plan",
    "alias_episode",
    0,
    600,
  );
  const backend = createBackend(driver, { now: () => new Date(NOW) });
  const preferences = createPreferencesService(driver);

  try {
    const before = driver
      .prepare(
        "SELECT title,version,updated_at,plan_stale FROM courses WHERE id = ?",
      )
      .get<{
        title: string;
        version: number;
        updated_at: string;
        plan_stale: number;
      }>("alias_course");

    preferences.setAlias("alias_course", "  我的课程  ");
    preferences.setAlias("alias_other", "我的课程");

    const summaries = backend.courses.list();
    assert.deepEqual(
      summaries.map((course) => [
        course.id,
        course.title,
        course.originalTitle,
        course.sortIndex,
      ]),
      [
        ["alias_course", "我的课程", "远端原标题", 0],
        ["alias_other", "我的课程", "另一门课", 1],
      ],
    );
    assert.equal(backend.courses.get("alias_course")?.title, "我的课程");
    assert.equal(
      backend.courses.get("alias_course")?.originalTitle,
      "远端原标题",
    );
    assert.equal(backend.day.get(DATE).tasks[0].courseTitle, "我的课程");
    assert.equal(
      backend.stats.get().courses.find(
        (course) => course.courseId === "alias_course",
      )?.title,
      "我的课程",
    );

    const after = driver
      .prepare(
        "SELECT title,version,updated_at,plan_stale FROM courses WHERE id = ?",
      )
      .get<{
        title: string;
        version: number;
        updated_at: string;
        plan_stale: number;
      }>("alias_course");
    assert.deepEqual(after, before);
    assert.equal(after?.title, "远端原标题");
    assert.equal(after?.plan_stale, 0);

    const rawAliases = driver
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get<{ value: string }>(COURSE_PREFERENCE_KEYS.aliases);
    assert.deepEqual(JSON.parse(rawAliases?.value ?? "null"), {
      alias_course: "我的课程",
      alias_other: "我的课程",
    });

    assert.throws(
      () => preferences.setAlias("alias_course", "   "),
      (error: unknown) =>
        error instanceof BackendError && error.code === "VALIDATION_FAILED",
    );
    assert.throws(
      () => preferences.setAlias("alias_course", "x".repeat(201)),
      (error: unknown) =>
        error instanceof BackendError && error.code === "VALIDATION_FAILED",
    );
    assert.throws(
      () => preferences.setAlias("missing_course", "别名"),
      (error: unknown) =>
        error instanceof BackendError && error.code === "COURSE_NOT_FOUND",
    );
    assert.equal(backend.courses.list()[0].title, "我的课程");

    preferences.setAlias("alias_course", null);
    const restored = backend.courses.list()[0];
    assert.equal(restored.title, "远端原标题");
    assert.equal("originalTitle" in restored, false);
  } finally {
    driver.close();
  }
});

test("课程偏好：远端刷新更新 originalTitle 时保留别名", async () => {
  const courseId = `c_video_${BVID}`;
  const driver = createTestDb();
  insertCourse(driver, courseId, {
    title: "刷新前原名",
    sourceType: "video",
    sourceId: BVID,
    sourceUrl: `https://www.bilibili.com/video/${BVID}`,
  });
  insertEpisode(driver, "refresh_alias_episode", courseId, {
    videoKey: `${BVID}:1`,
    bvid: BVID,
    page: 1,
    durationSec: 60,
  });
  const backend = createBackend(driver, {
    fetch: async () => jsonResponse(apiPayload()),
    now: () => new Date(NOW),
  });
  const preferences = createPreferencesService(driver);

  try {
    preferences.setAlias(courseId, "本地别名");
    const preview = await backend.courses.refreshPreview(courseId, 1);
    backend.courses.refreshApply(preview.changeId, 1);

    const refreshed = backend.courses.get(courseId);
    assert.equal(refreshed?.title, "本地别名");
    assert.equal(refreshed?.originalTitle, "王道计算机考研 计算机网络");
    assert.equal(
      (
        driver
          .prepare("SELECT title FROM courses WHERE id = ?")
          .get<{ title: string }>(courseId) ?? { title: "" }
      ).title,
      "王道计算机考研 计算机网络",
    );
  } finally {
    driver.close();
  }
});

test("课程偏好：首次固化原列表顺序，隐藏保留槽位且新导入追加", async () => {
  const driver = createTestDb();
  insertCourse(driver, "order_a", { title: "A" });
  insertCourse(driver, "order_b", { title: "B" });
  insertCourse(driver, "order_c", { title: "C" });
  driver
    .prepare("UPDATE courses SET updated_at = ? WHERE id = ?")
    .run("2026-11-20T00:00:00.000Z", "order_a");
  driver
    .prepare("UPDATE courses SET updated_at = ? WHERE id = ?")
    .run("2026-11-22T00:00:00.000Z", "order_b");
  driver
    .prepare("UPDATE courses SET updated_at = ? WHERE id = ?")
    .run("2026-11-21T00:00:00.000Z", "order_c");

  const backend = createBackend(driver, {
    fetch: async () => jsonResponse(apiPayload()),
    now: () => new Date(NOW),
  });
  const preferences = createPreferencesService(driver);

  try {
    assert.deepEqual(
      backend.courses.list().map((course) => [course.id, course.sortIndex]),
      [
        ["order_b", 0],
        ["order_c", 1],
        ["order_a", 2],
      ],
    );

    preferences.setOrder(["order_a", "order_b", "order_c"]);
    assert.deepEqual(
      backend.courses.list().map((course) => course.id),
      ["order_a", "order_b", "order_c"],
    );
    assert.equal(backend.courses.get("order_b")?.sortIndex, 1);

    backend.courses.remove("order_b", 1);
    assert.deepEqual(
      backend.courses.list().map((course) => [course.id, course.sortIndex]),
      [
        ["order_a", 0],
        ["order_c", 2],
      ],
    );
    assert.equal(backend.courses.listHidden()[0]?.sortIndex, 1);

    preferences.setOrder(["order_c", "order_a"]);
    assert.deepEqual(
      backend.courses.list().map((course) => course.id),
      ["order_c", "order_a"],
    );
    backend.courses.restore("order_b", 2);
    assert.deepEqual(
      backend.courses.list().map((course) => course.id),
      ["order_c", "order_b", "order_a"],
    );

    const beforeFailure = driver
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get<{ value: string }>(COURSE_PREFERENCE_KEYS.order)?.value;
    assert.throws(
      () => preferences.setOrder(["order_a", "order_a"]),
      (error: unknown) =>
        error instanceof BackendError && error.code === "VALIDATION_FAILED",
    );
    assert.throws(
      () => preferences.setOrder(["order_a", "not_a_course"]),
      (error: unknown) =>
        error instanceof BackendError && error.code === "VALIDATION_FAILED",
    );
    assert.equal(
      driver
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get<{ value: string }>(COURSE_PREFERENCE_KEYS.order)?.value,
      beforeFailure,
    );

    driver
      .prepare("UPDATE courses SET updated_at = ? WHERE id = ?")
      .run("2030-01-01T00:00:00.000Z", "order_a");
    assert.deepEqual(
      backend.courses.list().map((course) => course.id),
      ["order_c", "order_b", "order_a"],
    );

    preferences.setOrder(["order_b", "order_a", "order_c"]);
    assert.deepEqual(
      backend.courses.list().map((course) => course.id),
      ["order_b", "order_a", "order_c"],
    );

    const created = await backend.courses.importVideo({
      url: `https://www.bilibili.com/video/${BVID}`,
    });
    assert.equal(created.sortIndex, 3);
    assert.deepEqual(
      backend.courses.list().map((course) => course.id),
      ["order_b", "order_a", "order_c", `c_video_${BVID}`],
    );
  } finally {
    driver.close();
  }
});

test("课程偏好：last 仅记录可见课程，重启保留且无效选择可恢复", () => {
  const driver = createTestDb();
  insertCourse(driver, "last_a", { title: "A" });
  insertCourse(driver, "last_b", { title: "B" });
  const backend = createBackend(driver, { now: () => new Date(NOW) });
  const preferences = createPreferencesService(driver);

  try {
    assert.equal(preferences.last(), null);
    assert.throws(
      () => preferences.select("missing"),
      (error: unknown) =>
        error instanceof BackendError && error.code === "COURSE_NOT_FOUND",
    );
    assert.equal(preferences.last(), null);

    preferences.select("last_a");
    assert.equal(preferences.last(), "last_a");
    assert.throws(
      () => preferences.select("missing"),
      (error: unknown) =>
        error instanceof BackendError && error.code === "COURSE_NOT_FOUND",
    );
    assert.equal(preferences.last(), "last_a");

    backend.courses.remove("last_a", 1);
    assert.equal(preferences.last(), null);
    assert.throws(
      () => preferences.select("last_a"),
      (error: unknown) =>
        error instanceof BackendError && error.code === "COURSE_NOT_FOUND",
    );
    preferences.select("last_b");
    assert.equal(createPreferencesService(driver).last(), "last_b");

    backend.courses.restore("last_a", 2);
    assert.equal(preferences.last(), "last_b");
    assert.equal(
      driver
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get<{ value: string }>(COURSE_PREFERENCE_KEYS.lastCourseId)?.value,
      JSON.stringify("last_b"),
    );
  } finally {
    driver.close();
  }
});

test("课程偏好：普通 get/list 只读查询不写 settings", () => {
  const driver = createTestDb();
  insertCourse(driver, "readonly_course", { title: "只读课程" });

  try {
    const before = driver
      .prepare("SELECT key, value FROM settings ORDER BY key")
      .all<{ key: string; value: string }>();

    assert.equal(listCourses(driver)[0]?.title, "只读课程");
    assert.equal(getCourse(driver, "readonly_course")?.title, "只读课程");
    assert.equal(
      getStats(driver, DATE).courses[0]?.title,
      "只读课程",
    );
    assert.deepEqual(
      driver
        .prepare("SELECT key, value FROM settings ORDER BY key")
        .all<{ key: string; value: string }>(),
      before,
    );
  } finally {
    driver.close();
  }
});
