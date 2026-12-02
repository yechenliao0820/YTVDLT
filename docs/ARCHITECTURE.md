# ARCHITECTURE — 当前结构与迁移状态

> 本文只承载两类不会过期的内容：**结构知识索引**与**迁移状态表（P0–P9）**。
> 规则原文、坑的原理、分诊顺序都在 [`docs/AI-MAINTENANCE.md`](AI-MAINTENANCE.md)；
> 每条决策的原文在 [`docs/DECISIONS.md`](DECISIONS.md)。两处冲突时以手册为准，
> 本文不复制大段正文。
> 维护规则：每完成一个迁移阶段就更新 §4 的勾选，不写日期快照、不写「已完成」的
> 保留行。

## 1. 分层与依赖方向（`scripts/check-layering.mjs` 强制）

```
ui（零依赖静态页） ← preload ← apps/desktop
                 shared ← core ← engine-ytdlp
```

- `packages/core` 禁止 import `node:*` / `electron`；一切外部能力经 `CorePorts`
  注入，真实接线只发生在 `apps/desktop/src/main/adapters/`。
- 渲染层通过唯一白名单 `contextBridge` 与主进程通信，不碰文件系统。
- `@ytvdlt/*` 由 workspace package.json 的 `main: ./src/index.ts` 解析（无
  tsconfig `paths`）。

## 2. 状态归属表

> 判据（手册 §3.0）：一处逻辑同时干两件事就该拆，同一职责散在几个文件就该并。
> 新增状态必须先在本表登记 owner，再写代码。

| 状态 | 唯一 owner | 只读视图 / 边界 |
|---|---|---|
| 队列页面状态（DOM / 事件 / 轮询 / 视图） | `ui/src/pages/queue/queue.js` | `queue-model.js` 纯显示模型（禁 DOM / bridge，先于 queue.js 装载）；卡片纯渲染 `queue-card.js`（`YTVDLTQueueFeatures` 契约，P3 D-298：ctx 过界、加载零 DOM/零状态、不读页面可变状态）；星标引导控制器 `queue-star-prompt.js`（独立顶层 `YTVDLTQueueStarPrompt` 工厂，P4A D-299：加载零 DOM/零 timer，timer/对话框/每会话一次 CHECK 的状态随控制器走）；任务操作控制器 `queue-task-actions.js`（独立顶层 `YTVDLTQueueTaskActions` 工厂，P4B D-300：contextTask/pending/右键菜单/D-116 模态随控制器走，选择经 `getSelectedIds`/`forgetSelection` 回调过界；select-all/排序/无痕开关留在 queue.js）；提交/预检控制器 `queue-download.js`（独立顶层 `YTVDLTQueueDownload` 工厂，P5 D-301：enqueueing/预检取消条/确认框随控制器走，choice 与 D-239 无痕闸门留在 queue.js 经 gated call 过界，字幕/播放列表组件经访问器触摸）；进度文案纯函数 `queue-format.js`（独立顶层 `YTVDLTQueueFormat` 工厂，ctx 仅 `{t}`，读 `YTVDLT.shell` / `queueModel.percentLabel`，零 DOM/零状态，S3.1 D-314）；live-only 组件装载器 `queue-module-loader.js`（独立顶层 `YTVDLTQueueModuleLoader` 工厂，ctx 10 键 `{doc,global,t,live,param,notify,call,choice,refresh,enqueueSingleDownload}`，**全部挂载状态随模块走**——subtitlePicker/subtitleLoading/txtImport/txtImportLoading/playlistImport/playlistImportLoading/supportedSites/supportedSitesLoading，页面只经 get*/ensure*/notifyUrlChanged 访问，S3.2 D-314） |
| 下载提交（单链接 / TXT / 播放列表批量） | `m5-download-handlers.ts`（组装根：建 map + 三次 register）→ `m5-download-start.ts` / `m5-txt-handlers.ts` / `m5-playlist-handlers.ts`（S2 D-314，共享枚举/读取器在 `m5-download-shared.ts`）→ `m4-host.ts` | 预览票据在 `core/src/playlist/preview-cache.ts` / `txt-import-service.ts`，单次消费 |
| Star 引导 | `core/src/star-prompt/policy.ts`（纯策略）→ `main/star-prompt-service.ts` | 渲染层弹窗在 `queue-star-prompt.js`（P4A D-299 起；queue.js 只经首个真实 `TASK_LIST` 回复调度并保留测试面委托），频率计数与动作只由主进程读写 |
| 任务操作（取消 / 重试 / 删除 / 打开） | `m5-task-handlers.ts::TASK_ACTION` → `core/src/task-detail/task-detail.ts` | 产物封链双门 + 回收站预检（D-182/D-203/D-207/D-221/D-223），删除回收 temp 走 `task-temp-cleanup.ts` |
| 主题 / 外观全局态 | `ui/src/theme/theme.js`（set/sync/listen） | 持久化只走 `SETTINGS_SET` → `general.*`；settings 页视图已拆五面板（P2 D-297，`panels/*.js` 只拿 ctx、不碰 THEME_STATE），theme.js 仍是状态 owner |
| 更新面板 | `ui/src/updates/update-dialog.js`（live-only） | 状态只读 `APP_UPDATE_STATUS` 纯内存轮询，不加主进程推送 |
| TaskQueue 状态机 | `core/src/task-queue/task-queue.ts`（唯一可变字段 owner） | 纯函数在 `{concurrency, snapshot-projection, history-entry, app-error}.ts` + `{artifact-acceptance, copy-suffix, subtitle-ownership}.ts`（P8 8A D-306） |
| 字幕规划与清理 | `core/src/subtitle-planner/` + `task-queue.ts`（清理分支） | 选择规则在 `ui/src/dialogs/subtitle-picker.js`（未拆，D-225） |
| 缩略图缓存 | `main/thumbnail-cache.ts`（index / 冷却 / purge / 预标记） | 纯策略在 `core/src/thumbnail-cache-policy/`；index DTO 层与报告形状在 `main/{thumbnail-index,thumbnail-report}.ts`（P8 8B D-307） |
| 应用更新状态机 | `main/app-update-service.ts`（check / download / verify / install） | 纯规则在 `core/src/app-update/`；清理在 `app-update-cleanup.ts`；等待器在 `installer-waiter.ts`；文件工件助手在 `main/app-update-artifacts.ts`（P8 8C D-308） |
| 私有关窗清理 | `startup/shutdown.ts::clearPrivateHistory`（P7 D-305 起；可变引用 `refs` 留 electron-entry 显式传递）→ `core private-cleanup.ts` | 封面回收 + 记录移除 + `onRemoved` temp 回收（D-252/D-292） |

## 3. 模块落点与禁止事项（全文见手册 §0 铁律 15、§3.0 落点表）

- **不许回填**：`m5-channels.ts`（组合根只做类型 + 合并 + 共享闭包）、
  `queue.js`（页面状态 owner）、`yt-dlp-engine.ts`、`task-queue.ts`——新增职责
  按落点表进对应模块。M5 handler 体进 `m5-{task,site,settings}-handlers.ts`；
  **下载域自成四个文件**（S2 D-314）：`m5-download-handlers.ts` 只做 registrar
  （建 map + 三次 register，`ctx.precheck` 单实例透传），通道体在
  `m5-download-start.ts`（DOWNLOAD_START）/ `m5-txt-handlers.ts`（TXT 对）/
  `m5-playlist-handlers.ts`（播放列表三通道），共享枚举与读取器在
  `m5-download-shared.ts`；白名单 / DTO 进 `m5-contracts.ts`，通道名只改
  `shared/src/ipc.ts`（append-only）。
  P7 起 `electron-entry.ts` 的启动环境 / createHost 装配 / 退出管线在
  `startup/*.ts`（可变引用 `refs` 留组合根函数作用域显式传递），同样不许回填。
  **bootstrap 也分了两层**（S1 D-314）：`bootstrap.ts` 是 composition root
  （窗口 / 托盘 / 菜单 / IPC 注册 / 关闭策略 / 单实例）；页面信任
  （`isTrustedLocalPage` / `assertTrustedIpcSender`）、`?prefill=` 与 `?lang=`
  装饰器、首启语言解析与深链解析在 `bootstrap-trust.ts`，旧公开名由
  `bootstrap.ts` 再导出（模块表面不变）。
- **验收聚合器按里程碑分文件**（S5 D-314）：`scripts/acceptance.mjs` 是薄
  wrapper，实现全在 `scripts/acceptance/`——`index.mjs` 只做 `--milestone`
  分发，`shared.mjs` 是路径 / 读报告 / 证据采集 / 报告写入 / 冻结守卫，`m1..m5.mjs`
  各一个里程碑，`m3-data.mjs` 是 M3 的纯数据大表（test-file map）。
- **新 UI 模块四处装载链**：页面 `index.html` 脚本位 → `ui-module-load-smoke.test.ts`
  清单 → 两个 VM harness（外加 `ui-queue-page.test.ts` 的 import 序）→ 截图基线
  （按 case 重建）；字幕组件只能由 `queue.js` 动态装载。
- **冻结**：`packages/shared/src/request.ts`（逐字节）、`electron-builder.yml`
  files glob、`styles/ytvdlt.css`（M3 固定画幅 1280×800）、devDependencies 白名单。
- **门禁**（P0 起本地强制；按业主指示，统一 GitHub 校验推迟到 P0–P9 完成后
  上传时进行——期间不写 CI YAML、不提 PR）：`check-layering.mjs`、
  `frozen-gate.mjs`（对比基准：本地 = `HEAD`，CI = 环境变量 `FROZEN_BASE`
  即 PR base / 推送前提交；只比 `HEAD` 会让 CI 里任何已提交改动都 PASS）、
  `check-file-size.mjs`（预算只许降，`--write-baseline` 同样只降不升；
  五个 cohesive 豁免见
  `scripts/file-size-budgets.json`）、`check-import-cycles.mjs`（静态 import
  与动态 `import()` / `require()` 构成的运行时环一律拒绝；既有环见
  `scripts/import-cycle-baseline.json`）、`check-release.mjs`
  （发版一致性；`--version` 只声明要检查的版本，与两个 `package.json`
  不一致即失败，`--only` 可限定检查项）、`check-coverage-ratchet.mjs`（P9 覆盖率棘轮：基线
  `scripts/coverage-baseline.json` 按 package/目录 × 四维登记；任一维较基线
  下降超过 0.5 个百分点失败；基线外的 0% 覆盖新文件失败——新文件必须被测试
  或 harness 装载；`--write-baseline` 重建）。P1 起上述检查由
  `scripts/local-gate.mjs` 串行编排为 `verify:quick` / `verify:full`
  （fail-fast，报告 `reports/local-gate.json`，缺无头浏览器时 e2e 记 SKIP）。
  P9 起 `verify:full` 以**最终阻塞段**收口：tests（`npm test` 等价）→
  coverage-ratchet → integration → e2e → check-file-size / check-import-cycles
  / check-release 复跑（三门在 quick 前缀照常早跑，再在全量测试后作为最后
  阻塞项收口——测试阶段动过的树不得以不一致状态绿收，P9 D-309）。
- **重构批次登记纪律（P9 D-309）**：每批重构的交付 / PR 描述必须写明
  **状态 owner**（是否触碰 §2 归属表，新增状态先登记）、**预算变化**
  （行数预算只许降）、**e2e 基线零变化**；**不允许用 `--update-baselines`
  迁就拆分**——拆分是 move-only，基线必须零变化，静态 UI 变更只能按手册
  §7 逐 case 重建（`.github/pull_request_template.md` 同款条款）。

## 4. 迁移状态表（P0–P9）

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 维护性基线与门禁：本文、`check-file-size.mjs` + 行数预算（冻结现状，只许降）、`check-import-cycles.mjs` + 循环基线（现树 0 环）、`check-release.mjs`、`.github/pull_request_template.md` | ✅（D-295） |
| P1 | 本地门禁编排（业主任务书）：`scripts/local-gate.mjs`（`--quick` / `--full` 串行、fail-fast、写 `reports/local-gate.json`、缺浏览器时 e2e 记 SKIP）+ `verify:quick` / `verify:full` npm scripts。frozen-gate 规则零改动——verify:* 经「先提交、后验证」满足门禁，提交前工作树含未提交 package.json 改动时红是设计行为 | ✅（D-296） |
| P2 | `settings.js` 面板拆分（业主任务书，行为等价）：五个 `panels/*.js`（`YTVDLTSettingsPanels` 工厂契约、加载零 DOM/零 bridge、settings.js 固定序 install + 注册缺一报错；whatsnew 因读 THEME_STATE.locale 保留在 settings.js）；settings.js 1071→415（预算同步收缩，index.html 随业主裁定的 5 行脚本 476→481）；e2e 基线 +5 行×2（D-58/D-225 先例，手工）、PNG 零变化 | ✅（D-297） |
| P3 | `queue-card.js` 卡片纯渲染拆分（业主任务书，行为等价）：`YTVDLTQueueFeatures.card` 工厂（ctx 10 键）+ `actionsFor` 导出 + boot 注册检查 fail-loud；queue.js 2277→2066（预算收缩，queue-card 367 / index.html 370 登记）；进度文案唯一来源 `queue.js::cardText` 经 ctx 下发（零复制）；7 张 queue DOM 基线各 +1 行 script（D-58/D-297 判例，手工）、PNG 零变化 | ✅（D-298） |
| P4 | `queue.js` 再拆（业主任务书两批次，行为等价）：**4A** 星标引导 `queue-star-prompt.js`（独立顶层 `YTVDLTQueueStarPrompt` 工厂，ctx 5 键 `hasActiveTask→isLive+getTasks` 偏差已裁定，返回含 `dispose`；合并 boot 注册检查 `assertQueueModulesRegistered`；queue.js 2066→1960，star-prompt 221 / index.html 371 登记；7 张 queue DOM 基线各 +1 行 script、PNG 零变化）✅（D-299）；**4B** 任务操作 `queue-task-actions.js`（独立顶层 `YTVDLTQueueTaskActions` 工厂，ctx 11 键方案 A——select-all/排序/无痕开关留守 queue.js，HISTORY_STATES 读共享 queueModel，folder 判定复用 P3 `actionsFor`；queue.js 1960→1822，task-actions 347 / index.html 372 登记；基线再 +1 行×7、PNG 零变化）✅（D-300） | ✅（D-299 / D-300） |
| P5 | `queue-download.js` 提交/预检拆分（业主任务书，行为等价）：独立顶层 `YTVDLTQueueDownload` 工厂（ctx 9 键——gated call 过界保 D-239 等待逻辑零改动，getUrl/awaitPrivateMode 零调用点不传已裁定；payload 零改动核实）；choice 控件与无痕开关留守；三薄委托保 YTVDLTQueue 表面逐字不变；queue.js 1822→1546（download 441 / index.html 373 登记）；7 张 queue DOM 基线各 +1 行 script、PNG 零变化 | ✅（D-301） |
| P6 | `m4-host.ts` 拆分（业主任务书两批次，行为等价）：**6A** defaults/format/paths → `m4-defaults.ts`（readDefaults + D-254/D-279 拒绝错误族）/ `m4-format.ts`（applyFormatChoice）/ `m4-paths.ts`（resolveTempDirFor/withExpandedPaths/resolveAria2cPath），旧公开导出从 m4-host 再导出保留，m4-host 878→550 ✅（D-302）；**6B** 三条 intake → `m4-intake-{single,playlist,txt}.ts` 共享只读 `M4IntakeContext`（readDefaults 唯一 config 读点、single/TXT 序列经 `nextSharedSeq`、playlistSeq 留模块域），createM4Host 返回形状不变，m4-host 550→**265**（目标 200-300 命中）✅（D-303） | ✅（D-302 / D-303） |
| P7 | `electron-entry.ts` 启动阶段拆分（业主任务书两批次，行为等价）：**7A** 启动环境 11 项 → `startup/environment.ts`（逐字搬移，`app` 五值访问器注入、模块不 import electron，electron-entry 926→909）✅（D-304）；**7B** createHost 装配 → `startup/host.ts`（shell/clipboard/nativeTheme/dialog/app 经结构切片注入）+ 退出管线（before-quit / D-247 取消 / D-252 私有清理 / D-257 quit gate）→ `startup/shutdown.ts`（五可变引用 `refs` 留 electron-entry 函数作用域显式传递、退出顺序/取消预算/清理时序逐字不变；D-257 钉点随迁 + entry 接线钉），electron-entry 909→**262** ✅（D-305）。原占位主题（`thumbnail-cache.ts` / `app-update-service.ts` 拆分）未执行，待业主任务书 | ✅（D-304 / D-305） |
| P8 | 纯函数抽取（业主任务书三独立批次，行为等价）：**8A** task-queue 三核 → `artifact-acceptance` / `copy-suffix` / `subtitle-ownership` + 各配单测，task-queue 1650→1333 ✅（D-306）；**8B** thumbnail-cache → `thumbnail-index`（index DTO 层）+ `thumbnail-report`（报告形状）+ 各配单测，thumbnail-cache 1227→1068 ✅（D-307）；**8C** app-update-service → `app-update-artifacts`（safeFileName/sidecar/isolateFile/installBaseline）+ 配单测，app-update-service 839→779 ✅（D-308） | ✅（D-306 / D-307 / D-308） |
| P9 | 本地门禁收口与发版检查（业主任务书，不碰云端 CI）：`check-coverage-ratchet.mjs` + `coverage-baseline.json`（per-package/目录 × 四维棘轮，降 >0.5pp 失败，0% 新文件拦截）；`verify:full` 最终阻塞段（coverage-ratchet 紧随 tests，file-size / import-cycles / release 在 e2e 后复跑收口）；PR 模板与 §3 重构批次登记纪律；发版一致性 0.3.3 全过（版本一致 / release-notes / CHANGELOG / BUILD-HISTORY / latest.yml 点号资产名 / cleanup 白名单）。ARCHITECTURE §4 原 P9 占位主题（豁免清零 / 预算整体下调 / `request.ts` 冻结解除）**不在业主 P9 任务书内**：豁免五个维持（state owner 仍内聚，见 budgets 理由）、预算已随 P2–P8 各批实际下降、`request.ts` 依 D-50 维持逐字节冻结 | ✅（D-309） |
| S1–S5 | 大文件拆分（业主任务书「大文件拆分 move-only」，五批独立提交、零行为变更）：**S1** bootstrap 信任/语言纯函数 → `bootstrap-trust.ts`，bootstrap.ts 763→582（旧公开名全部再导出）；**S2** 下载域 IPC → `m5-download-{shared,start}.ts` + `m5-{txt,playlist}-handlers.ts`，m5-download-handlers.ts 627→30（组装根，ctx.precheck 原样透传，D-160 单实例不变）；**S3.1** 进度文案 → `queue-format.js`，queue.js 1546→1473；**S3.2** live-only 装载器 → `queue-module-loader.js`（状态单份随迁），queue.js 1473→1302；**S5** `scripts/acceptance.mjs` 1961 行 → `scripts/acceptance/{index,shared,m1..m5,m3-data}.mjs`（入口保留薄 wrapper，五份报告逐字段等价）。S4（toolbar）按任务书停止条件**不做**：会把 choice/model/subtitlePicker/taskActions 变成十几个 getter/setter，越拆越乱；S6（update stack）按任务书「下次改更新链路时顺手做」顺延（**已于 D-317 执行，见下行**） | ✅（D-314） |
| S6–S9 | 大文件拆分第二批（move-only，四批独立提交，零行为变更；业主指示 S6 提前，取代 D-314 顺延裁定）：**S7A** `node-ports.ts` 文件系统口 → `node-fs-port.ts`，664→477（ATOMIC_* 再导出）；**S7B** 进程口 → `node-process-port.ts`，477→227（`OVERFLOW_SETTLE_GRACE_MS` 再导出，killTree 本体仍留 `process-streaming.ts`）；**S8** `http-policy.ts` 地址分类纯函数 → `http-address-classify.ts` + 新增 10 例单测，568→375（三个公开名再导出）；**S9** `local-file-status-port.ts` → `trash-errors.ts` + `trash-preflight.ts`（依赖单向 source→preflight→errors，无环），568→252；**S6** `electron-update-network.ts` → `update-proxy-config.ts` + `update-redirect-policy.ts`，738→557（四个公开名再导出；`normalizeHost` 因源文件代理认证比对需要而导出）。S4 仍按 D-314 不做 | ✅（D-317） |

> P1 起是占位主题（来源：手册 D-225 / D-226 与 P0 豁免清单），**不是承诺**——
> 每阶段的范围由业主 / 任务书定义后再动工；一次任务只做一个阶段、一个批次。
> 整个系列为纯本地工程：全部提交留在本地 `dev`，GitHub 上传与统一校验在
> P9 完成后由业主执行。
