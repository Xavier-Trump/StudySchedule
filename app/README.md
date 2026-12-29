# 考研学习规划 Android App

版本 0.5.0（versionCode 16）。当前交付是 Expo SDK 58 + React Native 0.88 + TypeScript，
后端与 UI 位于同一 JS 运行时，SQLite 使用 `expo-sqlite`。仅支持 Android。

## v0.5.0 Android 集成

本地 Expo 模块 study-tools 提供系统文件选择、文本分享、桌面小组件和本地提醒。改动原生模块或 intent filter 后要重新 prebuild 并构建安装包。外观偏好在课程页设置，主题通过 React 上下文切换。提醒按上海时间调度，Android 13 及以上在用户开启时请求通知权限。

## v0.4.0 更新

- “统计”新增最近 12 周热力图，点选日期可查看当天记录。支持 7 天或 30 天趋势、单课筛选、课程占比、完成率、连续完成天数和计划对照。
- 单课按近 7 天学习速度估算完成日期，落后时可进入对应课程调整参数。样本不足、受阻或计划过期时说明原因。

## v0.3.0 更新

- 学习页新增跨课今日总览。单课可选每日集数、每日分钟或截止日期，支持倍速、笔记系数、每周休息和单次跳过日期。截止日无法按期完成时需确认接受超期任务。
- 学习页可批量设置已看范围。有日期的整集补记进入日历，日期未知的记录只用于排期，需用户预览后应用。
- 课程页的数据管理支持用户主动导出和整库恢复明文 JSON。备份未加密，请自行保管。文件选择依赖安装包中的 Android 本地模块。

## 当前页面与能力

底部固定导航有四页：

- **学习（默认）**：今日总览下方的课程分页显示 `01 / 02 / 03 / +`，页签与课程大卡同处一张 `courseDeck` 白卡，页签贴在卡片顶部；一页只显示当前课程的大卡、学习计划、`ScheduleWorkbench` 和今日任务，今日任务按当前课程过滤。切换课程会重新读取课程详情，并重置每天集数输入和计划预览。没有课程时引导去课程库。
- **课程**：列出全部本地课程（页码、集数、计划完成日期、当前课程标识）；点击课程回到学习页。每门课提供“刷新课程”和“隐藏课程”：刷新先预览远端差异，确认后只更新课程/单集元数据并标记计划可能过期，不自动重排任务；隐藏为软删除，保留任务与学习历史。被隐藏的课程会收进“已隐藏课程”折叠区，可展开并确认恢复；恢复只清除隐藏标记并递增课程版本，不重建计划、不重排任务、不改动历史。添加课程表单位于本页，支持粘贴单个公开 B 站视频链接预览并导入；公开收藏夹支持先预览、分页加载、多选后逐门导入，不会覆盖已有课程。本地别名、排序与上次成功选择的课程在冷启动后恢复。支持按作者、原名和别名搜索并叠加计划状态筛选。
- **日历**：按北京时间查看 `watch_records` 的观看历史、每日集数/时长、修改观看日期、手动补记整集已看；所有观看记录都可删除，删除始终移除历史，并在存在 active 计划时置 stale，只有关联任务当前仍为 `done` 时才撤销完成并恢复为待完成。补记支持从本地课程下拉选择课程，单集从本地单集目录选择并显示序号、标题和时长，不可用或零时长的集显示“不可补记”且不可选择。
- **统计**：按本地观看记录汇总全部课程与单门课程的累计、本周（周一至周日）和本月（自然月）用时；同一课程同一集的重叠区间合并计一次，已隐藏课程不计入。统计的是记录覆盖时长，不是精确专注时长。

修改观看日期只更新该历史记录的观看日期，不修改任务排期、递增课程版本或改变 `plan_stale`。新增手动补记或删除任一记录都会更新本地历史并递增课程版本，存在 active 计划时还会置计划 stale，但不会自动重排；需要回到学习页手动预览并应用计划，排期才会变化。

“移到队尾”调用后端 `defer`，把本集移到队尾并从北京时间今天重铺 pending，这个语义不变；“看完了”写入任务完成历史，首次成功后有 8 秒快捷撤销入口，删除前仍需确认。若较早的集被顺延到队尾，而当前 pending 已从更晚的集开始，课程大卡会显示顺序缺口横幅：有单一待办时可在原生确认后点“从第 N 集继续”，调用 `restoreSequenceGap` 只把该集移到队首并刷新；缺失任务或多段待办只在横幅提示，按钮仅进入“预览重新排期”，仍由用户确认 apply。修复不会修改每天集数，也不会自动重排或抹掉有意顺延。删除 task 历史记录可修正误触的“看完了”，但仅当关联任务当前仍为 `done` 时恢复 pending；任务已为 pending/skipped/superseded 或不存在时只删历史，重新预览/apply 后才按当前状态重排。加餐必须先预览再确认，不改变 `dailyEpisodes` 基准。调整日期采用“长按选中 + 点目标日”：长按待办卡片约 350ms 进入选中态（再长按一次或点“取消”退出），再点目标日期卡上的“移到这里”，直接 apply（内部仍走 preview+apply 的同一后端校验，但不弹确认预览）。点按卡片不会移动，也没有手势移动、滑动框或移动确认层，日程板就是整页自然滚动。学习历史只记录 App 内完成和用户手动补记，不读取 B 站个人观看历史。计划版本与 `planId` 属于内部实现，不在课表、计划预览或应用结果 UI 中展示。

打开 App、从后台回到前台且跨日，或进入“学习”页且跨日时，App 会先自动顺延逾期未完成的内容，再按顺延后的日期展示当天任务；手动“刷新今日任务”也会先执行一次顺延。调整日期操作若发现逾期未顺延，会先执行一次顺延并提示重新长按选中并选择新日期，不会自动重试。普通刷新只读取数据，不会改变排期。

当前仍未交付：进度续播、批量刷新。课程库已支持本地多课程选择与切换、公开收藏夹批量导入、单课刷新、软隐藏和隐藏课程恢复。

## 前端代码结构

- `App.tsx` 负责本地页面导航、来源解析与课程导入、课程切换、当前页面组合和滚动等 UI 编排；不自行计算计划或维护今日任务状态机。
- `hooks/useWorkspace.ts` 负责会话初始化与工作区读取；启动经 `catchUpAndReadWorkspace` 先显式顺延再读取，普通 `readWorkspace`/`refreshWorkspace` 只读取数据。
- `hooks/usePlanEditor.ts` 负责计划预览/apply、每天集数输入与步进器、计划错误，以及课程切换或任务刷新后的未应用预览失效；apply 前会拒绝 `coverageOk=false` 或 `courseId` 与当前课程不一致的预览。
- `hooks/useTodayTasks.ts` 负责 complete/defer、自动顺延、顺序缺口恢复、视频打开、今日/顺序提示和工作台刷新 token。
- 两个 hook 需要互相回调，`App.tsx` 在 `useLayoutEffect` 中把 `usePlanEditor.resetPlanFlow` 与 `invalidateUnappliedPreview` 赋给 ref，供 `useTodayTasks` 桥接调用，避免循环依赖；页面不复制 hook 内的业务状态。

## 开发运行

在 `app` 目录执行：

```powershell
npm install
npx expo start
```

同一局域网内的 Android 真机可用 Expo Go 扫码调试。Expo Go 不是发布产物，不能用来验收正式签名或 `allowBackup`。

```powershell
npm run android
```

需要已连接的 Android 设备或模拟器。

## 检查与构建

```powershell
npm run check
npx expo config --type public
npx expo export --platform android --output-dir .latest-export
```

`npm run check` 依次执行 `tsc --noEmit` 和 Jest。仓库根目录的统一门禁是
`.\scripts\check.ps1`；该脚本会运行 App 检查以及后端、`planner-core`、参考规划器测试，
带 `-WithExport` 时再执行 Expo Android 导出。

本轮验收 APK 使用 `app/android` 的 Gradle release 变体构建：

```powershell
cd android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=arm64-v8a
```

输出在 `android/app/build/outputs/apk/release/app-release.apk`。当前测试包使用 Android Debug 证书签名，只适合验收，不是商店发布签名。正式发布必须改用自有 release keystore，并重新验证 `allowBackup=false`、权限和深链。

## 数据与安全边界

- 只访问公开 B 站元数据，不登录、不保存 Cookie、不下载视频；收藏夹导入只支持公开收藏夹。
- `watch_records`、课程标题和任务都是本地个人数据；数据库未做 SQLCipher/应用层加密。
- `app.json` 设置 `android.allowBackup=false`；用户显式导出的 JSON 为明文，导出前必须提示“备份未加密，请自行保管”。
- 不把播放位置自动当作完成，不把任务完成记录自动当成整集已看基线。
- Android 启用 edge-to-edge；底部导航目前使用保守的底部留白，真机手势导航和三键导航仍需在发布验收中检查。

## 根外源码与 Metro

`metro.config.js` 把 `watchFolders` 指向项目根，并在
`resolver.nodeModulesPaths` 中加入 `app/node_modules` 与
`project-root/node_modules`。页面通过相对路径导入
`../backend/src/index.ts` 和 `../backend/src/db/openExpoDatabase.ts`，
没有复制后端源码，也没有启动 HTTP 服务。
