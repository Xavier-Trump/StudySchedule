# API 契约

版本 Draft v0.22 · 2026-12-02 · 状态：未冻结（新增 D8 本地观看用时统计；D1–D7 边界不变）

本契约使用 `/api` 作为逻辑路径前缀，DTO 使用 JSON 等价结构、UTF-8。时间点为 ISO 8601（`+08:00`），日期为 `YYYY-MM-DD`（`Asia/Shanghai`），时长为整数秒。

产品边界以 `product-decisions.md` v1.6 为准，排期语义以 `schedule-spec.md` v0.13 为准；本文件只定义边界。v1 客户端为 Expo（React Native）+ TypeScript，仅 Android；SQLite 使用 expo-sqlite，排期由共享 `planner-core` 实现；前端直接调用 TypeScript 后端服务，不通过本地 HTTP。iOS 不在本契约的交付范围。

## v0.5.0 实施约定

preferences.theme / setTheme、reminder / setReminder 保存本地偏好。备份载荷增加 retiredTaskIds，记录整集基线替代且无后继任务的旧任务。导入还检查完成记录、映射关系和历史区间。

## v0.4.0 实施约定

同进程 analytics.get(courseId 或 null, 7 或 30) 返回热力图、趋势、完成率、计划对照和单课预测。analytics.forecast(courseId) 供课程卡使用。仍可独立调用 stats.get() 查看原有统计汇总。

## v0.3.0 实施约定

同进程 plans.preview 支持三模式，plans.apply(changeId, acceptOverdue?) 要求显式接受不可行的截止日。baselines 提供 preview、apply、list、cancel、withdraw。backup 提供 exportJson、counts、preview、apply、lastExport、markExport。JSON schemaVersion 3 包含 episodeBaselines，表内字段沿用 SQLite 列名。

## v0.2.3 交付补充

同进程 preferences 提供 setAlias(id, alias 或 null)、setOrder(ids)、select(id)、last()。课程摘要 title 为显示名，存在别名时 originalTitle 保留原名，sortIndex 表示持久顺序。tasks.complete 仅新写入时额外返回 undo，含任务与记录 ID、各自版本和上海日期。tasks.undoCompletion(undo) 同事务检查身份与版本并复用历史删除。

## 1. 通用约定

### 1.1 同进程返回值与目标 HTTP 响应

App 0.2.2 直接调用 [BackendServices](../backend/src/index.ts)。同步方法直接返回业务数据，异步方法通过 Promise 返回数据。业务错误由同步方法抛出或使 Promise 拒绝，调用方捕获 `BackendError` 并读取 `code`、`message` 和 `details`。成功结果中的 `warnings[]` 仍须按 `code` 展示。

下文带 `ok` 的 JSON 示例展示未来 HTTP 适配器的响应信封：

```json
{ "ok": true, "data": {} }
```

```json
{
  "ok": false,
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "课程已被更新，请刷新后重试",
    "details": {}
  }
}
```

- HTTP 200 可包含 `data.warnings[]`；`4xx/5xx` 表示整体失败。
- 失败响应的 `message` 仅作兜底。
- 分页使用 `cursor` / `nextCursor`。

### 1.2 版本、预览与幂等

- 下文 `Idempotency-Key`、`Idempotency-Replayed` 等 Header 名是目标 HTTP 协议字段；当前 v1 同进程服务没有通用幂等重放缓存，未来 HTTP 适配器再映射为真实请求/响应头。
- 下文的 `409` 等数值状态码同样是未来 HTTP 适配器的注释；v1 一律按 `error.code` 判定结果。
- 目标 HTTP 契约要求更新或删除既有资源时显式携带 `expectedVersion`；创建课程、整库导入和单用户设置除外。计划保存和重排还需 `changeId`。
- 版本锁定的实体必须明确：课程级写操作（改名、删除、集编辑、刷新、计划保存、重排、加餐/移动 apply）使用 `courses.version`；所有任务动作（含 `progress`）使用 `tasks.version`；历史记录的改期/删除使用 `watch_records.version`；`plans.version` 只表示计划版本，不用于乐观锁。课程级写成功后 `courses.version + 1`。`backend.tasks.catchUpOverdue()` 是进程内维护操作而非 HTTP 写接口：至少一个任务实际改期时，每个受影响课程 `courses.version` 恰好 `+1` 一次；仅重铺但日期无变化时课程版本不变，也不更新 `courses.updated_at`。schedule apply 仅在 `changedTaskIds` 非空时课程版本 `+1`；变更集为空时成功但零写入，返回当前版本。
- 同进程计划保存与重排都调用 `backend.plans.apply(changeId)`。后端在预览时保存课程版本，应用时在事务中校验。加餐和移动调用 `backend.schedule.apply(preview.changeId, preview.courseVersion)`。
- 版本不匹配时抛出 `VERSION_CONFLICT`，未来 HTTP 适配器映射为 `409`。
- 计划/重排/加餐采用“预览 + `changeId` + 用户确认”；移动采用一次“移到这里”动作内部的 `previewMove` + `changeId` + `apply`，不展示独立移动预览或确认层。`changeId` 规则相同：
  - `changeId` 有效期 10 分钟；
  - 绑定规划输入哈希：课程版本、`basePlanVersion`、参数、相关 Task 的 `id/status/version/日期/区间`、相关 Episode 事实、相关 `episode_progress` 位置与 `updated_at`、`positionPolicy`、`previewDate`；任务/计划/进度等任务快照变化（含 preview 后 catch-up 改变任务快照）返回 `PREVIEW_EXPIRED`；课程版本不匹配返回 `VERSION_CONFLICT`，两类错误必须区分；
  - 过期、跨过午夜或任务/计划/进度快照变化返回 `PREVIEW_EXPIRED`；未来 HTTP 适配器映射为 `409`。
- 目标契约要求所有写操作携带幂等键（逻辑字段 `Idempotency-Key: <uuid>`）；24 小时内重放返回首次结果，结果元数据 `idempotencyReplayed: true` 对应未来 HTTP 响应头 `Idempotency-Replayed`。这是未来 HTTP 适配器语义；当前 v1 同进程服务没有通用 24 小时幂等缓存，`changeId` 也不是幂等键。`addManual` 另以“同集完整记录返回已有记录”实现自身幂等补记，不要求 `expectedVersion`。
- 同一 key 不同调用参数返回 `IDEMPOTENCY_CONFLICT`；未来 HTTP 适配器映射为 `409`。
- 未来 HTTP 适配器收到同一 `Idempotency-Key` 且调用参数完全一致时，可在进入服务前返回缓存结果（典型为调用超时或中断后的原样重试）；缓存命中不得再次执行 apply。收到 `VERSION_CONFLICT` 或 `PREVIEW_EXPIRED` 后必须重新读取、重新预览，并使用新的 `expectedVersion`、`changeId` 与新的幂等键。
- 当前 v1 的 `changeId` 由 `previewTokenStore.ts` 管理：进程内 `Map`，不写 SQLite、不跨进程或重启。plan/reschedule 使用 `chg_`，course refresh 使用 `chg_refresh_`，schedule extra/move 使用 `schg_`；三类共享 10 分钟 TTL，`nowMs >= expiresAtMs` 即失效。
- apply 命中存储中的 token 后先原子 `consume`（删除），再执行跨日、输入快照、课程版本、业务校验和事务。因此任何已消费 token 的 apply 尝试，无论成功、`VERSION_CONFLICT`、`PREVIEW_EXPIRED`、业务拒绝还是事务回滚，都不能用同一 `changeId` 重试，必须重新预览。`Idempotency-Key` 不能让已消费 token 复活；进程重启后 token 丢失，同样只能重新预览。
- 未来 HTTP 适配器如要满足 24 小时幂等重放，必须先检查幂等缓存并返回首次响应；未命中缓存时，已消费或已丢失的 token 仍返回 `PREVIEW_EXPIRED`。不能把“同幂等键重试”解释为重新执行本地 apply。
- schedule 的 `previewExtra`/`previewMove` 与 plan/reschedule 使用相同的 10 分钟、一次性、跨日失效规则；其输入指纹额外绑定 `previewDate`、操作参数、课程版本/`plan_stale`、active plan 全字段、Episodes、`episode_progress` 和该课程全部 tasks。apply 必须同时带 `changeId` 和 `expectedCourseVersion`；前端必须传预览返回的 `preview.courseVersion`，不能使用页面 props 的 `course.version`。preview 后发生 catch-up 等任务快照变化返回 `PREVIEW_EXPIRED`，课程版本显式变化返回 `VERSION_CONFLICT`；任一失败尝试都已消费 `changeId`。
- 历史记录不使用 `changeId`；`updateDate`/`removeRecord` 使用 `watch_records.version` 作为 `expectedVersion`。历史改期不修改任务，也不改变课程版本；新增 manual 或删除任一记录会递增课程版本并可能置 `plan_stale=1`，但不会自动重排。删除 task 记录时，只有关联任务当前仍为 `done` 才在同一事务恢复 `pending`。

### 1.3 运行与调用边界

- v1 中 React Native 前端与 TypeScript 后端服务位于同一应用、同一 JS 运行时；前端直接 `import` 服务模块并调用，不启动 HTTP 服务器，不使用本地端口、Token 或独立鉴权。
- SQLite 通过 `SqliteDriver` 端口适配 expo-sqlite；排期算法由 `planner-core` 提供。二者属于实现细节，不改变本契约的路径、DTO 或错误语义。
- HTTP 方法、路径和查询参数描述目标契约。当前同进程调用以 `BackendServices` 的方法签名为准。
- 可选 `127.0.0.1` HTTP 仅作为未来接缝：若将来启用，只绑定本机回环地址、随机端口，请求头 `X-Local-Token` 必须匹配一次性 token；该能力不属于 v1 验收。
- App 的计划、历史与日程操作使用以下同步方法：

```text
backend.plans.preview(courseId, input?)
backend.plans.apply(changeId)

backend.history.get(from, to)
backend.history.addManual(courseId, episodeId, watchedOn)
backend.history.updateDate(recordId, watchedOn, expectedVersion)
backend.history.removeRecord(recordId, expectedVersion)

backend.schedule.previewExtra(courseId, count)
backend.schedule.previewMove(taskId, targetDate)
backend.schedule.apply(changeId, expectedCourseVersion)
```

- `backend.tasks.catchUpOverdue()` 是进程内任务维护方法，不是 HTTP 写接口；返回 DTO 与语义见 §4.9。

### 1.4 深链与续播

Task DTO 提供：

- `resumeSec`：服务端计算，规则见 `schedule-spec.md` §6.2；无有效区间（不可用、零时长或 `startSec >= durationSec`）时为 `null`；
- `appScheme`: `bilibili://video/{bvid}?p={page}&t={resumeSec}`；
- `playUrl`: `https://www.bilibili.com/video/{bvid}?p={page}&t={resumeSec}`。

仅允许 `bilibili.com`、`b23.tv`、`bilibili://`。无 `bvid` 的手动课程或 `resumeSec=null` 的任务，两者为 `null`。前端不得自行拼接。

## 2. 枚举

```ts
type InputType = "url" | "bvid" | "season" | "fav";
type SourceType = "video" | "season" | "manual";
type PlanMode = "daily_minutes" | "daily_episodes" | "deadline";
type PositionPolicy = "replan_full" | "split_at_position";
type TaskStatus = "pending" | "done" | "skipped" | "superseded";
type BlockedReason = "EPISODE_UNAVAILABLE" | "EPISODE_EXCLUDED" | "DURATION_CHANGED";
type CompletedBy = "manual" | "position";
type HistorySource = "task" | "manual";
type ScheduleChangeKind = "extra" | "move";
type ScheduleWarningCode =
  | "DAILY_EPISODE_OVERLOAD"
  | "EXTRA_TARGET_MOVED_TO_WORKDAY"
  | "SOURCE_DAY_UNDERFILLED";
type WarningCode =
  | "DEADLINE_INFEASIBLE" | "DAILY_OVERLOAD" | "DAILY_EPISODE_OVERLOAD"
  | "GLOBAL_DAILY_OVERLOAD" | "OUT_OF_ORDER" | "PLAN_STALE"
  | "UNAVAILABLE_EPISODES" | "ZERO_DURATION_EPISODES" | "EPISODE_EXCLUDED"
  | "LONG_EPISODE" | "NEW_EPISODES_UNSCHEDULED"
  | "PASSED_SEGMENTS_PENDING" | "START_DATE_IGNORED"
  | "OVERDUE_TASKS_REPLANNED" | "BLOCKED_PENDING_TASKS"
  | "TASK_CLIPPED_TO_DURATION";

type SequenceGap = {
  code: "OUT_OF_ORDER";
  courseId: string;
  planId: string;
  earlierEpisodeId: string;
  earlierEpisodeIndex: number;
  earlierEpisodeTitle: string;
  earliestPendingEpisodeIndex: number;
  earliestPendingScheduledDate: string;
  message: string;
  repair:
    | { kind: "restore_task"; taskId: string; taskVersion: number }
    | {
        kind: "replan";
        reason: "MISSING_TASK" | "MULTIPLE_PENDING_SEGMENTS";
      };
};
```

### 2.1 日级警告细节

```ts
type DailyOverloadDetails = {
  courseId: string;
  planId: string;
  date: string;
  mode: "daily_minutes" | "deadline";
  plannedSec: number;
  budgetSec: number;
  plannedMinutes: number;
  budgetMinutes: number;
};

type DailyEpisodeOverloadDetails = {
  courseId: string;
  planId: string;
  date: string;
  plannedEpisodes: number;
  budgetEpisodes: number;
};

type GlobalDailyOverloadDetails = {
  date: string;
  plannedMinutes: number;
  warningMinutes: number;
  courseCount: number;
  planCount: number;
};
```

- `DAILY_OVERLOAD` 只在 `daily_minutes` / `deadline` 产生，按 `(courseId, planId)` 分组；`plannedSec > budgetSec` 才告警，禁止把逐任务 `ceil` 后的 `plannedMinutes` 相加判定。`plannedMinutes` / `budgetMinutes` 只作展示。
- `DAILY_EPISODE_OVERLOAD` 只在 `daily_episodes` 产生，按 `(courseId, planId)` 分组；`plannedEpisodes` 是该计划该日非 superseded `pending`/`done`/`skipped` 任务中不同 `episodeId` 的数量。正常生成永不超集数，告警可由移动、加餐或历史 blocked 造成。
- `GLOBAL_DAILY_OVERLOAD` 是全库软警告，每个受影响日期最多一次；计算规则见 `schedule-spec.md` §12.2，详情字段如上方类型。
- 上述日级警告均不阻断预览、保存、schedule apply 或重排。
- schedule 预览/apply 的 `ScheduleWarning.code` 是普通字符串，不复用日查询的 `WarningCode` 联合类型；`EXTRA_TARGET_MOVED_TO_WORKDAY` 与 `SOURCE_DAY_UNDERFILLED` 也必须按字符串展示，不能因类型未列入而丢弃。

## 3. 核心 DTO

### 3.1 Source 与手动课程

以下每个对象是独立的 Source 示例，不是单个数组：

```text
{ "type": "season", "seasonId": 7626325, "mid": 12098841 }
{ "type": "video", "bvid": "BV1xx411c7mD" }
{
  "type": "manual",
  "episodes": [
    { "title": "第 1 讲", "durationSec": 2700, "bvid": null, "page": null, "url": null }
  ]
}
```

- `SourceType` 不含 `fav`；收藏夹只是解析输入，条目最终归约为 `season` 或 `video`。
- 手动课程单集字段：`title`（必填）、`durationSec`（必填，>0）、`bvid`/`page`/`url`（可选）。
- 服务端为手动集生成 `videoKey="manual:<uuid>"`；若提供 bvid/page，则为 `bvid:page`。
- 提供 `bvid` 但未提供 `page` 时按 `page=1` 归一化。
- 无深链字段时，Task 的 `playUrl`/`appScheme` 为 `null`，前端显示“无链接”，不得阻断其他操作。
- 内部资源 ID（`courseId`、`episodeId`、`taskId`、`planId`）一律是不透明字符串；`seasonId`、`mid`、`cid`、`page` 属于 B 站上游数值 ID，可按原始数值传输，前端不得用它们推导本地关系。

### 3.2 PreviewEpisode 与 Episode

解析预览（未落库）：

```json
{
  "videoKey": "BV1xx411c7mD:1",
  "index": 1,
  "title": "1.1 计算机网络概述",
  "bvid": "BV1xx411c7mD",
  "page": 1,
  "durationSec": 2700
}
```

已落库的 Episode：

```json
{
  "id": "ep_01J8Z9K3W7",
  "videoKey": "BV1xx411c7mD:1",
  "index": 1,
  "title": "1.1 计算机网络概述",
  "bvid": "BV1xx411c7mD",
  "cid": 123456,
  "page": 1,
  "durationSec": 2700,
  "coverUrl": "https://i0.hdslb.com/...",
  "available": true,
  "excludedFromPlan": false,
  "positionSec": 600,
  "playUrl": "https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=600",
  "appScheme": "bilibili://video/BV1xx411c7mD?p=1&t=600"
}
```

- `id` 为不透明 UUID；`index` 为课程内 1-based 展示序号，按 `ordinal` 生成。

### 3.3 PlanParams

```json
{
  "mode": "daily_minutes",
  "dailyMinutes": 90,
  "dailyEpisodes": null,
  "deadline": null,
  "maxDailyMinutes": null,
  "speed": 1.0,
  "noteFactor": 1.0,
  "startDate": "2026-11-25",
  "restWeekdays": [7],
  "skipDates": []
}
```

- `daily_minutes`：必填 `dailyMinutes`；`dailyEpisodes`、`deadline`、`maxDailyMinutes` 必须为 `null`。
- `daily_episodes`：必填 `dailyEpisodes`，`dailyMinutes` 必须为 `null`，不允许 `deadline`/`maxDailyMinutes`；planner 整集不拆，满 N 集后不再装集。某日已 `done` 的集按 `scheduled_date` 去重占用当日额度，`skipped` 不占；planner 只为剩余额度生成新 pending。该“不拆集”只约束生成；用户显式加餐/移动是 §4.8 的例外。时间只由响应中的每日合计展示/提示，不构成第二硬约束，也不产生 `DAILY_OVERLOAD`。
- `deadline`：必填 `deadline` 与 `maxDailyMinutes`；请求中的 `dailyMinutes`、`dailyEpisodes` 必须为 `null`；生效的 `dailyMinutes` 由服务端计算并存入 Plan。
- 三种模式三选一，v1 不支持“每日集数 + 每日分钟”双硬约束。每日预算与集数上限都按单课程计算，不做跨课程硬约束；全局合计只通过 `globalDailyMinutesWarning` 产生软警告，不阻断 preview/apply/schedule apply/reschedule。
- 首次计划：`startDate` 必须 `>= today` 且最多未来 365 天，过去返回 `START_DATE_IN_PAST`。课程已有任务时：任何非今天值（包括过去日期）都被忽略，实际生效值为今天并返回警告 `START_DATE_IGNORED`，不返回 `START_DATE_IN_PAST`。
- `speed` / `noteFactor` 最多 3 位小数。

### 3.4 Task

```json
{
  "id": "tk_01J8ZA2M4Q",
  "courseId": "c_01",
  "courseTitle": "计算机网络",
  "planId": "pl_02",
  "planVersion": 2,
  "episodeId": "ep_01J8Z9K3W7",
  "episodeIndex": 1,
  "videoKey": "BV1xx411c7mD:1",
  "episodeTitle": "1.1 计算机网络概述",
  "episodeDurationSec": 2700,
  "plannedDate": "2026-11-25",
  "scheduledDate": "2026-11-25",
  "startSec": 0,
  "endSec": 1380,
  "resumeSec": 600,
  "plannedMinutes": 23,
  "status": "pending",
  "blockedReason": null,
  "skipReason": null,
  "overdue": false,
  "completedAt": null,
  "completedBy": null,
  "playUrl": "https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=600",
  "appScheme": "bilibili://video/BV1xx411c7mD?p=1&t=600",
  "version": 1
}
```

- `blockedReason` 由服务端按当前 Episode 状态派生，不落库；只对 pending 有值。blocked pending 可显式 `complete` 或 `skip`，但在 Episode 恢复前不会进入重排。
- `blockedReason` 优先级固定为：`available=0` 或 `durationSec=0` → `EPISODE_UNAVAILABLE`；否则 `excludedFromPlan=true` → `EPISODE_EXCLUDED`；否则 `startSec >= durationSec` → `DURATION_CHANGED`。
- 时长缩短但任务仅部分越界（`startSec < durationSec < endSec`）时，`blockedReason` 仍为 `null`；读取带 `TASK_CLIPPED_TO_DURATION` 的候选状态，下一次重排裁剪后再写回。
- `resumeSec` 在位置落在有效区间内时等于位置；否则等于 `startSec`；无有效区间时为 `null`，`playUrl`/`appScheme` 同时为 `null`。
- `plannedMinutes` 是生成时快照，可直接展示。
- `planId` 中的任务包含 split 产生的 done 前缀；`taskCount` 统计 active plan 内全部非 superseded 任务。

### 3.5 Plan

```json
{
  "id": "pl_02",
  "courseId": "c_01",
  "version": 2,
  "mode": "daily_minutes",
  "params": {
    "mode": "daily_minutes",
    "dailyMinutes": 90,
    "dailyEpisodes": null,
    "deadline": null,
    "maxDailyMinutes": null,
    "speed": 1.0,
    "noteFactor": 1.0,
    "startDate": "2026-11-25",
    "restWeekdays": [7],
    "skipDates": []
  },
  "status": "active",
  "finishDate": "2026-12-05",
  "taskCount": 30,
  "remainingMinutes": 684,
  "createdAt": "2026-11-25T10:00:00+08:00"
}
```

`deadline` 模式下，`params.dailyMinutes` 为服务端算出的生效值，`maxDailyMinutes` 保留上限。

计划示例的 `version` 是计划自身版本；`PUT /plan` 的 `expectedVersion` 锁定 `courses.version`，两者不可混用。

`finishDate` 是计划生成时的预计完成日期；单任务完成/移动/加餐不反写计划版本，也不宣称实际完成日期。

### 3.6 CourseSummary 与 CourseDetail

```json
{
  "id": "c_01",
  "title": "计算机网络 · 自顶向下",
  "source": { "type": "season", "seasonId": 7626325, "mid": 12098841 },
  "coverUrl": "https://...",
  "ownerName": "某 UP 主",
  "version": 3,
  "planStale": false,
  "episodeCount": 42,
  "plannableCount": 40,
  "totalDurationSec": 72000,
  "progress": {
    "completedVideoSec": 31000,
    "percent": 43,
    "completedEpisodes": 18,
    "remainingMinutes": 684
  },
  "activePlan": { }
}
```

- `CourseDetail` 额外返回 `episodes` 与必需的 `sequenceGap`；无顺序缺口时为 `null`。`sequenceGap` 只做提示，不自动改任务。
- `percent` 向下取整；`remainingMinutes` 由所有非 superseded pending（含 blocked）计算。
- `completedEpisodes` 只统计**完整集区间**已被 done 任务覆盖的集；只看了一部分、或 split 后仍有 pending 后缀的集不计入。
- `taskCount` 含该 Plan 内的 done 前缀、pending、skipped，不含 superseded。

`CourseSummary.activePlan` 的摘要结构为：

```json
{
  "id": "pl_02",
  "version": 2,
  "mode": "daily_episodes",
  "dailyEpisodes": 3,
  "startDate": "2026-11-25",
  "finishDate": "2026-12-05",
  "restWeekdays": [7],
  "skipDates": []
}
```

`activePlan` 同时返回 `restWeekdays` 与 `skipDates`，供课程级日程工作台按当前课程自己的工作制判断可见工作日；不得改用全局日历的 `isRestDay`。损坏或缺失的规则 JSON 安全回退为空数组，不阻断课程读取。

### 3.6.1 SequenceGap 检测

`sequenceGap` 只检查课程的 active `daily_episodes` 计划；没有 active plan、模式不是 `daily_episodes`，或该计划没有 pending 任务时返回 `null`。

1. 按既有 pending 稳定顺序（`scheduled_date`、Episode `ordinal`、`start_sec`、`task_id`）取队首任务。
2. 检查所有 `ordinal` 小于队首、且可排的 Episode（`available=1`、`duration_sec>0`、`excluded_from_plan=0`），按 `ordinal` 升序找第一个未解决集。
3. 已解决条件：存在 `source="manual"` 且覆盖完整 `[0,duration)` 的 `watch_records`；或该集全部 `done`/`skipped` 的非 superseded 任务区间完整覆盖 `[0,duration)`。部分完成、task 记录或 `positionSec` 不算整集解决。
4. 未解决集在当前 active plan 恰有一个 pending 任务时，`repair.kind="restore_task"` 并返回该 `taskId/taskVersion`；零个 pending 时返回 `replan/MISSING_TASK`；多个 pending 段时返回 `replan/MULTIPLE_PENDING_SEGMENTS`。
5. 不可用、被排除、零时长的较早 Episode 不产生缺口。检测不自动移动任务、不自动应用重排，也不改变“移到队尾”=`defer` 到队尾的语义。

### 3.7 Apply 结果

当前 `backend.plans.apply(changeId)` 直接返回 [PlanApplyDTO](../backend/src/types.ts)，含 `planId`、`planVersion`、`taskCount`、`finishDate`、`keptTaskCount` 和 `supersededTaskCount`。课程刷新返回 `CourseRefreshApplyDTO`。

以下对象是目标 HTTP 契约中成功响应的 `data` 示例。

```json
{
  "plan": { },
  "newTaskCount": 30,
  "supersededTaskCount": 4,
  "keptTaskCount": 12,
  "finishDate": "2026-12-05"
}
```

重排返回同样结构，额外带 `changeId`。刷新返回：

```json
{
  "course": { },
  "applied": {
    "added": 2,
    "readded": 0,
    "removed": 1,
    "durationChanged": 0
  },
  "planStale": true
}
```

`newTaskCount` 含 split 产生的 done 前缀；`keptTaskCount` 是冻结的旧 done/skipped 数，不属于新 Plan。

### 3.7.1 HiddenCourseSummary 与 RestoreCourseResult

```json
{
  "id": "c_01",
  "title": "计算机网络 · 自顶向下",
  "sourceType": "season",
  "sourceUrl": "https://www.bilibili.com/video/BV...",
  "ownerName": "某 UP 主",
  "coverUrl": "https://...",
  "episodeCount": 42,
  "plannableCount": 40,
  "version": 4,
  "planStale": false,
  "activePlan": { },
  "hiddenAt": "2026-11-27T13:20:00.000Z"
}
```

`HiddenCourseSummary` 是 `CourseSummary` 加必填 `hiddenAt`（ISO 8601）。恢复结果：

```json
{
  "restored": true,
  "course": { }
}
```

`course` 为恢复后的完整 `CourseDetail`。恢复不修改 plans、tasks、watch_records、episode_progress 或 task_events。

### 3.8 History DTO（v1 同进程）

```ts
type HistoryEntryDTO = {
  id: string;
  courseId: string;
  courseTitle: string;
  episodeId: string;
  episodeIndex: number;
  episodeTitle: string;
  taskId: string | null;
  source: HistorySource;          // "task" | "manual"；内部字段，UI 不显示来源
  watchedOn: string;              // YYYY-MM-DD，Asia/Shanghai
  startSec: number;
  endSec: number;
  durationSec: number;            // endSec - startSec，派生字段，不落库
  version: number;
};

type HistoryDayDTO = {
  date: string;
  entries: HistoryEntryDTO[];
  dayCount: number;
  dayDurationSec: number;
};

type HistoryRangeDTO = {
  from: string;
  to: string;
  days: HistoryDayDTO[];          // 含首尾，空日期也返回 entries=[]
};

type RemoveRecordResult = {
  removed: true;
  taskRestored: boolean;
};
```

- `backend.history.get(from, to)` 校验 `from <= to`，含首尾最多 62 天；超过返回 `VALIDATION_FAILED`。按 `watchedOn`、Episode `ordinal`、`startSec`、`id` 排序；软删除课程默认不返回，但空日期仍出现在 `days[]`。
- `source="task"` 由完成任务自动写入，`taskId` 非空，区间复制任务实际 `[startSec,endSec)`；`source="manual"` 只能由用户整集补记，`taskId=null`，区间固定 `[0,durationSec)`。
- `source` 仍保留用于删除 task 记录时的任务状态判定（仅仍在 `done` 时可恢复）与整集基线判定，不是前端操作分类；UI 对所有记录显示相同字段、改期入口和删除入口。
- `addManual(courseId, episodeId, watchedOn)` 接受任意未软删除的本地课程，但 Episode 必须属于该 `courseId`、`available=1` 且 `durationSec>0`；不要求它是主计划页当前/首门课程。`watchedOn` 必须有效、`>=2000-01-01`、且不晚于上海今天。写入 manual 记录 `version=1`，课程 `version + 1`，有 active plan 时 `plan_stale=1`；不修改 tasks/plans。
- 同课程同集已有覆盖整集的记录（不限定 `source`，因此 task 完整记录也可能命中）时，`addManual` 返回该已有记录，不新增行、不改日期、不递增课程版本；这是幂等 no-op，不是错误。
- `updateDate(recordId, watchedOn, expectedVersion)` 可修改 task 或 manual 记录的 `watchedOn`；只更新 `watched_on/version/updated_at`，不修改 tasks、不递增课程版本、不改变 `plan_stale`。版本不匹配返回 `VERSION_CONFLICT` 且零写入。
- `removeRecord(recordId, expectedVersion)` 接受任意 `source`。删除始终在**同一事务**删除 `watch_records` 行、令课程 `version + 1`，并在有 active plan 时置 `plan_stale=1`；不自动改 plans，用户需重新预览/apply。后续任务处理按以下分支执行：
  - `task_id` 非空且关联任务当前存在、`status='done'`（含已归档计划）：恢复任务为 `pending`，清空 `skip_reason`、`completed_at`、`completed_by`、`completed_position_sec`，任务 `version + 1`、`updated_at=now`，返回 `taskRestored=true`。
  - 关联任务当前存在但为 `pending`/`skipped`/`superseded`：只删除历史，不改任务，返回 `taskRestored=false`。
  - 关联任务不存在（理论 FK 异常）：仍成功删除历史并提交，不修改任何任务，返回 `taskRestored=false`。
  - `manual` 记录（`task_id=null`）：只删除历史，返回 `taskRestored=false`。
- `removeRecord` 接受任意关联任务状态。版本冲突抛出 `VERSION_CONFLICT`，记录不存在（含重复删除）抛出 `VALIDATION_FAILED`，`details.reason="HISTORY_NOT_FOUND"`。两种错误均不写入。
- 历史 `durationSec` 只是记录区间长度，不是“精确专注时长”；task 记录可能是整集的一段，manual 才是整集。

### 3.9 Schedule DTO（加餐与移动）

```ts
type ScheduleDayDTO = {
  date: string;
  episodeIds: string[];           // 该日 pending 的 episodeId，按队列顺序
  episodeCount: number;           // 该日 pending 去重集数
  doneEpisodeCount: number;       // 该日 done 去重集数
  overBy: number;                 // max(0, pending+done/skipped 集数 - dailyEpisodes)
};

type SchedulePreviewBaseDTO = {
  changeId: string;
  courseId: string;
  courseVersion: number;         // preview 时的课程版本，apply 必须回传
  basePlanId: string;
  previewDate: string;
  targetDate: string;
  firstDayCapacity: number;
  days: ScheduleDayDTO[];
  finishDate: string;
  changedTaskIds: string[];      // 仅日期实际变化的任务
  warnings: ScheduleWarning[];
};

type ExtraPreviewDTO = SchedulePreviewBaseDTO & {
  kind: "extra";
  sourceDate: null;
  count: number;
  movedTaskId: null;
  firstWorkday: string;
};

type MovePreviewDTO = SchedulePreviewBaseDTO & {
  kind: "move";
  sourceDate: string;
  count: null;
  movedTaskId: string;
};

type ScheduleApplyDTO = {
  kind: ScheduleChangeKind;
  courseId: string;
  courseVersion: number;         // 零变更时返回当前版本
  planId: string;
  targetDate: string;
  sourceDate: string | null;
  affectedTaskCount: number;     // 实际改期任务数
  finishDate: string;
  days: ScheduleDayDTO[];
  warnings: ScheduleWarning[];
  changedTaskIds: string[];      // 仅日期实际变化的任务
  firstWorkday: string | null;
};
```

- `previewExtra(courseId, count)`：`count` 必须是 `1..50` 的整数；只有 active `daily_episodes` 可用；pending 少于 `count` 返回 `VALIDATION_FAILED` + `reason="INSUFFICIENT_PENDING"`，零写入。`targetDate` 固定为上海今天；若今天不是工作日/命中 `skipDates`，实际容量叠加在 `firstWorkday`（今天或之后第一个工作日），并返回 `EXTRA_TARGET_MOVED_TO_WORKDAY`。`days[]` 可包含空的 `targetDate`。
- 加餐只在 `firstWorkday` 叠加一次性 `count`，后续日恢复 `max(0, dailyEpisodes - 当日 done 集数)`；不改变 `dailyEpisodes`、不新建 PlanVersion。`firstDayCapacity` 是首日总容量（基准剩余 + `count`）。
- `previewMove(taskId, targetDate)`：任务必须存在、属于 active `daily_episodes`、状态 `pending`；目标不得早于上海今天、不得是休息日/`skipDates`、不得等于原日期。拒绝原因分别为 `MOVE_TO_PAST`、`MOVE_TO_NON_WORKDAY`、`NO_CHANGE`（`VALIDATION_FAILED.details.reason`）。若当前课程存在可顺延逾期 pending（`scheduled_date < 上海今天`，且 Episode `available=1`、`duration_sec>0`、`excluded_from_plan=0`、`task.start_sec < duration_sec`），`previewMove` 零写库返回 `VALIDATION_FAILED`，`details.reason="CATCH_UP_REQUIRED"`；blocked pending 不触发。前端收到后只自动 catch-up 一次、刷新工作台并提示重新长按选中并选择新日期，不自动无限重试。
- 移动保留目标日之前任务；目标日桶 = 原目标任务 + 被移动任务（追加桶尾），允许超过基准；目标日之后 pending 从下一工作日起按基准重铺。向后移动且源日剩余 pending 任务数低于容量时返回 `SOURCE_DAY_UNDERFILLED`；仅当 `sourceDate >= 上海今天` 时把 sourceDate 放进预览 `days[]` 并可能产生该警告，逾期任务后移不产生过去源日警告。目标日超集数返回 `DAILY_EPISODE_OVERLOAD`。
- `MovePreviewDTO.firstDayCapacity` 是目标日桶任务数，不是剩余可容纳额度；`MovePreviewDTO` 没有 `firstWorkday` 字段，`ScheduleApplyDTO.firstWorkday` 为 `null`。
- `changedTaskIds` 只包含**日期实际变化**的任务，`affectedTaskCount` 是实际改期任务数；日期未变的 pending 不更新 `version`/`updated_at`、不写事件。若 `changedTaskIds` 为空，apply 成功但零写入、课程版本不变（返回当前版本）；`days`/`finishDate`/`warnings` 仍基于全量队列。
- `apply(changeId, expectedCourseVersion)`：`changeId` 为进程内一次性 token、10 分钟有效、绑定预览输入快照；命中后先消费，再做跨日、输入、版本和事务校验，因此任何失败尝试都不能复用同一 `changeId`。跨日、任务/计划/进度变化或其他输入变化返回 `PREVIEW_EXPIRED`，课程版本不匹配返回 `VERSION_CONFLICT`，整次回滚。只更新日期实际变化任务的 `scheduled_date/version/updated_at` 并写 `task_events`；日期未变的任务不更新版本/时间、不写事件；不修改 `plans`、`dailyEpisodes`、done/skipped/superseded。
- 两者 apply 仅在至少一个任务实际改期时课程 `version + 1`；`changedTaskIds` 为空时成功但零写入并返回当前版本。schedule apply 不主动修改 `plan_stale`。`warnings` 非阻断；`DAILY_EPISODE_OVERLOAD` 不拒绝 apply。`warnings[]` 同时包含 `days[]` 中每个日期的 `GLOBAL_DAILY_OVERLOAD`（按 proposed 队列叠加其他课程任务，每日期最多一条，排在本地警告之后）；apply 在事务内重算，不复用预览缓存。
- 当前 v1 移动/加餐仅支持 `daily_episodes`；分钟型计划的移动不在本接口范围内。

## 4. 端点

### 4.1 健康与配置

`GET /health`

```json
{ "ok": true, "data": { "version": "0.2.2", "dbOk": true, "bilibiliReachable": true } }
```

`GET /settings`、`PATCH /settings`

```json
{ "ok": true, "data": {
  "defaultSpeed": 1.0,
  "defaultNoteFactor": 1.0,
  "defaultDailyMinutes": 90,
  "defaultDailyEpisodes": 2,
  "defaultRestWeekdays": [7],
  "globalDailyMinutesWarning": 480,
  "longEpisodeMinutes": 180,
  "reminderTime": "20:00"
} }
```

设置是单用户配置，不参与乐观锁。

`PATCH /settings` 请求体只包含要修改的字段，例如：

```json
{
  "defaultSpeed": 1.5,
  "defaultDailyMinutes": 90,
  "defaultRestWeekdays": [7]
}
```

该请求不要求 `expectedVersion`；目标 HTTP 契约要求 `Idempotency-Key`，当前 v1 同进程实现没有通用幂等重放层。

`globalDailyMinutesWarning` 为整数分钟，默认 `480`，范围 `60..1440`；传 `null` 表示关闭。由后端读取并计算 `GLOBAL_DAILY_OVERLOAD` 与 `/calendar` 的 `globalOverloaded`，不能只由前端判定。`PATCH /settings` 可单独修改该字段；越界或非整数返回 `VALIDATION_FAILED`。

`longEpisodeMinutes` 为 `1..1440` 的整数，默认 `180`。每天集数模式的首次预览和重排预览读取当前设置，单集剩余预计学习分钟达到阈值时提示 `LONG_EPISODE`。应用时沿用预览中的阈值，警告不改变排期。

`reminderTime` 仍仅由前端消费，后端不调度；关闭 `globalDailyMinutesWarning` 只关闭全局软提示，不影响每课程硬预算。

v1 设置中没有登录态、Cookie 或账号凭据字段；前端不要把“检查登录状态”做成必需流程。v2 登录必须独立开关，并通过合规评审后才能出现。

### 4.2 解析与来源展开

`POST /resolve`

```json
{ "input": "https://space.bilibili.com/xxx/favlist?fid=123456", "cursor": null, "limit": 20 }
```

- `limit` 默认 20，最大 50；单个收藏夹最多返回 200 个候选。
- 收藏夹分页只按 fav 列表分页请求，不逐条展开，避免 N 次上游请求。
- 公开收藏夹解析是 best-effort：无 Cookie 可能返回空列表或受限结果。私有收藏夹触发 `AUTH_REQUIRED`，`details.fallback="manual_import"`。App 0.2.2 提示改为公开收藏夹或粘贴单视频链接，不弹出登录框。手动填写课程信息仍属目标契约。
- v1 不保存 Cookie、不要求用户粘贴 Cookie；扫码登录属于 v2，且必须先通过合规评审。

响应：

```json
{
  "ok": true,
  "data": {
    "inputType": "fav",
    "candidates": [
      {
        "source": { "type": "season", "seasonId": 7626325, "mid": 12098841 },
        "title": "计算机网络 · 自顶向下",
        "coverUrl": "https://...",
        "ownerName": "某 UP 主",
        "episodeCount": null,
        "needsExpansion": true,
        "sampleEpisodes": []
      }
    ],
    "totalCandidates": 87,
    "nextCursor": "20",
    "warnings": []
  }
}
```

- 候选级问题也放进 `data.warnings[]`，用 `details.source` 指向候选；不要在 `data.candidates[]` 内再嵌 `warnings`。

`POST /sources/expand`

```json
{ "source": { "type": "season", "seasonId": 7626325, "mid": 12098841 } }
```

响应：

```json
{
  "ok": true,
  "data": {
    "source": { "type": "season", "seasonId": 7626325, "mid": 12098841 },
    "title": "计算机网络 · 自顶向下",
    "coverUrl": "https://...",
    "ownerName": "某 UP 主",
    "episodeCount": 42,
    "totalDurationSec": 72000,
    "episodes": [
      {
        "videoKey": "BV1xx411c7mD:1",
        "index": 1,
        "title": "1.1 计算机网络概述",
        "bvid": "BV1xx411c7mD",
        "page": 1,
        "durationSec": 2700
      }
    ],
    "warnings": []
  }
}
```

- 只读，不落库；与创建课程时的服务端拉取一致。
- `episodes` 返回该来源的**完整**集列表（最多 1000 条），供前端做集数范围选择；`resolve` 里的 `sampleEpisodes` 才是 5 条预览。
- 单来源最多 1000 集，超过返回 `SOURCE_TOO_LARGE`。
- 目标契约中的 `manual` source 直接回显请求中的 episodes，不访问上游。
- 番剧、直播、专栏、课程类条目不出现在候选里，原因计入 `warnings`。

### 4.3 课程

`GET /courses`

```json
{ "ok": true, "data": { "courses": [ ], "nextCursor": null } }
```

- 查询参数：`cursor`、`limit`（默认 20，最大 50）、可选 `query`。`query` 只用于标题/UP 主筛选，不改变计划数据。

`POST /courses`

```json
{
  "source": { "type": "season", "seasonId": 7626325, "mid": 12098841 },
  "title": "计算机网络",
  "includeVideoKeys": null
}
```

手动课程（目标契约，当前 App 和同进程服务均未接入）：

```json
{
  "source": {
    "type": "manual",
    "episodes": [
      { "title": "第 1 讲", "durationSec": 2700, "bvid": null, "page": null, "url": null }
    ]
  },
  "title": "自定义课程"
}
```

- `includeVideoKeys=null` 表示纳入全部可排集；传数组时其余集 `excludedFromPlan=true`。
- 服务端重新拉取并校验全量集；单课程最多 1000 集。
- 目标 HTTP 契约要求 `Idempotency-Key`，同一 key 重复创建不得产生第二门课程；当前 v1 依赖课程源标识与业务幂等，不提供通用幂等重放缓存。
- 返回 `201` + `CourseDetail`，不含计划。

`GET /courses/{id}`：`CourseDetail`。

`PATCH /courses/{id}`

```json
{ "title": "计算机网络（第二轮）", "expectedVersion": 3 }
```

返回更新后的 `CourseSummary`。

`DELETE /courses/{id}?expectedVersion=3`

软删除；任务、进度、统计历史保留，默认查询不可见。

返回 `{ "ok": true, "data": { "deleted": true } }`。

`GET /courses/hidden`

```json
{ "ok": true, "data": { "courses": [ ], "nextCursor": null } }
```

仅返回 `deleted_at IS NOT NULL` 的课程，按 `hiddenAt DESC, id ASC` 排序；元素为 `HiddenCourseSummary`。默认课程列表与 `GET /courses/{id}` 继续排除隐藏课程。v1 同进程调用为 `backend.courses.listHidden()`，返回值不带分页信封。

`POST /courses/{id}/restore`

```json
{ "expectedVersion": 4 }
```

仅允许恢复隐藏课程；`expectedVersion` 锁定 `courses.version`。成功后清空 `deleted_at`、课程版本 `+1`、返回 `{ restored: true, course: CourseDetail }`。恢复不重建计划、不重排任务、不改动任务/历史/进度/事件，也不自动选中或重排。课程不存在或未隐藏返回 `COURSE_NOT_FOUND`，版本不匹配返回 `VERSION_CONFLICT`，两种情况均零写入。v1 同进程调用为 `backend.courses.restore(courseId, expectedVersion)`。

`PATCH /courses/{id}/episodes/{episodeId}`

```json
{
  "title": "自定义标题",
  "durationSec": 2700,
  "bvid": null,
  "page": null,
  "url": null,
  "excludedFromPlan": false,
  "expectedVersion": 3
}
```

用于缺失时长或手动补链接；修改 `bvid/page` 会重新计算 `videoKey` 并检查课程内冲突。v1.1 可选。

返回更新后的 `Episode`。

- 此端点的 `expectedVersion` 锁定 `courses.version`，不是 Episode 版本；成功后课程版本递增。

修改 `durationSec`、`bvid/page` 或 `excludedFromPlan` 时，若课程存在 active plan，设置 `planStale=1`。

### 4.4 刷新

`POST /courses/{id}/refresh/preview`

```json
{ "expectedVersion": 3 }
```

响应：

```json
{
  "ok": true,
  "data": {
    "changeId": "chg_...",
    "baseVersion": 3,
    "diff": {
      "added": [ ],
      "readded": [ ],
      "removed": [ ],
      "durationChanged": [
        {
          "episodeId": "ep_01J8Z9K3W7",
          "videoKey": "BV1xx411c7mD:1",
          "oldDurationSec": 3600,
          "newDurationSec": 2400
        }
      ],
      "metadataChanged": [ ]
    },
    "requiresReschedule": true,
    "warnings": [
      { "code": "PLAN_STALE", "message": "有 1 集时长变化，当前计划可能过期" }
    ]
  }
}
```

`POST /courses/{id}/refresh/apply`

```json
{ "changeId": "chg_...", "expectedVersion": 3 }
```

只应用元数据差异，返回 Apply 结果中的刷新结构；不写 Task、不重排。

### 4.5 计划

当前 App 与后端已接通三模式，超期确认通过 apply 的第二个布尔参数传递。首次生成和重新排期均使用 §1.3 的 `backend.plans.preview`，用户确认后调用 `backend.plans.apply(preview.changeId)`。下列 §4.5、§4.6 的多模式请求、`expectedVersion` 和 `acceptOverdue` 字段描述目标 HTTP 契约。

`POST /courses/{id}/plan/preview`

```json
{
  "mode": "daily_minutes",
  "dailyMinutes": 90,
  "dailyEpisodes": null,
  "deadline": null,
  "maxDailyMinutes": null,
  "speed": 1.0,
  "noteFactor": 1.0,
  "startDate": "2026-11-25",
  "restWeekdays": [7],
  "skipDates": [],
  "positionPolicy": "split_at_position"
}
```

响应：

```json
{
  "ok": true,
  "data": {
    "changeId": "chg_...",
    "courseId": "c_01",
    "previewDate": "2026-11-25",
    "basePlanVersion": 2,
    "positionPolicy": "split_at_position",
    "mode": "daily_minutes",
    "effectiveDailyMinutes": 90,
    "feasible": true,
    "finishDate": "2026-12-08",
    "requiredDailyMinutes": 90,
    "totalVideoSec": 64800,
    "newTaskCount": 24,
    "positionIssues": [
      {
        "taskId": "tk_...",
        "episodeId": "ep_...",
        "startSec": 0,
        "endSec": 2700,
        "positionSec": 600,
        "kind": "PARTIAL"
      }
    ],
    "splitDoneTasks": [
      {
        "oldTaskId": "tk_...",
        "episodeId": "ep_...",
        "startSec": 0,
        "endSec": 600,
        "plannedMinutes": 10
      }
    ],
    "clippedTasks": [ ],
    "blockedTasks": [
      {
        "taskId": "tk_...",
        "episodeId": "ep_...",
        "reason": "EPISODE_UNAVAILABLE",
        "startSec": 0,
        "endSec": 1800
      }
    ],
    "coverageOk": true,
    "days": [
      {
        "date": "2026-11-25",
        "totalVideoSec": 5400,
        "totalMinutes": 90,
        "tasks": [
          {
            "episodeId": "ep_...",
            "episodeIndex": 1,
            "episodeTitle": "1.1 计算机网络概述",
            "startSec": 600,
            "endSec": 2700,
            "minutes": 35,
            "overdue": false
          },
          {
            "episodeId": "ep_...",
            "episodeIndex": 2,
            "episodeTitle": "1.2 协议与分层",
            "startSec": 0,
            "endSec": 2700,
            "minutes": 45,
            "overdue": false
          },
          {
            "episodeId": "ep_...",
            "episodeIndex": 3,
            "episodeTitle": "1.3 网络性能指标",
            "startSec": 0,
            "endSec": 600,
            "minutes": 10,
            "overdue": false
          }
        ]
      }
    ],
    "warnings": []
  }
}
```

- `positionIssues` 只提示，不改变计划；选择 `split_at_position` 后重算预览。
- `positionIssues.kind=FULLY_PASSED` 表示位置已超过任务终点，服务端**不会**自动把该任务记为完成；仍保留 pending 并提示用户 complete/skip。
- 输入由统一构造器生成：done/skipped 永不重排；可排 pending + 未排期空隙进入 planner；blocked 不进入。
- `splitDoneTasks` 必须在确认页展示，apply 后才会落库；`blockedTasks` 保留 pending，需用户 skip。
- `splitDoneTasks.plannedMinutes` 使用旧任务所属 plan 的倍速/笔记系数计算，不能用新 plan 参数重算历史完成分钟。
- `coverageOk=false` 时禁止 apply。
- `deadline` 不可行时 `feasible=false`，`days` 仍完整返回，超期任务 `overdue=true`。
- `requiredDailyMinutes` 是全局所需日均分钟数：可大于 `maxDailyMinutes`；只有 1440 分钟仍不够时才是 `null`。
- `deadline` 不可行且 `maxDailyMinutes` 仍触发 `PLAN_TOO_LONG` 时，整次预演返回错误，不返回截断的 `days`。
- 首次计划没有 active plan 时，`basePlanVersion` 为 `null`；编辑或重排时必须是当前 active plan 的版本。
- `daily_episodes` 的 `days` 只包含新生成的 pending；每天容量按 `max(0, dailyEpisodes - 该日不同 done episodeId 数)` 计算，`done` 按 `scheduled_date` 归属日期，`skipped`/`superseded` 不占额度。当天完成记录保留在原日期，不删除、不重排，也不出现在 `days` 的新 pending 中。
- 若生效开始日（今天）的 `dailyEpisodes` 额度已被当天 `done` 集占满，`days[0].date` 可能晚于 `previewDate`/生效开始日；这是正常预览结果，不是覆盖失败，前端不得自行把任务补回今天。

`PUT /courses/{id}/plan`

```json
{
  "changeId": "chg_...",
  "expectedVersion": 3,
  "acceptOverdue": false
}
```

返回 §3.7 的 Plan Apply 结果。参数由 `changeId` 绑定，不能在此处另传。

### 4.6 重排

App 的计划编辑与重排共用 §4.5 的同进程调用。另有仅供显式调用的维护方法 `backend.plans.replanWithActiveSettings(courseId)`。无 active plan 时返回 `null` 且零写入；有 active plan 时按生效参数直接执行 `preview` 和 `apply`，返回 `PlanApplyDTO`。日历补记、改期和删除均不得触发此方法。逾期顺延使用 `tasks.catchUpOverdue()`。

`POST /courses/{id}/reschedule/preview`

```json
{ "positionPolicy": "replan_full" }
```

- 没有 `fromDate`：一律从今天开始。
- 接管所有**可排** pending（含过去积压）；done/skipped 冻结，blocked pending 保留。
- `daily_episodes` 从今天起重铺时，今天先扣除该课程当天已 `done` 的不同 `episodeId` 数，首日容量 = `max(0, dailyEpisodes - 今日 done 集数)`；若今天额度已满，`days[0].date` 晚于今天，新 pending 从下一个工作日开始。`done` 占额度且保留原日期，`skipped` 不占额度且同样冻结。

响应：

```json
{
  "ok": true,
  "data": {
    "changeId": "chg_...",
    "previewDate": "2026-11-25",
    "basePlanVersion": 2,
    "positionPolicy": "replan_full",
    "keepTaskIds": [ ],
    "supersedeTaskIds": [ ],
    "positionIssues": [ ],
    "splitDoneTasks": [ ],
    "clippedTasks": [ ],
    "blockedTasks": [ ],
    "newTaskCount": 0,
    "coverageOk": true,
    "days": [ ],
    "finishDate": "2026-12-24",
    "feasible": true,
    "requiredDailyMinutes": 90,
    "warnings": []
  }
}
```

`POST /courses/{id}/reschedule/apply`

```json
{ "changeId": "chg_...", "expectedVersion": 3, "acceptOverdue": false }
```

返回 §3.7 的 Plan Apply 结果。

### 4.7 历史记录

逻辑操作名以 §1.3 的 `backend.history.*` 为准；下列路径只用于表达未来 HTTP 适配器，v1 直接 import service。

`GET /history?from=2026-11-01&to=2026-11-30`

```json
{
  "ok": true,
  "data": {
    "from": "2026-11-01",
    "to": "2026-11-30",
    "days": [
      {
        "date": "2026-11-25",
        "entries": [
          {
            "id": "wr_task_tk_01",
            "courseId": "c_01",
            "courseTitle": "计算机网络",
            "episodeId": "ep_01",
            "episodeIndex": 3,
            "episodeTitle": "1.3 网络性能指标",
            "taskId": "tk_01",
            "source": "task",
            "watchedOn": "2026-11-25",
            "startSec": 0,
            "endSec": 1380,
            "durationSec": 1380,
            "version": 1
          }
        ],
        "dayCount": 1,
        "dayDurationSec": 1380
      }
    ]
  }
}
```

- 含首尾最多 62 天；`from > to`、超过 62 天、日期格式非法返回 `VALIDATION_FAILED`。
- 空日期也返回 `entries: []`；软删除课程默认不出现；同一天按 Episode `ordinal`、`startSec`、`id` 排序。
- `v1` 的 `backend.history.get(from, to)` 同步返回该对象；不得在前端按任务状态自行重建历史。

`POST /history/manual`

```json
{ "courseId": "c_01", "episodeId": "ep_01", "watchedOn": "2026-11-25" }
```

返回 `HistoryEntryDTO`。新建记录的 `source="manual"`、`taskId=null`、区间为 `[0,durationSec)`。

- 只支持整集补记；不可用/零时长/异课程集返回 `VALIDATION_FAILED`（`reason="EPISODE_NOT_FOUND"`/`"EPISODE_UNAVAILABLE"`）。
- `courseId` 可为历史补记课程下拉选中的任意本地课程，不限于主计划页当前编辑的课程；`episodeId` 必须属于该课程。
- `watchedOn` 最早 `2000-01-01`，最晚上海今天；日期非法/越界返回 `VALIDATION_FAILED`。
- 同集已有完整记录时返回原记录（可能是 `task` 记录），保留观看日期、课程版本和原有计划状态。
- 新增 manual 后课程 `version + 1`，有 active plan 时 `plan_stale=1`。日历只刷新历史与工作区，提示用户回到对应课程重新预览并应用计划。

`PATCH /history/{recordId}`

```json
{ "watchedOn": "2026-11-26", "expectedVersion": 1 }
```

- 可修改 `task` 与 `manual` 记录；返回更新后的 `HistoryEntryDTO`。
- 只更新 `watched_on`、`version + 1`、`updated_at`；不修改 `tasks`、不递增课程版本、不改变 `plan_stale`。
- 版本不匹配返回 `VERSION_CONFLICT` 且零写入；记录不存在返回 `VALIDATION_FAILED` + `reason="HISTORY_NOT_FOUND"`。

`DELETE /history/{recordId}?expectedVersion=1`

```json
{ "ok": true, "data": { "removed": true, "taskRestored": true } }
```

- 任意 `source` 均可删除，前端对所有记录显示统一删除入口和二次确认。删除始终删除记录、令课程 `version + 1`，并在有 active plan 时置 `plan_stale=1`；三种写入在同一事务完成，且不自动改 plans。版本不匹配返回 `VERSION_CONFLICT` 且整次零写入。
- 删除 task 记录时，只有关联任务当前仍为 `done` 才恢复为 `pending`、清空完成字段、递增任务版本并返回 `taskRestored=true`；关联任务为 `pending`/`skipped`/`superseded`，或任务不存在时，只删除历史并返回 `taskRestored=false`，不改任务。已归档计划中的 done 任务也按此恢复，之后重新预览/apply 可接管。
- 删除 manual 记录只移除补记并返回 `taskRestored=false`。`INVALID_TASK_STATE` 不适用于 `removeRecord`。重复删除的错误见 §3.8。

### 4.8 加餐与移动

逻辑操作名以 §1.3 的 `backend.schedule.*` 为准；下列路径只用于表达未来 HTTP 适配器，v1 直接 import service。

`POST /courses/{id}/schedule/extra/preview`

```json
{ "count": 2 }
```

返回 `ExtraPreviewDTO`。`count` 必须是 `1..50` 整数；仅 active `daily_episodes`；pending 不足返回 `INSUFFICIENT_PENDING`。`targetDate` 固定为上海今天；今天不是工作日时实际落点为 `firstWorkday`，并带 `EXTRA_TARGET_MOVED_TO_WORKDAY`。`days[]` 可包含空的今天条目。

```json
{
  "ok": true,
  "data": {
    "changeId": "schg_...",
    "kind": "extra",
    "courseId": "c_01",
    "courseVersion": 3,
    "basePlanId": "pl_02",
    "previewDate": "2026-11-26",
    "targetDate": "2026-11-26",
    "firstWorkday": "2026-11-26",
    "count": 2,
    "sourceDate": null,
    "movedTaskId": null,
    "firstDayCapacity": 4,
    "days": [
      {
        "date": "2026-11-26",
        "episodeIds": ["ep_01", "ep_02", "ep_03", "ep_04"],
        "episodeCount": 4,
        "doneEpisodeCount": 0,
        "overBy": 2
      }
    ],
    "finishDate": "2026-11-28",
    "changedTaskIds": ["tk_01", "tk_02", "tk_03", "tk_04"],
    "warnings": [
      {
        "code": "DAILY_EPISODE_OVERLOAD",
        "message": "该日安排 4 集，超过每日 2 集",
        "details": {
          "courseId": "c_01",
          "planId": "pl_02",
          "date": "2026-11-26",
          "plannedEpisodes": 4,
          "budgetEpisodes": 2
        }
      }
    ]
  }
}
```

`POST /tasks/{taskId}/schedule/move/preview`

```json
{ "targetDate": "2026-11-28" }
```

返回 `MovePreviewDTO`。任务必须是 active `daily_episodes` 计划的 pending；目标日期不得早于上海今天、不得是休息日/`skipDates`、不得等于原日期。目标日桶允许超基准；目标日之后的 pending 按基准重铺；当前课程存在可顺延逾期 pending 时返回 `VALIDATION_FAILED` + `details.reason="CATCH_UP_REQUIRED"`，前端自动 catch-up 一次后由用户重新长按选中并选择新日期；向后移动仅在 `sourceDate >= 上海今天` 时可能返回 `SOURCE_DAY_UNDERFILLED`。当前 App 在一次“移到这里”操作内部依次调用 `previewMove` 与 `apply`，不展示独立移动预览或二次确认层。

```json
{
  "ok": true,
  "data": {
    "changeId": "schg_...",
    "kind": "move",
    "courseId": "c_01",
    "courseVersion": 3,
    "basePlanId": "pl_02",
    "previewDate": "2026-11-26",
    "sourceDate": "2026-11-26",
    "targetDate": "2026-11-28",
    "count": null,
    "movedTaskId": "tk_01",
    "firstDayCapacity": 3,
    "days": [
      {
        "date": "2026-11-26",
        "episodeIds": ["ep_02"],
        "episodeCount": 1,
        "doneEpisodeCount": 0,
        "overBy": 0
      },
      {
        "date": "2026-11-28",
        "episodeIds": ["ep_06", "ep_07", "ep_01"],
        "episodeCount": 3,
        "doneEpisodeCount": 0,
        "overBy": 1
      }
    ],
    "finishDate": "2026-12-01",
    "changedTaskIds": ["tk_01", "tk_02", "tk_03", "tk_04", "tk_05", "tk_06", "tk_07"],
    "warnings": [
      {
        "code": "SOURCE_DAY_UNDERFILLED",
        "message": "移动到较晚日期后，源日期保留不足，未从目标日回填",
        "details": {
          "sourceDate": "2026-11-26",
          "targetDate": "2026-11-28",
          "remainingEpisodeCount": 1,
          "capacity": 2,
          "dailyEpisodes": 2
        }
      },
      {
        "code": "DAILY_EPISODE_OVERLOAD",
        "message": "该日安排 3 集，超过每日 2 集",
        "details": {
          "courseId": "c_01",
          "planId": "pl_02",
          "date": "2026-11-28",
          "plannedEpisodes": 3,
          "budgetEpisodes": 2
        }
      }
    ]
  }
}
```

`POST /schedule/apply`

```json
{ "changeId": "schg_...", "expectedCourseVersion": 3 }
```

返回 `ScheduleApplyDTO`。`changeId` 为进程内一次性 token、10 分钟有效，命中后先消费再校验，跨上海日期或输入快照变化返回 `PREVIEW_EXPIRED`；课程版本不匹配返回 `VERSION_CONFLICT`，事务回滚。任何失败尝试后同一 `changeId` 均不可再用，必须重新预览。只更新日期实际变化任务的 `scheduled_date/version/updated_at` 并写 task events；日期未变的 pending 不更新版本/时间、不写事件；不修改 plans、`dailyEpisodes`、done/skipped/superseded。`changedTaskIds` 只表示实际改期任务，`affectedTaskCount` 是实际改期任务数；若为空，apply 成功但零写入、课程版本不变（返回当前版本），`days`/`finishDate`/`warnings` 仍基于全量队列。

```json
{
  "ok": true,
  "data": {
    "kind": "move",
    "courseId": "c_01",
    "courseVersion": 4,
    "planId": "pl_02",
    "targetDate": "2026-11-28",
    "sourceDate": "2026-11-26",
    "affectedTaskCount": 7,
    "finishDate": "2026-12-01",
    "days": [],
    "warnings": [],
    "changedTaskIds": ["tk_01", "tk_02", "tk_03", "tk_04", "tk_05", "tk_06", "tk_07"],
    "firstWorkday": null
  }
}
```

### 4.9 执行与查询

`GET /day/{date}`

```json
{
  "ok": true,
  "data": {
    "date": "2026-11-25",
    "tasks": [ ],
    "totals": {
      "plannedMinutes": 180,
      "completedMinutes": 45,
      "remainingMinutes": 135,
      "taskCount": 5,
      "doneCount": 1
    },
    "warnings": []
  }
}
```

- 过滤条件固定为 `scheduled_date = date`；`planned_date` 只作不可变的生成日期审计，不能用于今日页筛选。返回所有非删除课程、所有计划中该日的 `pending` / `done` / `skipped` 任务；
- 排除 `superseded`；不按 active plan 过滤；
- 按 `courseId`、Episode `index`、`startSec` 排序。
- 这样 archived plan 中被 reopen 或显式改期的 pending 也不会消失。
- `totals.taskCount` 统计当日所有返回的 task 行（含历史 `done`、`skipped`），不等于生效计划的每日集数，也不是“待完成”数；今日区必须分别展示 `pending` 计数与 `doneCount`，不得把 `taskCount` 当“今日计划 N 集”。
- blocked pending 不占 planner 预算，但仍计入该日 `totals` 与警告判定。
- 分钟型计划（`daily_minutes` / `deadline`）按 `(courseId, planId)` 分组，以该组非 superseded `pending`/`done`/`skipped` 任务（含 blocked）的精确 `plannedSec` 与 `budgetSec` 比较；超过时每个分组返回一条 `DAILY_OVERLOAD`，details 为 `{courseId, planId, date, mode, plannedSec, budgetSec, plannedMinutes, budgetMinutes}`。不得把逐任务 `ceil` 的 `plannedMinutes` 相加判定。
- 集数型计划（`daily_episodes`）按 `(courseId, planId)` 分组，以该组不同 `episodeId` 的数量与 `dailyEpisodes` 比较；超过时返回 `DAILY_EPISODE_OVERLOAD`，details 为 `{courseId, planId, date, plannedEpisodes, budgetEpisodes}`。该模式不返回 `DAILY_OVERLOAD`。
- 全库合计：所有非软删除课程、所有计划、所有非 superseded `pending`/`done`/`skipped` 任务（含 blocked）的 `plannedMinutes` 超过 `globalDailyMinutesWarning` 时，恰好返回一条 `GLOBAL_DAILY_OVERLOAD`，details 为 `{date, plannedMinutes, warningMinutes, courseCount, planCount}`；阈值为 `null` 时不告警。
- 以上警告只作提示，不阻断预览、保存、schedule apply 或重排。`warnings` 中的本地警告顺序按 `courseId`、`planId` 稳定排序，全局警告放在本地警告之后。

本地超载与全局超载示例：

```json
{
  "code": "DAILY_OVERLOAD",
  "message": "该计划今日预计 100 分钟，超过每日预算 90 分钟",
  "details": {
    "courseId": "c_01",
    "planId": "pl_02",
    "date": "2026-11-25",
    "mode": "daily_minutes",
    "plannedSec": 6000,
    "budgetSec": 5400,
    "plannedMinutes": 100,
    "budgetMinutes": 90
  }
}
```

```json
{
  "code": "GLOBAL_DAILY_OVERLOAD",
  "message": "该日全库计划 520 分钟，超过提醒阈值 480 分钟",
  "details": {
    "date": "2026-11-25",
    "plannedMinutes": 520,
    "warningMinutes": 480,
    "courseCount": 3,
    "planCount": 4
  }
}
```

`GET /calendar?from=2026-11-01&to=2026-11-30`

```json
{
  "ok": true,
  "data": {
    "days": [
      {
        "date": "2026-11-25",
        "taskCount": 5,
        "doneCount": 1,
        "plannedMinutes": 180,
        "doneMinutes": 45,
        "hasPending": true,
        "isRestDay": false,
        "globalOverloaded": false
      }
    ]
  }
}
```

范围最大 62 天；任务集合规则与 `/day` 相同，按 `scheduled_date` 聚合。`isRestDay` 仅当所有 active plan 都将该日视为休息日时为 true。`globalOverloaded` 与 `/day` 的 `GLOBAL_DAILY_OVERLOAD` 使用完全相同的任务集合和阈值：超过 `globalDailyMinutesWarning` 时为 true；设置为 `null` 时恒为 false。该字段只表示全局软警告，不代表本地 `DAILY_OVERLOAD` 或 `DAILY_EPISODE_OVERLOAD`。

`PATCH /tasks/{id}`

以下每个对象是独立的请求体示例，不是批量接口：

```text
{ "action": "progress", "positionSec": 750, "expectedVersion": 1 }
{ "action": "complete", "positionSec": 1380, "expectedVersion": 1 }
{ "action": "defer", "expectedVersion": 2 }
{ "action": "skip", "reason": "已掌握", "expectedVersion": 1 }
{ "action": "reopen", "expectedVersion": 1 }
```

`reopen` 是未来契约；当前 backend/UI 均未实现。当前已交付 App 对误触“看完了”的修正路径是删除对应 task 历史记录（仅关联任务仍为 `done` 时恢复）。两者是独立契约；删除历史不以 `reopen` 为前提，任务已为 `pending` 时删除仍成功并返回 `taskRestored=false`。

`defer` 只接受 active `daily_episodes` 计划中的 pending 任务；不带目标日期，也不接受 skip 原因。非该模式返回 `UNSUPPORTED_MODE`，任务不属于 active plan、非 pending，或同一集存在多个 pending 段时返回 `INVALID_TASK_STATE`，版本不匹配返回 `VERSION_CONFLICT`。

v1 的 `PATCH /tasks/{id}` **不提供即时 `move` action**；“把任务移到另一天”必须走 §4.8 的 `backend.schedule.previewMove` → `backend.schedule.apply`。当前 App 将这两步封装在一次“移到这里”点击中，不展示独立移动预览或二次确认层。`move` 与 `defer` 不是同一动作：前者由用户指定目标工作日并重铺后续 pending，后者固定把目标集排到队尾。

响应：

```json
{
  "ok": true,
  "data": {
    "task": { },
    "day": {
      "date": "2026-11-25",
      "tasks": [ ],
      "totals": {
        "plannedMinutes": 180,
        "completedMinutes": 45,
        "remainingMinutes": 135,
        "taskCount": 5,
        "doneCount": 1
      }
    },
    "targetDay": null,
    "passedPendingTasks": [
      { "id": "tk_...", "episodeId": "ep_...", "startSec": 0, "endSec": 600 }
    ],
    "warnings": []
  }
}
```

- v1 没有批量完成动作；`progress` 只允许 pending，只记录位置，返回 `passedPendingTasks` 供前端逐个提示。
- 所有任务动作都必须携带 `tasks.version` 作为 `expectedVersion`；`progress` 只更新续播位置和事件，不修改 Task 行或版本，重复上报同一位置是 no-op。
- `defer` 将目标任务移到 active plan 的 pending 队列末尾，其余 pending 相对顺序不变；随后从上海今天起按 active plan 的 `dailyEpisodes`、`restWeekdays`、`skipDates` 重铺 `scheduled_date`，今天首日容量先扣减该课程当天已 `done` 的不同 `episodeId` 数。若今天额度已满，队列从下一个工作日开始。
- `defer` 只修改被重铺 pending 的 `scheduled_date`、`version`、`updated_at`；所有被重铺 pending 的 `version + 1`，`status` 仍为 `pending`，区间、`planned_date`、`planned_minutes` 与完成/跳过字段不变。`done` / `skipped` 整行冻结，今天已完成记录保留。
- `defer` 在同一事务内为每个**日期实际变化**的 pending 任务追加一条 `task_events`：`type="defer"`、`id=evt_<taskId>_defer_<newVersion>`，payload 为 `{ courseId, planId, taskId, oldScheduledDate, newScheduledDate, action:"defer", targetDate }`。日期未变的任务不写事件；任意任务更新或事件写入失败时整次回滚。
- `defer` 非幂等且单事务：成功后必须使用新版本；用旧 `expectedVersion` 重试返回 `VERSION_CONFLICT` 且零写入，用新版本再次调用是一次新的队列顺延。
- `defer` 成功返回更新后的目标 `task`，`day` 为今天日摘要，`targetDay=null`；本次操作会改动整条 pending 队列和多个日期，响应不逐个返回所有受影响任务，前端必须重新读取今天及相关日期，不能只按 `task` 本地移动卡片。v1 的 `TaskService` 实际返回更新后的 `TaskDTO`，前端随后用 `GET /day` 刷新工作区；上文 `day/targetDay` 是逻辑聚合响应形状，不是要求服务端在全队列重铺后只返回一张卡片。
- `defer` 与终态 `skip` 不同：`defer` 是 `pending -> pending`，不写 `skip_reason`、不计入跳过数，也不表示放弃；`skip` 是 `pending -> skipped`，不回到队列。当前手机端的“移到队尾”按钮映射 `defer`，终态 `skip` 仅作为未来显式放弃/阻塞任务处理保留。
- 移动的源日/目标日摘要、超集数与全局警告由 §4.8 的 `ScheduleApplyDTO`/`days[]`/`warnings[]` 表达，不由 `PATCH /tasks/{id}` 返回。
- `daily_episodes` 的“不拆集”只约束 planner；用户显式移动单个 pending 段可形成跨天例外，系统不级联、不自动合并。拆集本身不触发 `DAILY_EPISODE_OVERLOAD`；只有目标日不同 `episodeId` 数量超过 `dailyEpisodes` 时才触发该警告。
- `DAILY_OVERLOAD` / `DAILY_EPISODE_OVERLOAD` / `GLOBAL_DAILY_OVERLOAD` 的 details 与 §2.1 一致；`day.totals` 与 `/day/{date}` 的口径一致。

#### 进程内顺序缺口修复 `backend.tasks.restoreSequenceGap(taskId, expectedVersion)`

`restoreSequenceGap` 是 `CourseDetail.sequenceGap.repair.kind="restore_task"` 的显式用户修复路径；不是新的 REST action，也不替代 `defer`。它同步返回更新后的 `TaskDTO`，但不自动改计划、课程版本、任务状态、区间、`planned_date` 或 `dailyEpisodes`。

- 先校验 `expectedVersion`、任务存在、版本匹配、任务为 pending，且属于该课程 active `daily_episodes` 计划。
- 在同一事务内重新计算 `getSequenceGap(courseId)`。若无缺口，直接返回当前任务且零写入；若缺口已变化、修复类型不是 `restore_task`，或缺口目标不是该 `taskId`，返回 `INVALID_TASK_STATE` 且零写入。
- 只把目标任务移到现有 pending 队列队首，其他 pending 保持原有相对顺序；随后从上海今天起按 active plan 的 `dailyEpisodes`、`restWeekdays`、`skipDates` 重铺，并先扣减每日已 `done` 的不同 `episodeId`。
- 所有被重铺 pending 都执行 `WHERE version=?` 的条件更新，`scheduled_date/version/updated_at` 更新且 `version+1`；任一行失败则整次回滚。仅日期实际变化的任务写 `task_events`：`type="sequence_restore"`、`id=evt_<taskId>_sequence_restore_<newVersion>`，payload 为 `{courseId, planId, taskId, oldScheduledDate, newScheduledDate, action:"sequence_restore", targetDate: today}`。
- 修复后可重新读取 `GET /courses/{id}`，`sequenceGap` 应为 `null`；前端同时刷新工作区/日程工作台，但不得修改 `dailyEpisodes` 输入或自动重排。
- 缺口为 `replan` 时没有安全的单任务修复：`MISSING_TASK` 与 `MULTIPLE_PENDING_SEGMENTS` 都只能提示用户进入既有重新排期预览，必须由用户再次确认 apply，不得自动应用。

#### 进程内自动顺延 `backend.tasks.catchUpOverdue()`

这是 `BackendServices.tasks` 的同进程维护方法，不是 REST 写接口。`backend.day.get()`、`courses.list/get()` 等普通读取一律只读，不写库，也不隐式 catch-up。自动顺延只允许在显式维护入口调用：App 启动时由 `catchUpAndReadWorkspace` 先 catch-up，并严格用返回的 `today` 读取当天视图；进入“学习”页且跨日；App 从后台回前台且跨日；手动“刷新今日任务”；任务 `complete`/`defer` 成功后、读取 day 前 best-effort 调用；调整日期选择返回 `CATCH_UP_REQUIRED` 后执行一次显式恢复（不自动重试）。普通刷新（如恢复隐藏课程）及 `readWorkspace`/`refreshWorkspace` 不触发 catch-up。

```ts
type CatchUpOverdueResultDTO = {
  today: string;
  affectedPlanCount: number;
  reflowedTaskCount: number;
  movedTaskCount: number;
  skippedPlans: Array<{
    courseId: string;
    courseTitle: string;
    planId: string;
    reason: "DUPLICATE_PENDING_EPISODE" | "INVALID_PLAN_CONFIG";
    details?: Record<string, unknown>;
  }>;
};
```

```json
{
  "today": "2026-11-25",
  "affectedPlanCount": 1,
  "reflowedTaskCount": 6,
  "movedTaskCount": 6,
  "skippedPlans": []
}
```

- `today` 必填，是 catch-up 事务内实际取用的上海日期；catch-up 成功后，App 后续读取当天视图必须直接使用该值，不能再次调用 `shanghaiToday()`。只有 catch-up 抛错且没有结果时，`updateTask` 才可按当前上海日期执行 best-effort 刷新。只处理 active `daily_episodes`、课程未软删除，且存在 `scheduled_date < today` 的可顺延 pending 的计划。可顺延条件为 `available=1`、`duration_sec>0`、`excluded_from_plan=0`、`start_sec < duration_sec`；blocked pending 保持日期与版本不变，也不占容量。
- 对受影响计划，把全部可顺延 pending 按 `scheduled_date`、Episode `ordinal`、`start_sec`、`taskId` 稳定排序，从上海今天起按 `dailyEpisodes`、`restWeekdays`、`skipDates` 重铺，并扣减每日已 `done` 的不同 `episodeId`。今天额度满时从下一工作日开始。
- `skippedPlans` 必填，无跳过计划时为 `[]`；元素为 `{courseId, courseTitle, planId, reason: "DUPLICATE_PENDING_EPISODE" | "INVALID_PLAN_CONFIG", details?}`。同一 active 计划中同一 `episodeId` 有多个可顺延 pending 时，该计划零写入并跳过，记录 `reason="DUPLICATE_PENDING_EPISODE"`；计划配置无效（包括休息日或 `skipDates` 覆盖全部可用日期）时记录 `reason="INVALID_PLAN_CONFIG"`，`details` 可选。`affectedPlanCount` 不包含被跳过的计划，其他计划继续处理。全部计划在一个事务内完成。
- 所有被重铺的可顺延 pending 都更新 `scheduled_date`、`updated_at` 且 `version+1`（即使日期没有变化）。仅日期实际变化的任务写 `task_events`：`type="auto_defer"`、`id=evt_<taskId>_auto_defer_<newVersion>`，payload 为 `{courseId, planId, taskId, oldScheduledDate, newScheduledDate, action:"auto_defer", targetDate: today}`。这是 catch-up 的阶段性刻意不对称：task 版本对所有被重铺 pending 递增，但事件只记录实际改期。任一任务或事件写入失败整次回滚。
- `affectedPlanCount` 是实际完成重铺的计划数（不含 `skippedPlans`），`reflowedTaskCount` 是递增版本的 pending 行数，`movedTaskCount` 是日期实际变化的行数。无过期可顺延任务时三个计数均为 0、`skippedPlans=[]`、`today` 仍返回当前上海日期且不写行；随后立即再次调用同样 no-op。
- 版本规则：只要本次 catch-up 至少有一个任务 `scheduled_date` 实际变化，每个受影响课程 `courses.version` 恰好 `+1` 一次；仅重铺但所有任务日期无变化时，课程版本不变，且不更新 `courses.updated_at`。任务版本按上一条对所有被重铺 pending 递增。不修改 `plans`、done/skipped/superseded、`planned_date`、区间、`planned_minutes` 或完成字段，不生成 PlanVersion，也不 supersede 任何任务。
- `updateTask` 中任务动作与 catch-up 分阶段处理：动作成功后 catch-up 失败仍继续读取当天视图并提示“任务已保存，但自动顺延失败：…”，不得误报动作失败；动作本身失败仍按原错误返回；随后 `day.get` 失败仍显式保留刷新失败错误。

### 4.10 统计与数据

#### 4.10.1 本地观看用时（v1 已实现）

v1 使用同进程 `backend.stats.get()`；功能入口为 `getStats(driver, today?)` 与
`createStatsService(driver, now)`。它是只读调用，不携带 `expectedVersion` 或幂等键。

```json
{
  "today": "2026-12-02",
  "weekStart": "2026-11-30",
  "weekEnd": "2026-12-06",
  "monthStart": "2026-12-01",
  "monthEnd": "2026-12-31",
  "totalDurationSec": 12345,
  "weekDurationSec": 3600,
  "monthDurationSec": 5400,
  "courses": [
    {
      "courseId": "c_01",
      "title": "计算机网络",
      "totalDurationSec": 12345,
      "weekDurationSec": 3600,
      "monthDurationSec": 5400
    }
  ]
}
```

- `today`、`weekStart`、`weekEnd`、`monthStart`、`monthEnd` 均为 `Asia/Shanghai` 日期；时长为整数秒。
- 数据只来自可见课程的 `watch_records`，按 `[start_sec,end_sec)` 裁剪到 `episodes.duration_sec`。
- 同一 `(courseId,episodeId)` 在累计、本周、本月三个范围内分别做区间并集；重叠的 task/manual 或重复记录只计一次。
- 本周为周一至周日，月为自然月；三个范围分别按 `watched_on` 过滤后再做并集，不是总累计的简单切片。
- 软删除课程及其记录完全排除；可见但无记录的课程保留并返回 0。
- 不混入任务 `planned_minutes`、`positionSec` 或 B 站个人观看历史；不提供“精确专注时长”。
- 排序为 `totalDurationSec` 降序、课程 `updated_at` 降序、课程 ID 升序。

#### 4.10.2 目标 HTTP 完成度统计（同进程调用见 v0.4.0）

`GET /stats/summary?from=2026-11-01&to=2026-11-30`

```json
{
  "ok": true,
  "data": {
    "range": { "from": "2026-11-01", "to": "2026-11-30" },
    "totals": {
      "completedVideoSec": 31000,
      "completedMinutes": 517,
      "completionRate": 0.43,
      "pendingMinutes": 684,
      "streakDays": 12
    },
    "courses": [
      {
        "courseId": "c_01",
        "title": "计算机网络",
        "percent": 43,
        "completedMinutes": 517
      }
    ]
  }
}
```

这是目标契约，当前 App 与 backend 未完整实现。统计口径见 `schedule-spec.md` §13.2；
`pendingMinutes` 含所有非 superseded pending（含 blocked）；软删除课程不计入。
完成率、连续天数、待完成分钟与 D8 的观看用时是不同指标，不得互相替代。

`completedMinutes` 是已完成任务 `planned_minutes` 的固定快照之和；之后修改倍速或笔记系数不会重算历史完成分钟。若需要同时展示按当前参数换算的估值，应单独命名，不能覆盖历史口径。

`GET /export`

```json
{
  "ok": true,
  "data": {
    "schemaVersion": 2,
    "exportedAt": "2026-11-25T12:00:00+08:00",
    "checksum": "sha256:...",
    "payload": {
      "courses": [],
      "episodes": [],
      "plans": [],
      "tasks": [],
      "taskSupersessions": [],
      "watchRecords": [],
      "episodeProgress": [],
      "taskEvents": [],
      "settings": []
    }
  }
}
```

`taskSupersessions` 是任务替代关系的追加审计数据，`watchRecords` 是任务完成与手动补记历史；恢复后必须能重建“旧 pending 任务 → 新任务”的映射与全部历史记录。不含 Cookie、缓存、日志、登录凭据。JSON 与可选 `GET /export/db` 返回的 SQLite 快照**均为明文**，包含课程标题、任务与学习记录等个人数据；v1 不做加密导出。前端在调用导出前必须显示“备份未加密，请自行保管”并取得用户确认。

`POST /import`

导入分两步：先 `dryRun=true` 生成临时库和预览，再 `dryRun=false` + `changeId` 应用。

```json
{
  "mode": "replace",
  "dryRun": true,
  "schemaVersion": 2,
  "checksum": "sha256:...",
  "payload": { }
}
```

- 预览响应返回 `changeId`、导入后的课程/集/任务/历史数量和 `data.warnings`；不替换主库。
- 应用请求为 `{ "mode": "replace", "dryRun": false, "changeId": "chg_..." }`；`changeId` 绑定 checksum、schemaVersion 和预览日期，不能复用。
- 导入前服务端自动生成一份临时快照；校验失败保留原库。临时库完成 schema、外键、checksum、区间、替代关系与历史记录校验后，再原子替换；`taskSupersessions`/`watchRecords` 缺失、引用不存在的任务/集，或同一 `newTaskId` 指向多个旧任务时为 `IMPORT_INVALID`。
- 失败返回 `IMPORT_INVALID`；未先预览就应用返回 `IMPORT_CONFIRMATION_REQUIRED`。v1 只支持 `replace`。

预览成功返回：

```json
{
  "ok": true,
  "data": {
    "changeId": "chg_...",
    "preview": { "courses": 4, "episodes": 168, "tasks": 120, "watchRecords": 96, "schemaVersion": 2 },
    "warnings": []
  }
}
```

应用成功返回：

```json
{ "ok": true, "data": { "imported": { "courses": 4, "episodes": 168, "tasks": 120, "watchRecords": 96 } } }
```

## 5. 错误码

同一请求命中多个错误时，按 `schedule-spec.md` §5.1 的固定优先级只返回第一个。

下表 `HTTP` 列只是未来 HTTP 适配器的建议映射；v1 同进程调用直接使用 `error.code`，不存在网络状态码。

| HTTP（未来适配） | code | 场景 |
|---|---|---|
| 400 | `VALIDATION_FAILED` | 字段缺失、范围非法、日期格式错误 |
| 400 | `INVALID_PLAN_PARAMS` | 预算不足 60 秒、倍速/笔记系数越界、模式参数组合非法（如集数模式携带非空 `dailyMinutes`） |
| 400 | `NO_PLANNABLE_EPISODES` | 所有集不可排 |
| 400 | `NO_WORKDAYS` | 休息日 + skipDates 覆盖全部日期 |
| 400 | `PLAN_CANNOT_PROGRESS` | 无法生成任何任务 |
| 400 | `PLAN_TOO_LONG` | 守卫耗尽仍未排完 |
| 400 | `DEADLINE_IMPOSSIBLE` | 截止日期早于开始日期；无工作日先返回 `NO_WORKDAYS` |
| 400 | `DEADLINE_INFEASIBLE` | apply 时不可行且未传 `acceptOverdue=true`；预览阶段同码是 warning |
| 400 | `UNSUPPORTED_PLAN_COMBINATION` | 集数模式 + 截止日期 |
| 400 | `TASK_NOT_PENDING` | 对 done/skipped 执行 progress/complete/skip |
| 400 | `UNSUPPORTED_MODE` | 非 `daily_episodes` 计划执行 `defer`、`restoreSequenceGap`、schedule 加餐或移动 |
| 400 | `INVALID_TASK_STATE` | `defer` 目标任务非 pending、不属于 active plan，或同一集存在多个 pending 段；`restoreSequenceGap` 任务非 pending/非 active plan/缺口已变化/修复目标不匹配；schedule move 目标任务非 pending/非 active plan；整次零写入。该错误不适用于 `removeRecord`：任意 task 状态均可删除，关联任务非 done 返回 `taskRestored=false` |
| 400 | `START_DATE_IN_PAST` | 首次计划开始日期早于今天 |
| 404 | `NOT_FOUND` | 课程、集、任务不存在；实现常具体返回 `COURSE_NOT_FOUND` / `TASK_NOT_FOUND` |
| 409 | `VERSION_CONFLICT` | 课程/任务/历史 `expectedVersion` 不匹配；schedule apply 仅在课程版本不匹配时返回该错误（预览后任务/计划/进度快照变化属于 `PREVIEW_EXPIRED`） |
| 409 | `PREVIEW_EXPIRED` | plan/reschedule/schedule `changeId` 过期、跨日、输入快照已变、缺失/已消费；任一失败 apply 尝试也会消费 |
| 409 | `COVERAGE_MISMATCH` | 重排区间覆盖校验失败 |
| 409 | `UNRESOLVED_OVERLAP` | 同集待重排区间重叠 |
| 409 | `NO_ACTIVE_PLAN` | 课程没有 active plan |
| 400 | `NO_PLANNABLE_SEGMENTS` | 没有可排 pending，且没有未排期空隙；details 可带 blockedTasks |
| 409 | `IDEMPOTENCY_CONFLICT` | 同一幂等键不同请求体 |
| 413 | `SOURCE_TOO_LARGE` | 单课程超过 1000 集 |
| 422 | `IMPORT_INVALID` | 备份校验失败 |
| 400 | `IMPORT_CONFIRMATION_REQUIRED` | 导入未先 `dryRun` 或未携带有效 `changeId` |
| 502 | `UPSTREAM_UNAVAILABLE` | B 站超时或异常 |
| 503 | `UPSTREAM_RATE_LIMITED` | B 站风控/限流 |
| 401 | `AUTH_REQUIRED` | 私有收藏夹受限，`details.fallback="manual_import"`；当前可改用公开收藏夹或单视频链接 |

schedule 与 history 的细分拒绝条件通过 `VALIDATION_FAILED.details.reason` 表达，而不是新增顶层错误码：`INSUFFICIENT_PENDING`、`MOVE_TO_PAST`、`MOVE_TO_NON_WORKDAY`、`NO_CHANGE`、`CATCH_UP_REQUIRED`、`NO_WORKDAYS`、`HISTORY_NOT_FOUND`、`EPISODE_NOT_FOUND`、`EPISODE_UNAVAILABLE`、`INVALID_DATE`。`HISTORY_NOT_FOUND` 不是独立顶层错误码。

## 6. 前端绑定约束

- 前端不得计算预算、拆分任务、推导完成状态。
- v1 前端必须直接 `import` 后端服务；不得为调用业务能力启动或依赖 HTTP 服务、本地端口、Token 或本地鉴权。
- 前端不得直接请求 B 站；解析、限流与错误映射全在后端。遇到签名或风控要求应停止请求并提示原因，禁止绕过限制。手动录入兜底尚待实现。
- “预计 X 分钟”只用 `plannedMinutes`；不要用倍速二次换算。
- 分段分钟各自向上取整，合计可能比每日目标多 1–2 分钟，仅展示；不得把合计 `plannedMinutes` 当作 `DAILY_OVERLOAD` 判定依据，判定以服务端 `plannedSec` / `budgetSec` 为准。
- `daily_episodes` 的时间合计只展示/提示，不构成第二硬约束；前端不得自行显示分钟型 `DAILY_OVERLOAD`。
- `GLOBAL_DAILY_OVERLOAD`、`/calendar` 的 `globalOverloaded` 与本地超载警告均由后端计算；前端只展示，不得阻断预览/保存/加餐/移动/重排，也不得自动改动其他课程。
- 更新/删除既有资源（单用户设置除外）带版本；所有写操作携带幂等键属于目标 HTTP 契约，当前 v1 未接入通用重放缓存。当前 App 0.2.2 的历史改期/删除遇到 `VERSION_CONFLICT` 时只在对应卡片显示错误，不自动重拉或重新预览；后续（未实现）才要求重新拉详情/任务并重新预览。
- `changeId` 是进程内一次性预览 token；命中后先消费再做业务校验和事务。任何 apply 失败（包括 `VERSION_CONFLICT`、业务拒绝和事务回滚）都必须重新预览，不能按原参数重试同一 `changeId`。它与未来 HTTP `Idempotency-Key` 响应缓存分离；后者不能复用已消费 token。
- 今日页只渲染日查询操作（逻辑契约 `GET /day/{date}`）的返回结果；不要自行按 active plan 拼接。
- 今日区分别展示“待完成 N 集/个”（pending 计数）与“已完成 M 集/个”（`doneCount`）；`taskCount` 含历史完成记录，不得当作每日集数。
- 当前手机端“移到队尾”按钮映射 `defer`（队列顺延），不是终态 `skip`；终态 `skip` 未接入当前手机端，不得在文案中把两者混为一谈。
- `CourseDetail.sequenceGap` 是显式修复提示，不是自动重排信号。`repair.kind="restore_task"` 时只能经原生二次确认调用 `backend.tasks.restoreSequenceGap(taskId, taskVersion)`，随后刷新课程与日程板，不修改 `dailyEpisodes`；`repair.kind="replan"` 时只允许跳转到既有“预览重新排期”流程，不得自动 apply。无缺口时不得显示顺序提示。
- 目标重排契约要求用户选择 `positionPolicy`。当前 App 未接入播放位置策略，禁止默认把位置当作完成。
- 加餐必须使用 `backend.schedule.previewExtra` → 用户确认 → `backend.schedule.apply`；移动必须由一次“移到这里”操作内部调用 `backend.schedule.previewMove` → `backend.schedule.apply`，不展示独立移动预览/确认层。二者都不得直接改本地任务日期，也不得调用已不在 v1 范围内的即时 `PATCH move`。
- 加餐 `count` 必须按后端 `1..50` 校验；今天不是工作日时，界面必须同时展示 `targetDate` 与 `firstWorkday`，并以 `firstWorkday` 解释实际排期。
- 历史改期/删除必须使用 `watch_records.version`（`HistoryEntryDTO.version`）。所有记录均显示删除入口，统一二次确认并说明任务恢复条件。
- 删除成功后必须按 `taskRestored` 提示：`true` 表示任务已恢复为待完成并提醒重新预览/apply；`false` 表示只删除历史（manual、关联任务已为 pending/skipped/superseded、或任务不存在），不得提示任务状态变化。不得按 `source` 隐藏删除入口或显示来源。
- 补记、改期、删除均不自动重排。补记或删除后提示用户回到学习计划重新预览并应用已有计划。整集基线只由 manual 完整记录派生，不能用 `positionSec` 或 task 记录代替。

## 7. 尚未冻结

- `PATCH /tasks/{id}` 是否拆成独立 action 端点。
- 提醒走本地通知还是设置接口。
- `export/db` 是否保留。
- 收藏夹多选批量创建接口（v2）。
- 跨课程共享续播位置（v2）。
- `EXTRA_TARGET_MOVED_TO_WORKDAY`/`SOURCE_DAY_UNDERFILLED` 是否并入共享 `WarningCode` 联合类型（当前为 `ScheduleWarning.code: string`）。
- 是否在未来提供分钟型计划的移动/加餐；v1 仅支持 active `daily_episodes`。
- 部分观看位置基线、整集已看基线是否计入完成率/连续天数；v1 只做整集 manual 基线和 D8 观看用时统计，二者口径独立。
