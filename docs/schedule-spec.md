# 排期与重排规约

版本 v0.13 · 2026-12-02 · 状态：评审候选（新增 D8 本地观看用时统计；D1–D7 结论不变）

本文件是 v1 后端的规范性文档，优先级高于架构概览。产品边界以 `product-decisions.md` v1.6 为准；`backend-architecture.md` v0.11 描述结构，`api-contract.md` Draft v0.22 描述接口。若排期表述与已确认产品决策冲突，以 `product-decisions.md` 为准并回改本文件。

## v0.4.0 实施约定

完成率与连续天数按 §13.2 计算。预测使用 PRD C5 的上海学习日、近七天速度和今日剩余额度，截止日优先，否则比较当前计划结束日。

## v0.3.0 实施约定

批量已看可以有真实日期或无日期。后者在 episode_baselines 中按 episode_id 和 duration_sec 匹配，仅向规划输入提供 watchedCompletely，沿用 D7 的不可排优先规则。撤回和应用都需用户确认，不自动改写计划。

## 0. 一句话结论

课程与集是事实，计划版本是不可变设计，任务（task）是唯一执行权威。常规排期动作不改变 `done`/`skipped` 任务；当前已交付 App 对误触“看完了”的修正路径是删除关联 task 历史记录：仅当关联任务当前仍为 `done` 时恢复 `pending` 并清空完成字段，否则只删除历史记录；未来 `reopen` 是独立契约，当前未由 backend/UI 实现。已完成集按 `scheduled_date` 占用当日 `dailyEpisodes` 额度，跳过不占。未完成的 pending 任务（包括过去日期）在重排时可被新计划接管。位置只表示续播点，不表示完成。整集已看只由用户手动补记的完整区间确认，重排时跳过；任务完成记录本身不等于整集基线。系统不保存 `plan_segments` 表，预览是临时对象。加餐与移动（调整日期）是 active `daily_episodes` 的显式日期例外，不改变每日基准；加餐由用户预览并确认后 apply，移动由用户长按选中并点“移到这里”直接触发，后端内部执行 `previewMove` + `apply` 完成校验与原子写入。

## 1. 术语

- **Course**：一门课，例如“计算机网络”。
- **Episode**：课程中的一集。`episodeId` 是不透明 UUID；`videoKey` 是课程内的稳定业务键：
  - 普通视频：`"{bvid}:{page}"`，例如 `BV1xx411c7mD:1`
  - 手动课程：`"manual:{uuid}"`
  - `UNIQUE(course_id, video_key)`。同一视频进入两门课时，是两条 Episode 行，进度独立。
- **PlanVersion**：一次计划生成的结果，保存参数与生成时间，不可变。同一课程版本号单调递增。
- **Task**：某一天要观看的一个左闭右开区间 `[startSec, endSec)`，属于某个 PlanVersion。
- **PlannedDate**：计划生成时分配的日期，写入后不可变。
- **ScheduledDate**：当前实际执行日期。加餐、移动（调整日期）、`defer` 和自动顺延 `catchUpOverdue` 都会修改它；它们都会重铺 active plan 的 pending 队列日期，但语义不同。
- **PositionSec**：某集“续播位置”，单调递增，仅用于回到 B 站续播，不代表完成。
- **Extra（加餐）**：用户显式给今天/下一工作日增加一次性 pending 容量的日期动作，不改变 `dailyEpisodes` 基准。
- **Move（调整日期）**：用户长按 pending 任务卡片约 350ms 选中它，再在目标日期卡上点“移到这里”，直接 apply 把一个 pending 任务移到另一个工作日，并重铺目标日之后的 pending；不是终端 `skip`、`defer` 或重新排期。点按卡片不会触发移动；App 0.2.2 不提供手势移动、滑动框或移动确认层，`move` 后端契约本身不变。
- **WatchRecord（历史记录）**：`watch_records` 中的一条观看记录，来源为 `task`（完成任务自动写入）或 `manual`（用户手动整集补记）。
- **Workday**：从开始日期起，排除每周休息日与 `skipDates` 后的日期。
- **Overdue**：任务日期晚于截止日期，只出现在不可行预览中。
- **Superseded**：旧计划中的 pending 任务被新计划替代后的终态，保留审计，不进入日历与分母。

## 2. 数据权威模型

| 数据类别 | 载体 | 谁可以写 | 说明 |
|---|---|---|---|
| 事实 | `courses`、`episodes` | 导入、刷新 | 刷新只更新事实与 `plan_stale`，不写任务 |
| 设计 | `plans`、`tasks.planned_date/start_sec/end_sec` | 计划生成 | 不可变；新计划生成新行 |
| 执行 | `tasks.scheduled_date/status/completed_*`、`episode_progress.position_sec` | 用户操作 | 唯一执行权威 |
| 历史 | `watch_records` | 完成任务、手动补记、改期、删除任一记录 | 任务完成记录与手动整集补记；改期不改任务；删除 task 记录仅在关联任务仍为 `done` 时恢复完成状态 |

关键决定：

1. 不建 `plan_segments` 表。计划预览是临时对象；保存时直接物化为 `tasks`。
2. `tasks` 不保存实时 `position_sec`。实时位置只在 `episode_progress` 中维护，任务只保留完成时的审计快照 `completed_position_sec`。
3. 只有“保存计划”和“重新排期”会生成新 PlanVersion 与新 Task；刷新不生成计划、不修改任务。
4. 旧 pending 任务通过 `task_supersessions(old_task_id, new_task_id, reason)` 与新任务建立**旧一对多新**的替代关系；一个新任务只能有一个旧任务来源。
5. 同一视频在不同课程中是不同 Episode，进度不共享；跨课程共享续播推迟到后续版本。
6. 位置不等于完成。若用户希望把已看部分计入进度，必须在重排时显式选择 `split_at_position`，由服务端生成 `done` 前缀。
7. 完成任务时自动写一条 `source=task` 的 `watch_records`，用于历史展示与完成修正；它不自动成为整集已看基线。只有用户手动补记的整集记录（`source=manual`、`start_sec=0`、`end_sec=duration_sec`）才在重排时标记 `watchedCompletely`。删除 task 记录始终删除历史并递增课程版本；仅当关联任务当前仍为 `done` 时，在同一事务恢复任务为 pending、清空完成字段并递增任务版本；删除 manual 记录只移除基线声明，同样递增课程版本。`episode_progress.position_sec` 永远不升级为基线或完成状态。

### 2.1 v1 产品边界

1. **每个课程独立排期。** `dailyMinutes`、`dailyEpisodes` 都是单课程参数；v1 不做跨课程硬上限，也不做跨课程整体重排。`globalDailyMinutesWarning` 是全库合计的软提示（默认 480 分钟，`null` 关闭），由后端按 §12.2 计算，不能据此拒绝预览、保存、move 或重排，也不能据此自动改动其他课程。
2. **排期模式三选一。** 每个 Plan 只能有一个主约束：
   - `daily_minutes`：每日视频秒预算是硬约束，planner 生成时不得超过，不设每日集数上限；
   - `daily_episodes`：每天 N 个整集是硬约束，`dailyMinutes` 必须为 `null`；planner 不拆集，满 N 集后不再装集。某日期已 `done` 的集按 `scheduled_date` 归属该日、按 `episode_id` 去重后占用当日名额；`skipped`/`superseded` 不占用；当天完成记录保留。时间仅展示/提示，不参与装箱，也不产生分钟型 `DAILY_OVERLOAD`。用户显式加餐/移动见 §6.4、§6.6，目标日可超基准但不改变本参数；
   - `deadline`：按截止日期倒排，服务端归约为每课程每日分钟预算。
3. **v1 不支持“每日集数 + 每日分钟”双硬约束。** 若后续要支持，必须先定义主约束、超限时停在哪一侧，以及超长集例外；不能留给实现阶段猜。
4. **硬预算约束生成，不追溯改写历史。** 分钟模式的每课程每日秒预算在 planner 生成时必须满足；`move`、加餐或历史 `blocked` 任务可使某日实际值超过预算，此时产生对应的本地警告（分钟型 `DAILY_OVERLOAD`、集数型 `DAILY_EPISODE_OVERLOAD`），并按 §12.2 可能产生 `GLOBAL_DAILY_OVERLOAD`；均不撤销操作、不阻断、不自动重排其他日期或课程。
5. **分钟超载用精确秒判定。** `DAILY_OVERLOAD` 只出现在 `daily_minutes` / `deadline`，按 `(courseId, planId)` 分组，以任务区间秒数之和与 `budgetSec` 比较；逐任务 `ceil` 得到的 `plannedMinutes` 只作展示，禁止相加后判定超载。全局软警告则按用户设置的分钟阈值与全库 `plannedMinutes` 快照合计比较。
6. **加餐/移动是显式日期例外。** 仅 active `daily_episodes` 可用；加餐 `1..50` 集只在今天或下一工作日叠加一次性容量，不修改 `dailyEpisodes`；移动只调整 pending 任务日期，目标日桶允许超过基准，目标日之后的 pending 按基准重铺。加餐须用户预览并确认后 apply；移动在用户长按选中并点目标日期后直接执行，前端内部依次调用 `previewMove`→`apply`。两者都校验 `changeId`/课程版本并原子写入，且不新建 PlanVersion、不改写 done/skipped/superseded。
7. **历史与基线分开。** `watch_records` 的 `task` 记录不作为整集基线；整集基线只认 `manual` 且覆盖完整 `[0,duration)` 的记录。所有来源的记录均可删除；删除始终在同一事务删除记录、递增课程版本，并在存在 active plan 时置 `plan_stale=1`。若关联任务当前仍为 `done`（含已归档计划），同事务恢复为 `pending` 并清空完成字段；若关联任务为 `pending`/`skipped`/`superseded`、不存在，或记录为 `manual`，则任务不变并返回 `taskRestored=false`。删除不自动重排；用户重新预览/apply 后才按当前任务状态重新评估该集。部分位置基线不在本规约范围内。

## 3. 不变量

- **I1 区间合法**：`0 <= start_sec < end_sec`。`end_sec <= episode.duration_sec` 在生成时必须满足；时长后来变小时，只有 `start_sec >= duration_sec` 才派生 `blockedReason=DURATION_CHANGED`，部分越界不标 blocked，等待裁剪/重排。
- **I2 不重叠**：同一课程、同一集、同一 PlanVersion 内，非 superseded 任务的视频区间两两不重叠。
- **I3 生成时覆盖**：计划生成或重排成功后，对每门课中 `available=1、duration>0、excluded_from_plan=0` 且 `watchedCompletely!=true` 的集，所有**未被 blocked 的**非 superseded 任务（含历史 done/skipped 与可排 pending）区间裁剪到 `[0, duration)` 后的并集等于 `[0, duration)`；生成时不重叠、无空洞。不可用、零时长、被排除的集、blocked pending，以及用户已声明整集看过的集，不在覆盖作用域内。
- **I4 每日预算**：时长模式下，每天 planner 新生成的 pending 任务视频秒数之和不超过 `floor(dailyMinutes * 60 * speedMilli / noteMilli)`，无例外；`split_at_position` 生成的 done 前缀沿用旧日期，不占新一天预算。该不变量只约束 planner 生成；历史 blocked（以及未来若启用的任务级移动）造成的日期实际值超预算只产生 `DAILY_OVERLOAD`，不回写或阻断生成规则之外的历史。当前 v1 的 schedule 移动/加餐仅支持 `daily_episodes`，不支持分钟模式。
- **I4b 集数额度**：`daily_episodes` 模式下，任一日期 planner 新生成的 pending 集数不超过 `max(0, dailyEpisodes - 该日已 done 的不同 episodeId 数)`。`done` 集按 `scheduled_date` 归属日期，`skipped`/`superseded` 不占额度；该约束适用于首次计划、改计划重排和 `defer` 队列顺延。显式加餐可在首日把容量再叠加 `count`，显式移动的目标日桶不受该上限约束；两者只产生 `DAILY_EPISODE_OVERLOAD` 警告，不撤销操作，也不改变 `dailyEpisodes` 基准。
- **I5 休息日**：新计划不在休息日或 `skipDates` 生成新的 pending 任务；move 也不允许把任务移到这些日期，`defer` 重铺队列时同样跳过这些日期。`split_at_position` 生成的 done 前缀是历史审计行，可落在旧日期（包括休息日/skipDate），不受此限。
- **I6 开始日期**：新计划不在 `startDate` 之前生成 pending 任务。`split_at_position` 生成的 done 前缀是完成审计行，可位于过去，不受此限。
- **I7 冻结**：
  - 刷新不得修改任何 Task 行，只更新 Episode 与 Course 级标记。
  - 重排、`defer`、加餐或移动不得修改任何 `done` / `skipped` / `superseded` 任务字段。
  - 重排接管 pending（包括过去日期）时，只允许把旧任务状态改为 `superseded` 并写入映射，其余字段保持不变（`version` 自增除外）。
- 历史改期只修改 `watch_records.watched_on/version/updated_at`，不得修改 `tasks`；新增 manual 或删除记录不得自动修改计划。删除记录始终允许；仅当 `task_id` 非空、关联任务当前存在且为 `done` 时，才按 I16 在同一事务恢复任务为 `pending` 并清空完成字段；其他情况只删除历史记录。删除记录始终不得自动重排。
- **I8 替代完备**：每个被 superseded 的旧 pending 任务的调整后区间，必须被**映射到该旧任务**的一个或多个新任务区间恰好覆盖一次；新任务不得跨越不同 `originTaskId`（或 pending/unscheduled）的边界：
  - `replan_full`：该旧任务的完整可排区间可能被拆成多天；
  - `split_at_position`：该旧任务可能映射到一个 done 前缀 + 一个或多个 pending 后缀任务；若 `end <= position`，只映射到完整 pending，不生成跨任务的 done。
- **I9 确定性**：相同输入、时区、`today` 下，计划输出逐字段一致。
- **I10 尾段保留**：拆分产生的最后一个不足 60 秒的尾段必须保留。
- **I11 位置单调**：`episode_progress.position_sec` 只增不减。
- **I12 日期本地化**：日期以 `YYYY-MM-DD` 存储，按 `Asia/Shanghai` 解释，不做 UTC 隐式转换。
- **I13 守卫不静默**：生成循环耗尽仍未排完时必须抛 `PLAN_TOO_LONG`，绝不返回截断计划。
- **I14 可见性**：日期查询必须包含所有**非软删除课程**的非 superseded 任务；不能因为旧计划归档而让 done/skipped 或遗留 pending 消失。软删除课程的历史仍保留在库中，但默认不进入日历与统计。
- **I15 整集基线**：只有 `source='manual'`、`start_sec=0`、`end_sec` 精确等于当前 `episodes.duration_sec` 的 `watch_records` 才能派生 `watchedCompletely=true`。任务完成记录、部分位置、`episode_progress.position_sec` 均不得触发整集跳过。
- **I16 历史可编辑边界**：`watch_records` 的 `task` 与 `manual` 均可改 `watched_on`，也均可删除。改期不得改写任务区间、任务状态或计划版本。删除始终在同一事务删除记录、令 `courses.version + 1`，并在存在 active plan 时置 `plan_stale=1`；不自动改 plans。若 `task_id` 非空且关联任务当前存在且 `status='done'`（含已归档计划），同事务恢复 `done -> pending`，清空 `skip_reason`/`completed_at`/`completed_by`/`completed_position_sec`，任务 `version + 1`、`updated_at=now`，结果为 `taskRestored=true`。若关联任务当前为 `pending`/`skipped`/`superseded`、任务不存在，或记录为 `manual`，则只删除记录，不改任何任务，结果为 `taskRestored=false`。`INVALID_TASK_STATE` 不适用于 `removeRecord`；`removeRecord` 对任意 task 状态均可删除，关联任务非 `done` 返回 `taskRestored=false`。

## 4. 数值与时间

- 所有区间长度、位置、时长使用**整数秒**（64 位）。
- 倍速与笔记系数在 API 边界接收最多 3 位小数，入库转整数：
  - `speedMilli = round(speed * 1000)`，例如 `1.25 -> 1250`
  - `noteMilli = round(noteFactor * 1000)`，例如 `1.3 -> 1300`
- 每日视频秒预算：

```
budgetSec = floor(dailyMinutes * 60 * speedMilli / noteMilli)
```

- 任务预计学习分钟（仅展示）：

```
plannedMinutes = ceil((endSec - startSec) * noteMilli / (speedMilli * 60))
```

- `MIN_SEGMENT_SEC = 60`。当天剩余预算不足 60 秒时，不开启新分段；若剩余部分正好是某集结尾的尾段，允许小于 60 秒。
- 允许的最小每日分钟数：

```
minDailyMinutes = ceil(noteMilli / speedMilli)
```

  保证 `budgetSec >= 60`。倍速 0.5、笔记系数 3.0 时为 6 分钟。
- `dailyMinutes` 取值 `minDailyMinutes..1440`；`dailyEpisodes` 取值 `1..50`；`speed` 取值 `0.5..3.0`；`noteFactor` 取值 `1.0..3.0`。
- `LONG_EPISODE` 阈值由后端读取设置项 `longEpisodeMinutes`（默认 180），不依赖 `dailyMinutes`，因此集数模式也能判定。
- 时区固定 `Asia/Shanghai`；`dayStartHour` 预留，v1 不启用。

### 4.1 开始日期规则

- 新课程首次计划：`startDate >= today`，最多允许未来 365 天。
- 课程已有任务时：`startDate` 一律取今天；传入其他值只产生 `START_DATE_IGNORED` 警告，不改变生效值。
- 预览 `changeId` 绑定 `previewDate`（生成预览时的本地日期）。跨过午夜后 apply 返回 `PREVIEW_EXPIRED`，必须重新预览。

## 5. 计划生成

### 5.0 统一计划输入（初始计划与重排共用）

`buildPlanState(course, positionPolicy)` 是唯一的计划输入构造器，禁止在 preview、PUT、reschedule 中各自拼输入。它返回：

```
{
  segments: [{ episodeId, ordinal, startSec, endSec, originTaskId }],
  episodeRemainders: [{ episodeId, ordinal, segments: [...] }],
  splitDoneTasks: [{ oldTaskId, episodeId, startSec, endSec, plannedMinutes }],
  clippedTasks: [{ taskId, episodeId, oldEndSec, newEndSec }],
  blockedTasks: [{ taskId, episodeId, reason, startSec, endSec }]
}
```

构造规则：

1. 按 `ordinal` 遍历全部 Episode。
2. 对**可排集**（`available=1`、`duration_sec>0`、`excluded_from_plan=0`）且 `watchedCompletely=true`：
   - 该集已有 `done` / `skipped` 任务保留并进入 `keepTaskIds`；
   - 该集所有 active `pending` 任务进入 `supersedeTaskIds`，但不生成任何新 segment，也不要求 `task_supersessions` 映射；这表示用户已手动声明整集看过；
   - 该集不进入 `unscheduled`，`coverageOk` 直接放行；
   - 若该集同时不可排，先按第 4 条 blocked 规则处理，不执行本条跳过。
3. 对**可排集**且 `watchedCompletely!=true`：
   - `resolved` = 该集所有 `done` / `skipped` 任务区间裁剪到 `[0, duration)` 后的并集。
   - `pendingTasks` = 该集所有 `pending` 任务，逐个裁剪到 `[0, duration)`，保留各自 `task.id`；**禁止先取并集再拆分**。
   - 对每个 `pendingTask` 独立应用 `positionPolicy`：
     - `replan_full`：保留完整 `[start, end)`，`originTaskId = task.id`；
     - `split_at_position` 且 `position <= start`：保留完整 `[start, end)`，`originTaskId = task.id`；
     - `split_at_position` 且 `start < position < end`：生成一条 `splitDoneTasks`（`[start, position)`，`oldTaskId=task.id`），pending 后缀改为 `[position, end)`，`originTaskId = task.id`；
     - `split_at_position` 且 `end <= position`：保留完整 pending 区间，`originTaskId = task.id`，记录 `positionIssues.kind=FULLY_PASSED`，并返回 `PASSED_SEGMENTS_PENDING` 警告；不自动生成跨任务的 done 前缀。
   - 若 `position` 落在两个 pending 任务之间的空隙，不拆分任何任务；只对 `end <= position` 的任务记录 `FULLY_PASSED`。
   - `covered` = `resolved ∪ 调整后的所有 pending ∪ splitDoneTasks`。
   - `unscheduled` = `[0, duration)` 去掉 `covered` 后的空隙；空隙段的 `originTaskId=null`。
   - planner 输入 = 调整后的 pending（带 `originTaskId`）+ unscheduled；`done` / `skipped` **永不进入** planner。
   - 校验 `resolved`、调整后的 pending、splitDone 区间互不重叠；重叠返回 `UNRESOLVED_OVERLAP`。
4. 对**不可排集**（不可用、零时长、被排除）：
   - 其 pending 任务不进入 planner，也不 supersede；保留为 pending；
   - 记录到 `blockedTasks`，`reason` 为 `EPISODE_UNAVAILABLE`、`EPISODE_EXCLUDED` 或 `DURATION_CHANGED`；
   - 读取时派生 `blockedReason`；用户可显式 `complete` 或 `skip`，但在恢复该集前不会重新进入 planner。
5. 时长缩短但仍可排的集：
   - pending 区间裁剪到 `[0, new_duration)` 后继续参与重排；
   - 完全落在新时长之外（`start >= new_duration`）的任务进入 `blockedTasks`，原因 `DURATION_CHANGED`；
   - 仅部分越界（`start < new_duration < end`）**不是 blocked**：裁剪后参与重排，旧任务 supersede 时记录 `DURATION_CLIPPED`；
   - 若发生裁剪，返回 `TASK_CLIPPED_TO_DURATION` 警告，旧任务 supersede 时记录 `reason=DURATION_CLIPPED`。
6. 新增集、时长增加产生的尾部、以及任何没有任务覆盖的空隙，都通过 `unscheduled` 自动进入计划。这样刷新新增集不依赖“还有 pending”才能排期。`watchedCompletely=true` 的集不产生 `unscheduled`。
7. 所有段按 `ordinal`、`startSec` 排序；同一集内不得重叠。
8. `episodeRemainders` 由 `segments` 按 Episode 分组得到；集数模式以“集”为单位装箱，planner 生成时同一集的全部剩余段落在同一天；用户 move/加餐例外见 §5.3、§6.4、§6.6。

初始计划只是“没有任何任务”的特例：`resolved` 与 `pending` 为空，`unscheduled` 就是完整集，因此与重排共用同一构造器。

### 5.1 输入

- `segments` / `episodeRemainders`：由 §5.0 生成；planner 不再接收完整 episode 列表。`Episode.watchedCompletely=true` 的集不产生 segment，原有 pending 由 §5.0 标记为待 supersede。
- `completedByDate`（只读）：该课程所有 `done` 任务按 `scheduled_date` 分组的 `episodeId` 集合；只用于 `daily_episodes` 的当日容量扣减，不进入覆盖、拆分或区间计算。`skipped`、`superseded` 不进入该集合。
- 模式：
  - `daily_minutes`：每日视频秒预算。
  - `daily_episodes`：每日整集数量硬上限，不设分钟约束。
  - `deadline`：截止日期倒排，内部归约为 `daily_minutes`。
- 公共参数：`startDate`（按 §4.1 生效）、`restWeekdays`（1=周一 … 7=周日）、`skipDates`、`speed`、`noteFactor`。
- 必须至少存在一个工作日；否则 `NO_WORKDAYS`。
- 模式互斥规则见 §2.1；`daily_episodes` 的 `dailyMinutes` 必须为 `null`。

全局校验与错误优先级（同一请求只返回第一个）：

1. 请求结构/字段类型非法 → `VALIDATION_FAILED`；计划参数范围或模式互斥非法 → `INVALID_PLAN_PARAMS`；
2. 不支持的组合（集数模式携带 `deadline`）→ `UNSUPPORTED_PLAN_COMBINATION`；
3. 首次计划的过去 `startDate` → `START_DATE_IN_PAST`；已有任务时改为生效值今天 + `START_DATE_IGNORED` 警告；
4. 无工作日 → `NO_WORKDAYS`；
5. `deadline` 模式且截止日期早于生效开始日期 → `DEADLINE_IMPOSSIBLE`；
6. 统一输入构造后无任何可排内容 → `NO_PLANNABLE_SEGMENTS`；
7. 规划守卫耗尽 → `PLAN_TOO_LONG`；
8. 其余可生成但不可在截止日前完成 → 预览 `feasible=false` + `DEADLINE_INFEASIBLE` 警告；apply 未传 `acceptOverdue=true` 时才返回错误 `DEADLINE_INFEASIBLE`。

### 5.2 每日时长模式（可拆集）

```
function buildMinutePlan(segments, params):
    budget = floor(params.dailyMinutes * 60 * speedMilli / noteMilli)
    if budget < 60: reject INVALID_PLAN_PARAMS
    if segments.isEmpty(): reject NO_PLANNABLE_SEGMENTS

    cursor = 0
    offset = segments[0].startSec
    date = params.startDate
    days = []

    for guard in 1..3660:
        if isRestDay(date): date += 1 day; continue
        remaining = budget
        dayTasks = []

        while remaining > 0 and cursor < segments.length:
            seg = segments[cursor]
            segRemaining = seg.endSec - offset

            if remaining < 60 and dayTasks.isEmpty:
                break

            take = min(remaining, segRemaining)
            if take < 60 and segRemaining > take:
                break

            dayTasks.push({ episodeId: seg.episodeId, startSec: offset, endSec: offset + take, originTaskId: seg.originTaskId })
            offset += take
            remaining -= take

            if offset == seg.endSec:
                cursor += 1
                if cursor < segments.length: offset = segments[cursor].startSec

        if dayTasks.isEmpty:
            reject PLAN_CANNOT_PROGRESS

        days.push({ date, tasks: dayTasks })
        if cursor == segments.length: return days
        date += 1 day

    reject PLAN_TOO_LONG
```

补充：

- 严格按 `ordinal`、`startSec` 顺序推进，不跨集交错。
- 每个任务的区间不得超过当前 `segment` 的剩余范围，因此不会跨越 `originTaskId` 边界；同一天可以有多个相邻任务。
- 一天结束时最多只有一集未看完；允许一天内完整看完多集。
- 段之间允许存在空隙（例如中间某段已看）；planner 不会把已完成区间重新排入。
- 不做全局最优装箱，不引入优化器。
- 每天预算只向下取整一次；展示分钟不反推预算。
- 计划结束日期 = 最后一个有任务的日期。

### 5.3 每日集数模式（整集）

```
function buildEpisodePlan(remainders, params, completedByDate):
    if remainders.isEmpty(): reject NO_PLANNABLE_SEGMENTS
    cursor = 0
    date = params.startDate
    days = []

    for guard in 1..3660:
        if isRestDay(date): date += 1 day; continue
        if cursor >= remainders.length: return days

        completedEpisodes = |completedByDate[date]|
        capacity = max(0, params.dailyEpisodes - completedEpisodes)
        if capacity == 0: date += 1 day; continue

        count = min(capacity, remainders.length - cursor)
        batch = remainders[cursor..cursor + count)
        tasks = flatten(batch.map(r => r.segments))
        days.push({ date, tasks })
        cursor += count
        date += 1 day
        if cursor >= remainders.length: return days

    reject PLAN_TOO_LONG
```

- 每天最多装 `dailyEpisodes` 个“仍有剩余内容的集”；某日期已 `done` 的集按 `scheduled_date` 归属该日、按 `episode_id` 去重后占用当日名额，`skipped`/`superseded` 不占用。planner 只为剩余名额生成新 pending，因此 3 集/天完成 1 集后改为 2 集/天时，当天只再排 1 集，当天共 2 集（1 done + 1 pending），不会出现 1 done + 2 pending = 3 集。
- 当天完成记录保留在原 `scheduled_date`，不删除、不改写，也不进入 planner 重排；若某日（包括重排或 `defer` 的今天）额度已满，planner 跳过该日，从下一个工作日开始，因此 `days[0].date` 可能晚于生效开始日。
- `dailyEpisodes` 是硬约束，同一集的剩余段全部落在同一天，不跨天拆集。该“不拆集”只约束 planner 生成；用户显式 move 单个 pending 任务可形成跨天例外，系统不级联、不自动合并，也不因此产生 `DAILY_EPISODE_OVERLOAD`（该警告只按当日不同 `episodeId` 数量判定）。
- 整集已看基线（见 §7.4）在进入 planner 前就跳过该集：不生成新 pending，已有 pending 进入 supersede，done/skipped 保留。它不是“计划容量扣减”，而是整集不再有剩余可排内容。
- 显式加餐（§6.6）只在今天或下一工作日叠加一次性容量，后续日期回到 `dailyEpisodes` 基准；目标/首日可出现超集数警告，但不得改变 `dailyEpisodes`。
- 满 `dailyEpisodes` 集后当天立即停止，即使还有时间或用户可继续观看；正常生成永不主动超过集数上限。
- `dailyMinutes` 必须为 `null`。时间不参与装箱；当天合计分钟只用于展示/提示，不构成第二硬约束，也不产生分钟型 `DAILY_OVERLOAD`。
- 单集剩余内容的预计分钟达到后端读取的 `longEpisodeMinutes`（默认 180）时输出 `LONG_EPISODE` 警告，不改变计划。
- 若移动、加餐或历史 `blocked` 任务使某日实际集数（不同 `episodeId`）超过该计划上限，日期查询与 schedule 预览/apply 响应返回 `DAILY_EPISODE_OVERLOAD`；不撤销操作，也不自动改动计划。
- 集数模式不支持截止日期；传入 `deadline` 返回 `UNSUPPORTED_PLAN_COMBINATION`。

### 5.4 截止日期模式

字段：`deadline`、`maxDailyMinutes`（硬上限，`minDailyMinutes..1440`）。

```
required = first d in [minDailyMinutes..1440], in ascending order,
           such that buildMinutePlan(segments, d).finishDate <= deadline;
           null if no d in that range can finish by deadline
```

- v1 使用**线性扫描**，不依赖“d 增大时结束日期单调不增”这一未证明性质；候选最多 1440 个，先保证正确性，M0 再基准测试。
- 只有在拿到形式证明并用属性测试覆盖后，才允许改为二分查找；不能为了性能牺牲正确性。
- 模拟过程中若出现 `PLAN_TOO_LONG`，该候选视为不可行，继续向更大 d 搜索。
- 校验顺序固定：先检查工作日，没有可用工作日返回 `NO_WORKDAYS`；再检查 `deadline < startDate`，返回 `DEADLINE_IMPOSSIBLE`；只有两者都通过才进入搜索。
- 若存在工作日但 `required = null`（1440 分钟仍无法在截止日前排完）：不要返回 `DEADLINE_IMPOSSIBLE`，按下一条生成不可行预览（`feasible=false`），让用户决定是否接受超期。
- 若存在工作日但 `required = null` 或 `required > maxDailyMinutes`：
  - `feasible = false`；
  - 用 `maxDailyMinutes` 生成完整计划；
  - 日期晚于 `deadline` 的任务标记 `overdue = true`；
  - 返回 `requiredDailyMinutes`：`required = null` 时为 null（1440 仍不够）；`required > maxDailyMinutes` 时为真实所需值；
  - 预览返回警告 `DEADLINE_INFEASIBLE`；
  - 保存必须显式 `acceptOverdue = true`，否则返回错误 `DEADLINE_INFEASIBLE`。
- 若用 `maxDailyMinutes` 生成时仍触发 `PLAN_TOO_LONG`，必须返回错误 `PLAN_TOO_LONG`，不得返回截断或不完整的“不可行预览”。错误优先级为：`NO_WORKDAYS` → `DEADLINE_IMPOSSIBLE`（截止日期早于开始日期）→ 搜索；搜索完成但最大预算仍守卫耗尽时为 `PLAN_TOO_LONG`。
- 若 `required <= maxDailyMinutes`：`feasible = true`，用 `required` 生成并保存，`plan.daily_minutes = required`。
- 不允许“声称满足截止日期但实际超限”。

### 5.5 异常集

- `available=0`、`duration_sec=0`、`excluded_from_plan=1`：Episode 不进入 planner，警告 `UNAVAILABLE_EPISODES`、`ZERO_DURATION_EPISODES` 或 `EPISODE_EXCLUDED`。
- 这些集上的 pending 任务**不接管、不 supersede**，保留为 pending，进入 `blockedTasks`，读取时派生 `blockedReason`；用户可显式 `complete`、`skip`，或恢复该集后重新重排。
- `blockedReason` 必须有唯一优先级：`available=0` 或 `duration_sec=0` → `EPISODE_UNAVAILABLE`；否则 `excluded_from_plan=1` → `EPISODE_EXCLUDED`；否则 `start_sec >= duration_sec` → `DURATION_CHANGED`。
- 时长缩短但 `start_sec < new_duration`：pending 区间裁剪到 `[start_sec, new_duration)` 后参与重排；警告 `TASK_CLIPPED_TO_DURATION`；旧任务 supersede 时记录 `reason=DURATION_CLIPPED`。
- 时长缩短且 `start_sec >= new_duration`：任务整体不可排，进入 `blockedTasks`，原因 `DURATION_CHANGED`。
- 有可排集但全部 pending 都被阻塞、且没有未排期空隙：`NO_PLANNABLE_SEGMENTS`，响应携带 `blockedTasks` 供前端引导 skip。
- 课程完全没有可排集：`NO_PLANNABLE_EPISODES`。
- 只要 `segments` 非空，重排可以继续；阻塞任务留在日历中显示，不进入新计划覆盖校验，也不占 planner 预算，但计入日期 totals 与超载判定。
- 分钟模式（`daily_minutes` / `deadline`）：同一 `(courseId, planId, date)` 的非 superseded `pending`/`done`/`skipped` 任务（含 blocked）按精确秒合计；超过生效 `budgetSec` 时，`GET /day` 返回 `DAILY_OVERLOAD`，详情见 §12.1。该警告不阻断重排。
- 集数模式（`daily_episodes`）：若移动、加餐或 blocked 任务使某日实际集数（按不同 `episodeId` 去重）超过 `dailyEpisodes`，`GET /day` 与 schedule 预览/apply 响应返回 `DAILY_EPISODE_OVERLOAD`；该模式即使总分钟很高也不产生 `DAILY_OVERLOAD`。

### 5.6 物化

- 预览只返回内存对象，不写库。
- apply 在进入保存事务前先消费 `changeId`；消费后即使后续校验或事务失败，也不能复用。
- 保存事务：
  1. 校验课程版本、`previewDate`、参数哈希、覆盖率；
  2. 旧 active plan → `archived`；
  3. 插入新 PlanVersion；
  4. 先把 `splitDoneTasks` 插为 `done` 任务（`completed_by=position`，`planned_date`、`scheduled_date` 沿用旧任务，`completed_at=now`，`completed_position_sec=position`）；
  5. 插入 planner 生成的 pending Task；
  6. 按每个新任务的 `originTaskId` 写入旧→新映射；只把**被接管的可排**旧 pending Task → `superseded`；`blockedTasks` 保持 pending；同一旧任务可映射多个新任务，同一新任务不得有多个旧来源；
  7. 课程版本 +1，`plan_stale = 0`。
- 初次计划 `version=1`；之后每次保存 `+1`。
- Task ID 使用 UUID；`planned_minutes` 生成时固化。

## 6. 执行语义

### 6.1 状态机

```
pending ──complete──> done ──reopen──> pending
pending ──skip──────> skipped ──reopen──> pending
pending ──defer──────> pending        (重铺日期，状态不变)
pending ──extra/move──> pending        (预览后重铺日期，状态不变)
pending ──reschedule──> superseded        (终态)
```

`reopen` 行属于未来契约；当前 backend/UI 尚未实现。当前已交付 App 的完成修正路径是删除对应 task 历史记录，见 I16。

- 只允许逐任务操作，v1 不提供批量完成接口。
- `done`：该观看区间已完成，允许提前手动完成。
- `skipped`：用户决定不看该区间，视为终态已解决，不进入后续重排。
- `defer`：非终态队列顺延；把目标 pending 集移到队尾并重铺日期，状态仍为 pending，详见 §6.5。
- `superseded`：被新计划替代，不进入日历与完成率分母。
- `blockedReason` 是读取时派生的展示字段，不落库。
- `blocked` 的 pending 仍可显式 `complete` 或 `skip`；`complete` 只形成完成审计，不会让该集自动回到可排 scope，恢复集后再通过重排接管剩余空隙。
- 任何状态变更（complete / skip / reopen / supersede）使 `tasks.version + 1`；`defer`、`catchUpOverdue` 与 `restoreSequenceGap` 的所有被重铺 pending 行都会 `version + 1`（仅日期实际变化的行写事件）；加餐和移动只有**日期实际变化**的 pending 行才 `version + 1`，日期未变的行不更新 `version`/`updated_at`、不写事件。`progress` 只写 `episode_progress` 与事件，不修改 Task 行或 Task 版本；它仍要求携带 `expectedVersion` 作为并发前置校验。版本号变化不算业务字段改写。

### 6.2 进度与续播

- `progress` 只允许对 `pending` 任务调用；done/skipped 任务冻结。未来 `reopen` 契约当前未实现；当前已交付 App 的修正路径是删除对应 task 历史记录（仅任务仍为 `done` 时恢复 `pending`）。
- `progress` 动作只更新 `episode_progress.position_sec = max(old, reported)`。
- 不自动完成任何任务。
- 返回 `passedPendingTasks`：同集中 `end_sec <= position` 且仍 pending 的任务，供前端提示。
- 读取与排期时使用 `effectivePosition = min(position_sec, duration_sec)`；视频缩短后不允许续播点越界。
- 任务续播点：

```
if episode.available = 0 or episode.duration_sec <= 0 or startSec >= episode.duration_sec:
    resumeSec = null
else:
    p = min(position_sec, episode.duration_sec)
    resumeSec =
      p           if startSec <= p < endSec
      startSec    if p < startSec
      startSec    if p >= endSec
```

- `resumeSec=null` 时 `playUrl` / `appScheme` 一并返回 `null`，前端显示“无有效播放区间”，不得拼出 `t=45` 这类超界深链。
- 有有效 `resumeSec` 时，`playUrl` / `appScheme` 的时间参数使用 `resumeSec`，不是 `startSec`。
- 位置事件写入 `task_events`，类型 `progress_updated`。

### 6.3 完成、跳过、恢复

- `complete`：`pending -> done`，`completed_at=now`，`completed_by` 为 `manual` 或 `position`，`completed_position_sec` 记录当时位置（按 `duration_sec` 截断）；`position_sec = max(position_sec, min(end_sec, duration_sec))`。
- `skip`：`pending -> skipped`，记录 `skip_reason`（可空）；这是终态“决定不看该区间”，不进入后续重排。当前手机端的“移到队尾”按钮调用的是 §6.5 的 `defer`，不是本动作。
- `reopen`（未来契约，当前 backend/UI 未实现）：`done/skipped -> pending`，位置不变；清除 `completed_at`、`completed_by`、`completed_position_sec`、`skip_reason`，并递增 `version`。
- `superseded` 是终态，不能 reopen；被替代的内容只能通过新计划重新生成。
- 历史任务的 reopen 是显式用户操作，不属于刷新/重排改写历史。它与“删除 task 历史记录”是独立契约，不互相前置：任务可能已因其他操作回到 pending，此时删除其历史仍成功，但返回 `taskRestored=false`。

### 6.4 调整日期 / 移动（Move）

移动（调整日期）表示“把这个 pending 任务改到另一个工作日”，是 active `daily_episodes` 计划执行层的显式日期例外。它不是即时改一行，也不是终端 `skip`、`defer` 或重新排期。

**用户交互**

- 只有 `pending` 任务卡可选中。用户长按卡片约 350ms 进入选中态；点按卡片不会移动，也不会选中。
- 选中后显示选择横幅，可点“取消选择”（横幅按钮文案“取消”）退出，也可再次长按同一任务取消。再长按另一张 `pending` 卡可改为选中该任务。
- 选中后，目标日期卡显示“移到这里”；点按即直接执行移动并刷新工作台，成功后显示 `已移到 YYYY-MM-DD。`（有多个任务改期时说明后续待办同步顺移）。没有手势移动、滑动框、移动预览层或二次确认。
- 一次“移到这里”动作内部依次调用 `previewMove(taskId,targetDate)` 与 `apply(preview.changeId, preview.courseVersion)`；这是后端的校验与原子写入机制，不是用户确认步骤。

**适用与限制**

- 目标任务必须存在，属于当前 active `daily_episodes` 计划，且状态为 `pending`；否则 `INVALID_TASK_STATE`/`TASK_NOT_FOUND`。
- 目标日期必须 `>=` 上海今天，且不得是 `restWeekdays` 或 `skipDates`，分别返回 `VALIDATION_FAILED` 的 `details.reason="MOVE_TO_PAST"`、`"MOVE_TO_NON_WORKDAY"`。
- 目标日期等于任务当前 `scheduled_date` 时返回 `VALIDATION_FAILED`，`details.reason="NO_CHANGE"`；日程板只在目标日期不同于当前日期时显示“移到这里”，因此正常 UI 不会为原日期发起移动调用。
- 若当前课程存在至少一个“可顺延逾期 pending”（`scheduled_date < 上海今天`，且 Episode `available=1`、`duration_sec>0`、`excluded_from_plan=0`、`task.start_sec < episodes.duration_sec`），`previewMove` 零写库返回 `VALIDATION_FAILED`，`details.reason="CATCH_UP_REQUIRED"`。前端收到后只自动执行一次 catch-up、刷新工作台，并提示用户重新长按选中并选择新日期，不自动无限重试；blocked pending 不触发该 guard。
- 只有 active 计划中的 pending 参与队列；`done`/`skipped`/`superseded` 不移动、不改写，但仍按 §12 参与当日统计。`done` 集继续占额度，`skipped` 不占额度。blocked pending 不参与 move/extra 重排，也不触发 `CATCH_UP_REQUIRED`；同集多个 pending 的重复校验只针对可顺延任务，blocked 与 movable 同集时 blocked 保持原样，不阻止预览/重排。
- 没有可顺延逾期 pending 时，move 按下列队列规则正常执行；目标日前的 pending 仍保持不动。

**队列重铺**

1. pending 队列按 `scheduled_date`、Episode `ordinal`、段 `startSec`、`taskId` 稳定排序。
2. 所有原日期**早于**目标日期的 pending 保持原日期不动。
3. 目标日桶 = 目标日原有的 pending（保持队列相对顺序）+ 被移动任务（追加到桶尾）。目标日桶不受 `dailyEpisodes` 容量限制，允许超过基准。
4. 所有原日期**晚于**目标日期的 pending，从目标日后的第一个工作日开始，按 active plan 的 `dailyEpisodes`、`restWeekdays`、`skipDates` 与当日 done 扣减后的基准容量重铺。
5. 目标日期早于源日期时，目标日及后续任务向前填充，源日及后续日期按基准重排；目标日期晚于源日期时，源日不自动从目标日回填。若源日剩余 pending **任务数**（实现按任务计，正常情况下一天一个任务对应一集）低于源日容量且 `sourceDate >= 上海今天`，返回 `SOURCE_DAY_UNDERFILLED`；逾期任务后移不产生过去的源日警告。
6. 目标日不同 `episodeId` 数超过 `dailyEpisodes` 时返回 `DAILY_EPISODE_OVERLOAD`；该警告只提示，不撤销移动。若源日也因移动/历史 blocked 超过基准，同样按日统计规则返回警告。
7. 若目标日与源日之间有休息日/`skipDates`，后续重铺直接跳过；不得把任务落在这些日期。

**写入与版本**

- 预览只返回内存对象，不写库；`previewMove(taskId, targetDate)` 返回 `changeId`、`basePlanId`、`previewDate`、`sourceDate`、`targetDate`、`days[]`、`finishDate`、`changedTaskIds[]`、`warnings[]` 和 `firstDayCapacity`。其中 `firstDayCapacity` 是目标日桶的任务数（原目标任务 + 被移动任务），不是剩余可容纳额度；`changedTaskIds` 只表示日期实际变化的任务。
- apply 采用 `{changeId, expectedCourseVersion}`，前端必须传预览返回的 `preview.courseVersion`，不能使用页面 props 的 `course.version`。`changeId` 为进程内一次性 token、10 分钟有效、绑定预览输入快照；apply 命中后先消费，再做跨日、输入和版本校验。跨上海日期或计划/任务/进度等任务快照变化（含 preview 后 catch-up）返回 `PREVIEW_EXPIRED`；课程版本与 `expectedCourseVersion` 不匹配返回 `VERSION_CONFLICT`，两者区分，整次回滚；任一失败尝试后都必须重新预览。
- apply 只更新日期实际变化任务的 `scheduled_date`、`version`、`updated_at`，`status` 仍为 `pending`；区间、`planned_date`、`planned_minutes`、完成/跳过字段均不变。日期未变的 pending 不更新 `version`/`updated_at`、不写事件；每个日期实际变化的任务写一条 `move` 事件。
- `changedTaskIds` 只表示日期实际变化的任务，`affectedTaskCount` 是实际改期任务数；日期未变的 pending 不更新 `version`/`updated_at`、不写事件。若 `changedTaskIds` 为空，apply 成功但零写入、课程版本不变（返回当前版本）；`days`/`finishDate`/`warnings` 仍基于全量队列。前端必须按响应刷新整个工作台，不得只移动一张卡片。
- apply 不新建 PlanVersion、不修改 `plans` 行与 `plans.version`、不修改 `dailyEpisodes`；仅在至少一个任务实际改期时课程 `version + 1`、`updated_at=now`。schedule apply 不主动改 `plan_stale`。
- 移动不级联同集其他段，也不自动合并；用户把同集不同 pending 段放在不同日期是允许的显式结果。拆集本身不触发 `DAILY_EPISODE_OVERLOAD`，只有目标日不同 `episodeId` 超限才触发。

**响应与事件**

- 预览/apply 的 `days[]` 每项为 `{date, episodeIds[], episodeCount, doneEpisodeCount, overBy}`；`episodeCount` 是该日 pending 去重集数，`doneEpisodeCount` 是当日 done 去重集数，`overBy` 按 pending + 当前计划 done/skipped 的并集集数减去 `dailyEpisodes` 计算。
- 预览/apply 的 `warnings[]` 还按 §12.2 对 `days[]` 中每个日期计算 `GLOBAL_DAILY_OVERLOAD`：以 proposed `assignments` 替换当前计划 pending 后，叠加其他非删除课程/计划当日任务；每个日期最多一条，按日期稳定排序并追加在本地警告之后。apply 必须在事务内用同一 proposed 队列重算，不得复用预览缓存。
- `SOURCE_DAY_UNDERFILLED.details` 为 `{sourceDate, targetDate, remainingEpisodeCount, capacity, dailyEpisodes}`；只在目标日晚于源日、`sourceDate >= 上海今天` 且源日剩余低于容量时产生；只有该条件成立时 `sourceDate` 才放进预览 `days[]`。
- 每个日期实际变化的任务写一条 `task_events`，记录 `courseId`、`planId`、`taskId`、`oldScheduledDate`、`newScheduledDate`、`action="move"`、`targetDate`；日期未变的任务不写事件，不记录日级汇总。事件中的 `targetDate` 是用户选择的目标日期。

### 6.5 defer 队列顺延（非终态）

`defer` 表示“本集今天不看，排到 pending 队尾，后续集补进今天”，不是放弃该区间，也不产生 `skipped`。

**显式维护入口自动重铺积压（catchUpOverdue）**

- `backend.tasks.catchUpOverdue()` 是进程内维护方法，不是普通读取，不弹窗、不生成预览，也不替代用户显式 `defer`。`backend.day.get()`、`courses.list/get()` 等普通读取以及 App 的 `readWorkspace`/`refreshWorkspace` 都只读，不做任何写入，也不隐式 catch-up。自动顺延只允许在显式维护入口调用：App 启动时由 `catchUpAndReadWorkspace` 先 catch-up，并严格用返回的 `today` 读取当天视图；进入“学习”页且跨日；App 从后台回前台且跨日；手动“刷新今日任务”；任务 `complete`/`defer` 成功后、读取当天视图前 best-effort 调用；调整日期选择返回 `CATCH_UP_REQUIRED` 后执行一次显式恢复（不自动重试）。恢复隐藏课程等普通刷新不触发。catch-up 成功后必须用本次结果的 `today` 读取当天视图，不得再次调用 `shanghaiToday()` 猜测同一次日期；仅当 catch-up 失败、没有返回结果时，`updateTask` 才可按当前上海日期执行 best-effort 刷新。
- 只处理同时满足以下条件的计划：`plans.status='active'`、`plans.mode='daily_episodes'`、课程未软删除，且该计划至少有一个 `scheduled_date < 上海今天` 的“可顺延 pending”。
- “可顺延 pending”必须满足 `episodes.available=1`、`episodes.duration_sec>0`、`episodes.excluded_from_plan=0`、`task.start_sec < episodes.duration_sec`。blocked pending 不改日期、不递增版本、不占队列容量，也不满足触发条件。
- 对每个受影响计划，把该计划全部“可顺延 pending”（包括今天与未来日期）按 `scheduled_date`、Episode `ordinal`、`start_sec`、`taskId` 稳定排序，从上海今天起使用与 `defer` 相同的 `assignPendingQueue` 重铺。每日容量遵守 `dailyEpisodes`，跳过 `restWeekdays`/`skipDates`，并先扣减该日已 `done` 的不同 `episodeId` 数。今天额度已满时从下一个工作日开始。
- 同一 active 计划内同一 `episodeId` 出现多个“可顺延 pending”时，该计划整体跳过且零写入，在 `skippedPlans` 中记录 `{courseId, courseTitle, planId, reason:"DUPLICATE_PENDING_EPISODE"}`，其他计划继续处理，避免一集占多个容量名额。计划配置无效（包括休息日或 `skipDates` 覆盖全部可用日期）时记录 `reason:"INVALID_PLAN_CONFIG"`，`details` 可选。
- 全部计划在一个事务中处理。所有被重铺的可顺延 pending 的 `scheduled_date`、`version`、`updated_at` 更新，且 `version+1`；只有日期实际变化的任务写一条 `type="auto_defer"` 的事件，事件 `id=evt_<taskId>_auto_defer_<newVersion>`，payload 为 `{courseId, planId, taskId, oldScheduledDate, newScheduledDate, action:"auto_defer", targetDate: today}`。这是 catch-up 的阶段性刻意不对称：task 版本对所有被重铺 pending 递增，但事件只记录实际改期。任一行或事件写入失败则整次回滚。
- 版本规则：只要本次 catch-up 至少有一个任务 `scheduled_date` 实际变化，每个受影响课程 `courses.version` 恰好 `+1` 一次；仅重铺但所有任务日期无变化时，课程版本不变，且不更新 `courses.updated_at`。不修改 `plans`、done/skipped/superseded、`planned_date`、任务区间、`planned_minutes` 或完成字段；不生成新 PlanVersion，也不 supersede 任务。结果返回 `today`（本次事务实际使用的上海日期）、`affectedPlanCount`（实际完成重铺的计划数，不含 `skippedPlans`）、`reflowedTaskCount`（被重铺并递增版本的 pending 行数）、`movedTaskCount`（日期实际变化的行数）、`skippedPlans`（必填数组，无跳过时为 `[]`）。
- `updateTask` 中任务动作成功后的 catch-up 是 best-effort：catch-up 失败时记录“任务已保存，但自动顺延失败：…”并继续读取、刷新当天视图；不能把已经落库的 `complete`/`defer` 误报为动作失败。任务动作本身失败时仍按原错误处理且不刷新成成功；随后 `day.get` 失败仍必须显示“刷新今日任务失败：…”，不得吞掉该错误。
- 没有可顺延过期任务时返回三个 0、`skippedPlans=[]` 且真正 no-op；重铺后所有可顺延 pending 已不早于今天，因此紧接着再次调用同样 no-op。

**适用与限制**

- 仅 active `daily_episodes` 计划中的 `pending` 任务可执行；课程没有 active plan、任务不属于 active plan，或任务为 `done` / `skipped` / `superseded` 时返回 `INVALID_TASK_STATE`；计划模式不是 `daily_episodes` 时返回 `UNSUPPORTED_MODE`。
- 同一集存在多个 pending 任务时拒绝执行并返回 `INVALID_TASK_STATE`，零写入，避免把一集拆成多个队尾位置。
- `defer` 不新建 PlanVersion，不修改 `plans.start_date`，只重铺 active plan 中 pending 任务的 `scheduled_date`。

**队列排序**

1. pending 队列按 `scheduled_date`、Episode `ordinal`、段 `startSec`、`taskId` 稳定排序。
2. 移除目标任务并追加到队尾；其余 pending 任务保持原来的相对顺序，不随机打散、不合并。

**日期重铺**

- 从上海今天起找第一个工作日，按 active plan 的 `dailyEpisodes`、`restWeekdays`、`skipDates` 重铺；每个工作日最多 `dailyEpisodes` 个 pending 集，遇到休息日或 `skipDates` 跳过。
- 今天首日先扣除该课程今天已 `done` 的不同 `episodeId` 数：首日容量 = `max(0, dailyEpisodes - 今日 done 集数)`。若首日容量为 0，队列从下一个工作日开始，首个工作日使用完整 `dailyEpisodes` 容量。
- 今天已完成的集保留在今日历史，`scheduled_date` 不改、不删除、不重排；`skipped` 不占额度且同样冻结。

**写入与版本**

- 单事务执行。只修改被重铺 pending 任务的 `scheduled_date`、`version`、`updated_at`；`status` 保持 `pending`，区间、`planned_date`、`planned_minutes`、完成/跳过字段均不变。
- 所有被重铺的 pending 任务 `version + 1`，包括目标任务和其余因队列前移而换日的任务。客户端成功后必须使用新版本，不能沿用旧 `expectedVersion`。
- 任一行写入失败则整次回滚，不留下部分日期。目标任务不存在返回 `TASK_NOT_FOUND`；`expectedVersion` 不匹配返回 `VERSION_CONFLICT` 且零写入。
- `defer` 非幂等：同一旧 `expectedVersion` 重试不会返回首次结果，而是 `VERSION_CONFLICT`；用新版本再次调用则是一次新的顺延操作，目标任务会再次移到队尾。

**与终态 skip 的区别**

| 动作 | 状态结果 | 是否回到队列 | 语义 | 当前手机端 |
|---|---|---|---|---|
| `defer` | `pending -> pending` | 是，排到队尾 | 今天先不看，下一集补进今天 | “移到队尾”按钮使用此动作 |
| `skip` | `pending -> skipped` | 否，终态 | 决定不看该区间，记录可选原因 | 当前不提供；预留给未来显式放弃/阻塞任务流程 |

终态 `skip` 仍保留在后端，但不得把当前手机端的“移到队尾”按钮映射为 `skip`；`defer` 也不写 `skip_reason`，不计入跳过数或完成数。

### 6.5.1 顺序缺口检测与显式继续（非自动重排）

`defer` 的“排到队尾”语义不变。它可能造成用户可见的顺序缺口：例如第 1、2 集已完成，第 3 集被 `defer` 到队尾，当前 pending 队首变成第 4 集。系统必须检测该情况并提供显式修复，但不得在读取课程时自动移动、自动重排或删除任何任务，也不得改变用户有意 `defer` 的结果。

**检测**

1. 只检查课程的 active `daily_episodes` 计划。无 active plan、模式不是 `daily_episodes`，或该计划没有 pending 任务时为无缺口。
2. pending 队首使用既有稳定排序：`scheduled_date`、Episode `ordinal`、`start_sec`、`task_id`。
3. 只检查 `ordinal` 小于队首的 Episode，按 `ordinal` 升序；可排条件为 `available=1`、`duration_sec>0`、`excluded_from_plan=0`。不可用、零时长、被排除的较早集不告警。
4. 集已解决的条件：存在 source=`manual` 且完整覆盖 `[0,duration)` 的 `watch_records`；或该集全部 `done`/`skipped` 的非 superseded 任务区间合并后完整覆盖 `[0,duration)`。部分完成、task 完成记录、单独的 `episode_progress.position_sec` 都不是整集解决。
5. 第一个未解决且序号更小的集即缺口。当前 active plan 恰有一个 pending 任务时返回 `restore_task`（task id/version）；零个 pending 时为 `replan/MISSING_TASK`；同一集有多个 pending 段时为 `replan/MULTIPLE_PENDING_SEGMENTS`。
6. `CourseDetail.sequenceGap` 为空或 `null` 时页面不显示顺序提示。检测只读，不写任务、计划或事件。

**显式修复**

- `restore_task` 只允许用户确认后调用 `backend.tasks.restoreSequenceGap(taskId, expectedVersion)`。事务内重新检测缺口；无缺口则返回当前任务且零写入；缺口变化、目标不匹配或非 `restore_task` 返回 `INVALID_TASK_STATE` 且零写入。
- 修复只把目标 pending 任务移到 pending 队列队首，其他 pending 保持原有相对顺序；随后从上海今天起按 active plan 日历与 `dailyEpisodes` 重铺，并扣除每日已 `done` 的不同 `episodeId`。所有被重铺 pending 都 `version+1`，仅日期实际变化的任务写 `sequence_restore` 事件。
- 修复不修改 `plans`、课程版本、`dailyEpisodes`、done/skipped/superseded、任务区间、`planned_date`、状态或完成字段；也不新建 PlanVersion。目标是恢复用户当前显式要继续的较早集，不是取消 `defer` 的队列机制。
- `replan` 不是可自动修复状态。界面只显示“需要重新排期”，按钮进入既有计划预览；必须由用户再次确认 apply。后端不得因检测到缺口自动发起或应用重排。

### 6.6 显式加餐（extra，预览 + apply）

加餐表示“今天我（或下一个工作日）主动多学几集”，只增加**一次性的 pending 容量**，不是把新基准写入计划，也不是新建计划版本。

**适用与输入**

- 仅 active `daily_episodes` 计划可用；没有 active 计划或模式不符返回 `UNSUPPORTED_MODE`。
- `previewExtra(courseId, count)` 的 `count` 必须是 `1..50` 的整数；越界/非整数返回 `VALIDATION_FAILED`。
- pending 任务少于 `count` 时返回 `VALIDATION_FAILED`，`details.reason="INSUFFICIENT_PENDING"`，零写入；不能在 pending 不足时虚构任务。
- 没有可用工作日（休息日 + `skipDates` 覆盖搜索上限）时返回 `VALIDATION_FAILED`，`details.reason="NO_WORKDAYS"`；这是 schedule 队列的局部错误，不改变已有任务。

**日期与容量**

1. `targetDate` 固定为上海今天；实际首个工作日 = 今天或之后的第一个非休息日、非 `skipDates` 日期，记为 `firstWorkday`。
2. 首日容量 = `max(0, dailyEpisodes - firstWorkday 当日已完成不同 episodeId 数) + count`。加餐的 `count` 只叠加一次，且只叠加在 `firstWorkday`。
3. 之后每个工作日容量 = `max(0, dailyEpisodes - 该日已完成不同 episodeId 数)`；不会把未用完的加餐容量继续带到下一天。
4. active plan 的全部 pending 从 `firstWorkday` 开始重新铺开，原有日期不保留；这是加餐“优先消化今天/首日额外容量”的显式效果。done/skipped/superseded 不进入队列、不被改写。
5. 若今天不是工作日，`targetDate` 仍是今天，`firstWorkday` 顺延；返回 `EXTRA_TARGET_MOVED_TO_WORKDAY`，`days[]` 可包含一个空的今天条目。前端不得把空的今天当作“加餐失败”，应使用 `firstWorkday` 说明实际落点。
6. 首日实际 pending 集数超过 `dailyEpisodes` 时返回 `DAILY_EPISODE_OVERLOAD`；不拒绝、不裁掉多余任务，也不自动移动其他日期。

**预览 DTO 与 apply**

- `previewExtra` 返回 `kind="extra"`, `sourceDate=null`, `count`, `movedTaskId=null`, `firstWorkday`，以及公共字段 `changeId`、`courseId`、`courseVersion`、`basePlanId`、`previewDate`、`targetDate`、`firstDayCapacity`、`days[]`、`finishDate`、`changedTaskIds[]`、`warnings[]`。
- `previewExtra`/apply 的全局软警告规则与 §6.4 相同：按 proposed 全量队列计算 `days[]` 各日期的 `GLOBAL_DAILY_OVERLOAD`，每个日期最多一条，排在本地警告之后；apply 在事务内重算。
- apply 使用 `{changeId, expectedCourseVersion}`；`changeId` 为进程内一次性 token、10 分钟有效、绑定预览输入快照，命中后先消费再校验。跨上海日期或任务/计划/进度变化返回 `PREVIEW_EXPIRED`，课程版本不匹配返回 `VERSION_CONFLICT`，整次回滚；任一失败尝试后都必须重新预览。
- apply 只更新日期实际变化任务的 `scheduled_date`、`version`、`updated_at`；日期未变的 pending 不更新 `version`/`updated_at`、不写事件；每个日期实际变化的任务写 `action="extra"` 的任务事件。区间、计划版本、`dailyEpisodes`、done/skipped/superseded 均不变。
- `changedTaskIds` 只表示日期实际变化的任务，`affectedTaskCount` 是实际改期任务数；日期未变的 pending 不更新 `version`/`updated_at`、不写事件。若 `changedTaskIds` 为空，apply 成功但零写入、课程版本不变（返回当前版本）；`days`/`finishDate`/`warnings` 仍基于全量队列。apply 返回 `kind`, `courseId`, `courseVersion`, `planId`, `targetDate`, `sourceDate=null`, `affectedTaskCount`, `finishDate`, `days[]`, `warnings[]`, `changedTaskIds[]`, `firstWorkday`。
- apply 不修改 `plan_stale`，不新建 PlanVersion，不归档旧计划；仅在至少一个任务实际改期时课程 `version + 1`。加餐容量不落库，下一次 preview/apply 不会自动继承。

**与其他动作的区别**

- 与改计划/重排不同：加餐不改变 `dailyEpisodes`，不生成新 PlanVersion，不接管或重排 blocked pending，也不改变 done/skipped。
- 与 `defer` 不同：`defer` 是队列尾部顺延，不加容量；加餐只叠加首日容量并整体重铺。
- 与移动不同：加餐不选择目标日期，固定从今天/下一工作日开始；移动必须指定目标工作日且只移动一个 pending。
- 与终态 `skip` 不同：加餐不改变任务状态、不做放弃决定。

## 7. 重排

### 7.1 触发与范围

- 用户主动“重新排期”。
- 用户修改计划参数并保存。
- 刷新后用户确认“按新集数重排”。
- 用户新增/删除整集补记后，只把课程标为 `plan_stale`，不自动重排；用户下次主动预览/应用计划时才按最新基线跳过或恢复该集。

重排没有 `fromDate` 参数，**一律从今天开始**。但 `daily_episodes` 的 `days[0].date` 可能晚于今天：当天已完成集先占用额度，若已满则首个新任务从下一个工作日开始。

### 7.2 冻结与接管

设今天为 `T`：

- 冻结（本重排流程内）：所有 `done`、`skipped`、`superseded` 任务，字段不可修改。当前已交付 App 的完成修正路径是删除关联 task 历史记录（见 I16）：仅当任务当前仍为 `done` 时恢复为 `pending`，否则只删除历史；未来 `reopen` 是独立契约且当前未实现。恢复后的 pending 在下一次预览/apply 时才被接管。
- 接管：所有**可排**的 `pending` 任务，包括 `scheduled_date < T` 的积压任务。
- 整集已看：`watchedCompletely=true` 的可排集，其所有 pending 进入 `supersedeTaskIds`，不生成新任务，也不要求 `task_supersessions` 映射；done/skipped 保留。该集的 pending 不进入 planner、不占剩余区间。
- 不接管：所在集不可用、零时长、被排除，或区间已完全超出新时长的 pending 任务；它们保留 pending，进入 `blockedTasks`，由用户显式 skip 或恢复该集。
- 接管操作只允许把旧任务置为 `superseded` 并写映射；`planned_date`、`scheduled_date`、区间等字段保持不变（`version` 自增除外）。

这样即使用户三天没有打开 App，可排的积压内容也会回到今天的新计划中，而不是永久滞留。

若被接管的 pending 中存在 `scheduled_date < today` 的任务，预览额外返回 `OVERDUE_TASKS_REPLANNED` 警告。
若存在 `blockedTasks`，预览返回 `BLOCKED_PENDING_TASKS` 警告，但允许其余内容重排。

### 7.3 位置策略

重排请求必须显式选择 `positionPolicy`：

**`replan_full`（默认，安全）**

- 不考虑位置，按完整 `[start, end)` 重排。
- 用户可能重看已看部分，但不会产生任何未确认的完成记录。

**`split_at_position`（显式确认）**

- **逐个 pending 任务**处理，禁止先取并集；每个 `splitDoneTask` 必须携带自己的 `oldTaskId`：
  - 只对满足 `start < position < end` 的**可排** pending 任务生成 done 前缀；
  - 新建 done 任务 `[start, position)`，`completed_by=position`，`completed_at=now`；
  - `planned_date` 与 `scheduled_date` 均沿用旧任务；`completed_position_sec=position`；
  - 该 done 前缀的 `planned_minutes` 用**旧任务所属 plan 的 `speed_milli` / `note_milli`** 计算，或按旧任务 `planned_minutes` 的比例折算；不能改用新 plan 的参数，否则历史完成分钟会漂移；
  - pending 后缀 `[position, end)` 进入 planner，可能被拆成多个新任务；
  - 旧任务 superseded，映射到 done 前缀与全部 pending 后缀任务。
- `position <= start`：该任务不拆分，按完整区间重排，`originTaskId` 仍为该旧任务 ID。
- `position >= end`：该任务不拆分，按完整 pending 重排，`originTaskId` 仍为该旧任务 ID，并返回 `PASSED_SEGMENTS_PENDING` 警告；用户应先完成或跳过。不得把多个旧任务合并成一个跨任务的 done 前缀。
- 预览必须明确显示“将把已看部分记为完成”，服务端不得自行选择该策略。
- 预览返回 `splitDoneTasks[]`，前端必须展示待生成的完成记录及其总分钟数，用户确认后才可 apply。
- `positionSec` 不是整集基线，也不因位置超过任务终点自动生成 done。整集跳过只走 §7.4 的手动补记基线，不能由 `split_at_position` 代替。

两种策略都必须满足 I8；`coverageOk` 为 false 时禁止 apply。

### 7.4 整集已看基线

整集已看基线用于“用户在 App 外已经完整看过某集”的场景，避免首次计划或重排从第 1 集、第 0 秒重复安排。

**定义与派生**

- `backend/src/services/plans.ts` 在构造 `CourseInput` 时从 `watch_records` 派生 `Episode.watchedCompletely`。只有同时满足以下条件的记录才算：
  - `source='manual'`；
  - `start_sec=0`；
  - `end_sec` 精确等于该集**当前** `episodes.duration_sec`。
- `source='task'` 的完成记录一律不算整集基线；任务可能只覆盖整集的一段，不能把“完成一个任务”扩大为“整集已看”。
- `episode_progress.position_sec` 不算基线，也不因为位置到达集尾就自动升级。部分观看基线仍推迟到后续版本；如果用户只看了部分，必须自行选择是否补记整集，系统不推断。
- 同一集有多条 manual 完整记录时按集去重；一条完整 manual 记录即足以标记 `watchedCompletely=true`。部分区间记录不会阻止用户再补一条完整记录。
- 补记日期不要求落在计划范围或今天；它表示用户声称的观看日期，不参与容量扣减，也不自动生成任务。

**对计划生成/重排的影响**

1. 可排且 `watchedCompletely=true` 的集：不产生 `segments`/`unscheduled`；已有 pending 全部进入 `supersedeTaskIds`，不生成替代任务、不要求 `task_supersessions` 映射；`coverageOk` 对该集放行。done/skipped 历史行保留。
2. 若该集同时不可用、零时长或被排除：先按 blocked/不可排规则处理，不能被“已看整集”强行覆盖为完成；恢复该集后仍需重新评估基线。
3. 删除 manual 整集记录后，下一次重排不再跳过该集，未覆盖区间会重新进入 `unscheduled`；已生成的 done/skipped 任务不会被回滚。
4. 删除 task 记录不改变整集基线。删除始终成功并移除历史；仅当关联任务当前仍为 `done`（含已归档计划）时，才在同一事务恢复 `pending` 并清空完成字段，返回 `taskRestored=true`，后续预览/apply 可按当前状态接管。若任务当前为 `pending`/`skipped`/`superseded` 或已不存在，则任务不变并返回 `taskRestored=false`；不得声称对应集必定重新进入计划。
5. 新增 manual 或删除任一记录会递增课程版本，并在存在 active plan 时置 `plan_stale=1`；不自动归档 plan、不自动改计划，用户必须重新预览/apply 才改变排期。删除 task 记录对任务状态的改写只发生在任务仍为 `done` 时，不是常规排期的例外。重复补记同一整集是 no-op，不置 stale。
6. 整集基线不是“容量扣减”：它直接让该集没有剩余可排内容；`dailyEpisodes` 仍按当天实际 pending/done 计入，不因基线额外减少后续日容量。

**统计与合规边界**

- 整集基线是课程事实，不应默认计入 App 内完成任务数、完成率、连续天数或“学习分钟”。v1 可独立展示“已看基线 N 集”；是否纳入统计仍待产品确认（见 `requirements-backlog.md` R1）。
- 历史记录 `durationSec=end_sec-start_sec` 只是记录区间长度；任务记录是实际任务段，manual 是整集，不能宣称“精确专注时长”。
- v1 不读取、不导入、不同步 B 站观看历史，不要求登录/Cookie；基线全部来自用户手动补记。

### 7.5 剩余区间

重排沿用 active plan 的 `mode`、`speed`、`noteFactor`、`restWeekdays`、`skipDates`；`startDate` 一律取今天。

- `daily_minutes` 沿用原 `dailyMinutes`。
- `daily_episodes` 沿用原 `dailyEpisodes`。重排从今天起按该上限与工作日重铺，今天先扣除该课程当天已 `done` 的不同 `episodeId` 数，首日容量 = `max(0, dailyEpisodes - 今日 done 集数)`；若今天额度已满，第一个新 pending 落在下一个工作日，因此 `days[0].date` 可能晚于 `effectiveStartDate`（今天）。`done` / `skipped` 冻结且保留原日期，`done` 占额度、`skipped` 不占；不得删除或改写当天完成记录。
- `deadline` 以剩余区间和 `today..deadline` 的工作日重新线性扫描 `required`；截止日期已过返回 `DEADLINE_IMPOSSIBLE`；`required > maxDailyMinutes` 时用 `maxDailyMinutes` 生成并标记 overdue，需 `acceptOverdue`。

步骤：

1. 调用 §5.0 的 `buildPlanState(course, positionPolicy)`。
2. 输入 = 可排 pending 调整后的区间（带 `originTaskId`）+ 所有未排期空隙（`originTaskId=null`，包括新增集、时长增加尾部、历史空洞）。
3. 按集分组、按起点排序；重叠视为 `UNRESOLVED_OVERLAP`，拒绝重排。
4. 只合并**同一 `originTaskId`** 且相邻的段；不同旧任务之间、pending 与 unscheduled 之间的边界必须保留。否则一条新任务会跨越两个旧任务的覆盖范围，I8 无法精确映射。
5. 以 `ordinal` 和起点顺序作为 planner 输入；`blockedTasks` 不进入 planner，也不计入覆盖校验。

### 7.6 预览

返回：

- `positionPolicy`；
- `positionIssues[]`：`{taskId, episodeId, startSec, endSec, positionSec, kind: "PARTIAL" | "FULLY_PASSED"}`；
- `splitDoneTasks[]`：`{oldTaskId, episodeId, startSec, endSec, plannedMinutes}`；
- `clippedTasks[]`：`{taskId, episodeId, oldEndSec, newEndSec}`；
- `blockedTasks[]`：`{taskId, episodeId, reason, startSec, endSec}`；
- `keepTaskIds`：done/skipped 冻结任务；
- `supersedeTaskIds`：被接管的可排 pending；其中整集已看集可由基线直接 supersede，前端不要把“没有替代任务”误判为覆盖失败；
- `days[]`：临时逐日任务，结构与计划预览一致；
- `finishDate`、`feasible`、`requiredDailyMinutes`、`coverageOk`、`newTaskCount`、`warnings`。

`days[0].date` 晚于今天不是预览错误：它表示今天已被 `done` 集占满 `dailyEpisodes` 额度，planner 从下一个工作日补新 pending。前端不得据此自行把任务塞回今天，也不得把 `days` 中缺少今天理解为覆盖失败。

### 7.7 应用

单个事务：

1. 此前已消费 `changeId`；事务内校验 `expectedVersion`、`previewDate`、覆盖率。
2. 旧 active plan → `archived`。
3. 新建 plan（version + 1，`reason=reschedule|replan`）。
4. 先插入 `splitDoneTasks` 为 done 任务，再插入 planner 生成的 pending 任务。
5. 只把被接管的可排旧 pending → `superseded`；blocked 任务保持 pending。
6. 写 `task_supersessions`：旧任务可映射到多个新任务，新任务的来源唯一；split done 前缀也算新任务。整集已看基线导致的 pending supersede 允许没有新任务映射；其他没有映射的旧 pending 仍须按 I8 报 `COVERAGE_MISMATCH`。
7. 课程版本 +1，`plan_stale = 0`。

当前 v1 中，首次 apply 会先消费 `changeId`；此后无论首次成功、返回 `VERSION_CONFLICT`、业务拒绝还是事务回滚，再次 apply 同一 `changeId` 都返回 `PREVIEW_EXPIRED`，不得重放。未来 HTTP 适配器可在进入 apply 前按同一 `Idempotency-Key` 返回缓存响应；这是独立于本地 token 的 24 小时幂等语义，不能复原已消费 token。

### 7.8 无任务情形

- 没有 active plan：`NO_ACTIVE_PLAN`。
- 可排 pending 与未排期空隙都为空：`NO_PLANNABLE_SEGMENTS`，不生成空计划版本；若只有 blocked 任务，响应携带 `blockedTasks` 供前端引导。

## 8. 刷新课程

### 8.1 差异类型

- `added`：远端新增集。
- `readded`：之前 `available=0` 的集重新出现；复用原 Episode 行，设 `available=1`。
- `removed`：远端删除或转私有。
- `duration_changed`。
- `title_changed` / `cover_changed` / `cid_changed`。
- `order_changed`：忽略；`ordinal` 首次导入后固化，新集追加到末尾。

匹配一律使用 `video_key`，不使用 Episode UUID。

### 8.2 应用规则

- 新增：插入新 Episode，`ordinal=max+1`；不自动进入当前计划；`plan_stale=1`；警告 `NEW_EPISODES_UNSCHEDULED`。
- 重新出现：恢复原行与 `ordinal`，不新建重复行；`plan_stale=1`。
- 删除：`available=0`；`plan_stale=1`。
- 时长变化：更新事实；若该集可排，`plan_stale=1`（覆盖“全部 done 后时长增加产生新尾部”的情况）。只有 `start_sec >= new_duration` 的 pending 读取时派生 `blockedReason=DURATION_CHANGED`；若 `start_sec < new_duration < end_sec`，不标 blocked，保留为可裁剪状态，下一次重排裁剪到新时长并以 `DURATION_CLIPPED` 替代旧任务。
- 标题/封面/cid：只更新元数据。
- 刷新**不写任何 Task 行**，不自动重排，不自动完成。

## 9. 查询与可见性

### 9.1 某日任务

`GET /day/{date}` 的集合规则：

- 所有计划中 `scheduled_date = date` 且状态为 `pending` / `done` / `skipped` 的任务；
- 排除 `superseded` 与软删除课程；
- 按 `courseId`、`ordinal`、`start_sec` 排序。
- 同时按 §12.1/§12.2 派生本地与全局警告：分钟型计划可有 `DAILY_OVERLOAD`，集数型计划可有 `DAILY_EPISODE_OVERLOAD`，全库合计超阈值时日次最多一条 `GLOBAL_DAILY_OVERLOAD`。

不再按 active plan 过滤。这保证重排后当天已完成任务不消失，也保证 archived plan 中被 reopen 或 move 的 pending 仍然可见。

### 9.2 日历

同一规则按日聚合；范围最大 62 天。`isRestDay` 仅当所有 active plan 都将该日设为休息日时才为 true；否则 false。每日 `globalOverloaded` 与 §12.2 使用完全相同的任务集合和阈值判定；该字段只表示全局软警告，不表示本地 `DAILY_OVERLOAD`/`DAILY_EPISODE_OVERLOAD`。

### 9.3 课程详情

展示全部 Episode（含不可用）与当前 active plan；`blockedReason` 在 DTO 中派生。`sequenceGap` 为只读提示：`restore_task` 提供“从第 N 集继续”，`replan` 只引导到既有重新排期预览；不会自动改任务或改变 `dailyEpisodes`。

## 10. 并发、幂等与预览

- `courses.version`、`tasks.version`、`plans.version` 为整数。
- 所有更新/删除既有课程、任务或计划的写操作必须带 `expectedVersion`；单用户设置、创建课程和整库导入不使用版本号。目标 HTTP 契约要求这些写操作带 `Idempotency-Key`（导入另带 `changeId`），但当前 v1 同进程实现没有通用重放缓存。
- 不匹配返回 `409 VERSION_CONFLICT`。
- `changeId` 由进程内 `previewTokenStore` 发放，有效期 10 分钟，绑定一个规范化的“规划输入哈希”：课程版本、`basePlanVersion`、计划参数、所有可影响排期的 Task 的 `id/status/version/scheduled_date/start_sec/end_sec`、相关 Episode 的 `available/duration/excluded/ordinal`、`episode_progress.position_sec/updated_at`、`positionPolicy` 与 `previewDate`。任一移动、完成、进度变化或元数据变化都必须使旧 `changeId` 失效。
- 过期、跨日或参数变化返回 `409 PREVIEW_EXPIRED`；课程版本不匹配返回 `409 VERSION_CONFLICT`。
- schedule 的 `previewExtra`/`previewMove` 同样使用 10 分钟、一次性的 `changeId`；其输入指纹至少包含 `previewDate`、操作参数（`courseId/count/targetDate/movedTaskId`）、`courses.version` 与 `plan_stale/updated_at`、active plan 全字段、Episodes、`episode_progress`、该课程全部 tasks（含 done/skipped/superseded）及 base plan id。任一变化或重新计算结果变化均使预览失效；apply 还校验 `expectedCourseVersion`。
- 历史记录使用 `watch_records.version` 作为乐观锁：`updateDate`/`removeRecord` 携带 `expectedVersion`，不匹配返回 `VERSION_CONFLICT` 且零写入。`addManual` 是幂等补记，不需要 `expectedVersion`；重复整集记录返回已有记录。
- 目标 HTTP 契约要求所有写请求携带 `Idempotency-Key`，缓存结果 24 小时；当前 v1 同进程实现未接入通用幂等缓存，该字段不能替代 `changeId`。
- 未来 HTTP 适配器只在请求体完全一致时复用幂等键，并且必须先返回缓存响应、不得再次调用 apply。本地 `changeId` 的消费是一次性的：命中存储后立即删除，再执行业务校验和事务；任何失败尝试都不能复用，`VERSION_CONFLICT`/`PREVIEW_EXPIRED` 后必须重新读取并预览，更新 `expectedVersion`、`changeId`。
- `changeId` 只存在于当前 JS 进程内存，不写 SQLite、不跨进程或重启；进程重启后旧 ID 返回 `PREVIEW_EXPIRED`。它与未来 HTTP `Idempotency-Key` 缓存是两层不同机制。
- SQLite 单写连接 + WAL；写事务 `BEGIN IMMEDIATE`。

## 11. 数据模型

```sql
CREATE TABLE courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_url TEXT,
  cover_url TEXT,
  owner_name TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  plan_stale INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE episodes (
  id TEXT PRIMARY KEY,                         -- UUID
  course_id TEXT NOT NULL REFERENCES courses(id),
  video_key TEXT NOT NULL,                     -- bvid:page 或 manual:<uuid>
  ordinal INTEGER NOT NULL,
  title TEXT NOT NULL,
  bvid TEXT,
  cid INTEGER,
  page INTEGER,
  duration_sec INTEGER NOT NULL CHECK (duration_sec >= 0),
  cover_url TEXT,
  available INTEGER NOT NULL DEFAULT 1,
  excluded_from_plan INTEGER NOT NULL DEFAULT 0,
  exclude_reason TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (course_id, video_key),
  UNIQUE (course_id, ordinal)
);

CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('daily_minutes','daily_episodes','deadline')),
  daily_minutes INTEGER CHECK (daily_minutes IS NULL OR daily_minutes BETWEEN 1 AND 1440),
  daily_episodes INTEGER CHECK (daily_episodes IS NULL OR daily_episodes BETWEEN 1 AND 50),
  deadline TEXT,
  max_daily_minutes INTEGER CHECK (max_daily_minutes IS NULL OR max_daily_minutes BETWEEN 1 AND 1440),
  speed_milli INTEGER NOT NULL CHECK (speed_milli BETWEEN 500 AND 3000),
  note_milli INTEGER NOT NULL CHECK (note_milli BETWEEN 1000 AND 3000),
  rest_weekdays TEXT NOT NULL DEFAULT '[]',
  skip_dates TEXT NOT NULL DEFAULT '[]',
  start_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  reason TEXT,
  base_plan_id TEXT,
  created_at TEXT NOT NULL,
  CHECK (
    (mode = 'daily_minutes'
      AND daily_minutes IS NOT NULL AND daily_episodes IS NULL
      AND deadline IS NULL AND max_daily_minutes IS NULL)
    OR
    (mode = 'daily_episodes'
      AND daily_minutes IS NULL AND daily_episodes IS NOT NULL
      AND deadline IS NULL AND max_daily_minutes IS NULL)
    OR
    (mode = 'deadline'
      AND daily_minutes IS NOT NULL AND daily_episodes IS NULL
      AND deadline IS NOT NULL AND max_daily_minutes IS NOT NULL)
  ),
  UNIQUE (course_id, version)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  plan_id TEXT NOT NULL REFERENCES plans(id),
  plan_version INTEGER NOT NULL,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  planned_date TEXT NOT NULL,
  scheduled_date TEXT NOT NULL,
  start_sec INTEGER NOT NULL CHECK (start_sec >= 0),
  end_sec INTEGER NOT NULL CHECK (end_sec > start_sec),
  planned_minutes INTEGER NOT NULL CHECK (planned_minutes >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending','done','skipped','superseded')),
  skip_reason TEXT,
  completed_at TEXT,
  completed_by TEXT CHECK (completed_by IN ('manual','position')),
  completed_position_sec INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (plan_id, episode_id, start_sec)
);

CREATE UNIQUE INDEX ux_plans_active_course
  ON plans(course_id) WHERE status = 'active';

CREATE TABLE task_supersessions (
  old_task_id TEXT NOT NULL REFERENCES tasks(id),
  new_task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (old_task_id, new_task_id)
);

CREATE TABLE episode_progress (
  episode_id TEXT PRIMARY KEY REFERENCES episodes(id),
  position_sec INTEGER NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  episode_id TEXT,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE watch_records (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id),
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  task_id TEXT UNIQUE REFERENCES tasks(id),
  watched_on TEXT NOT NULL,
  start_sec INTEGER NOT NULL CHECK (start_sec >= 0),
  end_sec INTEGER NOT NULL CHECK (end_sec > start_sec),
  source TEXT NOT NULL CHECK (source IN ('task','manual')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE INDEX ix_tasks_scheduled_day ON tasks(scheduled_date, status);
CREATE INDEX ix_tasks_course_day ON tasks(course_id, scheduled_date);
CREATE INDEX ix_tasks_plan_status ON tasks(plan_id, status);
CREATE INDEX ix_tasks_episode_status ON tasks(episode_id, status);
CREATE INDEX ix_task_events_task ON task_events(task_id, created_at);
CREATE INDEX ix_watch_records_watched_on ON watch_records(watched_on, id);
CREATE INDEX ix_watch_records_course_watched_on ON watch_records(course_id, watched_on);
```

约束说明：

- SQLite 不支持排他约束；区间重叠由服务层校验 + 属性测试兜底。
- `task_supersessions.new_task_id` 唯一，数据库层强制“一个新任务只能有一个旧任务来源”。
- `blockedReason` 不落库，仅对 pending 任务按 Episode 当前状态派生，避免刷新修改历史任务。
- `tasks.skip_reason` 只对 `skipped` 有效，服务层校验。
- 不保存 `plan_segments`；预览不落库。
- 软删除课程，任务与进度保留。
- `LATEST_SCHEMA_VERSION=2`；v2 在同一迁移事务中创建 `watch_records`、两个索引，并 backfill 所有 `done` 任务：`id='wr_task_' || tasks.id`、`task_id=tasks.id`、`source='task'`、区间复制任务、`watched_on=COALESCE(date(completed_at,'+8 hours'), scheduled_date)`、`created_at/updated_at=COALESCE(completed_at, updated_at)`。`INSERT OR IGNORE` 保证重复迁移不重复写入；pending 任务不回填。
- `watch_records.task_id` 唯一，保证一个任务最多一条自动记录；manual 的“同集完整记录唯一”由服务层查询保证，数据库没有 `(course_id,episode_id,source)` 唯一约束。部分区间记录不阻止新增一条完整 manual 记录。`source` 仍保留用于 task 回滚和整集基线判定，不是 UI 分类；删除接口没有 source 白名单。
- `durationSec` 不落库，由 `end_sec-start_sec` 派生；它表示记录区间长度，不是“精确专注时长”。
- JSON 导出与导入必须包含 `task_supersessions` 与 `watch_records`；缺少替代映射或历史记录、引用不存在的任务/集时，备份视为无效，不能恢复为新库。

## 12. 警告与错误

### 12.1 警告（成功响应的 `data.warnings[]`）

`DEADLINE_INFEASIBLE`（预览阶段）、`DAILY_OVERLOAD`、`DAILY_EPISODE_OVERLOAD`、`GLOBAL_DAILY_OVERLOAD`、`OUT_OF_ORDER`、`PLAN_STALE`、`UNAVAILABLE_EPISODES`、`ZERO_DURATION_EPISODES`、`EPISODE_EXCLUDED`、`LONG_EPISODE`、`NEW_EPISODES_UNSCHEDULED`、`PASSED_SEGMENTS_PENDING`、`START_DATE_IGNORED`、`OVERDUE_TASKS_REPLANNED`、`BLOCKED_PENDING_TASKS`、`TASK_CLIPPED_TO_DURATION`、`EXTRA_TARGET_MOVED_TO_WORKDAY`、`SOURCE_DAY_UNDERFILLED`。

- `DAILY_OVERLOAD`：仅 `daily_minutes` / `deadline`。按 `(courseId, planId)` 分组，统计该计划该日非 superseded `pending`/`done`/`skipped` 任务（含 blocked）的 `plannedSec`；仅当 `plannedSec > budgetSec` 时产生。`details` 固定为 `{courseId, planId, date, mode, plannedSec, budgetSec, plannedMinutes, budgetMinutes}`。`plannedMinutes` 是逐任务快照 `ceil` 后的合计，`budgetMinutes` 是计划生效的 `dailyMinutes`，两者只用于展示。
- `DAILY_EPISODE_OVERLOAD`：仅 `daily_episodes`。按 `(courseId, planId)` 分组，统计该计划该日非 superseded `pending`/`done`/`skipped` 任务中不同 `episodeId` 的数量；仅当 `plannedEpisodes > budgetEpisodes` 时产生。`details` 固定为 `{courseId, planId, date, plannedEpisodes, budgetEpisodes}`。正常生成永不产生；只由移动、加餐或历史 blocked 造成。
- `GLOBAL_DAILY_OVERLOAD`：全库软警告，详情与计算规则见 §12.2。
- `EXTRA_TARGET_MOVED_TO_WORKDAY`：仅加餐；`details={targetDate, firstWorkday, firstDayCapacity}`。`targetDate` 仍是上海今天，实际任务落在 `firstWorkday`；前端必须用后者解释日期。
- `SOURCE_DAY_UNDERFILLED`：仅向后移动且 `sourceDate >= 上海今天`；`details={sourceDate, targetDate, remainingEpisodeCount, capacity, dailyEpisodes}`。它提示源日没有被目标日回填，不是错误，不阻断 apply；逾期任务后移不产生过去源日的无意义警告。

`EXTRA_TARGET_MOVED_TO_WORKDAY` 与 `SOURCE_DAY_UNDERFILLED` 属于 schedule 服务的 `ScheduleWarning.code`（字符串），当前未并入日查询的 `WarningCode` 联合类型；前端按 `code` 字符串展示即可，不得因此忽略。

`DAILY_OVERLOAD` 与 `DAILY_EPISODE_OVERLOAD` 不阻断移动/加餐 apply、保存或重排；它们只暴露日期实际值超过单课程预算/集数上限。

### 12.2 全局软警告

- 设置项 `globalDailyMinutesWarning`：整数分钟，默认 480，范围 60..1440；`null` 表示关闭。由后端读取并计算，前端不得自行判定。
- 统计集合：所有非软删除课程、所有计划、所有非 superseded 的 `pending`/`done`/`skipped` 任务（含 blocked）；按 `scheduled_date = date` 汇总 `plannedMinutes`。软删除课程不计入。
- 当设置非 `null` 且 `plannedMinutes > warningMinutes` 时，`GET /day/{date}` 的 `data.warnings[]` 恰好返回一次 `GLOBAL_DAILY_OVERLOAD`，`details` 为 `{date, plannedMinutes, warningMinutes, courseCount, planCount}`。`courseCount` / `planCount` 按集合内不同 `courseId` / `planId` 计数。
- `GET /calendar` 每个日期返回 `globalOverloaded: boolean`，判定与上述完全相同；设置关闭时恒为 `false`。
- schedule 预览/apply 响应按 `days[]` 中受影响日期返回全局警告，每个日期最多一次；移动的源日与目标日、加餐的空目标日与实际首日分别判定。
- 全局警告绝不阻断预览、保存、move 或重排，不自动改其他课程，不做跨课程调度，也不改变任何计划参数。
- `plannedMinutes` 是逐任务 `ceil` 后的展示快照；全局阈值按分钟比较，但本地 `DAILY_OVERLOAD` 必须按 `plannedSec` 精确比较。

### 12.3 错误

`INVALID_PLAN_PARAMS`、`START_DATE_IN_PAST`、`NO_PLANNABLE_EPISODES`、`NO_PLANNABLE_SEGMENTS`、`NO_WORKDAYS`、`PLAN_CANNOT_PROGRESS`、`PLAN_TOO_LONG`、`DEADLINE_IMPOSSIBLE`、`DEADLINE_INFEASIBLE`（apply 未确认时）、`UNSUPPORTED_PLAN_COMBINATION`、`NO_ACTIVE_PLAN`、`VERSION_CONFLICT`、`PREVIEW_EXPIRED`、`COVERAGE_MISMATCH`、`UNRESOLVED_OVERLAP`、`TASK_NOT_PENDING`、`MOVE_TO_NON_WORKDAY`、`SOURCE_TOO_LARGE`、`NOT_FOUND`、`VALIDATION_FAILED`、`UNSUPPORTED_MODE`、`TASK_NOT_FOUND`、`COURSE_NOT_FOUND`、`INVALID_TASK_STATE`。

schedule 和历史服务的细分条件通过 `VALIDATION_FAILED.details.reason` 表达：`INSUFFICIENT_PENDING`、`MOVE_TO_PAST`、`MOVE_TO_NON_WORKDAY`、`NO_CHANGE`、`CATCH_UP_REQUIRED`、`NO_WORKDAYS`、`HISTORY_NOT_FOUND`、`EPISODE_NOT_FOUND`、`EPISODE_UNAVAILABLE`、`INVALID_DATE`。不存在的任务/课程仍优先使用 `TASK_NOT_FOUND`/`COURSE_NOT_FOUND`；历史记录不存在统一为 `VALIDATION_FAILED` + `reason="HISTORY_NOT_FOUND"`，没有独立的 `HISTORY_NOT_FOUND` 顶层错误码。

`removeRecord` 接受任意关联任务状态。历史记录不存在时返回 `VALIDATION_FAILED`（`details.reason="HISTORY_NOT_FOUND"`），版本冲突时返回 `VERSION_CONFLICT`，两者均零写入。

同一 `DEADLINE_INFEASIBLE` 在预览是警告、在未确认保存时是错误；文档与接口必须按上下文标注。

## 13. 统计口径

### 13.1 本地观看用时（App 0.2.2 已实现）

- 只读 `watch_records`；不混入任务 `planned_minutes`、`episode_progress.position_sec`、B 站个人观看历史或远端数据。
- 每条记录按 `[start_sec,end_sec)` 处理，并裁剪到所属 `episodes.duration_sec`；空区间、零时长或越界后无有效长度的记录不计。
- 同一 `(courseId,episodeId)` 的观看区间分别对累计、本周、本月做并集；重叠的 `task`/`manual` 或重复记录只计一次。
- 本周为上海时区周一至周日，本月为自然月；三个范围分别按 `watched_on` 过滤后再做并集，不是把总累计简单切分。
- 仅统计未软删除课程；隐藏课程及其记录完全排除。可见但无记录的课程保留并返回 0。
- 输出整数秒；界面可格式化为 `h:mm:ss`，但不得称“精确专注时长”或据此推断专注度。
- 这是 D8 的独立统计口径；下面的“已完成视频秒数”“完成率”“连续天数”等是目标完成度统计，当前未全部实现，不得与本口径混用。

### 13.2 目标完成度与计划统计（未全部实现）

- **已完成视频秒数**：所有 `done` 任务区间的并集长度，按集裁剪到 `duration_sec`；跨计划合并，避免重复。
- **已完成计划分钟**：已完成任务 `planned_minutes` 的固定快照之和，不称“专注时长”。历史完成分钟不因后来修改倍速/笔记系数而重算；按当前参数换算的估值必须另起字段名。
- **完成率**：`done` 任务数 /（`done` + 所有非 superseded `pending`）；分母为 0 时返回 0。`skipped`、`superseded` 不计入分母，单独展示。
- **连续天数**：某日存在任务且没有未解决 pending 时视为完成日；无任务日与休息日不中断；今天尚未完成不立即中断。
- **课程进度**：所有集已完成视频秒数之和 / 所有集时长之和；不可用集保留在分母。
- **剩余分钟**：所有非 superseded pending（含 blocked）的预计分钟之和。
- **历史记录时长**：单条 `watch_records.durationSec = end_sec - start_sec`；任务记录是任务实际区间，manual 是整集区间。单条长度不是“精确专注时长”；统计页必须按同课程同集区间并集计算，不得把任务记录与整集补记逐条相加。
- **整集已看基线**：默认单独展示“已看基线 N 集”，不计入 App 内完成任务数/完成率/连续天数；是否纳入统计仍待确认（见 R1）。

## 14. 测试矩阵

### 14.1 不变量

- I1–I16 每条至少一个测试。
- 随机 1000 组课程/参数：无重叠、无空隙、总秒数守恒、无休息日任务、确定性。
- 重排前后：每个 superseded 区间与映射的新任务区间并集相等。
- `task_supersessions` 的每个 `new_task_id` 只能指向一个旧任务；若尝试把同一新任务映射到两个旧任务，必须拒绝。
- 每个 pending 分支（replan_full、position<=start、部分 split、end<=position）都保留非空 `originTaskId`；只有 unscheduled 段允许为 null。
- 重排或 `defer` 后冻结任务逐字段哈希不变（done/skipped）；`defer` 只允许被重铺 pending 的 `scheduled_date`、`version`、`updated_at` 变化。
- 刷新前后所有 Task 行哈希不变。
- `daily_episodes` 携带非空 `dailyMinutes` 被拒绝；该模式不产生分钟型 `DAILY_OVERLOAD`；多课程同日合计超阈值只产生 `GLOBAL_DAILY_OVERLOAD`，不触发跨课程重排。
- `daily_episodes` 任意工作日 planner 新增 pending 集数不超过 `max(0, dailyEpisodes - 当日 done 的不同 episodeId 数)`；`done` 按 `scheduled_date` 归日，`skipped` 不占额度。
- 3 集/天完成 1 集后改 2 集/天：当天日视图共 2 集（1 done + 1 pending），不会出现 1 done + 2 pending = 3 集；之后每天继续不超过 2 集。
- `defer` 后当天 pending 集数不超过剩余额度；被重铺 pending 全部 `version + 1` 且 `status` 仍为 `pending`；旧版本重试返回 `VERSION_CONFLICT` 且零写入。
- 同视频两门课：Episode ID 不同、视频键相同、进度互不影响。
- split 策略产生的 done 前缀计入统计，且不造成重复；replan_full 不产生未确认完成。
- 守卫耗尽必抛错，不返回部分计划。
- 统一输入：修改计划参数不会为 done/skipped 区间生成新任务。
- 新增集/时长增加尾部/历史空洞都会进入 `unscheduled`，即使 pending 数为 0 也能重排。
- blocked pending 不进入 planner、不被 supersede、不出现在覆盖率分母；恢复 Episode 后可重新接管。
- `DAILY_OVERLOAD` 只按 `(courseId, planId)` 的 `plannedSec > budgetSec` 判定；逐任务 `ceil` 的 `plannedMinutes` 合计超 `budgetMinutes` 但秒数未超时，不得误报。
- `DAILY_EPISODE_OVERLOAD` 只统计不同 `episodeId`；同一集的多个任务不得重复计集。
- 全局阈值默认 480、`null` 关闭；全库合计只提示，不改变任何 plan/task，也不阻断任何写操作。
- 加餐 `count=1` 与 `count=50` 边界可用，`0/51/1.5/NaN` 拒绝；pending 不足返回 `INSUFFICIENT_PENDING` 且零写入；首日容量只叠加一次，后续日恢复基准。
- 今天为休息日/skipDate 时加餐 `targetDate` 仍为今天，`firstWorkday` 为下一工作日，`days` 可含空的今天条目并返回正确警告。
- 移动只调整 pending 任务日期；done/skipped/superseded 逐字段不变；目标日桶允许超基准；后续 pending 从目标日后第一个工作日按基准重铺；向后移动触发 `SOURCE_DAY_UNDERFILLED` 时 source 日不回填。
- 移动交互验收：点按 pending 卡不移动、不长按不进入选中态；长按约 350ms 才选中；选中后可取消；点目标日期“移到这里”直接执行，无移动预览层或二次确认；成功后显示刷新后的结果与成功提示。
- schedule 的 `changedTaskIds` 只包含日期实际变化的任务，`affectedTaskCount` 等于实际改期任务数；日期未变的 pending 不更新 `version`/`updated_at`、不写事件；`changedTaskIds` 为空时 apply 成功但零写入、课程版本不变；重复 apply 同一 `changeId` 返回 `PREVIEW_EXPIRED`。
- 历史范围 62 天成功、63 天和倒序拒绝；空日期返回 `entries=[]`；软删除课程默认不出现。
- 手动补记只接受整集、可用、非零时长、日期 `2000-01-01..上海今天`；重复完整记录返回已有记录且不递增课程版本；task 完整记录也可能被幂等返回。
- 观看用时统计：空库日期边界正确；跨越历史/本周/本月的记录分别汇总；同集重叠 task/manual 区间并集去重并裁剪集时长；零记录课程保留、隐藏课程排除；排序稳定；调用前后 `watch_records`/`tasks`/`courses` 不变。
- 新增 manual 或删除任一记录递增课程版本并在 active plan 下置 `plan_stale=1`；`updateDate` 只改历史行，不递增课程版本、不改任务、不改 `plan_stale`。删除 task 记录时，只有关联任务当前仍为 `done` 才在同事务恢复 pending、清空完成字段、任务 `version + 1` 并返回 `taskRestored=true`；manual 删除返回 `taskRestored=false`，不修改任务。
- `removeRecord` 按 I16 处理各类任务状态，不能因任务状态返回 `INVALID_TASK_STATE`。重复删除已移除的历史记录时返回 `HISTORY_NOT_FOUND`（`VALIDATION_FAILED.details.reason`），不得再次递增课程版本。
- 只有 `source=manual` 且精确覆盖 `[0,duration)` 的记录派生 `watchedCompletely`；task 完成记录、部分区间、`position_sec` 均不得触发整集跳过。
- 整集基线重排时跳过该集且不生成替代映射；删除 manual 补记后该集未覆盖区间重新进入计划；新增/删除 manual 补记本身不自动改 tasks，删除 task 记录则按 I16 仅在任务仍 `done` 时恢复任务，否则只删历史。

### 14.2 黄金用例

1. 单集 90 分钟、每天 45 分钟 -> 2 天，两个 45 分钟段。
2. 单集 61 秒、每天 60 秒 -> 60 秒 + 1 秒尾段保留。
3. 30 秒 + 120 秒，每天 60 秒 -> 第 1 天 30 秒、第 2 天 60 秒、第 3 天 60 秒；不为了填满预算，把下一集切成新的 30 秒段。
4. 每天 2 集、遇 3 小时 1 分超长集 -> 当天 2 集，`LONG_EPISODE`。
5. 截止 10 天、剩余 20 小时、上限 90 分钟 -> 不可行，超期任务标 overdue。
6. 刷新新增 2 集 -> 不自动入计划，`plan_stale=1`，Task 行不变。
7. 时长 60 缩到 40 分钟，任务 [0,50) -> 裁剪为 [0,40) 重排，`TASK_CLIPPED_TO_DURATION`，不写旧行。
8. `split_at_position`：任务 [0,1800)、position=600 -> done [0,600) + pending [600,1800)，统计与覆盖同时正确。
9. `replan_full`：同一输入 -> pending [0,1800) 完整重排，无 done 前缀。
10. 三天未打开，过去 pending -> 重排接管全部可排 pending，从今天开始，旧行仅 superseded。
11. 重排后当天 done 任务 -> 今日页与统计中仍可见。
12. 23:58 预览、00:03 apply -> `PREVIEW_EXPIRED`。
13. 手动课程无 bvid -> 深链为空，不报错。
14. 首次 apply 成功后再次使用同一 `changeId` -> `PREVIEW_EXPIRED`，任务数不增。预览后使课程版本变化，首次 apply 返回 `VERSION_CONFLICT` 且零写入，再次用同一 `changeId` apply -> `PREVIEW_EXPIRED`；两种情况都必须重新预览。
15. restWeekdays 全选 -> `NO_WORKDAYS`；极端参数导致超长 -> `PLAN_TOO_LONG`。
16. 第 1–5 集 done、6–10 集 pending，只改每日分钟数 -> 预览不得为 1–5 集生成任何任务。
17. 全部集 done 后刷新新增 2 集 -> reschedule 以 `unscheduled` 纳入新集，不返回 `NO_PLANNABLE_SEGMENTS`。
18. pending 所在集被删除 -> 任务保留 pending + `blockedReason`；其余内容仍可重排。
19. pending 所在集被排除 -> 任务 blocked，不进入新计划；用户 skip 后恢复。
20. 时长 60 缩到 40，任务 [45,60) -> 整体 blocked，`DURATION_CHANGED`。
21. 集数模式：第 1 集已完成一半 -> 剩余段按 1 集计入当天，不跨天。
22. archived plan 中 reopen 的 pending -> 今天页可见，统计剩余分钟包含它。
23. 刷新新增/时长变化 -> `plan_stale=1`；重排成功 -> 0。
24. split 预览显示 `splitDoneTasks` 数量与分钟；apply 后 done 前缀可查询。
25. 旧 pending `[0,2700)+[2700,5400)`、position=3000 -> 逐任务处理：任务 1 报 FULLY_PASSED 并保留 pending；任务 2 生成 done `[2700,3000)` + pending `[3000,5400)`；不得生成跨任务的 done `[0,3000)`。
26. 旧 pending `[0,1800)` + unscheduled `[1800,3600)` -> 即使同一天，也必须保留 1800 边界，生成两个任务；不得合并成 `[0,3600)`。
27. 时长 3600→2400、任务 `[0,3000)` -> 不是 blocked，按 `[0,2400)` 裁剪重排，旧任务以 `DURATION_CLIPPED` supersede；任务 `[45,60)` 才是 `DURATION_CHANGED`。
28. 分钟模式 blocked 180 分钟 + 新计划 90 分钟同日 -> `/day` 返回 `DAILY_OVERLOAD`，details 含精确秒，但 planner 不把 blocked 纳入预算。
29. 无可用工作日且 deadline 早于开始日期 -> 先返回 `NO_WORKDAYS`，不是 `DEADLINE_IMPOSSIBLE`。
30. `daily_episodes` 同时传 `dailyMinutes=90` -> 返回 `INVALID_PLAN_PARAMS`，不把时间当第二硬约束。
31. 导出后清空本地库再导入 -> `task_supersessions` 新旧映射、计划、任务、进度与统计逐字段一致。
32. 时长缩到 40、任务 `[45,60)` -> `resumeSec=null`、深链为 null，不生成 `t=45`。
33. 新任务 X 同时由 A、B 两个旧任务映射 -> 数据库唯一约束或服务层校验拒绝，不能写入。
34. 已有任务的课程传过去的 `startDate` -> 生效值为今天，仅 `START_DATE_IGNORED` 警告；首次计划才返回 `START_DATE_IN_PAST`。
35. 同时不可用、零时长且被排除的集 -> 任务只派生 `blockedReason=EPISODE_UNAVAILABLE`，不因字段检查顺序产生不同展示。
36. 预览后 move 一个相关任务或更新 `episode_progress`，再 apply -> `PREVIEW_EXPIRED`；不能只靠课程版本判断。
37. 剩余 1200 分钟、10 个工作日、`maxDailyMinutes=90` -> 全局 `required=120`；预览 `feasible=false`、`requiredDailyMinutes=120`，按 90 分钟生成超期任务，不得返回 null。
38. 数据库直插 `mode='daily_episodes'` + 非空 `daily_minutes`，或 `mode='deadline'` 缺少 `max_daily_minutes` -> 均被表级 CHECK 拒绝。
39. 分钟模式预算 5400 秒，20 个 269 秒任务同计划同日 -> `plannedSec=5380 <= 5400`，即使 `plannedMinutes` 合计 100 分钟大于 90，也不得返回 `DAILY_OVERLOAD`。
40. 集数模式每天 2 集，历史 blocked 任务留在某日且该日另有 2 集新任务 -> 返回 `DAILY_EPISODE_OVERLOAD`（3 集），不返回 `DAILY_OVERLOAD`；move 不被阻断。
41. 3 门课同日合计 481 分钟、阈值 480 -> `/day` 返回一次 `GLOBAL_DAILY_OVERLOAD`，`/calendar` 当日 `globalOverloaded=true`，预览/保存/move/重排均不被阻断；阈值设为 `null` 时不再告警且 `globalOverloaded=false`。
42. 集数模式 move 到已有 2 集的目标日、被移动任务属于新集 -> 目标日 `plannedEpisodes=3`、`budgetEpisodes=2`，move 成功并返回源日/目标日 totals 与 `DAILY_EPISODE_OVERLOAD`。
43. 3 集/天完成第 1 集后改为 2 集/天 -> 当天 day 为 ep1 done + ep2 pending（共 2 集）；ep3、ep4 落次日，`finishDate` 按新队列计算，ep1 完成行不删除、不改写。
44. 每天 2 集，今天 ep1、ep2；对 ep1 执行 `defer` -> ep1 到 pending 队尾，今天变为 ep2、ep3，后续日期按顺序补齐，所有被重铺 pending `version + 1`。
45. 今天已 done 1 集、当前计划 2 集/天；`defer` 后今天只补 1 个 pending（1 done + 1 pending）；若今天 2 集均已 done，所有被顺延 pending 从下一个工作日开始，今日完成记录保持原样。
46. 每天 2 集、今天 1 集 done、加餐 1 集 -> 首日容量 3，今天实际 2 个 pending + 1 个 done，`overBy=1`；次日恢复 2 集基准，`dailyEpisodes` 仍为 2。
47. 今天为休息日、加餐 2 集 -> `targetDate=今天`、`firstWorkday=下一工作日`、`days` 含空的今天；任务只落在 `firstWorkday`，并返回 `EXTRA_TARGET_MOVED_TO_WORKDAY`。
48. 7 个 pending、每天 3 集；把第 2 天任务移到第 1 天 -> 第 1 天桶 4 集（超基准 1），第 2 天之后从下一工作日按 3 集重铺；done/skipped 不变，只有日期实际变化的 pending `version + 1` 并写事件，日期未变的 pending 不更新版本/时间、不写事件。
49. 每天 3 集、源日原 3 集；把源日一个任务移到更晚日期且没有回填 -> 源日剩 2 个 pending，返回 `SOURCE_DAY_UNDERFILLED`，details 为 `remainingEpisodeCount=2, capacity=3`。
50. 无 `CATCH_UP_REQUIRED` 时，移动目标日为休息日/skipDate/过去日期 -> 分别返回 `MOVE_TO_NON_WORKDAY`/`MOVE_TO_PAST`，零写入；目标等于原日期返回 `NO_CHANGE`。若课程存在可顺延逾期 pending（包括被移动任务本身已逾期），`previewMove` 返回 `CATCH_UP_REQUIRED` 且零写入；blocked 逾期 pending 不触发该 guard。
51. 预览后完成任务或修改 `episode_progress` 再 apply -> `PREVIEW_EXPIRED`；课程版本变化 -> `VERSION_CONFLICT`；两种失败都零写入，旧 `changeId` 不能再次使用。
52. 手动补记第 1 集整集、每天 2 集重排 94 集课程 -> 第 1 集无新任务，计划从第 2 集开始；删除补记后再重排 -> 第 1 集重新进入计划。
53. 只完成第 1 集的一个任务、未手动补记整集 -> 下一次重排不得把第 1 集判为整集已看，未覆盖区间仍进入计划。
54. 修改 task 历史记录日期 -> `watch_records.watched_on` 改变、record `version + 1`，但 `tasks` 行与 `courses.version` 不变；删除该任务仍为 `done` 的 task 记录 -> 成功 `{removed:true,taskRestored:true}`，记录删除、任务恢复 pending、完成字段清空、任务与课程版本各 `+1`，active plan 标记 stale。
55. 删除 manual 记录 -> 成功 `{removed:true,taskRestored:false}`，记录删除、课程版本 `+1`；tasks 行不变，重新预览后该集可恢复。
56. task 记录关联任务当前为 `pending`、`skipped` 或 `superseded` -> 删除成功 `{removed:true,taskRestored:false}`，记录删除、课程版本 `+1`、active plan stale，任务行逐字段不变。
57. task 记录关联任务不存在 -> 仍删除记录并成功 `{removed:true,taskRestored:false}`，不修改任何任务，课程版本 `+1`、active plan stale；`INVALID_TASK_STATE` 不适用于 `removeRecord`。
58. 已归档计划中的 task 记录关联任务仍为 `done` -> 删除成功 `{removed:true,taskRestored:true}`，任务恢复 pending；下一次预览/apply 可接管该任务。
59. 删除仍为 done 的 task 历史并恢复其任务为 pending 后重新预览 -> 对应集与未完成区间重新进入计划，不得因曾存在 task 记录继续跳过。

## 15. 本轮 P0 修订对照

| 评审问题 | 修订 |
|---|---|
| `bvid:page` 主键冲突 | Episode 改 UUID 主键 + 课程内 `video_key` 唯一；同视频跨课程独立进度 |
| position 裁剪破坏覆盖/统计 | 取消静默裁剪；引入 `positionPolicy`，split 时生成 done 前缀，replan_full 保持完整区间 |
| 重排后今日页丢完成记录 | 可见性规则改为跨计划合并 done/skipped，不再只看 active plan |
| 过去 pending 永久滞留 | 重排接管全部可排 pending（含过去），旧行仅置 superseded；blocked 任务保留；刷新不写历史任务 |
| 守卫耗尽静默截断 | 循环耗尽抛 `PLAN_TOO_LONG`，并补 `NO_WORKDAYS` |
| 已有课程改计划会重排已完成内容 | 统一 `buildPlanState`；done/skipped 永不进入 planner，只排 pending + 未排期空隙 |
| 新增集/已学完课程无法重排 | `unscheduled` 覆盖新增集与时长尾部；`NO_PLANNABLE_SEGMENTS` 只在无任何可排内容时返回 |
| 不可用/缩短/排除集的 pending 无法闭合 | blocked pending 保留 pending，不接管、不计覆盖；缩短可排部分裁剪后重排 |
| 集数模式仍被时间约束或误发分钟告警 | `dailyEpisodes` 唯一硬约束，`dailyMinutes=null`，时间仅展示；新增 `DAILY_EPISODE_OVERLOAD` |
| 多课程合计超时缺少产品语义 | 每课程预算保持硬约束；新增后端 `globalDailyMinutesWarning` 与 `GLOBAL_DAILY_OVERLOAD`，只提示、不阻断、不跨课程调度 |
| 平台、加密与备份边界未定 | v1 仅 Android；不启用 SQLCipher/整库加密；关闭自动备份；明文导出前必须提示 |
| 原 `move` 只改单行、无法表达目标日超载后的队列重铺 | 改为 active `daily_episodes` 的显式移动 `previewMove`/`apply`：pending-only、目标日桶允许超基准、目标日后的 pending 按基准重铺、源日欠载 warning；不新建 PlanVersion、不改 `dailyEpisodes` |
| 缺少“今天多学几集”但不想改计划的产品动作 | 新增加餐：`1..50` 集只在今天/下一工作日叠加一次性容量，后续恢复基准；预览/apply、超集数只告警 |
| 已看内容只能靠重排位置推断，任务完成又被误当整集已看 | 新增 `watch_records` 与可编辑历史；只有 manual 完整整集记录派生 `watchedCompletely`，task 记录和 position 不升级；所有记录可删，删除始终移除历史并置 stale，只有关联任务当前仍为 done 时才恢复 pending；新增/删除不自动重排，需用户重新预览/apply |

同时修复的 P1：移除 `fromDate` 缺口、刷新不建计划、deadline 警告/错误分场景、deadline 搜索上界与 `requiredDailyMinutes` 口径、集数模式超长阈值、startDate 规则、手动课程契约、续播深链、移除批量完成、补齐 apply DTO、move 与 skipDates 对齐、计划模式字段的数据库互斥约束。

## 16. 仍需产品确认

1. 同一视频在两门课时是否应共享续播位置。当前独立，后续可加 `video_progress`。
2. 是否在 v1.1 提供“批量完成已看段落”的独立接口。v1 逐任务操作。
3. 删除课程是否保留学习历史。当前软删除保留，默认不展示。
4. 集数模式是否需要截止日期。当前不支持（后续另行决策）。
5. 部分观看位置（“看到第 X 秒”）是否升级为基线、如何与整集基线并存；当前不支持，只能整集补记或重新选择 `split_at_position`。
6. 整集已看基线是否计入完成率、连续天数或学习分钟；当前建议独立展示，不计入 App 内完成统计。

D1–D3（集数硬/时间软、每课程预算与全局软警告、Android-only 与暂不加密）、D4（React Native + TypeScript + 同进程后端）、D5（Expo + expo-sqlite + 共享 planner-core）、D6（显式加餐/移动（调整日期））、D7（可编辑历史/整集已看基线）与 D8（本地观看用时统计）已确认，不再属于待确认项；D4/D5 仅改变实现方式，不改变本规约的排期算法或 D1–D3 语义。详见 `product-decisions.md` v1.6。
