# v1 产品决策记录

版本 v1.6 · 2026-12-02 · 状态：已确认（新增 D8 本地观看用时统计；D1–D7 结论不变）

本文件记录已确认的 v1 产品取舍。排期算法细节以 `schedule-spec.md` v0.13 为准，接口细节以 `api-contract.md` Draft v0.22 为准；其余文档中的产品边界不得与本文件冲突。若后续要改变 D1–D8 中任一结论，必须单独形成新决策并同步修改所有受影响文档，不能在实现阶段临时解释。

## v0.5.0 实施约定

Android 新增桌面摘要、系统文本分享、按上海日去重的本地提醒及三档外观。提醒由用户开启，拒绝权限不影响其他操作。小组件只展示匿名日汇总。

## v0.4.0 实施约定

D8 的观看区间独立去重规则延伸到日、7 天和 30 天窗口。任务完成率和连续完成天数按排期日统计。预测使用真实完成日的计划分钟快照，近 7 天至少 3 个有效学习日，扣除今天已完成额度。预测和预警均只读。

## v0.3.0 实施约定

D7 补充：日期未知的已看范围保存为独立的排期排除信息。按单集 ID 和当前时长匹配，用户可撤回，不写观看历史，不计入统计。有真实日期时沿用整集补记。D3 备份采用用户选择的本机明文 JSON，需明确二次确认整库替换。

## v0.2.3 交付补充

课程偏好在现有 settings 中独立存储，不影响计划版本。快捷撤销沿用 D7，保留其他任务的排期变动。

## 1. 决策摘要

| ID | 决策 | 结论 |
|---|---|---|
| D1 | 集数硬、时间软 | `daily_episodes` 以 `dailyEpisodes` 为唯一硬约束，整集装载、不拆集；某日已 `done` 的集按 `scheduled_date` 去重占用当日名额，`skipped` 不占；`dailyMinutes` 必须为 `null`；时间仅展示/提示；该模式不产生分钟型 `DAILY_OVERLOAD`；新增 `DAILY_EPISODE_OVERLOAD` 暴露 move、加餐或历史 blocked 造成的超集数 |
| D2 | 每课程预算 + 全局软警告 | 分钟模式的每课程每日秒预算是硬约束；`DAILY_OVERLOAD` 只在分钟型模式产生并按精确秒判定；新增后端设置 `globalDailyMinutesWarning`，默认 480，`null` 关闭；全局超阈值只提示，不阻断、不跨课程调度 |
| D3 | 仅 Android、暂不加密 | v1 只交付 Android；iOS 推迟；数据库不做 SQLCipher/整库加密；v1 不登录、不保存 Cookie/凭据；本地数据仍是个人数据；JSON/SQLite 备份为明文，导出前必须提示；`allowBackup=false`，只支持显式导出/导入 |
| D4 | React Native + TypeScript + 同进程后端 | v1 使用 RN + TS；后端为 TS 模块并由前端直接 import，同进程调用；不要求 HTTP、不部署独立服务。客户端采用 Expo（D5）；SQLite 驱动可替换，v1 使用 expo-sqlite |
| D5 | Expo + expo-sqlite + 共享 planner-core | 客户端采用 Expo（React Native）；SQLite 使用 expo-sqlite；`planner-core` 是 M0 CLI、后端、Expo 共用的唯一排期算法来源；Expo Go 仅开发调试，正式发布走 EAS |
| D6 | 显式加餐与移动（调整日期） | 仅 active `daily_episodes` 计划；加餐 `1..50` 集只为今天/下一工作日增加一次性容量，不改变 `dailyEpisodes` 基准；移动只调整 `pending` 任务日期，目标日允许超过基准，目标日之后的 pending 按基准重铺；加餐须“预览 → 用户确认 → apply”，移动由长按选中后点“移到这里”直接触发，前端内部执行 `previewMove` + `apply`，不展示移动预览/确认层；两者均受 `changeId`、课程版本和并发锁约束；`done`/`skipped`/`superseded` 冻结；D7 删除历史是独立修正路径，仅任务当前仍 `done` 时恢复 pending；系统不得自动触发加餐或移动；逾期任务的自动顺延只允许由显式维护入口触发，见 7.1 |
| D7 | 可编辑历史与整集已看基线 | `watch_records` 保存任务完成记录与手动整集补记，内部 `source` 仍区分 `task`/`manual`，但界面不显示来源；历史按上海日期展示、可修改观看日期，所有记录均可删除。删除始终移除记录并递增课程版本/置 stale；task 记录仅在关联任务当前仍为 `done` 时恢复为 pending，任务为 pending/skipped/superseded、任务缺失或记录为 manual 时只删历史并返回 `taskRestored=false`。只有 `manual` 且覆盖完整 `[0,duration)` 的记录作为“整集已看”基线，重排时跳过该集；新增/删除记录不自动重排，用户需重新预览/apply；未来 `reopen` 是独立契约且当前未实现；不读取或自动导入 B 站个人观看历史 |
| D8 | 本地观看用时统计 | 统计只读本地 `watch_records`，不混入任务计划分钟、`positionSec` 或 B 站个人历史；每条记录按 `[start_sec,end_sec)` 裁剪到集时长，同一课程同一集的区间做并集去重。统计全部课程与单门课程的累计、本周、本月用时；本周为上海时区周一至周日，本月为自然月；隐藏课程完全排除，可见但无记录的课程返回 0。该数字是观看记录覆盖时长，不是精确专注时长 |

## 2. D1：集数硬、时间软

### 2.1 规则

1. `daily_episodes` 模式下，`dailyEpisodes` 是唯一主约束，取值为 `1..50`。每天最多装 `dailyEpisodes` 个“仍有剩余内容的集”，同一集的全部剩余段落在同一天完成，不跨天拆集。**该句只约束 planner 生成**；用户对单个 pending 任务执行 move 时可形成跨天例外，系统不级联移动同集其他段，也不自动合并。拆集本身不触发 `DAILY_EPISODE_OVERLOAD`；但 move 后目标日不同 `episodeId` 数量超过 `dailyEpisodes` 时，仍按该规则触发。
2. `dailyEpisodes` 是硬约束：装满 N 集后当天不再装下一集，即使还有剩余时间或用户主观上还能继续看。某日期已 `done` 的集按任务的 `scheduled_date` 归属该日，并按 `episode_id` 去重后占用当日 `dailyEpisodes` 名额；`skipped`、`superseded` 不占用。当天完成记录保留在今日历史；常规改计划、重排、加餐或 `defer` 不删除或改写它们；若用户删除仍为 `done` 的关联 task 历史记录，则按 D7/I16 撤销完成。若今日名额已满，新计划/重排/队列顺延生成的新任务从下一个工作日开始。用户显式加餐/移动可让目标日超过基准，见 D6。
3. `dailyMinutes` 必须为 `null`。v1 不支持“每日集数 + 每日分钟”双硬约束，也不接受任何形式的第二时间上限。
4. 时间只用于展示和提示：每日合计分钟、`plannedMinutes`、`LONG_EPISODE` 都不参与装箱，不得据此拒绝、截断或重排。
5. `LONG_EPISODE` 保留，阈值默认 180 分钟且独立于 `dailyMinutes`；超长集仍按整集装入当天，不触发时间裁剪。
6. 正常计划生成永不主动超过 `dailyEpisodes`。`daily_episodes` 不产生分钟型 `DAILY_OVERLOAD`，即使某天总时长很长。

### 2.2 超集数警告

因 `move`、加餐或历史 `blocked` 任务导致某天实际集数超过该计划 `dailyEpisodes` 时，返回 `DAILY_EPISODE_OVERLOAD`：

```json
{
  "code": "DAILY_EPISODE_OVERLOAD",
  "message": "该计划当日实际安排 3 集，超过每日 2 集",
  "details": {
    "courseId": "c_01",
    "planId": "pl_02",
    "date": "2026-11-25",
    "plannedEpisodes": 3,
    "budgetEpisodes": 2
  }
}
```

- 按 `(courseId, planId)` 分组，`plannedEpisodes` 统计该计划该日所有非 superseded `pending`/`done`/`skipped` 任务中不同 `episodeId` 的数量；同一集的多个任务只计 1 集。
- 警告不撤销 move，不自动删除或跳过任务，不阻断任何写操作；用户需要自行移走任务或调整计划。
- 该警告由日期查询和 move 响应派生，不落库。

### 2.3 后果

- 用户选择每天 N 集后，单日实际学习时长可能远超 N 分钟的直观预期；这是已接受的取舍，界面必须明确“时间仅提示”。
- 超长集不会自动独占一天；需要独占时，用户应把 `dailyEpisodes` 设为 1。
- 集数超限只能通过警告暴露，系统不做自动平衡，也不把其他课程或日期当作调节池。
- 用户当天完成一部分集后把每日集数改小，当天只补足到新的 N 集，不会出现“已完成 1 集 + 新排 2 集 = 3 集”的重复计数；已完成的集仍显示在当天历史中。

## 3. D2：每课程预算 + 全局软警告

### 3.1 每课程硬预算

- `daily_minutes` 与 `deadline` 共享分钟型每日 seconds 预算；`deadline` 由服务端归约为生效 `dailyMinutes`。
- 每课程预算是 planner 生成时的硬约束：新生成的每日 pending 任务视频秒数之和不得超过 `budgetSec = floor(dailyMinutes * 60 * speedMilli / noteMilli)`。
- `move` 或历史 `blocked` 任务可使某日实际值超过预算；此时只产生 `DAILY_OVERLOAD`，不撤销操作、不改写历史、不自动重排。

### 3.2 `DAILY_OVERLOAD`

- 只在 `daily_minutes` / `deadline` 产生，`daily_episodes` 永不产生。
- 按 `(courseId, planId)` 分组，统计该计划该日所有非 superseded `pending`/`done`/`skipped` 任务（含 blocked）。
- 超载判定使用精确秒：`plannedSec > budgetSec`。不得把逐任务 `ceil` 后的 `plannedMinutes` 相加后判定。
- 详情必须包含 `courseId`、`planId`、`date`、`mode`、`plannedSec`、`budgetSec`、`plannedMinutes`、`budgetMinutes`；后两项仅供展示，不作为判定依据。

### 3.3 全局软警告

- 设置项 `globalDailyMinutesWarning`：整数分钟，默认 480，范围 60..1440；`null` 表示关闭。由后端读取并计算，前端不得自行判定。
- 统计集合为所有非软删除课程、所有计划、所有非 superseded 的 `pending`/`done`/`skipped` 任务（含 blocked），按日期汇总 `plannedMinutes`。
- 当日合计超过阈值时，`GET /day/{date}` 返回一次 `GLOBAL_DAILY_OVERLOAD`，详情为 `date`、`plannedMinutes`、`warningMinutes`、`courseCount`、`planCount`。
- `GET /calendar` 每个日期返回 `globalOverloaded: boolean`，使用同一判定；关闭时恒为 `false`。
- move 响应返回受影响日期的 totals 与全局警告；每个日期最多一次。
- 全局警告绝不阻断预览、保存、move 或重排；不自动改其他课程，不做跨课程调度，也不改变任何计划参数。

### 3.4 后果

- 多课程用户会看到“全库今天很满”的提示，但每门课仍按自己的预算执行；系统不会把总量摊到其他日期或课程。
- 全局阈值可关闭，适合不需要总量提醒的用户；关闭只影响提示，不影响每课程硬预算。
- 日期实际值可能因历史任务、blocked 或 move 超过每课程预算；本地警告用于暴露偏差，不用来阻止用户操作。

## 4. D3：仅 Android、暂不加密

### 4.1 平台范围

- v1 目标平台仅 Android。iOS/iPadOS 明确推迟，不属于 v1 交付、验收或商店发布范围。
- iOS Keychain、卸载重装恢复、换机迁移等能力从 v1 移除；未来是否支持 iOS 另行决策。
- v1 不登录、不保存 Cookie、账号凭据或会话令牌；不提供可用的登录入口。
- 课程标题、任务、学习记录仍是个人数据，导入、导出、诊断和日志都必须按个人数据对待。

### 4.2 存储与备份

- 数据库不做 SQLCipher 或整库加密。v1 依赖 Android 应用沙箱隔离，并依赖设备系统文件级加密（如已启用）；不得对外宣称“数据库已加密”。
- `android:allowBackup="false"`，v1 默认关闭 Android 自动备份；只支持用户在应用内显式导出/导入。
- JSON 与 SQLite 导出备份均为明文。导出前前端必须明确提示“备份未加密，请自行保管”，用户确认后才能生成或分享文件。
- 不提供自动云备份、换机恢复或卸载重装恢复；用户未显式导出时，卸载或丢失设备可能永久丢失本地数据。
- 若未来开启 Android 自动备份或整库加密，必须单独形成决策，评估密钥管理、备份恢复、合规与应用商店要求。

### 4.3 后果

- 设备丢失或系统未启用文件级加密时，本地明文数据库存在泄露风险；产品不得用“无登录”推导出“无个人数据”。
- 明文备份一旦被分享、误传或放入不安全的云盘，可能暴露课程标题、任务和学习记录。
- 无自动备份意味着换机和不慎卸载的恢复成本高；这是为减少凭据和自动上传风险而接受的取舍。
- v1 不承担 iOS 的钥匙串、恢复和审核工作；前端和后端文档不得把 iOS 写成并行交付项。

## 5. D4：React Native + TypeScript + 同进程后端

### 5.1 运行边界

- v1 客户端技术栈为 **Expo（React Native）+ TypeScript**，仍只交付 Android。
- 客户端形态已确定为 **Expo（React Native）**；裸 React Native 不采用。Expo Go 仅用于开发调试，正式发布使用 EAS 云构建。
- 后端是 **TypeScript 模块**，由前端在同一 React Native 应用/同一 JS 运行时中直接 `import` 调用；不经过 HTTP，不要求本地端口、Token 或鉴权。
- v1 不启动独立 HTTP 服务，不部署独立后端进程；API 契约中的路径、方法和 DTO 是**逻辑操作边界**，不是 v1 的网络调用方式。
- 可选 `127.0.0.1` HTTP 只作为未来接缝保留：若未来需要调试、桌面端或服务化，再单独设计并启用；不属于 v1 验收。

### 5.2 SQLite 驱动端口

- 持久化必须通过可替换的 `SqliteDriver` 端口接入，业务服务不得直接依赖某个驱动包的 API。
- v1 驱动已选定为 **expo-sqlite**（spike 验证版本 `58.0.18`）；其同步 API 通过适配器实现 `SqliteDriver`。裸 RN + op-sqlite 不采用，但端口保留，未来可替换驱动。
- spike 已验证 `openDatabaseSync`、`execSync`、`prepareSync`、`executeSync/getAllSync/getFirstSync`、`withTransactionSync` 可用；WAL、外键、事务迁移、一致性备份、性能与 Android 打包兼容性仍需在 M1 真机集成测试中验证，不能只依据包文档。
- 选定只固定 v1 实现，不改变业务服务对端口的依赖；`expo-sqlite` 的 import 不得出现在业务服务、Repositories 或 planner 中。

### 5.3 后果

- 前后端共享 TypeScript 类型，调用链短、无需网络协议与跨进程鉴权；代价是客户端包体与后端模块耦合在同一应用内。
- 后端升级随 App 发版，不能独立部署；未来若走 HTTP/独立服务，必须复用 API 契约并单独做迁移决策。
- SQLite 驱动可替换降低了平台/打包锁定风险；API 形态已由 spike 验证，WAL、备份与性能等设备级差异须在 M1 真机测试中收敛，不能靠接口假设。
- Expo Go 不能作为发布产物或数据安全边界；正式签名、`allowBackup`、深链与 SQLite 行为必须在 EAS 构建的 APK 上验收。

## 6. D5：Expo + expo-sqlite + 共享 planner-core

### 6.1 客户端与发布

- v1 客户端采用 **Expo（React Native）+ TypeScript**，仅交付 Android。
- **Expo Go 仅用于开发调试**：扫码即可在真机预览，便于快速联调；它不是正式发布产物，也不得被当作数据安全边界、正式签名或发布配置的证明。
- 正式 Android 构建走 **EAS 云构建**（APK）；应用商店发布前必须用正式构建验证 `allowBackup=false`、权限、深链、SQLite 与导出/导入行为。
- 不采用裸 RN + op-sqlite。未来如更换驱动，只允许替换 `SqliteDriver` 适配器，不得改变业务服务或 API 语义。

### 6.2 SQLite

- `expo-sqlite@58.0.18` 已由 spike 验证提供 `openDatabaseSync`、`execSync`、`prepareSync`、`executeSync/getAllSync/getFirstSync`、`withTransactionSync`，可适配现有同步 `SqliteDriver`。
- `openDatabaseSync` 在应用启动时打开单个数据库连接；PRAGMA、迁移和简单批处理使用 `execSync`；预编译语句使用 `prepareSync`；事务使用 `withTransactionSync`。
- 同步 API 会占用 JS 线程；查询必须走索引并限制结果集，禁止在 UI 线程做长扫描。性能门槛仍按 `backend-architecture.md` 的目标在 M1 实测。
- `SqliteDriver` 端口保留。业务服务、Repositories 与 planner 不得 import `expo-sqlite`；驱动细节只存在于 adapter。

### 6.3 planner-core 共享

- 排期算法唯一实现为共享 TypeScript 包 **`planner-core/`**，纯函数、无 IO、无当前时间依赖。
- M0 CLI **`planner/`** 只是薄包装：负责参数解析、fixture 读取和结果输出；backend 与 Expo 运行时都 import 同一 `planner-core`。
- 禁止在 backend、CLI 或前端复制或重写排期算法；任何算法变更只改 `planner-core`，并同时跑同一套 planner-core 算法测试 I1–I14 与黄金用例；I15–I16 的 backend/history 集成测试也要随全量回归执行。

### 6.4 后果

- Expo 提供 Expo Go 扫码调试和 EAS 云构建，降低环境搭建与出包成本；代价是 SDK/原生模块需跟随 Expo 版本，升级要单独回归。
- Expo Go 的能力与正式构建存在差异，涉及 `allowBackup`、签名、权限和原生模块的验收必须在 EAS APK 上做。
- expo-sqlite 同步 API 简化了现有同步端口适配，但长查询会阻塞 JS；必须用索引、分页和事务控制。
- `planner-core` 共享消除了三处算法漂移风险；代价是包边界必须严格，CLI 不得夹带私有实现。

## 7. D6：显式加餐与移动（调整日期）

### 7.1 共同边界

- 加餐与移动（调整日期）都属于 **`daily_episodes` 执行层的显式例外**，只有 active `daily_episodes` 计划可用；其他模式或没有 active 计划返回 `UNSUPPORTED_MODE`/`INVALID_TASK_STATE`。
- 常规排期只由用户主动操作改变。任何警告、超载提示、历史变化、`plan_stale` 或全局阈值都不得自动触发加餐、移动、`defer` 或重排。
- 唯一例外是逾期任务的自动顺延 `backend.tasks.catchUpOverdue()`：只在 App 启动（`catchUpAndReadWorkspace` 先 catch-up）、进入“学习”页且跨日、App 从后台回前台且跨日、手动“刷新今日任务”、`complete`/`defer` 成功后 best-effort 调用，以及移动内部 `previewMove` 返回 `CATCH_UP_REQUIRED` 后执行一次显式恢复（不自动重试）。`backend.day.get()`、`courses.list/get()` 等普通读取以及 App 的 `readWorkspace`/`refreshWorkspace` 都不做任何写入，也不隐式 catch-up；恢复隐藏课程等普通刷新不触发。catch-up 结果含 `skippedPlans`：同一计划同集有多个可顺延 pending 时按 `DUPLICATE_PENDING_EPISODE` 跳过该计划并继续其他计划；休息日或 `skipDates` 覆盖全部可用日期时按 `INVALID_PLAN_CONFIG` 跳过；Today 页顶部只显示课程名提示，不展示内部 ID。
- catch-up 版本规则：实际改期（至少一个任务 `scheduled_date` 变化）时，每个受影响课程 `courses.version` 恰好 `+1` 一次；仅重铺但日期无变化时课程版本不变，也不更新 `courses.updated_at`。任务方面仍重铺所有可顺延 pending 并 `task.version+1`，但只有日期实际变化的任务写 `auto_defer` 事件（阶段性刻意不对称）。
- 加餐采用“**预览 → 用户确认 → apply**”；移动采用一次“移到这里”动作，前端内部调用 `previewMove` → `apply`，不展示独立预览或确认层。两者都不是即时改库。内部预览 `changeId` 只可消费一次，有效期 10 分钟，跨上海日期或输入快照变化即失效；apply 还必须携带 `preview.courseVersion`（不是页面 props 的 `course.version`）。preview 后发生 catch-up 等任务快照变化返回 `PREVIEW_EXPIRED`，课程版本显式变化返回 `VERSION_CONFLICT`，不得静默重试。
- 两者都不新建 PlanVersion、不修改 `plans` 行、不修改 `dailyEpisodes` 基准、不写完成/跳过历史。apply 只重铺 active 计划的 `pending` 任务的 `scheduled_date`；只有日期实际变化的任务递增 `version`/`updated_at` 并写事件。`changedTaskIds` 为空时 apply 成功但零写入，课程版本保持不变。
- 正常执行加餐/移动时，`done`、`skipped`、`superseded` 任务整行冻结；加餐/移动不得删除、改写或回滚它们。D7 删除 task 历史是独立路径：只有关联任务当前仍为 `done` 时才恢复 pending，否则只删历史、任务保持原状态；之后重新预览/apply 才可能重新排入队列。`done` 集仍占用当日额度并参与超集数统计，`skipped` 不占额度但参与日视图/超载展示。
- 目标日允许超过 `dailyEpisodes`。这是用户显式选择的例外，只产生非阻断的 `DAILY_EPISODE_OVERLOAD`，不得因此拒绝 apply，也不得自动移走其他任务。

### 7.2 加餐（extra）

- `count` 必须是 `1..50` 的整数；pending 任务少于 `count` 时返回 `VALIDATION_FAILED`，`details.reason="INSUFFICIENT_PENDING"`，零写入。
- 加餐日期固定为**上海今天**。若今天不是工作日或属于 `skipDates`，实际容量叠加在**今天或之后的第一个工作日**；响应同时返回 `targetDate`（仍为今天）与 `firstWorkday`（实际落点），并带 `EXTRA_TARGET_MOVED_TO_WORKDAY`。`days[]` 可包含一个空的今天条目，前端必须用 `firstWorkday` 解释实际任务落点。
- 一次性容量只叠加在首个工作日：`首日容量 = max(0, dailyEpisodes - 该日已完成集数) + count`；其后所有工作日恢复 `max(0, dailyEpisodes - 该日已完成集数)` 的基准容量。加餐不会把多出来的容量顺延到第二天。
- 加餐会把该课程 active 计划的全部 pending 任务从首个工作日开始重新铺开，原有日期不保留；这用于把用户主动增加的今日/首日容量优先消化完，再按基准继续。finishDate 可能提前或推后，以预览为准。
- 加餐 apply 同样以日期实际变化计 `changedTaskIds`/`affectedTaskCount`；日期未变的 pending 不更新 `version`/`updated_at`、不写事件；若 `changedTaskIds` 为空，apply 成功但零写入、课程版本不变。
- 加餐不改变 `defer`/`skip`/重排的语义，也不替代重新排期；它只调整现有 pending 的日期。

### 7.3 移动（调整日期，move）

- 当前 App 的 UI 为：长按 `pending` 任务卡约 350ms 进入选中态，再点目标日期卡的“移到这里”直接执行；点按卡片不会移动，选择横幅可取消。成功后显示成功提示。没有手势移动、滑动框、移动预览层或二次确认。
- 一次“移到这里”动作内部依次调用 `previewMove(taskId,targetDate)` 与 `apply(preview.changeId, preview.courseVersion)`；这是后端校验与原子写入机制，不是用户确认步骤。
- 只允许移动当前 active `daily_episodes` 计划中的 `pending` 任务。目标日期必须不早于上海今天、不是 `restWeekdays`、不是 `skipDates`，且不能等于任务当前日期；分别返回 `MOVE_TO_PAST`、`MOVE_TO_NON_WORKDAY`、`NO_CHANGE`（均为 `VALIDATION_FAILED` 的 `details.reason`）。
- 内部预览前若当前课程存在可顺延逾期 pending（`scheduled_date < 上海今天`，且所属 Episode `available=1`、`duration_sec>0`、`excluded_from_plan=0`、`task.start_sec < episodes.duration_sec`），`previewMove` 零写库返回 `VALIDATION_FAILED`，`details.reason="CATCH_UP_REQUIRED"`。前端收到后只自动执行一次 catch-up、刷新工作台，并提示用户重新长按选中并选择新日期；不得自动无限重试。blocked pending 不触发该 guard，也不被 move/extra 重排。
- 目标日期早于源日期时，目标日及其后的 pending 会向前填充，源日及后续日期按基准重排；目标日期晚于源日期时，目标日之前保持不动，源日不自动从目标日回填，若源日剩余任务低于容量且 `sourceDate >= 上海今天` 则返回 `SOURCE_DAY_UNDERFILLED`；逾期任务后移不产生过去的源日警告。
- 目标日桶由“目标日原有 pending（保持队列相对顺序）+ 被移动任务（追加到桶尾）”组成，允许超过 `dailyEpisodes`；目标日之后的任务从目标日后的第一个工作日开始按基准容量重铺。目标日超集数只产生警告，不阻断。
- 移动不拆分、不合并、不级联同集其他段。若用户把同一集的不同 pending 段分别移到不同日期，系统保留用户结果，不自动合并，也不把拆集本身当作超载；只有目标日不同 `episodeId` 数超过基准时才告警。
- 预览与 apply 的 `changedTaskIds` 表示**日期实际变化的任务**，`affectedTaskCount` 是实际改期任务数。日期未变的 pending 不更新 `version`/`updated_at`、不写事件；若 `changedTaskIds` 为空，apply 成功但零写入、课程版本不变（返回当前版本）。`days`/`finishDate`/`warnings` 仍基于全量队列。前端不得只按日期 diff 自行更新页面。

### 7.4 与其他动作的区别

| 动作 | 是否新建 PlanVersion | 是否改 `dailyEpisodes` | 是否移动其他 pending | 典型语义 |
|---|---|---|---|---|
| 加餐 `extra` | 否 | 否 | 是，首日一次性加容量后整体重铺 | 今天/下一工作日多学几集 |
| 移动 `move`（调整日期） | 否 | 否 | 是，目标日桶 + 后续 pending 重铺 | 把某任务改到另一个工作日 |
| `defer` | 否 | 否 | 是，目标集排到队尾，其他 pending 前移 | 今天先不看这一集 |
| 重新排期 | 是 | 可改 | 是，接管全部可排 pending | 改计划参数或整体重排 |
| 终态 `skip` | 否 | 否 | 否（只改目标任务状态） | 决定不看该区间 |

### 7.5 后果

- 用户可以在不改变每日基准的情况下主动“今天多学一点”或把任务挪到更合适的工作日；系统不会把这种例外固化为新的默认值。
- 加餐/移动可能造成当日超集数或源日欠载；这些是用户显式操作的可见后果，后端必须返回 warning，且不得据此阻断或自动“修复”。
- 内部预览结果与 apply 结果必须一致；若用户在加餐预览后完成了任务、改了计划或移动了任务，旧 `changeId` 必须失效并要求重新预览。

## 8. D7：可编辑历史与整集已看基线

### 8.1 历史记录来源（内部）

- 历史记录统一保存在 `watch_records`，来源只有两种：`task`（任务完成自动生成）与 `manual`（用户手动补记）。
- 完成任务时在同一事务内写一条 `source="task"` 的记录，`taskId` 指向任务，区间复制任务的实际 `[startSec,endSec)`；同一任务重复完成是幂等 no-op，不覆盖已有记录。`defer`/`skip` 不写历史。
- 手动补记只支持**整集已看**：区间固定为 `[0,durationSec)`，`taskId=null`。不可用或零时长的集不能补记；观看日期最早 `2000-01-01`，最晚上海今天。
- 同课程同集已有覆盖整集的记录时，补记是幂等 no-op，返回已有记录（即使它是 `task` 记录），不新增行、不修改日期、不递增课程版本。
- `source` 只用于内部任务回滚和整集基线判定，不作为 UI 分类。学习日历对所有记录统一展示课程、集、区间和日期，不显示来源，也不因来源隐藏删除入口。
- `durationSec` 是记录区间长度，不是“精确专注时长”；任务记录可能只是整集的一段，手动记录才是整集。界面不得把二者合并宣称用户实际专注了该时长。

### 8.2 展示、改期与删除

- 历史按上海日历日期分组查询，单次范围最多 62 天；无记录的日期也返回空日条目。软删除课程默认不出现在历史列表。
- 每条记录都可修改 `watchedOn`，包括 `task` 与 `manual`。改期只更新历史行的 `watchedOn`、`version`、`updated_at`，**不**修改 `tasks`、不递增课程版本、不改变 `plan_stale`；因此任务完成记录的历史日期可以与其任务日期不同。
- 所有来源的记录都可删除，并使用统一二次确认。删除始终在单个原子事务内删除 `watch_records` 行、递增课程版本，并在存在 active 计划时置 `plan_stale=1`；不自动重排。若记录关联 `task`，再按任务当前状态分支：任务仍为 `done`（含已归档计划）时恢复 `pending`，清空 `skip_reason`、`completed_at`、`completed_by`、`completed_position_sec`，`version + 1`，`updated_at=now`，返回 `taskRestored=true`；任务为 `pending`/`skipped`/`superseded` 时只删除历史，任务不变，返回 `false`；关联任务不存在时仍删除历史成功，返回 `false`。manual 记录不改变任务，返回 `false`。
- 关联任务缺失时仍可删除历史。历史记录本身不存在或版本冲突时，删除失败且零写入。具体错误见 [API 契约](api-contract.md) §3.8。
- 新增 manual 记录和删除任一记录都会递增课程版本；但不会自动修改计划，用户需要回到计划页重新预览/应用后才会改变排期。

### 8.3 整集已看基线

- 只有 `source="manual"`、`startSec=0`、`endSec` 精确等于该集**当前** `durationSec` 的记录，才在生成/重排计划时派生为 `watchedCompletely=true`。
- `task` 记录不参与整集基线判断：任务可能只覆盖整集的一段，不能因为完成一个任务就假定整集已看。`episode_progress.positionSec` 也不参与；位置不等于完成。
- 对可用、非零时长、未排除且 `watchedCompletely=true` 的集，规划器不生成任何新任务；该集原有 pending 会被 superseded，且不要求生成替代映射，因为它已被用户声明的整集基线覆盖。`done`/`skipped` 历史行仍保留。
- 若该集后来变为不可用、零时长或被排除，仍按 blocked/不可排规则处理，不因历史基线强行标记完成。
- 新增/删除整集补记不会自动归档或重写 active plan；它只把课程标为 `plan_stale`。用户重新预览/应用后，已看集才会被跳过；删除补记后，该集可在下一次重排重新进入计划。
- 删除 task 记录本身不删除整集基线；只有任务当前仍为 `done` 时才恢复 pending，否则只删除历史。由于 task 记录从不作为基线，之后重新预览/apply 只能按当前任务状态重新评估该集，不能因为曾经存在 task 历史而继续跳过，也不能保证任务未恢复时该集一定重新进入计划。
- 整集已看基线是课程事实，不应默认计入 App 内“完成任务”完成率或连续天数；v1 可独立展示“已看基线”，是否纳入统计仍按需求待办另行确定。

### 8.4 数据边界

- v1 不读取、不导入、不同步 B 站个人观看历史，不要求登录或 Cookie；所有基线必须由用户在本机手动补记。
- 历史记录属于个人数据，与课程标题、任务一样受明文本地数据库与明文备份边界约束；导出/诊断必须按个人数据处理。

### 8.5 后果

- 用户可以在 App 外看过整集后先补记，再生成/重排计划，避免从第 1 集或第 0 秒重复安排；代价是必须手动维护，且整集基线可能与 App 内完成率不一致，v1 选择分开表达。
- 删除 task 记录可用于修正误触“看完了”：仅当任务当前仍为 `done` 时恢复 pending 并清空完成字段，随后重新预览/apply 才会重新排期；若任务已为 pending（例如未来 reopen 已执行）或其他非 done 状态，则只删历史并返回 false。删除 manual 补记则用于撤回“整集已看”声明，使该集可在重排时恢复。
- 修改历史日期只影响“何时看过”的展示，不改变任务排期；新增 manual 或删除任一记录会触发课程版本与可能的 `plan_stale`，真正改变排期仍需用户重新预览/应用。
- 部分观看位置、跨课程共享进度和“整集已看基线是否计入完成率/连续天数”仍不在 v1 已确认范围内；观看用时按 D8 独立计算，不得用 `positionSec` 或任务完成记录自动升级为整集基线。

## 9. D8：本地观看用时统计

### 9.1 数据来源与范围

- 统计只读本地 `watch_records`，不读取任务计划分钟、`episode_progress.position_sec`、B 站个人观看历史或远端数据。
- 每条记录表示 `[start_sec,end_sec)`，先裁剪到所属 `episodes.duration_sec`；空区间、零时长或越界后无有效长度的记录不计。
- 只统计 `courses.deleted_at IS NULL` 的课程；软删除课程及其记录完全排除。可见但无记录的课程保留并返回 0。
- 统计是只读操作，不改变数据库，不需要 `expectedVersion` 或幂等键。

### 9.2 聚合规则

- 同一 `(courseId,episodeId)` 的观看区间必须做并集；重叠的 `task`/`manual` 记录或重复记录只计一次，不得逐条相加。
- 分别计算全部历史、本周、本月三个范围；先按 `watched_on` 过滤，再对各自范围做区间并集，不能把总累计简单切段。
- 本周固定为上海时区周一至周日，本月为上海时区自然月；日期边界由后端提供，前端不得自行重算。
- 所有结果以整数秒返回；界面只做格式化展示。

### 9.3 展示与边界

- “统计”页展示全部课程累计、本周、本月，以及每门可见课程的累计、本周、本月。
- 该数字是“观看记录覆盖时长”，不是精确专注时长；不得据此推断用户实际专注、暂停或倍速行为。
- 完成率、连续完成天数、计划完成分钟属于另一组目标统计，不得与本地观看用时混用或互相替代。

## 10. v1 非目标

- iOS/iPadOS 客户端、iOS Keychain、iOS 卸载重装或换机恢复。
- 登录、账号体系、Cookie/凭据保存、私有收藏夹自动导入。
- SQLCipher、整库加密、加密备份或密钥托管。
- Android 自动备份、云同步、跨设备恢复。
- 每日集数与每日分钟双硬约束。
- 跨课程硬上限、跨课程自动重排、跨课程负载均衡。
- 独立 HTTP 后端、强制本地端口/Token 鉴权、独立服务部署。
- 视频下载、离线缓存、转码、代理播放。
- 裸 React Native + op-sqlite 组合（v1 不采用；仅保留未来驱动替换能力）。
- 自动加餐、自动移动、因超载/全局警告自动调整排期，或把加餐容量固化为新的每日基准。
- 读取或自动导入 B 站个人观看历史；把 `positionSec` 自动升级为完成或整集基线。
- 部分观看位置基线、跨课程共享基线，以及把整集已看基线默认计入 App 内完成率/连续天数。

## 11. M1 实施边界

M1 必须交付：

- D1：`daily_episodes` 参数校验（`dailyMinutes=null`）、整集装载且不拆集、满 N 集停止、当天已 `done` 集按 `scheduled_date` 去重占用当日额度（`skipped` 不占）、`LONG_EPISODE`、日期查询的 `DAILY_EPISODE_OVERLOAD` 派生；正常生成不超集数。
- D2：分钟模式的精确秒预算；`DAILY_OVERLOAD` 按 `(courseId, planId)` 分组；`globalDailyMinutesWarning` 设置（默认 480、60..1440、`null` 关闭）；`GET /day` 的本地与全局警告；`GET /calendar` 的 `globalOverloaded`。move 相关响应已接入；`api-contract.md` Draft v0.22 已覆盖该边界，待评审通过后再冻结。
- D3：仅 Android 构建；无登录/Cookie；不接 SQLCipher；`allowBackup=false`；不做自动备份、iOS 或换机恢复。显式明文导出/导入及导出前提示在 M2 随数据链路交付；M1 前完成契约与平台配置评审，当前 API 仍为 Draft v0.22，评审通过后才冻结。
- D4/D5：Expo（RN + TS）同进程骨架；前端直接 import 后端 service；不启动 HTTP 服务、不做本地鉴权；SQLite 访问经 `SqliteDriver` 端口，适配 expo-sqlite 同步 API；`planner-core` 作为唯一排期实现被 CLI、后端与 Expo 共用。
- D5 发布链路：Expo Go 用于扫码调试；M1 至少产出可安装的 EAS 云构建 APK，并在正式构建上复核 `allowBackup=false`、深链和 SQLite 行为。Expo Go 不作验收交付物。
- D6：active `daily_episodes` 的加餐预览/apply 与移动内部 `previewMove`/`apply`、`changeId` + 课程版本并发校验、`done`/`skipped`/`superseded` 冻结；D7 历史删除仅在任务仍 done 时恢复 pending，目标日超基准与源日欠载 warning；前后端共享同一 `planner-core` 排期结果，不得在前端另算日期。
- D7：schema v2 `watch_records`、历史月度查询/改期/删除/整集补记、`watchedCompletely` 整集基线跳过、删除后 `plan_stale` 提示及 §8 的关联任务恢复条件。部分观看位置不计入整集基线。
- D8：只读 `backend.stats.get()`；按可见课程 `watch_records` 的区间并集输出全部、本周、本月及分课程用时；本周为周一至周日，本月为自然月；隐藏课程排除；不混入计划分钟、`positionSec` 或 B 站个人历史。

M1 不实现：

- 跨课程调度、全局自动调整、任何以全局警告为由的阻断。
- 自动备份、整库加密、登录、iOS。
- 以分钟作为 `daily_episodes` 的第二硬约束。
- 独立后端进程或 HTTP 必选链路。
- 裸 RN + op-sqlite 或第二套排期实现。
- 自动加餐/自动移动、B 站观看历史自动导入、部分位置基线或跨课程共享基线。
- 完成率、连续完成天数、待完成分钟等目标统计；当前只交付 D8 的观看用时。

## 12. 变更控制

- D1–D8 已确认，不再列入各文档的“待决策”。
- 任何改变主约束、超载判定、全局阈值语义、平台范围、加密或备份策略、客户端栈（Expo）、SQLite 驱动（expo-sqlite）、`planner-core` 共享边界、同进程边界、加餐/移动例外、整集已看基线口径或观看用时统计口径的提案，都必须先更新本文件并升版本，再同步 `schedule-spec.md`、`api-contract.md`、`backend-architecture.md`、`frontend-handoff.md` 与 `compliance.md`。
- 不得用实现细节倒推产品语义；文档冲突时，先修正文档，再实现。

## 13. 配套版本

| 文档 | 版本 |
|---|---|
| `product-decisions.md` | v1.6 |
| `schedule-spec.md` | v0.13 |
| `api-contract.md` | Draft v0.22 |
| `backend-architecture.md` | v0.11 |
| `frontend-handoff.md` | v0.12 |
| `compliance.md` | v0.6 |
| [产品需求文档](prd-v0.5.0.md) | 规划稿 1.0，目标版本 v0.2.3 至 v0.5.0 |
| `requirements-backlog.md` | v0.5 |

未进入正式决策的新需求及实现前的取舍记录在[开发清单](requirements-backlog.md)。PRD 中的待决策项按 §12 处理。观看用时口径已由 D8 固定。
