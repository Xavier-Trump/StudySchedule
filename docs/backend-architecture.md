# 后端架构

版本 v0.11 · 2026-12-02 · 状态：新增 D8 本地观看用时统计（`StatsService` 只读区间并集；总/本周/本月与分课程；隐藏课程排除）

取代 v0.1（口头方案）。本版按架构评审意见与 2026-11-25 至 12-02 已确认的产品决策修订。产品边界以 `product-decisions.md` v1.6 为准，排期细节以 `schedule-spec.md` v0.13 为准，接口细节以 `api-contract.md` Draft v0.22 为准；数据获取与本地数据边界见 `compliance.md` v0.6，前端按钮与接口映射见 `frontend-handoff.md` v0.12。

## 1. 总体结论

- 采用**本地优先的模块化单体**。v1 使用 **Expo（React Native）+ TypeScript**，后端是同一应用、同一 JS 运行时中的 TypeScript 模块，由前端直接 `import` 调用；不引入独立后端进程或 HTTP 服务。
- v1 不要求 HTTP、本地端口、Token 或独立鉴权。`127.0.0.1` HTTP 仅作为未来服务化接缝保留，不进入 v1 验收。
- 存储使用 **SQLite**，单用户、单写连接、WAL；所有访问必须经过可替换的 `SqliteDriver` 端口。v1 驱动为 **expo-sqlite**，通过同步 API 适配该端口。
- B 站访问封装在独立 **Gateway 适配层**，领域层不接触任何 B 站字段。
- 排期算法是**纯函数**，无 IO、无当前时间依赖，由注入的 `Clock` 提供“今天”；唯一实现位于共享包 `planner-core/`，由 M0 CLI、后端与 Expo 共用。
- Expo Go 仅用于开发调试；正式 Android 构建走 EAS 云构建，Expo Go 不作为发布产物或数据安全边界。
- 计划版本不可变，任务（task）是唯一执行权威；不建 `plan_segments` 表。
- API 契约目前是 **Draft v0.22**，在排期规约评审通过前不宣布冻结；契约中的路径、方法和 DTO 是逻辑操作边界，不是 v1 的网络调用。
- 独立服务、云同步、完整事件溯源均推迟到 v3 之后再评估。
- v1 每个课程独立排期，排期模式三选一；不支持“每日集数 + 每日分钟”双硬约束，也不做跨课程硬上限。全库合计只通过 `globalDailyMinutesWarning` 产生软警告，不阻断写入、不自动跨课程调度。若未来拿到需要服务端密钥的 B 站官方接口，再增加受限后端代理。
- v1 客户端仅 Android；iOS 不属于 v1 交付。数据库不使用 SQLCipher/整库加密，依赖 Android 应用沙箱与系统文件级加密；`allowBackup=false`，只支持显式明文导出/导入。
- 学习历史与整集基线是本地个人数据：`HistoryService` 维护 `watch_records` 并允许删除任意来源记录；删除始终在同一事务移除记录、递增课程版本并按需标 stale，只有关联任务当前仍为 `done` 时才恢复 pending。`PlanService`/`planner-core` 只把 manual 完整整集记录派生为 `watchedCompletely`，任务完成记录和 `positionSec` 不自动升级为基线。
- `ScheduleService` 提供 active `daily_episodes` 的显式加餐/移动；加餐为 `previewExtra` → 用户确认 → `apply`，移动为一次“移到这里”操作内部调用 `previewMove` → `apply`，不展示独立移动预览/确认层。两者只重铺 pending 日期，不新建 PlanVersion、不改变 `dailyEpisodes`，且必须经过进程内 `previewTokenStore` 发放的 `changeId` + `courses.version` 校验。apply 命中 token 后会先消费再校验和写事务；只对日期实际变化的 pending 更新版本/时间并写事件，`changedTaskIds` 为空时零写入且课程版本不变。

## 2. 评审意见处置

| 评审点 | 处置 | 落点 |
|---|---|---|
| task 与 plan_segments 混用 | 接受，删除 `plan_segments`；任务为执行权威 | schedule-spec §2、§11 |
| position 与完成混淆 | 接受，位置独立存 `episode_progress`，完成只由任务状态表达 | schedule-spec §6 |
| 长视频跳段无法用 max(position) 判断 | 接受，默认不自动完成；v1 取消批量完成，只逐任务操作 | schedule-spec §6.2 |
| 顺延是否属于原计划 | 接受，`defer`/schedule move 只重铺 pending 的 `scheduled_date`，不新建 PlanVersion、不修改 `dailyEpisodes`；同集其他段不级联 | schedule-spec §6.4–§6.5 |
| 重排任务 ID 与历史关联 | 接受，新计划新任务，旧任务 `superseded`，映射表一对多 | schedule-spec §7.7 |
| 截止日期只是警告 | 接受，不可行必须 `acceptOverdue` 才能保存，且严格守每日上限 | schedule-spec §5.4 |
| 顺延与全局重排混在一起 | 接受，拆成 move 与 reschedule 两个操作 | schedule-spec §6.4、§7 |
| 集数模式描述不完整 | 接受，明确为每天 N 个整集，不拆集（planner 生成约束；用户 move 单段是显式例外） | schedule-spec §5.3、§6.4 |
| 浮点与取整漂移 | 接受，内部整数秒 + milli，预算只向下取整一次 | schedule-spec §4 |
| 课程级参数缺失 | 接受，ordinal 固化、新增集不自动入计划、时长变化标 stale | schedule-spec §8 |
| 历史冻结 + 从今天重算会漂移 | 接受，常规排期不改 done/skipped；删除关联 task 历史记录是独立修正路径，仅任务当前仍 done 时恢复 pending，其他状态只删历史；可排 pending（含积压）整体接管；查询跨计划合并历史 | schedule-spec §7.2、§9 |
| 本地优先会否成为硬伤 | 同意评审结论，不提前引入独立后端 | 本文 §1、§4 |
| 视频秒预算模型 | 保留，但减少自由度：固定顺序、每天最多一个未看完集、无优化器 | schedule-spec §5.2 |
| SQLite 移动端细节 | 接受，WAL、外键、busy_timeout、事务迁移、快照备份 | 本文 §11 |
| 钥匙串不是绝对隔离 | 接受，v1 不引入广告/统计/推送类 SDK；v1 不登录，未来登录仅在合规评审通过后使用 Android Keystore 做域名级隔离 | 本文 §10 |
| 是否需要完整事件溯源 | 部分接受，保留快照 + 追加事件，不做完整重建；统计改名 | 本文 §6；schedule-spec §13 |
| 收藏夹归一化边界 | 接受，收藏夹是容器，逐课程展开，预览后创建 | 本文 §9 |
| 本地 HTTP 非必需 | 接受，v1 使用 Expo RN/TS 同进程直接 `import`；HTTP 仅作为未来服务化接缝 | 本文 §3 |
| API 不能称冻结 | 接受，降级为 Draft v0.22，补版本、幂等、预览 token | `api-contract.md` |
| 错误与警告分离 | 接受，warnings 进 data；v1 不产生 HTTP 错误，未来适配器映射 200 | schedule-spec §12 |
| 测试不变量不足 | 接受，扩展为 I1–I16 + 黄金用例 | schedule-spec §14 |

第二轮独立评审发现的 5 个 P0，已全部修订：

| P0 | 修订 |
|---|---|
| `bvid:page` 作为 Episode 主键导致同视频跨课程冲突 | Episode 改 UUID 主键 + 课程内 `video_key` 唯一；跨课程进度独立 |
| 重排用 position 裁剪区间造成丢秒、破坏覆盖与统计 | 取消静默裁剪；引入 `positionPolicy`，`split_at_position` 生成 done 前缀 + pending 后缀 |
| 重排后今日页只看 active plan，完成记录消失 | 可见性改为跨计划合并 done/skipped，active plan 只决定 pending |
| 过去 pending 永久滞留，刷新又写历史任务 | 重排接管全部可排 pending（含过去）；不可排 pending 保留为 blocked；刷新不写任何 Task 行 |
| 守卫耗尽静默返回截断计划 | 抛 `PLAN_TOO_LONG`，并增加 `NO_WORKDAYS` 校验 |

第三轮集成评审又发现 3 个 P0，已修订：

| P0 | 修订 |
|---|---|
| 编辑已有课程计划会为 done 内容重新生成任务 | 统一 `buildPlanState`：done/skipped 永不进入 planner；只排可排 pending + 未排期空隙 |
| 新增集与“已学完课程 + 新集”无法重排 | 未覆盖区间自动进入 `unscheduled`；`NO_PLANNABLE_SEGMENTS` 只在完全无可排内容时返回 |
| 不可用/时长缩短/排除集上的 pending 无法闭合覆盖 | blocked pending 保留 pending、不 supersede、不计覆盖；缩短可排部分裁剪后重排 |

未采纳或做了调整的两点：

1. **“超长集单独占一天”**：集数模式下不单独拆天。每天 N 集是严格语义，超长只告警；需要单集独占一天时把 N 设为 1。这样规则可预测，不会出现隐式策略。
2. **“每天最多只跨一集的边界”**：解释为“一天结束时最多只有一集未看完”，允许一天内完整看完多集。否则会浪费剩余预算，且对短集不公平。

2026-11-25 至 12-02 已确认的 v1 产品决策（D1–D8）在本版的落点：

| 决策 | 后端影响 |
|---|---|
| D1 集数硬、时间软 | Planner 在 `daily_episodes` 只按 `dailyEpisodes` 装箱，`dailyMinutes` 必须为 `null`，时间不参与约束；正常生成不超集数。用户 move 单个 pending 段是显式例外，不级联、不自动合并；拆集本身不触发 `DAILY_EPISODE_OVERLOAD`，但目标日不同 `episodeId` 数量超限时仍派生该警告，并禁止该模式产生 `DAILY_OVERLOAD` |
| D2 每课程预算 + 全局软警告 | 分钟模式按精确秒校验 planner 预算；`DAILY_OVERLOAD` 按 `(courseId, planId)` 分组；`globalDailyMinutesWarning` 由后端设置与日查询服务计算，默认 480、可关闭；`/day` 与 move 返回 `GLOBAL_DAILY_OVERLOAD`，`/calendar` 返回 `globalOverloaded`，均不阻断任何写入 |
| D3 仅 Android、暂不加密 | 仅 Android 构建；无登录/Cookie；不引入 SQLCipher/整库加密；依赖应用沙箱与系统文件级加密；`allowBackup=false`；JSON/SQLite 导出明文并要求前端提示 |
| D4 RN + TS 同进程后端 | 前端直接 `import` TypeScript 后端服务，同进程调用；v1 不启动 HTTP 服务、不依赖本地端口/Token；持久化经 `SqliteDriver` 端口，客户端采用 Expo（D5） |
| D5 Expo + expo-sqlite + 共享 planner-core | Expo Go 仅开发调试，正式构建走 EAS；`expo-sqlite` 同步 API 适配 `SqliteDriver`；`planner-core` 为 M0 CLI、后端与 Expo 唯一排期实现；业务层不得直接 import 驱动包 |
| D6 显式加餐与移动（调整日期） | 新增 `ScheduleService`：仅 active `daily_episodes`；`previewExtra/previewMove/apply` 同步调用；`changeId` 10 分钟一次性 + `courses.version`；加餐 `1..50` 只叠加首日一次性容量，移动重铺目标日后的 pending；加餐由用户预览并确认，移动由长按选中后点“移到这里”直接触发且内部串联 `previewMove` + `apply`；done/skipped/superseded 冻结；D7 历史删除仅在任务仍 done 时恢复 pending，超集数只 warning |
| D7 可编辑历史与整集基线 | schema v2 `watch_records` + `HistoryService`；任务完成自动写 task 记录，manual 只整集补记；改期只改历史行，所有来源记录均可删；删除始终移除记录并置 stale，仅任务当前仍 done 时恢复 pending，其他状态/manual 只删历史；Planner 仅从 manual 完整 `[0,duration)` 派生 `watchedCompletely`，重排跳过并允许无替代映射 |
| D8 本地观看用时统计 | 新增只读 `StatsService`：仅读 `watch_records`，按集裁剪并对同课程同集区间做并集；输出全部/本周/本月及分课程整数秒；本周周一到周日、本月自然月；排除软删除课程；不混入计划分钟、`positionSec` 或 B 站历史 |

## 3. 架构图

```
┌────────────────── 手机 App（Expo + RN + TS）──────────────────┐
│ UI：Expo（React Native）+ TypeScript                      │
│        │ 直接 import 服务模块（同进程，无 HTTP）           │
│ ┌──────▼──────────────────────────────────────────────┐ │
│ │ 服务 / DTO 边界：校验、版本检查、错误/警告映射         │ │
│ ├─────────────────────────────────────────────────────┤ │
│ │ Application Services                                │ │
│ │  ImportCourse / RefreshCourse                       │ │
│ │  PreviewPlan / ApplyPlan                            │ │
│ │  UpdateTask / DeferTask / RescheduleCourse          │ │
│ │  HistoryService / ScheduleService(Extra,Move)       │ │
│ ├─────────────────────────────────────────────────────┤ │
│ │ Domain                                              │ │
│ │  Planner（planner-core，纯函数，三端共享）            │ │
│ │  Coverage / Supersession / Progress                 │ │
│ ├─────────────────────────────────────────────────────┤ │
│ │ Ports                                               │ │
│ │  BilibiliGateway | Repositories | Clock             │ │
│ │  SqliteDriver | IdGenerator | BackupGateway         │ │
│ ├─────────────────────────────────────────────────────┤ │
│ │ Adapters                                            │ │
│ │  HttpBilibiliGateway（UA/Referer/限流/降级）          │ │
│ │  SqliteRepositories（经 SqliteDriver）| FileBackup   │ │
│ └─────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘
   ┄┄ 未来可选接缝（非 v1）：127.0.0.1 HTTP 适配器 ┄┄
              │ 仅元数据
              ▼
        api.bilibili.com
```

## 4. 模块职责

### 4.1 服务 / DTO 边界（原 API 层）

- 接收前端直接 `import` 后传入的 DTO，做结构性校验（必填、范围、日期格式）。
- 校验 `expectedVersion` 与 `changeId`；幂等键属于未来 HTTP 适配器契约，当前同进程服务没有通用重放缓存。
- 把领域异常映射为稳定错误码；把业务提示放入 `warnings`。
- 这是逻辑服务/DTO 边界，不是 v1 HTTP 服务器；未来若增加 HTTP 适配器，只负责传输映射。
- 不与 SQLite 驱动、B 站 HTTP 客户端直接耦合。

### 4.2 Application Services

- `ImportCourseService`：resolve 候选 -> 拉全量集 -> 创建课程 -> 可选生成计划。
- `RefreshCourseService`：预览 diff -> 用户确认 -> 事务应用。
- `PlanService`：预览、保存、重排；所有结构性写操作走“预览 + 确认”；构造输入时从 `watch_records` 派生 `watchedCompletely`，只认 manual 完整整集记录。
- `TaskService`：完成、跳过、`defer`、顺序缺口只读检测 `getSequenceGap` 与显式 `restoreSequenceGap`（当前已实现）；`catchUpOverdue` 只在显式维护入口调用（App 启动/进入学习页跨日/前后台跨日/手动刷新今日/complete-defer 后 best-effort），普通读取和普通刷新不触发，结果含必填 `skippedPlans`，实际改期时每个受影响课程版本恰好 +1 一次；`progress`/`reopen` 为未来契约，当前 backend/UI 未实现；v1 不提供即时 move。完成时在同一事务写 `watch_records` task 记录；按日聚合并计算本地超载与全库软警告，读取 `globalDailyMinutesWarning`，但不据此阻断操作。顺序缺口只提示，不自动重排；显式修复只移动单个 pending 并重铺队列。
- 队列写入复用 `tasks.ts` 内部的 `createQueueAssignmentApplier`：统一执行 pending 行条件更新、写日期变化事件并统计实际重铺/改期数；事务由调用方包裹，任一步失败整体回滚。`catchUpOverdue`、`defer`、`restoreSequenceGap` 只共享该写入机制，仍各自保留准入、队列重排和错误语义。
- `HistoryService`：`get/addManual/updateDate/removeRecord`；月度历史查询、整集补记、改期与任意来源删除；删除始终移除记录、递增课程版本并按需标 stale，删除 task 记录只有关联任务当前仍为 `done` 时才恢复为 pending 并清空完成字段；pending/skipped/superseded/缺失任务与 manual 均只删历史并返回 `taskRestored=false`。改期不碰 tasks，删除不自动重排。
- `ScheduleService`：`previewExtra/previewMove/apply`；active `daily_episodes` 的显式日期例外，预览/apply 共用一次性 `changeId` 与课程版本校验，只重铺 pending。
- `StatsService`：只读 `watch_records`，按 `[start_sec,end_sec)` 裁剪后对同课程同集区间做并集，输出全部、本周、本月及分课程观看用时；本周周一到周日、本月自然月；软删除课程排除；不做“专注时长”推断，也不混入任务计划分钟、`positionSec` 或 B 站个人历史。
- `BackupService`：导出、校验、事务导入。

### 4.3 Domain

- `Planner`：实现在共享包 `planner-core/`，纯函数，输入集与参数，输出逐日分段。禁止读 DB、读时钟、发请求。`daily_minutes`/`deadline` 按每日秒预算硬约束；`daily_episodes` 只按集数硬约束，时间仅展示/提示，`dailyMinutes` 必须为 `null`。
- `Coverage`：校验区间不重叠、不遗漏、替代完备。
- `Supersession`：新旧任务映射与区间覆盖校验。
- `Progress`：位置单调、完成区间合并、课程进度。

### 4.4 Ports 与 Adapters

- `BilibiliGateway`：接口只返回领域 DTO；实现负责 URL 解析、限流、缓存、错误映射。v1 不实现 WBI 等签名绕过，遇到签名或风控要求直接降级手动录入。
- `Clock`：测试注入固定日期，保证“今天”可重放。
- `Repositories`：持久化抽象；实现通过 `SqliteDriver` 访问数据库，事务边界在 application service。
- `SqliteDriver`：封装数据库打开/关闭、事务、WAL、外键、`busy_timeout`、迁移和备份能力；业务服务只依赖该端口，不直接调用具体驱动包 API。v1 适配器使用 `expo-sqlite@58.0.18` 的同步 API（`openDatabaseSync`、`execSync`、`prepareSync`、`executeSync/getAllSync/getFirstSync`、`withTransactionSync`），端口保留以便未来替换驱动。
- `FixtureBilibiliGateway`：回放脱敏 fixture，用于无网测试。

### 4.5 预览凭证（process-local 一次性 token）

- `backend/src/services/previewTokenStore.ts` 提供通用内存 `Map` 存储。计划/重排使用 `chg_`，课程刷新使用 `chg_refresh_`，加餐/移动使用 `schg_`；三类共用 `PREVIEW_TOKEN_TTL_MS = 10 分钟`，过期边界为 `nowMs >= expiresAtMs`。
- `issue` 生成带命名空间和递增序号的 `changeId`；`get` 只读，`consume` 原子删除。令牌只在当前 JS 进程内存中有效，不写 SQLite，不跨进程或重启，也不能当作 HTTP `Idempotency-Key`。
- apply 命中存储中的 token 后先 `consume`（删除），再执行跨日、输入快照、课程版本、业务校验和数据库事务。任何已消费 token 的 apply 尝试，无论成功、`VERSION_CONFLICT`、业务拒绝还是事务回滚，都不能用同一 `changeId` 重试，必须重新预览。
- 未来 HTTP 适配器只能在调用 apply 前按同一个 `Idempotency-Key` 返回已缓存响应，不能把已消费 token 重新注入或重放业务事务；当前 v1 没有通用 24 小时幂等缓存。

## 5. 技术选型

### 5.1 已选：Expo + React Native + TypeScript + 同进程后端

- v1 客户端使用 **Expo（React Native）+ TypeScript**，仅交付 Android；iOS 不在本技术栈的交付范围。
- Expo Go 仅用于开发调试和扫码预览；正式 Android 构建走 EAS 云构建，Expo Go 不进入发布验收，也不作为数据安全边界。
- 后端服务、领域模型和端口均实现为 TypeScript 模块，与 UI 位于同一 Expo 应用、同一 JS 运行时；前端直接 `import` 服务函数，不经过 HTTP。
- SQLite 使用 **`expo-sqlite@58.0.18`**，由 `SqliteDriver` adapter 通过同步 API 接入；细节见 §5.2。
- v1 不启动 Fastify/Node sidecar、本地 HTTP 服务或随机端口，不要求本地 Token、服务鉴权或跨进程调用。
- “无 HTTP”仅指无本地后端传输；B 站 Gateway 仍通过平台可用的出站 HTTP 客户端访问公开元数据，并遵守 §9 的限制。
- 前后端共享 TypeScript 类型和 DTO；后端升级随 App 发版，不能独立部署。
- 目录/包边界：
  - `planner-core/`：共享排期算法包，纯函数，唯一实现；backend、Expo 与 CLI 都从这里 import。
  - `planner/`：M0 CLI，只做参数解析、fixture 读取与输出，是 `planner-core/` 的薄包装，不复制算法。
  - `backend/`：同进程服务（services、domain、ports、adapters），由 Expo UI 直接 import；不得反向依赖 UI。
  - Expo 应用根：页面、导航、平台配置与后端初始化；只通过 backend 暴露的 service 调用，不直接访问 SQLite 或 B 站。

### 5.2 已选：expo-sqlite（通过 SqliteDriver 端口）

- v1 使用 **`expo-sqlite@58.0.18`**。spike 已验证其提供 `openDatabaseSync`、`execSync`、`prepareSync`、`executeSync/getAllSync/getFirstSync`、`withTransactionSync`，足以适配现有同步 `SqliteDriver`。
- 适配方式：`openDatabaseSync` 在应用启动时打开单连接；PRAGMA、迁移与简单批处理用 `execSync`；预编译语句用 `prepareSync`；事务用 `withTransactionSync`。这些调用只出现在 `SqliteDriver` 的 expo-sqlite adapter 内。
- `SqliteDriver` 端口保留，业务服务与 Repositories 不依赖驱动包 API；未来可替换驱动而不改变 service/DTO 边界。v1 不采用裸 RN + op-sqlite。
- 同步 API 会阻塞 JS 线程：查询必须命中索引、限制结果集、避免 UI 线程长扫描；批量写入使用事务，具体耗时按 §13 门槛在 M1 实测。
- M1 真机集成测试仍需验证 WAL、外键、`busy_timeout`、事务迁移、一致性备份/快照、异常恢复与 Android 打包；spike 只证明了 API 形态可用。

### 5.3 明确不用

- 不用独立 HTTP 后端、Node sidecar、本地端口或服务 Token 作为 v1 运行前提。
- 不用 Postgres/MySQL：单用户规模无收益。
- 不用 ORM 自动迁移：迁移必须显式、可审计。
- 不用通用优化器/线性规划排期：固定顺序的确定性算法足够。
- 不引入 Redis、消息队列、微服务。
- 不用裸 RN + op-sqlite：v1 固定 Expo + expo-sqlite；仅保留 `SqliteDriver` 端口的未来替换能力。

## 6. 数据与事务

- 事实表：`courses`、`episodes`。
- 设计表：`plans`、`tasks` 的计划字段。
- 执行表：`tasks` 的执行字段、`episode_progress`、`task_events`。
- 历史表：`watch_records`（source=`task`/`manual` 仅用于内部任务回滚与基线判定，task 记录 `task_id` 唯一；manual 由应用层保证同集完整记录幂等；删除无 source 白名单）。
- 每个写用例一个事务；重排、刷新应用、导入必须原子。
- 课程软删除；快照导出不包含 Cookie 与缓存。
- schema 当前为 **v2**：`LATEST_SCHEMA_VERSION=2`，v2 在同一迁移事务中创建 `watch_records` 与两个索引，并 backfill 全部 done 任务（`wr_task_<taskId>`，`source='task'`，`watched_on` 优先 `date(completed_at,'+8 hours')`，否则 `scheduled_date`）；`INSERT OR IGNORE` 保证重复迁移幂等。
- 详细约束见 `schedule-spec.md` §11。

## 7. API 面

Draft v0.22，详见 `api-contract.md`。端点名称沿用 HTTP 风格以便表达和未来适配，但 v1 中它们是**逻辑操作边界**，不是实际网络调用。逻辑分组：

- 健康与配置：`GET /health`、`GET/PATCH /settings`
- 解析：`POST /resolve`、`POST /sources/expand`
- 课程：`GET/POST /courses`、`GET/PATCH/DELETE /courses/{id}`、`PATCH /courses/{id}/episodes/{episodeId}`
- 刷新：`POST /courses/{id}/refresh/preview`、`POST /courses/{id}/refresh/apply`
- 计划：`POST /courses/{id}/plan/preview`、`PUT /courses/{id}/plan`
- 重排：`POST /courses/{id}/reschedule/preview`、`POST /courses/{id}/reschedule/apply`
- 历史：`GET /history`、`POST /history/manual`、`PATCH /history/{recordId}`、`DELETE /history/{recordId}`（v1 对应 `backend.history.*`）
- 加餐/移动：`POST /courses/{id}/schedule/extra/preview`、`POST /tasks/{taskId}/schedule/move/preview`、`POST /schedule/apply`（v1 对应 `backend.schedule.*`）
- 执行：`GET /day/{date}`、`GET /calendar`、`PATCH /tasks/{id}`
- 进程内顺序缺口：`CourseDetail.sequenceGap`（只读）与 `backend.tasks.restoreSequenceGap(taskId, expectedVersion)`（显式修复，无自动 apply）
- 进程内自动顺延：`backend.tasks.catchUpOverdue()`（仅显式维护入口，非 HTTP 写接口；普通读取只读）
- 统计与数据：v1 同进程 `backend.stats.get()`（只读观看用时）；`GET /stats/summary`、`GET /export`、`POST /import`（`dryRun=true` 预览，`changeId` 确认后应用）属于未来/未完整实现的目标契约

约定：

- 下文 Header 名、状态码和 `GET/POST` 形态均属于契约/未来 HTTP 适配器语义；v1 同进程调用用等价参数和 `{ok,data}` / `{ok:false,error}` 结果承载，不实际发送 HTTP Header。
- 所有更新/删除既有资源的写请求必须带 `expectedVersion`；单用户设置、创建课程和整库导入不使用 `expectedVersion`。目标 HTTP 契约要求所有写请求带 `Idempotency-Key`，但当前 v1 同进程实现没有通用 24 小时重放缓存。计划/重排等结构性写同时带 `expectedVersion + changeId`，不是二选一。课程级写锁 `courses.version`，任务动作（含 `progress`）锁 `tasks.version`，`plans.version` 不用于乐观锁。
- 成功响应统一 `{ok:true,data}`；失败 `{ok:false,error:{code,message}}`。
- 业务警告不升级为失败结果；未来 HTTP 适配器仍映射为 200。
- 所有 ID 为字符串且不透明；前端不得从 ID 推导语义。
- History/Schedule 在 v1 中固定为同步同进程调用：`backend.history.get/addManual/updateDate/removeRecord` 与 `backend.schedule.previewExtra/previewMove/apply`；上列路径不能作为启动 HTTP 服务的依据。schedule `changeId` 是进程内一次性 token、10 分钟有效，命中后先消费再校验，失败也不可复用；历史改期/删除用 `watch_records.version`；删除 task 记录与任务恢复（仅任务仍为 done 时）必须和课程版本/stale 更新在同一事务完成。
- 前端页面、按钮、状态与接口的逐项映射见 `frontend-handoff.md`；接口契约不要求前端参与业务计算。
- v1 契约只面向 Android 客户端；不提供登录、Cookie、凭据或 iOS 专用端点。

## 8. 关键流程

### 8.1 导入

1. 前端提交链接、BV 号或收藏夹 ID。
2. Gateway 识别类型：收藏夹 / 合集 / 单视频 / 多 P。
3. 收藏夹作为容器，先返回候选课程列表，不逐条展开，避免 N 次上游请求。
4. 用户选中候选后调用 `POST /sources/expand` 获取完整集列表、总时长，用于范围选择。
5. 前端选择纳入集，创建课程；服务端重新拉取全量集校验。
6. 可选立即预览计划；不自动创建任务。

v1 的收藏夹入口只接受公开收藏夹；私有收藏夹直接进入手动添加/单门课程链接流程，不要求用户提供 Cookie。

### 8.2 生成计划

预览是强制步骤：`preview` 返回逐日任务、完成日期、可行性、警告；用户确认后 apply 使用 `changeId`（逻辑 `PUT /plan` 还包含 `expectedVersion`、`acceptOverdue`）落库。apply 先消费进程内 `changeId`，再做跨日、输入快照、版本和事务校验；消费后的失败尝试只能重新预览。幂等键属于未来 HTTP 适配器契约，不由当前 token 存储提供。`deadline` 模式在服务端归约为每日时长。

### 8.3 执行

今日页按日期查询任务；点“开始学习”使用后端返回的深链；回填位置只更新续播点，不自动完成；完成/`defer` 都是显式动作，完成时同一事务写历史 task 记录。v1 的日期调整走 `ScheduleService` 预览/apply，不走即时 `PATCH move`。

#### 8.3.1 顺序缺口

`getCourse` 调用只读 `getSequenceGap`：active `daily_episodes`、存在 pending 队首时，检查序号更小且可排的 Episode。完整 manual `[0,duration)` 或 done/skipped 非 superseded 区间完整覆盖视为已解决；部分完成不算。第一个未解决集恰有一个 active-plan pending 任务时返回 `restore_task`，零个返回 `replan/MISSING_TASK`，多个 pending 段返回 `replan/MULTIPLE_PENDING_SEGMENTS`。不可用、零时长、被排除集忽略。

`restoreSequenceGap` 在单事务内重新检测缺口。无缺口返回当前任务且零写入；缺口变化/目标不匹配返回 `INVALID_TASK_STATE`。只把目标 pending 移到队首，其他 pending 保持相对顺序，随后按上海今天、active plan 日历、`dailyEpisodes` 和当日 done 容量重铺。所有 pending `version+1`，仅日期变化写 `sequence_restore` 事件；任一行或事件失败回滚整次。`replan` 无自动修复路径，前端只能进入既有计划预览，由用户确认 apply。

### 8.4 重排

重排本身冻结 done/skipped；接管全部**可排** pending（含过去积压）；不可排 pending 保留并标记 blocked；由用户显式选择 `positionPolicy`；按剩余区间与未排期空隙生成新计划版本；旧任务 superseded；事务提交。删除关联 task 历史记录是 D7 的独立路径：只有任务当前仍为 done 时才恢复 pending，恢复后的 pending 由后续重排接管；其他状态只删除历史。详细规则见 `schedule-spec.md` §5.0、§7。

### 8.5 加餐与移动（调整日期）

1. `previewExtra(courseId,count)` 或 `previewMove(taskId,targetDate)` 在内存中重铺 active plan 的 pending，返回 `changeId` 与逐日结果；不写库。`previewMove` 若发现当前课程存在可顺延逾期 pending，零写库返回 `VALIDATION_FAILED` + `details.reason="CATCH_UP_REQUIRED"`；blocked pending 不触发。
2. 加餐在用户确认后、移动在一次“移到这里”动作内部调用 `apply(preview.changeId, preview.courseVersion)`：先消费进程内 token，再校验 TTL、同上海日期、输入/结果指纹、base plan 和课程版本；事务内只更新日期实际变化任务的 `scheduled_date/version/updated_at` 并写事件；日期未变的 pending 不更新版本/时间、不写事件，`changedTaskIds` 为空时零写入并返回当前课程版本。消费后任一校验或事务失败，都必须重新预览。
3. 加餐只在首日叠加一次性 `count`；移动目标日桶可超基准，目标日后的 pending 按基准重铺；done/skipped/superseded 不参与队列、不改写，blocked pending 也不被 move/extra 重排。
4. 超集数/源日欠载/今天顺延只产生 warning；`SOURCE_DAY_UNDERFILLED` 仅在 `sourceDate >= 上海今天` 时产生，不拒绝 apply，不自动再排。

### 8.6 历史与整集基线

1. 完成任务：`completeTask` 在同一事务写 `wr_task_<taskId>`，source=task，区间复制任务；重复完成幂等，skip/defer 不写。
2. 手动补记：`HistoryService.addManual` 只写整集 `[0,duration)`，课程版本 +1，有 active plan 时 `plan_stale=1`；同集已有完整记录返回已有记录，不改日期/版本。
3. 改期：只更新 `watch_records.watched_on/version/updated_at`，不改 tasks、不递增课程版本。删除任一记录：同事务删除记录、课程版本 +1 并按需置 stale；若记录关联 task，仅当任务当前存在且为 done 时恢复为 pending、清空 `skip_reason/completed_at/completed_by/completed_position_sec`、任务版本 +1 并返回 `taskRestored=true`；任务为 pending/skipped/superseded、缺失或记录为 manual 时只删历史并返回 false。`INVALID_TASK_STATE` 不适用于 `removeRecord`；任意 task 状态均可删除，只有 `VERSION_CONFLICT` 才零写入。
4. 之后用户主动预览/重排时，`PlanService` 只把 manual 完整整集记录派生为 `watchedCompletely`；pending 被 supersede 且不要求替代映射，done/skipped 保留。删除 manual 后该集可在下一次重排重新进入计划；删除 task 记录后，只有实际恢复为 pending 的任务会被预览接管，其他情况只删历史，不保证对应集重新进入计划。

## 9. B 站适配层

- 入口：视频链接、`BV` 号、合集 `season_id`、收藏夹 `media_id`。
- 接口：
  - 视频详情与分 P：`/x/web-interface/view`
  - 合集列表与归档：`/x/polymer/web-space/seasons_series_list`、`seasons_archives_list`
  - 收藏夹内容：`/x/v3/fav/resource/list`
  - 登录：扫码流程（v2）
- 归一化：
  - 单 P -> 1 课 1 集
  - 多 P -> 1 课 N 集
  - 合集 -> 1 课 N 集
  - 收藏夹 -> N 门候选课
  - 番剧、直播、专栏、课程 -> 明确不支持，显示原因，可转手动
- 同一视频同时有多 P 和合集：优先合集；合集条目再展开多 P；用 `videoKey = bvid:page` 去重；保留首次出现顺序。
- v1 只支持**公开**视频、公开合集、公开收藏夹；私有收藏夹不自动导入，返回 `AUTH_REQUIRED` 并引导手动添加。收藏夹解析不做批量抓取。
- 请求约束：UA + Referer，超时 10s，令牌桶约 3 req/s，并发 ≤ 3；412 不做激进绕过；缓存集元数据 7 天、收藏夹 5 分钟。
- URL 输入只允许 `bilibili.com`、`b23.tv` 及其公开收藏夹/视频路径；不跟随跨域重定向，不请求 localhost、内网 IP 或任意用户 URL，避免 SSRF。
- 上限：单课程最多 1000 集；收藏夹候选最多 200 个，按 20/页分页；只有选中的来源才调用 expand。
- 收藏夹解析不做逐条展开；`resolve` 只返回候选元数据，`expand` 才拉取某门课的完整集列表。
- 错误映射：未登录/私有收藏夹、无权限、不存在、风控、限流、地区限制，分别映射为稳定错误码与可操作提示。
- 合规提醒：开放平台是申请制、面向创作者/合作方；网页接口不是官方承诺的通用收藏夹 API。WBI 等签名只解决请求格式，不构成授权。

## 10. 安全、隐私与合规

- v1 仅交付 Android；iOS/iPadOS 明确推迟，不纳入平台验收、发布或数据恢复承诺。
- v1 不登录、不存 Cookie/账号凭据/会话令牌，只使用公开元数据；私有收藏夹走手动添加。
- 不下载、不转码、不代理视频流、不抓弹幕；播放跳回 B 站。
- v2 登录不是既定功能：只有确认平台条款允许、完成合规评审后才实现；若实现，仅面向 Android 并使用 Android Keystore，只注入 B 站白名单域名，不进入通用 Header，不上传服务器。iOS Keychain 推迟。
- 不引入广告、行为统计、远程推送类第三方 SDK；本地通知等基础库需清单化审计。
- 日志脱敏：Cookie、Authorization、收藏夹标题、本地路径默认不落日志。
- 数据库不做 SQLCipher/整库加密，依赖 Android 应用沙箱隔离与系统文件级加密（如已启用）；不得宣称数据库已加密。
- 课程标题、任务、`watch_records` 学习记录、导出备份均按个人数据对待；备份不含凭据，但为明文，导出前必须提示“备份未加密，请自行保管”。
- 历史补记和整集基线不读取 B 站个人观看历史；只接受用户手动录入。日志/诊断不得输出历史标题或日期明细，默认脱敏。
- Android 清单设置 `android:allowBackup="false"`；v1 关闭自动备份/云恢复，只允许用户显式导出/导入。
- 深链白名单：`bilibili.com`、`b23.tv`、`bilibili://`；不交给通用 WebView 随意跳转。
- v1 不启动本地 HTTP；未来若启用，只绑定 `127.0.0.1` 和随机端口，并要求一次性 token，不得成为默认调用方式。
- App 命名与宣传不蹭 B 站商标，不宣称官方合作；数据来源与个人用途声明写进设置页。
- 详细的数据白名单、请求红线、本地明文数据与发布门槛见 `compliance.md` v0.6。

## 11. 存储、备份与迁移

- 启用 `PRAGMA journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`。
- 单写连接；读写分离仅在出现实测瓶颈后再考虑。
- 上述 PRAGMA、事务和迁移能力由 `SqliteDriver` 统一暴露；业务层不得散落具体驱动的调用。v1 adapter 使用 expo-sqlite 的 `execSync` / `prepareSync` / `withTransactionSync` 实现；spike 已验证 API 存在，M1 仍须在 Android 真机验证 WAL 生效、外键、事务迁移与一致性备份，不能只依据包文档假设。
- 为 `tasks(scheduled_date,status)`、`tasks(course_id,scheduled_date)`、`tasks(plan_id,status)`、`tasks(episode_id,status)`、`task_supersessions(new_task_id)`、`task_events(task_id,created_at)`、`watch_records(watched_on,id)`、`watch_records(course_id,watched_on)` 建索引；今日页、历史月历和重排校验不依赖全表扫描。
- 迁移在事务中执行，`schema_migrations` 与结构变更同事务，禁止半迁移；v2 的 `watch_records` 建表、索引与 done backfill 必须同一事务完成，重复迁移不重复写入。
- 备份使用 SQLite 在线备份 API 或 `VACUUM INTO` 生成一致性快照，不直接复制运行中的 `.db/-wal/-shm`。
- JSON 导出包含 `schemaVersion`（当前 2）、`exportedAt`、`checksum`、`taskEvents`、`taskSupersessions`、`watchRecords`；导入前自动生成快照，先校验再事务替换，失败回滚并保留原库。缺失替代映射或历史记录、引用不存在任务/集的备份判为无效。JSON 与 SQLite 快照均为明文，包含课程标题、任务与学习记录；导出前由前端展示“备份未加密，请自行保管”并取得确认。
- 实现上先导入临时数据库并完成 schema、外键、checksum、区间与替代关系校验，再通过原子文件替换切换；不要在运行中的主库上逐表 DELETE/INSERT。若平台不允许原子替换，保留旧库并在下次启动时切换。
- v1 不启用 SQLCipher 或整库加密，也不提供加密备份；安全边界是 Android 应用沙箱 + 设备系统文件级加密（如已启用），产品不得宣称“数据库已加密”。
- `android:allowBackup="false"`；v1 默认关闭 Android 自动备份与自动云恢复，只支持应用内显式导出/导入。卸载、清除应用数据或换机且未导出时，本地数据可能丢失。
- iOS Keychain、iOS 卸载重装、换机恢复等能力不在 v1 范围；未来开启自动备份或整库加密必须另做产品决策，并重新评估密钥、恢复与合规成本。

## 12. 可观测性

- 本地结构化日志：`requestId`、模块、耗时、结果码；不记录响应正文。
- 诊断包需用户显式确认，默认剔除标题、Cookie、路径，只保留版本、配置、错误栈与耗时。
- 关注指标：解析成功率、上游错误分布、计划生成耗时、重排覆盖率失败次数、数据库迁移耗时。
- 不做服务端遥测，不上报个人课程数据。

## 13. 性能目标

- 1000 集常规计划生成 < 100 ms（纯计算）。
- deadline 模式线性扫描最多 1440 个候选预算，1000 集目标 < 1 s；M0 用真实基准决定是否需要已证明安全的优化。
- 今日页查询 < 100 ms（本地 SQLite）。
- 冷启动到今日页 < 1 s。
- 单课程 1000 集约 1–3 MB 数据；全库通常 < 50 MB。
- 收藏夹 200 个候选：分页请求在限流下 < 15 s。
- 单个来源展开（≤1000 集）：< 3 s。

## 14. 里程碑

### M0：规约与算法原型（不做 UI）

- 以当时评审候选的 `schedule-spec.md` 作为 M0 基线；后续产品决策升级不改变 M0 代码的验收口径，规约在评审通过后才冻结。
- 用 TypeScript 实现 Planner CLI（`planner/`），算法落在共享包 `planner-core/`，与后端、Expo 共用同一实现。
- 完成最小 Expo + TS 同进程 spike：最小宿主模块直接 import 服务模块（不开发页面），不启动 HTTP 服务、不依赖端口或 Token。
- 完成 `SqliteDriver` spike：用 expo-sqlite 同步 API 适配端口，验证打开、执行、预编译、读写与事务；WAL、外键、迁移、备份和 Android 打包在 M1 真机继续验证。
- 录制 3 类链接的脱敏 fixture。
- 通过 I1–I16 属性测试与黄金用例。
- 覆盖统一输入：done 不重排、新增集可排、blocked pending 保留。
- 首轮 P0 回归门槛：①同一新任务不得映射两个旧任务；②四个 pending 分支均保留非空 `originTaskId`；③pending 与 unscheduled 相邻不得合并；④时长缩短只能裁剪重排，`start >= newDuration` 才 blocked。
- 恢复与参数门槛：`task_supersessions` 可逐字段导出/导入；`daily_episodes` 携带非空 `dailyMinutes` 必须被拒绝。

验收：同一输入重复运行结果逐字段一致；覆盖率测试全绿；守卫耗尽必报错。

### M1：可走通的主链路

- Expo（RN + TS）同进程主链路：前端直接 import 服务，不启动 HTTP 服务、不配置本地端口/Token；`planner-core` 由 backend 与 Expo 共用。
- 单门公开视频/合集/多 P 链接 resolve、手动课程、courses CRUD、plan preview/apply、day、task PATCH；公开收藏夹只做 best-effort。
- `daily_episodes` 参数互斥校验、整集装载且不拆集、`LONG_EPISODE` 与 `DAILY_EPISODE_OVERLOAD` 派生；分钟模式精确秒 `DAILY_OVERLOAD`。
- `globalDailyMinutesWarning` 设置、`GET /day` 本地/全局警告、`GET /calendar` 的 `globalOverloaded`。
- schema v2 `watch_records` 与 done backfill；完成任务写 task 记录；`HistoryService.get/addManual/updateDate/removeRecord` 的整集补记、改期与任意来源删除；删除 task 记录仅当关联任务当前仍为 done 时原子恢复 pending，其他状态/缺失任务只删历史并返回 false；`INVALID_TASK_STATE` 不适用于 `removeRecord`，任意 task 状态均可删除，只有 `VERSION_CONFLICT` 才零写入。
- D5 已固定 Expo + expo-sqlite；M1 首项验证 Expo Go 扫码调试与 EAS 云构建 APK。SQLite 持久化与迁移只通过 `SqliteDriver` 端口接入。
- 深链返回。
- Android-only 构建；不接 SQLCipher；`allowBackup=false`；无登录/Cookie。

验收：从粘贴链接到完成今天第一集，全流程可复现；断网时今日页可读；集数模式不产生分钟超载，全局警告不阻断保存；v1 不启动 HTTP 服务、不监听端口，前端直接 import 后端服务即可完成主链路；EAS 云构建 APK 可安装，Expo Go 只用于开发调试。

### M2：执行闭环

- move、reschedule preview/apply（含 positionPolicy）、refresh preview/apply。
- `ScheduleService` 的 `previewExtra/previewMove/apply`；加餐一次性容量、移动目标日桶/后续重铺、`EXTRA_TARGET_MOVED_TO_WORKDAY`/`SOURCE_DAY_UNDERFILLED`/超集数 warning。
- 整集已看基线：manual 完整记录派生 `watchedCompletely`，重排跳过且允许无替代映射；新增 manual 或删除任一记录置 stale，删除 task 记录仅当任务仍 done 时在事务内恢复 pending；均不自动重排，用户重新预览/apply 后生效。
- move 返回源日/目标日 totals 与本地/全局软警告；超载不阻断。
- 观看用时统计已由 `StatsService` 交付；明文导出/导入仍待后续，导出前前端提示“备份未加密，请自行保管”。

验收：重排本身不改变 done/skipped；可排积压全部接管；blocked 任务保留；重排后当天完成记录仍可见；同一 `changeId` 二次 apply 返回 `PREVIEW_EXPIRED` 且不产生重复任务；加餐/移动只改 pending 且仅日期实际变化的任务版本递增并写事件；所有历史记录可删，删除 task 记录仅当关联任务仍 done 时原子恢复 pending，否则只删历史并返回 false；删除 manual 后重排可恢复该集。

### M3：收藏夹与登录（v2 可选，不属 v1）

- 仅 Android 的扫码登录、Android Keystore、收藏夹多课程展开。
- 仅在平台条款允许、合规评审通过后启动；否则 M3 只保留公开收藏夹与手动导入。
- 仍然只读元数据，不下载。
- v1 不包含本里程碑任何登录或凭据存储能力；iOS 不在 v1，也不由 M3 承诺。

验收：收藏夹 200 条以内可预览并选择创建；无 Cookie 时全部功能可降级。

## 15. 非目标

- 视频下载、离线缓存、转码、代理播放。
- 弹幕、评论、推荐、社区数据。
- 多用户、账号体系、云同步、社交。
- iOS/iPadOS 客户端、iOS Keychain、iOS 卸载重装/换机恢复。
- 登录、Cookie/凭据保存、私有收藏夹自动导入。
- SQLCipher/整库加密、加密备份、Android 自动备份或跨设备恢复。
- 付费课程/大会员内容绕过。
- 精确专注时长、学习效率评分与基于前后台生命周期的计时统计；D8 的观看记录覆盖时长不属于此列。
- 通用排课优化器、跨课程全局最优或跨课程自动重排。

## 16. 主要风险

| 风险 | 影响 | 对策 |
|---|---|---|
| B 站接口变更或风控 | 解析失败 | Gateway 隔离、fixture 回归、手动录入兜底、明确提示 |
| Cookie 泄露 | 账号安全 | v1 不登录、不存 Cookie；v2 仅 Android Keystore + 域名隔离 + 日志脱敏 |
| 排期边界错误 | 任务重复/遗漏 | 纯函数 + 属性测试 + 覆盖率校验 + 黄金用例 |
| 刷新后计划漂移 | 用户不信任 | 只标 stale，不自动改计划；确认式重排 |
| 移动端 SQLite 损坏 | 数据丢失 | WAL、事务、显式导出备份、导入前校验与原库保留 |
| 明文备份泄露 | 个人数据外泄 | 不做自动上传；导出前强提示“备份未加密，请自行保管”；用户自行保管 |
| 无整库加密 | 设备丢失风险 | 依赖 Android 应用沙箱与系统文件级加密；不宣称数据库已加密 |
| App 商店审核/商标 | 下架风险 | 不蹭商标、不宣称官方、突出个人学习工具 |
| 时长缺失/异常 | 计划不可用 | 标记并排除，支持手动补录（v1.1） |
| Expo SDK/原生模块升级 | 构建失败或运行行为变化 | 锁定 Expo SDK 与 expo-sqlite 版本；每次升级跑 EAS 构建与真机回归；驱动细节隔离在 adapter |
| expo-sqlite 同步 API 阻塞 JS 线程 | UI 卡顿或掉帧 | 索引、分页、限制结果集；批量写使用事务；M1 真机性能测试 |

## 17. 待决策

1. App 名称与商标策略。
2. 同一视频进入两门课时是否共享续播位置。当前按课程独立。
3. 不可排 pending 的最终处理：当前保留并提示 skip；是否允许“一键跳过全部 blocked”。
4. v2 是否做 Android 扫码登录/私有收藏夹：取决于平台条款与合规评审；不做也能以公开收藏夹和手动导入完成 v1。
5. 部分观看位置是否升级为基线、整集基线是否计入完成率/连续天数：当前只做 manual 整集基线，默认单独展示。
6. schedule 预览 warning（`EXTRA_TARGET_MOVED_TO_WORKDAY`/`SOURCE_DAY_UNDERFILLED`）是否并入共享 `WarningCode`；当前 `ScheduleWarning.code` 为普通字符串。

已确认、不再待决策：D1 集数硬/时间软；D2 每课程预算与全局软警告；D3 仅 Android、不登录/Cookie、无 SQLCipher/整库加密、`allowBackup=false`、明文导出；D4 React Native + TypeScript + 同进程后端；D5 Expo + expo-sqlite + 共享 `planner-core`；D6 显式加餐/移动（调整日期）；D7 可编辑历史和整集已看基线。跨课程调度若未来要做，必须另立产品决策，不属于 v1。

技术实现已固定：客户端形态为 Expo，v1 SQLite 驱动为 expo-sqlite，排期算法唯一来源为 `planner-core/`。未来替换驱动只能改 `SqliteDriver` adapter，不得改变 D5、service/DTO 边界或 API 语义；Expo Go 始终只用于开发调试。

## 18. 给 Kimi 的评审问题

请优先挑战以下 8 个点，而不是只评价技术栈：

1. `task` 作为唯一执行权威、`plan` 只做不可变版本，这个模型能否覆盖“编辑计划、顺延、重排、刷新、恢复”全部路径？
2. `buildPlanState` 的输入构造是否真的避免了 done/skipped 重排、blocked pending 丢覆盖、新增集排不进去这三类问题？
3. `positionPolicy` 的 `replan_full` / `split_at_position` 是否语义清晰？是否还存在未确认就产生完成记录、统计重复或覆盖断裂的路径？
4. v1 已保守改为线性扫描所有候选日预算；`finishDate(d)` 单调不增是否有可形式证明的版本，足以安全优化为二分？
5. 时长模式的 `MIN_SEGMENT_SEC=60` 与尾段保留规则，是否会在短集、长集、跨集边界产生无法解释的任务碎片？
6. SQLite 的约束、事务和幂等设计是否足够？特别是 `changeId`、`Idempotency-Key`、单写连接和重复 apply，是否存在并发缺口？
7. v1 只支持公开元数据、私有收藏夹手动导入，是否是可接受的 MVP 边界？是否应该进一步退到“纯手动录入 + 深链播放”以避免未授权接口风险？
8. 前端契约是否过大？哪些端点可以合并，哪些字段可以延迟到 v2，而不破坏历史冻结和重排正确性？

建议 Kimi 的评审输出按 `P0 必须改 / P1 应改 / 可后置` 分类，并对每个 P0 给出反例或测试用例；只给结论而不给反例的评审不予采纳。
