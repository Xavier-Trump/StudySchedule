# 文档索引

本目录记录 StudySchedule 的产品取舍、排期规约、逻辑接口、架构和交付边界。
当前应用版本为 **0.5.0**（Android `versionCode` 16），文档修订号与应用版本号相互独立。

文档描述的是目标契约与已确认边界，不保证其中每一项都已接入 App。当前实现状态以
[前端对接清单](frontend-handoff.md) 顶部的“当前实现状态”和根目录 README 的
“当前限制”为准。

## v0.5.0 验证记录

- 由 v0.2.2 依次开发 v0.2.3、v0.3.0、v0.4.0、v0.5.0，功能入口见[项目首页](../README.md)。
- Windows x64、Node 24.15.0，连续 10 次，单位毫秒。运行 `node planner/scripts/benchmark.ts` 与 `node backend/benchmark.ts` 可复测。计算样例为每集 30 分钟的 1000 集课程。内存 SQLite 样例为 20 门课、10000 集、10000 项任务和 6000 条观看记录。

| 场景 | 中位数 | 最慢 |
|---|---:|---:|
| 每天 120 分钟排期 | 8.18 | 25.17 |
| 截止日期排期 | 247.23 | 332.45 |
| 今日查询 | 14.71 | 19.53 |
| 月度任务日历 | 68.15 | 127.30 |
| 观看历史 | 61.72 | 77.14 |
| 基础统计 | 27.56 | 40.71 |
| 30 天全课程分析 | 81.67 | 92.13 |

设备验收待补。请在同一台 Android 设备上确认覆盖升级和冷启动、分享冷/热启动、权限拒绝与重启后提醒、桌面组件跨日、深色和大字、系统文档选择与恢复，以及真实网络的公开导入和长列表操作。记录机型、系统版本、数据量和耗时。

## 文档

| 文档 | 作用 | 状态 |
|---|---|---|
| [v0.2.3 至 v0.5.0 产品需求文档](prd-v0.5.0.md) | 四个版本的用户路径、功能范围、验收样例与依赖 | 规划稿 1.0，基线 v0.2.2 |
| [product-decisions.md](product-decisions.md) | D1–D8 产品决策、硬约束与不做项 | v1.6，已确认，产品边界最高优先级 |
| [schedule-spec.md](schedule-spec.md) | 计划生成、重排、历史冻结、移动、加餐、自动顺延和统计口径 | v0.13，规范性规约，评审候选 |
| [api-contract.md](api-contract.md) | 同进程服务的逻辑 DTO、错误、幂等和并发契约 | Draft v0.22，未冻结 |
| [backend-architecture.md](backend-architecture.md) | 模块边界、SQLite、服务分层、迁移与测试策略 | v0.11 |
| [frontend-handoff.md](frontend-handoff.md) | 页面按钮、动作、状态、testID 与逻辑接口映射 | v0.12，含当前实现差异 |
| [compliance.md](compliance.md) | 哔哩哔哩数据获取、本地个人数据与发布边界 | v0.6，不构成法律意见 |
| [requirements-backlog.md](requirements-backlog.md) | v0.2.3 开发清单、测试入口和后续待决策事项 | v0.5，持续更新 |

## 建议阅读顺序

1. 先看 [产品决策](product-decisions.md)，确认哪些约束不能自行改变。
2. 再看 [数据与合规](compliance.md)，确认 B 站数据、登录、Cookie 和发布的边界。
3. 涉及日期或任务语义时，以 [排期规约](schedule-spec.md) 为准。
4. 涉及 DTO、错误或并发时，看 [API 契约](api-contract.md)。
5. 做界面或联调时，看 [前端对接清单](frontend-handoff.md)。
6. 需要理解代码分层、SQLite 和事务边界时，看 [后端架构](backend-architecture.md)。
7. 开发新版本时，按 [PRD](prd-v0.5.0.md) 的编号定位用户目标和验收条件，再查[开发清单](requirements-backlog.md)的前置条件。

若文档之间冲突，优先级为：`product-decisions.md` → `schedule-spec.md` →
`api-contract.md` → `frontend-handoff.md` / `backend-architecture.md` →
`prd-v0.5.0.md` → `requirements-backlog.md`。实现与契约不一致时，不得用实现反推为已确认语义；应记录
差异并决定是修实现还是正式修订文档。

## 当前实现边界

App 0.5.0 已接通的主链路：

- 持久化课程别名、顺序和当前课程，本地搜索与筛选，完成任务后短时撤销和只读刷新重试。
- 公开 B 站单视频、多 P 和公开收藏夹导入；本地多课程、课程刷新、软隐藏与恢复。
- `daily_episodes` 计划预览/apply、重新排期、完成、队列顺延、顺序缺口修复和逾期自动顺延的显式维护入口。
- 一次性加餐；长按任务选中后在目标日期点“移到这里”直接移动，无独立预览/确认层，
  后端内部仍执行 `previewMove` + `apply`。
- 历史日历支持整集补记、改期和删除。改期只更新观看记录。新增补记或删除后，由用户回到对应课程预览并应用新计划。
- “统计”页按本地观看记录汇总全部课程与单门课程的累计、本周、本月用时；区间并集去重，
  已隐藏课程排除，不混入计划分钟或播放位置。

尚未端到端交付：

- 手动创建课程、播放进度续播、任务重开、完整设置页。
- 正式签名分发与商店发布；仓库不附带 APK。

## 文档维护约定

- 应用版本固定为 `0.5.0`，Android `versionCode` 固定为 `16`；未获得明确发布指令不得修改。
- 文档修订号（如 `v0.13`、`Draft v0.22`）是文档版本，不是应用版本。
- 改变排期语义、接口边界、数据模型、平台范围、加密或备份策略时，先更新产品决策，
  再同步排期、接口、架构、前端和合规文档。
- 移动功能的用户界面统一写“调整日期 / 移动（Move）”“长按选中 → 点‘移到这里’”；
  后端内部实现可继续使用 `previewMove` 和 `apply`。
- 不确定是否属于 v1 的能力写入 `requirements-backlog.md`，不得在实现中临时扩权。

## v0.2.2 历史检查快照

- 统一门禁：`.\scripts\check.ps1` 依次执行 `npm --prefix app run check`
  （类型检查 + Jest）、`npm --prefix backend test`、
  `npm --prefix planner-core test`、`npm --prefix planner test`；
  `-WithExport` 额外执行 Expo Android 导出。
- App Jest **7 suites，23/23** 通过，TypeScript 类型检查通过。日历回归测试使用内存 SQLite，覆盖跨课程补记、改期、删除和单集重复补记。
- 后端测试 **165/165** 通过。
- `planner-core` 测试 **8/8** 通过。
- 参考规划器测试 **67/67** 通过。
- Expo Android 导出通过。
- 本次在隔离副本中按锁文件安装依赖并执行完整门禁。Android 真机冷启动、真实 B 站网络导入和客户端深链仍待设备验收。

验证命令与仓库构建说明见根目录 [README.md](../README.md)。
