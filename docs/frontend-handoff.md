# 前端对接清单：按钮、状态与接口

版本 v0.12 · 2026-12-02 · 对应 API Draft v0.22（产品决策 v1.6，含 D6/D7/D8；排期规约 v0.13）

前端可以自由设计视觉和交互，但必须保留本文列出的**动作、状态和边界**。产品边界以 `product-decisions.md` v1.6 为准，业务规则以 `schedule-spec.md` v0.13 为准，接口细节以 `api-contract.md` Draft v0.22 为准。

**当前实现状态**：App 0.2.1 已实现底部导航“学习 / 课程 / 日历 / 统计”、顶部课程分页（`01 / 02 / 03 / +`，与课程大卡同处 `courseDeck` 白卡）、一页只显示当前课程、独立课程库、单视频导入、公开收藏夹批量导入、课程刷新预览/应用、课程软隐藏与恢复、计划预览/apply、今日任务、历史月度日历/补记/改期/删除、补记课程下拉与补记单集目录选择、加餐预览/apply 与调整日期/移动（长按选中后点“移到这里”直接执行），以及基于本地观看记录的全部/分课程累计、本周、本月用时统计。设置页、导入/导出仍未交付；本轮已完成代码与桌面构建验证，但收藏夹真实账号/真机交互仍需验收。

## 0. 五条硬约束

1. **前端不做业务决策。** 不计算每日预算、不拆分视频区间、不推导完成状态、不把播放位置当完成，也不自行判定本地超载或全局超阈值。
2. **结构性写操作必须“预览 → 用户确认 → apply”。** 包括首次生成计划、编辑计划、重新排期、加餐、刷新差异应用、导入恢复。移动（Move）是例外：用户长按 pending 卡约 350ms 选中后点目标日“移到这里”直接执行，不弹移动预览或确认层；前端在这一次操作内部调用 `previewMove` → `apply` 完成校验和原子写入。不得把加餐做成即时写库。
3. **更新/删除既有资源（单用户设置除外）带 `expectedVersion`。** 目标契约要求所有写操作携带逻辑幂等键，但当前 v1 同进程实现尚未接入通用 `Idempotency-Key` 重放缓存；幂等键属于未来 HTTP 适配器语义，不能代替 `changeId`。历史改期/删除使用 `watch_records.version`，不是课程或任务版本。当前 App 0.2.1 在历史改期/删除遇到 `VERSION_CONFLICT` 时只在对应卡片显示错误，不自动重拉历史或重新预览；后续（未实现）才要求冲突后重新拉详情、重新预览，并使用新的 `expectedVersion`、`changeId` 和幂等键。
4. **预览凭证 `changeId` 是进程内一次性 token。** 命中 token 的 apply 会先消费它，再执行业务校验和事务；成功、校验失败或事务回滚后都不能复用，必须重新预览。参数改变、跨过午夜、版本变化后也必须重新预览。
5. **前端不直接请求 B 站。** 解析、限流、错误映射都在后端；播放只使用服务端返回的 `appScheme` 或 `playUrl`。

## 0.1 v1 平台与数据边界

- **仅 Android。** v1 的页面、验收、发布与恢复流程只覆盖 Android；iOS/iPadOS 明确推迟，不得写成 v1 交付项。iOS Keychain、卸载重装、换机恢复等从 v1 移除或标为 deferred。
- **不登录。** v1 不提供可用的登录、退出登录、检查登录状态或 Cookie 输入入口；不保存 Cookie/账号凭据。
- **本地数据仍是个人数据。** 课程标题、任务、学习记录即使不登录也属于个人数据，导入、导出、诊断与日志都必须按个人数据对待。
- **数据库未做应用层加密。** v1 不使用 SQLCipher/整库加密，依赖 Android 应用沙箱与系统文件级加密；界面和宣传不得写“数据库已加密”。
- **备份为明文。** JSON 与 SQLite 导出均未加密；用户点击导出时，必须先显示“备份未加密，请自行保管”并取得确认，才能保存或分享文件。
- **关闭自动备份。** v1 `allowBackup=false`，只支持显式导出/导入；没有自动云备份、跨设备恢复或 iOS 恢复流程。
- **学习历史是个人数据。** `watch_records` 保存任务完成与手动补记；它与课程标题、任务一样属于本地个人数据。v1 不请求、不导入 B 站观看历史，整集基线只能由用户手动补记。

## 0.2 Expo 与同进程调用

- v1 客户端为 **Expo（React Native）+ TypeScript**，仅交付 Android；裸 React Native 不采用。
- **Expo Go 仅用于开发调试**：开发阶段扫码即可在真机打开应用，便于快速联调；正式 Android 构建走 **EAS 云构建**，Expo Go 不是发布产物，也不得作为数据安全或 `allowBackup` 配置的验收依据。
- 数据库由 **`expo-sqlite` 的 `openDatabaseSync`** 在应用启动时同步打开，初始化、Repository 与迁移都在后端模块内完成；前端只调用后端 service，不直接 import `expo-sqlite`，也不写 SQL。
- 前端在同一 Expo 应用/同一 JS 运行时中**直接 import 后端 TypeScript service**；不启动独立后端进程、不要求 Token 或本地鉴权，也不存在跨进程调用。
- 后端 import 共享 `planner-core` 执行排期；前端不得复制排期算法，也不得自行推导每日预算、完成状态或超载。
- 下文表格中的“接口”、路径和方法是**逻辑操作与 DTO 边界**，用于稳定调用契约，不是网络请求。进程内调用直接返回等价的 `{ok:true,data}` 或 `{ok:false,error}` 结果。

### 0.3 当前 App 模块边界

- `App.tsx` 负责本地页面导航、工作区读取、来源解析与课程导入、课程切换、滚动和当前页面组合；它不拥有计划预览或今日任务状态机。
- `app/hooks/usePlanEditor.ts` 负责计划预览/apply、每天集数输入与步进器、`planPreview`/`planApplyResult`/`planError`，以及课程切换或任务刷新后的未应用预览失效；apply 前拒绝 `coverageOk=false` 或 `courseId` 与当前课程不一致的预览。
- `app/hooks/useTodayTasks.ts` 负责 complete/defer、自动顺延、顺序缺口恢复、视频打开、今日/顺序提示和工作台刷新 token；任务动作后的工作区与课程刷新也在该 hook 内完成。
- 两个 hook 需要互相回调：`App.tsx` 先建立 ref，再让 `useTodayTasks` 通过 ref 调用 `usePlanEditor.resetPlanFlow` 与 `invalidateUnappliedPreview`，并在 `useLayoutEffect` 中更新这两个 ref，避免 hook 循环依赖。不得在页面或组件中复制这两组状态。

## 1. 前端需要向后端提供的“握手信息”

后端不需要前端画界面，但需要前端在调用时提供这些上下文：

| 上下文 | 用在哪里 | 说明 |
|---|---|---|
| `courseId` | 课程详情、计划、刷新、重排 | 不透明字符串，不要解析 |
| `episodeId` | 集编辑、任务跳转 | 不透明字符串 |
| `taskId` | 完成、队列顺延、移动、恢复 | 不透明字符串 |
| `recordId` | 历史改期/删除 | `HistoryEntryDTO.id`，不是 `taskId` |
| `watchedOn` | 历史补记/改期 | `YYYY-MM-DD`，`2000-01-01..北京时间今天` |
| `planId` / `planVersion` | 计划编辑、重排预览 | 计划版本不可复用 |
| `expectedVersion` | 更新/删除既有资源 | 课程级写用 `courses.version`，所有任务动作（含 `progress`）用 `tasks.version`；设置、创建课程和整库导入不用 |
| `expectedVersion`（历史） | 历史改期/删除 | `watch_records.version`；不要传 `courses.version` |
| `changeId` | plan/reschedule/schedule/refresh/import apply | 预览返回，绑定参数与日期 |
| `positionPolicy` | 编辑已有计划、重排 | 必须由用户显式选择 |
| `includeVideoKeys` | 导入课程时选集 | 只传用户勾选的 `videoKey`；空数组表示排除全部；与 `POST /courses` 字段同名 |
| `taskAction` | 任务操作 | `progress` / `complete` / `defer` / `skip`；`reopen` 为未来契约，当前 backend/UI 未实现；v1 不含即时 `move` |
| `count` | 加餐 | 整数 `1..50`，只对 active `daily_episodes` |
| `targetDate` | 移动（调整日期） | `YYYY-MM-DD`，不得早于今天，必须是工作日且非 `skipDates` |
| `acceptOverdue` | 截止日期不可行的保存 | 用户勾选后才能为 `true` |
| `importFile` | 恢复备份 | 文件选择器返回的本地文件 |

平台能力需要预留：

- 以上能力只实现 Android 版本；v1 不交付 iOS 对应实现。
- 外部深链打开：优先 `appScheme`，失败回退 `playUrl`，再失败提供“复制链接”。
- 文件选择/保存：导出 JSON 或 SQLite 快照、导入备份。
- 本地通知（可选）：只做提醒，不依赖后端定时任务。
- 剪贴板：粘贴课程链接、复制播放链接。
- 无网络状态：今日页、已缓存课程和本地计划/任务写操作可用；解析、展开、刷新等依赖 B 站元数据的操作禁用，并说明离线原因。

## 2. 页面与按钮

下文表中“接口”列表示逻辑操作及契约路径；v1 由前端直接 import 同应用内的后端 service 完成，不是网络请求。

### 2.0 底部导航与课程分页

当前 App 使用底部固定导航，顺序固定：

1. **学习**（`testID="screen-study-tab"`，默认选中）：顶部课程分页 `01 / 02 / 03 / +`（`testID="course-pager"`，课程项 `course-pager-option-{courseId}`，添加入口 `course-pager-add`）与课程大卡同属一个 `courseDeck` 白卡，页签位于卡片顶部，页签与卡片之间不得出现白色接缝。一页只显示当前课程的大卡、学习计划、`ScheduleWorkbench` 和今日任务卡；不显示其他课程的任务或导入表单。
2. **课程**（`testID="screen-courses-tab"`）：本地课程库（`testID="course-library"`，课程项 `course-library-item-{courseId}`），包含全部课程列表和添加课程表单。点击课程会切换当前课程并回到学习页；`+` 也进入此页。
3. **日历**（`testID="screen-calendar-tab"`）：历史月历，挂载 `HistoryCalendar`。
4. **统计**（`testID="screen-stats-tab"`）：挂载 `StatsScreen`，展示全部课程累计、本周、本月，以及每门可见课程的累计、本周、本月用时。

- 四个页面使用本地状态切换，无路由/返回栈；加载中或初始化失败时不显示底部导航。
- 切换课程时通过后端 `courses.get(courseId)` 重新读取详情，并重置每天集数输入与计划预览；不能在详情未返回前复用上一门课程的数据。
- 课程页码在本次运行中使用既有顺序合并新摘要，避免应用计划/加餐后因 `updated_at` 变化而换页；冷启动仍按后端 `courses.list()` 的 `updated_at DESC` 顺序，页码可能重排。
- 切换页面会卸载另一分支；重新进入学习日历时月份与选中日期回到当前北京时间月份/今天，不能依赖组件内状态保留。
- 今日任务**不是独立 Tab**，而是学习页当前课程内的今日任务卡；日历也不是任务日历，而是观看历史。不要把两者混写。

### 2.1 今日学习（学习页当前课程的今日任务卡）

数据来源：`GET /day/{date}`。不要自行按 active plan 拼接任务。

当前 App 0.2.1 的学习页按课程分页，因此今日任务卡只展示 `task.courseId === 当前课程 id` 的任务；待完成数、计划分钟和已完成数也基于该过滤结果计算，不能把全局 `day.totals` 直接展示成某门课的数字。若其他课程当天也有待办，可提示“其他课程今日另有 N 项”，但不展示其任务详情。

任务卡片必须显示：课程名、集序号/标题、`startSec–endSec`、`plannedMinutes`、状态、`blockedReason`（如有）、`resumeSec`。

**今日计数**：今日任务区必须分别显示“待完成 N 集/个”和“已完成 M 集/个”。当前单课程页的待完成数按课程过滤后的 `status=pending` 条数计算，已完成数按课程过滤后的 `status=done` 条数计算；`day.totals` 只适合全库概览，不能直接冒充单课程数字。`taskCount` 包含当天历史完成/跳过记录，**不得**当作“今日计划 N 集”或每日集数。若一集可能拆成多个任务段，文案用“个”更准确；只有确认每集单任务时才写“集”。

| 按钮/动作 | 何时可用 | 接口 | 关键行为 |
|---|---|---|---|
| 开始学习 | 任务为 pending/done 且有链接 | 无写接口 | 打开 `appScheme`，失败回退 `playUrl`；两者都为空时显示“无链接”，不阻断完成/顺延 |
| 记录进度 | pending | `PATCH /tasks/{id}` + `progress` | 输入当前秒数；只更新续播位置，不自动完成；done/skipped 冻结，未来 `reopen` 未实现 |
| 看完了 | pending | `PATCH /tasks/{id}` + `complete` | 可带 `positionSec`；完成后任务进入 done，计入完成记录 |
| 跳过（队列顺延） | active `daily_episodes` 计划的 pending | `PATCH /tasks/{id}` + `defer` | 不带原因；把本集排到 pending 队尾，下一集补进今天，任务状态仍为 pending；不是终态放弃，不写 `skipReason`，不计入完成或跳过 |
| 从第 N 集继续 | `CourseDetail.sequenceGap.repair.kind="restore_task"` | `backend.tasks.restoreSequenceGap(taskId, taskVersion)` | 原生二次确认后只把该 pending 任务移到队首并重铺；随后刷新课程与日程板，不修改 `dailyEpisodes`，不调用 `defer` |
| 调整日期 / 移动（Move） | active `daily_episodes` 的 pending | 长按选中后点目标日“移到这里”；前端内部 `backend.schedule.previewMove(taskId,targetDate)` → `backend.schedule.apply(preview.changeId, preview.courseVersion)` | 不展示移动预览或确认层，点按即直接执行；点按任务卡不移动，长按约 350ms 才选中，可取消选择；目标日桶可超基准，后续 pending 按基准重铺；存在可顺延逾期 pending 时内部 `previewMove` 返回 `CATCH_UP_REQUIRED`，前端自动 catch-up 一次后提示重新长按选中并选择新日期；不得调用即时 `PATCH move` |
| 恢复（未来契约，当前 backend/UI 未实现） | done/skipped | `PATCH /tasks/{id}` + `reopen` | 未来恢复为 pending；当前修正“看完了”走删除 task 历史记录，且仅在任务仍 done 时恢复 |
| 重新排期 | 有 active plan，且已确定课程 | `POST /courses/{id}/reschedule/preview` | 今日页有多门课时必须先选课程；进入重排流程后必须选 `positionPolicy` |
| 日期前后切换 | 始终 | `GET /day/{date}` | 操作失败保留旧数据并显示重试 |
| 刷新 | 始终 | `GET /day/{date}` | 普通读取只读、不重置任务状态；手动“刷新今日任务”先在显式维护入口执行一次 catch-up，再用返回的 `today` 读取当天视图 |

**记录进度后的提示**：如果响应带 `passedPendingTasks`，显示“你已看到 X，是否将对应任务标记完成？”并逐条提供“标记完成/暂不”，**不要批量自动完成**。

**终态跳过**：后端仍保留 `skip`（`pending -> skipped`），表示“决定不看该区间”，进入终态且不再回到队列。当前手机端**不提供**终态跳过入口；“跳过”按钮固定映射 `defer`。不要因为按钮文案相同就把 `defer` 写成 `skip`，也不要在当前验收中要求终态跳过。

**blocked 任务**：显示原因，并提供“看完了”（用户确认已在别处看过）动作；当前手机端“跳过”仍调用 `defer`，不是终态 `skip`。不要提供“强行开始”或“自动修复”按钮。修复集状态后通过重排重新接管。

**写操作后的页面更新**：`complete`/`defer` 后必须重新读取工作区和今日视图；`defer` 会重铺整条 pending 队列并改动多个日期，不能只按返回的 `task` 在本地移动一张卡片。加餐 apply 或移动内部 apply 成功后必须用 `ScheduleApplyDTO` 刷新整个日程工作台，再刷新工作区/今日卡；不要只改一张卡片或按 `changedTaskIds` 猜日期。

**自动顺延积压**：`readWorkspace`/`refreshWorkspace` 是普通读取，不做任何写入，也不隐式 catch-up；`backend.day.get()`、`courses.list/get()` 同样只读。自动顺延 `backend.tasks.catchUpOverdue()` 只允许在显式维护入口调用：App 启动时由 `catchUpAndReadWorkspace` 先 catch-up，并严格用返回的 `today` 读取当天视图；进入“学习”页且跨日；App 从后台回前台且跨日；手动“刷新今日任务”；`updateTask` 在 `complete`/`defer` 成功后、读取当天视图前 best-effort 调用；移动内部 `previewMove` 返回 `CATCH_UP_REQUIRED` 后执行一次显式恢复（不自动重试）。catch-up 成功后必须用本次返回的 `catchUp.today` 读取 `day`，不得再次调用 `shanghaiToday()`；仅当 catch-up 失败、没有结果时，`updateTask` 才可按当前上海日期执行 best-effort 刷新。恢复隐藏课程等普通刷新不触发 catch-up。自动顺延只重铺 active `daily_episodes` 计划中可顺延的 pending，blocked 行与 done/skipped 历史冻结。`skippedPlans` 必填：某计划同集有多个可顺延 pending 时按 `DUPLICATE_PENDING_EPISODE` 跳过该计划、其他计划照常；`INVALID_PLAN_CONFIG` 同样跳过（含休息日或 `skipDates` 覆盖全部可用日期）。Today 页顶部用课程名显示紧凑提示，不展示内部 ID。页面只需随后读取的 `day`/workspace 数据，不自行合并或多处重复调用。

**任务动作后自动顺延失败**：`complete`/`defer` 成功后的 catch-up 是 best-effort。catch-up 失败仍必须继续读取当天视图并刷新 workspace，最终提示“任务已保存，但自动顺延失败：…”，不能把已落库的动作误报为失败。任务动作本身失败仍显示原错误且不刷新成成功；随后 `day.get` 失败必须显示“刷新今日任务失败：…”，不得吞掉刷新错误。

**顺序缺口横幅**：课程详情返回 `sequenceGap` 时，在当前课程 hero 区、plan-stale 警告之前显示紧凑提示，容器 `testID="sequence-gap-banner"`。`repair.kind="restore_task"` 时按钮 `testID="sequence-gap-restore-button"` 文案为“从第 N 集继续”；点击后必须使用原生 Alert 二次确认，确认后调用 `backend.tasks.restoreSequenceGap(repair.taskId, repair.taskVersion)`，再 `refreshWorkspace` 并让日程工作台重新加载，不能修改 `dailyEpisodes` 输入。`repair.kind="replan"` 时显示“需要重新排期”，按钮 `testID="sequence-gap-replan-button"` 只能调用既有 `previewPlan()` 进入预览，不得自动 apply。错误使用既有 `ErrorNotice` 或同位置清晰错误；后端动作失败显示动作错误，动作成功但课程刷新失败显示“顺序已恢复，但刷新课程数据失败…”，不能误报恢复失败。

**顺序缺口检测语义**：只对 active `daily_episodes` 且存在 pending 的计划检测。队首按既有 pending 稳定排序取第一条；检查序号更小且可排的 Episode。完整 manual `[0,duration)` 记录，或 done/skipped 非 superseded 任务区间完整覆盖，视为已解决。第一个未解决集的修复提示：恰有一个 active-plan pending 任务为 `restore_task`，零个为 `replan/MISSING_TASK`，多个 pending 段为 `replan/MULTIPLE_PENDING_SEGMENTS`。不可用/排除/零时长集不告警；不得在前端自行推断或自动修复。

**任务动作与刷新 token**：`updateTask` 在任务动作成功后、catch-up 后必须同时重读当前课程详情（用于更新 `sequenceGap`）和 day；课程刷新失败要单独提示“刷新当前课程失败…”，仍明确任务已保存。`ScheduleWorkbench` 接收 `refreshToken` 并把它加入日程板 loading effect 依赖，因为顺序修复不会改变 `activePlanId`。父级在顺序修复、任务 complete/defer 刷新、`refreshToday`/catch-up 成功后递增 token。

**本地超载警告**：`GET /day` 与 schedule 预览/apply 中的 `DAILY_OVERLOAD` 只在分钟型计划出现，按 `(courseId, planId)` 展示精确秒与展示分钟；`DAILY_EPISODE_OVERLOAD` 只在集数型计划出现，展示 `plannedEpisodes` / `budgetEpisodes` 与涉及课程/计划。两者都只提示，不撤销加餐/移动、不阻断保存或重排，也不自动改动任务。显式加餐/移动造成的超集数是用户例外，不在前端自动合并；拆集本身不触发该警告，但目标日不同 `episodeId` 数量超限时后端仍返回 `DAILY_EPISODE_OVERLOAD`。

**全局软警告**：`GLOBAL_DAILY_OVERLOAD` 表示全库当日 `plannedMinutes` 超过设置阈值。今日页顶部显示一次非阻断横幅，例如“该日全库计划 520 分钟，超过提醒阈值 480 分钟”；列出 `courseCount`、`planCount`。不提供“一键优化全部课程”，不得自动改其他课程或重排。

当前 App 0.2.1 的课程分页只展示 `details.courseId` 等于当前课程的本地警告；没有 `courseId` 的全局警告继续显示。不要把其他课程的 `DAILY_EPISODE_OVERLOAD` 串到当前课程页。

**集数模式的时间**：`daily_episodes` 的任务卡可以显示 `plannedMinutes` 和 `LONG_EPISODE`，但只是时间提示；不要把当天总分钟与 `dailyMinutes` 比较，也不要在该模式显示分钟型超载。

### 2.2 课程库

数据来源：`GET /courses?cursor=&limit=`。

当前 App 0.2.1 的课程页列出全部本地课程及页码、集数、计划完成日期和当前标识；点击课程会读取详情并回到学习页。每门课内嵌 `CourseActions`：`course-refresh-{id}` 先只读预览，`course-refresh-preview-{id}` 展示差异，`course-refresh-confirm-{id}` 才应用，`course-refresh-cancel-{id}` 取消；`course-delete-{id}` 经原生二次确认后软隐藏课程。刷新不改任务、计划或历史，隐藏后课程从学习/课程/日历视图中消失，但底层记录保留。课程页下方的“已隐藏课程”折叠区从 `backend.courses.listHidden()` 读取隐藏课程，按隐藏时间倒序展示；区域 `hidden-courses-section`、标题折叠按钮 `hidden-courses-toggle`、每门课 `hidden-course-{id}`、恢复按钮 `course-restore-{id}`。恢复需原生二次确认，调用 `backend.courses.restore(course.id, course.version)`；成功后刷新 workspace 并选中恢复课程，仍停留在课程页。恢复只清空隐藏标记、递增课程版本并返回最新详情，不重建计划、不重排任务、不改动任务/历史/进度/事件；刷新失败时课程已恢复但界面显示“刷新课程库失败”，不得提示恢复失败。添加课程是课程页内表单，不是独立页面；导入成功后刷新课程摘要并选中新课程，`alreadyImported=true` 时选中已有课程，均不覆盖已有课程。从同一链接重新导入已隐藏课程会失败，并提示前往“已隐藏课程”恢复。

| 按钮/动作 | 接口 | 关键行为 |
|---|---|---|
| 添加课程 | 进入课程库添加区域 | 不直接创建 |
| 搜索/筛选 | `GET /courses?query=` | 只做展示过滤或服务端查询，不在前端推导计划 |
| 进入课程详情 | `GET /courses/{id}` | 详情页 |
| 编辑计划 | 进入计划页 | 带 `courseId` 和当前 `version` |
| 刷新课程 | `POST /courses/{id}/refresh/preview` → `POST /courses/{id}/refresh/apply` | 先展示 diff；apply 带 `changeId` + `expectedVersion`，响应含 `applied`、`courseVersion`、`planStale`、`requiresReschedule`；刷新只更新元数据，不写任务 |
| 删除课程 | `DELETE /courses/{id}?expectedVersion=` | 二次确认；课程软删除，学习历史保留 |
| 进入今日学习 | 切换页面 | 使用 `GET /day/{today}` |

如果产品想做“刷新全部课程”，前端只能逐课程串行调用预览/应用，并显示进度；v1 没有批量刷新接口，不要并发打满上游。

刷新 apply 成功后，重新读取课程详情/工作区；若 `planStale=true`，显示“课程已变化，需要重新排期”，不要自动重排。

### 2.3 添加课程 / 收藏夹导入

数据来源：`POST /resolve`、`POST /sources/expand`、`POST /courses`。

当前 App 0.2.1 使用 `backend.sources.previewFavorite(input,cursor?,limit?)` 预览公开收藏夹，并在课程页显示候选视频；支持 `favorite-load-more` 分页、`favorite-select-all` 全选可导入项、`favorite-candidate-{bvid}` 多选和 `favorite-import-button` 串行逐门导入。已在本地课程库中的视频、已导入项和失效视频不可选；私有收藏夹显示改用公开收藏夹或单视频导入的兜底提示。UI 不展示 `bvid`、`mediaId`、`changeId` 等内部编号。

| 按钮/动作 | 接口 | 关键行为 |
|---|---|---|
| 解析 | `POST /resolve` | 支持 URL、BV 号、公开收藏夹；收藏夹返回候选课程，不逐条展开 |
| 加载更多候选 | `POST /resolve` + `cursor` | 最多 200 个候选，分页展示 |
| 选择候选 | 本地状态 | 支持单选或多选；默认全选所有可导入候选，确认后串行逐门创建，不并发打满 B 站 |
| 展开课程 | `POST /sources/expand` | 获取完整集列表、总时长；总时长以 `h:mm:ss` 展示（例如 `2:03:09`），不附总秒数；最多 1000 集 |
| 勾选集范围 | 本地状态 | 传给 `POST /courses` 的 `includeVideoKeys`；`null` 表示全部可排 |
| 创建课程 | `POST /courses` | 创建后返回 CourseDetail；不自动生成任务 |
| 手动添加 | `POST /courses` + `source.type=manual` | 至少填写课程名、单集标题、单集时长 |
| 重试解析 | 重新调用 | 失败时保留输入，不丢用户粘贴内容 |
| 查看不支持原因 | 本地展示 | 番剧/直播/专栏/课程等显示原因，不静默丢弃 |

私有收藏夹 v1 的处理：

- 显示“该收藏夹不是公开的”，提供“手动添加课程”与“粘贴单门课程链接”两个出口。
- **v1 不提供可用的扫码登录入口。** 如果原型为了展示路线图保留 v2 入口，必须禁用并明示“未启用/需合规评审”。

### 2.4 课程详情

数据来源：`GET /courses/{id}`。

| 按钮/动作 | 接口 | 关键行为 |
|---|---|---|
| 开始学习 | 无写接口 | 使用任务深链 |
| 看完了 / 跳过（队列顺延）/ 恢复 | `PATCH /tasks/{id}` | 逐任务操作；完成=`complete`，跳过=`defer`；恢复=`reopen` 为未来契约，当前未实现 |
| 从第 N 集继续 | `backend.tasks.restoreSequenceGap(taskId, expectedVersion)` | 仅用于 `sequenceGap.repair.kind="restore_task"`；原生确认后移动单个待办到队首并刷新，不改计划基准 |
| 编辑课程名 | `PATCH /courses/{id}` | 带 `expectedVersion`；返回 CourseSummary，不重算计划 |
| 编辑集信息 | `PATCH /courses/{id}/episodes/{episodeId}` | v1.1 可选；修改时长/链接后提示计划可能过期 |
| 刷新课程 | refresh preview → apply | 展示新增、删除、时长变化 |
| 编辑计划 | 进入计划页 | 保留历史任务 |
| 导出计划 | `GET /export` | 用户确认后保存；默认不含 Cookie/缓存 |
| 返回课程库 | 本地导航 | 不重新创建课程 |

集列表要显示：

- 正常、不可用、被排除、时长异常、计划过期等状态；
- 每集的 `positionSec` 和“继续播放”入口；
- 不把“已看位置”显示成“已完成”，除非任务状态确实是 done。

### 2.5 计划设置 / 编辑

数据来源：`POST /courses/{id}/plan/preview`、`PUT /courses/{id}/plan`。

表单必须包含：

- 模式：每天时长 / 每天集数 / 截止日期倒排。
- **模式三选一。** v1 不把“每日分钟 + 每日集数”同时作为硬约束：时长模式的分钟是硬约束；集数模式的集数上限是硬约束且不拆集，`dailyMinutes=null`，当天时间只作提示且不产生 `DAILY_OVERLOAD`；截止模式由服务端归约分钟预算。
- `dailyMinutes`（时长/截止模式使用；集数模式必须隐藏或显示为“仅提示”，请求传 `null`）。
- `dailyEpisodes`（集数模式必填，1–50）。当前 App 的输入框限制为 1–10；这是 UI 限制，不是 API 语义，后端契约允许 1–50，扩展表单不需要改后端。
- `deadline` + `maxDailyMinutes`（截止日期模式必填）。
- `speed`（0.5–3.0）和 `noteFactor`（1.0–3.0）。
- `startDate`、`restWeekdays`、`skipDates`。
- 已有任务时：`positionPolicy` 必须由用户选择，默认 `replan_full`。

每日分钟和每日集数都只约束**当前这一门课**。v1 不做跨课程硬上限，也不因多课程合计超阈值而自动改动计划；全局提醒由设置的 `globalDailyMinutesWarning` 控制，今日页展示服务端 `GLOBAL_DAILY_OVERLOAD` 即可，且绝不阻断保存。

**展示边界**：`planVersion` / `planId` 是内部字段，只用于计划编辑、重排预览、版本校验与幂等；不得在课表、计划预览、重排预览或应用结果 UI 中展示“计划版本 vN”、`planId` 或类似内部编号。DTO 字段与版本校验必须保留。

| 按钮/动作 | 接口 | 关键行为 |
|---|---|---|
| 预览计划 | `POST /courses/{id}/plan/preview` | 返回逐日任务、完成日期、warning、split/blocked 列表 |
| 保存并应用 | `PUT /courses/{id}/plan` | 必须带 `changeId` + `expectedVersion` + `acceptOverdue` |
| 取消 | 本地导航 | 不写任何数据 |
| 恢复上次参数 | 本地状态 | 参数改变后旧 `changeId` 失效，必须重新预览 |

保存按钮状态：

- 没有有效预览：禁用。
- `coverageOk=false`：禁用并显示原因。
- `feasible=false`：必须先勾选“接受超期任务”，才允许 `acceptOverdue=true`。
- `DEADLINE_INFEASIBLE` 作为 warning 展示；未勾选时保存会返回错误，这是预期行为。
- 当前 App 0.2.1 在调用 apply 前还会校验 `planPreview.courseId === 当前课程 id`；不匹配时清空预览且不调用后端。课程切换本身也会重置计划输入与预览。

### 2.6 计划预览

必须展示：

- 每日任务列表、每天预计分钟、视频总时长（统一 `h:mm:ss`，例如 `2:03:09`，不附总秒数）；
- `finishDate`、`feasible`、`requiredDailyMinutes`；
- `warnings[]`（尤其 `DEADLINE_INFEASIBLE`、`LONG_EPISODE`；分钟型关注 `DAILY_OVERLOAD`，集数型关注 `DAILY_EPISODE_OVERLOAD`，两者不要互串）；
- `splitDoneTasks[]`（“将把已看部分记为完成”的明细）；
- `clippedTasks[]`（因时长缩短被裁剪的任务明细）；
- `positionIssues[]`；
- `blockedTasks[]`；
- `coverageOk`。

| 按钮 | 行为 |
|---|---|
| 返回修改 | 回表单；参数一改就重新预览 |
| 保存并应用 | 使用当前 `changeId` 调用 `PUT /courses/{id}/plan` |
| 取消 | 关闭预览，不写数据 |

`splitDoneTasks` 不能折叠隐藏；必须在确认页明确展示数量和总分钟数。用户没有确认前，服务端不能自行把位置截成 done。

### 2.7 加餐与调整日期 / 移动（Move）日程工作台

当前 App 在“学习计划”Tab 内、当前课程存在时挂载 `ScheduleWorkbench`；它只在课程有 active `daily_episodes` 计划时提供加餐与调整日期/移动。无 active plan 显示说明，不显示可操作的加餐/移动。

**加餐**

- 输入/步进器范围 `1..50`；`testID="extra-count-input"`。空输入失焦归一为 1，输入过程中夹紧到边界。
- 按钮“预览加餐 N 集”`testID="extra-preview-button"` → `backend.schedule.previewExtra(course.id, count)`。预览容器 `testID="extra-preview"`。
- 预览必须展示：`targetDate`（等于今天时标“今天”）、目标日 `episodeCount`、`overBy`、`finishDate`、`changedTaskIds.length`、`count`、`warnings[]`。若 `warnings` 含 `EXTRA_TARGET_MOVED_TO_WORKDAY`，必须额外展示 `firstWorkday` 为实际落点；不能只显示今天而让用户误以为任务落在今天。
- 确认按钮“确认加餐”`testID="extra-confirm-button"` → `backend.schedule.apply(preview.changeId, preview.courseVersion)`；取消按钮只清空预览，不写数据。必须使用预览返回的 `preview.courseVersion`，不能使用页面 props 的 `course.version`。
- 预览/apply 不得改每日基准；成功后清空预览并刷新工作区/日程板。`INSUFFICIENT_PENDING` 要显示为“pending 不足”，不是网络错误。

**调整日期 / 移动（Move）**

- 日程板 `testID="schedule-board"` 读取今天起 20 个日历日，过滤休息日，最多渲染前 7 个非休息日；每个日期卡 `testID="drop-zone-${date}"`。
- 只有 `pending` 任务卡可选中：外层 `testID="movable-task-${task.id}"`，内部按下区域 `testID="task-press-${task.id}"`。长按约 350ms（`delayLongPress`）进入选中态；点按卡片是空操作，不会移动。`done`/`skipped` 只展示静态卡片，不可选中。
- 选中后显示选择横幅 `testID="move-selection-banner"`；点 `testID="move-selection-cancel"`（文案“取消”）退出选择，再次长按同一任务也可取消，长按另一张 pending 卡可切换选中。
- 选中后，只有与所选任务当前日期不同的日期卡显示 `testID="move-here-${date}"`（文案“移到这里”）。点按直接执行移动：前端内部调用 `backend.schedule.previewMove(task.id, targetDate)`，再调用 `backend.schedule.apply(preview.changeId, preview.courseVersion)`；成功后清空选中、显示 `testID="move-success-notice"`，并刷新整个工作台。不展示移动预览、确认层或取消预览按钮，也没有手势移动、滑动框或内层滚动框；日程板整页自然滚动。
- 选择横幅提示“点目标日期的‘移到这里’直接移动；再长按一次可取消。”；视觉可调整，但选中、取消、直接移动和成功提示这些状态必须保留。
- 若内部 `previewMove` 返回 `VALIDATION_FAILED` 且 `details.reason="CATCH_UP_REQUIRED"`，说明当前课程存在可顺延逾期 pending。前端只自动执行一次 `catchUpOverdue`，用返回的 `today` 刷新工作台并清空选中；无 `skippedPlans` 时提示“已自动顺延逾期任务，请重新长按选中后再选日期。”，有无法自动顺延的计划时提示“存在无法自动顺延的逾期任务，请重新排期后再选择日期。”。不得自动无限重试，也不得把 blocked pending 当作逾期触发。
- 移动不在点击前展示独立摘要，因此当前 App 不承诺预览层中的 `finishDate`、`changedTaskIds.length` 或 `warnings[]`；这些字段仍由后端 preview/apply 返回。目标日超基准或源日欠载只由后端 warning 表达，不阻断移动；apply 后必须刷新整个日程板，不能只按 `changedTaskIds` 猜页面。
- `changedTaskIds` 只表示日期实际变化的任务，`affectedTaskCount` 是实际改期任务数；日期未变的 pending 不更新 `version`/`updated_at`、不写事件。若 `changedTaskIds` 为空，apply 成功但零写入、课程版本不变。前端刷新后使用服务端结果，不在本地推导改期任务数。

**testID 清单**：`schedule-board`、`drop-zone-${date}`、`movable-task-${task.id}`、`task-press-${task.id}`、`move-selection-banner`、`move-selection-cancel`、`move-here-${date}`、`move-catchup-notice`、`move-success-notice`、`extra-count-input`、`extra-preview-button`、`extra-preview`、`extra-confirm-button`。

### 2.8 重新排期

数据来源：`POST /courses/{id}/reschedule/preview`、`POST /courses/{id}/reschedule/apply`。

流程：

1. 用户点击“重新排期”。
2. 必须选择 `positionPolicy`：
   - `replan_full`：安全默认，不把已看位置记为完成。
   - `split_at_position`：明确提示“将把已看部分记为完成”，并展示 `splitDoneTasks`。
3. 预览显示 `keepTaskIds`、`supersedeTaskIds`、`splitDoneTasks`、`clippedTasks`、`blockedTasks`、`positionIssues`、`days`、`coverageOk`。`daily_episodes` 的 `days` 已扣除当天 `done` 集额度；`days[0].date` 可能晚于今天，属于正常结果，不要自行补回今天。
4. 用户确认后 apply。

`GLOBAL_DAILY_OVERLOAD` 不参与 `feasible` 或 `coverageOk`；即使全库合计超过阈值，也必须允许预览、apply 和重排，不得把全局提示当作阻断条件。

| 按钮 | 接口 | 关键行为 |
|---|---|---|
| 选择策略 | 本地状态 | 不选不能预览 |
| 预览重排 | `POST /courses/{id}/reschedule/preview` | 从今天起重排并扣除今天已完成集额度；done/skipped 冻结，首日可能为后续工作日 |
| 确认重排 | `POST /courses/{id}/reschedule/apply` | 带 `changeId`、`expectedVersion`、`acceptOverdue` |
| 取消 | 本地导航 | 不写数据 |

不要做“顺延后自动把后续所有任务级联移动”。单任务移动必须走 `backend.schedule.previewMove` → `apply`；需要整体调整时走重新排期。

### 2.9 学习日历（历史）

数据来源：`backend.history.get(from, to)`（逻辑契约 `GET /history`）。当前 App 的“学习日历”Tab 挂载 `HistoryCalendar`；它展示**观看历史**，不是任务日历。当前 UI 每次只读取一个自然月（28–31 天），后端允许的单次范围上限是 62 天。

**月历与记录**

- 月历为 7 列，星期表头“日、一、二、三、四、五、六”；月标题 `YYYY年M月`，选中标题 `M月D日 · 周X`（今天加“今天 · ”）。
- 日期格显示日号；有记录时显示 `N集`、紧凑时长和圆点；今天用边框、选中日期用主色填充。点击日期格子选中，展示该日记录，不使用原生日期选择器。
- 月份切换按钮“‹ 上一月”`testID="history-prev-month"`、“下一月 ›”`testID="history-next-month"`；切到当前月选中今天，切到其他月选中该月 1 日。加载失败显示 `history-retry-load`。
- 每条记录卡 `testID="history-entry"` 统一显示课程、集数/标题、观看日期和时长；**不显示来源**，也不按 `task`/`manual` 使用不同布局。所有记录都显示“修改观看日期”输入框 `testID="history-date-input-${entry.id}"`、“保存日期”`testID="history-save-date-${entry.id}"`和“删除记录”`testID="history-delete-${entry.id}"`。
- 所有记录的删除按钮使用同一套交互：点击后原生 Alert 二次确认。**当前 App 0.2.1 的确认文案为**“删除后记录会消失；若这条记录来自任务完成，关联任务将恢复为待完成，已有计划需要重新排期”，未区分关联任务当前是否仍为 `done`，可能对 `pending`/`skipped`/`superseded` 或缺失任务过度承诺。后续（未实现）应改为“若关联任务当前仍为已完成，则恢复待完成；否则只删除历史记录，已有计划需要重新排期”。删除进行中按钮显示“删除中…”并禁用；任一历史写操作进行中，日期输入、保存、删除和补记控件均禁用。页面不能按来源隐藏删除入口。
- 改期调用 `backend.history.updateDate(entry.id, watchedOn, entry.version)`；只改历史日期，不改任务或课程版本。删除调用 `backend.history.removeRecord(entry.id, entry.version)`，成功 data 为 `{removed:true,taskRestored:boolean}`：`taskRestored=true` 时提示“关联任务已恢复为待完成，已有计划需要重新排期”；`false` 时提示“记录已删除。已有计划需要重新排期以更新已看集。”，不声称任务状态发生变化。两种情况都不会自动重排。
- 删除 task 记录只有在关联任务当前仍为 `done` 时才撤销完成：后端在同一事务恢复 `pending`、清空完成字段并递增任务版本；已归档计划中的 done 任务也一样。若任务已为 `pending`/`skipped`/`superseded` 或不存在，则只删除历史记录，返回 `taskRestored=false`；manual 删除同样返回 `false`。`INVALID_TASK_STATE` 不适用于 `removeRecord`；任意 task 状态均可删除，关联任务非 done 仅为 `taskRestored=false`，只有 `VERSION_CONFLICT` 才零写入。删除入口不得因 `source` 隐藏。

**整集补记**

- 补记课程来自本地课程列表 `backend.courses.list()`，不固定当前课程。课程下拉 `testID="history-add-course-picker"`，每个选项 `testID="history-add-course-option-${course.id}"`；若列表里仍有主计划当前课程则默认选它，否则默认第一门，用户可切换任意未软删除课程。选中后用课程详情 `backend.courses.get(courseId)` 读取 `episodes`。
- 课程列表加载中显示“正在读取本地课程…”并禁用选择与提交；列表失败显示错误和“重试加载课程”`testID="history-retry-courses"`；本地无课程时提示先导入课程，并禁用单集、日期和提交。所选课程详情加载中禁用补记字段；详情失败显示错误，重新展开下拉并再次选择该课程会重新读取详情，成功后恢复补记。
- 任一历史写操作进行中禁用课程下拉、单集选择、日期和提交按钮，并提示“正在处理上一次操作”。
- “第几集”改为 `Pressable` + `Modal` + `FlatList` 的本地单集目录选择，不新增目录存储；数据来自 `backend.courses.get(courseId).episodes`（已存 SQLite）。选择按钮 `testID="history-add-episode-input"`、当前值 `testID="history-add-episode-select"`、弹层 `testID="history-add-episode-modal"`、关闭 `testID="history-add-episode-close"`、每个单集选项 `testID="history-add-episode-option-${episode.id}"`。
- 目录必须显示单集序号、标题和时长；`available=false` 或 `durationSec<=0` 的集禁用并显示“不可补记”。日期输入 `testID="history-add-date-input"`（`YYYY-MM-DD`），提交按钮“补记整集已看”`testID="history-add-button"`。
- 只支持整集补记，不能填“看到第 X 秒”；日期不得晚于北京时间今天，后端还限制不早于 `2000-01-01`、集必须可用且时长 `>0`。日期提示文案为“不能晚于今天（北京时间：YYYY-MM-DD）。”；前端校验错误文案为“观看日期不能晚于今天（北京时间：YYYY-MM-DD）。”。
- 提交调用 `backend.history.addManual(courseId, episodeId, watchedOn)`。同集已有完整记录时后端返回已有记录（可能是 task 记录），这是幂等 no-op。**当前 App 0.2.1 未区分新建与命中已有记录**：两种情况仍显示“已补记《课程》第 N 集”；后续（未实现）才要求提示“已存在整集记录”，不要显示成新建成功。
- 补记成功提示必须包含“如已有生效计划，请回到学习计划重新排期以跳过已看集”。新增补记或删除记录只递增课程版本并置 `plan_stale`，不自动重排；删除 task 记录仅在关联任务仍 done 时恢复 pending，仍须用户重新预览/apply。
- 整集基线只由 manual 完整 `[0,duration)` 记录派生；task 完成记录和 `positionSec` 不得让该集自动从计划中消失。
- “补记页可选择所有本地课程”与“学习页课程分页/课程库”是两项独立能力：App 0.2.1 已实现多课程分页、课程库、课程刷新和公开收藏夹批量导入，以及独立的统计页；不代表导入/导出已实现。

**当前 testID 清单**：`history-calendar`、`history-prev-month`、`history-next-month`、`history-retry-load`、`history-day-${date}`、`history-entry`、`history-date-input-${entry.id}`、`history-save-date-${entry.id}`、`history-delete-${entry.id}`、`history-retry-courses`、`history-add-course-picker`、`history-add-course-option-${course.id}`、`history-add-episode-input`、`history-add-episode-select`、`history-add-episode-modal`、`history-add-episode-option-${episode.id}`、`history-add-episode-close`、`history-add-date-input`、`history-add-button`。

### 2.10 任务日历（逻辑契约，当前 UI 未接入）

`GET /calendar?from=&to=` 仍定义任务/计划日历，范围最大 62 天；但当前 App 的“日历”页使用 HistoryCalendar，不渲染该任务日历。未来接入时必须：

- 使用服务端聚合结果，不按课程计划自行推算任务；
- 点击日期显示该日任务摘要，任务点击进入任务操作；
- 每格直接使用 `calendar.globalOverloaded` 展示“全局提醒”，不在前端重算；阈值关闭时全为 false；
- `isRestDay` 仅当所有 active plan 都将该日视为休息日时为 true；
- 图例覆盖完成/待办/跳过/阻塞/休息日/全局提醒。

不要把当前“学习日历”的历史记录误写成任务日历，也不要把 `GET /calendar` 的 `taskCount`/`doneCount` 与历史 `dayCount`/`dayDurationSec` 混用。

### 2.11 统计

数据来源：同进程 `backend.stats.get()`（v1 已实现；未来 HTTP 目标见 `GET /stats/summary`）。

展示：

- 全部课程的累计、本周、本月用时；
- 每门可见课程的累计、本周、本月用时；
- 本周日期范围（周一至周日）和本月范围只用于说明，日期边界以后端返回值为准；
- 空课程、零记录课程、加载中、读取失败、重试和刷新状态。

当前页面 testID：`stats-screen`、`stats-overview`、`stats-refresh-button`、
`stats-total-duration`、`stats-week-duration`、`stats-month-duration`、
`stats-retry-button`、`stats-empty`、`stats-course-list`，以及每门课的
`stats-course-{courseId}`、`stats-course-total-{courseId}`、
`stats-course-week-{courseId}`、`stats-course-month-{courseId}`。

口径必须由后端统一计算，前端不得自行按任务计划分钟、`positionSec` 或 B 站历史重算：
只读可见课程的 `watch_records`，按集裁剪后对同课程同集区间做并集；隐藏课程排除；
同一集重叠记录只计一次。不要展示“精确专注时长”“学习效率分数”，除非未来单独实现学习计时器。

### 2.12 设置

数据来源：`GET /settings`、`PATCH /settings`。

| 区块 | 控件/按钮 | 接口 |
|---|---|---|
| 计划默认值 | 每日分钟、每日集数、休息日、倍速、笔记系数 | `PATCH /settings` |
| 全局提醒 | 全局每日分钟警告（默认 480，范围 60–1440，可关闭为 `null`） | `PATCH /settings`；后端计算，前端只展示 |
| 提醒 | 本地提醒时间（前端消费） | 本地通知，后端不调度 |
| 数据 | 备份数据、恢复数据 | `GET /export`、`POST /import`（先 `dryRun=true`，再带 `changeId` 应用）；导出前必须显示明文备份警告 |
| B 站连接 | v1 显示“仅公开元数据，无登录”；可手动刷新服务状态 | `GET /health`；无登录接口 |
| 隐私 | 隐私说明、导出/删除本地数据；说明 Android 沙箱与系统文件级加密、数据库未做应用层加密 | 本地或导出接口 |
| 关于 | 版本、开源许可、非官方声明；Android v1，iOS 推迟 | 本地 |

`globalDailyMinutesWarning` 取值必须是整数 60..1440 或 `null`；`null` 表示关闭，只关闭全局软提示，不影响每课程硬预算。前端不得自行计算全库超载。

导出流程：

1. 用户点击“备份数据”。
2. 先显示确认弹窗：“备份未加密，请自行保管”。说明 JSON/SQLite 均包含课程标题、任务与学习记录，任何获得文件的人都能读取。
3. 用户确认后才调用 `GET /export`（或 SQLite 快照接口），再保存/分享文件；用户取消则不生成导出。
4. v1 关闭 Android 自动备份，不提供自动云备份或换机恢复；卸载/清除数据前必须由用户显式导出。

恢复流程：

1. 文件选择器读取备份文件。
2. 调用 `POST /import`，带 `dryRun=true`。
3. 展示将导入的课程/集/任务数量、schema 版本、warning；用户确认前不替换主库。
4. 用户确认后调用 `POST /import`，带 `dryRun=false` 和预览返回的 `changeId`。
5. 导入失败保留原库；`PREVIEW_EXPIRED` 或 `IMPORT_CONFIRMATION_REQUIRED` 时重新预览。

v1 不要放可用的“扫码登录”“退出登录”“检查登录状态”按钮；如果原型里已有，禁用并标记为 v2，或直接移除。v2 登录必须是独立功能开关，且在合规评审通过后启用。

## 3. 按钮到逻辑操作速查

下表给出用户动作对应的逻辑操作。路径/方法仅作契约标识，v1 通过同进程 TypeScript service 调用，不发起网络请求。

| 用户动作 | 逻辑操作（路径/方法为契约标识） |
|---|---|
| 今日任务 | `GET /day/{date}` |
| 任务日历（当前 UI 未接入） | `GET /calendar?from=&to=` |
| 学习日历（观看历史） | `backend.history.get(from,to)` / 逻辑契约 `GET /history` |
| 手动补记整集 | `backend.history.addManual(courseId,episodeId,watchedOn)` / `POST /history/manual` |
| 历史改期 | `backend.history.updateDate(recordId,watchedOn,version)` / `PATCH /history/{recordId}` |
| 删除历史记录（任意来源） | `backend.history.removeRecord(recordId,version)` / `DELETE /history/{recordId}` |
| 课程列表 | `GET /courses` |
| 课程详情 | `GET /courses/{id}` |
| 解析链接/收藏夹 | `POST /resolve` |
| 展开来源 | `POST /sources/expand` |
| 创建课程 | `POST /courses` |
| 编辑课程名 | `PATCH /courses/{id}` |
| 软删除课程 | `DELETE /courses/{id}?expectedVersion=` |
| 编辑单集 | `PATCH /courses/{id}/episodes/{episodeId}` |
| 刷新预览/应用 | `POST /courses/{id}/refresh/preview` / `apply` |
| 计划预览 | `POST /courses/{id}/plan/preview` |
| 保存计划 | `PUT /courses/{id}/plan` |
| 加餐预览/应用 | `backend.schedule.previewExtra` / `backend.schedule.apply`（逻辑契约 §4.8） |
| 移动内部 preview/apply | `backend.schedule.previewMove` / `backend.schedule.apply`（逻辑契约 §4.8） |
| 重排预览 | `POST /courses/{id}/reschedule/preview` |
| 重排应用 | `POST /courses/{id}/reschedule/apply` |
| 任务进度 | `PATCH /tasks/{id}` + `progress` |
| 任务看完了（完成） | `PATCH /tasks/{id}` + `complete` |
| 任务跳过（队列顺延） | `PATCH /tasks/{id}` + `defer` |
| 终态跳过（当前手机端不启用） | `PATCH /tasks/{id}` + `skip` |
| 任务恢复（未来契约，当前未实现） | `PATCH /tasks/{id}` + `reopen` |
| 统计（观看用时） | `backend.stats.get()`（逻辑目标 `GET /stats/summary`） |
| 导出/导入 | `GET /export` / `POST /import` |
| 设置 | `GET /settings` / `PATCH /settings` |
| 服务状态 | `GET /health` |

## 4. 必须处理的状态

### 4.1 网络与数据状态

- 首次加载：骨架屏 + 取消/重试。
- 空状态：无课程、今日无任务、收藏夹无候选、课程无集。
- 离线：显示离线提示；今日页、已缓存课程等本地读取与本地计划/任务写入可用；仅解析、展开、刷新等需要 B 站元数据的操作禁用并说明原因，不引入同步或云端行为。
- 上游错误：`UPSTREAM_UNAVAILABLE`、`UPSTREAM_RATE_LIMITED` 显示可操作提示，不自动无限重试。
- 本地数据库错误：提示导出诊断/备份，不要静默清库。

### 4.2 冲突与过期

| 错误码 | 前端行为 |
|---|---|
| `VERSION_CONFLICT` | 当前 App 0.2.1：历史改期/删除只在对应卡片显示错误，不自动重拉，也不自动重新预览。后续（未实现）：弹窗“数据已更新”，重新拉详情/任务，保留输入并重新预览，使用新的 `expectedVersion`、`changeId` 和幂等键 |
| `PREVIEW_EXPIRED` | 关闭当前预览，提示重新预览；旧 `changeId` 已过期、跨日、输入变化或已被任一 apply 尝试消费，均不能复用，也不能靠幂等键恢复 |
| `COVERAGE_MISMATCH` | 禁止 apply，显示“覆盖校验失败”，要求重新排期 |
| `UNRESOLVED_OVERLAP` | 禁止 apply，显示冲突集，要求重新排期 |
| `NO_PLANNABLE_SEGMENTS` | 展示 blocked 任务列表，引导恢复集或后续显式处理；当前手机端不提供终态跳过 |
| `NO_ACTIVE_PLAN` | 引导先创建计划 |
| `TASK_NOT_PENDING` | 重新拉任务，隐藏非法动作 |
| `UNSUPPORTED_MODE` | 提示只有 active `daily_episodes` 计划支持“跳过（队列顺延）”和加餐/移动；不要降级为终态 `skip`，也不要伪造计划 |
| `INVALID_TASK_STATE` | 刷新任务/今日数据，隐藏非法动作；只包括 schedule 移动非 pending/非 active plan 等任务状态错误。`removeRecord` 不适用：任意 task 状态均可删除，关联任务非 done 返回 `taskRestored=false`，只有 `VERSION_CONFLICT` 才零写入；不得当作完成或终态跳过 |
| `VALIDATION_FAILED` + `reason="INSUFFICIENT_PENDING"` | 加餐 pending 不足，提示减少 count 或先导入更多任务；不得虚构任务 |
| `VALIDATION_FAILED` + `reason="MOVE_TO_PAST"` | 移动目标早于今天；日期卡标红，不得调用 apply |
| `VALIDATION_FAILED` + `reason="MOVE_TO_NON_WORKDAY"` / `"NO_CHANGE"` | 目标休息日/`skipDates` 或原日期；标红/忽略，不生成预览 |
| `VALIDATION_FAILED` + `reason="CATCH_UP_REQUIRED"` | 当前课程有可顺延逾期 pending；自动执行一次 catch-up、用返回的 `today` 刷新工作台，并提示重新长按选中并选择新日期；不得自动无限重试，blocked pending 不触发 |
| `VALIDATION_FAILED` + `reason="HISTORY_NOT_FOUND"` | 历史记录已变化，刷新当月历史；不要保留旧记录卡 |
| `TASK_NOT_FOUND` / `COURSE_NOT_FOUND` | 刷新工作区；隐藏已不存在对象的操作入口 |
| `AUTH_REQUIRED` / 私有收藏夹 | 不弹登录；提示改为公开收藏夹，并提供单视频导入或手动添加兜底 |
| `IDEMPOTENCY_CONFLICT` | 提示“重复提交参数不一致”，重新预览后再提交 |
| `IMPORT_CONFIRMATION_REQUIRED` | 自动改为先 `dryRun=true` 预览，再确认应用 |

### 4.3 成功反馈

- 只有收到 `ok:true` 才显示成功。
- 成功结果中的 warning 仍要在页面上展示，不要因为 `ok:true` 就当成“完全没问题”。
- apply 成功后用响应里的新 Plan/Task 更新页面，不自行拼接旧数据。schedule apply 后用 `ScheduleApplyDTO` 的 `days/changedTaskIds/finishDate` 刷新整个日程工作台；历史写入后用返回记录/最新范围刷新当月历史，并刷新工作区以显示新的 `planStale`。

## 5. 前端可以依赖的最小 DTO 字段

### Task

```text
id, courseId, courseTitle, planId, planVersion, episodeId,
episodeIndex, episodeTitle, episodeDurationSec,
plannedDate, scheduledDate, startSec, endSec, resumeSec,
plannedMinutes, status, blockedReason, skipReason, overdue,
completedAt, completedBy, playUrl, appScheme, version
```

### CourseSummary

```text
id, title, source, coverUrl, ownerName, version, planStale,
episodeCount, plannableCount, totalDurationSec,
progress { completedVideoSec, percent, completedEpisodes, remainingMinutes },
activePlan
```

### CourseDetail / SequenceGap

```text
CourseDetail: ...CourseSummary, episodes[], sequenceGap: SequenceGap | null

SequenceGap: code="OUT_OF_ORDER", courseId, planId,
  earlierEpisodeId, earlierEpisodeIndex, earlierEpisodeTitle,
  earliestPendingEpisodeIndex, earliestPendingScheduledDate, message,
  repair:
    { kind: "restore_task", taskId, taskVersion }
    | { kind: "replan", reason: "MISSING_TASK" | "MULTIPLE_PENDING_SEGMENTS" }
```

`sequenceGap.message` 可直接展示；`repair.taskVersion` 必须原样传给 restore。`restore_task` 成功后重新读取课程，正常应得到 `sequenceGap=null`；`replan` 不得自动处理。

### DaySummary

```text
date, tasks, totals {
  plannedMinutes, completedMinutes, remainingMinutes, taskCount, doneCount
}
```

`taskCount` 包含当天历史 `done`、`skipped` 与 `pending` 任务，不是每日集数，也不是待完成数。今日区必须用 `tasks` 中 `pending` 计数显示“待完成 N 集/个”，用 `totals.doneCount` 显示“已完成 M 集/个”，两者分开显示；不得把 `taskCount` 直接写成“今日计划 N 集”。

### CalendarDay

```text
date, taskCount, doneCount, plannedMinutes, doneMinutes,
hasPending, isRestDay, globalOverloaded
```

### HistoryEntry / HistoryRange

```text
HistoryEntry: id, courseId, courseTitle, episodeId, episodeIndex,
  episodeTitle, taskId, source ("task"|"manual"), watchedOn,
  startSec, endSec, durationSec, version

HistoryDay: date, entries[], dayCount, dayDurationSec
HistoryRange: from, to, days[]
```

- 改期/删除使用 `HistoryEntry.version`；`durationSec` 是记录区间长度，不是专注时长。
- `source` 仅供后端任务状态判定与整集基线判定，UI 不展示来源。所有记录都有删除入口；删除 task 记录仅在关联任务仍 done 时恢复。补记返回已有记录时，当前 App 0.2.1 仍显示“已补记”；后续（未实现）才要求不显示为新增。

### Schedule preview / apply

```text
ScheduleDay: date, episodeIds[], episodeCount, doneEpisodeCount, overBy

PreviewBase: changeId, courseId, courseVersion, basePlanId, previewDate,
  targetDate, firstDayCapacity, days[], finishDate, changedTaskIds[], warnings[]

ExtraPreview: kind="extra", sourceDate=null, count, movedTaskId=null, firstWorkday
MovePreview: kind="move", sourceDate, count=null, movedTaskId

ScheduleApply: kind, courseId, courseVersion, planId, targetDate, sourceDate,
  affectedTaskCount, finishDate, days[], warnings[], changedTaskIds[],
  firstWorkday|null
```

- Extra 的 `firstDayCapacity` 是“首日基准剩余 + count”；Move 的 `firstDayCapacity` 是目标日桶任务数。
- `MovePreview` 没有 `firstWorkday`；`ScheduleApply.firstWorkday` 对 move 为 `null`。
- `changedTaskIds` 只表示日期实际变化的任务，`affectedTaskCount` 是实际改期任务数；日期未变的 pending 不更新 `version`/`updated_at`、不写事件。若 `changedTaskIds` 为空，apply 成功但零写入、课程版本不变（返回当前版本）；`days`/`finishDate`/`warnings` 仍按全量队列计算。
- `EXTRA_TARGET_MOVED_TO_WORKDAY` details 为 `{targetDate, firstWorkday, firstDayCapacity}`；`SOURCE_DAY_UNDERFILLED` details 为 `{sourceDate, targetDate, remainingEpisodeCount, capacity, dailyEpisodes}`。

### Warnings

```text
{ code, message, details? }
```

日级警告细节：

- `DAILY_OVERLOAD`：`details` 为 `{courseId, planId, date, mode, plannedSec, budgetSec, plannedMinutes, budgetMinutes}`；只出现在分钟型计划。
- `DAILY_EPISODE_OVERLOAD`：`details` 为 `{courseId, planId, date, plannedEpisodes, budgetEpisodes}`；只出现在集数型计划。
- `GLOBAL_DAILY_OVERLOAD`：`details` 为 `{date, plannedMinutes, warningMinutes, courseCount, planCount}`；每个受影响日期最多一次。
- `EXTRA_TARGET_MOVED_TO_WORKDAY`：`details` 为 `{targetDate, firstWorkday, firstDayCapacity}`；仅加餐，界面必须显示实际 `firstWorkday`。
- `SOURCE_DAY_UNDERFILLED`：`details` 为 `{sourceDate, targetDate, remainingEpisodeCount, capacity, dailyEpisodes}`；仅向后移动且 `sourceDate >= 上海今天` 时产生，不阻断 apply；逾期任务后移不会出现过去源日警告。
- schedule 的这两个 code 是普通字符串，不在日查询 `WarningCode` 联合类型中；前端按 `code` 展示，不得丢弃。

前端不得从 ID 推导课程/集/计划关系；不得用 `endSec - startSec` 再乘倍速去算预算；展示预计时间只用 `plannedMinutes`。

计划预览与来源预览的总时长统一用 `h:mm:ss` 展示（例如 `2:03:09`，小时不补零、分和秒两位），不得在括号里附总秒数；数据层仍以整数秒返回 `totalVideoSec` / `totalDurationSec`。

## 6. 验收清单

- [ ] v1 只验收 Android；没有 iOS 交付入口、iOS Keychain、iOS 卸载重装或换机恢复承诺。
- [ ] v1 以 Expo 同进程直接 import 后端 service 完成主链路，不启动独立后端进程，不依赖 Token 或本地鉴权。
- [ ] Expo Go 仅用于扫码调试；正式构建由 EAS 产出 APK，并在正式构建上验证 `allowBackup=false`、深链和 SQLite。
- [ ] 数据库由后端用 `expo-sqlite` 的 `openDatabaseSync` 同步打开；前端不 import `expo-sqlite`，不写 SQL。
- [ ] backend 与 Expo 共用 `planner-core`，前端没有第二套排期算法。
- [ ] 更新/删除既有资源（设置除外）携带 `expectedVersion`；目标 HTTP 契约要求所有写操作携带逻辑幂等键，当前 v1 仅标明未实现通用重放缓存，不得用 `changeId` 冒充。
- [ ] 底部固定导航为“学习 / 课程 / 日历 / 统计”，`testID="screen-study-tab"`/`"screen-courses-tab"`/`"screen-calendar-tab"`/`"screen-stats-tab"` 顺序正确；学习页有课程分页 `course-pager`、`course-pager-option-*`、`course-pager-add`；今日任务不是独立 Tab。
- [ ] 学习页只展示当前课程的计划、日程和今日任务；切换课程后不残留上一门课程的今日任务或计划预览。
- [ ] 课程库（`course-library`）展示全部本地课程，点击课程切换并回到学习页；导入新课程不会覆盖已有课程，`alreadyImported=true` 时选中已有课程。
- [x] 公开收藏夹支持预览、分页、多选和逐门导入；失效/非视频/重复条目不静默丢失，私有收藏夹有单视频导入兜底。
- [x] 课程刷新先预览后应用，只改课程/单集元数据；课程隐藏为软删除，保留任务与学习历史。
- [x] 课程库提供“已隐藏课程”折叠区；恢复需确认，只清隐藏标记并递增课程版本，保留全部计划、任务和历史；该 UI 已通过类型检查与打包，真机恢复流程仍待验收。
- [ ] 计划模式互斥：集数模式不携带非空 `dailyMinutes`，不把集数和分钟同时当硬约束。
- [ ] 集数模式时间只展示/提示，不出现分钟型 `DAILY_OVERLOAD`；超集数显示 `DAILY_EPISODE_OVERLOAD`。
- [ ] 全局警告由后端计算：设置页可改 `globalDailyMinutesWarning`（480/60..1440/关闭），今日页展示 `GLOBAL_DAILY_OVERLOAD`，任务日历展示 `globalOverloaded` 标记；不阻断保存/加餐/移动/重排，不触发跨课程重排。
- [ ] 加餐走“预览 → 确认 apply”，移动由一次“移到这里”内部执行 `previewMove` → `apply`，不展示独立移动预览/确认层；两者都使用 `preview.changeId` + `preview.courseVersion`（不是页面 props 的 `course.version`），加餐预览前不写库，apply 成功后刷新整个日程工作台。
- [ ] 加餐输入 1..50；今天不是工作日时显示 `firstWorkday`；目标日超基准只显示 `DAILY_EPISODE_OVERLOAD`，不阻止确认。
- [ ] 移动仅作用于 pending；点按任务卡不移动，长按约 350ms 才进入选中态，选中横幅可取消，再次长按同一任务可取消。
- [ ] 选中后点目标日期“移到这里”直接移动，无移动预览层或二次确认；成功后显示成功提示并刷新整个日程工作台。
- [ ] 移动目标日/后续重铺符合服务端结果；存在可顺延逾期 pending 时内部 `previewMove` 返回 `CATCH_UP_REQUIRED`，前端自动 catch-up 一次并提示重新长按选中并选择新日期；不得调用即时 `PATCH move`。
- [ ] 计划/重排/刷新/导入都有“预览或确认”步骤。
- [ ] `changeId` 为进程内一次性 token；任何 apply 尝试消费后，即使失败也必须重新预览，参数变化后同样重新预览。
- [ ] apply 前校验 `coverageOk=true` 且预览的 `courseId` 属于当前课程；课程切换瞬间的旧课程预览必须被清空，不得触发后端 apply。
- [ ] 课表、计划预览和重排/应用结果不展示“计划版本” `vN`、`planId` 或其他内部计划编号；DTO 与版本校验仍然保留。
- [x] 私有收藏夹有单视频导入/手动添加兜底，v1 没有可用的登录入口。
- [ ] 位置更新不会自动完成任务。
- [ ] `splitDoneTasks`、`blockedTasks`、`positionIssues` 都有可见 UI。
- [ ] 任务按钮语义正确：“看完了”调用 `complete`；“跳过”调用 `defer`（队列顺延），不调用终态 `skip`；当前手机端没有终态跳过入口。
- [ ] `sequenceGap` 存在时，`restore_task` 按钮经原生确认后调用 `restoreSequenceGap`，不是 `defer`；成功刷新课程与工作台且不改 `dailyEpisodes`。`replan` 只进入现有预览，不自动 apply。
- [ ] 任务动作后的课程刷新失败仍明确“任务已保存”，并单独提示课程刷新失败；`ScheduleWorkbench.refreshToken` 在顺序修复、complete/defer 刷新、`refreshToday`/catch-up 后递增，用于 activePlanId 不变时重载日期/状态。
- [ ] 今日区分别显示“待完成 N 集/个”与“已完成 M 集/个”，不使用 `taskCount` 冒充每日集数；当天已完成记录仍可见。
- [ ] 3 集/天完成 1 集后改为 2 集/天，当天显示共 2 集（1 done + 1 pending），不会显示 3 集。
- [ ] `defer` 后刷新今天及相关日期，不把返回的目标 `task` 当作整条队列的完整快照。
- [ ] 学习日历按北京时间显示 `history.get` 结果；月份切换、空日期、加载重试正确；所有记录不显示来源。
- [ ] 所有历史记录均可改期和删除，后续（未实现）使用统一二次确认“若关联任务当前仍为已完成，则恢复待完成；否则只删除历史记录”；删除 task 记录后按 `taskRestored` 区分：done 恢复 true，pending/skipped/superseded/缺失任务为 false；已归档 done 也恢复。`INVALID_TASK_STATE` 不适用于 `removeRecord`；任意 task 状态均可删除，只有 `VERSION_CONFLICT` 才零写入。
- [ ] （后续，未实现）删除确认文案按任务当前状态分支；当前 App 0.2.1 仍使用“若这条记录来自任务完成，关联任务将恢复为待完成”，不得视为已满足条件式确认要求。
- [ ] 补记区可从 `backend.courses.list()` 的所有本地课程中选择；加载、无课程、列表/详情失败及忙碌状态都有可见反馈，列表失败可重试，重新选择课程可重试详情读取。
- [ ] 补记单集目录显示单集序号、标题与时长；`available=false` 或 `durationSec<=0` 的集禁用并显示“不可补记”。
- [ ] 整集补记只写 `[0,duration)`；补记/删除后提示重新排期，不自动重排；只有 `taskRestored=true` 才提示任务已恢复 pending。当前 App 0.2.1 对重复补记仍显示“已补记”；后续（未实现）才要求识别已有记录并提示“已存在整集记录”，不显示为新增。
- [ ] 删除仍为 done 的 task 历史并恢复 pending 后重新预览/apply，对应集重新进入计划；若 `taskRestored=false`，只表示删除历史，不得声称计划必然变化。
- [ ] 整集基线只认 manual 完整记录；task 完成、`positionSec` 不会让该集自动跳过。
- [ ] 计划预览与来源预览的总时长统一为 `h:mm:ss`，且不附总秒数。
- [ ] 移动与整体重排语义分开：移动只重铺 pending 日期，不新建 PlanVersion、不改 `dailyEpisodes`；整体调整走重新排期。
- [x] 删除课程明确说明“隐藏课程、保留历史”，并标示可从“已隐藏课程”恢复。
- [ ] 深链失败有 HTTPS 和复制链接兜底。
- [ ] （后续，未实现）`VERSION_CONFLICT` 后自动重拉详情/任务并重新预览；当前 App 0.2.1 的历史改期/删除仅在对应卡片显示错误，手动重试路径仍需保留。`PREVIEW_EXPIRED`、`COVERAGE_MISMATCH` 的恢复路径见错误表。
- [ ] 统计页（`stats-screen`）展示全部课程累计、本周、本月，以及每门可见课程的累计、本周、本月；空课程、零记录、加载失败和刷新状态均可见。
- [ ] 统计只使用本地 `watch_records`，同课程同集区间并集去重并裁剪到集时长；隐藏课程完全排除；不得混入任务计划分钟、`positionSec` 或 B 站个人历史。
- [ ] 统计不展示“精确专注时长”或学习效率评分；完成率、连续天数若未来接入，必须作为独立指标展示。
- [ ] 导出前显示“备份未加密，请自行保管”；页面和宣传不宣称数据库已加密；v1 不提供自动备份/云恢复。
- [ ] 没有登录、Cookie 输入、退出登录或检查登录状态入口。
- [ ] 前端没有任何直接请求 B 站的代码。

## 7. 还没冻结的交互

1. `PATCH /tasks/{id}` 是否拆成独立 action 端点。
2. 任务列表的虚拟滚动/分页方式。
3. “刷新全部课程”是否值得做；当前没有批量接口。
4. 导出格式是 JSON 还是 SQLite 快照，或两者都保留。
5. v2 登录是否上线，取决于合规评审。
6. 当前计划表单只允许 1–10 集/天，后端契约允许 1–50；是否扩大 UI 范围待产品确认，扩 UI 不需改后端。
7. 任务日历（`GET /calendar`）尚未接入当前 App；“学习日历”当前只展示历史。是否恢复任务日历或合并两个日历待确认。
8. 历史改期目前是 `YYYY-MM-DD` 文本框，没有原生日期选择器；是否增加选择器待交互评审。
9. `EXTRA_TARGET_MOVED_TO_WORKDAY`/`SOURCE_DAY_UNDERFILLED` 是否并入共享 warning 联合类型，当前按字符串处理。
