# Bilibili Fixture 说明

本目录只保存手工构造、完全脱敏的 Bilibili 元数据样例，用于验证
`planner/src/bilibili/normalize.ts` 的 DTO 归一化行为。样例参考公开页面
常见响应外形手工编写，不是真实抓取结果，也不保证与上游未来接口一致。

## 文件与结构

| 文件 | 对应 DTO | 关键字段 |
|---|---|---|
| `bilibili/video-view.json` | 视频 view 响应 | `bvid`、`title`、`owner.name`、`pages[].cid/page/part/duration` |
| `bilibili/season-archives.json` | 合集逐集响应（`archives`） | `season_id`、`mid`、`title`、`owner.name`、`archives[].bvid/cid/page/title/duration` |
| `bilibili/favlist.json` | 公开收藏夹候选响应 | `info` 摘要、`medias[].type/title/upper`，并含重复和非法占位条目 |

`season-archives.json` 故意包含一个相同 `bvid:page` 的重复条目，用于验证
“去重并保留首次出现顺序”。`favlist.json` 包含视频、合集、不支持类型以及
缺少 `bvid` 的占位条目，用于验证结构化 warning。

归一化后的集字段固定为：

```text
videoKey = `${bvid}:${page}`
index / title / bvid / cid / page / durationSec
```

## 脱敏约束

- 所有 BVID、`season_id`、`mid`、`cid`、收藏夹 ID 与标题均为虚构占位值。
- 不包含真实账号、真实收藏夹 ID、真实课程链接或真实封面地址。
- 不包含 Cookie、`SESSDATA`、`bili_jct`、`buvid`、token、签名、弹幕、
  字幕、评论、播放/下载地址、视频流或任何登录凭据。
- 只保留计划所需的最小公开元数据；fixture 不得作为真实用户数据的导入样本。

## 归一化 warning

- `MISSING_FIELD`：必需字段缺失；能安全补齐时使用固定占位并告警。
- `INVALID_FIELD`：字段类型或值非法；无法形成稳定 `videoKey` 时跳过该集。
- `DUPLICATE_EPISODE`：同一合集中 `bvid:page` 重复，保留首次出现。
- `UNSUPPORTED_FAV_TYPE`：收藏夹条目不是视频或合集，未生成候选。
- `INVALID_FAV_ITEM`：视频/合集候选缺少必要标识，未生成候选。
- `ZERO_DURATION`：集时长为零，保留集但把处理交给上层。

## 验证

```powershell
cd planner
node --experimental-strip-types --test tests/fixtures.test.ts
```

提交新 fixture 前必须确认其中不含上述禁止字段，并同步更新对应测试。
