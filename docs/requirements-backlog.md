# 产品需求待办与开发清单

版本 v0.5 · 2026-12-30 · 基线 v0.2.2 · v0.2.3 已实现，真机验收待补

[PRD](prd-v0.5.0.md) 定义每个编号的用户行为与验收条件。本清单记录实现顺序和依赖。已确认边界以[产品决策](product-decisions.md)为准。涉及数据模型、排期语义或接口变更时，先补决策和对应规约，再改代码。

## v0.2.3 开发顺序

### 第一批 · 可直接开始

- [x] **A1 移到队尾**。从 [App.tsx](../app/App.tsx) 的 `task-defer-button` 开始，同步按钮、辅助说明、无障碍名称和对接文档。保留原 testID 和 [useTodayTasks](../app/hooks/useTodayTasks.ts) 的 `updateTask(task, "defer")` 调用。补组件断言，覆盖仅剩一项、正常顺延和保存成功后读取失败。终态 `skipped` 文案单独检查。
- [x] **A2 本地搜索与筛选**。从课程页的 `workspace.courses` 生成显示列表，使用 [CourseSummaryDTO](../backend/src/types.ts) 的 `title`、`ownerName`、`activePlan` 和 `planStale`，保留原列表序号。A3 接入后把别名纳入匹配。覆盖中文、英文大小写、空作者、无结果、清除、隐藏后刷新与筛选后切课，验证搜索本身不触发网络请求或写库。
- [x] **A7 加载和失败恢复**。核对 [useWorkspace](../app/hooks/useWorkspace.ts) 的启动、切课与刷新顺序，以及 [useTodayTasks](../app/hooks/useTodayTasks.ts) 的部分成功反馈。旧请求晚到不得覆盖新选择。测试切课失败保留原课程、重试刷新不再完成或顺延第二次。

建议首个变更只交付 A1，随后拆出 A2、A7。三项都涉及 `App.tsx`，同一时间只安排一人修改该文件。行为验收见 PRD 的 A1、A2、A7，测试入口见下文。

### 第二批 · 先确定写入边界

- [x] **A3–A5 课程偏好**。完成 R2 评审后，按“存储与旧库兼容 → 详情与列表读写 → 多页面显示 → 冷启动恢复”实施。检查 [schema](../backend/src/db/schema.ts)、[迁移](../backend/src/db/migrate.ts)、[课程服务](../backend/src/services/courses.ts)、[工作区](../app/hooks/useWorkspace.ts) 和 [课程分页](../app/components/CoursePager.tsx)。覆盖日历、统计、隐藏课程、任务与警告中的课程名称。验证偏好写入不改变排期或使计划过期。
- [x] **A6 快捷撤销**。完成 R3 评审后，先在 [任务服务](../backend/src/services/tasks.ts) 与 [历史服务](../backend/src/services/history.ts) 验证事务及并发，再接入今日任务 UI。覆盖超时、重复提交、改期后撤销、旧撤销入口遇到再次完成、跨日及后续刷新失败。验证只删除目标记录，其他任务日期保留。

### 本地验证

项目根目录使用 Node.js 24+。首次安装运行 `npm --prefix app ci`。开发时按影响面选择下列命令，交付前运行完整门禁。

```powershell
npm --prefix app test -- --runInBand App.workflow App.navigation todayTasks.behavior useWorkspace.behavior HistoryCalendar.behavior
npm --prefix backend test
./scripts/check.ps1 -WithExport
```

基线检查中日历跨课程用例在冷启动时曾触发 Jest 默认超时，原样复跑通过。若复发，单独运行 `npm --prefix app test -- --runInBand HistoryCalendar.behavior`，记录首次与再次运行耗时，检查组件首次渲染和异步等待，保留原门禁。

## R1：已看内容基线（整集部分已实现）

- 提出日期：2026-11-26
- 状态：整集基线已实现；部分观看、批量标记仍待确认；观看用时统计已由 D8 固定。
- 已实现（App 0.2.2）：日历支持整集补记、修改观看日期和删除记录。修改日期只影响历史；新增补记或删除后，用户需回到对应课程重新预览并应用已有计划。整集基线与任务恢复条件见 [产品决策 D7](product-decisions.md) §8。
- 补充（App 0.2.2）：日历补记改为本地单集目录选择，显示单集序号、标题与时长；不可用或零时长单集禁用并显示“不可补记”。
- 仍不做：部分观看位置基线、读取或同步 B 站个人观看历史、把 `positionSec` 自动升级为完成。

### R1 后续待确认

- B5 已列入 v0.3.0。已知日期可沿用 D7 整集补记。未知日期若独立保存“排期时略过”，可保留真实统计，但需扩展基线、撤回、刷新与备份规则。若只支持有日期的批量补记，能复用现有历史模型，但无法接管不记得观看日期的进度。实施前确定范围。
- 是否支持部分观看基线；当前只支持整集。
- 整集已看基线是否计入 App 内完成率、连续天数或计划完成分钟；当前建议独立展示，不虚增 App 内完成率。观看用时已按 D8 独立统计，不参与该判断。

## R2：多课程课程库与选择

- 状态：App 0.2.2 已实现主计划页多课程分页、课程库列表、课程切换、单视频导入、公开收藏夹批量导入、单课刷新、课程软隐藏和已隐藏课程恢复；历史补记课程下拉已完成。
- 当前 App 的学习页顶部使用 `01 / 02 / 03 / +` 课程分页，一页只展示当前课程的计划、日程和今日任务；课程页列出全部本地课程及计划完成日期，点击课程回到学习页。导入成功后刷新课程摘要并选中新课程，`alreadyImported=true` 时选中已有课程，均不覆盖已有课程。课程页码在本次运行内保持稳定；冷启动仍按后端 `courses.list()` 的 `updated_at DESC` 顺序，可能重排。
- A3–A5 需要持久化展示偏好。现有 `courses.title` 在远端刷新时会被覆盖，`mergeCourseSummaries` 只维护进程内顺序。优先评估在现有 SQLite 内独立存储偏好，避免改名或调整顺序干扰课程版本与预览。若复用设置项，需处理键校验、并发覆盖与无效 ID；若独立建表，需补升级、回滚和导入测试。确定方案后同步 B6。
- 手动填写课程信息、批量刷新仍在候选池，未排入本轮版本。公开收藏夹的真实网络与设备验收需继续进行。

## R3：撤销完成的身份与时效

v0.2.2 的 `completeTask` 返回 `TaskDTO`，重复完成可能返回已有结果。`history.removeRecord` 要求记录 ID 和版本。一次删除后再完成可能复用同一记录 ID 和初始记录版本，必须同时校验任务版本。前端不能推算记录 ID 或按当天历史猜测。

v0.2.3 采用完成服务只为新写入返回可撤销凭据，由后端在事务内核对任务和记录，再复用 D7。另一方案是专用撤销动作，传任务 ID 和完成版本，需另行解决区分本次新增与幂等命中、历史改期的校验。先定同进程契约与时效，再实施 A6。保留 D7 的课程版本、过期提示与用户手动重排语义。

## R4：预测和进度比较

C5、C6 的七天样本、最少有效日和不可比样本处理为提案。在实现前用固定时钟验证休息日、切换倍速、未完成和计划过期四种情况，再冻结计算口径。分析区分 D8 观看记录与任务完成快照。若需要原计划履约率，先核实能否从现有事件还原完整历史。

## 后续技术准备

| 版本 | 可以复用 | 开发前先查明 |
|---|---|---|
| v0.3.0 | [全课程日视图](../backend/src/services/day.ts)、[共享排期算法](../planner-core/src/planner.ts)、[参考样例](../planner/examples/) | B1 区分 skipped 与分段计数。B2–B4 补齐 [计划服务](../backend/src/services/plans.ts) 的模式准入、预览与应用参数、写库和回读。B6 先验证临时库切换和中断恢复 |
| v0.4.0 | [统计服务](../backend/src/services/stats.ts)、[统计页](../app/components/StatsScreen.tsx) | C1 的 12 周超过历史查询单次 62 天限制，使用范围聚合或分窗读取。跨窗总量按完整区间去重，检查多课同集和跨月边界 |
| v0.5.0 | [公开来源解析](../backend/src/services/bilibili.ts)、[性能基准](../planner/scripts/benchmark.ts) | E1、E2、E4 先做实体设备可行性验证；E3 盘点主题颜色与系统控件；E5 分开测纯计算、数据库、渲染与启动 |
