# AI 维护手册（YTVDLT Desktop）

> 给下一个接手的人／AI：不看任何历史报告，也能在十分钟内知道
> **项目是什么、文件夹干什么、改哪个文件、先排查哪里、改完怎么验、验完交什么**。
>
> **本手册只写不会过期的结构知识**：路径、命令、规则、契约、分诊顺序。
> 版本号、测试数、覆盖率、PASS 数、交付状态、某版实测结论一律**不写**——它们每天在变，
> 抄进来就必然腐烂。版本流水在 `CHANGELOG.md`，决策原文在 `DECISIONS.md`。
>
> 平台：Windows 10/11 x64（Electron 45 + yt-dlp 随包）。
> 一句话：**Electron 桌面下载器；前端零依赖静态页，主进程只做编排，真正的下载交给随包的 yt-dlp。**

---

## 0. 维护铁律

**每次改完代码，必须在回复末尾输出「修改文件清单」**（业主据此提交）：

```
### 修改文件清单
| 文件 | 改动 | 影响 |
|---|---|---|
| packages/ui/src/pages/queue/queue.js | 修 X | 队列页按钮 |
| docs/DECISIONS.md | 追加 D-xx | 决策记录 |
（未改动的不列；新增文件标「新增」）
```

1. **不要动 `packages/shared/src/request.ts`**（D-50 冻结，逐字节锁定）。
2. **不要往 `devDependencies` 加新依赖**（D-61 白名单只允许 `electron-builder` / `electron-updater`）。
3. **不要改 `apps/desktop/electron-builder.yml` 的 `files` glob**。要加文件进包，走 `extraResources` 或用 esbuild 内联（D-75）。
4. **不要在别人的原稿／文档里加「由 AI 生成」之类声明。**
5. **改行为必须留决策记录**：`docs/DECISIONS.md` 追加 `## D-<下一编号> · 日期 · 标题`，写「现象／根因／决策／验证／未覆盖」。
6. **不要把 `SKIPPED` 改成 `PASS`**，除非前置条件真做完了。
7. **删除文件只能进回收站，禁止永久删除**（细则见 §0.1）；应用内「同时删除本地文件」也必须走 `shell.trashItem`。
8. **改 UI 后不得全量覆盖截图基线，也不得改结论迁就新 UI**：按 §7 的「按 case 重建」流程做，并在 `DECISIONS.md` 写明重建范围。
9. **默认只打安装版**（`--win nsis`）。便携版与更新清单属点名项，业主说「打包」才跑；不要主动打包（一次约 5 分钟）。
10. **改了本手册或 `BUILD-HISTORY.md` 要同步外层阅读副本**：业主在 `C:/Users/leolee/Desktop/YTVDLT/docs/` 放了副本，两边不一致会让人拿着旧规则干活。
11. **版本号按 §7 的十进制进位规则取**，任一段都不写两位数；发版前查 `CHANGELOG.md` 确认下一版号。
12. **维护完成后不要主动推送仓库或发布 Release**。等业主明确说「上传仓库」/「发布 release」再执行；执行后把仓库地址、分支、提交号与上传方法一起交给业主或下一位接手者（见 §11）。推送和发布是对外动作，不是收尾的自动步骤。**`main` 已受分支保护（§7.1）：任何推送只能推分支再开 PR，直推 `main` 会被 GH013 拒绝；不要试图找 API 绕过或临时关规则。所有推送统一走长期分支 `dev`（§7.1），不要为每一轮改动新建带编号的分支；PR 一律由业主自己创建，AI 不代开、不代合并。**
13. **`README.md` 与 `README.zh-CN.md` 必须同时改**（D-100）：英文是默认门面，中文是镜像，两份章节一一对应、顶部各有语言切换行。只改一份等于制造两种真相；`docs/assets/` 里的截图随之更新时也要确认两份引用一致。
14. **GitHub Release 说明一律用英文**：Release 页面是仓库门面，面向国际读者；中文只写进 `CHANGELOG.md` / `DECISIONS.md` 这类内部文档。发版时把英文说明贴进 Release，不要把中文正文直接发出去（`DECISIONS.md` 里的 D-xx 编号可以保留，作为可追溯的括注）。
15. **拆分出来的模块不许回填**（D-225 / D-226）：新增职责一律按 **§3.0 落点表**写进对应模块，**不要图省事写回 `m5-channels.ts` / `queue.js` / `yt-dlp-engine.ts` / `task-queue.ts`**——这四个文件已按职责拆开，现在只承担「兼容入口 + 状态 owner」两项职责；把新逻辑塞回去，下一轮就会重新长回两千行，拆分白做。`settings.js` 已按 P2 拆分（D-297）：五个功能面板在 `pages/settings/panels/*.js`（`YTVDLTSettingsPanels` 工厂契约，加载零 DOM/零 bridge），新面板逻辑进对应面板文件，主题核心 / 目录导航 / 本版更新内容仍留在 settings.js，**同样不许回填**；`queue.js` 已按 P3 拆分（D-298）：卡片纯渲染与按钮矩阵在 `pages/queue/queue-card.js`（`YTVDLTQueueFeatures.card` 工厂 + `actionsFor` 导出，加载零 DOM/零状态、不读页面可变状态），新卡片逻辑进 queue-card.js，页面状态 / 轮询 / 动作派发仍留在 queue.js，**同样不许回填**；星标引导已按 P4A 拆分（D-299）：`pages/queue/queue-star-prompt.js`（独立顶层 `YTVDLTQueueStarPrompt` 工厂，加载零 DOM/零 timer、不读页面可变状态，timer/对话框状态随控制器走），星标引导新逻辑进该文件，**同样不许回填**；任务操作已按 P4B 拆分（D-300）：`pages/queue/queue-task-actions.js`（独立顶层 `YTVDLTQueueTaskActions` 工厂，加载零 DOM/零监听、不读页面可变状态；contextTask/pending/右键菜单/D-116 模态随控制器走，select-all/排序/无痕开关留守 queue.js），删除/清空/右键菜单新逻辑进该文件，**同样不许回填**；提交/预检已按 P5 拆分（D-301）：`pages/queue/queue-download.js`（独立顶层 `YTVDLTQueueDownload` 工厂，加载零 DOM/零状态；enqueueing/预检取消条/确认框随控制器走，choice 与 D-239 无痕闸门留守 queue.js 经 gated call 过界），提交/预检新逻辑进该文件，**同样不许回填**；`m4-host.ts` 已按 P6 拆分（D-302/D-303）：defaults 装配与 D-254/D-279 拒绝错误族在 `m4-defaults.ts`、格式折叠在 `m4-format.ts`、路径助手在 `m4-paths.ts`、三条 intake 在 `m4-intake-{single,playlist,txt}.ts`（共享只读 `M4IntakeContext`——readDefaults 是唯一 config 读点、single/TXT 序列经 `nextSharedSeq` 共享、playlistSeq 留模块域），m4-host.ts 只留组装根与旧导出再导出，**新 intake/default/path 逻辑进对应文件，同样不许回填**；`electron-entry.ts` 已按 P7 拆分（D-304/D-305）：启动环境解析在 `startup/environment.ts`、createHost 装配在 `startup/host.ts`、退出管线（D-247 取消 / D-252 私有清理 / D-257 quit gate）在 `startup/shutdown.ts`——可变引用（hostRef / configRef / thumbnailsRef / subtitlePreviewRef / loggerRef）留在 electron-entry 的函数作用域、显式传递，绝不做成模块级全局；electron-entry.ts 只留组合根（electronSurface / D-214 surface / bootstrap 接线 / 更新包清理）与旧导出再导出，**新启动/装配/退出逻辑进对应 startup 文件，同样不许回填**；S1–S3（D-314，同样不许回填）：bootstrap 的信任/语言纯函数在 `main/bootstrap-trust.ts`（bootstrap.ts 只留再导出）、下载域 IPC 在 `main/m5-download-{shared,start}.ts` 与 `m5-{txt,playlist}-handlers.ts`（`m5-download-handlers.ts` 只留组装根）、队列进度文案在 `pages/queue/queue-format.js`、live-only 装载器与其全部挂载状态在 `pages/queue/queue-module-loader.js`；P8 纯函数抽取（D-306/D-307/D-308）：task-queue 的 `artifact-acceptance` / `copy-suffix` / `subtitle-ownership`、thumbnail-cache 的 `thumbnail-index` / `thumbnail-report`、app-update-service 的 `app-update-artifacts` 已各自独立成模块并配单测，状态机与可变字段留原 owner，**同样不许回填**；`subtitle-picker.js` **尚未拆分**（D-225 缓拆），新逻辑照旧写进它的选择规则区，不得把无关职责塞进来。判据不是文件大小，是**职责**：一处逻辑同时干两件事就该拆，同一职责散在三个文件就该并。

### 0.1 删除文件的规定（一次真实事故换来，不可协商）

事故：迁移目录时未校验就 `Remove-Item -Force` 清理残留，把 `.git` 与根目录配置永久删除，
`LICENSE` 和 git 历史至今未找回。`Remove-Item -Force` / `rm -f` **不进回收站**。

任何删除必须同时满足：

1. 只能进回收站：用 `Microsoft.VisualBasic.FileIO.FileSystem::DeleteFile/DeleteDirectory` +
   `RecycleOption.SendToRecycleBin`。**禁止** `Remove-Item -Force`、`rm -f/-rf`、`rd /s /q`、`shutil.rmtree`。
2. 先备份到项目外临时位置，确认新位置可用再删。
3. 移动/复制后**校验再删源**：核对文件数与 `package.json`、`.git/HEAD`、`LICENSE` 存在。
4. 单次删除 ≤ 50 个文件（本机 safe-delete 守卫阈值）。
5. 删前列完整路径给业主确认，尤其 `.git`、`LICENSE`、`docs/`、`resources/`。
6. 构建产物（`dist-*/`、`coverage/`、`node_modules/`）虽可再生，**同样走回收站**。

---

## 1. 先自证，再看文档

```bash
ls package.json pnpm-workspace.yaml turbo.json apps packages scripts   # 缺一个就说明目录不对
git log -1 --oneline                                                 # 最近一次提交
node -e "console.log(require('./package.json').version)"              # 仓库版本（打包后回到发版基准）
```

**事实来源优先级（冲突时按此采信）**

1. 代码本身（`grep` 出来的实现）
2. 当场跑出来的结果（`npm test` / `run-e2e.mjs` / `handoff-check.mjs`）
3. 代码注释里的决策编号 `D-xx`
4. `docs/DECISIONS.md`
5. `docs/*-REPORT.md`（历史快照，**大概率已过期**）

文档里的数字一律只是当日快照，引用前现跑一次。`node scripts/handoff-check.mjs` 会把文档数字
和仓库现状对账；**它报不一致就是文档旧了，改文档，不要改结论**。

---

## 2. 目录地图（每个文件夹干什么）

```
ytvdlt/
├── apps/desktop/                  # Electron 唯一可执行外壳
│   ├── src/main/                  # 主进程：窗口、托盘、菜单、IPC 编排、宿主装配
│   ├── src/preload/               # contextBridge 白名单（渲染层唯一出入口）
│   ├── src/main/adapters/         # 真实 node/electron 能力注入（CorePorts 实现）
│   ├── electron-builder.yml       # 打包配置：files / extraResources / nsis / publish / 图标
│   ├── build/installer.nsh         # NSIS 自定义宏：图标缓存 / 精确路径进程守卫 / D-358 迁移调用
│   ├── build/migrate-user-data.ps1 # D-358 旧版用户数据迁移脚本（安装器用 PowerShell 运行；纯 ASCII）
│   ├── build/icon.ico             # 应用 / 安装包 / 快捷方式图标（由脚本生成）
│   └── dist/                      # 【生成】build-desktop 产物，会被打进 asar
├── packages/
│   ├── shared/                    # 纯类型 + 常量：IPC 通道、请求/任务/错误/更新契约
│   ├── core/                      # 纯逻辑（禁 node:*）：队列、校验、路径、配置、错误映射
│   ├── engine-ytdlp/              # yt-dlp 适配：argv、进度解析、产物清单、子进程启动环境
│   └── ui/src/                    # 零依赖静态前端：pages / styles / shell / i18n / theme / dialogs / about
├── resources/runtime/win-x64/     # 随包二进制：yt-dlp / ffmpeg / aria2c / node（不进 git）
├── scripts/                       # 构建、测试、验收、烟测脚本（见 §7）；`acceptance/` 是 M1–M5 验收聚合器（index 分发 + 每里程碑一文件 + shared 管道 + m3-data 大表）
├── tests/                         # unit / contract / integration / e2e（截图基线在 e2e/baselines）
├── docs/                          # 设计、决策、里程碑报告、本手册、版本流水
├── reports/                       # 【不入库】本地证据：烟测 JSON、截图、日志
└── dist-<version>/                # 【不入库】当前交付包（Setup + blockmap + latest.yml）
```

**依赖方向（单向，`check-layering.mjs` 会拦）**

```
ui（零依赖） ← preload ← apps/desktop
                 ↑
      shared ← core ← engine-ytdlp
```

`core` 里禁止 `node:fs` / `node:child_process` / `electron`；外部能力一律经 `CorePorts` 注入。

---

## 3. 功能 → 代码位置（最常改的重点文件）

### 3.0 新代码落点（拆分后不许回填，D-225 / D-226）

一句话判据：**有 DOM / bridge / timer / 进程 / I/O / 隐式全局 / 闭包可变状态 → 留在原 owner；都没有（纯函数、纯 DTO、纯字符串规则）→ 必须进新模块。**

| 要加的东西 | 写到哪 | 不要写回 |
|---|---|---|
| M5 新通道的 handler 体 | 按域进 `m5-{task,site,settings}-handlers.ts`；下载域已再拆（S2 D-314）：`DOWNLOAD_START` → `m5-download-start.ts`、TXT 对 → `m5-txt-handlers.ts`、播放列表三通道 → `m5-playlist-handlers.ts`，共享枚举/读取器在 `m5-download-shared.ts`；D-324 起电源域独立成 `m5-power-off-handlers.ts`，组合根按第五域合并（`POWER_OFF_STATUS` / `POWER_OFF_ARM`）；D-327 起下载控制域独立成 `m5-download-control-handlers.ts`（`DOWNLOAD_CONTROL_GET` / `SET`），组合根按第六域合并 | `m5-channels.ts`（组合根只做类型 + 合并 + 共享闭包） |
| 通道名 / payload 白名单 / DTO 投影 / 入参校验 | `m5-contracts.ts`（通道名本体仍只能改 `shared/src/ipc.ts`，append-only） | 组合根或各域文件 |
| 预检 controller、取消/状态通道、进度映射 | `m5-channels.ts` 的 **D-160 共享闭包（唯一实例）** | 任何域文件；**禁止**新建第二个 scopes registry |
| M4 下载入队（defaults 装配 / 格式折叠 / 路径助手 / 三条 intake） | defaults：`m4-defaults.ts::readDefaults`（D-254/D-279 拒绝错误族同文件）；格式：`m4-format.ts::applyFormatChoice`；路径：`m4-paths.ts::resolveTempDirFor` / `withExpandedPaths` / `resolveAria2cPath`；intake：`m4-intake-{single,playlist,txt}.ts`（共享只读 `M4IntakeContext`——readDefaults 唯一 config 读点、single/TXT 序列经 `nextSharedSeq`、playlistSeq 留模块域；P6 D-302/D-303） | `m4-host.ts`（组装根 + 旧导出再导出，不许回填）；绕过 `M4IntakeContext` 各自读 config；intake 内重建无痕等待或复制拒绝文案 |
| electron-entry 启动环境 / createHost 装配 / 退出管线（before-quit 取消、私有清理、quit gate） | 环境：`startup/environment.ts::resolveStartupEnvironment`（`app` 五值经访问器注入，P7 D-304）；装配：`startup/host.ts::createHostFactory`（shell / clipboard / nativeTheme / dialog / app / D-214 surface 经结构切片注入）；退出：`startup/shutdown.ts::installShutdownPipeline`（`refs` 显式传入，P7 D-305） | `electron-entry.ts`（只留组合根 + 旧导出再导出，不许回填）；把可变引用做成模块级全局；startup 模块直接 `import 'electron'`（保持注入 seam，B1/D-39 离线可测） |
| 缩略图缓存新增（index 解析 / DTO / 名守卫 / 签名嗅探；prune / purge 报告形状） | index 层：`main/thumbnail-index.ts`（`parseIndex` / `emptyIndex` / `isSafeCacheName` / `signatureOf` / `IndexEntry` / `IndexFile` / `INDEX_NAME` / `IMAGE_EXTENSIONS`，P8 8B D-307）；报告：`main/thumbnail-report.ts`（`ThumbnailPruneReport` / `ThumbnailCoverPurgeReport` / `emptyReport`） | `thumbnail-cache.ts`（缓存状态机唯一 owner——index / byTask / failedUntil / write chain / prune / purge 不许移动或回填；报告类型经其再导出保持旧导入路径） |
| 应用更新新增（安装包文件名清洗 / D-104 sidecar / 隔离移动 / D-219/D-253 installBaseline） | `main/app-update-artifacts.ts`（P8 8C D-308：safeFileName / sidecarPath / readSidecar / writeSidecar / isolateFile / installBaseline） | `app-update-service.ts`（更新状态机唯一 owner——phase / installerPath / verifiedSha256 不许移动或回填；installBaseline 经其再导出保持旧导入路径） |
| 队列页纯显示逻辑（DTO 投影 / 枚举镜像 / 格式化 / 进度模式 / 筛选计数） | `pages/queue/queue-model.js` | `queue.js` |
| 队列页 DOM、事件、轮询 timer、页面状态 | `pages/queue/queue.js`（**唯一状态 owner**） | `queue-model.js`（必须保持零依赖，不得读 DOM / bridge）；`queue-card.js`（卡片模块不读页面可变状态） |
| 队列页进度文案（字节/速度/ETA/阶段/进度行/cardText） | `pages/queue/queue-format.js`（S3.1 D-314：`YTVDLTQueueFormat({t})` 返回八个纯函数，读 `YTVDLT.shell` 与 `queueModel.percentLabel`；零 DOM / 零状态） | `queue.js`（只留 `var f = queueFormat.f` 委托） |
| 队列页 live-only 组件装载（字幕选择器 / TXT 导入 / 播放列表 / 支持网站 / 格式面板） | `pages/queue/queue-module-loader.js`（S3.2 D-314：`YTVDLTQueueModuleLoader(ctx)`，ctx 10 键；**挂载状态变量唯一实例**在这个模块里，页面只经 `get*Picker/get*Import` 与 `notifyUrlChanged` 访问；格式面板先串行加载 `formats/format-picker-dom.js` 再加载 `formats/format-picker.js`） | `queue.js`（不得再存第二份 loader 状态；不得把 mount/ensure 逻辑写回） |
| 逐格式选择生产链路（live 预览 / 结构化选择 / 票据） | `shared/src/format-preview.ts`；`core/src/format-preview/`（白名单投影 + 独立票据缓存）；`apps/desktop/src/main/format-preview-service.ts`、`format-selection.ts`、`m5-format-handlers.ts`、`m5-download-start.ts`、`m4-format.ts`；`ui/src/formats/format-picker{,-dom}.js`、`styles/format-picker.css` | 把 `MediaFormat.url` 回传渲染层；渲染层拼 `-f` 字符串；把 `formatPatch` 交给渲染层；改冻结的 `request.ts`（D-50） |
| 队列页卡片渲染（卡片 DOM / 缩略图 / 进度条四态 / 按钮矩阵 / 右键委托） | `pages/queue/queue-card.js`（P3 D-298：`YTVDLTQueueFeatures.card(ctx)` 工厂返回 `{renderCard}` + `YTVDLTQueueFeatures.actionsFor(task, liveActive)` 导出；ctx = `{doc,t,toFileUrl,onAction,onDelete,isSelected,onSelect,onContextMenu,isLive,cardText}`；加载零 DOM/零状态；进度文案唯一来源是 queue.js::cardText 经 ctx 下发，零复制） | `queue.js`（卡片渲染不许回填）；queue-card 源码出现页面可变状态字面量会被 smoke 契约守卫拦截 |
| 队列页「去 Star」引导（timer / 动态对话框 / 每会话一次 CHECK） | `pages/queue/queue-star-prompt.js`（P4A D-299：**独立顶层** `YTVDLTQueueStarPrompt` 工厂，ctx = `{doc,t,call,isLive,getTasks}`——getTasks 回传 live 原始列表（未知 null），**不是** tasks() 的 SAMPLE 兜底；返回 `{schedule,maybeCheck,show,close,state,dispose}`；忙判定红线 = 仅 Running/FetchingInfo；queue.js 首帧 render 前 `assertQueueModulesRegistered` 查工厂 + 实例六方法，缺失即 throw） | `queue.js`（星标引导不许回填）；把 `hasActiveTask`（轮询节奏判定：非 live/未知→false）当星标忙判定用（两者语义相反） |
| 队列页任务操作（右键菜单 / D-116 删除与清空对话框 / performRemoval / clearHistory） | `pages/queue/queue-task-actions.js`（P4B D-300：**独立顶层** `YTVDLTQueueTaskActions` 工厂，ctx = `{doc,t,call,notify,refresh,isLive,emit,getTasks,getSelectedIds,forgetSelection,onAction}`——getTasks 是**页面视图列表**（含 fixture 兜底），与星标控制器的同名键语义刻意不同；HISTORY_STATES 读共享 queueModel；folder 判定复用 P3 `actionsFor(task, ctx.isLive())` 零第二份矩阵；返回含 `dispose`（移除两条 doc 级监听）；合并注册检查查工厂 + 实例八方法） | `queue.js`（任务操作不许回填）；把 select-all / 排序 / 无痕开关塞进控制器（视图态 + D-239 入队闸门留守 queue.js）；再写一份 `actionsFor` |
| 队列页提交/预检（payload 构建 / 可取消预检条 / 不确定态确认框 / 入队流） | `pages/queue/queue-download.js`（P5 D-301：**独立顶层** `YTVDLTQueueDownload` 工厂，ctx = `{doc,t,call,notify,refresh,isLive,getChoice,getSubtitlePicker,getPlaylistImport}`——call 即页面 gated call，D-239 无痕等待逻辑留守 queue.js 零复制；choice/无痕开关留守；字幕与播放列表组件经访问器触摸；payload 含 D-160 operationId 逐字不动；返回含 `dispose`（关两个瞬态浮层）；合并注册检查查工厂 + 实例五方法） | `queue.js`（提交/预检不许回填）；改任何 IPC 通道 / payload 字段 / 六态语义 / 无痕等待 / 错误码文案（要改先立决策）；在控制器内复制敏感通道清单 |
| 设置页/字幕组件的新面板、新规则 | 设置页：按 **D-297 契约**进 `pages/settings/panels/<name>-panel.js`（挂 `YTVDLTSettingsPanels.<key>` 工厂，加载零 DOM/零 bridge，settings.js 固定序 install，缺面板报错不静默）；字幕组件：`subtitle-picker.js` 的选择规则区，**保持一个页面一个状态 owner** | 另建第二个页面状态 owner；把别页职责搬进来；面板触碰 THEME_STATE（面板只拿 `ctx = { doc, t, call, notify }`）；绕过 settings.js 的注册检查直接装面板 |
| yt-dlp 输出分类、stderr 关键字判定 | `engine-ytdlp/src/precheck-classify.ts` | `yt-dlp-engine.ts` |
| 路径 / 字符串纯规则（如 aria2c 目录推导） | 同目录单职责文件（`aria2c-dir.ts` 即范例） | 同上 |
| UTF-8 字节账目 / 尾缓冲 | `engine-ytdlp/src/utf8-tail.ts` | 同上 |
| task-queue 纯函数（并发规则、快照指纹、历史条目、错误归一、D-184 入库主门判定、D-101/D-237/D-273/D-275/D-278 副本命名队列策略、D-131/D-209 字幕归属校验） | `core/src/task-queue/{concurrency,snapshot-projection,history-entry,app-error}.ts` + `{artifact-acceptance,copy-suffix,subtitle-ownership}.ts`（P8 8A D-306；有状态边——logSink 写、transition、claims/records 字段——留在类内） | `task-queue.ts`（只留 `TaskQueue` 类与全部可变字段） |
| 类实例字段 / 进程句柄 / 取消标记 / 写盘队列 | 原类原处（**唯一 owner**），不得复制到新模块 | 任何新拆出的纯函数模块 |
| **有效引擎（bundle vs 覆盖）解析与刷新** | 判定纯函数 `main/runtime-overrides.ts`（`decideEffectiveYtdlp` / `resolveEffectiveYtdlpEngine` / `overridePathFor`，D-366：state 条目 + 覆盖文件实测 size+sha256 + 版本**严格大于**包内清单才用覆盖，缺失/损坏/篡改/同版/旧版一律回退 bundle）；**会话内可重解析持有者 `main/effective-engine.ts`（D-367）**——`createEffectiveEngineRef` 返回 `{path,version,useOverride,reason,refresh}`，`refresh()` 串行重解析（包内清单 + `runtime-state.json` + 覆盖文件实测），**解析抛错保持原值并记 warn**；消费方一律经访问器取值：`engine` 传 `enginePathProvider`（`yt-dlp-engine.ts` 私有 `enginePath()`）、`component-updater.ts` 组件 spec 传 `pathProvider`、EngineUpdateService 传 `enginePathProvider`，换件成功的 `onUpdated` / `onComponentChanged` 由 `startup/host.ts` 接到 `refresh()` | 启动时把路径当常量传死（更新成功后同会话仍跑旧 bundle、检查回显旧版本）；在 host 里各自再解析一遍；把覆盖判定复制到第二处；engine / updater 各自缓存路径 |
| **打包编排 / lock 门禁** | 唯一入口 `scripts/pack-desktop.mjs`（fetch `--only=all --latest --require-latest` → `--finalize` → `check-runtime` → `verify-pack-runtime` → `build-desktop` → `electron-builder`，任一步非零即停；还原被 electron-builder 改写的根 `package.json`，**还原失败不改写 builder 原始退出码**，仅在 builder 成功时判失败，D-367）；lock 纯函数 `scripts/lib/runtime-lock.mjs`（`packLockIssues` 另拒 `version !== tag` 与非 `latest` 来源，D-367）；独立校验 `scripts/verify-pack-runtime.mjs`；`desktop-pack.yml` **只调用唯一入口**（D-367） | 在 workflow 里逐步复制打包命令（两套编排漂移、CI 可绕过唯一入口）；绕过唯一入口直接跑 electron-builder；给根 `package.json` 加 script（D-365 业主裁决：零改动） |
| 认证（Cookie Profile / Vault / 导入票据 / 解析上限 / 状态 / **A2 解析·租约·三条链路注入** / **A3 注册表·登录编排·Cookie 导出**） | `apps/desktop/src/main/auth/*.ts`：`auth-constants.ts`（**全部上限常量集中在此**）、`cookie-parse.ts`（纯 Netscape 解析，按**字节**判上限；A2 起另出 `domainAuthorizesHost` / `cookieAppliesToHost` / `filterByHost`，**域边界语义 + 子域分支要求域名至少两个标签**；A3 起再出 `isCookieDomainShape`，导出与导入共用同一条域名形状规则）、`cookie-vault.ts`（safeStorage 异步三件套 + 原子写 + fail-closed）、`profile-store.ts`（非敏感元数据；A3 起 `source` 接受 `manual-import` / `embedded-login`）、`import-ticket.ts`（TTL / 单次 / 绑定 webContents，**只驻留内存**）、`auth-service.ts`（组合；A3 起 `saveLoginProfile` 与手动导入共用 `persistProfile` 一条写路径）、`validation.ts`（五态词表 + `isCredentialUsable` + `classifyValidation`；`expired` 是唯一硬拒绝）、`cookie-resolver.ts`（**URL → 账号的唯一实现**：最具体优先、Profile 命中即压制 Legacy、存储读不出来是**拒绝**）、`cookie-task-lease.ts`（每 scope 一份 `<dataDir>/auth-work/<leaseId>/cookies.txt`，五道守卫 + 启动清扫，**不进回收站**）、`auth-refusal.ts`（入队解析结果与带码拒绝）、`auth-runtime.ts`（把同一个 resolver + 同一个 lease 接到入队 / 预检 / 执行三条链路）、`auth-provider-registry.ts`（A3：Provider 声明整条校验、导航白名单 `isOriginAllowed`、分区名 `partitionFor`；**出厂 `AUTH_PROVIDERS` 为空**）、`cookie-export.ts`（A3：Electron Cookie 窄切片 → `ParsedCookie[]` + 探测请求头）、`auth-login-service.ts`（A3：start / complete / cancel / logout / deleteAccount 编排） | `m5-channels.ts` / `m5-host.ts` / `startup/host.ts`（只装配，不实现）；**auth 模块里不许 `import 'electron'`**——适配器在 `adapters/safe-storage.ts` / `adapters/auth-file-picker.ts` / `adapters/auth-work-io.ts` / `adapters/electron-auth-session.ts`（登录窗口 + 独立 Session）/ `adapters/auth-validation-probe.ts`（探测，走 `http-policy`），由 `startup/host.ts` 注入 |

**新增一个要被页面加载的 UI 模块，必须同步四处装载链**（漏一处 = 运行时静默失败或基线漂移）：① 页面 `index.html` 的 `<script>` 插入位置（普通脚本、非 ES module、顺序敏感）；② `tests/unit/ui-module-load-smoke.test.ts` 的 `MODULES` 清单；③ 两个 VM harness（`queue-page-harness.ts` / `subtitle-picker-harness.ts`）的 sources 与执行序，以及 `ui-queue-page.test.ts` 的 import 装载序（D-187 路线）；④ `tests/e2e/baselines/*.dom.html` 对应基线（行为等价的装载链变更按 D-58/D-297/D-298 判例手工加确定性 script 行，PNG 必须 0px，不跑 `--update-baselines`）。字幕组件是**唯一**例外：只能由 `queue.js` 动态装载，任何静态 `<script>` 引用都会被 `subtitle-picker.test.ts` 的回归门判违例。

### 3.1 大文件拆分与防回弹（D-314 / D-315 / D-317）

**拆分判据（move-only）**

- 允许的差异只有五类：`import` 路径、`ctx` 注入、`export` 再导出、文件头注释、缩进。**条件、错误码、日志文案、IPC 字段、DOM 结构、CSS class 任一变化都不是 move-only**，要单独开 bug 单，不要混进拆分提交。
- 复核方法：`git diff --color-moved=dimmed-zebra` 看搬移，再做一次**具名函数归一化比对**（去掉全部空白与 `export` 关键字后逐字相等）——眼睛看不出的改动只有机器比对能兜住。
- 新文件门槛：**<400 行不写预算**；400–600 只 warning；**>600 直接 violation**（`check-file-size.mjs`）。旧文件预算必须同步下调到新行数，否则它能悄悄长回去。
- 单一状态 owner：有 DOM / bridge / timer / 进程 / 隐式全局 / 闭包可变状态 → 留在原 owner；纯函数 / 纯 DTO / 纯字符串规则 → 进新模块。**拆出去的状态只能有一份**（范例：`queue-module-loader.js` 的八个挂载变量全随迁，页面只经 `get*` 访问）。
- 预算只降不升：`--write-baseline` 取 `min(已记录, 当前)`（D-313）。**合法的上调必须手工改预算文件并写进决策记录**——`queue/index.html` 因两批拆分各加一条必备 `<script>` 从 373 调到 375（D-376 再上调到 378）就是唯一的例外，理由是「装载链必需」。
- **注释也算行**：`check-file-size` 按行计，注释和空行一样占预算。T3 实测两处头注释只多写 1–5 行就被 VIOLATION 拦下（`queue.js` 1303 > 1302、`bootstrap.ts` 587 > 582）——要么压缩措辞，要么同时删等量行，别指望「只是注释」能过。
- 拆分提交**一批只做一件事**（S1 / S2 / S3.1 / S3.2 / S5 各自一个 commit），任何一步测试红了回滚那一步，不许靠改基线过。

**剩余大文件与保留理由**（>600 行非豁免；D-317 后已无观察名单内的适配器文件）

| 文件 | 行数 | 为什么不拆 |
|---|---:|---|
| `pages/queue/queue.js` | 1368 | S3 之后剩下的是页面状态 owner：`render` / `patchProgress` / 轮询 / 动作派发 / 工具栏接线。再拆会把单一状态源拆散（S4 toolbar 已按任务书停止条件放弃：需要把 choice / model / subtitlePicker / taskActions 改成十几个 getter/setter） |
| `subtitles/subtitle-picker.js` | 959 | D-225 缓拆：对话框与状态机拆开会制造第二份状态；最多抽 `isHttpUrl` / `isExpired` / `unique` / `usableFormats` / `trackLabel` 这类纯规则（约 80 行） |
| `playlists/playlist-import.js` | 623 | 动态加载的单文件组件；拆 view 需要再加一条动态依赖加载链，收益约 150 行，不划算 |
| `startup/host.ts` | 831 | createHost 装配根；依赖注入面大，等下次改更新链路时一起做，不单独动 |

D-317 已把四个原 >600 文件拆到 600 以下（新文件均 <400，按规则不登记预算）：
`node-ports.ts` 227 + `node-fs-port.ts` 206 + `node-process-port.ts` 263；
`http-policy.ts` 375 + `http-address-classify.ts` 209；
`local-file-status-port.ts` 252 + `trash-errors.ts` 37 + `trash-preflight.ts` 300；
`electron-update-network.ts` 557 + `update-proxy-config.ts` 146 + `update-redirect-policy.ts` 57。

五个 **exempt**（`messages.js` / `task-queue.ts` / `thumbnail-cache.ts` / `yt-dlp-engine.ts` / `app-update-service.ts`）保留原 reason，见 `scripts/file-size-budgets.json` 的 `exempt` 块：它们是状态机或双语字典的唯一 owner，增长只 warning 不 violation，拆分后再摘豁免。

**功能 → 文件对照表**

| 要改的功能 | 先打开 |
|---|---|
| **所有出站 HTTP（重定向逐跳校验 / 有界读取 / 私网拦截 / DNS 钉扎）** | `apps/desktop/src/main/adapters/http-policy.ts`（URL 策略 + 手工跟随重定向 + **每跳解析钉扎**，**唯一事实来源**；地址分类纯函数在 `http-address-classify.ts`，S8 D-317）→ `adapters/node-ports.ts::httpPort()`（流式字节上限 + 全程单一 deadline；进程口自 S7B 起在 `node-process-port.ts`）→ `adapters/http-download.ts`（安装包下载）；`shared/src/ports.ts::HttpFetchOptions` 是 append-only 的可选参数契约。缩略图在 `main/thumbnail-cache.ts::fetchAndStore` 传 `maxBytes` + `isPublicHttpsUrl`，更新器在 `main/app-update-service.ts` 传 `hostPolicy: isTrustedReleaseHost`。D-137；**D-143：传输层是 `node:http(s)`，每一跳先解析 hostname 全部地址、逐个过 `RedirectPolicy.allowResolvedAddress`（私网/保留地址 fail-closed），再把 socket 钉在已验证地址上（SNI/证书/Host 仍用原 hostname）；新增出站请求必须走 `fetchFollowingRedirects`，直用 `fetch` 既绕过策略、测试里 `globalThis.fetch` stub 也已失效**；**D-152**：`isPublicIpv6` 改白名单（仅 `2000::/3` 且排除六段 IANA 特殊用途前缀），`isPrivateIpv6` 取补集，URL 字面量路径与解析地址路径共用同一分类不漂移；`::ffff:0:0/96` 解包末 32 位复用 IPv4 判断 |
| **IPC 调用者 / 导航信任边界** | `main/bootstrap-trust.ts::assertTrustedIpcSender`（S1 D-314 起；纯函数：sender === 本窗口 webContents、主 frame、可信本地页）、`isTrustedLocalPage`、`will-navigate` 与 `setWindowOpenHandler`；单测在 `tests/unit/ipc-trust-boundary.test.ts`。D-137 |
| 队列页：渲染、轮询、按钮、语言切换、任务管理、全屏 | `packages/ui/src/pages/queue/queue.js`（页面状态唯一 owner）+ 同目录 `queue-model.js`（纯显示模型，`YTVDLT.queueModel`，先于 queue.js 装载）+ `queue-card.js` / `queue-star-prompt.js` / `queue-task-actions.js` / `queue-download.js`（P3–P5 拆出的四只控制器）+ `queue-format.js` / `queue-module-loader.js`（S3 拆出的纯格式化与 live-only 装载器；加载序见 index.html）+ 同目录 `index.html`（版式与内联 CSS）；**进度条颜色由 `queue-card.js::valueBar` 写 `data-tone`（D-339：Canceled→`canceled` 中性灰、Error→`failed` 红、Running 不写保持 `--accent`），CSS 在 `queue/index.html`；`progressMode`（保留真实历史进度）与 `patchProgress`（原地补丁，不重建卡片、不动 tone）一律不许改；状态徽标的几何（字号 / 内边距 / 圆角 / 边框）由 `.badge` 基线统一决定，单个状态只允许改颜色——D-340 曾因单独放大取消徽标被业主判为突兀** ；**D-345 多流进度**：DTO 的 `percent` 是 TASK 值（`overallPercent ?? lastPercent`），流级值只在 `streamPercent` / `streams[]` 里；聚合在 `packages/core/src/task-queue/stream-progress.ts`（字节加权，只有 `exact` 模式才出总体百分比），**UI 不得自行算总体**；`lastPercent` 语义仍是「当前流」，不要拿它当任务进度（见 §9 坑 62） |
；**D-345 多流进度**： 是 TASK 值（），流级值只在 / 里；聚合在 （字节加权，只有  模式才出总体百分比），**UI 不得自行算总体**； 语义仍是当前流，不要拿它当任务进度
| 所有界面文案（中/英）+ 切换过渡 | `packages/ui/src/i18n/messages.js`（双语键集合必须一致）、`i18n/i18n.js`；**切换仍是整页重载**（D-141）；**D-361：语言切换不挂任何过渡遮罩**——D-244/D-338 的 `.ytv-lang-veil`（点击侧淡入 + 启动侧首帧覆盖）已删，它本身就是浅色主题下那片近白闪屏（与 D-323 全屏遮罩同结论）；`switchLocale` 直接 `location.replace`，启动页复用 `app-nav.js::installPageEnter` 的 D-338 页面进入动画（宿主根挂 `data-page-enter`，`styles/layout.css` 的 `ytv-page-enter` 关键帧 = 左上角 origin 的 opacity + scale 220 ms，动画结束由定时器摘属性）；`case=` fixture / 无桥静态预览 / reduced-motion 三类仍不挂，静态基线零改动；**不要重新引入遮罩**，`ui-shell-family.test.ts` 的 D-361 用例与 queue/settings 的 D-361 守卫是回归断言；静态基线零改动；**首启语言检测（D-147）**：`bootstrap-trust.ts::resolveStartupLanguage`（纯函数，S1 D-314 起）+ 空串哨兵 `general.language: ''`——首次启动检测一次并经 `SETTINGS_SET` await 写回，之后永不重检测；`readRawLanguage` 走 config 端口（`readAppearance` 会把 `''` 归一化，哨兵只能从端口观察） |
| **「去 Star」引导（按版本 ≤2 次）** | `core/src/star-prompt/policy.ts`（纯策略：第 3 次启动才问、每版本 ≤2、later 后 7 天间隔、star/never 永久安静、升级重置，时间注入）→ `main/star-prompt-service.ts`（启动计数 + 动作落库 + openExternal 开仓库常量）→ `m5-site-handlers.ts::STAR_PROMPT_CHECK/ACTION`（经组合根 `m5-channels.ts` 注册）→ `queue-star-prompt.js`（P4A D-299 起承载 live-only 动态弹窗：首个真实 `TASK_LIST` 后 45 s 且无进行中任务、每会话一次 CHECK；queue.js 只调度 + 测试面委托）；状态在 `advanced.starPrompt*` 五键。D-148 |
| 版本号 / 关于弹窗 / 许可声明 | `apps/desktop/src/main/main.ts`（首帧 `?v=` 提示）、`packages/ui/src/shell/app-version.js`（**唯一真相链**：`?v=` 提示 → `APP_INFO` 覆盖 → 无值显示 `v—`）、`packages/ui/src/about/about.js`（紧凑弹窗）、`packages/ui/src/pages/settings/index.html`（`#section-about`：主许可 + 组件许可表 + 根 `LICENSE` 英文部分**逐字内嵌**）、`LICENSE`（主许可唯一真相，改它必须同步内嵌副本，`about-licence.test.ts` 会拦）；**本软件是 source-available 非商业许可，不是开源、不是 MIT，文案不得写成「开源许可」** |
| 主题、强调色、动效 | `packages/ui/src/theme/theme.js`、`styles/theme.css`；共享基线样式 `styles/ytvdlt.css` |
| 应用菜单（文件/编辑/视图/窗口/设置） | `apps/desktop/src/main/app-menu.ts`（纯数据）→ `bootstrap.ts` 安装与重建 |
| 窗口、托盘、单实例、菜单跳转、关闭清理（close→托盘唯一拦截点：`trayReady && !quitting` 才 `preventDefault()+hide()`，退出路径一律放行） | `apps/desktop/src/main/bootstrap.ts`；**真退出还要收在跑下载（D-247）**：`startup/shutdown.ts::before-quit`（P7 D-305 起，electron-entry 经 `installShutdownPipeline` 接线）首段调 `shutdown-cancel.ts::cancelRunningTasksForShutdown`（活跃槽位 + FIFO 排队，复用 `queue.cancel()`；**D-255：双证据同一 5 s 预算**——全部 cancel promise settle **且** `activeTaskIds` 清空，排队任务的快照写不再发出即忘，报告带逐任务四态 outcome（`confirmed` / `kill-unconfirmed` / `persist-failed` / `unsettled`），electron-entry 日志把写失败/未确认升为 WARN，到期放行绝不挂起退出，管线日志经 electron-entry 的 `forwardLog` seam 把写失败/未确认升为 WARN）；**Windows「退出」菜单项不再挂 `Alt+F4`**（`app-menu.ts`，快捷键回归 WM_CLOSE → close → 托盘），macOS 保留 `Cmd+Q`；**D-257：清理窗口内的再次 quit 由 `shutdown-quit-gate.ts::installShutdownQuitGate` 挂起合并、清理结算后自动恢复退出，不再直通截断硬清理**（窗口内 Alt+F4/点 X → `window-all-closed → app.quit()` 不再短路 D-255 快照等待与 3 s 无痕清理；门闩零新计时器，结算放行无死循环） |
| **session 权限门（deny-all 的生产接线）** | 处理器在 `main/bootstrap.ts`（两个 `setPermission*Handler`），**生产接线点在 `main/electron-entry.ts::electronSurface()`**——surface 不给 `session` 键，可选链就静默跳过（单测假对象正是靠这点兼容）；语义单测 `tests/unit/session-permission-gate.test.ts` + `scripts/acceptance.mjs` A-D198。D-198 |
| 生产依赖装配、回收站删除、无痕清理、真实入口 | `apps/desktop/src/main/electron-entry.ts`（P7 D-304/D-305 后只留组合根 + 旧导出再导出）+ `startup/environment.ts`（启动环境）/ `startup/host.ts`（createHost 装配）/ `startup/shutdown.ts`（退出管线）/ `main.ts` |
| IPC 通道白名单、payload 校验、DTO、设置读写 | 组合根 `apps/desktop/src/main/m5-channels.ts`（类型 + `M5ChannelDeps` + D-160 共享预检闭包 + 六域合并）；白名单/DTO 在 `m5-contracts.ts`；各域 handler 在 `m5-{task,site,settings,power-off,download-control}-handlers.ts` + 下载域的四个文件（`m5-download-handlers.ts` 只做组装根 → `m5-download-start.ts` / `m5-txt-handlers.ts` / `m5-playlist-handlers.ts`，共享枚举与读取器在 `m5-download-shared.ts`）（**禁止绕过组合根注册**）；装配在 `m5-host.ts` / `m4-host.ts`；**D-344：`M5HostOptions` 上新增的任何端口都必须在 `createM5Host()` 里显式转发进 `createM5Handlers()`**——漏一个不会编译失败、不会红测试，只会让对应面板/功能永远停在初始文案（`engineUpdate` 就是这样丢的：状态行卡在「组件版本读取中…」、检查按钮卡在「正在检查…」） |
| 粘贴入队、格式选择落到下载请求 | `m5-download-start.ts::DOWNLOAD_START`（经组合根 `m5-channels.ts`）→ `m4-format.ts::applyFormatChoice` → `m4-intake-single.ts::enqueueSingle` |
| 下载计划、清晰度、音频码率、私有模式 | `packages/core/src/decision/download-plan.ts`、`config-store/defaults.ts`；**无痕路由只在入口做一次**（`m4-defaults.ts::readDefaults` 展开私有目录写入 `request.paths`，D-229），`buildOutputDir` 不再按 `privateMode` 换根——纯计划器绝不产出 `%VAR%`（D-79 推论）；**D-254：展开失败 fail-closed**——`%LOCALAPPDATA%` 缺失（或注入展开器不认识令牌）时 `readDefaults` 抛 `PRIVATE_DIR_UNRESOLVABLE`（判定在 `core/src/path-resolver/path-resolver.ts::hasUnresolvedEnvToken`），三条 intake 整批拒绝；清理规则在 `core/src/task-queue/private-cleanup.ts`（D-232）；**D-240：无痕行永不进 `tasks.json`**（`snapshot-projection.ts::persistableRecords` 在取指纹前过滤，`restore()` 另丢弃旧文件里的无痕行）——隐私由写边界保证，不依赖关窗清理真的跑到；**D-275：分类目录（`subdirByExtractor` / `subdirByPlaylist`）的子目录层只进 `-o` 模板前缀（`path-resolver.ts::categorizedTemplatePrefix`），`-P` 恒为根、绝不携带 `%(…)` token**（`-P` 不做模板字段替换，见 §9 坑 46）；playlist 层带相对默认 `%(playlist|.)s`——单视频塌缩该层、绝不出 `NA` 目录，也绝不让模板以 `/` 开头（D-290，§9 坑 48）；分类开关开启时 `withCopySuffix` 的树扫描同样触发（触发条件 = 模板含分隔符 **或** 开关开启） |
| **下载中间文件（`.part` / `.part-FragN.part` / `.ytdl`）落在哪** | `core/src/path-resolver/volume.ts::resolveDownloadTempDir`（同卷才用私有 work 目录，否则 `<outputDir>/.ytvdlt-incomplete/<taskId>`）→ `main/m4-paths.ts::resolveTempDirFor`（写进 `request.paths.tempDir`）→ `engine-ytdlp/src/argv-builder-download.ts`（`-P temp:`）+ `yt-dlp-engine.ts`（cwd、manifest、成功后 `rmdir` 空目录） |
| **子进程 TEMP / `_MEI*`** | `engine-ytdlp/src/yt-dlp-engine.ts::spawnBase` —— cwd 钉在可写目录，**TEMP 一律不再覆盖**（`_MEI` 必须留在系统临时目录，见 §9 坑 20） |
| yt-dlp 参数、进度、产物清单 | `packages/engine-ytdlp/src/argv-builder-download.ts`、`progress-parser.ts`、`artifact-manifest.ts` |
| **下载后处理阶段（合并 / 整理 / 校验）** | `packages/engine-ytdlp/src/postprocess-parser.ts`（stderr 方括号标记 → `merging` / `postprocess`）→ `core/src/task-queue/task-queue.ts`（`lastStage`，单调推进，校验前置 `verifying`；**D-209：验证期取消以取消为准 —— verify / 字幕清理 / history 三处 await 之后都查 `canceledMeanwhile()`，不写历史、不转 Completed/Error**）→ `main/m5-contracts.ts::toTaskListItem`（`stage`）→ `ui/src/pages/queue/queue-model.js::progressMode`（`working`，经 queue.js 委托）/ `queue.js::stageText`；顺序规则在 `shared/src/events.ts::isForwardStage` |
| **子进程启动环境（cwd / TEMP / PATH）** | `packages/engine-ytdlp/src/yt-dlp-engine.ts::spawnBase` —— 任何新 spawn 都从这里取 |
| **yt-dlp 默认配置 / 插件隔离（D-245）** | `engine-ytdlp/src/argv-builder.ts::CONFIG_ISOLATION_FLAGS`（`--ignore-config --no-plugin-dirs`，**恒为 argv 前两个元素**）——三个 builder（probe / 下载 / 自定义模板）与引擎六个 spawn 点（version / probe / probePlaylist / listExtractors / checkUrlSupport / 下载流式）以及 `SelfUpdater` 的 yt-dlp 版本探测全部覆盖；aria2c 按文件名分支保持裸 `--version`；`--config-locations` 仍禁用（`M3_FORBIDDEN_OPTIONS` / core 白名单），`argv-compliance.ts::ALLOWED_DOWNLOAD_OPTIONS` 显式放行这两个旗标。**新增任何 yt-dlp spawn 必须带此前缀**（`config-isolation-argv.test.ts` 会拦） |
| **有界元数据子进程的输出硬上限（`probe` / `probePlaylist` / `version`）** | `shared/src/ports.ts::SpawnOptions.maxStdoutBytes / maxStderrBytes`（append-only 可选字段，字节数）→ `apps/desktop/src/main/adapters/output-limiter.ts::createBoundedOutput`（按**字节**累加：对每个到达的 `Buffer` 分片取 `chunk.byteLength`，**不是** `string.length`；超限保留已接受前缀、拒绝剩余分片且**不抛异常**；超限在 stderr 追加 `OUTPUT_LIMIT_MARKER`）→ `shared/src/engine-limits.ts`（`METADATA_MAX_STDOUT_BYTES = 16 MiB` / `METADATA_MAX_STDERR_BYTES = 1 MiB`）；`assertSafeSpawnOptions()` 拒绝非正整数上限。**正常下载一个字节上限都不加**（不杀进程；D-144 起其**诊断副本**改为 1 MiB 尾缓冲 `STREAM_TAIL_MAX_BYTES` + `STREAM_TAIL_TRUNCATED_MARKER`，实时 `onChunk` 进度依旧全量不限），长下载照旧可流式吐兆字节进度。超限与超时**都走 `killTree()`**（`taskkill /PID /T /F`，见 §9 坑 21）。**D-153**：`spawnStreaming` 的 stdout 行拼装缓冲 `pending` 按字节封顶 `PROGRESS_PENDING_MAX_BYTES`（1 MiB），丢最旧前缀、结束统一记一条 WARNING，无换行 chunk 走 fast-path。**D-156**：`SpawnOptions.signal`（append-only，结构化 `SpawnAbortSignal`）触发时走同一 `killTree()` + 有界等待退出证据；只供有界元数据 / URL 预检任务，正常下载不传 signal。D-133 / D-144 / D-153 / D-156 |
| 产物校验、错误码与中文提示、错误报告 | `core/src/artifact-verifier/`、`shared/src/errors.ts`、`core/src/error-mapper/`、`error-report/`；**判据超时=SKIPPED（D-213）**：C3–C8 的 probe 被超时 kill 是「不确定」，既非 PASS 也非 FAIL（超时长视频仍正常 Completed，只有证据记录更诚实；非超时判决语义不变）；**分段/分章=SKIPPED（D-272）**：`splitChapters`/`downloadSections`/`sponsorblockRemove` 任一为真 → C5 在 ffprobe 前即 skip（完整视频时长不是分段产物的期望），普通下载校验强度零变化；列表页一句话失败简报（D-109）：`core/src/failure-summary/`（稳定码→分类）→ `main/m5-channels.ts::toTaskListItem`（`failureKind`）→ `ui/src/pages/queue/queue.js::failureKeyOf`（`queue.failure.<kind>`），详情 DTO 不动 |
| 队列调度、并发、暂停、历史快照 | `core/src/task-queue/`、`task-store/`；数据目录判定在 `data-dir.ts`（**D-358：显式分流**——NSIS 安装版一律 `%APPDATA%\YTVDLT`（不再用写探针把可写安装目录判成便携版）、Portable 只认 `PORTABLE_EXECUTABLE_DIR` 且不可写时安全回退 AppData（`portable-fallback`，reason 记原因）、开发版保持历史 AppData；恢复任务快照时 `task-request-repair.ts` 把旧 `<安装目录>\work\<taskId>` 临时路径重定位到当前 `<dataDir>\work`，并继续重注入实时 `network.proxy`）；**损坏快照先字节级备份再写回、读错误阻断写入**在 `task-store/task-store.ts::load/save`（D-159）；**D-209：恢复出的 `Idle`/`ReadyWithInfo` 记录不进 FIFO（启动绝不自动开跑），只能靠 `restart()` 手动续跑 —— UI 必须给它们重试入口（`pending !== true` 时），否则队列满载退出就永久停滞**；**D-218：取消落在字幕清理/历史写入窗口由取消检查 + 补偿删除兜底（不残留成功历史行）；D-222：历史提交串行化 persist-first commit-after——持久化失败零内存变更零残留、无回滚代码，runSafely 钉错误后重持久化快照**；**D-227：`HistoryStore.init()` 单飞——`loaded` 只在首次读取真正完成后置位，失败清缓存可重试；冷启动并发 `add()` 不再以空基线覆盖既有历史（历史数据丢失级缺陷，已由确定性用例钉死）；D-241：历史读取不再先问 `fs.exists()`（生产端口把所有 stat 异常归一成 false），只把 `ENOENT`/`ENOTDIR` 当首次运行，其余错误抛出并阻断写入——判定共用 `core/src/fs-errors.ts`**；**D-242：`persistSnapshot()` 返回布尔，`enqueue()`/`restart()`/`remove()`/`cancel()`（排队分支）在写失败时抛错并保持内存与磁盘一致（`remove` 失败会把记录放回）；立即启动的任务同样在 `enqueue()` 返回前落盘；后台 tick / `run().finally` 仍忽略返回值——坏磁盘不得把已完成下载判成失败**；**D-259：`remove()` 失败额外还原 FIFO 原位（`pending.splice(pendingIndex,0,id)`，僵尸记录修复）；`cancel()` D-200 分支写失败即 throw（transition 不可回滚，内存 Canceled 为后续写的单事实来源）；单条 `enqueue()` 改 write-then-start——写失败零启动零残留，「未能加入队列」此时为真话（批量 D-231 与无 store L0 降级豁免保持原序）；**D-263：`restart()` 同款治理——写在 pump 前，失败回滚重启前快照（键形状保真）并按原位还原 FIFO，重试任务绝不「已启动却被报失败」**；**D-268：restore 对畸形 request 归一化——`restoredRequestIsUsable()`（非普通对象或 `paths` 缺失 → request=null，D-203 语义记录保留动作拒绝）；投影 `needsProxyStrip` 五段前置守卫，缺 `network` 的记录零抛错（否则一条畸形记录让启动 restore 失败、之后每次结构写持续报「快照写入失败」）；**D-274：restore 归一化守卫扩为 paths/format/subtitle/advanced 四域（network 可选由宿主 hook 重建）+ restart() 入口对 `request === null` 直接 throw 拒绝——否则 run 拒绝门会踩状态机不存在的 `ReadyWithInfo -> Error` 边，记录卡死 ReadyWithInfo、重试永远假成功** |
| **配置 / 模板 / 历史 / 任务快照的读写语义（存在性由读取回答、损坏先备份、失败可重试）** | `core/src/config-store/config-store.ts`（D-246：`ENOENT`/`ENOTDIR` 才算首次运行；其他读错误**阻断写入**并清 memo 可重试，绝不回落默认值覆盖；**D-265：三个写路径 persist-first commit-after——写盘失败零内存半提交、失败值绝不泄漏进后续成功写盘，与 D-242/D-256 同款**）、`core/src/history-store/history-store.ts`（D-230 / D-241；**D-271：加载时元素级隔离**——非 null 对象且 `videoPath`/`completedAt` 均为 string 才入内存，隔离即按 D-230 机制整体备份原文件；一条畸形历史元素不再让每次下载完成阶段变 Error、历史页崩）、`core/src/command-template/store.ts`（D-249：init 单飞 + 损坏字节备份 + 写队列不被一次失败毒化；**D-256：CRUD persist-first commit-after——写失败零内存变更零残留，候选构造整段进同一写队列、并发不丢更新**；**D-262：update() 错误优先级还原为 unknown-id 先于校验（pre-D-256 逐字一致；D-256 的 byte-identical 声明由 D-262 修正，校验因此挪进队列任务内）**）、`core/src/task-store/task-store.ts`（D-159）；判定共用 `core/src/fs-errors.ts::isMissingFileError`。**不要再用 `fs.exists()` 判断「文件不存在」然后覆盖**——生产端口把所有 stat 异常归一成 `false`，一次临时 EACCES 就会变成数据丢失 |
| 详情页、日志页、设置页、M3 三个对话框 | `packages/ui/src/pages/*`、`packages/ui/src/dialogs/*` |
| 打包配置、图标、安装包、用户数据迁移脚本 | `apps/desktop/electron-builder.yml`、`scripts/make-icon.mjs`、`apps/desktop/build/installer.nsh`、`apps/desktop/build/migrate-user-data.ps1` |
| **应用本体更新（检查 / 说明弹窗 / 下载校验 / 安装 / 忽略版本）** | `main/app-update-service.ts`、`main/github-releases.ts`、`main/adapters/http-download.ts`；**安装包清理（标记清理 + 存量清扫）在 `main/app-update-cleanup.ts`**：`cleanupCompletedUpdate()` 删 pending 标记点名的那个（SHA-256 复验），`sweepLegacyInstallers()` 启动一次性清扫白名单内**严格旧于**当前版本的存量孤儿（当前版本解析失败整扫 no-op fail-closed，D-294），共用 `advanced.autoCleanUpdateInstaller` 开关；纯规则在 `core/src/app-update/`（`notes.ts` = 跨版本说明聚合）；弹窗在 `ui/src/updates/update-dialog.js`。D-104：缓存复用与安装前都重算 SHA-256；**D-219 收紧：发布 `digest` 是唯一信任基准——无 digest 的资产拒绝自动安装（隔离不删），sidecar 降级为纯诊断记录、单独不再作为复用基准**，失败只隔离不删；**D-253：`install()` 基线链收窄为 `installBaseline()`（`verifiedSha256 ?? asset?.sha256 ?? null`——签名不收路径与 sidecar，本地 sidecar 物理不可达；null → 拒装 + 隔离）**。**D-140：说明面必须覆盖 `(current, latest]` 整段区间**——`/releases/latest` 只回答「有没有新版」，弹窗文案来自 `/releases?per_page=30` + `collectReleaseNotes()`（升序、单版 1400 / 总量 6000 字符、超预算从最旧端丢并计数）；历史查询失败只降级成单版正文，**不允许**把一次成功的检查变成 `error`；**D-356：等待器进程身份与 NSIS 对齐**——`main/installer-waiter-script.ts` 的查询由 `Get-Process.Path` 改为 `Get-CimInstance Win32_Process` + `ExecutablePath` 精确等值（大小写不敏感、`Normalize-ExePath` 归一长路径前缀/分隔符/点段），结果**三态** `found` / `none` / `failed`，`failed`（CIM 不可用、目标路径缺失或不可解析、同名进程路径读不到）**绝不当作 `none`**：写日志 + 弹窗 + `exit 7`，不启动安装器、不杀任何进程（连续 3 次失败才判死，单次抖动只记日志）；超时只终止经完整路径确认的进程，且 `Stop-ConfirmedProcess` 在 `Stop-Process` 前按 PID 重读 `ExecutablePath` 防 PID 复用；无 GO 不终止不启动；**无 `taskkill /IM`、无进程名兜底**；**D-357：0.3.5 / 0.3.6 一次性历史迁移预检**——`main/legacy-upgrade-guard.ts`（纯规则：显式版本清单 `LEGACY_GLOBAL_KILL_VERSIONS`，**不写 `<0.3.7` 区间**）+ `main/adapters/process-inventory.ts`（真 CIM 查询，失败/超时/解析失败一律 `{ok:false}`）；`install()` **最前面**调用（默认注入，版本不在清单内连查询都不发），同名且 `ExecutablePath` 与当前安装路径不同的实例判为外部实例 → 中止升级（不暂存、不写 GO、不 `quit()`、不删任何文件、`phase` 保持 `ready` 可重试）；路径读不到或查询失败 → `unknown` 安全失败 |
| **yt-dlp 组件更新（版本查询 / 换文件 / 自动检查）** | `main/component-updater.ts`（`feedUrl` / `versionApiUrl`）、`engine-ytdlp/src/self-updater.ts`；**D-154**：三入口（版本查询 / 清单校验 / 二进制下载）全部接入 `componentSourceUrlPolicy`——GitHub 系复用 `isTrustedReleaseHost` 严格白名单 + 逐跳校验 + DNS 地址钉扎，操作者显式配置的镜像允许任意 http(s) 跳但传输层守卫无条件保留（经 `HttpFetchOptions.urlPolicy` 接线，shared 未改）。**D-321：一键下载面在 `main/engine-update-service.ts`**（相位机 + 流式下载 + 取消，换件仍走 `SelfUpdater`），视图在 `ui/src/pages/settings/panels/engine-update-view.js`；**换件成功后必须写 `main/runtime-state.ts` 的 `runtime-state.json`**，否则下一次启动自检会把这次更新判成损坏（D-319）；**D-332 起这条记录要过仲裁**——`arbitrateRuntimeState()` 逐条判定，只有盘上文件已经不是随包那份时 state 才生效，升级 / 修复安装 / 便携重新解包不会被旧记录压回旧哈希；**D-333：便携版不提供应用内换引擎**（`isPortableRuntime()` 认 `PORTABLE_EXECUTABLE_DIR`，服务回报 `supported:false`，设置页两个按钮禁用）；**D-366：换件目标改为可写覆盖层 `<dataDir>/runtime-overrides/yt-dlp.exe`**（`SelfUpdater` / `EngineUpdateService` / `ComponentUpdater` 的 `targetPath`，成功后记 `runtime-state.json` 的 sha/size/version）；旧 0.3.7 存量由安装器 `build/migrate-user-data.ps1::Copy-LegacyEngineOverride` carry-over，**state 优先读旧安装目录、缺失时回落当前 AppData**（D-367：真实 0.3.7 的 state 已在 AppData）；**D-367：换件成功后必须刷新有效引擎**（`main/effective-engine.ts`，落点见 §3.0），否则同会话仍跑旧 bundle、检查会回显旧版本 |
| **队列进度（总大小 / 速度 / 剩余时间 / 未知 vs 0%）** | `core/src/task-queue/task-queue.ts`（progress 分支）→ `main/m5-contracts.ts::toTaskListItem`（`percent` 可为 `null`）→ `ui/src/pages/queue/queue-model.js::progressMode`（`value / unknown / none / waiting`，经 queue.js 委托）→ `queue.js::progressText` / `waitBar`；`null` 一律不得写成 0（D-107）。刷新节奏与整表重绘的分离见 `queue.js::paintKey` / `progressKey` / `patchProgress`（D-112）。**D-359 未开始的伴随流**：`m5-contracts.ts::projectStreams` 在 Running 且只观测到 1 条 `video`-only 流、请求仍期待音频（`format.formatId` 为空 = 自动 `bv*+ba/b`，或显式含 `+` 的 `a+b`；显式单一格式 / muxed / audio / 双流后 / 非 Running 不给）时下发可选 `awaitsAudioStream: true`（不落盘、其它情况键缺席）；UI `queue-model.js::isMultiStream` 把它当多流展示（`当前流` 百分比/速度/剩余），`queue-format.js::streamRows` 追加「音频流 · 尚未开始」（en `not started yet`；**不用「等待中/等待」**——那个词已被队列槽位「排队中」占用，容易被读成卡住），`queue-card.js` 对占位行写 `data-stream-kind=audio` / `data-stream-status=pending`，`queue.js::paintKey` 纳入该标志保证 1→2 与 pending→下载切换重绘一次；视频流完成到音频首行之间显示「视频流 · 已完成 / 音频流 · 尚未开始」，首行到达后回到既有两行 |
| **进度行到底有没有数据（外置下载器）** | `main/m4-paths.ts::resolveAria2cPath`（默认 `null` = 用 yt-dlp 自带下载器）；`engine-ytdlp/src/yt-dlp-engine.ts` 的 chunk 处理与 64 KiB 元数据过滤（D-111 / D-112） |
| **队列封面缩略图** | `main/thumbnail-cache.ts`、`main/m5-channels.ts::ThumbnailPort`、`queue.js::thumbNode`；**D-250：封面 URL 先经 `main/thumbnail-url.ts::upgradeThumbnailUrl` 升级 scheme（`http://` → `https://`，在缓存键之前归一）再过 D-137 的 https-only 门——B 站等返回纯 http 封面的站点不再被判「无封面」** |
| **封面缓存清理（占用 / 自动清理 / 立即清理）** | `core/src/thumbnail-cache-policy/`（纯策略）→ `main/thumbnail-cache.ts`（`index.json` / `status()` / `prune()`）→ `main/m5-task-handlers.ts::THUMBNAIL_CACHE`（经组合根 `m5-channels.ts`）→ `ui/src/pages/settings/panels/cache-panel.js::installCacheControls()`（P2 D-297 前在 settings.js）；配置在 `advanced.autoCleanThumbnailCache` / `thumbnailCacheMaxBytes` / `MaxFiles` / `MaxAgeDays`；**D-252：无痕关窗定向回收**——`clearPrivateHistory` → `purgePrivateRecords`（removed ids）→ `thumbnail-cache.ts::purgeCovers`（独占判定在 `private-cleanup.ts::coverNamesOwnedOnlyBy`；先落 `purgePending` 标记再走同一 trash 守卫当场回收；标记条目下次 prune **无视 autoClean 开关**回收，共享封面与在跑任务永不碰）；**D-258：删除时刻复核**（逐文件删前重读 index taskIds ∪ `byTask` ∪ 新鲜 `liveTaskIds()`，名单外引用/活引用一律放行计 `keptReferenced`；`forget()` 登记 forgotten 集，attach 遇 forgotten id 不清标记不复活引用；标记写失败跳过删除如实记账；单次回收受 `pruneBatch` 上限约束超出留标记；报告五字段 `marked === removed+failed+keptReferenced+deferred` 恒等）；**D-267：写时预标记**——`ensure()` 加 `privateCover` 选项（唯一调用点 `startup/host.ts::ensureCover` 传 `record.privateMode`，P7 D-305 前在 electron-entry.ts），无痕封面写入 index 即带 `purgePending` + 粘性旗标 `purgeSticky`，崩溃/断电后 boot prune 无视 autoClean 开关回收；关窗标记（D-252）语义逐字不动、仅预标记粘性，core 策略零改动；**D-269：陈旧引用折扣 + 单删当场回收**——`coverNamesOwnedOnlyBy` 加可选 `liveIds`（元素 ∈ ownerIds 或 ∉ liveIds 才放行，live 缺省保持旧语义），D-258 复查改「任何活引用一律拦」；TASK_ACTION remove 对 privateMode 记录成功后调 `purgeCovers([id])`（ThumbnailPort 可选 `purgeCovers?`）——同一视频以前下载留下的陈旧 id 不再永久拦截关窗回收 |
| **下载位置（视频 / 音频目录）** | `ui/src/pages/settings/*`（`#section-paths`）→ `main/m5-settings-handlers.ts::PATH_ACTION`（经组合根 `m5-channels.ts`）→ `core/config-store/defaults.ts::DEFAULT_PATH_TOKENS`；原生对话框在 `main/adapters/path-picker.ts` |
| **下载控制（限速 / 同时下载数 / 分片并发 / 仅 IPv4）** | `ui/src/pages/settings/panels/download-panel.js`（`#section-download`，动态建 DOM，必须在 `installSectionNav()` 之前安装）→ `main/m5-download-control-handlers.ts::DOWNLOAD_CONTROL_GET/SET`（经组合根 `m5-channels.ts`；DTO 只六字段，不读整域）→ `network.maxRate` / `network.concurrentFragments` / `network.ipv4Only` / `general.concurrency`；`concurrency` 的运行时半边经 `M5ChannelDeps.queueControl`（`m5-host.ts` 绑定真 `TaskQueue.concurrency` / `setConcurrency`）。**不要**改成走 `CONFIG_GET`（`network` 域含 `proxy`/`cookiesFile`，D-168 拒绝）或加第二个写入口。D-327 |
| **开机自启开关（注册表真值 / 回落 / 对账）** | `main/adapters/win-startup.ts`（apply / read；read 只认「确认缺席=false」，真失败抛错）→ `main/m5-settings-handlers.ts::readAutostart`（注册表为准；端口缺席或读失败回落 config 且**不对账**；确认不一致 best-effort 回写镜像，失败只影响显示）→ `ui/src/pages/settings/settings.js`（快照回调重绘复选框，live-only）。D-177 / D-178 |
| **日志页「复制日志」（主进程剪贴板通道）** | `shared/src/ipc.ts::CLIPBOARD_WRITE`（append-only）→ `main/m5-settings-handlers.ts::CLIPBOARD_WRITE`（白名单 `m5-contracts.ts::PAYLOAD_KEYS` 只放 `text`、上限 1,000,000 UTF-16、`ClipboardPort` 写入、回 `{ok}` + 稳定码）→ `ui/src/pages/task-log/task-log.js::copyLog`（bridge 失败写 i18n 句子到既有 `#ytvdlt-output`；无 bridge 静态预览回退 navigator.clipboard）。渲染层直调 `navigator.clipboard.writeText` 在打包版会被 D-170 全拒 permission handler 静默拦截。D-178 |
| **设置页分区目录 + 滚动联动** | `ui/src/pages/settings/index.html`（`.settings-shell` / `.settings-nav` / `.settings-scroll`）、`settings.js::installSectionNav()` |
| 截图基线用例 | `scripts/e2e-cases.mjs`、`tests/e2e/baselines/` |
| **全局导航 / 返回下载队列 / 队列视图状态** | `packages/ui/src/shell/app-nav.js`（导航条注入、`saveView/restoreView`）、`pages/queue/queue.js::saveView/restoreView` |
| **全屏唯一真相（菜单 / 按钮 / 所有页面）** | `apps/desktop/src/main/bootstrap.ts`（`WINDOW_FULLSCREEN` handler + 事件推送）、`main/app-menu.ts`（F11 click）、`ui/src/shell/app-nav.js`（按钮与 Esc）；**D-323：全屏切换不挂任何过渡遮罩**——D-217 的 `.ytv-fs-veil` 已删（每次状态推送都重新武装同一个节点的 240 ms 不透明保持，叠上重排阻塞主线程 → 1-2 s 整页空白；实测同一切换的重排仅 26-110 ms，遮罩比它要盖的东西贵一个数量级）。与 Chrome / Edge / VS Code 一致：内容直接重排。**不要重新引入遮罩**，`ui-shell-family.test.ts` 的 D-323 用例是回归守卫 |
| **主题 / 强调色 / 动效全局状态与持久化** | `packages/ui/src/theme/theme.js`（`set/sync/listen/state`）、`pages/settings/settings.js`、`main/m5-settings-handlers.ts::SETTINGS_GET/SET`（经组合根 `m5-channels.ts`） |
| **本地文件状态探测 / 删除任务时文件已不存在 / 打开文件与打开文件夹反馈** | `apps/desktop/src/main/local-file-status.ts`（errno 分类 + 短 TTL 缓存 + force 重查；**D-248：批量探测单飞 + 4 worker 上界**——非强制调用共享在跑轮次、强制调用先等旧轮再跑自己的，`probeTask()` 不进池；**D-291：单次 stat 有 deadline（默认 1200 ms，超时报 `unavailable`）与隔离期（默认 5 min），probeTask/force 不受隔离**，§9 坑 49）、`apps/desktop/src/main/adapters/local-file-status-port.ts`（真实 `stat` + 幂等回收；回收站预检与错误分类自 S9 D-317 起在 `trash-preflight.ts` / `trash-errors.ts`）、`main/m5-task-handlers.ts::TASK_ACTION` / `TASK_LIST`（经组合根 `m5-channels.ts`）、`core/src/task-detail/task-detail.ts::open`、`ui/src/pages/queue/queue-model.js::fileStateKey`（经 queue.js 委托）/ `queue.js::openActionMessage` / `performRemoval`；卡片「打开文件」按钮**只在 live 模式注入**（静态预览不注入，保住冻结基线）；原理见 §9 坑 22 |
| **产物路径封链（回收/打开防越界）** | `core/src/path-resolver/containment.ts`（纯函数：归一/大小写/拒 `..`/按段前缀）→ `core/src/task-queue/artifact-acceptance.ts::evaluateArtifactAcceptance`（P8 8A D-306 起；入库主门纯核：roots=该请求的 videoDir/audioDir/tempDir，全拒产出 `ARTIFACT_INCOMPLETE`+`ARTIFACT_OUTSIDE_ROOTS` 拒绝形状，经 `task-queue.ts` 编排写日志与 transition）→ `main/m5-task-handlers.ts::TASK_ACTION`（withFiles 整批拒绝，经组合根 `m5-channels.ts`）与 `core/src/task-detail/task-detail.ts::open`（REFUSED）两道副门；**request 缺失/损坏/根不可判定一律拒绝、记录保留**（D-203，业主授权推翻 D-120 旧宽容）；withFiles 在 trash 前有 **realpath 整批预检**（`TrashFilesPort.preflight?` → `local-file-status-port.ts::preflightTrashPaths`：symlink/junction/根外/上下文不可解析 → 整批拒绝、回收站零调用，D-207）；open 门 realpath 解析最终目标后重校验（D-204）。**D-209：realpath 判定用的 canonical 根（`canonicalContainmentRoots`）只收仍是 `isSpecificRoot` 的别名 —— 配置根本身是指向 `C:\` 的 junction 时，别名绝不能让整盘变成「根内」**。**D-221/D-223：执行器 `trash()` 逐条 realpath 复检紧贴 `trashItem`，并绑定预检确认的信任根（执行期重推导与预检基线双向集合比对，根换身份/悬空/不可解析整批拒绝；空 roots fail-closed、缺省走旧路径）**。D-184/D-203/D-204/D-207/D-209/D-221/D-223 |
| **spawn 前取消（pre-spawn 窗口）** | `engine-ytdlp/src/yt-dlp-engine.ts`：runDownload 每个 pre-spawn await 后查 `isCanceled()`（最后一处紧贴 spawn，其后到 register 是同一同步块）→ `cancelBeforeSpawn()`（空 tempDir 非递归 rmdir + canceled 事件）；`cancel()` 在 killTree===null 时返回 **true**（false 仅保留 D-142「树没死仍在跑」语义）。D-182 |
| **响应式布局（视口宽高驱动）** | `packages/ui/src/styles/layout.css`（`--ui-step` + 高特异性覆盖）；`ytvdlt.css` 仍是 M3 固定画幅，**不要改它** |
| **TXT 清单批量导入（选文件 / 预览 / 确认入队）** | `packages/core/src/txt-import/parse.ts`（纯解析，URL 校验由外层注入）→ `apps/desktop/src/main/txt-import-service.ts`（一次性票据 + 真实计数）→ `apps/desktop/src/main/adapters/txt-file-picker.ts`（原生选择器 + 读）→ `main/txt-import-file.ts`（扩展名 / 大小 / 严格 UTF-8 纯解码）→ `m5-txt-handlers.ts::TXT_IMPORT_PICK/ENQUEUE`（经组合根 `m5-channels.ts`）→ `m4-intake-txt.ts::enqueueTxtBatch` → `TaskQueue.enqueueBatch()`；UI 在 `packages/ui/src/txt-import/txt-import.js`（**仅 live 模式注入**，静态基线不受影响） |
| **播放列表批量下载（自动识别 / 预览 / 默认全选 / 一次确认）** | `core/src/playlist/preview-cache.ts`（票据）→ `apps/desktop/src/main/playlist-preview-service.ts`（真 `engine.probePlaylist()` + 脱敏 DTO）→ `m5-playlist-handlers.ts::PLAYLIST_PREVIEW / PREVIEW_CANCEL / BATCH_ENQUEUE`（经组合根 `m5-channels.ts`）→ `m4-intake-playlist.ts::runPlaylistBatch` → `buildPlaylistBatchRecordsByUrl()`（**D-293：条目有 URL 且 `subdirByPlaylist` 开时，把 `playlist.title` 经 `core/src/playlist/title-layer.ts` 烘进条目模板作字面量目录层——正常路径 `--no-playlist` 使 engine 的 `%(playlist)s` 恒空，不烘则分类层对批量主场景失效；回退记录（无 entry URL）绝不烘，否则双重目录**）→ `TaskQueue.enqueueBatch()`；UI 在 `packages/ui/src/playlists/playlist-import.js`（**仅 live 模式注入**）。M3 fixture 对话框 `dialogs/playlist-selector.js` 与 `pages/queue/playlist-batch.html` 保持冻结不动 |
| **内嵌字幕后按 `keepSubtitleFile` 清理外置副本** | `core/src/task-queue/subtitle-ownership.ts::discardEmbeddedSubtitleArtifacts`（P8 8A D-306 起，经 task-queue.ts 编排；本任务字幕清单 + 媒体归属 / 语言段 / 其它任务引用三重校验；**D-209：`recycleSubtitleFiles(paths, roots)` 第二个参数是 `trustedArtifactRoots()` 作用域，`null` 时整批跳过**）→ `main/m5-host.ts::makeSubtitleRecycler`（**D-209：trash 前先跑 `TrashFilesPort.preflight`，与 withFiles 同一个 D-207 门；`refused` = 回收站零调用、链接与产物全保留**）→ `main/adapters/local-file-status-port.ts::createTrashFilesPort` → `shell.trashItem`（D-131；**删除只进回收站**）。新增任何「清理自己产出的文件」链路都必须走同一预检，别只加末段 lstat |
| **支持的网站列表（引擎自述 / 搜索 / 排序 / GenericIE 说明）** | `engine-ytdlp/src/extractor-list.ts::parseExtractorList`（纯解析 `--list-extractors`，**唯一事实来源，无兜底名单**）→ `engine-ytdlp/src/yt-dlp-engine.ts::listExtractors` → `engine-ytdlp/src/site-discovery.ts`（可选能力接口 `SiteDiscovery` + `supportsSiteDiscovery()`，**不扩冻结的 5 方法 `DownloadEngine`**）→ `main/site-support-service.ts`（缓存身份 = 引擎路径 + 版本；`identitySlot` 按目录 TTL 记忆——自更新后由 `main/startup/host.ts` 的 `onUpdated` / `onComponentChanged` 在 `effectiveEngine.refresh()` 后调 `siteSupport.invalidate()` 主动清空；generation 计数阻止在途探测/列表回写旧值（D-369）；`catalogInflight` / `verdictInflight` 带 generation 且只允许同代共享在途 Promise，旧代完成/失败只按自身对象身份清理槽位、不重新 `catalogSlot = null` 抹掉新代缓存（D-370））→ `m5-site-handlers.ts::SUPPORTED_SITES`（投影 DTO，**丢 `enginePath`**，经组合根 `m5-channels.ts`）→ `ui/src/sites/supported-sites.js`（**仅 live 模式注入**，静态基线不受影响；文件内无任何写死站点名）。D-134 |
| **账号与认证（Cookie Profile：导入 / 加密保存 / 删除 / 状态，D-342）** | `apps/desktop/src/main/auth/auth-service.ts`（组合）→ `cookie-parse.ts`（Netscape 解析；文件 10 MiB / 物理行 100,000 / 记录 50,000 / 单行 16 KiB，**一律按字节**）→ `cookie-vault.ts`（`safeStorage` 的 `isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`；`getSelectedStorageBackend()` 是 `@platform linux`、Windows 不可调；`setUsePlainTextEncryption()` **禁用**——加密不可用一律拒绝，**绝不降级明文**）→ `profile-store.ts`（`profiles.json`，只存非敏感元数据）。密文在 `<dataDir>/auth/vault/<profileId>.cookie.enc`；`<dataDir>/auth-work/` 与 `<dataDir>/work` **平级独立**，A1 不写文件，预留给 A2 的任务租约。导入票据在 `import-ticket.ts`：5 分钟 TTL、单次消费、绑定发起导入的 webContents、最多 4 张，**只驻留主进程内存、不落盘暂存**。Electron 适配器：`adapters/safe-storage.ts` + `adapters/auth-file-picker.ts`（**有界读取**：开句柄循环读进 max+1 的缓冲区，不靠事前 `stat`）。通道：`m5-auth-handlers.ts`（第七域）。UI：`pages/settings/panels/auth-panel.js`——导航条目是 `index.html` 里的**静态** `<a data-nav-target="section-auth">`（与 download-panel 同一惯例），面板只在运行时把 section 挂进 `#settings-scroll`（必须在 `installSectionNav()` 之前）；无 preload bridge（静态预览 / e2e）时只挂一句「当前构建不可用」。**面板不动态创建导航条目**：动态插入 `data-nav-target` 会让 `installSectionNav()` 在没有布局信息的假 DOM 上抛错。`readProfileCookies()` 是给 A2 租约的**主进程内部**取用口，没有任何 IPC 通道指向它 |
| **A2 · 认证接入下载链路（D-343）** | 解析：`auth/cookie-resolver.ts`（**唯一实现**，三条链路共用）→ 入队：`m4-intake-{single,playlist,txt}.ts` 经 `M4IntakeContext.resolveAuth` 解析**一次**并写 `TaskRecord.auth`（`shared/src/task.ts` append-only，只存稳定 id）→ 预检：`main/site-support-service.ts` 的可选 `auth` 端口（`profileIdFor` 进 verdict 缓存键，**命中缓存零租约**；真跑引擎才 `lease` 一份短命副本，`finally` 释放）→ 执行：`core/src/task-queue/task-queue.ts` 的可选 `authLease` 端口，**probe 之前** acquire，路径只写进**运行时 request 副本**（probe 与 download 共用），`run()` 的 `finally` 释放 → 落盘：`core/src/task-queue/snapshot-projection.ts::buildPersistProjection` 把 `network.cookiesFile` **无条件置 null**（租约路径与 Legacy 路径都不进 `tasks.json`）→ 启动清扫：`startup/host.ts` 在既有清扫区调 `lease.sweep()`。租约文件 `<dataDir>/auth-work/<leaseId>/cookies.txt`，**直接 unlink、不进回收站**（D-341 例外）。新增错误码 append-only：`AUTH_PROFILE_MISSING` / `AUTH_CREDENTIAL_UNAVAILABLE` / `AUTH_COOKIE_FILE_UNAVAILABLE`（`shared/src/errors.ts`），失败桶新增 `auth`（`core/src/failure-summary`）。**没有 `authLease` / `resolveAuth` / 预检 `auth` 端口时，行为与 A2 之前逐字相同**（回归门） |
| **A3 · 应用内登录与 Auth Provider Registry（D-346 / D-348）** | 注册表：`auth/auth-provider-registry.ts`（**与 yt-dlp Extractor 列表完全分离**；构造时整条校验、任一条不合法即抛 `AUTH_PROVIDER_INVALID`；`allowedNavigationOrigins` ≠ `cookieOrigins`；**出厂登记 `vimeo` / `bilibili` / `youtube` 三个站**，来源逐项来自隔离会话实测、`validationStrategy` 全为 `none`）→ 编排：`auth/auth-login-service.ts`（`start` / `complete` / `cancel` / `logout` / `deleteAccount`；**`cancel` 在关窗后清该分区**，D-349 —— 「取消」是放弃这次登录，不是留着会话等下次续用）→ 窗口与会话：`adapters/electron-auth-session.ts`（每 Provider 一个 `persist:ytvdlt-auth-v1-<providerId>` 分区，**不用默认 Session**；无 preload / `nodeIntegration: false` / `contextIsolation: true` / `sandbox: true`；权限双门 deny-all、弹窗全拒、下载全拒；`will-navigate` / `will-redirect` / `will-frame-navigate` 按导航白名单拦截并读 **`details.url`** 新签名）→ 导出：`auth/cookie-export.ts`（只导出 `cookieOrigins` 覆盖得到的 Cookie；身份提供商的 Cookie 永不导出；`hostOnly` 只认 Electron 的 `hostOnly` 字段；控制字符 / 超长行丢弃；同身份去重与枚举顺序无关；**写出的文本必须能被 A1 解析器读回**）→ 验证：`auth/validation.ts::classifyValidation`（`none` → `imported`；探测 2xx → `verified`、401/403 → `expired`、5xx/网络/超时 → `site-unavailable`、其余 → `validation-failed`；**「Cookie 数量 > 0」永不写 `verified`**）+ `adapters/auth-validation-probe.ts`（走 `http-policy::fetchFollowingRedirects`，`policy.allow` 只放行探测地址本身，**不跟随任何重定向**）。**预览同账号（D-348）**：`auth/auth-runtime.ts::runWithPrecheckAuth` 把「按 URL 解析账号 → 取租约 → 用同一份工作副本跑 probe」抽成一条，字幕预览与播放列表预览都经它探；凭据取不到时抛稳定码、**不转匿名**。**工作副本按站（D-348）**：`auth/cookie-parse.ts::cookieBelongsToSite` / `filterBySite` 做双向域判定，`cookie-task-lease.ts` 用它物化每任务副本。**公共后缀地板（D-349）**：`packages/core/src/net/public-suffix.ts::isPublicSuffix`（快照 `public-suffix.json`，MPL-2.0，`node scripts/update-public-suffix.mjs` 生成）是**唯一谓词**，被 `domainAuthorizesHost`（Resolver + 租约经由它）与 `cookieAppliesToHost`（`filterBySite` 经由它）共用——`co.uk` / `com.cn` / `github.io` 这类多标签公共后缀永远不做授权域。**预览账号闭环（D-349）**：字幕与播放列表预览的 in-flight 去重键都是「账号 + URL」（`profileOf` → `precheckAuth.profileIdFor`，lease-free）；播放列表票据另带 `profileId`，入队前账号变了**整批拒绝**（`PREVIEW_ACCOUNT_CHANGED`）。通道：`m5-auth-handlers.ts` 的五个 A3 通道（`AUTH_PROVIDER_LIST` / `AUTH_LOGIN_START` / `AUTH_LOGIN_COMPLETE` / `AUTH_LOGIN_CANCEL` / `AUTH_LOGOUT`，只收 `providerId` / `profileId`）。UI：`pages/settings/panels/auth-login-view.js`（登录流程，面板经 `YTVDLTSettingsPanels.authLoginView` 取用）+ `panels/auth-panel.js`（Profile 列表 / 手动导入 / 两步删除） |
| **URL 支持状态预检（六态模型，仅「明确不支持」拦截）** | `engine-ytdlp/src/extractor-list.ts::classifySupportFailure` / `extractorClaimedUrl`（纯函数，按真实 stderr 分类）→ `engine-ytdlp/src/yt-dlp-engine.ts::checkUrlSupport`（`--simulate`，默认 20 s，**永不抛异常**）→ `main/site-precheck-gate.ts::precheckBatch`（**三个入口共用的唯一定义**：worker 池并发 3、in-flight 去重、重复不折叠、超预算放行并记 `skipped`）→ `m5-download-handlers.ts`（单 URL 在 `DOWNLOAD_START` **花掉字幕票据之前**拦截）与 `m5-site-handlers.ts::URL_SUPPORT_CHECK`、`m5-download-handlers.ts::PLAYLIST_BATCH_ENQUEUE`（按条目预检；均经组合根 `m5-channels.ts`）与 `main/txt-import-service.ts`（TXT 批量预检）。六态：`SUPPORTED / UNSUPPORTED / NO_MEDIA / INDETERMINATE / TIMEOUT / CANCELLED`，**只有 `UNSUPPORTED` 拦截**（`shared/src/site-support.ts::blocksEnqueue`），**门禁 fail open**。⚠️ `generic`（GenericIE）会认领一切 http(s) URL，故引擎的裸 `ERROR: Unsupported URL:` 是「认领了但无媒体」= **NO_MEDIA（放行）**，不是 UNSUPPORTED。**D-156（可取消）**：`URL_SUPPORT_CHECK_CANCEL`（零 payload，abort 所有在途预检）/ `URL_SUPPORT_CHECK_STATUS`（只读进度轮询）两通道；`AbortSignal` 贯穿 `SpawnOptions.signal` → `node-ports` `killTree` → `checkUrlSupport` → `SiteSupportService` → `precheckBatch`，三个入口（单 URL / TXT / 播放列表）取消即不入队并回带 `cancelled`；`CANCELLED` 落 `indeterminate` 桶、门禁仍 fail-open；UI 全部 live-only 动态 DOM（坑 30），静态截图基线零改动。D-134 / D-156 |

> **D-214 · 更新链路的传输例外（结构知识）**：普通出站请求走
> `adapters/http-policy.ts` 的 Node DNS 钉扎；**只有两条更新链路**走
> `adapters/electron-update-network.ts` 的 Electron `net.request()`——代理 /
> TUN / Fake-IP 交给 Chromium 与系统路由，应用不再自行解析并钉住目标 IP。
> 纯策略层自 S6 D-317 起分居 `adapters/update-proxy-config.ts`（代理解析 / 会话
> key）与 `adapters/update-redirect-policy.ts`（同步逐跳判定），传输与 session
> 生命周期仍留原文件。
> 装配点在 `main/electron-entry.ts::electronUpdateNetworkSurface()`（surface
> 函数仍在 entry；**装配消费点在 `main/startup/host.ts`，P7 D-305**）：注入 `net`
> 与 `session`，生成 `updatePorts`，把 `updateHttp` / `downloadInstaller` 显式
> 注入 `app-update-service.ts` 与 `component-updater.ts`。代理优先级：
> `network.proxy` 非空 → 校验后固定代理（无 `DIRECT` 回退、失败不绕行）→ 否则
> `setProxy({mode:'system'})`（保留 PAC / WPAD / 自动检测）。每种代理配置对应
> 一个独立、非持久、`cache:false` 的 Session，创建后永不改配置，在途下载不会
> 被另一个更新任务改道。凭据只在**固定代理模式**的主进程 `login` 事件里按
> `isProxy` + host / port 匹配时提供，绝不进 `proxyRules` / 日志 / 渲染层；
> `system` 模式不挂 `login`（空 callback 会取消请求），系统代理认证交给
> Electron / Chromium。逐跳校验
> （`isTrustedReleaseHost` / `mirrorHopPolicy`、5 跳上限、循环、防降级）与默认
> TLS 校验原样保留；`downloadToFile` 的 `.part` / SHA-256 / PE / 取消链路复用
> 不变。`198.18.0.0/15` 只在**更新专用通道**不再被预先拒绝，其它所有请求的
> 私网拒绝规则一字未改。**D-266：SOCKS 家族（socks/socks5/socks5h/socks4/socks4a）
> 带用户名/密码一律拒绝**——Chromium 的 SOCKS 客户端不支持 RFC 1929 认证且
> SOCKS 永不触发 407 `login` 事件，`parseUpdateProxy()` 对该组合 fail-fast 抛
> 稳定错误（不回显凭据）；无凭据 SOCKS 与 HTTP(S) 带凭据行为不变，yt-dlp 下载
> 链路不受影响。

### 3.2 智能失败自动重试（Smart Automatic Retry，D-381）

**策略纯函数**：`core/src/task-queue/auto-retry.ts`（唯一规则表，勿在别处再写一份）。
- 允许自动重试 = `error.retryable === true` **且** 错误码在审核白名单
  `AUTO_RETRY_ALLOWLIST`：`NETWORK_TIMEOUT` / `DNS_FAILURE` / `HTTP_429` /
  `SITE_UNAVAILABLE` / `EJS_FAILED`。`UNKNOWN`、`ARTIFACT_INCOMPLETE` 以及所有
  认证 / 会员 / 403 / 磁盘 / 权限 / 运行时缺失 / 非法链接码**永不自动重试**，
  即使生产者误标 `retryable: true`（码不在白名单即拒）。
- 每任务：初次 1 次 + 最多 3 次自动重试 = 最多 4 次执行。确定性延迟（无抖动）：
  普通 `3000 / 9000 / 27000 ms`；`HTTP_429` 为 `15000 / 45000 / 120000 ms`。
  次数用尽保持真实 `Error` 与最后错误，手动重试入口保留。
- 计时器接缝 `AutoRetryScheduler`（`TaskQueueDeps.autoRetryScheduler` 可注入；
  缺省 `createDefaultAutoRetryScheduler()` 用系统 `setTimeout` 并 `unref()`，
  不阻止 Electron 退出）。测试用手动 scheduler + 手动 clock，禁止 sleep。

**运行时状态全部在 `TaskQueue` 内存里**：`autoRetryPlans`（每 taskId 至多一个，
含 identity 对象与 `phase: waiting|requeueing`）、`autoRetryUsed`（已消耗次数）、
`autoRetryRuns`（正在执行的自动重试，供成功/终败日志）、`autoRetryExhausted`
（D-382：仅当 `decideAutoRetry` 判 `exhausted` 时加入，`stopped`/新计划/手动重试/
成功/取消/`enqueue`/`remove`/`dispose` 时删除——`autoRetryOf` 的 exhausted 视图只认
这个集合，不能再用 `used >= 3` 推，否则第 4 次失败为 403 等非白名单码时会误显示
「次数已用尽」）。**不加任何 `TaskRecord` 字段**，也不进 `snapshot-projection.ts`：
`tasks.json` 不可能带定时器/倒计时，`restore()` 不读也不 arm（D-209 启动不自动下载），
重启后是可由用户手动重试的普通 `Error`。`TaskQueue.disposeAutoRetry()`（D-382）取消
全部 plan 计时器并清空上述四个容器（幂等、不抛错）。

**接线点（都在 `task-queue.ts`，类是唯一 owner）**：
- `run()` 的 `finally`：`handles`/`running` 释放、租约释放、快照写完**之后**调用
  `settleAutoRetryAfterRun(record)`，再 `pump()`；`runSafely` 的 catch 在错误落定
  后再调一次（`scheduleAutoRetry` 见 `waiting` 计划直接返回，不会重复计时）。
  **等待期间不占并发槽**，其它任务照常由 `pump()` 启动。
- 到期回调 `onAutoRetryDue(plan)`：先验 `plans.get(id) === plan && phase==='waiting'`
  （迟到的旧回调直接丢弃），再验记录存在、`state==='Error'`、`error.code === plan.errorCode`、
  不在 `running`/`pending`；任一项不符只清掉这一个 plan。
- `requeueAutoRetry(plan)` 调 `restartTask(id, 'auto')` —— 与手动 `restart()`
  **同一份**转移 + D-107/D-115/D-345 字段重置（错误/进度/阶段/streams/字幕清空，
  保留 `mediaInfo` 复用与 request/`.part` 目录/auth 绑定），持久化成功后才
  `pending.push` 进 FIFO 尾部（不抢在已排队任务前）；快照写失败回滚为原 `Error`
  并记 `auto-retry.requeue.failed`，**绝不记成功日志**。
- 手动 `restart()`（`restartTask(..., 'manual')`）：入口先 `clearAutoRetryState`
  （取消计时器 + 清零 `autoRetryUsed/autoRetryExhausted`，开始全新的手动重试周期）；
  `enqueue()` 与 `remove()` 同样清理；`Completed` 与 `Canceled` 都清计数/计划/耗尽标记
  （D-382 P4-1：取消不是失败，不能把已消耗计数漏进下一轮）。计数器在**排程时**消耗，
  故重启/崩溃不会重置预算循环；手动重试才会重置预算。
- **退出清理（D-382 P1-1，必须保持顺序）**：`startup/shutdown.ts` 的 quit gate 在
  `cancelRunningTasksForShutdown(queue)` **之前**先调 `queue.disposeAutoRetry()` 与
  `queue.pauseIntake()`。否则等待重试的 `Error` 任务（不在 `activeTaskIds`/`isPending`
  取消名单）若计划在清窗窗口（cancel 5 s + purge 3 s）内到期，会 requeue → `pump()`
  拉起新的 yt-dlp 子进程而 quit 已不再等它（D-247 同类孤儿）。新增任何退出步骤都
  不得把这两行挪到 cancel 之后或删掉。
- **生命周期事件（D-382 P3-1）**：`TaskEvent` 追加
  `{type:'auto-retry', taskId, phase:'waiting'|'requeueing'|'exhausted'|'stopped', errorCode?}`
  （纯运行时，不落盘）。`scheduleAutoRetry` 装填/判尽/停止分别发 `waiting`/`exhausted`/
  `stopped`（普通无资格首次失败也发 `stopped`；`requeueAutoRetry` 快照写失败在 plan
  清除**之后**补发 `stopped`），`onAutoRetryDue` 发 `requeueing`。监听方
  `power-off-service.ts`：`queueIdle()` 把 `autoRetryOf` 的 `waiting`/`requeueing`
  视为未完成；`pendingErrorDecisions` 把「`state-changed → Error` 已发、决策事件未到」
  的窗口也算忙；对具备 `autoRetryOf` 的队列不在 Error 上立即记失败，等 `exhausted`/
  `stopped` 才 `failures += 1`（`Canceled` 仍立即记）。**产品口径**：等待重试期间
  视为「队列未完成」→ 已 arm 的关机既不取消也不开火；重试成功→倒计时；耗尽/停止→
  失败取消（`reason: 'failed'`）。旧的无 `autoRetryOf` 测试替身走原即时逻辑。
  修改自动重试判定时，确保每条 Error 收尾路径**恰好**发一个终态事件（`waiting` 或
  `exhausted` 或 `stopped`），否则关机的 pending 计数会失衡。
- 日志走既有 `ports.logSink.appendJsonl`：`auto-retry.scheduled` / `succeeded`
  （INFO）、`exhausted` / `stopped` / `requeue.failed`（WARNING）。payload 仅
  `taskId/errorCode/attempt/maxAttempts/delayMs`（+终败 `finalErrorCode`/`reason`），
  绝不写 URL、Cookie、租约路径或 argv。

**DTO 与 UI（最小运行时扩展）**：`TaskQueue.autoRetryOf(taskId)` 返回
`{phase:'waiting'|'requeueing'|'exhausted', attempt, maxAttempts, remainingMs?}`
（仅内存，`remainingMs` 由 `ports.clock.nowEpochMs()` 现算），经 `m5-host.ts` 的
queue wrapper → `m5-task-handlers.ts` → `m5-contracts.ts::toTaskListItem/toTaskDetail`
的可选 `autoRetry` 字段下发（无计划时键缺席，旧 DTO 形状不变）。
`queue-model.js::toTask` 清洗为 `task.autoRetry`；`queue-card.js` 在 meta 行渲染
`.card-auto-retry[data-auto-retry]`（不隐藏错误徽标/错误码/失败简报，不伪装下载中）。
**倒计时必须就地 patch（D-382 P3-2，D-96/D-112 防闪烁）**：文案唯一来源是
`queue-format.js::autoRetryText(task)`（经 `queue.js` 委托与卡片 ctx 下发，勿在
`queue-card.js`/`queue.js` 再写第二份）；`queue.js::paintKey` **只含**
`phase/attempt/maxAttempts`（形状键，变了才整卡重绘）；`progressKey` 才含 waiting
的 `Math.ceil(remainingMs/1000)`；`patchProgress` 先调 `patchAutoRetry(node, task)`
更新既有 `.card-auto-retry` 文本，再走原进度 patch。**不要把秒数写回 `paintKey`**，
否则等待期每 1.2 s 清空重建 `#queue-cards`（封面闪烁、丢滚动/焦点）。
任务详情页在 live 模式动态注入 `#detail-auto-retry-label` /
`#detail-auto-retry` 行并按 1 秒轮询刷新，静态 fixture 基线 DOM 不变。
i18n 键：`queue.autoRetry.waiting`（`{attempt}/{max}/{seconds}`）、
`queue.autoRetry.requeueing`、`queue.autoRetry.exhausted`、`detail.autoRetry.label`
（zh/en 同键同占位符）。**新增可自动重试错误码必须先改白名单 + 决策记录 + 测试**；
不要改动 D-107/D-115 重置语义，也不要让自动重试绕过 `restartTask` 另写一份重置。

### 3.3 视频下载暂停 / 断点续传与更新安装包续传（D-383 / D-384，两套独立状态机）

**视频下载（D-383）**
- 状态机：`Paused` 是第八态（`TASK_STATES` 8 项，`LEGAL_TRANSITIONS` 16 条 = 原 13 条 +
  `Running→Paused` / `Paused→ReadyWithInfo` / `Paused→Canceled`；`STATE_ORDINAL.Paused = 7`，
  原 0…6 不动）。`isActive` / `isSettled` / `isRestartable` 都不含 `Paused`；新增
  `isPausedState()`。不要新增 `Paused→Running` 直边——继续必须走 FIFO（`ReadyWithInfo`）。
- 队列入口：`TaskQueue.pause(taskId)` / `resume(taskId)`（`ITaskQueue` 可选方法；生产实现），
  经 `TaskDetailService.perform('pause'|'resume')` → `m5-task-handlers.ts::TASK_ACTIONS` →
  `TASK_ACTION` 通道（action 名 `pause` / `resume`，payload 键不变）。**不要**把暂停做成
  `cancel` 的别名或改 `cancel()` 的返回语义。
- 暂停意图标记：`pauseRequested` 在杀进程树**之前**写入；引擎把手动暂停与取消都报成
  `canceled` 事件，`run()` 按 `pauseRequested.delete(id)` 的结果决定 `Paused` 还是
  `Canceled`。显式 `cancel()` 胜出（句柄分支可把 `Paused` 转 `Canceled`）；正常完成抢在
  终止前则按 `Completed` 走，`pause()` 抛「暂停未生效」。终止失败（`handle.cancel()` 返回
  false）**不得**转 Paused：保留 `Running` 与槽位，意图标记留在集合里（引擎已锁存取消，
  进程真正退出时落为 `Paused`）。`pause()` 在 `run().finally` 的快照写入完成后才收到
  `{state, persisted}`，写失败必须抛出「快照未能写入磁盘」。**意图标记的生命周期（审计坑）**：
  `outcome.kind !== 'canceled'`（完成/失败抢占）时与 `restartTask()` / `enqueue()` / `remove()` /
  `resume()` 时必须 `delete pauseRequested`（连同 `pauseWaiters`），否则陈旧标记会让同一
  taskId 下一轮的 `cancel()` 被误判成 `Paused`。
- 可暂停阶段：`pausableAtStage(lastStage)` 只放行 `null` / `fetching` / `downloading`；
  `merging` / `postprocess` / `verifying` 拒绝。UI 的 `actionsFor` / `availability` 用同一
  判据隐藏按钮，但**主进程仍是权威**。
- 继续：独立 `resume()`（**禁止**复用 `restartTask`，`restart()` 对 Paused 直接拒绝）。
  不触碰 `.part` / tempDir / request / mediaInfo；清 `lastPercent/lastDownloadedBytes/
  lastTotalBytes/lastSpeedBps/lastEtaSec/artifactBytes/streams/streamMode/overall*/lastStage`
  后 `Paused→ReadyWithInfo` → `pending.push` → `pump()`；快照写失败回滚原 `Paused` 对象。
- 自动重试：`settleAutoRetryAfterRun` 对 `Paused` 清 `autoRetryRuns` 并 `clearAutoRetryState`
  且**不排程**；`resume()` 开头也 `clearAutoRetryState`。`Paused` 不进历史、不进
  `HISTORY_STATES`、不占槽位、重启不自动启动（`restore()` 原样保留 `Paused`）。
- 快照：`TaskStore.TASK_STATES` 必须包含 `'Paused'`；`RECOVER_TO_CANCELED` 只有
  `Running`/`FetchingInfo`——**不要**把 `Paused` 加进恢复改写集合。删除（`remove`）与
  取消照常可用，main 侧 `discardTaskTempDir` 仍按原守卫清理任务临时目录。
- 测试：`tests/unit/task-pause-resume.test.ts`（T1/T2）、
  `tests/integration/offline/pause-resume-local.test.ts`（真实 yt-dlp 完整 vs 暂停恢复
  逐字节对比）。

**更新安装包（D-384）**
- 链路：`AppUpdateService.download()` 默认走 `adapters/http-download.ts::resumableDownloadToFile`
  （原 `downloadToFile` 一次性路径保持不动；注入 `downloadInstaller` 的旧离线测试仍走旧路径）。
  `AppUpdatePhase` 含 `paused`；动作 `pause-download` / `resume-download`（`m5-settings-handlers.ts`
  的 `APP_UPDATE_ACTIONS` 与 `shared/src/app-update.ts` 同步），`cancel-download` 语义不变。
- 稳定路径由 `AppUpdateService.stagingTargetOf(release, asset)` 生成：
  `<updatesDir>/<safeName>.<sha256(version|name|size|digest|url) 前16位>.download`；
  旁路文件 `<staging>.part`（稳定部分文件）与 `<staging>.resume.json`（原子写元数据）。
  **不要**改回随机 UUID staging 名（重启就无法发现部分下载），也**不要**把重定向后的
  CDN 签名 URL 写进元数据（只存原始 asset URL）。
- 恢复校验（`readValidResumeState` / `parseResumeMetadata`）：schemaVersion===1、版本/资产名/
  原始 URL/预期大小/发布端 SHA-256 全等、`.part` 存在且大小 === `downloadedBytes`、
  至少有一个验证器（仅强 ETag；弱 `W/` 拒收；无强 ETag 才用 Last-Modified）。任何不符 →
  丢弃并从头下载。**不得**仅凭 `.part` 存在就续传。
- 响应规则：206 必须校验 `Content-Range` 起始 === 本地偏移、`end === total-1`、total 匹配
  预期大小、Content-Length 与分片一致、验证器未冲突，任一失败禁止追加并回退一次完整下载；
  200（服务器忽略 Range 或 If-Range 失败）**绝不追加**，截断 `.part` 从 0 重写；416 本地
  已完整（offset===expected 或 ===`bytes */total` 且 total===expected）→ 流式校验哈希
  通过即完成，否则丢弃并最多一次从零重试，防循环；其余状态报错。恢复前必须用独立读句柄
  流式重算已有前缀 SHA-256，不要信任缓存哈希。
- 暂停 = 中止读取 + sync/关闭句柄 + 原子写元数据 + 保留 `.part`，返回 `{kind:'paused'}`；
  取消 = 清理 `.part` + 元数据，返回 `{kind:'canceled'}`；网络中断保留一致部分文件后抛出；
  大小/SHA 失败清理无效数据后抛出。校验（大小、SHA-256、PE）→ 发布（aside rename）→
  `ready` 仍由 `finishVerifiedDownload` 完成；**未完成/未校验字节永远不能进 `ready`/`install`**。
- 重启发现：`startup/host.ts` 启动时先调 `appUpdater.discoverPaused()`（仅本地 fs 扫描
  `updatesDir` 的 `*.resume.json`，用 `readStoredResumeMetadata` + 重建 `AppRelease` +
  重新推导 staging 路径 + `inspectResumeDownload` 复验，**不联网、不自动下载、不抛错**），
  再按 `shouldAutoCheck()` 决定是否 `check()`——否则 6 h 节流会把暂停入口吞掉。
  `check()` 不再被 `paused` 阻断：它会刷新 `latest`/说明并在同版本有效部分存在时由
  `discoverPartial()` 恢复 `paused`；**任何失败/无新版本分支都必须先 `restorePaused()`**，
  不能让一次失败的检查把暂停态抹成 error/idle。不同版本的旧部分不复用（staging 路径由
  身份哈希决定）。`stagingTargetOf` 的哈希输入（version/name/size/digest/url）与
  `discoverPaused` 重建对象必须一致，改字段时两处同步。
- UI：`update-dialog.js` 的 `ytvdlt-update-pause`（仅 downloading）与 `ytvdlt-update-cancel`
  （仅 paused）；主按钮 downloading 仍为取消（D-187 契约）、paused 为继续下载。设置页
  `#settings-app-pause` **只在 live 模式动态注入**（静态 preview DOM 冻结），主按钮 paused
  为继续下载（`resume-download`）、downloading 仍为取消下载。


---

## 4. 常见问题：先排查这几处（分诊表）

> **这是分诊顺序，不是排除法结论。** 像看感冒先抽血：先验高概率、低成本的原因，
> **但前几项排除后必须继续按 §1 的事实来源优先级查代码、查日志、查端口注入**，
> 不能因为「常见的都查过了」就下结论。

| 现象 | 按顺序先查 | 为什么先查它 | 排除后继续 |
|---|---|---|---|
| **按钮点了没反应** | ① 符号名 ↔ 线缆字符串三处映射（§5）② `preventDefault()` 顺序 / 隐式表单提交 ③ live 与 fixture 分支走错 ④ 是否用合成事件「验证」过（会假通过） | 这三类各造成过一次真实事故；成本最低 | 查主进程 handler、`PAYLOAD_KEYS` 白名单、端口是否注入 |
| **下载失败 / 出现错误码** | ① `logs/app-*.jsonl` 里 `ERROR` 与 `scope` ② stderr 原文 ③ `error-mapper` 映射 ④ 产物 manifest 是否为空 ⑤ **`Code=UNKNOWN` 且 stderr 为空、从 `engine.probe argv` 到 `failed` 恰好 ≈30 s（播放列表 ≈60 s）→ 是探测超时，不是未知错误**（D-329；旧版本会这样误报） | 错误码只是翻译结果，stderr 才是一手证据；超时被杀的子进程写不出 stderr | 再查 argv、下载计划、校验器、网络 |
| **点「安装」后应用和安装器一起消失 / 双击安装包没反应 / 更新不落地** | ① `logs/app-*.jsonl` 里的 `installer staged` / `staging failed` / `installer scheduled` / `deferred installer launch failed` ② `<dataDir>\updates\installer-launch.log` 的 `launched:` / `launch failed:` / `not armed:` / `wait timeout:` ③ 发起安装的是不是 D-355 之前的旧版（`launchAfterExit` 是否把**外部暂存路径**交给等待器）；新版本（D-355）安装包不再从 `<dataDir>\updates` 启动，而是 `<temp>\YTVDLT-update\<uuid>\…` | 旧版卸载器（≤0.3.4）仍按 `$INSTDIR` 路径前缀杀进程，会把位于 `$INSTDIR\updates` 的新安装器当应用杀掉（D-328 只救新版本自己的进程检测，救不了升级时被调用的旧卸载器）；D-355 用外部暂存从路径上隔离；D-328 的 `taskkill /IM` 还会误伤其它目录实例 | 新构建经等待器 ACK+GO 武装后从外部暂存启动；旧版只能把安装包移到安装目录外手工运行，或先装到含 D-355 的版本 |
| **装到 `C:\Program Files` 报 `PERMISSION_DENIED` / `tmp*.tmp`** | ① 子进程是否走 `spawnBase()` 拿到可写 `cwd` + `TEMP/TMP/TMPDIR` ② 配置目录是否已回落 `%APPDATA%` ③ 输出目录是否绝对且可写 | 这是启动环境缺陷，**不是用户没开管理员** | 再查具体哪个文件落到只读路径；**绝不要建议以管理员运行绕过** |
| **界面留白 / 样式错乱 / 全屏不自适应** | ① 共享 `ytvdlt.css` 把 `html/body` 钉成固定画幅 ② 本页内联 CSS 是否覆盖 ③ 主题变量 `data-theme` / `data-accent` | 冻结截图基线要求固定画幅，新页面容易继承 | 再查网格列数、overflow、截图基线 |
| **只有中文 / 文案不切换** | ① `?lang=` 有没有传到启动 URL ② 新文案是否两边字典都有键 ③ `data-i18n` 是否被运行时覆盖 | 字典与运行时都在，缺的通常是入口或键 | 再查菜单/托盘是否也跟随语言、`i18n.test.ts` 是否报缺键 |
| **扫码登录后登录页停在「已登录，跳转中…」/「请在手机上确认」不动、关掉窗口再点一次就成功** | ① `logs/app-*.jsonl` 里 `scope=auth.session` / `event=navigation refused` 的 `target`（只有 origin+path）② 对照 `auth-provider-registry.ts` 的 `allowedNavigationOrigins` 是否漏了**跨域回跳**来源（Bilibili：`passport.biligame.com`）③ `<dataDir>/auth/` 是否存在（不存在 = 一次都没落库） | 登录的最后一跳常是跨域 SSO 回跳，白名单逐 origin 列举，漏一个 `will-navigate` 就 `preventDefault`；Cookie 可能已由轮询响应的 Set-Cookie 落进分区，所以「重开就成功」 | 再查 `complete()` 的 `active` 是否还在（关窗不再算放弃，D-351）、导出统计 `outsideOriginsDropped` 是否把凭据全丢了（`cookieOrigins` 与站点实际下发域不一致） |
| **更新 / 覆盖安装后设置、主题、账号丢失，或安装器报「用户数据迁移失败（错误码 N）」** | ① `%APPDATA%\YTVDLT-migration.log`（退出码与阶段）② `%APPDATA%\YTVDLT\user-data-migration.json`（完成标记：`schemaVersion` / `scriptVersion` / `source` / 清单哈希）③ 冲突：`%APPDATA%\YTVDLT.migration-conflict-*\report.txt`（双方原始数据未被改动）④ 错误码：10 冲突 / 11 读写失败 / 12 校验失败 / 13 标记失败 / 14 源数据缺失或损坏 JSON 或重解析点（D-362：`auth/` 仅有 `vault\*` 或 `profiles.json.*.tmp` 孤儿且无 `profiles.json` 时只记 WARN 忽略，不再永久 14） / 15 非法参数 | 安装器在旧程序退出后、旧版本卸载前以 `migrate-user-data.ps1` 把旧安装目录数据复制到 `%APPDATA%\YTVDLT`（暂存 + 逐文件 SHA-256 校验 + 最后写标记）；任何非零退出都 `SetErrorLevel 2` + `Quit` 中止安装，旧数据不动。**不得**绕过脚本改回「直接继续安装」或「先删旧目录」 | 再查 `%APPDATA%\YTVDLT\config\config.json` 是否存在、旧安装目录 `config\` 是否还在；便携版数据在便携 exe 目录，不进 AppData 迁移 |
| **exe 目录可写却把配置写进安装目录（旧行为）/ Portable 被误判** | ① 启动日志 `scope=data-dir` 的 `mode`（`appdata` / `portable` / `portable-fallback` / `development`）与 `reason` ② 是否设置了 `PORTABLE_EXECUTABLE_DIR`（只有 electron-builder portable 启动器会设置） | D-358 前用写探针决定数据目录，可写的 NSIS 安装目录会被当成 Portable，更新时配置随安装目录被清掉 | 查 `data-dir.ts::resolveDataDir`；**不要**恢复「写探针成功即 portable」的逻辑 |
| **e2e 全红** | ① 是否刚改了 UI（DOM/像素必然变）② 失败 case 的 `dom=true` 是否仍成立 ③ 是否只有预期 case 失败 | 基线是冻结快照，改 UI 不等于改坏 | 按 §6 逐 case 重建；**不要**改松断言或全量覆盖 |
| **打包后界面还是旧的** | ① 是否先跑 `build-desktop.mjs` ② asar 内对应文件是否是新内容 ③ `package.json` 是否被构建改写未还原 | 顺序反了会把上一版前端塞进包 | 再查缓存、`dist/` 与输出目录、图标是否重生成 |
| **改了代码没效果 / 行为异常** | ① `grep` 定位真实实现（别猜文件名）② 是否违反分层 ③ 是否改到了 fixture 分支 | 项目有多处同名的 M3/M4/M5 通道 | 再按 §1 优先级查日志与当场输出 |
| **暂停按钮点了没反应 / 提示「当前阶段不可暂停」** | ① 任务是否已过传输阶段（`lastStage` 为 `merging` / `postprocess` / `verifying`，按 D-383 有意拒绝，等待该阶段结束）；② `logs/app-*.jsonl` / 界面消息里 `pause()` 抛出的真实原因（「无法确认下载进程已终止」= `taskkill` 失败，任务仍是 `Running` 且占槽位）；③ 是否用 `restart` 重试了暂停任务（会被拒绝，必须 `resume`）；④ 队列卡片 buttons 来自 `queue-card.js::actionsFor`，详情页来自 live 动态注入按钮 | 检查 `handle.cancel()` 的 taskkill 路径（`process-streaming.ts`，**禁止**改成 `child.kill()`）、`pauseRequested` 是否被 `cancel()` 提前清掉、`run().finally` 的 waiter 是否已回报 |
| **暂停后恢复显示 0% / 从头上传，或重启后暂停任务消失** | ① `resume()` 清空的是运行期进度，不以暂停前百分比冒充新进度，首条进度来自引擎；② 引擎是否真在续传：看同 taskDir 的 `.part` 是否还在、恢复后第一次 `engine.download` 的 argv 是否仍在同一 tempDir（不得加 `--no-continue`）；③ 重启后消失 → 查 `tasks.json` 是否含 `"state": "Paused"`（快照写失败 `pause()` 会抛错；`TaskStore.TASK_STATES` 与 `restore()` 必须放行 Paused）；④ `.part` 只有 0 字节 → 低于随包 yt-dlp 约 256 KiB 的落盘块，见 §9 坑 92 | 查 `task-queue.ts` 的 `pauseRequested` / `settleAutoRetryAfterRun(Paused)`、`TaskStore.recover()` 是否误把 Paused 改写为 Canceled；真机 yt-dlp 续传以 L2 `pause-resume-local` 为准 |
| **更新下载暂停后「继续」变成从头下载 / 重启后没有暂停入口** | ① 是否在恢复前触发了 `check()` 换了 `latest` 或版本/资产身份（identityHash 变化 → 旧 `.part` 不复用，安全行为）；② `.part` 与 `.resume.json` 是否存在且长度一致（不一致会按要求拒绝续传）；③ 服务器是否忽略 `Range`/`If-Range`（看是否收到 200 → 设计上必须整包重下）；④ 重启后 `paused` 只在 `check()` 命中同一版本后由 `discoverPartial()` 恢复（需 `digest` 存在）；⑤ 看 `http-download.ts` 是否仍以 `openResponse` seam 走 Electron 传输 | 检查 `stagingTargetOf` 哈希输入、`.resume.json` 的 `etag` 是否被写成弱 ETag（`W/` 会被拒）、`.part` 长度是否与 `downloadedBytes` 一致；真机网络/CDN 兼容未验收（D-384 未覆盖 ①②） |
| **下载进度一直转圈、随后「秒完成」** | ① argv 里有没有 `--downloader aria2c`（外置下载器下 yt-dlp 不报字节，`--progress-template` 一行都不出）② `logs/app-*.jsonl` 的 `engine.download` argv 是否含 `--progress-template` ③ 用同一 URL 手工跑一次随包 yt-dlp，看 stdout 是否出现 `YTVDLT\|` 行 | 引擎只能解析它真的收到的字节；外置下载器让整条链路「安静地成功」 | 再查 `record.lastPercent` 是否被 `restart()` 清空、UI 的 `progressMode` 分支 |
| **文件名不可读 / 中文标题变成下划线** | ① argv 里有没有 `--restrict-filenames`（语义是「只保留 ASCII」，CJK 会被删除）② `config.json` 的 `paths.restrictFilenames` ③ 模板里的空格被 `sanitizeToken` 换成 `_` 属正常（D-270 起预览与实际同链——预览同样显示 `_`） | 这两类各造成过一次业主可见的退化 | 再查 `paths.outputTemplate` 与 `withCopySuffix()` 的 `(1)` 插入位置 |
| **主题只在设置页生效 / 重启回浅色** | ① 设置页是否还在走 `CONFIG_SET`（M3 fixture，不持久化）② `theme.js` 的 `ytvdlt.appearance` 本地缓存与 `SETTINGS_GET` 回读 ③ `<html>` 上的 `data-theme` | 真正的持久化只走 `SETTINGS_SET` → `general.theme` | 再查 `config.json` 是否被只读目录回落、`theme.css` 是否被覆盖 |
| **全屏退不出去 / 各页面按钮不一致** | ① 是否同时用了 HTML Fullscreen API 与 `Window.setFullScreen()` ② 菜单 F11 是否还挂 `role:'togglefullscreen'` ③ `WINDOW_FULLSCREEN` handler 是否注册、`enter-full-screen` 是否推送 | D-106 把两套状态合并为主进程单一真相 | 再查 `shell/app-nav.js` 的 bridge 分支与静态预览降级 |
| **点 X / Ctrl+W 后应用直接退出、下载被中断** | ① close 监听器是否「preventDefault + hide」二连（真实 Electron 未拦必销毁窗口）② `trayReady` 是否成立——托盘创建失败会放行真实关窗，这是 D-60 ③ 的设计兜底不是 bug ③ `quitting` 是否在非退出路径被误置 | Electron 只认 preventDefault，hide 挡不住销毁；假 Electron 不模拟这一点，单测拦不住这类回归（D-197） | 再查 `window-all-closed` → `app.quit()` 退出路径、私密清理 before-quit 兜底与托盘点击聚焦 |
| **删任务提示「无法验证产物文件归属」/「真实路径指向任务输出目录之外」** | ① 该任务是否 request 缺失/损坏的恢复记录（D-203 有意拒绝，不是 bug）② 产物路径是否含符号链接/junction（D-207 预检 realpath 解析到根外/父目录不可解析）③ 输出目录是否不可判定（下载位置被移动/跨盘） | 「无法证明归属就绝不删除、绝不放行」是业主验收红线，不得因「用户想删/想开」放松门禁 | 确认任务记录已保留、拒绝文案如实透出原因；真要删文件请用户在资源管理器手动操作 |
| **「检查更新」没反应 / 一直提示失败** | ① `logs/app-*.jsonl` 里 `app-update` 与 `component-check` ② GitHub API 是否可达（`api.github.com/repos/yechenliao0820/YTVDLT/releases/latest`）③ `advanced.autoCheckAppUpdate` / `lastAppUpdateCheckAt` 是否把自动检查挡在节流窗口内 ④ 该版本是否已被「以后不再提示」写进 `advanced.skippedAppVersion` | 更新链路不碰 UI 状态，失败只写日志、不动正在运行的版本 | 再查 Release 资产名是否还能被 `selectInstallerAsset` 认出来（改名成非 `Setup` 且带 portable 字样会被打 0 分） |
| **勾选「同时删除本地文件」后记录删不掉 / 卡片仍显示已完成但文件早已被外部删除** | ① 产物路径是不是已被用户在资源管理器删掉（`ENOENT` 是幂等完成，不是失败）② `TASK_ACTION` 是否在 `taskDetail.perform('remove')` 之前就 return ③ `EACCES` / `EBUSY` 有没有被误判成 `ENOENT` ④ `fileStatus` 是否来自过期缓存、重进页面有没有带 `refreshFileStatus` | 记录删除与文件清理必须解耦；只有真实文件系统错误才保留记录（原理见 §9 坑 22） | 再查共享物理文件的引用计数、`shell.trashItem` 的真实 errno、以及 `open-folder` 走的是目录检查而不是文件检查 |
| **切语言 / 启动瞬间冒出 6 条演示任务** | ① `queue.js::tasks()` 的 live 分支是否又回退到 `SAMPLE`（fixture 常量在 `queue-model.js`）② 是否在首条 `TASK_LIST` 回来前就 `render()` ③ 详情页是否把 `index.html` 里的 fixture 值直接画了出来 | 截图 fixture 只服务 `file://` 静态基线；live 模式「还不知道」必须是空白 / `data-state="loading"`，**绝不允许**用样例数据顶替（D-141） | 再查首条回复是否被 paint-key 吞掉（空队列尤其）、2.5 s 看门狗有没有转错误态 |
| **「下载并安装」看不到下载进度** | ① 设置页刷新定时器是否只认 `phase`——`download` 要等整包下载完才 resolve，期间 `data-update-state` 恒为 `available`，条件自锁 ② 弹窗轮询间隔（下载中应为 0.8 s）③ 缓存命中会直接跳 `ready`，本来就没有进度 | 用「phase 决定要不要去读 phase」就是自锁；`appBusy` 才是 action 未返回期间的唯一信号 | 再查 `onProgress` 是否更新 `downloadedBytes`、`totalBytes` 是否为 null（百分比会恒 0） |
| **设置页选目录被拒「所选目录是盘符根或共享根…」** | ① 这不是 bug，是 D-211 有意拒绝——选其中的具体文件夹即可 | 盘符根/裸 UNC 共享根会让产物封链门把每个下载判越界（旧行为：配置照写、下载全败、报错误导） | 若确需整盘做下载目录，属产品决策变更：先在 `DECISIONS.md` 立新决策，再动 `isSpecificRoot` 语义 |
| **L2 集成验收（真实 yt-dlp）大面积 502 / 进度超时假红** | ① 系统代理是否开着（`ProxyEnable` / Clash 类工具）② 把失败用例隔离复跑是否全绿 | 代理把发往 127.0.0.1 测试服务器的请求转发出去再吃 502，是环境不是代码（原理见 §9 坑 45） | 给验收进程套 env 直连重跑（坑 45）；**不要动用户的系统代理设置** |
| **PR 的 CI 红了，可本地全绿** | ① 先看**失败步骤号**：第 6 步 `verify:quick` 之后就 fail-fast，后面 8 步根本没跑 ② 门禁基准不同（本地 `HEAD` / CI `FROZEN_BASE`）③ `check-runtime` 的滚动资产（ffmpeg）是否上游又重传 ④ 覆盖率棘轮是否被新增文件拖低（按组算，本地全量全绿也看不出来） | 这四类**不改一行代码也会红**，且本地一律看不到——基准不同、输入是当场下载的、比例是全局的（原理见 §9 坑 56/57） | 拉该 run 的日志（`GET /repos/<o>/<r>/actions/runs/<id>/logs`，本机无 `gh`，token 用 `git credential fill` 取）；**不要**为变绿放宽门禁或下调基线 |

---

## 5. IPC 契约（两处必须对齐）

渲染层调用**符号名**，preload 白名单校验**线缆字符串**。映射分布在这三处，漏一处就是「按钮点了没反应」：

- `packages/ui/src/pages/queue/queue.js::CHANNELS`
- `packages/ui/src/pages/task-detail/task-detail.js::CABLE`
- `packages/ui/src/ipc-bridge.js::CHANNEL_STRINGS`

通道常量定义在 `packages/shared/src/ipc.ts`（append-only；当前共 65 项）；`packages/ui/src/ipc-bridge.js` 的 `ALLOWED_COMMANDS` / `CHANNEL_STRINGS` 必须与 `IPC_CHANNELS` **全集**一一对应，不得只按当前页面用到逐条追加——`ui-shell-family.test.ts` 以集合相等断言钉住（D-371）。主进程 M5 handler 实现在 `m5-contracts.ts` 与 `m5-{task,download,site,settings,format}-handlers.ts`，经组合根 `m5-channels.ts` 注册；M3 fixture handler 在 `ipc-gateway.ts`。

约束：

1. **payload 键白名单**：`m5-contracts.ts::PAYLOAD_KEYS` 只放行登记过的键，多一个直接抛错；枚举值越界同样拒收，不会带进 argv。
2. **URL 脱敏**：`TASK_LIST` 不返回 URL；`TASK_DETAIL` 返回 `maskUrlSecrets()` 后的值。新增字段别把原始链接带出去。
3. **删本地文件**：`TASK_ACTION` 的 `withFiles: true` 只允许配 `action: 'remove'`；主进程只取该任务 `artifacts`，经 `TrashFilesPort` 移入回收站，**部分失败保留记录**。
4. **无痕**：`SETTINGS_SET` 的 `privateMode` 只收 boolean，`SETTINGS_GET` 回读；**唯一真相源是 `general.privateMode`**（`paths.privateMode` 是禁读的遗留键，D-229）。入口 `m4-defaults.ts::readDefaults` 把开关与**展开后的**私有目录一起写进请求（`videoDir` / `audioDir` = `%LOCALAPPDATA%/YTVDLT/private` 的绝对形式），因此 `-P` 永不含 `%VAR%`；**D-239：渲染层必须等 `SETTINGS_SET` 确认后才提示开启、才写本地缓存，失败要回滚开关；三个建任务的通道（`DOWNLOAD_START` / `TXT_IMPORT_ENQUEUE` / `PLAYLIST_BATCH_ENQUEUE`）在挂起的设置写入落定前一律拦住（`queue.js::privateModePending`），否则会按旧值建任务**；**D-240：无痕记录永不落盘**（`persistableRecords` 过滤 + `restore()` 丢弃），关窗清理只清内存、且从不 kill 正在跑的下载（D-232）；**D-254：展开失败 fail-closed——展开结果仍含 `%…%` 令牌时 `readDefaults` 抛 `PRIVATE_DIR_UNRESOLVABLE`（`hasUnresolvedEnvToken`），三入口整批拒绝，字面量路径绝不进请求**；en 界面的拒绝文案经 D-260 键映射（`queue-model.js::enqueueRefusalKey` → `queue.precheck.privateDir`），中文 reason 不再直出 |
5. `PROBE` / `PROBE_PLAYLIST` / `DIALOG_CONFIRM` 仍是 fixture 通道，别当成真实能力；生产格式预览走 `FORMAT_PREVIEW` / `FORMAT_PREVIEW_CANCEL`，`DOWNLOAD_START` 只收 `formatPreviewId` + 结构化 `videoFormatId` / `audioFormatIds`。
6. **更新四分家**（D-93 / D-94 / D-321）：`APP_UPDATE_*` 管应用本体（GitHub Release），`COMPONENT_CHECK` / `COMPONENT_DOWNLOAD` / `COMPONENT_CANCEL` 管随包引擎（检查 → 一键下载 → 取消，有相位与字节进度），`COMPONENT_UPDATE` 保留为 0.2.1 的阻塞式旧路径，`COMPONENT_STATUS` 只读本地版本**并附带 `engine` 状态**。`APP_UPDATE_STATUS` / `COMPONENT_STATUS` 都是纯内存读，队列页与设置页以轮询消费，**不要为它们加主进程推送**。
7. **`TASK_LIST` 只回本地封面路径 `thumbPath`**：远端缩略图 URL 由主进程缓存成文件，URL 本身永不出主进程（与 URL 脱敏同一条规则）。
8. **`PATH_ACTION` 不接受路径字符串**（D-98）：渲染层只能发 `{action: pick|reset|open, kind: video|audio}`，能写进 `paths.*` 的只有主进程对话框选出来的目录。改这条等于给渲染层开一个"任意写配置路径"的口子。pick 回来的目录还要过 `isSpecificRoot`（D-211）：盘符根 / POSIX 根 / 裸 UNC 共享根当场拒绝（稳定码 `PATH_ROOT_NOT_SPECIFIC`），与产物封链门同谓词——盘符根一旦入库，每个下载都会在 containment 门必败。
9. **`THUMBNAIL_CACHE` 不接受路径**（D-103）：渲染层只能发 `{action: status|prune|set-auto|set-max-bytes, enabled?, maxBytes?}`。删除只在主进程发生，且必须经 `isSafeCacheName()` + 目录前缀校验后走 `shell.trashItem`；把路径或删除原语带进这个通道等于给渲染层开一个"任意删文件"的口子。
10. **`APP_INFO` 只读、零参数**（D-114）：主进程回 `app.getVersion()`。**页面上的版本号只能来自它**（`?v=` 仅作首帧提示，不得作为唯一来源，更不得在渲染层写死版本字符串——那正是 0.2.2 存活四个版本的机制）。
11. **`TASK_LIST` 的 `fileStatus` / `dirStatus` 只是文件系统观察值，不是下载状态**（D-120）：主进程只对 `Completed` 任务按记录里的产物路径 `stat`，枚举固定 `present|missing|inaccessible|unavailable|invalid`；`refreshFileStatus: true` 只请求一次强制重查，**不接受任何路径**。渲染层绝不能因 `missing` 删除历史记录或把「已完成」改成「失败」。
12. **`TASK_ACTION` 的 `withFiles` 是幂等清理**（D-120）：`TrashFilesPort` 逐路径返回 `trashed|missing|error`；只有 `error` 才保留记录并回 `FILE_DELETE_FAILED` + 真实原因，`missing` 一律继续删记录。被其它在册任务引用的同一物理文件跳过回收，删除范围不得扩大。`open-file` / `open-folder` 在操作前强制重查；`open-folder` 只看目录状态，文件缺失不阻止打开原目录。
13. **`TXT_IMPORT_PICK` 零参数、`TXT_IMPORT_ENQUEUE` 不接受 URL**（D-129）：渲染层既不能传路径也不能传 URL 列表，只能传主进程颁发的一次性 `importId` 加现有下载枚举。文件选择与读取只发生在主进程 adapter，票据由 `txt-import-service.ts` 单次消费（TTL + 数量上限）。
14. **导入预览的统计必须来自真实解析结果**（D-129）：部分入队失败按 `requested / enqueued / failed` 如实回报，禁止把 `PARTIAL_SUCCESS` 写成全部成功；无效、重复、播放列表行不进入批量。
15. **`PLAYLIST_PREVIEW` 只收 url / previousPreviewId，`PLAYLIST_BATCH_ENQUEUE` 不收 PlaylistInfo**（D-130）：完整 `PlaylistInfo`（含条目 URL）只留在主进程 `PlaylistPreviewCache`；Renderer 拿到的 DTO 无任何 URL。票据绑定 URL、5 分钟 TTL、单次消费，取消 / 关闭 / 退出清理。M3 冻结的 `PLAYLIST_ENQUEUE` 仍在 fixture gateway，两条链路共用 `m4-intake-playlist.ts::runPlaylistBatch()`。
16. **播放列表生产 taskId 不用 `defaultBatchTaskId()`**（D-130）：`<playlistId>-<entryId>` 会让同一合集二次入队覆盖旧记录。新票据链路注入唯一 `makeTaskId`；旧 M3 链路和纯函数保持原样。预览显示「声明总数 / 实际解析 / 可下载 / 不可访问」四个数，只解析到 20 条不得写成 65 条。
17. **`SUPPORTED_SITES` 只收 `refresh`、`URL_SUPPORT_CHECK` 只收 `url` / `refresh`**（D-134）：渲染层不得指定引擎路径、引擎版本、argv、cookies、质量或提取器——名单必须来自**当前实际运行的引擎**，这是整个功能存在的理由（写死或可被渲染层指定的名单与陈旧列表无法区分）。`SUPPORTED_SITES` 的 DTO **不含 `enginePath`**（含用户名绝对路径，无需求且属泄露），取不到就以稳定 code（`ENGINE_TIMEOUT` / `ENGINE_FAILED` / `ENGINE_EMPTY` / `OUTPUT_LIMIT_EXCEEDED` / `ENGINE_UNAVAILABLE`）报失败，**绝不编造列表**。`URL_SUPPORT_CHECK` 由**主进程算好 `blocks` 下发**，渲染层不得自行推导「什么状态算不支持」；`NO_MEDIA` 是提示不是拦截，**门禁 fail open**——误拦用户无法绕过，误放只是让下载按引擎自己的准确错误失败。
18. **截图 fixture 永不进 live 模式**（D-141）：`queue-model.js::SAMPLE`（经 queue.js 使用）、`task-detail.js::SAMPLE`、`task-log.js::SAMPLE` 与 `index.html` 里的 fixture 字面值只服务 `file://` 静态基线。live 模式在真实数据到达前必须表现成「还不知道」（`data-state="loading"` / 空白 / 动作全部禁用），**不得**用样例数据顶替，也不得谎报「还没有任务」。首个回复要**强制重绘**（否则空队列因 paint key 相同永远停在 loading）；首条回复卡死要有超时转错误态 + 重试。语言切换是整页重载，等于重走启动路径——这条规则不守住，切换语言就会把假任务带回真实窗口。
19. **`STAR_PROMPT_CHECK` 零参数、`STAR_PROMPT_ACTION` 只收动作枚举**（D-148）：渲染层不得传 URL 或计数——仓库地址是主进程常量，`star` 走 `openExternal`；频率状态（`advanced.starPrompt*` 五键）只由主进程读写。弹窗是 live-only 动态 DOM（D-139 模式），不进静态基线；「以后再说」后 7 天内同版本不再问，`star`/`never` 永久安静，升级新版本计数重置。
20. **剪贴板写入只走主进程通道**（D-178）：`CLIPBOARD_WRITE` 只收 `text` 单键、UTF-16 上限 1,000,000，主进程经既有 `ClipboardPort`（Electron `clipboard.writeText`）写入并回 `{ok}` + 稳定码（`CLIPBOARD_UNAVAILABLE` / `CLIPBOARD_WRITE_FAILED`）。打包版渲染层直调 `navigator.clipboard.writeText` 会被 D-170 的全拒 permission handler 静默拦截——新增复制能力一律走此通道，不再渲染层直调。
21. **`CONFIG_GET` 有域白名单**（D-175）：主进程 `READABLE_CONFIG_DOMAINS` 只放行 `general` / `format` / `subtitle` 三个纯偏好域；`paths` / `network`（proxy / cookiesFile）/ `saved_links`（URL）/ `advanced` 一律**抛错**拒绝，不静默回空。放开新域前必须逐键证明非敏感 + 补单测 + 记决策（流程写在常量注释里）。`CONFIG_SET` 的 6 键白名单（D-168）不变。
22. **入队/预检 URL 有长度上限**（D-186）：`DOWNLOAD_START` 与 `URL_SUPPORT_CHECK` 的 url 上限 `MAX_URL_CHARS = 4096`（UTF-16 单位），超限抛 `requires a bounded string url`、不回显 URL；预览通道（SUBTITLE_PREVIEW / PLAYLIST_PREVIEW）维持各自 2048，TXT 链路走 `TXT_IMPORT_LIMITS`——新增任何「渲染层提交 URL」的入口必须带长度上限。
23. **artifact 路径封链双门**（D-184）：入库主门（TaskQueue 写 `record.artifacts` 前按该请求的 videoDir/audioDir/tempDir 过滤，全拒转 `ARTIFACT_INCOMPLETE` + `ARTIFACT_OUTSIDE_ROOTS` report）+ 动作副门（withFiles 回收整批拒绝、open 回 REFUSED）；纯函数在 `core/src/path-resolver/containment.ts`；**request===null / 结构损坏 / 根不可判定一律拒绝，记录保留**（D-203，业主授权推翻 D-120 旧宽容——「无法证明归属就绝不删除」是验收红线）；withFiles 在 trash 前有 D-207 realpath 整批预检（symlink/junction/根外/上下文不可解析 → 整批拒绝、回收站零调用）；打开侧 D-204 realpath 解析最终目标后重校验。**新增任何消费 artifacts 的破坏性动作必须先过同一封链 + 同一预检**——D-209 已把 D-131 字幕回收接入该预检（`recycleSubtitleFiles(paths, roots)`），它就是「只加末段 lstat 就以为安全」的反面教材。**D-221：执行器 `trash()` 亦带 roots 逐条 realpath 复检（紧贴 `trashItem`；空 roots fail-closed，缺省走旧路径）——预检是第一道门，执行器复检是第二道线**。

24. **认证通道不接受路径、不回 Cookie 值**（D-342）：`AUTH_PROFILE_LIST`（零参数）/ `AUTH_PROFILE_IMPORT`（零参数，主进程弹原生对话框并做有界读取）/ `AUTH_PROFILE_IMPORT_CONFIRM`（`importId` + 可选 `displayName` / `domains`）/ `AUTH_PROFILE_DELETE`（`profileId`）。`importId` 与 `profileId` 必须是主进程颁发的 UUID 形状，形状不对 handler 直接抛错——**渲染层没有任何字符串能进 vault 路径**（同 D-98 / D-103 的「通道不接受路径」原则）。票据绑定发起导入的 webContents（`M5Handler` 的第二个可选参数 `event`，由 `bootstrap` → `ipcRegistrar` → `mergeGateways` 一路透传），单次消费、5 分钟 TTL、最多 4 张；**票据只驻留主进程内存，不落盘暂存**。DTO 只含非敏感字段（profileId / providerId / displayName / cookieDomains / source / 时间戳 / 状态 / 计数），错误只回稳定码、不回含 Cookie 值或路径的自由文本。`deps.auth` 缺席时四个通道一律回 `AUTH_UNAVAILABLE`，不回落 fixture。

25. **应用内登录通道只收 `providerId` / `profileId`**（D-346）：`AUTH_PROVIDER_LIST`（零参数）/ `AUTH_LOGIN_START` / `AUTH_LOGIN_COMPLETE` / `AUTH_LOGIN_CANCEL`（`providerId`）/ `AUTH_LOGOUT`（`profileId`）。**通道不接受 URL、来源、分区名、路径或 Cookie**——登录地址、Session Partition 与 Cookie 导出全部在主进程（`auth/auth-provider-registry.ts` + `adapters/electron-auth-session.ts`）。`providerId` 必须是注册表 id 形状（`^[a-z0-9][a-z0-9-]*$`，≤64），`profileId` 必须是 UUID 形状，形状不对 handler 直接抛错。DTO 只含非敏感字段（Provider：id / 显示名 / loginMode / supportsEmbeddedLogin；登录结果：Profile 元数据 + 验证状态 + 导出与丢弃计数）。`deps.authLogin` 缺席时五个通道一律回 `AUTH_UNAVAILABLE`；`AUTH_PROFILE_DELETE` 在 `authLogin` 在位时改走 `deleteAccount`（嵌入式账号同时清站点会话），缺席时保持 A1 行为。**`AUTH_LOGOUT` 的失败形状带 `profileRemoved`**：凭据已删、只是会话没清掉时必须如实回报，UI 不得报成「什么都没发生」。**D-351 起 `AUTH_LOGIN_COMPLETE` 不再要求登录窗口仍开着**：`active` 指向该 provider 即可读分区导出——扫码确认后用户关掉窗口是正常动作，「取消登录」才是放弃（它同时清分区）；被导航白名单拒绝的跳转会写 `auth.session` / `navigation refused`（只记 origin+path，query 永不入日志）。

26. **暂停 / 继续是 `TASK_ACTION` 的独立动作**（D-383）：`TASK_ACTIONS` 与 `TaskDetailAction` 追加 `pause` / `resume`；payload 仍只允许 `taskId` / `action` / `withFiles`，不新增通道、不新增字段。失败原因由主进程 `result.message` 原样透出（不编造、不映射成取消）。`withFiles` 仍只允许 `remove`。渲染层不能传任何状态名、路径或进程号。
27. **更新动作扩展**（D-384）：`APP_UPDATE_ACTION` 的 payload 仍只有 `action` 一键，白名单追加 `pause-download` / `resume-download`；`APP_UPDATE_STATUS` 的 `phase` 新增 `paused`（旧客户端不认识的相位应降级显示为可用/查询状态）。任何新的更新动作都必须同时改 `shared/src/app-update.ts`、`m5-settings-handlers.ts` 与 `ui` 分发，并保持 `cancel-download` 为唯一「放弃并清理」语义。

---

## 6. 数据落在哪

| 运行形态 | 数据目录（`dataDir`） / 配置 / 日志（D-358） |
|---|---|
| **NSIS 安装版**（任意安装目录，包括用户可写目录与 `C:\Program Files`） | 一律 `%APPDATA%\YTVDLT\config\…`、`%APPDATA%\YTVDLT\logs\…`（`mode=appdata`）；**绝不再写安装目录**——安装目录每次更新都会被安装器重写 |
| **Portable 便携版**（electron-builder `portable` 启动器设置 `PORTABLE_EXECUTABLE_DIR`） | `<便携 exe 目录>\config\…`（`mode=portable`，经写探针确认）；该目录不可写时回退 `%APPDATA%\YTVDLT`（`mode=portable-fallback`，`reason` 记录真实错误） |
| **开发版**（未打包） | `%APPDATA%\YTVDLT\…`（`mode=development`，沿用历史开发档案） |
| **旧版 NSIS 数据迁移（D-358 / D-362）** | 安装器 `customCheckAppRunning` 在确认旧程序退出后、`uninstallOldVersion` 之前运行 `build/migrate-user-data.ps1`：源目录取旧版注册表 `InstallLocation`（为空才回落 `$INSTDIR`；D-362：手动安装改目录时仍迁旧目录，避免旧卸载器 `RMDir /r $INSTDIR` 连带删掉旧数据），只复制白名单（`config/`、`auth/`、`thumbs/`、`logs/`、`runtime-state.json`、`runtime-hash-cache.json`、`updates/` 三个控制标记）→ 暂存目录逐文件 SHA-256 校验 → 合并进 `%APPDATA%\YTVDLT`（已存在同字节文件跳过、不同字节冲突中止）→ 最后原子写 `user-data-migration.json`（`scriptVersion` + 文件清单）。日志 `%APPDATA%\YTVDLT-migration.log`；冲突诊断 `%APPDATA%\YTVDLT.migration-conflict-<时间>\report.txt` + `source/` / `target/` 完整副本。`work/`（下载中间文件）、`auth-work/`、更新安装包本体不迁移；任务快照里的旧 `work/<taskId>` 路径由 `task-request-repair.ts` 在启动恢复时重定位 |
| 默认下载目录 | 视频 / 音频都在**系统「视频」库**下的 `YTVDLT`（`app.getPath('videos')` → `%USERVIDEOS%/YTVDLT`，音频在其 `Audio` 子目录；**运行时展开**，spawn 不经过 shell。`%USERVIDEOS%` 不是 Windows 环境变量，由主进程注入展开表） |
| 用户改过下载目录 | `paths.videoDir` / `paths.audioDir` 存**绝对路径**；未改过则存 token（`%USERVIDEOS%/…`），换机器仍跟用户目录走（D-98 / D-117） |
| **应用内部工作目录** | `<dataDir>/work/<taskId>/`：yt-dlp 产物清单、子进程 `cwd`、以及 `-P temp:` 指向的中间文件（`.part` / `.part-FragN.part` / `.ytdl`）。**按任务隔离**；清单读取并交接后才删除，成功后若目录为空则非递归 `rmdir`。**这就是续传的凭据，不要当成垃圾清理**（D-118）；记录被删除后由 `task-temp-cleanup.ts` 按四道守卫回收（D-291），回收接线有两条：手动删除（`TASK_ACTION remove`）与私有关窗/退出（`clearPrivateHistory` → `purgePrivateRecords` 的 `onRemoved` 回调，D-292） |
| **认证工作副本（A2 · D-343）** | `<dataDir>/auth-work/<leaseId>/cookies.txt`：每任务 / 每预检 operation 一份**独立**的明文 Cookie 工作副本（`--cookies` 是读写文件，共用会让并发任务互相覆盖）。与 `<dataDir>/work` **平级且完全独立**，不进用户下载目录、不进 `tasks.json`、不进日志、不接受 Renderer 指定的路径。任务终态 / 预检结算即释放；崩溃后由启动清扫兜底。**删除是直接 unlink，不进回收站**（D-341 的受控例外，回收站会延长明文凭据的可恢复时间），五道守卫见 `auth/cookie-task-lease.ts`。密文与元数据在 `<dataDir>/auth/vault/<profileId>.cookie.enc` 与 `<dataDir>/auth/profiles.json`（D-342） |
| **登录会话分区（A3 · D-346）** | Electron 用户数据目录下的 `Partitions/ytvdlt-auth-v1-<providerId>/`（`persist:` 前缀，由 Chromium 管理，**不在 `<dataDir>` 下**）：每个 Provider 一份，与主窗口 Session 彻底隔离；登录窗口不加载主应用 Preload Bridge。Cookie 由 Chromium 落盘（**是否加密未验证，本项目不作声明**）；退出登录 / 删除嵌入式账号时 `clearStorageData()` + `clearCache()` + `flushStore()` 清空。**不向 Renderer 暴露路径或内容**，凭据的权威副本仍是 `<dataDir>/auth/vault/` |
| **跨卷时的中间文件** | `<outputDir>/.ytvdlt-incomplete/<taskId>/`：当 `<dataDir>` 与输出目录不在同一卷（或卷无法判定）时使用。放在输出目录内部是为了保证收尾的 `shutil.move` 退化成 rename，而不是整份复制 |
| **无痕下载的产物** | `%LOCALAPPDATA%\YTVDLT\private`（`PRIVATE_OUTPUT_DIR`）：入口把它展开后写进请求的 `videoDir` / `audioDir`，所以 `-P`、产物封链根、历史跳过三者一致（D-229）。无痕任务**不写** `history.json`；关窗清这些任务自己的队列记录（D-232），并对每条**确实被移除**的记录经 `onRemoved` 回调走同一条守卫链回收其 `<private>/work/<taskId>` 临时目录（D-292） |
| 封面缓存 / 更新包 | `<dataDir>\thumbs\<sha1(url)>.<ext>`、同目录 `index.json`（D-103 持久索引：taskIds / bytes / lastUsedAt）、`<dataDir>\updates\YTVDLT-Setup-*.exe`（D-93 / D-96）；**更新包先落 `<asset>.<uuid>.download` 暂存、校验通过才发布**，同名旧包被移成 `.replaced-<ts>` 而不是覆盖（D-233） |
| **引擎覆盖层与有效运行时状态（D-366 / D-367）** | `<dataDir>\runtime-overrides\yt-dlp.exe`（应用内更新的落点：可写、NSIS 升级不丢）+ `<dataDir>\runtime-state.json`（`sha256 / sizeBytes / version / source / updatedAt`，**只有校验通过的换件才写**）。有效引擎 = 覆盖条目与覆盖文件实测一致 **且** 条目版本严格大于包内清单时用覆盖，否则回退随包 `<runtimeDir>\yt-dlp.exe`（fail closed）；覆盖文件的哈希同样进 `<dataDir>\runtime-hash-cache.json`。安装器迁移时旧 0.3.7 的 `resources\runtime\yt-dlp.exe` 经暂存 + 逐项复验复制进覆盖目录（state 可来自旧安装目录或当前 AppData，D-367） |
| **更新安装包外部暂存与等待器控制文件（D-355）** | 暂存副本 `<temp>\YTVDLT-update\<uuid>\<YTVDLT[ .-]Setup…\.exe>`：`install()` 校验原包后 `copyFile` 到此并复验（大小/PE/SHA-256/硬链接/realpath 在安装目录外）；失败只清理副本、原包不动。标记 `<dataDir>\updates\pending-staged-install.json`；成功升级后首次启动（运行版本==target 且暂存哈希仍符）删副本+空目录并写 `{}`。等待器控制文件 `<dataDir>\updates\installer-launch.<pid>.{ps1,ack,ack.go}`（ps1 必须 UTF-8 BOM；GO 缺失=未武装，不杀进程不启动）；日志 `<dataDir>\updates\installer-launch.log`（`launched:` / `launch failed:` / `not armed:` / `wait timeout:` / D-356 起另有 `probe failed:` = 查询失败不可确认、`kill skipped:` = PID 已非本安装实例而不终止）。原 `updates` 内的包仍由 `pending-update-cleanup.json` + sweep 管 |
| **启动哈希缓存** | `<dataDir>\runtime-hash-cache.json`（D-176：按 (规范化路径, size, mtimeMs) 缓存随包运行时哈希，任一变化只重算该文件；缓存缺失/损坏/非法条目一律全量重算 fail-closed，校验永不跳过） |
| **损坏快照备份** | 与 `tasks.json` 同目录的 `tasks.corrupt-<UTC 时间戳>[-N].json`（只读安装时随 `configDir` 一起回落到 `%APPDATA%\YTVDLT\config\`）：`TaskStore.load()` 在 JSON 损坏或坏记录隔离**之前**写入的字节级原文副本；备份失败 / 读取错误时 `save()` 一律拒绝，原 `tasks.json` 不被覆盖（D-159）。启动恢复报告里的 `load.status` 是判断依据 |

`config/config.json` 按域组织：`general / format / subtitle / paths / network / advanced`；
`config/tasks.json` 是队列快照。

---

## 7. 改动流程与文档分工

```
1. grep 定位实现（别猜文件名）
2. 改代码，保持 §2 的分层
3. pnpm typecheck            → 看输出，要求全 successful
4. npm test                  → 看输出，要求 0 failed（覆盖率门限由脚本管）
5. node scripts/run-e2e.mjs  → 看输出，要求全绿 + 反例全 PASS
   改了 UI：先跑一次确认只有预期 case 失败且 dom=true；
   再逐 case `node scripts/run-e2e.mjs --case=<id> --update-baselines`；
   最后全量复验。不要全量 --update-baselines，不要改断言。
6. 动了 UI → node scripts/build-desktop.mjs，再按 §0 铁律 9 打包
            打包后立刻还原被改写的 package.json（见 §9 坑 2）
7. 打包产物真机验证：--remote-debugging-port=9222 启动，用 reports/l3-probe/ 下的驱动
8. docs/DECISIONS.md 追加 D-xx；发版另在 CHANGELOG.md 加一行，**并在 `docs/BUILD-HISTORY.md` 补 `## <version>` 段**——`check-release`（`verify:quick` 第 7 段）的 `build-history` 项会拦；按设计这一段是**安装包产出之后**才写的，所以打包前跑全量 `check-release` 必然红，CI 的 `verify:quick` 则要求它已经存在（0.3.5 实测：漏了这一段，PR 的 CI 就红在第 6 步）。**新增测试文件必须在 `scripts/acceptance.mjs` 补语义相关的真断言（A-Dxxx）并登记 `M3_TEST_FILE_MAP`**——漏登记会让 `M5-GATE-file-coverage` 变红，且过期验收报告会掩盖缺口（D-188 教训）
9. 回复末尾输出「修改文件清单」（§0 格式）
```

**⑤b 推 PR 之前：补跑「只有 CI 才有」的三项**（本地 `verify:quick` 的基准与输入和 runner 不同，跑不出来；原理见 §9 坑 56/57）

```bash
# 1) 用 PR 的 base 提交当基准（不传 = 拿 HEAD 比自己，永远 PASS）
FROZEN_BASE=$(git merge-base origin/main HEAD) node scripts/frozen-gate.mjs
#     PowerShell: $env:FROZEN_BASE=(git merge-base origin/main HEAD); node scripts/frozen-gate.mjs
# 2) 当场那份二进制与提交内清单是否互证（滚动资产会漂移，见坑 55）
node scripts/check-runtime.mjs
# 3) 覆盖率棘轮按组算，新增文件会把百分比拉下来；必须在 npm test 之后跑
node scripts/check-coverage-ratchet.mjs
```

三项里任何一项红，PR 上**一定**红。**不要**通过放宽门禁、下调基线或删用例过关——那是把问题从 CI 挪进产品。

| 改了什么 | 至少重跑 |
|---|---|
| `packages/ui/**` | UI 单测（`tests/unit/ui-*.test.ts`，import 路线见坑 36）随 `npm test` 全量 + `build-desktop` + `run-e2e` + 打包后真机点一遍 |
| `packages/core/**` | `typecheck` + `npm test` |
| `packages/engine-ytdlp/**` | `typecheck` + `npm test` + `scripts/l3-smoke.mjs`（真下载） |
| `apps/desktop/src/main/**` | `typecheck` + `npm test` + 打包后真机走一遍 |
| `electron-builder.yml` / 图标 | 重新打包 + 检查 asar、图标、真机启动 |
| 只改 `docs/**` | `node scripts/handoff-check.mjs` 对账 |

**文档分工（写错地方就是制造下一个屎山）**

| 内容 | 唯一去处 |
|---|---|
| 版本、日期、交付状态、某版改了什么 | `CHANGELOG.md` |
| 现象／根因／决策／验证／未覆盖 | `DECISIONS.md`（append-only） |
| 构建产物考据、为什么淘汰某版 | `BUILD-HISTORY.md` |
| 对业主的交付口径、验收结论、已知缺陷 | `DELIVERY-REPORT.md` |
| 打包步骤与环境、打包相关的坑 | `BUILD.md` |
| **路径、规则、契约、分诊顺序** | **本手册** |

### 版本编号规则（十进制进位，业主 2026-11-08 定）

版本号三段 `0.<minor>.<patch>`，**每段是一位十进制数，满 9 向前进位**：

```
0.1.8 → 0.1.9 → 0.2.0 → 0.2.1 → … → 0.2.9 → 0.3.0 → … → 0.9.9 → 1.0.0
```

- **禁止在任一段写两位数**：`0.1.9` 的下一版是 `0.2.0`，绝不写 `0.1.10`。
- 发版前同时改根 `package.json` 与 `apps/desktop/package.json`（两处必须一致）；
  打包后按本节上方步骤 6 还原成发版基准。
- 号必须单调递增且能被 `electron-updater` 按 semver 认成新版本，**不回退、不重号**。
- **当前发到哪一版、下一版取什么号，看 `CHANGELOG.md` 的版本表末行与「版本编号规则与历史例外」一节。**
  本手册不写当前版本号——那是会过期的状态，不属于这里。

收尾一律跑 `node scripts/handoff-check.mjs`；输出不齐说明有文档没跟上。

### 7.1 CI 强制门禁（GitHub 端已生效；本地 workflow 替代不了）

**状态（2026-11-13 实测，非计划）**：`main` 的分支保护**已开启并真实拦截**。直推 `main` 得到：

```
remote: error: GH013: Repository rule violations found for refs/heads/main.
remote: - Changes must be made through a pull request.
remote: - Required status check "typecheck · tests · gates (windows-latest)" is expected.
```

即两条硬约束：① 一切改动必须走 PR；② 必须等名为
`typecheck · tests · gates (windows-latest)` 的检查通过才能合并。
**这是业主定下的长期策略**（项目已进入对外维护阶段），不是待办事项，
不要提议关闭它，也不要因为「只是改文档」就想直推。

**日常流程（唯一正确姿势）· 固定长期分支 `dev`**

> **2026-11-14 业主定规**：不再为每一轮修复新建 `fix/d-xxx-yyy` 之类带编号的分支
> （「每次提交都创建新分支，这样很乱的」）。**后续所有本地提交与上传一律走同一个分支
> `dev`**，本轮更新了什么写在 commit message / `DECISIONS.md` 里，不靠分支名表达。
> 该约定属流程 / 结构知识，权威出处就是本节，**不另立 D-编号**（`DECISIONS.md` 只记代码行为决策）。

1. **开工先同步**：`git fetch --prune`，在干净工作树上把 `dev` 追到最新
   `origin/main`（`git merge --ff-only origin/main`）。PR 合并后 `main` 会前进、
   `dev` 会落后，不同步就提交会产生分叉。
2. 切到 `dev`（`git checkout dev`），把改动**提交在 `dev` 上**；
3. 业主说「推送」时 → `git push -u origin dev`（一条命令，不新建分支）；
4. 把 GitHub 回显的 `https://github.com/<owner>/YTVDLT/pull/new/dev` **只报告给业主**；
   **PR 由业主自己创建**，AI 不代开、不代合并、不改远端设置；
5. 等 `ci` job 绿 → Merge（这一步由业主点击，AI 不代点）。

`dev` 于 2026-11-14 基于 `4a77e22` 创建并推送，与 `main` 同点；它是长期分支，
**不要在 PR 合并后删除**。历史分支（`audit/d-162-171`、`fix/d-173-188`、
`fix/d-190-194`、`fix/d-195-196`）按业主决定全部保留，作为各轮改动的远端溯源点。

**为什么不能直推**：`.github/workflows/ci.yml` 在 `push main` 与所有 PR 上跑
（`windows-latest`；`pnpm typecheck` → `npm test`（四维 ≥70）→ 安全套件定向步骤（D-203…D-207
的新测试显式列入；守卫：符号链接权限跳过零容忍、UNC 管理员共享跳过显式 allowlist——D-208）→ `check-layering` →
`frozen-gate`），但 workflow 文件**不能强制自己必须过**——强制力完全来自仓库设置。
所有 `uses:` 引用已钉 commit SHA（D-185，行尾 `# v<版本>` 注释供人工核对，含 desktop-pack.yml 的 upload-artifact）；升级 action 版本时按「GitHub API tag→commit 与 SHA→commit 双向回环」验证后改 SHA，绝不猜。
`handoff-check.mjs` 不检查这一项，所以「本地全绿」不等于「可以合并」。

**规则现状**（原是 D-161 交付的 6 步清单，现已在网页端落地；复核方式=Settings → Rules）：

| 项 | 值 |
|---|---|
| Target branches | `main` |
| Require a pull request | 开 —— 直推被拒（已实测） |
| Required status checks | 开 —— `typecheck · tests · gates (windows-latest)`（以实际条目为准） |
| Require branches up to date | 开 —— 避免「过了 CI 的旧分支」盖掉新 `main` |
| Block force pushes / Restrict deletions | 开 |
| Include administrators | 开 —— 管理员也不能绕过 |

**验收判据**：开一个测试 PR 故意让某一步失败 → Merge 被禁用并提示 required check 未通过；
修好后门禁自动解除。CI 红了按日志定位，不得为变绿改测试结论（铁律 6 / 8）。

> 本环境只维护本地工作树：**未经业主明确指令不 commit、不 push、不改远端设置**。
> 业主说「推送」时，按上面的 **`dev` 固定分支**流程执行，并在交付里给出分支名、
> 提交号与 PR 入口（只报告链接，不代开 PR）。
> **不要删除任何分支**：历史分支是各轮改动的远端溯源点，`dev` 是长期工作分支；
> 需要清理时一律由业主决定（2026-11-14 业主已决定全部保留）。

---

## 8. 脚本一览

| 脚本 | 用途 |
|---|---|
| `scripts/build-desktop.mjs` | esbuild 打包主进程 + preload，拷贝 `packages/ui/src` 到 `apps/desktop/dist`。**改前端后必须先跑** |
| `scripts/make-icon.mjs` | 生成四档 `icon.ico`；改图标后必须重跑并重新打包 |
| `scripts/run-tests.mjs` | vitest 封装（`all --coverage` / `unit` / `contract` / `integration`） |
| `scripts/run-e2e.mjs` | PNG + DOM 基线对比，含反例；`--case=<id>` / `--update-baselines`。D-105：浏览器路径由 `lib/find-browser.mjs` 自动发现，版本门槛可用 `YTVDLT_E2E_EXPECT_VERSION` / `YTVDLT_E2E_ALLOW_VERSION_MISMATCH` 配置 |
| `scripts/lib/find-browser.mjs` | E2E 浏览器自动发现：env 覆盖 → `PLAYWRIGHT_BROWSERS_PATH` / ms-playwright 缓存 → 系统 Chrome → PATH；缺失时输出安装指引 |
| `scripts/handoff-check.mjs` | 把文档数字与仓库现状对账 |
| `scripts/pack-desktop.mjs` | **唯一打包入口**（D-365 / D-367）：`node scripts/pack-desktop.mjs [--output=dist-<ver>] [--win=nsis]`；串行跑 fetch(`--latest --require-latest`) → `--finalize` → `check-runtime` → `verify-pack-runtime` → `build-desktop` → `electron-builder`，任一步非零即停；`desktop-pack.yml` 也只调它 |
| `scripts/verify-pack-runtime.mjs` | 独立校验 `resources/runtime-lock.json` 与 `runtime-manifest.json` 的 yt-dlp 记录（`packLockIssues`；D-367 起另拒 `version !== tag` 与非 `latest` 来源），任一 issue 即 exit 1 |
| `scripts/fetch-runtime.mjs` | 取随包运行时（yt-dlp / node / ffmpeg）：`--only=` / `--latest` / `--require-latest`（**必须配 `--latest`，且这道组合守卫在 `--finalize` / `--verify-only` 提前返回之前**，D-367）/ `--finalize`（只从 `resources/runtime-lock.json` 生成 manifest）/ `--verify-only`。正式打包一律经 `pack-desktop.mjs`，不手工逐步跑 |
| `scripts/update-public-suffix.mjs` | 重新生成 `packages/core/src/net/public-suffix.json`（公共后缀快照，D-349）：`node scripts/update-public-suffix.mjs` 抓上游并重写（**要联网**）；`--check` 只验形状、400 天新鲜度与每个非 ASCII 规则都有对应 punycode 变体（缺则失败），**不联网**（CI 不依赖漂移的上游）。D-364：生成时对 `suffixes / wildcards / exceptions` 中每条非 ASCII 规则用 `domainToASCII` 追加一份 `xn--` punycode 变体（Unicode 原形保留），防止 ASCII/punycode Cookie 域绕过公共后缀地板；数据是 MPL-2.0，来源与许可见 `docs/THIRD_PARTY_NOTICES.md` §2 |
| `scripts/acceptance.mjs` | 里程碑验收，产出 `reports/acceptance-report-m*.json` |
| `scripts/l3-smoke.mjs` | 打包应用在线烟测（CDP 驱动真实 IPC） |
| `vitest.online.config.ts` / `npm run test:online` | **真实国际网**在线审计（D-132）：真播放列表探测 + 批量下载、真字幕内嵌。默认 `vitest.config.ts` 已排除 `tests/integration/online/**`，不显式运行不会联网；产物只落 `reports/l2-tmp/` |
| `scripts/check-layering.mjs` | 分层依赖检查（core 不许 import `node:*`） |
| `scripts/frozen-gate.mjs` | 冻结门控（`request.ts` 逐字节、`package.json` 白名单、lockfile 无依赖消失）。**推 PR 前用 `FROZEN_BASE=<PR base>` 跑**，否则基准退化成 `HEAD`，只能抓未提交改动（坑 56）。`version` 自 D-325 起只要求「纯 semver 且严格大于基准」，删除仍违规 |
| `scripts/check-runtime.mjs` | 当场那份随包二进制 vs 提交内 `runtime-manifest.json` 逐文件 SHA-256 + 尺寸；CI 每 job 都跑，滚动资产（ffmpeg）上游重传即红（坑 55 / 58） |
| `scripts/check-coverage-ratchet.mjs` | 覆盖率棘轮：**按组**（core / ui / engine…）比基线，单组最大跌幅 0.5pp，且不许出现 0% 新文件。新增源文件会拉低百分比，必须在 `npm test` 之后跑（坑 56） |
| `scripts/local-gate.mjs` | P1 本地门禁编排：`--quick` / `--full` 串行跑 typecheck / build-desktop / 各门禁 / 全量测试 / 集成 / e2e，fail-fast，写 `reports/local-gate.json`；npm scripts `verify:quick` / `verify:full`（缺无头浏览器时 e2e 记 SKIP，不假装通过；D-296） |
| `scripts/verify-artifact.mjs` | 单个媒体文件的产物校验 |
| `reports/l3-probe/ui-drive.mjs` | 真机 UI 驱动（需 9222 端口） |
| `reports/l3-probe/auth-site-probe.cjs` | 三站登录入口的隔离会话探针（D-348）：每站一个 `persist:` 分区、`userData` 指向临时目录，只观测 `will-navigate` / `will-redirect` / `will-frame-navigate` 与分区内 Cookie 域，**不输入任何凭据**。用于核对注册表的 `allowedNavigationOrigins` 是否覆盖真实导航。跑之前必须清掉 `ELECTRON_RUN_AS_NODE`（见 §9 坑 6）。本目录被 `.gitignore` 忽略，与 `ui-drive.mjs` 同约定 |

---

## 9. 稳定坑（原理，不随版本变）

1. **先 `build-desktop.mjs` 再 `electron-builder`**：后者只是把 `apps/desktop/dist` 塞进 asar，顺序反了包里就是旧前端。
2. **electron-builder 会就地改写根 `package.json`**（丢 `scripts` / `devDependencies`、写 `main`）：打包后必须还原；带 `publish` 块时靠 `extraMetadata.main` 钉住入口。
3. **用户路径里的 `%VAR%` 必须运行时展开**：spawn 不经过 shell，否则生成字面量目录并导致产物为空。
4. **验证要用真实输入事件**（`Input.dispatchMouseEvent` / `Input.insertText`），不要用 `dispatchEvent(new Event(...))`——合成事件会稳定地骗过测试。
5. **打包可能被本机 safe-delete 守卫超时打断**：Setup 已产出而其它 target 缺失、`exit=1` 时，原样重跑同一条命令即可；**不要 rm -rf**。
6. **真机 CDP 启动报 `bad option: --remote-debugging-port=...`**：会话继承了 `ELECTRON_RUN_AS_NODE=1`，Electron 被当成 Node。启动前用 `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS -u NODE_EXTRA_CA_CERTS ./YTVDLT.exe --remote-debugging-port=9222`。
7. **任何子进程 spawn 都要带可写 `cwd` 与 `TEMP/TMP/TMPDIR`**：装到只读目录时，缺了它们 yt-dlp 的临时文件会落到安装目录。不要自己拼 `env: { PATH }`。
8. **改 UI 后截图基线必然变**，这是预期；处理方式见 §7，不是「测试坏了」。
9. **桌面图标是 shell 缓存问题，先证明打包没坏**：把 `build/icon.ico` 里 256 档的 DIB 载荷（跳过 40 字节头）在 `dist-<ver>/win-unpacked/YTVDLT.exe` 里搜一遍，命中就说明 `win.icon` 已生效，别再改打包配置；接着看 `build/installer.nsh`（`SHChangeNotify` 刷缓存）是否被执行，最后才是 `ie4uinit.exe -show` 或删快捷方式重装。
10. **设置页的滚动发生在内层 `.settings-scroll`**：目录要跟着高亮，就必须用内层 `scrollTop` 而不是文档滚动；并且**底部要留出 `max(140px, 60vh)` 的空白**，否则最后两个分区永远滚不到探针线，点「关于」会停在高亮「下载位置」的位置（D-99）。首帧 rect 不可信，`load` + `ResizeObserver` 各复测一次。
11. **yt-dlp 不会覆盖同名文件**：第二次下载只会打印 `has already been downloaded` 并退出 0，应用随后拿到的是**旧文件**。要让用户「再存一份」，必须在 spawn 之前把 ` (n)` 插进 `-o` 模板（`task-queue/copy-suffix.ts::withCopySuffix`，P8 D-306 前为 TaskQueue 私有方法），而不是事后改历史（D-101）。同理：这种情况**不能判 Error**，文件在盘上、校验也过了。子目录模板（含 `/` 或 `\`，D-274 起两者都触发）已支持（D-273）：有界递归扫描（深度 3 / 成功目录数 200——只对 readdir 成功的目录计次，文件 ENOTDIR 尝试不占预算，超限发 `copySuffix.scanTruncated` WARNING）让子目录里的旧副本也参与 ` (n)` 判定。

12. **更新器缓存复用不等于「已校验」**（D-104，**D-219 收紧**）：大小 + `MZ` 只能证明文件像 exe，证明不了它是当初验证过的那份。复用与安装前都必须用 `CorePorts.hash.sha256File()` 重算；**发布 `digest` 是唯一信任基准——无 digest 的资产拒绝自动安装、缓存一律不复用（重下），sidecar 只是诊断记录，自算哈希不是信任根**。可疑文件只改名隔离，不永久删除。
13. **截图基线的载体是 `chrome-headless-shell`**（D-105）：完整 Chrome 与 headless shell 的滚动条 / 字体光栅化不同，自动发现时 headless-shell 构建必须优先命中，否则会出现「版本字符串相同但像素全变」。版本门槛默认严格；换机器先用 env 指路，找不到浏览器要给安装命令而不是 ENOENT。

14. **不要改 `styles/ytvdlt.css` 的固定 1280×800**：M3 冻结基线靠它。主窗口页面的响应式全部在 `styles/layout.css`，用 `--ui-step`（1280×800 时恒为 0）与高特异性选择器覆盖各页内联 `<style>`；改变量上限不会动冻结基线，改 `ytvdlt.css` 会一次毁掉 16 张。
15. **全屏只有主进程一个真相**：渲染层按钮发 `WINDOW_FULLSCREEN`，菜单 F11 走同一个 `applyFullscreen()`；只有静态预览（无 preload bridge）才退化到 HTML Fullscreen API。任何「两套状态并存」的写法都会复现「退出全屏按钮点了没反应」。

16. **外置下载器（`--downloader aria2c`）会整条吃掉进度链**：yt-dlp 的 `--progress-template` 取自它自己的下载循环，交给 aria2c 后 `progress.*` 字段大批为 `NA`，实测同一条 17.6 MB 视频 aria2c 输出 **0 行**、原生 **6 行**；14 分钟 1080p HLS 还慢 3.7 倍。任何「加速/多线程」开关上线前，必须先证明进度仍然可用，否则用户看到的是「转圈很久 → 突然完成」。

17. **`--restrict-filenames` 不是「清理非法字符」**：它的语义是只保留 ASCII，CJK 会被直接删空（中文标题实测变成 `_ [_].mp4`）。Windows 非法字符交给 yt-dlp 默认行为即可（`?`→`？`、`|`→`｜`，是替换不是删除）。这个标志只能作为用户显式选择，绝不能从模板内容推导。

18. **GitHub Release 的资产名会被静默改写**：上传时名字里的空格一律转成点（`YTVDLT Setup 0.2.5.exe` → `YTVDLT.Setup.0.2.5.exe`），你本地文件名不变，线上变了。因此 `latest.yml` 的 `url` / `path` 必须是点号版本，否则清单指向一个不存在的文件名（404），任何按清单取包的客户端都会失败。**D-313 起本地构建名本身就是点号**（`electron-builder.yml` 的 `nsis.artifactName`），清单与资产名天然一致、不再需要手工改写；`desktop-pack` 工作流在打包后用 `check-release --only latest-yml` 复核这一条。这条只影响 `latest.yml` 的消费者（`electron-updater`），应用本体走 `releases/latest` + `browser_download_url`，不受影响（D-113）。

19. **小文件资产的 `/releases/download/` 直链可能 504，而同一版的大资产正常**：0.2.5 的 `latest.yml` 直链连续 504（重传一次仍 504），同一版的 `.exe` / `.blockmap` 都是 302，0.2.4 的同名文件也正常。判断方法：改用 API 资产端点 `GET /releases/assets/<id>`（带 `Accept: application/octet-stream`）能正常取到内容，说明文件本身没问题、是 GitHub 侧的网关/CDN 问题。本产品不消费 `latest.yml`，故不阻塞交付；**若将来真的启用 `electron-updater`，发布后必须实测这条直链**。

20. **`_MEI<pid>` 跟随 `TEMP`，不跟随 `-P`**：yt-dlp 是 PyInstaller onefile，每次启动把约 29 MB / 142 个文件解包到 `%TEMP%\_MEI<pid>`，**正常退出会自己删**，被 `taskkill` 打断则残留。它曾经出现在用户的视频目录里（D-89 把子进程 TEMP 钉在输出目录），这就是"下载目录里为什么有一堆 `_MEI`"的答案。结论：**cwd 可以钉，TEMP 不要钉**；`-P temp:` 只影响 `.part` / `.ytdl`。别按名字去删 `_MEI*`——判断不了哪个属于正在跑的进程。

21. **`child.kill()` 杀不掉 yt-dlp**：onefile 的 bootloader 会再起一个子进程，`child.kill()` 只终结父进程，下载继续跑（实测：kill 后仍完整下载完，`.part` 都没出现）。取消必须走 `taskkill /PID <pid> /T /F`（`adapters/process-streaming.ts` 已实现）。写任何"中断"测试时同理，否则测的是假中断。

22. **`shell.trashItem` 对不存在的文件抛 `ENOENT`，那不是删除失败**（D-120）：把它计入「部分失败」会让任务历史永远删不掉。清理必须幂等——先 `stat` 判存在，存在才回收；`ENOENT`/`ENOTDIR` 视为已完成；`EACCES`/`EPERM`/`EBUSY`/`EIO`/卷不可用才保留记录并回报真实原因。`stat` 到 `trashItem` 之间文件仍可能被外部删掉，catch 里要按 errno 再兜一次，别吞掉所有异常。同理：队列里的 `Completed` 说的是「当初下载成功」，不是「文件现在还在」，两者别互相覆盖。

23. **元数据子进程的 stdout 必须有上限，且上限要按字节而不是字符算**（D-133）：`probe` / `probePlaylist` 的 JSON 用无上限的 `stdout += chunk` 累积，一个病态播放列表或持续流式返回的站点能把主进程撑到卡死。两个容易踩的点：① **用 `text.length` 设限会低估最多 3 倍**——CJK 标题一个字形占 3 个 UTF-8 字节却只有 1–2 个 JS 字符，中文用户最容易先撞上；计数一律按字节。**实现细节别写错**：适配层（真正执行上限的地方，`output-limiter.ts::createBoundedOutput`）拿的是原始 `Buffer`，累加的是分片实例属性 `chunk.byteLength`，**仓库里没有 `Buffer.byteLength(...)` 这行代码**——那只是 `tests/unit/probe-output-limit.test.ts` 用来对账的对照基准；引擎侧另有一个对**已解码字符串**估算的 `utf8ByteLength()`（`yt-dlp-engine.ts`，仅供日志记 `receivedBytes`，**不参与上限判定**）。照文档 grep `Buffer.byteLength` 会一无所获，别被坑。② **超限不能按「网络类错误」报**，否则用户拿到的是误导性的 `UNKNOWN`/`NETWORK_TIMEOUT`；适配器在 stderr 追加一个**不含任何关键词表触发词**的标记，引擎识别后按「输出超限」解释，并把 `exitCode` 置 `null`。**截断的 JSON 绝不能拿去解析**——截断的播放列表会静默长成「列表就是短」，比探测失败更危险。上限只在有界元数据任务上开，正常下载一字节都不杀；但 D-144 起 `spawnStreaming` 的**诊断副本**也是按字节算的 1 MiB 尾缓冲（截断标记 `STREAM_TAIL_TRUNCATED_MARKER` 在最前、末行必完整）——依赖「下载 stderr 是全量历史」的代码从此拿不到全量，现无此类消费方。

24. **`generic`（GenericIE）会认领一切 http(s) URL，「无提取器」与「无媒体」在引擎措辞里是同一句话**（D-134）：随包引擎对 `/nomedia.html`、无 `src` 的 `/video-nosrc.html` 都先打 `[generic] Extracting URL` + `Looking for embeds`，再以 `ERROR: Unsupported URL: ...` 收尾且真实下载写零文件（`[debug] Loaded 1747 extractors`）。所以这句**必须读成「提取器认领了但页面无媒体」= NO_MEDIA（放行）**，读成「站点不支持」会拦掉普通「此页面无视频」的下载，正是「网站支持 ≠ 视频可用」的混淆。真正 UNSUPPORTED 的只有引擎**连路由都拒绝**的情形（`'wat' is not a valid URL`、`Unsupported url scheme: "mailto"`、`file:// URLs are disabled`），这类在 http(s) 输入上几乎不可达。判定顺序上 `unsupported url scheme` **必须先于** `unsupported url` 检查，否则路由级结论会被子串误吞。门禁的不对称性决定默认值：**误拦用户无法绕过且无补救，误放只是让下载按引擎自己更准确的错误失败 → 一律 fail open**，预检自身抛异常也算「未检查」放行。
25. **`--extractor-descriptions` 的输出不是 UTF-8**（D-134）：实测同一二进制上它是 Windows ANSI 代码页（`BaiduVideo: 百度视频` 到达时是 `B0 D9 B6 C8 CA D3 C6 B5` = cp936），按 UTF-8 解码必成 mojibake，按 cp936 解又在非中文 Windows 上出错。名单只用 `--list-extractors`（纯 ASCII，实测 1755 行 / 23,500 B）；`(CURRENTLY BROKEN)` 是引擎自己的判断，**逐字保留、不重新推导也不隐藏**，且标记**具有粘性**（同名两行无论顺序都保留坏标记，结果不依赖行序）。

26. **`redirect: 'follow'` 会让「初始 URL 校验」整个失效**（D-137）：`fetch` 自己决定最终地址，所以校验过 `https://github.com/…` 之后，一个 302 仍能把它带到任意主机或 http 明文，而应用层只看得到结果。所有出站请求一律走 `adapters/http-policy.ts::fetchFollowingRedirects`（`redirect:'manual'` + 逐跳 `allow` + 跳数上限 + 环检测），**同一个 AbortSignal 覆盖整条链**。同理，`HttpPort.getBytes()` 曾用 `arrayBuffer()` 读完整 body 才比大小，且计时器在拿到响应头就被 `clearTimeout`——无 `Content-Length` 的大流和慢流各能独立把主进程拖垮；现在按字节流累计、`maxBytes` 立即取消、单一 deadline 覆盖到最后一片。**URL 字面量检查 ≠ 已防 SSRF**——检查发生在解析之前，看不见解析后的 IP；D-143 的修复不是再加一层 hostname 判断，而是把传输层换成 `node:http(s)`：每跳解析全部地址 → 逐个过 `allowResolvedAddress`（私网 fail-closed）→ 用 `lookup` 选项把 socket 钉在已验证地址上（消灭「检查后、连接前」的换 IP 窗口）。残余局限（resolver 被控持的解析投毒、无地址钩子的 `allowAnyHttpUrl`）见 D-143「未覆盖」。
27. **「发出 kill」不等于「进程已退出」**（D-137）：`taskkill /T` 是外部进程、可能失败；超时/超限若在 kill 发出的瞬间就 resolve，调用方拿到的是「我认为它停了」而不是「我看到它停了」。`node-ports.spawn()` 现在有界等待 `killTree()` 的布尔结果，只有 `close`/`error` 事件才是退出证据；两者都没有时 stderr 追加中性的 `TERMINATION_UNCONFIRMED_MARKER`，且 `exitCode` 对**超时与超限**一律置 `null`（否则 `taskkill` 的退出码 1 会伪装成一次正常运行）。

28. **`file:` 的 `origin` 恒为 `'null'`，不能用来区分「应用页面」与「任意本地文件」**（D-138）：`new URL('file:///C:/x/evil.html').origin` 和 `new URL('file:///app/pages/queue/index.html').origin` 都是字符串 `'null'`。可信页面必须走**规范化路径白名单**：`decodeURIComponent` → 按 `/` 分段 → 消 `..` → 反斜杠归一 → **按段**比较前缀（`pages-other` 不能命中 `pages`）→ 末段限 `.html`/`.htm`。注意 WHATWG URL **不解码** `%2e%2e`，`pathname` 会原样保留，只靠 URL 解析挡不住编码穿越。同一族的地址坑：`new URL('https://[::ffff:127.0.0.1]/')` 的 hostname 是 `[::ffff:7f00:1]`，任何「点分字符串前缀」匹配都永不命中；IPv6 必须先展开成 8 组再判 `fc00::/7` / `fe80::/10` / `::ffff:0:0/96`（取末 32 位复用 IPv4 段判断），并且**先判断是不是 IP 字面量**——否则 `fc`/`fd` 开头的公开域名会被误拒。

29. **「通道 / handler / 单测都在，功能却不存在」时先查前端调用方**（D-139）：IPC 通道、payload 白名单、handler、甚至单测全绿，不代表有界面能触发它。`grep -rn "CHANNEL_NAME" packages/ui/src` 为 0 命中，就是前后端断裂——本项目已出现两次（`URL_SUPPORT_CHECK`、`TEMPLATE_*`）。接线时三张表必须同时改：`shared/src/ipc.ts` 的通道值、`preload/bridge.ts` 的全量放行（它取 `Object.values(IPC_CHANNELS)`，通常无需改）、以及 `ui/src/ipc-bridge.js` 的 `ALLOWED_COMMANDS` + `CHANNEL_STRINGS`；漏掉最后一张表的表现是点击静默无反应（`command-not-allowed`）。
30. **动态创建的弹窗不改静态截图基线**（D-139）：需要在页面加确认框又不想动冻结基线时，用 `doc.createElement` 挂到 `body` 上、用完移除，而不是写进 `index.html`。静态用例没有 bridge、不会触发该分支，PNG/DOM 基线保持不变。反过来说，**静态 HTML 里新增可见元素一定会改基线**，必须按 §7 的按 case 重建流程做。

31. **「无报告的遗留物」先甄别再续写**（T5 / T6 两次实测）：被取消或限额杀死的 Agent 可能留下编译不过的骨架（`dropUtf8Prefix` 无定义），也可能留下「新测试全过、覆盖面未审计」的半成品（T5 的 30/30 掩盖了 7 项既有测试回归与 M5 `file-coverage` 红门）。接手顺序固定：`git diff` 逐文件对照任务书 → 全包 typecheck → 定向测试 → 全量测试 → 只补缺口，已实现且测过的绝不重写。
32. **动态 DOM 的节点移除不能假设 `parentNode` 存在**（D-156 实测）：测试沙箱的节点暴露 `parent` 而非 `parentNode`，`!== null` 挡不住 `undefined`，一次 `removeChild` 的未处理 rejection 会连带击穿**无关**的测试文件。照 D-139 Star 弹窗的三连守卫写：`parent !== null && parent !== undefined && typeof parent.removeChild === 'function'`；创建前先确认 `<body>` 可挂。静态预览没有真实 body，动态能力在那里就该不可见。

33. **「本机全绿」不等于「CI 全绿」**（D-157 实测）：干净 runner 缺三类本机才有的东西——被 `*.log` 误伤的测试 fixture（本机有、仓库没有）、按架构 §2.7 不入库的随包 `node.exe` / `yt-dlp.exe`、以及 Windows 检出的 CRLF（仓库 blob 是 LF，按 LF 分隔标记切分的许可测试会假失败）。修 CI 只补环境：把 fixture 入库、测试前用 `fetch-runtime --only=ytdlp/node` 取回二进制、在测试**输入边界**归一化行尾；**不许改断言、不许跳过用例、不许下调覆盖率门限**。补充（D-158）：Windows 把带 `#!/usr/bin/env node` 的 `.mjs` 检出成 CRLF 时，Vitest 收集期会报 `SyntaxError: Invalid or unexpected token` 且错误指向测试文件的 `import` 行；用 `.gitattributes` 的 `*.mjs text eol=lf` 钉住行尾即可，不要改测试。补充（D-181）：git for Windows 把 `.git/objects` 松散对象写成只读，本机 Node（Electron 运行时）的 `rmSync` 不清只读位——凡在 `finally` 里清理「git init 过的临时仓」的测试，必须先清只读再删且包 try/catch（`frozen-gate.test.ts::rmScratch`），否则断言全过也会整轮红；清理失败绝不外抛、绝不掩盖断言结论。

34. **静态页的 CSP 必须放行 `connect-src file:`**（D-170 实测）：`packages/ui/src/fixtures/probe-fixture.js` 用**同步 XHR** 读同目录的 fixture JSON，这是 8 个页面唯一的数据来源。把 CSP 写成 `connect-src 'none'`（「页面不联网」的直觉写法）会让页面自己的数据源失效：`XMLHttpRequest` 抛异常 → 脚本停住 → DOM 停在初始态，视觉上不白屏，**只有 `--dump-dom` 快照能看出来**。正确写法是 `connect-src 'self' file: data:`：`file:` 给页面自己，`http(s)` 仍然被拦（这才是安全目标）。排查手法：截图基线像素没变但 DOM 快照整片退化成初始态 → 先怀疑 CSP 掐了脚本，别先去查渲染。
35. **快照里绝不能出现媒体 URL，且写盘不能靠「每次都写」**（D-163 实测）：`MediaInfo.formats[].url` / `subtitles[].url` 是带 `sig`/`expire` 的签名 CDN 链接，任何业务代码都不读它们（格式化选择器只读 id/尺寸/码率，字幕规划只读 lang/ext，渲染层 DTO 已剥 url），所以落盘前必须过 `stripCredentialUrls()`。配套的指纹短路有个**必须记住的初值细节**：空队列的指纹是空串，`lastPersistedFingerprint` 必须以 `null` 起手，写成 `''` 会让 `restoreTasks()` 的第一次写回被当成「无变化」而跳过——D-159 的「损坏快照先备份再覆盖」当场失效，测试会红在 `task-store.test.ts` 的 D-159 用例上。例外注记（D-179）：`mediaInfo.thumbnail` **刻意保留**——它是启动时封面重取的唯一凭据（`ensureCover` → `ThumbnailCache.ensure`，缓存键 `sha1(url)`，taskId→封面的内存映射只在 ensure 时回填），剥离它会让重启后恢复任务的封面永久丢失；该 URL 只授予预览图、永不出主进程，签名残留风险记录在 `snapshot-media.ts` 头注释。
36. **UI 脚本要覆盖率就必须走 import 路线，runInNewContext 沙箱对 v8 完全不可见**（D-187）：packages/ui 是无 ES 导入的经典脚本（IIFE 接收 window、把 `YTVDLT*` 测试面挂上去），旧式 `runInNewContext` 测试在 VM 沙箱里执行，覆盖率 provider 一个字节都看不到（实测整个 UI 只贡献 63 条语句）。UI 单测统一用 `tests/unit/helpers/ui-harness.ts`：`installUiGlobals`（假 document/window/localStorage/location/FakeXHR——FakeXHR 按浏览器相对解析规则服务真实录制 fixture）→ `loadUiModule`（真实 `import()`）→ `restore()`，**install/restore 必须对称**（漏 restore 会向同 worker 的后续文件泄漏全局）。两条配套纪律：① **新 UI 模块必须登记进 `ui-module-load-smoke.test.ts` 的 MODULES 清单**（按页面脚本顺序装载，YTVDLT 命名空间/i18n/shortcuts/app-shell/probe-fixture 先行），否则新模块覆盖率为 0；② ESM registry 按测试文件缓存——同文件内共享单 window 顺序装载，跨世界切换用 `vi.resetModules()`。

37. **真实 Electron 的 close 事件未被 `preventDefault()` 就必然销毁窗口，而假 Electron 不模拟这一点**（D-197）：「想 hide」和「不销毁」是两件事——`window.hide()` 只藏窗口，close 的默认销毁照常发生 → `window-all-closed` → `app.quit()`，下载被中断。close 相关单测必须复刻真实语义（emitClose 模式：构造带 `preventDefault` 的 event 调 listener；未被拦 → 视同销毁并触发 `window-all-closed`），否则测试永远绿、真机必坏。
38. **「类型可选 + 双层可选链」意味着「不接线 = 功能不存在」**（D-198）：`electron.session?.defaultSession?.setPermission…Handler` 两层都可选，surface 不给 `session` 键时 deny-all 两门在生产从未安装，单测还全绿（假对象根本没有 session）。检查任何「权限/安全加固」功能，先 grep 生产 surface（`electron-entry.ts::electronSurface()`）是否真的提供了依赖键；新增这类键时同步补「传了必注册、不传静默跳过」的真断言。
39. **「字符串上在可信根内」的路径可以真实指向根外：Windows reparse point（symlink/junction）是真实逃逸向量**（D-204/D-207）：containment 是纯字符串包含，junction 可以是**中间组件**（`<videoDir>/link/file.mp4`，link 外指）——末段 lstat 报普通文件、完全穿透；悬空 junction 还会让 stat/lstat ENOENT 被误读成「文件已删」。两侧策略刻意不同，不要复用同一守卫：**删除面**（不可逆）trash 前对整批 realpath 预检，任一 symlink/根外/上下文不可解析 → 整批拒绝、回收站零调用、记录保留；**打开面**（跟随意图）realpath 解析最终目标后重校验，根外 REFUSED、ENOENT 走缺失流程、EACCES/ELOOP fail-closed。`realpath` 缺席只存在于旧测试假对象（生产 node-ports 恒提供）。另有一个对称坑：**「同名目录、两种合法形态」**——根字符串可能含 8.3 短名（`C:\Users\RUNNER~1\…`，TEMP 常见、CI runner 必现）而 `realpath` 报长名（`runneradmin`），realpath 判定必须对「字符串根 + canonical 别名」（`canonicalContainmentRoots`）进行，只比字符串根会误拒全部合法文件（D-208，PR CI run#14 实测）。**反方向的坑同样存在**：别名不能无条件进判定面 —— 配置根本身可能是指向盘符根的 junction，`realpath` 把「下载目录」解析成 `C:\`，判定随即放大成整盘；别名只有在仍是具体根（`isSpecificRoot`）时才收（D-209）。

40. **代理 / TUN / Fake-IP 下更新失败，不要去改地址白名单**（D-214）：更新链路
    不能用「先 DNS 解析、再把 socket 钉在已验证地址」的连接模型——代理在远端
    解析 DNS、TUN 透明接管路由，`198.18.0.26` 这类 Fake-IP 在那个场景里是
    **正常**解析结果。放宽 `isPrivateIpv4()` 或删掉 `isPublicResolvedAddress()`
    会把 SSRF 防线一起关掉，普通缩略图 / URL 预检也跟着失守。正确做法是把
    **更新通道**换到 Electron Chromium 网络栈（`net.request` + 独立 Session），
    安全边界换成「初始 URL + 每跳 URL 白名单 + 默认 TLS 校验 + 代理失败不回退
    直连」；`followRedirect()` 必须在 `redirect` 事件里同步调用，所以逐跳判定
    只能是纯函数，不能 await DNS。普通请求继续留在 D-143 的钉扎路径上。

41. **`did-finish-load` 的监听必须注册在 `await loadURL()` 之前**（D-215）：
    `loadURL` 的 promise 与该事件在同一次事件派发内完成，`await` 的续体要等
    整个派发结束才执行——注册在 `await` 之后的监听器**永远错过首次加载**。
    窗口是 `show: false` 时，症状是「启动不弹主窗、只能托盘唤出」（托盘 show
    与 second-instance 走 `showWindow()`，不经过该监听器）。单测假件若不在
    `loadURL` 内同步发事件、而是事后手动触发，必然假绿——坑 37 的教训在
    事件时序上的变体：**假件必须复刻真实派发次序**。

42. **用正则从 URL 里删 query 参数会吞分隔符，改 query 一律走 URLSearchParams 重建**（D-216）：
    `[?&]lang=[^&]*` 在 `lang` 排第一（`?lang=en&v=…`，正是 `app-nav.pageUrl()`
    保存跳转参数的形态）时把 `?` 一起吃掉，产出 `…index.html&v=…`——整个
    `&v=…` 变成文件名，文件不存在，再被 `will-navigate` 信任门的 `\.html?$`
    校验**静默拒绝**，用户看到的就是「按钮点了没反应」。同类写法（剥参数后
    再按「有没有 `?`」拼分隔符）在参数顺序变化时全部不可靠；`app-nav.pageUrl`、
    `queue.js` / `settings.js` 的 `switchLocale` 已统一为 set/delete 重建。

43. **「配置里有两个同名开关」时先找写方，再找读方**（D-229，隐私承诺失效级）：`general.privateMode` 由界面写、`paths.privateMode` 由任务构建读，双方从不对齐——开关亮着、记录照样落盘、文件照样进普通目录。判断一个开关是不是活的：`grep -rn "<key>" apps packages | grep -v dist` 里必须同时出现**写方**（`SETTINGS_SET` 白名单 + handler）和**读方**（请求 / 计划 / 路径），只有一边就是断线。同一族的第二坑：**「读出来的常量」也可能是令牌**——私有目录常量是 `%LOCALAPPDATA%/…`，spawn 不经 shell（坑 3 / D-79），令牌原样进 `-P` 会建出字面量目录，随后被产物封链门判「根外」让每个任务失败。任何要进 argv 的路径都必须是**已经展开的绝对路径**，展开点在入口（`readDefaults`），纯计划器只负责拼根与模板。

44. **`hidden` 是布尔属性：`hidden="false"` 仍会被 UA 样式表隐藏**（D-251 首次记录，D-279 全局收口）：UA 对 `hidden` **属性存在即隐藏**（不看值），只有作者样式表的 `display:*` 规则压得过它。本仓库用 `hidden='true'/'false'` 字符串切换。**D-279 起 `styles/layout.css` 顶部有一条 `[hidden="false"] { display: revert; }`**：主窗口五页（queue / settings / task-detail / task-log / playlist-batch）的 `setHidden(node,false)` 现在对**裸元素**也生效，不需要再逐个补 `display`；作者自己的 `display`（`.cards` 的 grid、`.empty` 的 flex）因同特异性且源码更靠后仍然胜出。两条边界：① **不要给这条规则加 `!important`**，否则所有 grid/flex 容器会被压回 block；② **M3 三个冻结弹窗不引用 layout.css**，在其中使用 `hidden="false"` 仍需自带 `display` 或用 `removeAttribute('hidden')`。假 DOM 测试看不出差别（只断言属性值），这类回归只在真机/E2E 像素里可见——发现"元素属性已置 false 却看不见"先查这条。

45. **系统代理（Clash 类 `127.0.0.1:7897`）会让 L2 集成验收假红**（2026-11-21 实测）：验收里的真实 yt-dlp 子进程不发 `--proxy` 时读 **Windows 系统代理**（注册表 `ProxyEnable`），把发往 `127.0.0.1` 测试服务器的请求转发给代理 → 大批 `HTTP Error 502: Bad Gateway` / 进度等待超时的**假失败**；单测与 e2e 不受影响（不走真实网络栈），隔离复跑单个用例全绿即可证与代码无关。处理：**不要动用户的系统代理设置**（那是用户正在用的网络工具），给验收进程套进程级 env 强制直连——`http_proxy` / `https_proxy` 设哑值（如 `http://127.0.0.1:9`）+ `no_proxy='127.0.0.1,localhost'`：urllib/requests 看到非空 env 代理就不再回落注册表，no_proxy 又放行本地直连。系统代理开关一天一个样，这条坑会「时红时绿」——验收假红先查它。

46. **`-P` 不展开 yt-dlp 输出模板字段，`-o` 才展开**（D-275，master 源码核对）：引擎的 `get_output_path()`（`-P` 背后的处理）对路径值只做 `expand_path()`（环境变量 / tilde）+ `sanitize_path()`；`%(field)s` 的字段替换只发生在 `prepare_outtmpl → evaluate_outtmpl`（即 `-o` 的链路）。把 `%(extractor_key)s` / `%(playlist)s` 之类模板 token 放进 `-P`，落盘的就是**字面量名字的目录**——分类目录功能（D-275 修复前）正是这样错的，而且预览链与 argv 同链，预览显示的也是字面量，「一致但一致地错」。红线：**`-P` 只接受根目录（已展开、无 `%VAR%` 也无 `%(…)`），任何动态目录层一律进 `-o` 模板前缀**（`categorizedTemplatePrefix`）；`chapter:` 选择器必须保持为 `-o` 值的首 token，前缀插在它之后。缺字段的目录层用带**相对默认值**的语法（`%(playlist|.)s`，空默认 `%(playlist|)s` 会让模板以 `/` 开头，见坑 48）塌缩，别让引擎的 `NA` 占位符变成目录名。

47. **应用内安装绝不能「先开安装包、800 ms 后再退出」**（D-284，业主实测 P1）：electron-builder 的 NSIS 在 `.onInit` 跑 `_CHECK_APP_RUNNING`。应用仍活着就会弹「正在运行，点击确定关闭」，而该框**取消 = 安装器直接 `Quit`**（用户看到的是"点了确定，安装包自己没了"）；检查失败两次再弹「无法关闭，请手动关闭后重试」，取消同样退出。更隐蔽的是它的 `FIND_PROCESS` / `KILL_PROCESS` 在 PowerShell 分支**忽略 exe 名**，按 `$_.Path.StartsWith('$INSTDIR')` 前缀枚举并 `Stop-Process`——安装目录下的 helper、旧卸载器都会命中，所以窗口关掉后仍可能死循环。正确顺序：**先退出**（走完取消任务与快照预算，最多 5 s），再由**分离的等待器**在进程真正消失后用 `--updated` 启动安装器（`isUpdated` 来自 `StdUtils.TestParameter "updated"`，走静默分支、不弹任何框）。安装包路径经环境变量传给等待器，**绝不拼进命令文本**。回退路径必须保留（等待器 spawn 失败时退回 `openPath`），否则等于切断安装入口。

48. **`-o` 模板的「可选层」绝不能是首段**（D-290，随包引擎实测）：`%(playlist|)s` 用空默认塌缩后，若它是模板第一段，渲染结果以 `/` 开头——yt-dlp 把这种模板当**绝对路径**，`-P <videoDir>` 被绕过，文件直接落在**盘根**（`C:\Title.mp4`），随后被产物封链门判「根外」→ 任务 Error。所以可选层一律用**相对默认值 `.`**（`%(playlist|.)s`），空值渲染成 `./name`，`normpath` 吃掉点号、落回 `-P` 目录、不建 `.` 目录；预览链 `resolveOutputPath()` 要同步丢弃 `.` / `..` 段。两开关全开的用例测不出这个坑（首段恒为 `%(extractor_key)s`），必须单开 `subdirByPlaylist` 才复现。

49. **`TASK_LIST` 是 await 文件状态探针的**（D-291）：一个 `stat` 卡在断开的网络盘上，整页就一直转圈。因此单次 `stat` 必须有**deadline**（`statTimeoutMs`，默认 1200 ms，超时按 `unavailable` 报）+ **隔离期**（`hungRetryMs`，默认 5 min，非强制轮次不再发新 syscall）；`probeTask`（打开文件/文件夹）与 `force` 刷新不受隔离限制。注意：JS 层无法取消已发出的 `fs.stat`，它仍占着 libuv 线程直到 OS 超时——修的是「界面与轮询不再等它、也不再喂新请求」，不是「让内核提前返回」。

50. **临时目录只在「记录被删除后」才可回收**（D-291）：`<work>/<taskId>` 里的 `.part` / `.ytdl` 是续传凭据，取消/失败的任务**必须留着**（用户点重试要续传，D-209）。回收入口是 `task-temp-cleanup.ts::discardTaskTempDir()`，接线有两条——手动删除（`TASK_ACTION remove`）与私有关窗/退出（`clearPrivateHistory` 经 `purgePrivateRecords` 的 `onRemoved` 回调，D-292；私有记录不进快照，漏了这条接线关窗后 `.part` 永久残留），四道守卫缺一不可：`isManagedTempDir()` 形状 → 末段必须等于该记录的 `sanitizeTaskSegment(id)` → `lstat` 必须真目录（链接跳过）→ `realpath` 必须仍是同一父目录的直接子项。启动清扫只 `rmdir` **空**目录（非递归，带 `.part` 的目录由文件系统自己拦住）。私有任务的 work 根在 `<private>/work`（启动清扫会连这个根一起扫，因为无痕记录不进快照、崩溃后只能靠扫描找到），**不要**改回共享的 `<dataDir>/work`：`.part` 文件名带视频标题，会变成私有模式之外的痕迹。

51. **「等待器进程起来了」不等于「安装器已调度」**（D-291 / D-355）：`spawn` 事件只证明进程创建成功，AV / 组策略可以随后杀掉它。等待器脚本第一句写 ACK 文件，主进程等到 ACK（3 s）才算「已调度」，并在 ACK 后写 GO 文件**武装**；没有 ACK 就杀启动器并**失败返回（没有 `openPath` 回退）**。实测两条 Windows 硬约束：`powershell.exe` 用 `detached:true` 启动会直接 exit 0 **不执行脚本**（必须走 `cmd /c start "" /B powershell -File <BOM ps1>`）；`-EncodedCommand` 会超 cmd 8191 字符上限。等待器脚本还要等主 PID + 同可执行路径的子进程退出、超时只定向结束本安装进程；**未武装（GO 缺失）的等待器不杀任何进程、不启动安装器**，否则迟到的等待器会在应用仍运行时动手。日志前缀：`launched:` / `launch failed:` / `not armed:` / `wait timeout:`，先看 `<updates>/installer-launch.log` 与 `logs/app-*.jsonl` 的 `installer staged` / `installer scheduled` / `staging failed`。

52. **门禁的输入是它自己时，门禁必然空转**（D-313）：CI checkout 出来的 `HEAD` 就是 PR 本身，所以 `git diff HEAD` 恒为空、`git show HEAD:<file>` 恒等于工作树文件 —— 任何**已提交**改动都 PASS，只有本地未提交改动才会被看到。这类「假绿」有三个同源变体，改门禁时逐个对照：① 冻结/差异类门禁必须接受一个**外部基准**（`FROZEN_BASE` = PR base / 推送前提交），CI 侧还要 `fetch-depth: 0` 让该提交可达，本地不传基准时才退回 `HEAD`（那才是抓未提交改动的模式）；② 结构检查（「七个文件都出现在结果里」）不等于执行检查——跳过守卫必须**逐文件**判定，只有真正依赖环境能力的那个文件才能有 allowlist；③ 文件头声称支持的边类型（动态 `import()` / `require()`）必须在 AST 访问里真的实现，否则文档写着的覆盖等于没有。判据只有一个：**把违规改动真的造出来，门禁必须红**。

53. **门禁还有三种「静默放行」形态，和坑 52 同源**（D-316，同一轮在线审计暴露）：① **入口守卫 fail-open**——`pathToFileURL(argv[1]).href === import.meta.url` 是精确字符串比较，目录 junction / symlink / 大小写差异会让两侧不相等（实测：经 junction 调用时 `argv[1]` 保留别名拼写、`import.meta.url` 是 realpath），脚本于是**什么都不做、exit 0**；守卫必须三态（entry / imported / unconfirmed），「看起来是直接调用但身份证不出来」要 exit 2（实现在 `scripts/lib/cli-entry.mjs`，`check-file-size` / `frozen-gate` 共用）。判断门禁有没有真跑，先看它有没有输出。② **显式参数被降级**——`--latest-yml <path>` 指到不存在的文件时与「默认 `dist-<ver>` 不存在」共用 SKIP，`desktop-pack` 的发布清单校验就会对着空气通过；**显式命名的输入缺失一律 FAIL，只有默认路径 / 可选产物才允许 SKIP**（同族：D-313 的 `--version` 空值）。③ **完整性只校「刚下载的东西」**——`fetch-runtime` 对滚动 ffmpeg 资产只校验字节尺寸（API 无尺寸时退到 50–150 MB 区间），上游重传同名资产后 CI 会拿与提交 manifest 不一致的二进制跑完整套测试；`ci.yml` 现在在三个 fetch 之后跑 `check-runtime`（对**提交内** `runtime-manifest.json` 逐文件 SHA-256 + 尺寸），漂移即 fail-closed。滚动资产每次重传都要重新 fetch + `--finalize` + 提交 manifest——这是流程的一部分，不是门禁抖动。

54. **「打包时冻结的期望值」遇到「运行时可替换的二进制」时，期望值必须有一个可写的第二副本**（D-319）：`resources/runtime/runtime-manifest.json` 是打包产物，安装到 `C:\Program Files` 后不可写；而应用内引擎更新（D-94）会合法地换掉 `yt-dlp.exe`。只比对包内清单的启动自检（D-169）于是把每一次合法更新都判成 `HASH_MISMATCH`，用户每次启动都看到「runtime incomplete」，直到重装——而下载其实是好的。修法是**有效运行时状态**：换件成功后把 `{sha256,sizeBytes,version}` 写进可写 dataDir 的 `runtime-state.json`，自检用「包内清单 + 状态叠加」后再比对。**D-332 补上仲裁**：叠加不是无条件的——盘上文件仍等于包内清单时那条 state 作废，否则升级 / 修复安装 / 便携重新解包之后每次启动都会把健康文件判成损坏，而 `SelfUpdater` 发现文件已是最新时返回 `up-to-date`、不重写 state，UI 无法自愈。三条不变式：叠加只作用于清单**已有**的路径（不能新增条目、不能改 `required`/`group`，否则真缺件能被洗掉）；状态缺失/损坏/异版本一律退回只用包内清单（fail closed）；状态写入失败**不得**让已经装好的引擎变成一次失败的更新。**新增任何「运行时替换随包文件」的能力，同一次改动里必须同时想清楚：下一个启动周期拿什么当期望值。**

55. **打包取「上游最新」时，可复现性要用 lock 文件换回来**（D-322）：`fetch-runtime --latest` 让新装用户开箱即最新，代价是同一 commit 在不同日期产出不同包。所以每次解析出的确切版本必须落盘（`resources/runtime-lock.json`：tag / sha256 / size / source / fallback），历史构建才能按 lock 精确重抓。配三道闸：① 上游解析失败**回落钉住的 tag**（限流、断网、缺资产都不能让打包失败）；② 下载后必须过同 tag 的官方 `SHA2-256SUMS`；③ 落盘后跑 `--version` 冒烟，返回空即中止打包。**不要把「最新」写成「无条件 latest」**：没有回落和冒烟的动态版本，等于把上游的一次坏发布直接发给全体用户。**ffmpeg 的滚动指针已收口（D-330）**：`fetch-runtime` 现在钉 **dated autobuild tag**（`FFMPEG_TAG` / `FFMPEG_PINNED_ASSET` / `FFMPEG_PINNED_SIZE` 三常量，脚本头有 bump 四步），manifest 的 `sourceUrl` / `releaseTag` 指向不可变地址，上游重发布 `latest` 不再让 CI 变红。上游按窗口清理旧 dated tag 时会 404——**这是显式失败，按脚本头四步 bump**；**任何情况下都不许把 `check-runtime` 降级成「只查存在与尺寸」**。

56. **本地门禁 ≠ CI 门禁：基准不同、输入不同、分母也不同**（D-325 / D-326 实测）：
    - **基准**：`frozen-gate` 本地不传 `FROZEN_BASE` 时基准是 `HEAD`，比的是「工作树 vs 上次提交」，只能抓未提交改动；CI 传 PR base，比的是「这一整条分支相对 main 多了什么」。同一份树，本地 PASS、CI FAIL——0.3.4 的提版就是这样被判「改写了顶层字段 `version`」（该字段自 D-325 起只要求单调递增，详见 §8）。
    - **输入**：`check-runtime` 校验的是**当场那份二进制**。本地是上次下载的、天然与 manifest 一致；CI 每个 job 重新 fetch 滚动资产，上游一重传就红（坑 55 的 CI 形态）。这跟代码质量无关，是时间性故障。
    - **分母**：`check-coverage-ratchet` 按**组**比百分比，新增源文件会拉低整组（实测 `packages/ui/branches` 掉 0.55pp > 0.5pp 阈值），而 `npm test` 全绿根本显示不出来。
    - 结论：**推 PR 之前**按 §7 ⑤b 把这三条按 CI 的方式各跑一遍。这三条红的 PR，一定是红的。

57. **CI 是 fail-fast：一轮只暴露一个失败，「下一轮还红」不等于改坏了**（D-325 / D-326 实测）：第 6 步 `verify:quick` 一红，第 7–14 步全部 skipped，后面的问题连日志都没有。判断方法是比**失败步骤号**：编号相同 = 上一个根因没修对；编号变大 = 上一个已修好、下一个露出来了。取日志先调 `/actions/runs/<id>/jobs` 看哪个 step 结论非 `success`，再单独取该 run 的 logs zip，不要整包读。**不要**为了减少回合数去放宽门禁、下调覆盖率基线或删用例——那只是把问题从 CI 挪进产品。

58. **别为了「发版提版」去动闸门或绕闸门**（D-325 之后仍然成立）：`frozen-gate` 的 R2 已经承认「发版必须改 `version`」——只要求纯 semver 且严格大于基准，删除仍违规，其它顶层字段仍逐字相同。所以遇到 version 被拒，先查是不是非法 semver、降级、重号，**不要去改其它顶层字段凑数、不要新增旁路环境变量、不要把 version 从比对里整体摘掉**。闸门的价值在于「它红的时候你信它」；为了过闸改闸，下一次真回归就没人信了。

59. **安装包不能和安装目录同源：旧卸载器的 `_CHECK_APP_RUNNING` 按 `$INSTDIR` 路径前缀杀进程，会把新安装器自己杀掉**（D-328 → D-355，业主 2026-12-08 实测、2026-12-15 定为 P0）：便携模式 `dataDir == $INSTDIR`，更新包默认落 `<dataDir>\updates`；升级时新安装器调起的是**已安装的旧卸载器**（`uninstallOldVersion` → `$PLUGINSDIR\old-uninstaller.exe /S … --updated`），≤0.3.4 的旧卸载器仍是 stock 前缀逻辑，把 `$INSTDIR\updates\YTVDLT.Setup.*.exe` 当应用 `Stop-Process` 掉——症状「点安装，应用和安装器一起消失」，同一个 exe 移到桌面就能装。**D-328 只改了新版本的进程检测（且 `taskkill /IM` 会误伤其它目录实例，已被 D-355 取代）**。现行方案：① 安装包一律先真实复制到安装目录之外的 `<temp>\YTVDLT-update\<uuid>\`（`app-update-staging.ts`：大小写/边界/realpath/硬链接/大小/PE/SHA-256 复验），从外部暂存路径启动——**这才是跨旧卸载器的兼容关键**；② `installer.nsh::customCheckAppRunning` 用 `ExecutablePath -ieq $env:YTVDLT_TARGET_EXE` 精确等值（`Get-CimInstance Win32_Process`，**32 位安装器的 PowerShell 读不到 64 位 `Get-Process.Path`**；不 StartsWith、不 taskkill /IM），探测失败 fail-closed 弹窗并 `SetErrorLevel 2`；③ 禁止任何 `openPath(originalInstaller)` 回退。`installer-script.test.ts` 做源码守卫；**不得**改回路径前缀判断、不得把安装包放回 `updates` 直接启动。

60. **UI 面板别假设测试假 DOM 是真 DOM**（D-342 实测，`tests/unit/helpers/ui-harness.ts` 的 `uiNode()`）：① **没有 `firstChild`**——`while (node.firstChild !== null) node.removeChild(node.firstChild)` 会**死循环**（`undefined !== null` 恒真，而 `removeChild(undefined)` 什么都不删），症状是**全量测试永远跑不完**、且没有任何报错输出。清空容器用 `replaceChildren()`（假 DOM 与真 DOM 都有），退路按 `children.length` 走并带迭代上限。② **没有 `getBoundingClientRect`**——`doc.getElementById()` 对未知 id 会**自动创建**一个裸节点，所以动态往导航里插一个 `data-nav-target` 链接，会让 `installSectionNav()` 第一次真正跑起来并抛错；导航条目一律静态写进 `index.html`。③ **`querySelectorAll` 只查直接子节点**，不查后代——面板里要遍历后代就自己留引用数组，别依赖 DOM 查询。④ `insertBefore(child, ref)` 会忽略 `ref` 直接 `unshift`，`parentNode` 不存在——写代码时不要假设它们的行为。

61. **UI 侧有两份「镜像码表」，新增错误码 / 失败桶 / 拒绝码时必须同步，否则新码静默退回兜底**（D-343 实测）：`packages/ui/src/pages/queue/queue-model.js` 里的 `FAILURE_KINDS`（镜像 core 的 `FailureKind`）与 `ENQUEUE_REFUSAL_KEYS`（镜像主进程的拒绝码）。往 `shared/src/errors.ts` append 错误码、往 `failure-summary` 加桶、往 `m4-defaults` / `auth-refusal` 加拒绝码时，**同一次改动里**要同步：① `error-mapper/rules.ts` 的 `CODE_META`（`Record<ErrorCode, …>` 是穷尽的，不加就编译不过）；② `failure-summary` 的 `KIND_BY_CODE`（同样穷尽）；③ 双语 `messages.js`（`queue.failure.<kind>` 与 `queue.precheck.<code>`，i18n 测试会拦缺键）；④ **UI 镜像**——漏了第 ④ 步不会编译失败、不会红门禁，只会**静默把新码渲染成「下载失败，请查看详情」/ 通用拒绝文案**，用户正好看不到唯一能动手的那句话。`ui-queue-page.test.ts` 里有一条镜像同步断言就是为它设的。

62. **进度有两种含义，混用就是 bug**（D-345）：`record.lastPercent` 是「当前流」的百分比，`record.overallPercent` 才是任务总体，且只在 `streamMode === 'exact'` 时有值。合并下载的第二条流从 0% 开始时，卡片必须仍停在总体值上（或明确写「当前流」），不能用 `lastPercent` 覆盖它。流身份只来自 yt-dlp 的 `info.format_id` / `info.vcodec` / `info.acodec`，分母来自同一行的 `info.requested_downloads`；任何「按大小 / 扩展名 / 顺序猜音频」的写法都会被 `stream-progress.test.ts` 的未知身份用例判红。改进度相关代码前先读 `packages/core/src/task-queue/stream-progress.ts` 的头注释（三条硬规则：不加权平均、不覆盖已完成流、分母不可靠就降级）。

63. **Electron 的 Cookie 与导航事件都有「看起来一样、语义不同」的坑**（D-346）：① `Cookie.domain` 文档写明「会归一化成前置点」，所以**有没有前导点不能用来区分 host-only 与 domain Cookie**——只认 `hostOnly` 字段；该字段缺席时按 host-only 处理（收窄导出范围，fail-closed）。② `CookiesGetFilter.domain` 的语义是「匹配该域名**或其子域**」，用它做导出过滤会把子域 Cookie 一起捞出来；导出过滤一律用 `cookieAppliesToHost`（域边界 + 两标签下限）。③ `will-navigate` / `will-redirect` / `will-frame-navigate` 在 Electron 45 的**第一个参数就是带 `url` 的事件对象**（`Event<…EventParams>`），位置参数已 `@deprecated`——照抄主窗口的旧写法会拿到过期签名。④ 探测这类**手工带 `Cookie` 头**的请求绝不能跟随重定向：`fetchFollowingRedirects` 每一跳都会重发 `init.headers`，只有把 `policy.allow` 钉在**那一个 URL** 上，Cookie 才到不了第二个来源。

64. **「yt-dlp 有 Extractor」不等于「可以接入登录」**（D-347 / D-348）：Extractor 目录只回答「引擎能不能识别这个站」，**能不能在应用内登录是另一件事**。评估候选站点要分开看四件事：① 用户用自己的账号登录；② 应用导出该账号自己的 Cookie；③ 引擎带这份 Cookie 发正常请求；④ 站点按实际账号状态返回或拒绝。**①②③ 是本功能本身，④ 的结果就是最终结果**——站点拒绝就如实报失败，不换账号、不退回匿名、不找技术绕法。仍然**不接入**的是：需要绕过 DRM / 付费墙 / 验证码 / 反机器人 / 地区或年龄限制 / PO Token 的方案，以及条款只允许在浏览器里看、明确禁止客户端重放的场景。Google 的 OAuth 2.0 政策不允许嵌入式 User-Agent（`disallowed_useragent`），所以「用 Google 账号登录」的站若在提交阶段被拒，**只能退回手动导入，不要伪装 UA 去骗过去**。逐站结论、实测到的来源清单与仍未验证的部分写进 `DECISIONS.md`，不要只留在对话里；注册表登记了什么，UI 就显示什么，**没登记就是没有**。
65. **Cookie 按「站」作用域，不按 host**（D-348）：`filterByHost` 只认「Cookie 的域覆盖下载 URL 的 host」一个方向，于是 `player.vimeo.com` 的嵌入链接拿不到 `vimeo.com` 的登录 Cookie、`www.bilibili.com` 的链接拿不到 `passport.bilibili.com` 的 Cookie——**用户明明登录了，工作副本却是空的**（`AUTH_NO_COOKIES_FOR_HOST`）。正确谓词是双向域判定（`cookieBelongsToSite`）：下载 host 在 Cookie 域内、或 Cookie 域在下载 host 内，都算同一站；边界仍用 `domainAuthorizesHost`，所以 `example.com` 与 `notexample.com` 仍然互不匹配、兄弟 host 仍然互不借 host-only Cookie。判据是「工作副本会不会把**他站**的 Cookie 带出去」，不是「字节数对不对」；jar 本身会按 RFC 作用域自己做请求级过滤。
66. **预览探到的清单必须记住「哪个账号探的」**（D-348）：格式列表 / 字幕 / 播放列表预览若走匿名 probe，会员内容在预览阶段就拿不到；反向更危险——票据里的 `mediaInfo` 被**另一个账号**或匿名任务复用，等于把 A 账号的格式清单当成 B 账号的。两条都必须守：① 预览在**绑定账号**下跑（`runWithPrecheckAuth`），取不到凭据时**抛稳定码、不静默转匿名**；② 票据带上 `profileId`，入队时与本次解析出的绑定账号不一致就**不复用、让队列自己重探**。任何「预览只是只读、账号无所谓」的简化都会打破「预检与下载同一账号」这条契约。
67. **引擎的 `WARNING` 行不是失败原因**（D-348）：yt-dlp 会在 `WARNING` 行打登录提示（「Subtitles are only available when logged in」），在 `ERROR:` 行才给出真正的结论。错误分类的正则必须**锚定 `ERROR:` 行**，否则一次成功的下载会被报成失败。桶的先后顺序按「用户能做什么」排，不是按措辞：**「不可访问（内容归属 / 私有）」必须排在「需要登录」之前**，因为 `You need to log in as its owner` 里含 "log in"，泛化正则 `/You need to log ?in/` 会抢走它，而它讲的是内容属于别人、不是凭据缺失（D-349 修正了 D-348 把它归进「会员」的错判）。措辞取自随包引擎本版本的实际输出，升级引擎后要复核正则，别指望它版本无关。
68. **公共后缀不是「数标签」能解决的事**（D-349）：只挡住单标签（`com`）≠ 挡住了公共后缀——`co.uk` / `com.cn` / `github.io` 恰恰是两标签以上，而第三方在它们下面各自注册。判据必须是「这个域是不是公共后缀」，数据用 **vendored 快照 + 一个谓词**（`core/net/public-suffix.ts`），由 `domainAuthorizesHost`（Resolver / 租约）与 `cookieAppliesToHost`（工作副本）共用；**绝不要在三处各写一套后缀判断**。快照会过期：`node scripts/update-public-suffix.mjs` 重新生成（要联网），`--check` 只验形状与 400 天年龄、不比对上游，所以「快照新鲜」不等于「与上游一致」。**D-364**：PSL 上游用 Unicode 形式（如 `公司.cn`），而 Cookie 域来自 ASCII/punycode；生成器必须同时保存每条非 ASCII 规则的 punycode 变体（`addAsciiVariants`），否则 `isPublicSuffix('xn--55qx5d.cn')` 为 false，`.xn--…` Cookie 会授权该 IDN 后缀下所有无关站点；`core` 不引入 `node:url`，修复只在数据生成层，谓词仍只做精确集合查找。
69. **`persist:` 分区不会因为关窗口而消失**（D-349）：任何以「关闭」表示结束的语义，都要显式清分区，否则留下**无主的已登录会话**——共享机器上，下一个打开窗口的人会接着上一个人的登录，`complete` 会把别人的会话导出成自己的 Profile。`cancel` 与 `logout` 必须走同一条清理路径（`session.clear`）。同时把两件事分开谈：**清会话不动 Vault，清 Vault（退出登录）才动凭据**；「取消」不该删掉已保存的账号。
70. **in-flight 去重键必须包含账号**（D-349）：只按 URL 去重，会让 A 账号的探测结果被 B 账号的请求直接拿走（预览看起来成功、内容却是别人的）。键里还要有「解析不出来」的**独立取值**，别与匿名混用。附带代价：键要先算账号，探测因此晚一个微任务启动——**别在同步时序上断言「只调用一次」**，测试先 flush 微任务（`setImmediate`）再断言。
71. **`spawn` 成功 ≠ 系统接受了请求**（D-350）：拉起 `shutdown.exe` 只证明进程起来了，OS 可能仍然拒绝（已在别处排定关机 → exit **1190**）。凡是「我们发起了一个外部状态变更」的地方，都要把**子进程退出码**当作唯一受理凭据，未确认前不得主张所有权；`shutdown /a` 是**全局**操作，它会取消那条待定关机而不问是谁排的，误判的代价直接落在用户身上（他明早的定时关机没了）。同一条原则在 D-284 边界已经出现过一次（等待器只报 spawn 成功，`Start-Process` 失败没人看）。实现要点：先 `scheduling`、后确认、确认才 `issued`；确认窗口内的取消意图单独记账（确认成功后补发 `/a`）；确认超时的方向是**不认领**——宁可少取消一次自己的，也不要多取消一次别人的。「外部命令的失败要观测」与「前端超时要有终态」是同一类铁律。**但「用户关掉登录窗口」不是一种「取消」**（D-351）：那是扫码确认后的正常动作，`complete()` 仍读该分区导出；清分区只由「取消登录」和「退出登录」触发。判据是动作语义，不是窗口还在不在。

72. **「已登录，跳转中…」停在原地 = 登录窗口的导航白名单把它拦下了**（D-351，业主真机实测）：扫码登录的最后一跳往往是**跨域 SSO 回跳**（Bilibili：`passport.bilibili.com` → `passport.biligame.com/x/passport-login/web/crossDomain?…&gourl=…` → `www.bilibili.com`），而 `allowedNavigationOrigins` 是逐 origin 列举的；漏一个来源，`will-navigate` 就 `preventDefault`，页面永远停在跳转前那一帧——**而 Cookie 可能已经由轮询响应的 Set-Cookie 落进那个 `persist:` 分区**，所以「关掉窗口、再点一次登录就成功」是定位指纹，不是修法（重开时登录页已判已登录、直接 302 到名单内的主站）。排查：`logs/app-*.jsonl` 里 `scope=auth.session` / `event=navigation refused` 的 `target`（只有 origin+pathname；query 带 ticket 与登录态，永不记录）→ 对照注册表名单。同源规则：**关掉登录窗口 ≠ 取消登录**——`complete()` 只认 `active`，真正的放弃只有「取消登录」（它同时清分区，D-349）。

73. **`info.requested_downloads` 在进度模板里取不到，`[]` 不等于「只有一条流」**（D-353，随包 2026.10.26 实测）：`-f 100022+30216` 的双流下载，`%(info.requested_downloads.:.{format_id,vcodec,acodec,filesize,filesize_approx})#j` 每一行都是 `[]`，而 `%(info.requested_downloads)j`、`.0.filesize`、`.:j` 全是 `NA`——该键在 progress 上下文里不可达。把 `[]` 当成「yt-dlp 说只有一条流」，会让**每一次**合并下载都锁在 `degraded`，卡片只能显示最后一条流（音频）的字节：245 MB 的视频写成「100.0% · 50.8 MB / 50.8 MB」。现行规则：`[]` 等同 `NA`（无信息）；没有分母时，**所有已观测流都结束且各自报出精确字节**即可算总体，且已发布的观测总量若遇到新流只锁降级、绝不重算变小（进度条不回缩）；完成态用引擎交回产物的 `sizeBytes` 求和（`record.artifactBytes` → 卡片「共 X」），传输口径与产物口径两个数都留着、互不冒充。要新的分母，别再去改模板字段——先读 `packages/core/src/task-queue/stream-progress.ts` 的头注释。

74. **单独删远端 tag 会把已发布的 Release 打回 draft，并换成 `untagged-<sha>` 的占位 tag**（2026-12-13 实测，0.3.6 同版本重发）：想「只替换资产」时如果先 `git push origin :refs/tags/v<ver>`，GitHub 不会删掉 Release，而是把它变回 **draft** 并把 `tag_name` 改成 `untagged-<sha>`；此时 `/releases/latest` 返回的就是那个占位 tag，应用侧按 tag 解析版本会直接失效（**用户既看不到更新提示，也看不出哪里错**）。正确顺序：① **不要单独删 tag**——只替换资产时用 `DELETE /releases/assets/<id>` 再按同名重传，tag 一动不动；② 若确实要重建 tag（换了提交），先删 Release 再删 tag，重建后重新发布；③ 万一已经把 Release 打回 draft：资产可以正常删换，正文可以 PATCH，但**发布时必须同时给 `tag_name` 与 `target_commitish`**（`PATCH /releases/<id>` `{tag_name:"v<ver>", target_commitish:"<sha>", draft:false}`），否则占位 tag 会一直留着；④ 三条硬校验里要加一条「`/releases/latest` 的 `tag_name` 等于 `v<ver>`」，只比 byte digest 是查不出这个的。

75. **更新/打包组件的「最新版」可能不在 `latest` dist-tag 上**（D-354，2026-12-15 实测）：npm 上 `electron-builder` 的 `latest` 仍是 26.18.0，但同线的 26.18.1 / `app-builder-lib` 26.18.1 / `electron-updater` 6.8.12 已在 `v26` tag 发布（安全补丁：差分下载重定向凭据同源、缓存 blockmap 归属、拒绝非 HTTP(S) 重定向、拒绝带路径缓存名）。`^26.0.0` 按 `latest` 解析会停在旧补丁；升级前用 `npm view <pkg> dist-tags versions time` 对照，别只看 `latest`。两个坑：① `electron-builder-squirrel-windows` 26.18.1 存在但锁文件把自动装的 peer 钉在 26.18.0，升级后 `app-builder-lib@26.18.1` 报 peer 不匹配——需要重新解析锁（或临时显式声明再移除）；② `frozen-gate` 的 R2 现在对这两个受管组件开了「同主版本 caret 且 ≥ 登记最低值」的升级口（`ALLOWED_NEW_DEPS`），跨主版本/降级/非 caret/其它 devDependency 改动仍拒。`app-builder-lib` 26.18.0→26.18.1 的 `templates/nsis` 逐文件一致：**安装器问题不要等上游模板，D-355 的修复全在项目自身**。`electron-updater` 已不在运行路径（只保留 legacy `app-updater.ts` 编译），别把应用内更新问题归到它头上。

76. **Windows 上「spawn 成功」与「PowerShell 真跑了」之间有两条静默失效路径**（D-355，本机实测）：① Node `spawn('powershell.exe', …, { detached: true })` 时 PowerShell 直接以 exit 0 退出且**完全不执行脚本**（DETACHED_PROCESS）；用 `cmd.exe /d /s /c start "" /B powershell.exe …` 才能既执行又在父进程退出后存活。② 长脚本用 `-EncodedCommand` 走 cmd 时，UTF-16LE→base64 会超过 cmd 8191 字符上限而静默失败；正确做法是把脚本写成 `.ps1`（**必须带 UTF-8 BOM**，否则 PS 5.1 按 ANSI 读中文乱码报错）再 `-File "…"`。③ NSIS 安装器是 32 位，`$SYSDIR\…\powershell.exe` 是 32 位 PowerShell，它 `Get-Process` 的 `.Path` 对 64 位进程为 `$null`（实测 count=0）——进程路径匹配必须用 `Get-CimInstance Win32_Process` 的 `ExecutablePath`。④ 等待器/安装器脚本只通过**环境变量**接收路径（`YTVDLT_INSTALLER` / `_APP_EXE` / `_TARGET_EXE` …），不要把用户目录拼进命令行。

77. **「进程查询失败」不是「没有那个进程」**（D-356）：`Get-Process` 一系查询既可能读不到路径（32 位 PowerShell 读 64 位进程的 `.Path` 实测为 `$null`），也可能整条查询失败（CIM 服务不可用、模块被策略拦截、权限不足），而两者的默认表现都是「查不到」——把它当成「目标已退出」就会在还有同路径子进程存活时启动安装器。**凡是要据此做不可逆动作的查询，都必须三态化**（命中 / 确认没有 / 无法确认），「无法确认」一律安全失败；`Get-CimInstance Win32_Process` + `ExecutablePath` 是本项目唯一认可的进程身份来源（本机实测 32 位宿主也能读到 64 位进程的完整路径）。终止前再按 PID 重读一次 `ExecutablePath`，否则 PID 复用会杀掉无关程序。**「路径读不到」的同名进程要整表重读一次复核**（`Get-CimInstance Win32_Process` 再取一快照按 PID 对表，不是逐 PID `-Filter`——后者在正常机器上先撞调用方超时，D-357 实测 37 s）；主进程 PID 只在同 PID 仍跑本安装 exe（或路径尚不可读）时才算「主进程存活」，被系统复用的 PID 不算。

78. **旧版本专属的迁移保护要写成显式版本清单**（D-357）：某个历史版本有缺陷时，用 `version < X` 这类区间判断会让之后所有版本永久背上它；正确做法是列出真正受影响的版本号，并写清「为什么、哪个历史行为导致、升级一次后为什么不再需要、以后怎么安全删掉」。版本比较一律走 `core` 的 `parseVersionSegments` / `normalizeVersion`，不要字符串比较；解析不出来时按「需要保护」处理（安全方向），不要静默放行。

79. **数据目录不能用「安装目录可写吗」来决定——那是把更新会重写的目录当成了用户仓库**（D-358）：旧逻辑写一个探针文件成功就把 NSIS 安装目录当 Portable 数据目录；只要用户装到可写路径（默认安装 / `AppData\Local\Programs` / 自定义 D 盘目录），配置、历史、账号就落在安装目录里，下一次 NSIS 更新重写 `$INSTDIR` 时全部丢失。三条铁律：① **运行形态由显式信号判定**——NSIS 安装版（无 `PORTABLE_EXECUTABLE_DIR`）一律 `%APPDATA%\YTVDLT`；Portable 仅由 electron-builder 便携启动器注入的 `PORTABLE_EXECUTABLE_DIR` 识别（可写则用便携目录，不可写回退 AppData 并记录原因）；dev 保持历史 AppData；**不要再让任何写探针成功的结果把普通安装版变成 portable**，也不要改 `appId` / `productName` / Chromium `userData`。② **旧数据只能在旧版本卸载之前由安装器复制出去**：`customCheckAppRunning` 确认旧程序退出后、`uninstallOldVersion` 之前调 `migrate-user-data.ps1`（electron-builder 模板 `installSection.nsh` 的顺序：`CHECK_APP_RUNNING` → `uninstallOldVersion` → `installApplicationFiles`；`!ifndef BUILD_UNINSTALLER` 保证卸载器不跑迁移）。脚本只「复制」绝不移动/删除源；先复制进暂存目录、逐文件比大小与 SHA-256，再合并进目标，最后才原子写 `user-data-migration.json`（带 `scriptVersion` + 清单）；任何非零退出（10 冲突 / 11 读写 / 12 校验 / 13 标记 / 14 源损坏或重解析点 / 15 参数）由 NSIS `SetErrorLevel 2` + `Quit` **中止安装**。③ **冲突绝不静默选一份**：目标已有不同字节的同名文件、目标 key 文件集是源的子集/超集、或完成标记属于另一个源目录 → 把两边白名单树完整复制到 `%APPDATA%\YTVDLT.migration-conflict-<时间>\source|target\` 并写 `report.txt`（只记相对路径/大小/哈希，绝不记 Cookie 密文或明文），退出 10 让安装中止等用户按报告处理；只有「全部一致」或「目标只有非关键可选文件」才允许合并。`work/`（`.part` 续传文件）、`auth-work/`、`updates/` 里的安装包本体不迁移——任务快照里旧的 `<安装目录>\work\<taskId>` 路径由 `task-request-repair.ts` 在 restore 时按形状重定位到当前 `<dataDir>/work`，**不要**把 `work/` 整目录搬进 AppData，也不要因此改任务重试语义（停机取消、手动重试、不自动续跑）。**不得**为省事把迁移放进 `customInit`（在进程检查之前、且卸载器/内层 UAC 实例都会经过）或旧卸载器之后。

80. **「还没出现第二条流」不等于「只有一条流要下」——但也不能对每条流都许诺「还有音频」**（D-359）：`bestvideo+bestaudio` 默认格式（`-f` 未传，`bv*+ba/b`）先跑一条 `video`-only 流、再跑 `audio` 流。D-345 只按「已观测到的流 ≥2」才画流明细，于是视频流阶段卡片只有一行 `50.9% · 已下载 533 MB · 17.6 MB/s · 剩余 0:29`，直到音频开头才突然冒出 `音频流 · 正在下载 7.5%`，用户会问「怎么又下了一个东西」。修正须同时守住四条：① **信号由主进程给**——DTO 可选 `awaitsAudioStream: true` 只在 Running + 已观测恰 1 条 `video` 流 + 请求还期待音频（`format.formatId` 为空即默认合并，或显式 `a+b`）时出现；显式单一 `137`（用户故意只要视频）、`muxed`/`audio`、已有两条流、非 Running、`request === null` 一律不给，**不要**仅凭 `streams.length === 1 && kind === video` 在 UI 猜（显式视频-only 会变成假承诺）。② **文案说事实、不借队列词**——第二行写「音频流 · 尚未开始」（en `not started yet`），不写「等待中/等待」（与「排队中」的槽位语义撞车）、不写「准备中」（已经承诺要下，而音频首字节只在视频结束后才开始）、不写假百分比；第一行沿用 D-345 的「视频流 · 正在下载 50.9%」/「视频流 · 已完成」。③ **一旦期待伴随流，展示就是多流口径**——`isMultiStream` 认这面旗，主行与速度/ETA 用「当前流 …」标签，绝不把视频流的字节/速度冒充任务总量；`streamRows` 在 pending 阶段返回两行，卡片为占位行写 `data-stream-kind=audio` / `data-stream-status=pending`（`task.streams[s]` 此时不存在，别直接取 `.kind`）。④ **刷新键要含形状**——`paintKey` 把 `awaitsAudioStream` 纳入（0→1 流与 1→2 流本来就会触发整卡重绘；`progressKey`/`patchStreamRows` 只改现有两行文本）。视频完成到音频首行之间的缝隙保持 `视频流 · 已完成 / 音频流 · 尚未开始`，音频首行到达后回落到既有 D-345 两行（`视频流 · 已完成 · 音频流 · 正在下载 x%`）。DTO 不加进 `tasks.json` 快照，旧 DTO 形状与静态 fixture 的 DOM 不变（e2e 基线无需重建）。

81. **子进程「已确认退出」之后，裸 PID 就不再是身份**（D-360）：`handle.done` settle 的前提是直接子进程已退出（`close` 或 `exit` 看门狗看到 `exitCode`/`signalCode`），此时再隔几秒调 `isAlive(pid)` / `process.kill(pid,0)`，在繁忙 CI runner 上会把**复用同一 PID 的无关进程**报成「本测试的子进程还活着」（`probe-output-limit` 9a 在 main 的 push run `50061777373` 真实发生；同 tree 的 PR run 全绿）。改这类测试：不要加大等待、不要删掉存活语义，也不要用裸 PID 做退出后探测——退出证据用 `handle.done` + `done.exitCode` + sentinel 未写出（子进程活到 5 s 会写文件），要证明 PID 复用安全就单独对 `killTree(pid, exitedChild)` 写用例（真实无关活进程持有该 pid，`killTree` 必须因 `childConfirmedExited` 立即返回 true 且不碰无关进程）。另外测试名必须与断言一致：9a 旧名里的「leaks no listeners」从未被断言，已改为只描述终止与 sentinel；监听器清理只在有界 `spawn()` 的 `finish()` 里（`node-process-port.ts`），别把退出验证冒充监听器泄漏验证。

82. **真实 Windows 进程测试的 `spawnSync.status === null` 是「没跑完」，不是业务结果**（D-363）：`spawnSync` 超时返回 `status: null`、`signal: SIGTERM`、`error.code === 'ETIMEDOUT'`；只看 `.status` 会把超时误报成「路径不匹配 / 无进程」。`tests/unit/installer-waiter.test.ts` 的全部真实 PowerShell 调用统一走 `runPowerShellProbe()`（保留完整 `spawnSync` 返回对象 + `kind: exit|timeout|spawn-error|signal` + 耗时 + PID/路径/stdout/stderr），`expectProbeStatus()` 只允许 `kind === 'exit'` 时比较退出码；失败信息必须带完整诊断，**不得**把超时或启动失败折算成 1/2 或普通断言差异。单进程精确探测 `buildExactProcessProbeScript()` 只按 `YTVDLT_TARGET_PID`（`[int]::TryParse` 且 >0）查一个 PID、`YTVDLT_TARGET_EXE` 必须非空，完整路径 `OrdinalIgnoreCase` 比较；0 匹配 / 1 PID 不存在或路径不同 / 2 输入非法或 CIM 失败或 `ExecutablePath` 读不到；**不要**把它扩大回全表 `Win32_Process | Where-Object`。生产等待器的 `Get-AppState` 必须继续全量枚举（主进程 + 同路径 Electron 子进程），**不得**替换成主 PID 单查。带 `Show-Warn` 弹窗的真实脚本用例：`spawnSync` 超时必须大于弹窗 30 s（现为 45 s）并断言真实退出码（缺失安装包 = 4），否则会在弹窗期间被 30 s 超时静默杀掉、测试却因只查日志而假绿。真实进程用例保持独立预算（单项 60 s / 每 spawn 15–20 s），不要整体改成串行或 Mock/skip。


83. **「更新成功」不等于「当前会话已切换」**（D-367）：覆盖层落盘 + `runtime-state.json` 记账只让**下一次启动**认这次更新。engine / ComponentUpdater / EngineUpdateService 若在启动时把有效路径当常量传死，同会话的下载仍跑旧 bundle、`check()` 会把旧版本当成 `installedVersion` 再报一次 `updateAvailable`（设置页回显旧版本）。因此有效路径必须经可重解析的提供器取值（`effective-engine.ts` + `enginePathProvider` / `pathProvider`），并在换件成功的回调里刷新；**刷新失败保持原值**（fail-safe），绝不把会话切到没验证过的路径。反过来，刷新解析出的答案仍由 `runtime-overrides.ts` 的纯判定给出——覆盖文件缺失/篡改/同版/旧版一律回退 bundle，不因为「刚更新过」就信任它。

84. **在途共享必须带代际，旧请求的清理与失败都不能碰新代状态**（D-370）：`SiteSupportService.invalidate()` 清缓存只让「迟到的旧结果不写回」，并不取消在途 Promise；`catalogInflight` 若仍是裸 Promise，更新后新请求会原样拿到旧引擎的结果。也不能只在 `invalidate()` 里置空——旧 Promise 的 `finally` 仍会无条件清槽、把新请求的在途槽一起删。正确形态：在途槽存 `{generation, promise}`，只允许同代共享；完成/失败清理按对象身份比对（`this.catalogInflight === entry`）才清；旧代失败分支也不得把 `catalogSlot` 置空（否则会抹掉新代已成功写入的有效缓存）。这类测试必须用手动 deferred Promise 控制完成顺序，不得靠 sleep 或延长超时。

85. **主进程改了失败语义，渲染层必须同步兑现**（D-371）：单项修复只在主进程改返回值、渲染层仍按旧假设走，等于没修。D-370 的三个失败返回都必须在 UI 侧落地——`auth-login-view.js::cancelLogin()` 仅在 `result.ok === true` 时 `hideBox()`，失败/reject/无桥都保留登录框与 `loginProviderId` 供重试（主进程 `dirtyPartitions` 同时保证脏 `persist:` 分区在 `start()` 开窗前必须先清成功）；`update-dialog.js::act()` 在 `result.ok === false && closeAfter`（`skip-version`）时不 `hide()`，用 `actionError` 在提示条展示错误并保留到下一次动作或关闭（非 `closeAfter` 的 install 失败仍按既有 `paint()` 语义）；`auth-panel.js::onRemove()` 对 `profileRemoved === true` 复用 `settings.auth.logoutPartial`，`ERROR_KEYS` 补齐 `AUTH_SESSION_CLEAR_FAILED`。以后给 `AUTH_*` / `APP_UPDATE_*` 增加新的失败形状时，主进程、i18n 键、UI 错误映射三处一起改。

86. **`ipc-bridge.js` 的白名单必须等于 `IPC_CHANNELS` 全集**（D-371）：渲染端白名单是靠人工追加的，只登记「当前页面用到」会漏掉 31 项，调用方走 `YTVDLT.bridge.invoke('SETTINGS_GET')` / 认证 / 应用更新等符号名时被静默 `command-not-allowed`（与「按钮点了没反应」同一类故障）。两表（`ALLOWED_COMMANDS` + `CHANNEL_STRINGS`）必须与 `shared/src/ipc.ts` 的 `IPC_CHANNELS` 全集一一对应，wire 串逐字相等；`ui-shell-family.test.ts` 既有全集相等断言，也有逐条 invoke 的 wire 串断言，新增共享通道时同步加两表（不要只改 shared）。

87. **格式选择只接结构化选择，不接格式表达式**（D-372）：`MediaFormat.url` 是签名 CDN 链接，白名单投影 `core/src/format-preview/project.ts` 构建全新对象，渲染层永远拿不到 `MediaInfo`；票据由 `FormatPreviewCache` 独立持有（与字幕票据互不代替），URL 绑定、5 min TTL、单次消费。渲染层只发 `formatPreviewId` + `videoFormatId` + `audioFormatIds`，`m5-download-start.ts` 在站点预检之后消费票据、按账号一致性 + 成员资格 + 组合规则硬拒绝（未知 id 返回 `FORMAT_SELECTION_INVALID`，不复用下载阶段的 `FORMAT_UNAVAILABLE`），再经 `selectFormats()` 产出五域补丁；`applyFormatChoice()` 的 `formatPatch` 分支拥有最高优先级，预设置不得把 `formatId` / `extractAudio` 清掉。**未确认选择时 `getSelection()` 返回 `null`，默认下载 payload 与 argv 逐项不变**；新增 UI 组件必须在 live 模式懒加载，静态预览零新增 DOM（保住冻结基线）。

88. **在途探测槽必须「settle 即清」，失败也不许留尸**（D-373）：`FormatPreviewService` 的 in-flight 去重表若只在「最后一个 waiter 离开」时才删槽（`leaveProbe`），探测抛错时 `joinProbe` 先 reject、`preview()` 的 `key` 还是空串，清理永远不执行——那条**被拒绝的 Promise 永久留在表里**，之后同账号同 URL 的每次预览都直接继承旧失败，重试再也打不出去。正确形态：槽在建的时候就挂上 `runProbe(...).finally(按 token 身份删自己)`，成功或失败都在 settle 那一刻清槽；`leaveProbe` 只负责「最后一个 waiter 放弃时 abort」的兜底。字幕预览 `SubtitlePreviewService.probeKeyed` 用的是同一形态（finally 里按 Promise 身份 `delete`），新增任何带 in-flight 去重的预览型服务照抄它，别照抄 `FormatPreviewService` 旧版。

89. **渲染层的拒绝码映射必须按「谁的错误」分流**（D-373）：`format-picker.js::onEnqueueResult` 旧逻辑是「`enqueued !== true` 且已有确认 ⇒ 一律判成格式过期」——站点预检拒绝（`SITE_UNSUPPORTED`）、预检取消、IPC 传输错误都会把真实的拒绝原因盖成「格式预览已过期」，还把**并未消费的票据**当成作废清掉。现在只有 `format-picker-dom.js::TICKET_DEAD` 列出的格式票据/格式业务拒绝码才清确认并返回提示；其他拒绝返回 `null`，把话语权交回 `enqueueFailureText()` 显示真实原因，确认保留可重试。另：格式/字幕票据与「表单」三者的消费顺序是 `站点预检 → 格式票据 → 字幕票据`，任何**与票据无关的拒绝**（如音频派生选择 + 字幕内嵌）必须在消费前判掉，否则会白烧一张一次性票据。**新增拒绝码要同时回答两个问题：它是否证明格式票据已死？该由哪个 picker 说这句话？**（D-378 补全：格式票与字幕票**共用 `PREVIEW_*` 码**，只看 code 分不清是谁的票——`DOWNLOAD_START` 的票据级拒绝现在带 `ticket`（`format` / `subtitle` / `enqueue`）与 `spent`（本请求已消费的票据列表）；两个 picker 都只处理自己票据的拒绝，自身票据已消费的非本票拒绝只静默清掉过期确认、返回 `null` 让页面显示真实原因，未消费的票保持确认不动；字幕组件与格式组件同一套规则。）

90. **跨 `await` 的共享状态写必须串行，跨 config 域的一次保存必须一次原子写**（D-380）：`AuthLoginService` 的 `complete()` 跨 `readCookies` / HTTP probe / `saveLoginProfile` 三个异步步骤，只靠入口检查 `active` 挡不住 `cancel()` 在中间清分区并报「已取消」——随后 `complete()` 仍把已放弃会话的 Cookie 写进 Vault。所有触碰 `active` / 登录分区的操作（`start` / `complete` / `cancel` / `logout` / `deleteAccount`）必须走同一条永不 reject 的 Promise 串行队列；`ConfigStore` 的 `setDomain()` 只保证单域 persist-first，一次 IPC 保存同时写 `network` 与 `general` 时两次调用会在第二次写盘失败后留下半应用状态，必须用 `setDomains()` 一次 `persist` 落两域；`TaskQueue` 写失败回滚内存后必须再对账一次磁盘（写队列里可能还有已定格旧投影的写入），但**不要**把投影挪到写执行时——那会破坏 D-163「快照内容定格在触发写的状态」的契约。判断同类问题：找「入口检查 → 多个 await → 落盘/写凭据」或「一次用户操作 → 多次 `setDomain`」的形状，别只看单步是否原子。

91. **自动重试是运行时计划，不是任务状态，更不是第二个任务队列**（D-381，D-382 补齐生命周期）：不要新增 `Retrying` / `WaitingRetry` 状态（保持 7 态 13 边），也不要把计划写进 `TaskRecord` / `tasks.json`（重启会复活定时器，违反 D-209），也不要另写一份「重置字段后重新入队」——必须复用 `restartTask`（内部统一走 `restart()` 的转移与 D-107/D-115/D-345 重置、保留 mediaInfo/request/auth 绑定）。定时器回调必须以 plan 对象 identity + 记录状态 + 错误码三重校验后才动作，否则迟到的旧回调会启动已删除/已被手动重试/已被重新排程的任务；计划只在 `running` 槽位释放后的 `run()` finally 里 arm，绝不能在 `sleep()` 里占槽。计数在排程时消耗，只有手动重试/成功/取消/删除/重新入队才清零。**三个容易漏的边（D-382 审计教训）**：① 退出清理必须先 `disposeAutoRetry()` + `pauseIntake()` 再 `cancelRunningTasksForShutdown()`，否则等待重试的 Error 任务若在退出窗口内到期会拉起新的 yt-dlp 孤儿；② 自动重试决策是 run 收尾的异步结果，监听方（如自动关机）不能把 `state-changed → Error` 当最终失败，必须等 `auto-retry` 生命周期事件，并把 waiting/requeueing 当「队列未完成」；③ 倒计时秒数属于 `progressKey` 的原地 patch，不属于 `paintKey` 的整表重绘键。

92. **暂停不是取消：意图由队列记，不由引擎猜；`Paused` 不许伪装成别的状态**（D-383）：引擎对「被 `taskkill /T /F` 杀死的进程」只发一条 `canceled` 事件，它不知道是暂停还是取消——`pauseRequested` 必须在杀进程**之前**写入，`run()` 只在记录仍为 `Running` 时才转 `Paused`（`cancel()` 可以把 `Paused` 再转 `Canceled`，显式取消胜出；正常完成抢占时走 `Completed`）。`handle.cancel()` 返回 false 时**不得**设置 `Paused`：保持 `Running` + 槽位，意图标记留着，等进程真正退出后诚实落为 `Paused`。`pause()` 要等 `run().finally` 里快照写入的 `{state, persisted}`，写失败必须报错（`persisted=false`）。`resume()` 是独立实现：不改 taskId/request/tempDir/`.part`，不调用 `restartTask`（那会清掉断点语义并允许错误重试），只清运行期进度（D-107 精神：不把暂停前百分比当新一轮实时进度），`Paused→ReadyWithInfo→FIFO`（禁止 `Paused→Running` 直边）。`settleAutoRetryAfterRun` 的 `Paused` 分支必须清 `autoRetryRuns` 与全部计时器/计数且不排程——等待重试的 Error 任务与用户暂停是两回事。**yt-dlp 的 `.part` 落盘粒度**：随包 2026.12.12 实测约每 256 KiB 刷新一次磁盘（`0 → 261120 → …`），在这之前暂停会留下 0 字节 `.part`（数据没丢，本来也还没落盘）——写 L2 测试或编写 UI 文案时不要承诺「暂停必有非零字节」，复现请用 ≥300 KB 且节流到暂停点之后仍有 ≥1 s 余量的夹具。`restart()` 对 Paused 必须拒绝，别让 UI 把「重试」当「继续」。
93. **更新安装包续传：只信验证过的偏移与身份，任何「拿不准」一律回退完整重下**（D-384）：`.part` 存在不等于可续传。续传前必须过 `parseResumeMetadata`（schema/版本/资产名/原始 URL/大小/发布端 SHA-256 全等，且至少有强 ETag 或 Last-Modified；`W/` 弱 ETag 拒收）+ `.part` 实际长度 === `downloadedBytes`；任一不符丢弃重下。**只存原始 asset URL，不存 302 后的 CDN 签名 URL**（会过期、属凭据）。响应处理三原则：**206** 校验 `Content-Range` 起始/末尾/总长、Content-Length 与验证器冲突，任一失败禁止追加；**200 绝不追加**（服务器忽略 Range 或 If-Range 失败时截断 `.part` 从 0 重写）；**416** 只有本地长度已等于声明总长才走完整性校验，否则丢弃并**最多一次**从零重试。恢复前用独立句柄流式重算已有前缀哈希（不信任 checkpoint）；checkpoint 每 ~2 MiB / 1 s 一次（fsync + 原子元数据）。暂停保留 `.part`+元数据，取消删除两者，网络中断保留一致部分后抛出——**不要**把「paused」当错误，也不要在 error 上伪装 paused。staging 基名必须稳定且按身份哈希隔离（`<safeName>.<hash16>.download`），新版本不得复用旧 `.part`；`ready`/`install` 只认校验通过并已发布到 canonical 名称的文件。旧一次性注入通道（`deps.downloadInstaller`）保留给既有离线测试，不要为统一两条流改动其行为。

分诊顺序与这些坑的对应关系见 §4；**§4 给顺序，本节给原理，不重复叙述事故经过**。

---

## 10. 已知未完成（接手时别当成 bug）

| 项 | 位置 |
|---|---|
| **D-355 应用内升级链真机验证未做（P0 未关闭）**：代码 + 单测 + NSIS 宏本地实测（env 传递/精确路径探测/定向终止）已完成，但尚未打包、未用真实 0.3.4/0.3.5/新版本走「检查更新→下载→安装→退出→安装器→升级→新版本启动」；打包后须检查最终安装器与内嵌卸载器脚本都注入本版 `installer.nsh`。**无真机升级证据不得宣称已解决** | `docs/DECISIONS.md` D-355；`apps/desktop/src/main/app-update-staging.ts`、`installer-waiter.ts`、`build/installer.nsh` |
| **D-356 等待器 CIM 改造未在打包版验证**：脚本与真实 Windows 进程单测已完成（主进程退出后同路径子进程仍在、其它目录同名实例不被等待也不被杀、CIM 失败安全失败、PID 复用复核、32 位宿主读得到完整路径），但等待器在**打包版**里面对的是安装版 exe 路径与真实 Electron 多进程，全链路与「PowerShell 被策略拦截 / 只读安装目录 / 无痕路径」组合未走查 | `docs/DECISIONS.md` D-356；`apps/desktop/src/main/installer-waiter-script.ts` |
| **D-357 历史升级预检未在真机验证**：预检只对 0.3.5 / 0.3.6 生效，要证明「另一个安装目录仍有实例时确实中止升级」必须用**真实旧版安装**走一次升级（本轮不打包、不安装）；预检的拒绝文案是主进程中文句子，en 界面未接映射（同 §10 既有那条） | `docs/DECISIONS.md` D-357；`apps/desktop/src/main/legacy-upgrade-guard.ts`、`adapters/process-inventory.ts` |
| **D-358 用户数据迁移未打包 / 未真机走查**：`migrate-user-data.ps1` 的全部路径只在**隔离临时目录**用真实 Windows PowerShell 5.1 跑过（完整迁移、冲突备份、失败重试、幂等、连接点、脚本损坏、跨版本数据形状）；**未打包、未编译 NSIS 宏、未在真实 0.3.5 / 0.3.6 安装版上走「安装器 → 旧程序退出 → 迁移 → 旧卸载器 → 新版本启动」**，也**未验证**真实 `$INSTDIR`/`$APPDATA` 下 PowerShell 被策略拦截时的弹窗体验、旧卸载器清理 `$INSTDIR` 后是否还有残留引用。打包后须按 D-358 的验证清单逐项走并在真实升级前**备份 `%APPDATA%\YTVDLT` 与旧安装目录**。**无真机升级证据不得宣称「升级不丢数据」** | `docs/DECISIONS.md` D-358；`apps/desktop/build/migrate-user-data.ps1`、`build/installer.nsh`、`apps/desktop/src/main/data-dir.ts`、`startup/environment.ts`、`task-request-repair.ts` |
| M3 播放列表选择对话框仍读录制 fixture、确认不创建任务（D-38 冻结保留）；**真实播放列表批量入口另见 §3「播放列表批量下载」**，两条链路互不替代 | `ui/src/pages/queue/playlist-batch.js`、`ipc-gateway.ts` |
| M3 逐格式选择对话框仍读录制 JSON（`PROBE` 是 fixture，冻结基线保留）；**生产逐格式选择已接入队列页 live 面板**，两条链路互不替代 | `ui/src/dialogs/`、`ui/src/formats/`、`main/format-preview-service.ts` |
| **D3：失败卡片「重新选择格式」链路未开工**（D-374 裁定：后续独立需求，不纳入任务 4 验收）；现状只有错误提示 + 「重新获取格式列表」 | `ui/src/formats/format-picker.js`、`docs/DECISIONS.md` D-372 §11 D3 / D-374 |
| **格式选择器安装版真机验收 Pending**（D-379 证据收口）：源码、自动化与 GitHub CI 已验证（基线 `main` @ `dbdf45f`，D-370 / D-372 / D-373 / D-374 / D-378 的用例全绿），但**未在打包安装版窗口对真实站点点击格式面板、未做真实下载**；Windows 安装版 15 项人工验收清单与逐项 Pending 状态见 `docs/FORMAT-PICKER-ACCEPTANCE.md`。**未执行并回填真机清单前不得宣称真机已验证**；仓库内既有 `dist-0.3.8/` 早于 D-378，不得替代基于当前基线的重新打包 | `docs/FORMAT-PICKER-ACCEPTANCE.md`、`docs/DECISIONS.md` D-372 / D-373 / D-374 / D-379 |
| **`acceptance.mjs --milestone M5` 的守卫式 vitest 复核「待确认」**（D-374）：本轮实测 `REJECTED`（`RESULTS_FAILED_TESTS` / `SUMMARY_MISSING` / `GUARD_MARKER_ABSENT`，`guardTripped:false`）；守卫与脚本本轮未改，待先在基线提交上复核；**不得删改或弱化守卫**；报告的 `allGreen=false` 另含 3 条既有 SKIPPED（按规则不改判） | `scripts/lib/vitest-run.mjs`、`scripts/acceptance/m5.mjs`、`reports/vitest-guard.json` |
| 错误报告里的 `Engine: unknown`（展示缺陷） | `core/src/error-report/` |
| 干净机验收、部分 `SKIPPED` 验收项（按规则不改判） | `docs/M5-VM-CHECKLIST.md`、`scripts/acceptance.mjs` |
| 托盘菜单与 NSIS 安装向导未双语；托盘右键无「设置/关于」 | `apps/desktop/src/main/tray.ts` |
| M3 弹窗里 JS 拼接的文案可能中英混排 | `ui/src/i18n/messages.js::PHRASES` |
| 便携版不参与自更新（只认 `Setup` 资产，`-portable` 被打 0 分） | `core/src/app-update/release.ts::selectInstallerAsset` |
| 后处理（合并/转码）阶段没有速度与剩余时间（引擎不报 `speed`） | `ui/src/pages/queue/queue.js::progressText` |
| 应用更新没有差量下载，每次整包（约 216 MiB） | `apps/desktop/src/main/adapters/http-download.ts` |
| 删本地文件、只读目录安装的在线下载，仍待目标环境真机复测 | §4 分诊表对应行 |
| **`work/<taskId>` 的非空孤儿**：记录删除时会回收（D-291 四道守卫）；但**没有记录**的孤儿目录（快照损坏、手工动过数据目录）启动清扫只删空目录，非空的需人工处理——不自动递归删除是刻意的（判不了归属就不删） | `apps/desktop/src/main/task-temp-cleanup.ts`、`docs/DECISIONS.md` D-291 |
| **验证阶段取消会留下完整媒体文件但没有历史记录**：取消即终态（D-209 有意如此，取消后再去删文件比留下文件更危险），卡片可「打开文件」或手动重试；同理**队列满载时退出再启动，等待中的任务需逐个点「重试」**，启动不自动续跑是 M4-3 的验收口径 | `core/src/task-queue/task-queue.ts::canceledMeanwhile`、`ui/src/pages/queue/queue.js::actionsFor`；口径见 D-209 |
| **跨卷的中间文件落点未实测**：本机只有 C:，`resolveDownloadTempDir` 的跨卷分支只经过单元测试 | `core/src/path-resolver/volume.ts` |
| **字幕边界**：独立字幕重试、内嵌保留 MP4、同语言人工/自动分别下载未实现 | `core/src/task-queue/task-queue.ts`、`core/src/decision/download-plan.ts`、`core/src/subtitle-planner/subtitle-choice.ts`；验收口径见 `docs/DELIVERY-REPORT.md` 已知边界 3–5 与 D-132 |
| **URL 预检与「支持的网站」只在 main 进程边界验证过**：真实站点已在线跑通（播放列表 20/20 + 3 条下载、自动字幕内嵌、预检对 YouTube 返回 `SUPPORTED`），但**没有在真机 Electron 窗口里点开面板**，也**没有用真实 Cookie 跑过「预检与下载同配置」的正向对照**（proxy 那一路已实测，`cookiesFile` / `userAgent` 只有单测透传证明） | `main/site-support-network.ts`、`main/site-precheck-gate.ts`；口径见 D-135「未覆盖」 |
| **更新器首次下载没有独立可信签名基准**：信任根是 TLS + GitHub 域；发布端缺 `digest` 时本地 `.sha256` sidecar 只保证「后来没变」，不认证首次来源 | `main/app-update-service.ts`、`main/adapters/http-download.ts`；口径见 D-137「未覆盖」 |
| **IPC / 导航边界未做真机窗口验证**：sender、主 frame、`will-navigate`、`setWindowOpenHandler` 目前只有假 Electron 单测；打包后真机点一遍待业主指令（铁律 9） | `main/bootstrap.ts`、`tests/unit/ipc-trust-boundary.test.ts` |
| **打包版关窗直接退出，「关闭到托盘」未生效（P2 · 存量，0.3.1 发布候选真机首测暴露）**：空载与下载中各实测均退出（进程表 4 次确认，stderr/日志零线索）；已排除捆绑 close handler（asar 内与源构建逐字节一致）、asar 图标路径 `new Tray()`（同版本二进制正/反斜杠路径实测均可建）、surface 键名、EMPTY_STATS 兜底。结论：打包运行时托盘创建 try 块内静默失败，而 **D-60 的 catch 不打日志掩盖了现场** → `trayReady=false` → close 按兜底放行为退出。0.3.0 及之前从未真机验证此行为，非 0.3.1 增量回归。**代码层修复已落（D-220）：托盘创建失败逐次写 JSONL 错误日志（scope `tray`，含完整 stack）+ exe 图标回退重试一次，D-60 兜底语义未动；复核加固（D-224）：日志 sink 双保险（同步 throw / Promise 拒绝都吞 + console 最小摘要不回打 fields）、buildTray 中途失败先销毁半成品再重抛；待新构建真机复现，日志将直接给出根因** | `main/bootstrap.ts` 托盘 try 块、`main/tray.ts::shouldHideToTray`；真机验证记录见 `DELIVERY-REPORT.md` 0.3.1 节 |
| **本轮加固缺在线 / 安装包证据**：HTTP 逐跳、有界读取、IPC 边界全部是离线受控测试（127.0.0.1 + 假 Electron）；真实站点预检六态矩阵与 Windows 安装包验收需业主放行国际网并点名打包（铁律 9） | `tests/unit/http-network-boundary.test.ts`；口径见 D-137「未覆盖」 |
| **日志页（task-log）在 live 模式没有注入器与导航入口**：`__YTVDLT_TASK__` 只有读取方、无注入方，「复制日志」暂无真实用户路径（D-178 已保证接线后即可用） | `ui/src/pages/task-log/`、`scripts/e2e-cases.mjs` |
| **主进程拒绝/失败文案（文件删除、打开、D-203/D-204/D-207 新句）未接英文 UI 映射**：en 界面经 `result.message` 原样显示中文（既有 code→i18n 映射已覆盖 D-137 预检三码与 D-254 的 `PRIVATE_DIR_UNRESOLVABLE`——D-260；其余主进程新句仍缺） | `apps/desktop/src/main/m5-channels.ts` 文案常量、`packages/ui/src/i18n/messages.js`、`packages/ui/src/pages/queue/queue-model.js::enqueueRefusalKey` |
| **文件权限的 TOCTOU 竞态、真实文件符号链接、UNC 管理员共享：登记为未测边界**（能力门显式 skip，不写抖动测试假装覆盖；junction 全矩阵与 realpath 已真实 fs 实测） | `tests/unit/win-fs-link-security.test.ts` 头注、D-206/D-207「未覆盖」；Electron 真进程 `shell.trashItem` 亦未端到端实测 |
| **更新链路的代理 / TUN / Fake-IP 兼容性未在真实代理环境验收**：系统代理 / HTTP(S) / SOCKS / PAC / WPAD / TUN / Fake-IP 的端到端、407 代理认证、CDN 多跳重定向、安装包流式下载与取消，全部待项目负责人在真机确认；**离线单测已有**（`tests/unit/electron-update-network.test.ts`，覆盖代理解析含 SOCKS 写法、重定向守卫、Session 单飞与失败重试、login 只答匹配代理），但**只覆盖本层判定，不覆盖真实网络**（D-228） | `main/adapters/electron-update-network.ts`、`main/electron-entry.ts`；口径见 D-214「未覆盖」 |
| **无痕下载只在单元层走通过**：开关 → 请求 → 计划 → 产物封链根的链路已有用例，但打包版真机没点过一次（需业主放行国际网并点名打包，铁律 9） | `m4-defaults.ts::readDefaults`、`path-resolver.ts::buildOutputDir`；口径见 D-229「未覆盖」 |
| **更新目录的隔离包不自动清理**：`.replaced-*` / `.rejected-*` 会在多次换版后累积（只移除、不删除是刻意策略） | `app-update-service.ts`；口径见 D-233「未覆盖」 |
| **任务实际使用的凭据来源仍未在队列展示**（A2 只落数据层）：设置页「账号与认证」已显示**每个账号**的来源（手动导入 / 应用内登录，D-346），但队列卡片与详情页仍不显示**这条任务**用的是哪个 Profile 或 Legacy | `packages/shared/src/task.ts::TaskRecord.auth`、`apps/desktop/src/main/m5-contracts.ts`（DTO 投影）、`packages/ui/src/pages/queue/`；口径见 D-343「未覆盖」⑤ |
| **三站已登记，但「能登录成功」未证实**：`AUTH_PROVIDERS` 登记了 `vimeo` / `bilibili` / `youtube`（D-348），来源来自隔离会话实测；但**没有用真实账号走完一次登录**——探针只到登录页加载与导航观测，没提交凭据、没导出过真实会话。因此「登录后能取得哪些 Cookie」「能换到哪些额外格式」「会话多久过期」全部未验证，**不得声称某站已验证可用** | `apps/desktop/src/main/auth/auth-provider-registry.ts`、`adapters/electron-auth-session.ts`、`adapters/auth-validation-probe.ts`；探针 `reports/l3-probe/auth-site-probe.cjs`（`.gitignore` 忽略，与 `ui-drive.mjs` 同约定）；口径见 D-348「未覆盖」①–④ |
| **公共后缀快照会过期**（D-349 / D-364）：`packages/core/src/net/public-suffix.json` 是 2026-12-19 重新生成的快照（含非 ASCII 规则的 Unicode 与 punycode 双形态）；上游新开的二级注册局在被重新生成前不会被识别，那段时间里这类新公共后缀仍可当授权域。`--check` 只验形状与 400 天年龄，**不比对上游**；重新生成要联网跑 `node scripts/update-public-suffix.mjs` | `packages/core/src/net/public-suffix.ts`、`scripts/update-public-suffix.mjs`；许可与来源见 `docs/THIRD_PARTY_NOTICES.md` §2；口径见 D-349「未覆盖」① |
| **取消登录会清掉站点会话**（D-349）：这是刻意行为（「取消」= 放弃这次登录），代价是误点后要重新输密码；已保存的 Profile 不受影响。打包版上**未真机验证** `session.clear()` 紧跟 `close()` 的稳定性 | `apps/desktop/src/main/auth/auth-login-service.ts::cancel`；口径见 D-349「未覆盖」④⑦ |
| **A3 未做真机验证**（铁律 9）：登录窗口、`persist:` 分区、`clearStorageData` / `clearCache` / `flushStore`、探测请求都没有在打包版跑过一次；探测走 Node 栈、不走系统代理，需要代理的站点会得到 `site-unavailable`；D-348 的探针用的是开发树里的 Electron 45.2.2，不是 `dist-*` 安装版 | 同上；口径见 D-346「未覆盖」②⑤、D-348「未覆盖」⑥ |
| **A4 的条款结论已被 D-348 修正**：D-347 曾以「条款禁止自动化访问 / 下载 / 绕过安全功能」为由把三站全部排除；D-348 改判为**四环节口径**（本人登录 → 导出本人 Cookie → 引擎带 Cookie 发正常请求 → 站点按账号状态返回或拒绝），①②③ 属功能本身、④ 是最终结果，站点拒绝就如实报失败。**仍然禁止的是绕过**（DRM / 付费墙 / 验证码 / 反机器人 / 地区与年龄限制 / PO Token）。**手动导入对某站是否有效仍未实测**（需要真实账号） | `apps/desktop/src/main/auth/auth-provider-registry.ts`（已登记三站）；条款原文见 D-347，改判理由与实测证据见 D-348 |

| **视频暂停 / 续传的安装版真机人工验收未做（D-383）**：源码、L0 单测（`task-pause-resume.test.ts` 25 项）与 L2 真实 yt-dlp 离线测试（`pause-resume-local.test.ts`）已通过，但**未在打包安装版 Electron 窗口**点按队列页／详情页暂停按钮、验证 kill 失败提示、重启后恢复与多任务并发场景 | `packages/core/src/task-queue/task-queue.ts`、`packages/ui/src/pages/queue/queue-card.js`、`docs/DECISIONS.md` D-383「未覆盖」 |
| **暂停后 `.part` 可能为 0 字节（随包 yt-dlp 约 256 KiB 落盘粒度）**：在第一次刷盘前暂停不会留下可续字节（数据未丢，续传从 0 开始）；真实大文件通常远超阈值，但 UI/文档不得承诺「任何时刻暂停都有非零部分文件」 | `resources/runtime/win-x64/yt-dlp.exe` 行为、`docs/DECISIONS.md` D-383「未覆盖」② |
| **更新续传未在真实 GitHub/CDN 与 Electron `net.request()` 代理环境验收（D-384）**：本层只经本地 HTTP fixture + `openResponse` seam 验证 206/200/416 与验证器逻辑；真实 CDN 对 `Range`/`If-Range` 的行为、302 跳转后头部保留、安装版 GUI 暂停/继续/取消/重启发现均待业主真机确认 | `apps/desktop/src/main/adapters/http-download.ts`、`app-update-service.ts`、`docs/DECISIONS.md` D-384「未覆盖」①②③ |
| **未发布的遗留部分文件不主动清理（D-384）**：用户跳过该版本或升级后，旧版本目录里的 `*.download.part` / `*.resume.json` 不会自动删除（与既有 `.replaced-*` 同类边界；未完成文件绝不进入安装流程） | `app-update-service.ts::stagingTargetOf`、`docs/DECISIONS.md` D-384「未覆盖」④ |

> 这张表会随开发推进变短。**完成一项就删一行**，不要留着写「已做」——那是本手册最容易腐烂的地方。
>
> 已删除的行（留存最近一次的移除记录，便于回溯）：
> - **「`main` 未启用强制 CI 门禁」** —— 业主已于 2026-11-13 在网页端开启（D-172 记录了首次实测拦截：直推 `main` 返回 GH013，必须走 PR + required check）；规则现状见 §7.1。
> - **「最低画质」是空选项** —— 由 D-133 修复（`RESOLUTION_QUALITIES` 补 `lowest → '+res'` 相对排序，绝不硬编码分辨率）。
> - **「URL 预检未做真实站点验证」的「未验证」部分** —— 由 D-135 在线补跑（`npm run test:online` 2/2、预检对 YouTube 实测 `SUPPORTED`）；该行**没有整行删除**，因为「真机窗口 / 真实 Cookie 对照」仍未做，改为上面那一行。
> - **「DNS 重绑定未防护」** —— 由 D-143 关闭（每跳解析全部地址 → `allowResolvedAddress` 逐个校验 fail-closed → socket 钉扎在已验证地址上，TOCTOU 窗口消灭）；残余局限（resolver 被控持的解析投毒、`allowAnyHttpUrl` 无地址钩子、无真实外网实测）见 D-143「未覆盖」。
> - **「自更新会清空便携模式数据（NSIS 清空 `$INSTDIR`）」** —— 由 D-358 关闭：NSIS 安装版用户数据固定到 `%APPDATA%\YTVDLT`，安装器在旧版本卸载前运行 `migrate-user-data.ps1` 把旧安装目录数据迁移过去；Portable 仍用自己的便携目录且不参与自更新。真机升级验证见 §10 的 D-358 行（未做前不宣称升级不丢数据）。

---

## 11. 文档索引与检索

| 想了解 | 看哪份 |
|---|---|
| **AI 工具入口（为什么接手者应当先读本手册）** | 仓库根 `AGENTS.md`——**只做路由**：指向本手册 + 三条最易踩的规则（不许回填 / 出修改文件清单 / 改行为留决策）。它不承载规则，冲突时以本手册为准 |
| **版本流水（某版改了什么）** | `docs/CHANGELOG.md` |
| **给外部看的产品门面（安装 / 构建 / 功能）** | `README.md`（英，默认）与 `README.zh-CN.md`（中，镜像）；截图在 `docs/assets/` |
| 做过哪些决策、为什么 | `docs/DECISIONS.md`（最新编号看 `handoff-check.mjs` 输出） |
| 构建产物考据 / 淘汰版本 | `docs/BUILD-HISTORY.md` |
| 对业主的交付口径 / 验收结论 | `docs/DELIVERY-REPORT.md` |
| 打包步骤与环境 | `docs/BUILD.md` |
| 验收口径、架构演进、里程碑交接 | `docs/ACCEPTANCE.md`、`ARCHITECTURE-*.md`、`M*-HANDOFF-*.md` |
| 历史报告 `docs/*-REPORT.md` | **可能已过期**，只作线索，不作结论 |

```bash
grep -rn "ytvdlt:task:action" apps packages        # 某个 IPC 通道的实现
grep -rn 'data-action="cancel"' packages/ui/src    # 某个按钮的绑定
grep -rn "ARTIFACT_INCOMPLETE" packages            # 某个错误码从哪来
grep -n "D-89" -A 20 docs/DECISIONS.md             # 某个决策为什么这么定
sed -n '1,80p' packages/core/src/config-store/defaults.ts   # 默认配置项
node scripts/check-layering.mjs                     # 有没有偷偷 import node 内建
```

**冷启动**：跑 §1 三条自证 → 读 §4 分诊表 → 读 §3 找到被指派功能的文件 →
跑 `handoff-check.mjs` → 需要真机时按 §7 第 6 步打包。不要通读全仓，也不要通读历史报告。

### 代码仓库与上传

- 公开仓库：`https://github.com/yechenliao0820/YTVDLT.git`；默认分支 `main`；remote 名 `origin`；
  **长期工作分支 `dev`**（§7.1，2026-11-14 业主定规）。
- **不要主动推送**（铁律 12）。维护做完先本地交付并等指令；业主说「上传仓库」后再执行。
- 上传方法（固定 `dev`，不再为每一轮改动新建分支）：

  ```bash
  git remote -v                                  # 先确认 origin 指向上面的地址
  git fetch --prune                              # 开工先同步：PR 合并后 main 会前进
  git checkout dev
  git merge --ff-only origin/main                # 干净工作树上把 dev 追到最新 main
  git status --short                             # 看清楚本次要提交什么
  git add -A && git commit -m "<改动摘要>"        # 更新内容写进 commit message，不靠分支名表达
  git push -u origin dev                         # 只推 dev；直推 main 会被 GH013 拒
  ```

  首次需 GitHub 授权，之后凭据由 Git Credential Manager 缓存。
- 推送前体检：确认没有大文件（单文件 > 50 MB 会被拒）、密钥 / token 误入、以及
  `.gitignore` 是否仍覆盖 `node_modules/`、`dist-*`、`_to-delete/`、随包 exe、`reports/`。
- 上传后把**仓库地址、分支 `dev`、本次提交号**，以及 GitHub 回显的 PR 入口
  `https://github.com/<owner>/YTVDLT/pull/new/dev` 写进回复交给业主／下一位；
  **PR 由业主自己创建，AI 不代开、不代合并**；发布二进制 Release 同样等业主明确指令，
  产物在 `dist-<version>/`。

### 发布 Release（0.2.5 起实测路径）

本机**没有 `gh` CLI**（`gh: command not found`），发布走 GitHub REST API，凭据复用
Git Credential Manager 里那份（`git credential fill` 取 `password`，只在 shell 变量里用，不要打印）。

**打包前先补本版说明（D-287）**：把这一版的用户可见变更写进
`packages/ui/src/pages/settings/release-notes.js`——同一版本一条，`zh` / `en` 各一段（结尾附验证结论），
版本号写纯 semver。设置页「应用本体 → 本版更新内容」直接读它，离线可看、可反复打开；
不补的话该面板只会显示「此版本没有附带更新说明」。Release body 与它应当同源，改一处记得改另一处。

```bash
CREDS=$(printf "protocol=https\nhost=github.com\n\n" | git credential fill)
TOKEN=$(printf '%s' "$CREDS" | sed -n 's/^password=//p')

# 1) 建 release（body 是英文 markdown；tag 由 target_commitish 指向 main 头）
#    POST https://api.github.com/repos/yechenliao0820/YTVDLT/releases
#    {tag_name: v<ver>, target_commitish: main, name: "YTVDLT <ver>", body, draft:false}

# 2) 传资产（顺序：latest.yml → blockmap → exe，小文件先上）
#    POST https://uploads.github.com/repos/<o>/<r>/releases/<id>/assets?name=<URL编码名>
#    -H "Content-Type: application/octet-stream" --data-binary @"<本地文件>"

# 3) 校验
curl -s -H "Authorization: Bearer $TOKEN" .../releases/latest   # 应用真实读取的接口
sha256sum "dist-<ver>/YTVDLT.Setup.<ver>.exe"                   # 必须等于资产 digest
```

**发布后的三条硬校验**（缺一条就不算发完）：

1. `releases/latest` 返回新 tag，且资产里 `digest` 非空；
2. 本地 exe 的 `sha256sum` 与资产 `digest` 逐字符相同（证明上传字节未损坏）；
3. `git fetch --tags` 后 `git rev-list -n1 v<ver>` == `git rev-parse HEAD`。

**资产名**：D-313 起安装包在本地就叫点号名（`dist-<ver>/YTVDLT.Setup.<ver>.exe`，
`latest.yml` 的 `url` / `path` 同值），上传后 GitHub 的点号归一化不再造成差异，
不需要再手工改清单。若手上是 D-313 之前的历史产物（本地名带空格），仍按
§9 坑 18 处理：上传名里的空格会被 GitHub 改写成点，`latest.yml` 必须同步
改成点号版本，否则按清单取包的客户端 404。

---

## 12. 本手册的维护规则（防止它变成屎山）

**可以写进来**：路径、命令、文件名、分层与依赖方向、IPC 契约、永久规则、分诊顺序、稳定坑的原理。

**不要写进来**：
- 版本号、当前交付状态、日期、「最后核对日期」；
- 测试数、覆盖率、PASS 数、基线张数——**写成「跑某某命令看输出」，不写具体值**；
- 「某版本实测」「某某版已做」「当日新增」这类带时间戳的叙述；
- 已完成事项（直接删掉对应行，不要留着加「已做」标注）；
- 事故经过的复述（去 `DECISIONS.md` 看原文）。

**每轮维护做一次减法**：接手时先扫一遍，把已完成、已失效、带日期的条目**删掉**，
而不是继续往上加说明。新增内容先问一句「这条一年后还成立吗」，不成立就放 `CHANGELOG.md` 或 `DECISIONS.md`。

**改动后**：同步外层阅读副本 `C:/Users/leolee/Desktop/YTVDLT/docs/`，并跑一次 `handoff-check.mjs`。
