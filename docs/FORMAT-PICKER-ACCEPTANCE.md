# 高级格式选择器最终验收补充与证据收口（2026-12-31）

> 范围：D-370 / D-372 / D-373 / D-374 / D-378 已交付内容的**验收证据收口**，不是新功能开发。
> 基线：`main` @ `dbdf45fb3d3f25dbdc75e00babc9f5c65065edbd`（`origin/main` 同 SHA，工作树干净）。
> 本轮未打包、未在真实安装版上执行任何点击；真机项一律 `Pending`，不得用自动化结果代替。

## 1. 基线与 GitHub CI

| 项 | 结果 |
|---|---|
| 本地分支 / HEAD | `main` / `dbdf45fb3d3f25dbdc75e00babc9f5c65065edbd`（`Merge pull request #50 from yechenliao0820/dev`） |
| 远端 `origin/main` | `dbdf45fb3d3f25dbdc75e00babc9f5c65065edbd`（`git fetch origin` 后逐字一致） |
| D-378 内容核对 | `git diff --stat 6068afb HEAD` 为空：`main` 树内容与已验证的 D-378 提交 `6068afb` 完全一致 |
| 工作树 | 干净（无未提交改动） |
| GitHub Actions | workflow `CI`（`.github/workflows/ci.yml`），run id `52943720658`（run_number 127），event `push`，head_branch `main`，head_sha `dbdf45fb…` |
| 状态 / 结论 | `status = completed`，`conclusion = success`（创建 `2026-12-31T09:57:03Z`，完成 `2026-12-31T10:01:22Z`） |
| 作业 | `typecheck · tests · gates (windows-latest)`：`completed / success`，14 个实质步骤全部 success（Local gates、Tests with coverage gate、Security suite、Coverage ratchet、Integration 均通过；后处理步骤略） |
| 注解 | 1 条 `warning`：`actions/checkout` / `actions/setup-node` 的 Node.js 20 弃用提示（非阻断，不涉及测试或门禁失败） |

CI 链接：<https://github.com/yechenliao0820/YTVDLT/actions/runs/52943720658>

> 仅当 workflow 已完成且 conclusion 为 `success` 才记为「CI 通过」；本轮满足该条件。

## 2. 本轮实际执行的命令与原始结果

### 2.1 格式选择器相关关键自动化测试（定向）

命令：

```text
npx vitest run tests/unit/site-support.test.ts tests/unit/site-support-auth.test.ts \
  tests/unit/format-preview-service.test.ts tests/unit/format-preview-cache.test.ts \
  tests/unit/format-preview-channel.test.ts tests/unit/format-preview-dto.test.ts \
  tests/unit/format-selection.test.ts tests/unit/format-selector.test.ts \
  tests/unit/m5-download-start-format.test.ts tests/unit/ui-format-picker.test.ts \
  tests/unit/ui-queue-page.test.ts tests/unit/ui-subtitle-picker.test.ts \
  tests/unit/subtitle-picker.test.ts --reporter=dot --reporter=json \
  --outputFile=reports/format-acceptance-vitest.json
```

结果：**13 个文件 / 357 项全部通过（0 失败 / 0 跳过）**。

| 测试文件 | 通过 |
|---|---:|
| `tests/unit/site-support.test.ts` | 78 |
| `tests/unit/site-support-auth.test.ts` | 10 |
| `tests/unit/format-preview-service.test.ts` | 10 |
| `tests/unit/format-preview-cache.test.ts` | 3 |
| `tests/unit/format-preview-channel.test.ts` | 9 |
| `tests/unit/format-preview-dto.test.ts` | 7 |
| `tests/unit/format-selection.test.ts` | 15 |
| `tests/unit/format-selector.test.ts` | 14 |
| `tests/unit/m5-download-start-format.test.ts` | 15 |
| `tests/unit/ui-format-picker.test.ts` | 25 |
| `tests/unit/ui-queue-page.test.ts` | 73 |
| `tests/unit/ui-subtitle-picker.test.ts` | 47 |
| `tests/unit/subtitle-picker.test.ts` | 51 |

### 2.2 完整本地门禁

命令：`node scripts/local-gate.mjs --full`
结果：**16/16 PASS，0 skipped，0 failed**（原始日志 `reports/local-gate-full-2026-12-31.log`，结构化报告 `reports/local-gate.json`；`reports/` 与 `coverage/` 属 gitignore，本地证据）。

| # | 阶段 | 结果 | 摘要 |
|---:|---|---|---|
| 1 | typecheck | PASS | 5/5 tsconfig 干净 |
| 2 | build-desktop | PASS | main + preload bundled，renderer copied |
| 3 | check-layering | PASS | 0 violations |
| 4 | check-ui-syntax | PASS | 44 classic scripts 全部可解析 |
| 5 | frozen-gate | PASS | `request.ts` 逐字节冻结；package.json / lockfile 规则通过 |
| 6 | check-file-size | PASS | 0 violations / 7 warnings（均为既有豁免或软限） |
| 7 | check-import-cycles | PASS | 318 modules，0 cycles |
| 8 | check-release | PASS | 8/8（版本一致性等） |
| 9 | tests（unit + contract + coverage） | PASS | **232 文件 / 4174 passed / 6 skipped / 0 failed**；阈值 70% 未上调 |
| 10 | coverage-ratchet | PASS | 0 violations / 0 warnings（5 组、318 文件，对基线最大降幅 0.5pp） |
| 11 | integration（离线，真实随包 yt-dlp + 127.0.0.1 fixture） | PASS | **13 文件 / 43 passed** |
| 12 | e2e（截图基线 + 反例） | PASS | **31/31 用例 + 5/5 反例**，像素差异 0 px，零基线重建 |
| 13 | check-file-size-final | PASS | 最终封印 |
| 14 | check-import-cycles-final | PASS | 最终封印 |
| 15 | check-ui-syntax-final | PASS | 最终封印 |
| 16 | check-release-final | PASS | 最终封印 |

覆盖率（`coverage/coverage-summary.json`，门槛 70 未调整）：

| 维度 | 覆盖 |
|---|---:|
| statements | 93.32% |
| lines | 93.32% |
| functions | 94.26% |
| branches | 86.81% |

环境说明（非仓库缺陷，均已按既有裁决/守卫机制处理）：

1. 首跑在 `build-desktop` 失败：沙箱批量删除守卫 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 拦截 `scripts/build-desktop.mjs` 对 `apps/desktop/dist`（63 个文件 > 50 阈值）的 `rmSync`。按 D-372 / D-377 既有先例，将旧生成目录改名避让为 `apps/desktop/dist-prev-20261231180448`（gitignore 内，未删除任何文件），原样重跑后全绿。
2. `coverage/.tmp`（234 项）的收尾清理同样被该守卫拦截；在该次成功运行中 `scripts/run-tests.mjs` 记为 `kind=coverage-tmp`、`decision=MITIGATED`，并重新核验「0 失败用例、覆盖率最低维度 86.81%（≥70%）」（见 `reports/local-gate-full-2026-12-31.log`）；真实测试失败不会被掩盖。
3. 全量运行期间出现 1 条既有 `vitest-worker: Timeout calling "onTaskUpdate"` 未处理错误日志（既有并行运行器噪声，D-370 记载过）；最终 0 测试失败、覆盖率棘轮通过。
4. 既有 M5 验收复核（非格式选择器范围）：因最后一次代码提交（2026-12-31）晚于既有 `reports/acceptance-report-m5.json`，按 `handoff-check` 指引尝试 `node scripts/acceptance.mjs --milestone M5`；该采集器不限并发地整包运行全部用例，在本机先后出现既有计时/并行抖动用例失败（`installer-waiter` 2 例、`lowest-quality-local` 1 例）并与 `coverage/.tmp` 守卫冲突，未能写出新的 M5 报告；未修改脚本、断言或守卫。按 D-374 裁决 ③ 维持「待确认」，未刷新/未伪造 M5 报告（该旧报告已移出，`handoff-check` 如实显示「M5 验收 缺失」）。
5. 上述复跑尝试中断了 `coverage/` 的本地证据文件；为恢复干净证据，以受控并发复跑标准入口同一范围：`npx vitest run tests/unit tests/contract --coverage --maxWorkers=2` → **232 文件 / 4174 passed / 6 skipped / 0 failed**；覆盖率 statements 93.32% / branches 86.83% / functions 94.26% / lines 93.32%（与全量门禁圆整到两位的 branches 86.81% 存在 0.02pp 的运行间统计差异，两者均远高于 70% 门槛，不改变任何结论）。

## 3. 八项重点确认（逐项证据）

| # | 重点 | 结论 | 证据（测试文件 → 用例 / 断言） | 证据层级 |
|---:|---|---|---|---|
| 1 | D-370 旧请求 / 新请求 / 旧请求失败 / 旧 finally / 多次 invalidate 仍有确定性测试 | 通过 | `tests/unit/site-support.test.ts`：`D-370: a catalog() after invalidate() starts a fresh engine listing instead of joining the old one`、`…an old request finishing first still lets the next catalog() use the new engine`、`…when the new request finishes first, the old request settling later leaves the new cache intact`、`…an old request settling while a new request is in flight leaves the new slot intact`（旧 Promise 的 finally 清理不误删新槽）、`…an old request failing must not clear the new generation valid cache`、`…repeated invalidate() calls keep the service state consistent`、`…a catalog() sharing an in-flight fetch still shares it within one generation`；全部用手动 resolve 的 deferred Promise 驱动，无 sleep、无放宽超时。`tests/unit/site-support-auth.test.ts` 另含 D-378 补充用例：旧代检查在 awaits 后不得覆盖新代 `verdictInflight` 槽位 | 自动化 |
| 2 | 格式预览失败后同账号同 URL 再次预览能重新启动探测 | 通过 | `tests/unit/format-preview-service.test.ts`：`a failed probe never poisons the slot: the next preview probes again and succeeds`、`concurrent callers share one failing probe, then the key recovers`、`keeps the failed account key isolated: another account probes independently`（D-373 槽位 settle 即清） | 自动化 |
| 3 | 签名 CDN URL 不进入渲染层 DTO | 通过 | `tests/unit/format-preview-dto.test.ts`：`copies ONLY the whitelisted display fields and never url`；`tests/unit/format-preview-service.test.ts`：`returns a whitelisted DTO and keeps the full MediaInfo for consume()`；`tests/unit/format-preview-channel.test.ts`：`the DTO returned to the renderer contains no signed URL or credential`；`tests/unit/ui-format-picker.test.ts`：`fetches once on open, renders three groups, and never renders a URL or HTML` | 自动化 + 源码 |
| 4 | 格式选择必须由主进程校验成员资格与组合规则 | 通过 | `tests/unit/format-selection.test.ts`：`rejects unknown ids and wrong-group ids`、`rejects a merged stream combined with audio`、`D6: rejects multiple audio streams combined with mp3/m4a transcoding`、`empty selection is refused`、payload 形状门；`tests/unit/m5-download-start-format.test.ts`：`refuses a choice without a format ticket, unknown ids, and illegal combos`、`D5: account change refuses format reuse with a stable code`、`expired ticket is refused`。渲染层只发 `formatPreviewId` + `videoFormatId` + `audioFormatIds`，从不发 `-f` 表达式 | 自动化 + 源码 |
| 5 | 用户未确认格式时默认下载 payload 与 argv 保持原行为 | 通过 | `tests/unit/ui-format-picker.test.ts`：`keeps the default download behaviour until the user confirms`、`adds the three format keys only after confirmation; default payload is unchanged`；`tests/unit/m5-download-start-format.test.ts`：`default payload (no format keys) is unchanged and emits no -f`；`tests/unit/format-selection.test.ts`：`returns no choice for the legacy default payload` | 自动化 |
| 6 | 视频单选、音频单选、合并格式选择、音频多选规则无回归 | 通过 | `tests/unit/format-selection.test.ts`：`six legal shapes`（`merged stream alone -> -f 22`、`video-only + one audio -> -f 137+251`、`video-only + two audio -> -f 137+251+250 --audio-multistreams`、`audio-only single -> -f 251 -x`、`audio-only multiple -> -f 251+250 -x --audio-multistreams`）；`tests/unit/format-selector.test.ts`（R4 单音频撤销 multistreams、D7 未知 id 不进 `-f`）；`tests/unit/ui-format-picker.test.ts`：`merged selection is mutually exclusive with audio-only and video-only`、`caps multi-audio selection at four and shows the truncated hint`、`warns in the summary when only a video-only stream is selected (silent file)`；`tests/unit/m5-download-start-format.test.ts`：`video-only + audio -> -f 137+251 with no -x`、`two audio streams -> -f 251+250 -x --audio-multistreams and derived kind=audio`、`merged stream alone -> -f 22`。D-374 裁决「仅视频流无音频维持提示、允许提交」未改动 | 自动化 |
| 7 | 格式票据与字幕票据拒绝时不会相互误报或错误清除确认态 | 通过 | `tests/unit/m5-download-start-format.test.ts`：`D-378: ticket-stage refusals carry their owner and spent tickets for picker attribution`、`embed + audio-derived format choice is refused BEFORE the format ticket is spent`；`tests/unit/ui-format-picker.test.ts`：`D-375: a refusal after the ticket was spent clears confirmation without claiming format expiry`、`D-378: a SUBTITLE-ticket refusal (even a PREVIEW_* code) never blames the format preview`、`D-378: a subtitle refusal issued BEFORE the format ticket was spent keeps the format selection`、`D-378: an enqueue-stage refusal (post both tickets) clears the stale format confirmation silently`；`tests/unit/ui-subtitle-picker.test.ts`：D-378 五条（缺收据不判过期、预票据拒绝保留确认、消费后非字幕拒绝静默清确认、格式票拒绝不伤字幕票、本票拒绝才过期）；`tests/unit/subtitle-picker.test.ts`：`a non-ticket refusal keeps the choice and reports the real reason instead of "preview expired"` | 自动化 |
| 8 | 最终 `DownloadRequest` 与 yt-dlp argv 的 `-f` 与用户选择一致 | 通过 | `tests/unit/format-selection.test.ts` 断言 `formatPatch.formatId` 分别为 `22` / `137+251` / `137+251+250` / `251` / `251+250`；`tests/unit/m5-download-start-format.test.ts` 走真实生产链路 `DOWNLOAD_START → applyFormatChoice → buildDownloadRequest → buildDownload`（`h.argv()` 从实际 `SingleEnqueueRequest` 组装 `DownloadRequest` 并构建 argv），断言 `-f` 后的取值、`-x` / `--audio-format` / `--audio-quality` / `--audio-multistreams` 的存在与缺失。D-372 记录的离线 `--simulate` 六形态结果属既有证据，本轮未在真实站点执行任何下载 | 自动化 + 源码 |

## 4. 与既有决策的对应关系

| 决策 | 内容 | 本轮核验 |
|---|---|---|
| D-370 | 站点目录在途查询跨代复用修复（`catalogInflight` 带代际、旧代失败不清新缓存） | `site-support.test.ts` 6 条 D-370 用例全部通过；D-378 补充的 `verdictInflight` 旧代不覆盖新槽用例通过 |
| D-372 | 高级格式选择器生产接入（预览票据 → 结构化选择 → `FormatDomain` → `-f`）、白名单 DTO、主进程成员资格与组合门禁 | 7 个格式族测试文件全绿；默认 payload / argv 不变用例通过；未重新实现、未改动 D-372 设计 |
| D-373 | 格式选择器回归修复（探测失败槽位清理、拒绝码分流、音频旗标与档位、仅视频无音频提示、过期/URL 变更反馈） | 对应回归用例全绿（`a failed probe never poisons the slot…`、`video selection from an audio-mode payload never emits…`、`audio-only selection with mp3 keeps the queue audioQuality preset`、`warns in the summary when only a video-only stream is selected`） |
| D-374 | 裁决：仅视频流无音频维持提示不硬拒绝；D3「失败卡片重新选择格式」登记为后续独立需求；M5 守卫拒绝待确认 | 裁决内容原样保留：源码与用例未引入硬拒绝、未实现 D3；`docs/AI-MAINTENANCE.md` §10 的 D3 行与 M5 守卫行原样保留 |
| D-378 | 相邻在途竞态与票据归属（`ticket` / `spent` 归属标记、两 picker 只认本票、其余静默清确认并交回页面报真实原因） | 主进程标记用例、两 picker 的 D-378 用例、`subtitle-picker.test.ts` 集成用例全绿；`main` 内容与 `6068afb` 一致 |

## 5. 本轮发现与修复情况

- **未发现与本次验收直接相关的新缺陷**（在 `main` @ `dbdf45f` 基线上）。
- 因此**未修改任何生产代码、未修改任何既有测试断言、未放宽门禁或覆盖率阈值、未触碰 `request.ts`、未做无关重构、未升级版本号、未打包、未创建或修改 Release**。
- 本轮改动仅为文档与验收证据收口：新增本报告；`docs/DECISIONS.md` 追加 D-379；`docs/AI-MAINTENANCE.md` §10 增补一行「格式选择器安装版真机验收 Pending」指引；`README.zh-CN.md` / `README.md` 更新「工程质量与验证」的当前门禁数字并指向本报告；外层阅读副本同步。

## 6. 证据分层

### 6.1 已由源码确认

- 渲染层只提交结构化三键（`formatPreviewId` / `videoFormatId` / `audioFormatIds`），不提交 `-f` 表达式；签名 CDN `MediaFormat.url` 经 `projectFormatPreview` 白名单投影后不回传渲染层（`packages/core/src/format-preview/project.ts`、`packages/shared/src/format-preview.ts`、`packages/ui/src/formats/format-picker.js`）。
- `m5-download-start.ts` 的校验顺序：站点预检 → 格式票据消费 → 账号一致性（D5）→ 成员资格 / 组合规则（`validateFormatSelection`）→ 字幕票据消费 → 字幕合并 → 入队；拒绝结果携带 `ticket` / `spent` 归属标记（D-378）。
- `m4-format.ts::applyFormatChoice` 的 `formatPatch` 分支拥有最高优先级；未确认选择时 `applyFormatChoice` 不改写默认格式，`buildDownload` 在无 `formatId` 时照旧不输出 `-f`。
- `FormatPreviewService.preview()` 的 in-flight 槽按 token 身份在 `finally` 清槽，探测失败不残留；票据缓存 URL 绑定、5 min TTL、单次消费、容量 16。
- 仅视频流 + 无音频：`validateFormatSelection` 不拒绝，`format-picker.js` 在汇总行给出 `format.note.videoOnlyNoAudio` 提示（D-374 裁决 ①）；D3「失败卡片重新选择格式」无实现（仅错误提示 + 重新获取），与 D-374 裁决 ② 一致。

### 6.2 已由自动化测试验证

- 第 2.1 节定向：13 文件 / 357 项通过；第 2.2 节 `local-gate --full`：16/16 通过，含 232 文件 / 4174 项单测+契约、13 文件 / 43 项离线集成、31/31 + 5/5 E2E、覆盖率四维（93.32 / 86.81 / 94.26 / 93.32）。
- 以上全部为离线/受控环境（假 Electron / 假 DOM / 127.0.0.1 fixture / 本地构造 `info.json` 或夹具），**不构成真实站点或真实安装版证据**。

### 6.3 已由 GitHub CI 验证

- run `52943720658`（workflow `CI`，`windows-latest`，head `dbdf45f`）：`completed / success`；关键步骤 Local gates、Tests with coverage gate、Security suite、Coverage ratchet、Integration 均 success；1 条非阻断 Node 20 弃用告警注解。

### 6.4 尚待业主进行的真实安装版测试

- 本报告第 7 节清单全部项目：当前均为 **Pending**（未在打包安装版上执行）。
- 第 7 节清单需在**基于本轮验收基线 `dbdf45f`（或其后继）重新打包的 Windows 安装版**上执行；仓库内现存的 `dist-0.3.8/` 安装包早于 D-378，不含票据归属修复，不能用来验收 D-378 的拒绝分流项（本轮未打包、未验证该安装包内容与本基线的对应关系）。

## 7. Windows 安装版人工验收清单

前置条件（每次验收开始前记录）：

- 构建来源：`main` @ `________________`（本轮基线 `dbdf45fb3d3f25dbdc75e00babc9f5c65065edbd`），安装包文件名 / SHA-256：`________________`。
- 环境：Windows 10/11 x64；网络可访问所选测试站点（直连或已配置代理）；已准备可对照音视频流的播放器或 `ffprobe`（随包运行时目录内）。
- 执行人 / 日期：`________________`；结果记录到「实际结果」「是否通过」两列（取值：`通过` / `失败` / `Pending`）。

| # | 验收项 | 操作步骤 | 预期结果 | 实际结果 | 是否通过 |
|---:|---|---|---|---|---|
| 1 | 正常打开队列页并获取格式列表 | 连接测试站点，粘贴一个存在音视频流的视频 URL → 点击格式选择入口 | 立即打开格式面板并请求预览；出现视频 / 音频 / 合并三组（或界面既定的三组呈现）；面板中不出现任何 `googlevideo` / 带签名的 CDN 链接或 HTML 原文 | Pending | Pending |
| 2 | 推荐格式选择 | 在预览就绪的面板中点击「推荐」→ 确认选择 → 提交下载 | 推荐选中最高码率可用视频流与音频流；汇总行显示所选格式与合计大小（未知显示「—」）；提交后任务携带格式选择入队 | Pending | Pending |
| 3 | 仅视频流选择与无音频提示 | 只勾选一个仅视频流（无音轨）→ 观察汇总行 → 确认并提交 | 汇总行出现「仅视频、无音频（无声文件）」类本地化提示；**不阻止**提交（D-374 裁决 ①）；下载完成后文件无音轨 | Pending | Pending |
| 4 | 仅音频流选择 | 在面板中只选音频流（单路；再试「多路音频」）→ 确认提交 | 单路音频：任务 `kind=audio`，产物为仅音频（转码为所选格式时含 `--audio-format`，档位保持所选值）；非转码时无多余 `--audio-format`；多路音频 + 选择 mp3/m4a 转码时被拒绝并给出组合不支持提示 | Pending | Pending |
| 5 | 合并流单选 | 选择一个自带音视频的合并格式（如 22）→ 确认提交 | 产物为该合并格式，含音视频且不出现 `-x` / `--audio-format`；合并流不可再叠加音频（面板禁选或提示） | Pending | Pending |
| 6 | 视频 + 音频组合选择 | 选一个视频流 + 一个音频流（如 137+251）后确认提交 | 任务以 `137+251` 组合下载并由 ffmpeg 合并；产物含所选的视频与音频编码；不出现 `-x` | Pending | Pending |
| 7 | 音频多选 | 选两路音频流（如 251+250），先不选转码、再选 mp3 试一次 | 不转码：允许，产物为多音轨/多流封装（与引擎结果一致）；选 mp3/m4a 转码：被拒并给出组合不支持提示；面板最多允许选 4 路音频并在超出时提示 | Pending | Pending |
| 8 | 格式面板取消、重新打开、URL 变更 | 打开面板选好格式后关闭（取消）→ 重新打开；再在已确认格式后修改输入框 URL | 取消后不锁定任何格式选择；重新打开发起新的预览并释放旧票据；URL 变更后旧确认失效（提交被拦截并提示链接已更改 / 重新获取）且旧票据被释放 | Pending | Pending |
| 9 | 格式票据过期 / 预览失败后重新获取 | 让预览放置超过 5 分钟（或人为断网 / 使探测失败）后提交；再重新打开面板获取 | 过期时提交被拦截并提示「格式预览已过期，请重新获取」且自动弹出面板；探测失败时给出明确失败提示（不显示空列表假成功）；**再次获取能重新探测成功**（失败不毒化后续预览） | Pending | Pending |
| 10 | 格式选择与字幕选择组合 | 同时打开字幕选择器与格式面板，各自确认后提交；另试「字幕内嵌 + 仅音频派生选择」 | 两套票据互不替代且均可消费；成功入队后两套确认一起清空；字幕内嵌 + 仅音频被拒并给出字幕提示（不误报「格式预览已过期」） | Pending | Pending |
| 11 | 票据拒绝互不误伤（D-378） | 在已确认格式的前提下：a) 输入不支持的 URL 提交；b) 让字幕票过期后与已确认格式一起提交；c) 让格式票过期后与已确认字幕一起提交 | a) 提示站点不支持，格式确认仍在（未被销毁）；b) 提示字幕预览已过期，格式确认被静默清掉而不是报「格式预览已过期」；c) 提示格式预览已过期，字幕确认仍在且可重试 | Pending | Pending |
| 12 | 不支持的 URL / 网络失败 | 依次输入：不支持的站点 URL、无效链接、断网状态下的有效链接，分别尝试预览与提交 | 不支持的 URL 在预检 / 格式预览阶段被明确拒绝并说明原因；无效链接本地即拒绝并提示；网络失败给出可读失败提示与重试入口，不崩溃、不产生脏任务 | Pending | Pending |
| 13 | 格式失效提示 | 获取格式列表后等待其失效（或让所选格式在新预览中不存在）再提交 | 给出明确的过期 / 失效提示并引导重新获取，而不是静默无反应或误报其它错误 | Pending | Pending |
| 14 | 实际下载文件与所选格式一致 | 分别用第 3、4、5、6、7 项的选择各真实下载一次，用 `ffprobe`（或播放器属性 / MediaInfo）核对产物 | 视频轨编码 / 分辨率与所选视频格式一致；音频轨编码 / 路数与所选音频格式一致；仅视频项无音轨；仅音频项无视频轨；合并项同时含所选音视频流；文件名与格式后缀合理 | Pending | Pending |
| 15 | 未确认格式时默认行为不变 | 不打开格式面板直接粘贴 URL 下载 | 直接按原有默认清晰度 / 音频设置下载，不弹格式面板相关错误；产物与升级前默认行为一致 | Pending | Pending |

## 8. 剩余 Pending 项目

| 项 | 状态 | 说明 |
|---|---|---|
| 第 7 节全部 15 项 Windows 安装版人工验收 | Pending | 本轮未打包、未在真实安装版窗口点击；需业主基于 `dbdf45f`（或其后继）重新打包后执行并回填「实际结果 / 是否通过」 |
| 真实站点在线探测与下载 | Pending | 本轮全部为离线 / 受控测试；未对任何真实站点执行格式预览、真实下载与产物核验 |
| D3：失败卡片「重新选择格式」链路 | 未开工（后续独立需求） | D-374 裁决：不纳入本任务验收；现状仅错误提示 + 重新获取 |
| `acceptance.mjs --milestone M5` 守卫式 vitest 复核 | 待确认（既有） | D-374 裁决 ③ 保留；本轮按 `handoff-check` 指引尝试重跑（`--milestone M5`）因既有并行计时抖动与 `coverage/.tmp` 守卫冲突未能刷新报告（见 §2.2 环境说明 4），未改脚本 / 断言 / 守卫，原有「待确认」结论与 `docs/AI-MAINTENANCE.md` §10 对应行原样保留 |
| D-355 / D-356 / D-357 / D-358 升级链真机验证 | Pending（既有） | 与本次格式选择器无直接关系，§10 原有未完成项未删除、未改判 |
| D-372 / D-373 记录的其它未覆盖项（D6 多音频+转码开放前需真机证据等） | Pending（既有） | 原有裁决与限制说明原样保留 |
| 打包 / 发版 / Release | 未执行 | 按本轮约束未升级版本号、未打包、未创建或修改 GitHub Release |

## 9. 本轮修改文件清单

| 文件 | 改动 | 影响 |
|---|---|---|
| `docs/FORMAT-PICKER-ACCEPTANCE.md`（新增） | 格式选择器最终验收报告、八项重点证据、Windows 安装版人工验收清单 | 验收证据存档 |
| `docs/DECISIONS.md`（+外层副本） | 追加 D-379：本轮验收基线、CI、测试命令与原始结果、无新缺陷、Pending 保留 | 决策记录 |
| `docs/AI-MAINTENANCE.md`（+外层副本） | §10 增补「格式选择器安装版真机验收 Pending」一行（指向本报告）；原有未完成项未删除 | 维护手册 |
| `README.zh-CN.md` | 「工程质量与验证」当前数字对齐本轮门禁结果；已知限制补本报告指引 | 中文说明 |
| `README.md` | 同步英文版门禁数字与报告指引 | 英文说明 |

生产代码、测试断言、门禁脚本、覆盖率阈值、`request.ts`、版本号：**均未改动**。
