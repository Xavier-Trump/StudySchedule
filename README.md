# StudySchedule

本地优先的考研网课学习计划 Android App。把公开的哔哩哔哩课程视频、分 P
视频或公开收藏夹整理成本地课程，按每天集数、每天分钟或截止日期生成学习计划，并记录实际完成情况。

当前版本：**0.5.0**（Android `versionCode` 16）

> 本项目与哔哩哔哩官方无关联，不登录、不保存 Cookie、不下载视频，也不读取个人
> 观看历史。公开页面接口并非哔哩哔哩面向第三方开发者的稳定契约；使用和分发前请
> 阅读 [数据与合规边界](docs/compliance.md)。

## v0.5.0 使用入口

- 在 Android 桌面长按空白处，从小组件列表添加“考研学习规划”。组件显示日期、完成数、剩余数与预计分钟，点击打开今日总览。
- 在“课程”页切换跟随系统、浅色或深色，设置每日提醒。提醒默认关闭，按北京时间检查今日待办，系统省电可能延迟投递。
- 从 B 站或浏览器分享文本到“考研学习规划”，点选公开链接查看预览，再确认导入。可直接关闭分享面板。
- 建议先在“课程 → 数据管理”导出备份。整库恢复会替换本地数据。文件选择、系统分享、提醒与小组件请在 Android 安装包中使用。

## v0.4.0 更新

- “统计”新增最近 12 周热力图，点选日期可查看当天记录。支持 7 天或 30 天趋势、单课筛选、课程占比、完成率、连续完成天数和计划对照。
- 单课按近 7 天学习速度估算完成日期，落后时可进入对应课程调整参数。样本不足、受阻或计划过期时说明原因。

## v0.3.0 更新

- 学习页新增跨课今日总览。单课可选每日集数、每日分钟或截止日期，支持倍速、笔记系数、每周休息和单次跳过日期。截止日无法按期完成时需确认接受超期任务。
- 学习页可批量设置已看范围。有日期的整集补记进入日历，日期未知的记录只用于排期，需用户预览后应用。
- 课程页的数据管理支持用户主动导出和整库恢复明文 JSON。备份未加密，请自行保管。文件选择依赖安装包中的 Android 本地模块。

## 功能

- 导入公开的哔哩哔哩单视频、多 P 视频和公开收藏夹，支持本地多课程管理、课程刷新、
  软隐藏与恢复。
- 按课程生成计划；完成、移到队尾、加餐和调整日期均在本地生效。
- 支持按课程原名、别名或作者搜索，按计划状态筛选，保存本地名称、顺序和上次选择。
- 刚点“看完了”后可在 8 秒内点“撤销”并确认，过时可通过日历修正。
- 调整日期使用“长按任务选中 → 点目标日期的‘移到这里’”，点按不会移动，也没有
  手势移动或二次确认页。
- 逾期未完成任务可在 App 启动、跨日回到学习页或手动刷新时自动顺延；普通读取不写库。
- 历史日历支持查看、修改日期、手动补记整集和删除记录；删除误触的“看完了”记录时，
  仅在关联任务仍为完成态的情况下恢复为待完成。
- “统计”页按本地观看记录汇总全部课程与单门课程的累计、本周和本月用时；同一集的重叠
  区间只计一次，已隐藏课程不计入。该数字是观看记录覆盖时长，不是精确专注时长。
- 所有课程、计划、任务和历史保存在本机 SQLite，同进程调用后端，不启动 HTTP 服务。

## 技术结构

```text
app/             Expo + React Native Android 界面
backend/         同进程 TypeScript 后端、SQLite 迁移与业务服务
planner-core/    前后端共享的纯函数排期核心
planner/         参考命令行、Golden 用例与脱敏 B 站 DTO fixture
docs/            产品、排期、接口、架构、前端与合规文档
scripts/         统一检查入口
```

数据流：

```text
React Native UI → backend services → planner-core
                              ↓
                        expo-sqlite
```

App 不依赖独立服务器。B 站适配层只请求公开元数据，响应 DTO 在进入业务层前完成校验
和归一化；接口变化或风控失败时应停止导入并保留既有本地数据，而不是绕过限制。

## 开发

要求：Node.js 24+、npm，以及 Android 真机或模拟器。当前只支持 Android。

```powershell
npm --prefix app install
npm --prefix app run start
```

Expo Go 仅用于开发调试，不代表正式构建或安全边界。使用本地 Android 工程运行：

```powershell
Set-Location app
npx expo prebuild --platform android
npx expo run:android
```

`app/android/` 是 prebuild 生成目录，不纳入仓库。

## 检查

在项目根目录运行：

```powershell
npm --prefix app run check
npm --prefix backend test
npm --prefix planner-core test
npm --prefix planner test
.\scripts\check.ps1 -WithExport
```

`npm --prefix app run check` 执行 TypeScript 类型检查和 Jest。`scripts/check.ps1`
依次执行上述四项检查；带 `-WithExport` 时再额外执行 Expo Android 导出，并写入被忽略的
`.verify-check-export/`。

## Android 构建

仓库不附带 APK。在项目根目录可以本地生成 ARM64 测试包：

```powershell
Set-Location app
npx expo prebuild --platform android
Set-Location android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=arm64-v8a
```

产物位于 `app/android/app/build/outputs/apk/release/app-release.apk`。本地默认构建
使用调试证书，只适合内部验收；对外分发前必须配置自有 release keystore，并重新核验
签名、`allowBackup=false`、权限和深链行为。

## 数据与隐私

- 不提供登录，不保存哔哩哔哩 Cookie、会话令牌或账号凭据。
- 不下载、转码、代理或再分发视频、字幕和弹幕；点击学习只尝试打开哔哩哔哩客户端，
  失败时回退到 HTTPS 页面。
- 课程标题、收藏夹条目、计划和历史记录属于本地个人数据，默认只存本机。
- “统计”只聚合本机 `watch_records`，不读取或导入哔哩哔哩个人观看历史。
- SQLite 数据库未做整库加密；Android 已设置 `allowBackup=false`，导出前需确认明文提示。恢复前请检查数据量和目标文件。
- 日志和诊断信息不得包含 Cookie、授权头、收藏夹隐私或完整本地路径。

完整边界见 [docs/compliance.md](docs/compliance.md)。

## 当前限制

- 手动创建课程尚未交付，当前新增课程只能从公开视频、多 P 视频或公开收藏夹导入。
- 播放进度续播、任务重开、批量刷新尚未交付。
- 自动顺延仅覆盖可安全处理的 active `daily_episodes` 计划；无法处理的计划会保留原状
  并报告原因。
- 真机冷启动、真实网络条件下的 B 站导入、长列表性能和官方客户端深链仍需持续验收。

## 文档

版本范围见 [v0.2.3 至 v0.5.0 产品需求文档](docs/prd-v0.5.0.md)。开发记录与验收命令见 [开发清单](docs/requirements-backlog.md)。

文档索引见 [docs/README.md](docs/README.md)。产品边界以
[产品决策](docs/product-decisions.md) 为准，排期语义以
[排期规约](docs/schedule-spec.md) 为准，接口以
[API 契约](docs/api-contract.md) 为准；当前实现与完整契约的差异在
[前端对接清单](docs/frontend-handoff.md) 和本文“当前限制”中持续记录。

## 许可证

项目代码以 [MIT License](LICENSE) 开源，Copyright (c) 2026 Xavier-Trump。

`app/LICENSE` 是创建 Expo 工程时保留的上游模板许可证，适用于对应的 Expo 模板部分；
第三方依赖、名称和商标分别受其各自条款约束。MIT 许可不授予哔哩哔哩内容、封面、
商标或接口的再分发权利。
