# 构建产物版本报告（清理前留档）

> 目的：把历史上每一次打包产出的来龙去脉记下来，磁盘上的旧目录随后删除，只保留最终版。
> 所有被删目录都是**生成物**（`electron-builder` 输出、临时验证副本、覆盖率缓存），源码、`node_modules`、`.git`、`docs/`、`reports/` 内的证据 JSON 与日志一律未动。

## 时间线（2026-11-07）

| 版本 | 目录 | 内容 / 为什么被淘汰 |
|---|---|---|
| 0.1.0（首批） | `dist/`（含 `-v1` 备份） | 无自更新能力，`electron-updater` 未进 asar；L3 六场景就是用它跑的。后被带 updater 的构建取代 |
| 0.1.0（T4 的 v1） | `dist-update-v1/` | 首次把 `electron-updater` 打进 `main.cjs`，加 `publish` 块产出 `latest.yml` + blockmap。作为自更新测试的「旧版」安装源 |
| 0.1.1（T4 的 v2） | `dist-update-v2/` | 自更新测试的「新版」目标，只改版本号。v1→v2 真机更新成功（D-75） |
| 0.1.2 | `dist-fix-0.1.2/` | 首次把队列页接真实 IPC。**但渲染层传的是常量名、preload 校验线缆字符串**，所有调用被拒 → 按钮全废（D-77） |
| 0.1.3 | `dist-fix-0.1.3/` | 修了通道名映射。**但 `preventDefault()` 排在 live 判断之前，吃掉了表单原生提交** → 真鼠标点「粘贴并解析」仍无反应（D-78） |
| 0.1.4 | `dist-fix-0.1.4/` | 修了 preventDefault 顺序 + 新增可见状态行。**但 `%USERPROFILE%` 从未展开** → 新装必报 `ARTIFACT_INCOMPLETE`（D-79） |
| 0.1.5 | `dist-fix-0.1.5/` | D-79 路径展开修复，打包被中断（只有 `win-unpacked`，无安装包） |
| 0.1.6（临） | `dist-fix-0.1.6/` | 漏跑 `build-desktop.mjs`，打进 asar 的是旧渲染层（不自洽），作废 |
| **0.1.6（最终）** | **`dist-0.1.6/`** | D-79 路径展开 + D-80 点击直连 + 详情返回，出厂默认配置下全流程实测通过 |
| **0.1.0（发版基准）** | **`dist-0.1.0/`** | 与 0.1.6 代码完全相同，仅版本号归零：仓库重建后以本版作为对外第一版（v0.1.0 标签） |
| **0.1.7** | **`dist-0.1.7/`** | 中文应用菜单（D-82）+ 粘贴区「视频/音频 + 清晰度 + 音频格式」与音频修复（D-83）。typecheck 5/5、vitest 778 全过、e2e 31/31 + 反例 5/5；CDP 实测打包产物队列页控件与音频态切换正常 |
| **0.1.8** | **`dist-0.1.8/`** | 修 D-84：音频任务的产物校验（C8 改哈希音频流、C6 排除内嵌封面），此前音频任务必然被 ARTIFACT_INCOMPLETE 误杀。vitest 783 全过、e2e 31/31。交付状态：**Setup + blockmap 已产出**（业主 VM 复测用）；便携版 / `latest.yml` 未产出——业主已定新规：**默认只打安装版，便携版点名才做** |
| **0.1.9（当前）** | **`dist-0.1.9/`** | D-85…D-88 纯 UI / 任务管理版：中英文切换入口 + 持久化 + 菜单跟随、品牌徽标与响应式自适应布局、多选/排序/右键删除/删除时区分「历史 vs 本地文件（回收站）」/清空历史/无痕下载。**未改任何下载功能**。Setup 226,338,769 B + blockmap + `latest.yml`（便携版按新规未产）。vitest 789 全过、typecheck 5/5、e2e 31/31 + 反例 5/5（仅重建 7 张 `queue-*` 基线，其余 24 张 0 像素差）、handoff-check 通过；打包产物 CDP 真机验证：新控件齐全、点 EN 整页英文无缺键/溢出、语言写入 config、重启自动保持 |
| **0.1.10（当前）** | **`dist-0.1.10/`** | D-89 修「装到 `C:\Program Files` 后 PERMISSION_DENIED」：yt-dlp 子进程的 cwd / TEMP 钉到可写输出目录，**不需要管理员权限**；D-90 原创「播放三角 + 下载箭头」品牌图标并显式绑定 app exe / NSIS 安装包 / 桌面快捷方式；D-91 版本号常驻前端 + 「设置」菜单 + 关于弹窗（版本 / 作者 Yechen Liao / 开源声明，中英双语）。Setup 226,356,479 B + blockmap + `latest.yml`；vitest 792 全过、typecheck 5/5、e2e 31/31 + 反例 5/5（重建 9 张基线）、handoff-check 通过；打包产物 CDP 验证 `?v=0.1.10`、关于弹窗开关、设置页版本与作者 |

## 最终版本 0.1.6 实测结论

出厂默认配置（无预置 `config.json`）、真实国际网，真实鼠标输入：

1. 空队列启动，无演示卡；
2. 点「粘贴并解析」→ 状态行「已加入队列：1 个任务，开始下载」；
3. One Day 下载完成（17,670,574 B），落盘 `C:\Users\<用户>\Downloads\YTVDLT`（`%USERPROFILE%` 已正确展开，不再生成字面量目录）；
4. 「打开文件夹」→ 已执行；
5. 第二次入队 → 「取消」→ 已执行，卡片转「已取消」；
6. 「详情」→ 进入详情页并显示真实任务；
7. 「← 返回队列」→ 回到队列，卡片仍在。

证据：`reports/ui-drive-016.log`、`reports/ui-fix-queue.png`。

## 清理结果（2026-11-07 实际执行）

| 动作 | 说明 |
|---|---|
| 已删除 | 12 个旧安装包（Setup / Portable，约 3.2 G）、各构建目录里的 `*.nsis.7z` 中间包、以及旧包内的 `YTVDLT.exe` / `node.exe` / `ffmpeg*.exe` 等大二进制 |
| 已归档 | 其余旧构建目录、`coverage/`、自更新测试用的本地安装副本统一收进 **`_to-delete/`**（约 6.4 G），根目录不再凌乱 |
| 工作区体积 | **17 G → 8.7 G**（其中 `_to-delete/` 占 6.4 G，手动删掉后约 2.3 G） |
| 保留 | `dist-0.1.6/`（唯一可用交付：Setup + Portable + blockmap + latest.yml）、`reports/`（证据）、源码全量、`node_modules/`、`.git/` |

**为什么没有一次性删干净**：本机 `safe-delete` 守卫禁止递归批量删除（单轮 >50 个文件直接拒绝），
只允许逐个文件删除与改名。所以采用「删大件 + 其余归档到一个文件夹」的策略，剩下一步需要人工：
在资源管理器里删除 `_to-delete/` 整个文件夹即可。

> 版本取舍说明：`0.1.5` 的打包被中断，从未产出安装包；`0.1.4` 存在 `%USERPROFILE%` 未展开的致命
> 缺陷（D-79）。两者都已被 `0.1.6` 取代，故不再保留安装包。需要复现旧版本时，按 `docs/AI-MAINTENANCE.md`
> §1 的顺序重新打包即可（源码历史在 git 里）。

## 版本号规则（下次发版照做）

1. 改 `package.json` 与 `apps/desktop/package.json` 的 `version`（两处必须一致）。
2. `node scripts/build-desktop.mjs` → `npx electron-builder --win --publish never`。
3. **打包后立刻** `git checkout -- package.json apps/desktop/package.json` 还原源文件。
4. 产物目录建议命名 `dist-<version>/`，只保留最近一个可用版本，旧的移入 `_to-delete/`。

## 0.3.0 构建（2026-11-12）

| 项 | 值 |
|---|---|
| 触发 | 业主 2026-11-12 说「打包吧」（铁律 9 的点名项） |
| 版本号 | 打包时临时把根 `package.json` 与 `apps/desktop/package.json` 改成 `0.3.0`（`0.2.9` 按十进制进位），**打包后立刻 `git checkout --` 还原**——那一刻仓库基准仍停在 `0.2.9`。**发布（2026-11-12）后基准已更新为 `0.3.0`**：两处 `version` 已随提交改为 `0.3.0`；**下次打包前须先升 `0.3.1`**，否则会再打出一个 0.3.0 的包 |
| 目标 | **只打 NSIS 安装版**（`--win nsis`）；未打便携版；**打包时**未创建 Release（发布结果见下方「发布」行） |
| 命令 | `node scripts/build-desktop.mjs` → `electron-builder --config apps/desktop/electron-builder.yml --config.directories.output=dist-0.3.0 --win nsis --publish never` |
| 产物 | `dist-0.3.0/YTVDLT Setup 0.3.0.exe` — **226,282,986 B** |
| SHA-256 | `5d93f92307e3b91ac72e5fa372332caa8766e265d0709254dd87d38287940af3` |
| blockmap | `YTVDLT Setup 0.3.0.exe.blockmap` — 237,729 B |
| latest.yml | `version: 0.3.0`，sha512 已写入，`releaseDate` 2026-11-12T05:54:50Z；**已作为 Release 资产上传**（341 B） |
| 版本资源 | `win-unpacked/YTVDLT.exe` FileVersion **0.3.0** / ProductVersion **0.3.0.0**；Setup 文件版本 0.3.0 |
| asar | `win-unpacked/resources/app.asar` — 1,292,817 B；直接 grep 命中 `settings-template-save` 与 `queue.precheck.confirm.title`，确认 D-139 的 UI 真的进了包 |
| 运行时 | `resources/runtime/` 含 `aria2c.exe` / `ffmpeg/` / `node.exe` / `runtime-manifest.json` / `SHA2-256SUMS` |
| 签名 | 未签名（无证书），SmartScreen 首次运行会提示 |
| 未做 | **没有启动真机窗口点选**（安装包已产出但未运行）；未打便携版；**打包时**未上传任何 Release 资产（上传发生在随后的发布步骤，见下行） |
| 发布 | **2026-11-12 创建 GitHub Release `v0.3.0`**（`published_at` 05:58:56Z），上传 `YTVDLT.Setup.0.3.0.exe`（226,282,986 B，Release `digest` 与本地 SHA-256 逐字符一致）/ `YTVDLT.Setup.0.3.0.exe.blockmap`（237,729 B）/ `latest.yml`（341 B）；说明英文（铁律 14）。仓库版本基准自此为 `0.3.0` |
| 产物命名差异 | 本地产物是 `YTVDLT Setup 0.3.0.exe`（**空格**），但 **GitHub 会把资产名里的空格规范化成点号**，上传后实际是 `YTVDLT.Setup.0.3.0.exe`。`latest.yml` 首次上传时仍写空格名，会导致 electron-updater 拼出 404；已改成点号并重传，三条下载链接 HEAD 全部 200。**以后发版：以 GitHub 返回的资产名为准，`latest.yml` 必须写资产名而不是本地文件名** |


## 0.3.2 构建（2026-11-17）

| 项 | 值 |
|---|---|
| 触发 | 业主 2026-11-17 说「打包并发布新版」（铁律 9 的点名项） |
| 版本号 | `0.3.1` → `0.3.2`（十进制进位）。与 0.3.0 那次不同，本轮**版本提升是永久性的**：两处 `package.json` 的 `version` 随本次提交入库，打包后**不还原**（发版基准自此为 `0.3.2`） |
| 目标 | **只打 NSIS 安装版**（`--win nsis`）；未打便携版；`--publish never`，上传由随后的发布步骤单独执行 |
| 命令 | `node scripts/build-desktop.mjs` → `electron-builder --config apps/desktop/electron-builder.yml --config.directories.buildResources=apps/desktop/build --config.directories.output=dist-0.3.2 -c.extraMetadata.main=apps/desktop/dist/main/main.cjs -c.electronDist=node_modules/electron/dist --win nsis --publish never`（`ELECTRON_BUILDER_BINARIES_MIRROR` 走 npmmirror；`CSC_IDENTITY_AUTO_DISCOVERY=false`） |
| 产物 | `dist-0.3.2/YTVDLT Setup 0.3.2.exe` — **226,414,142 B** |
| SHA-256 | `48db9a7cd535874b55582ba6e468d353fe294d6c4aec4ed1e38462624cc8d028` |
| blockmap | `YTVDLT Setup 0.3.2.exe.blockmap` — 237,871 B |
| latest.yml | `version: 0.3.2`，sha512 已写入，`releaseDate` 2026-11-17T09:00:19.459Z；**上传前把 `url` / `path` 改写成 GitHub 规范化后的点号资产名**（§9 坑 18，0.3.0 的教训） |
| 版本资源 | `win-unpacked/YTVDLT.exe` FileVersion **0.3.2** / ProductVersion **0.3.2.0**；Setup 文件版本 0.3.2 |
| asar | `win-unpacked/resources/app.asar` — 1,521,441 B；grep 命中本轮新增的 `queue.status.privateFailed`（4）/ `persistableRecords`（2）/ `isMissingFileError`（4），确认 D-239…D-243 的代码真的进了包 |
| 运行时 | `resources/runtime/` 含 `aria2c.exe` / `ffmpeg/` / `node.exe` / `runtime-manifest.json` / `SHA2-256SUMS` |
| 签名 | 未签名（无证书），SmartScreen 首次运行会提示 |
| 未做 | **没有启动真机窗口点选**（安装包已产出但未运行安装流程）；未打便携版 |
| 发布 | 见下方「0.3.2 发布」 |

## 0.3.2 发布（2026-11-17）

| 项 | 值 |
|---|---|
| Release | **v0.3.2**，id `448373158`，`published_at` 2026-11-17T09:17:40Z，<https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.2> |
| 指向的提交 | `e3e9c8a`（`dev` 头，含 0.3.2 版本提升与发版文档）。**注意：`main` 此刻还没有这个提交**（PR 由业主创建并合并）；tag 指向的是实际被打包的那一份代码，合并后它就是 `main` 的祖先 |
| 资产 | `YTVDLT.Setup.0.3.2.exe` 226,414,142 B `sha256:48db9a7c…c8d028`；`YTVDLT.Setup.0.3.2.exe.blockmap` 237,871 B `sha256:8391682e…67acc9`；`latest.yml` 341 B `sha256:3acd309c…2bf0f` |
| 说明语言 | 英文（铁律 14），正文按 D-234…D-243 分「无痕 / 队列持久化 / 历史 / 更新 / 随版修复 / 验证」六节 |
| 清单修正 | 上传前把 `latest.yml` 的 `url` / `path` 由 `YTVDLT Setup 0.3.2.exe` 改写成 `YTVDLT.Setup.0.3.2.exe`（§9 坑 18）；0.3.1 那次没改，清单对 electron-updater 是死链，本版修掉 |
| 发布后校验 | ① `releases/latest` = `v0.3.2` 且三个资产 `digest` 非空；② 本地 `sha256` 与 exe 资产 `digest` 逐字符一致；③ `git rev-list -n1 v0.3.2` == `git rev-parse HEAD` == `e3e9c8a`。三项全过 |
| 踩坑（这次真实发生） | 发布脚本先建**草稿**、三个资产齐了再转正——首轮 exe 上传进行到约 40% 时执行环境中断，上传进程随之被杀，草稿里只剩 `latest.yml` + `.blockmap`，`releases/latest` 仍显示 0.3.1。**现象是「发布没生效」，原因是资产未齐、Release 始终是 draft**。重传耗时约 9 分钟（本机上行到 GitHub 约 0.4 MiB/s，226 MB 不可能秒传）。**结论：不要以为上传卡死；用带进度的独立脚本、盯日志，传完再 PATCH `draft:false`** |

## 0.3.3 构建（2026-11-26）

| 项 | 值 |
|---|---|
| 触发 | 业主 2026-11-26 说「接下来打包」（铁律 9 的点名项） |
| 版本号 | `0.3.2` → `0.3.3`（十进制进位）。沿用 0.3.2 起的约定：**版本提升永久入库**——两处 `package.json` 的 `version` 随发版提交，打包后**不还原**（发版基准自此为 `0.3.3`）；builder 对根 `package.json` 的改写已按备份还原 |
| 目标 | **只打 NSIS 安装版**（`--win nsis`）；未打便携版；`--publish never`，上传由随后的发布步骤单独执行 |
| 命令 | `node scripts/build-desktop.mjs` → `node node_modules/electron-builder/cli.js --config apps/desktop/electron-builder.yml --config.directories.output=dist-0.3.3 --win nsis --publish never`。图标与 NSIS 脚本走配置里的显式路径（`apps/desktop/build/icon.ico` / `installer.nsh`），**无需再传 `buildResources`**；Electron 45.2.2 本地已缓存，未设镜像变量 |
| 产物 | `dist-0.3.3/YTVDLT Setup 0.3.3.exe` — **226,344,798 B** |
| SHA-256 | `51a73c0f4dab1d40fa3bfd8b77fc5507de1b5fd8f61b5a09705b838bba2d1344` |
| blockmap | `YTVDLT Setup 0.3.3.exe.blockmap` — 237,768 B，SHA-256 `aceaadcb0b01899bbd8ccb3f230064a7262f14cb0c7a1c9cda1c332c1f9e8657` |
| latest.yml | `version: 0.3.3`，sha512 `FqMWs/kr3TzGGcYjhALKyaUiWNMDoGrvGF0MMxWyTQvhfu4C6xglVboaLlvELkOzy01yyg5r1ZAz9ahEidu+CQ==`，`releaseDate` 2026-11-26T00:04:54.371Z；**未上传**。`url` / `path` 仍是带空格的本地文件名，上传前必须改写成 GitHub 规范化后的点号资产名（§9 坑 18） |
| 版本资源 | `win-unpacked/YTVDLT.exe` FileVersion **0.3.3** / ProductVersion **0.3.3.0**；Setup 文件版本 0.3.3 |
| asar | `win-unpacked/resources/app.asar` — 1,585,080 B；grep 命中本轮新增的 `[hidden="false"] { display: revert; }`（1）、`queue.precheck.downloadDir`（3）、`DOWNLOAD_DIR_UNRESOLVABLE`（7），确认 D-279…D-282 的代码真的进了包 |
| 图标 | 按 §9 坑 9 方法核对：`build/icon.ico` 的 16 / 32 / 48 / 256 四档载荷在 `YTVDLT.exe` 内**全部命中**，`win.icon` 生效 |
| 运行时 | `resources/runtime/` 含 `aria2c.exe` / `ffmpeg/` / `node.exe` / `runtime-manifest.json` / `SHA2-256SUMS` |
| 签名 | 未签名（无证书），SmartScreen 首次运行会提示 |
| 未做 | **没有启动真机窗口点选**（安装包已产出但未运行安装流程）；未打便携版；**未创建 Release、未上传任何资产** |
| 发布 | 待业主授权 |

## 0.3.3 发布（2026-11-26）

| 项 | 值 |
|---|---|
| Release | **v0.3.3**，id `458786832`，`published_at` 2026-11-26T00:09:50Z，<https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.3> |
| 指向的提交 | `7e73118`（`dev` 头，含 0.3.3 版本提升与发版文档）。**注意：`main` 此刻还没有这个提交**（PR 由业主创建并合并）；tag 指向实际被打包的那一份代码 |
| 资产 | `YTVDLT.Setup.0.3.3.exe` 226,344,798 B `sha256:51a73c0f…1344`（完整 `51a73c0f4dab1d40fa3bfd8b77fc5507de1b5fd8f61b5a09705b838bba2d1344`）；`YTVDLT.Setup.0.3.3.exe.blockmap` 237,768 B `sha256:aceaadcb…8657`；`latest.yml` 341 B `sha256:3390377b…31c5`。三个资产的 GitHub `digest` 字段**均非空**，且与本机实算逐字符一致 |
| 说明语言 | 英文（铁律 14）。分四节：What changes for you（4 条用户可见）/ Reliability, privacy, security（D-244…D-282）/ Verification / Assets |
| latest.yml | 上传前已按 §9 坑 18 把 `url` / `path` 改写成 GitHub 规范化后的点号资产名 `YTVDLT.Setup.0.3.3.exe`；发布后从 Release 下载回来与本地**逐字节相同**（341 B） |
| 发布后校验 | ① `releases/latest` 返回 `v0.3.3`、`draft=false`；② 三条 `browser_download_url` 跟随跳转均取到字节（302 → 206/200）；③ 线上 `latest.yml` 的 `version` / `size` / `sha512` 与安装包一致；④ 本机 SHA-256 与资产 `digest` 相同 |
| 上传方式 | 手册 §11 固定路径：`git credential fill` 取凭据 → `POST /releases`（先 draft）→ `POST uploads.github.com/.../assets?name=<点号名>`（顺序 latest.yml → blockmap → exe）→ `PATCH {"draft":false}`。本轮第一次创建时因脚本内的路径写法取不到 release id，草稿（id 458786832）已建但无资产；随后用同一 id 补传并发布，**未产生第二个 Release、未留下悬空 tag** |
| 未做 | **未做安装 / 升级 / 卸载真机验证**（安装包已发布但未在本机运行）；未打便携版；`main` 尚未合并本提交，PR 由业主创建 |

## 0.3.4 构建（2026-12-03）

| 项 | 内容 |
|---|---|
| 版本 | 0.3.4（根 `package.json` 与 `apps/desktop/package.json` 同步；D-318） |
| 提交 | `9eeaede`（D-318 修复 + 预算；打包时工作树干净） |
| 命令 | `node scripts/build-desktop.mjs` → `node_modules/.bin/electron-builder --config apps/desktop/electron-builder.yml --config.directories.buildResources=apps/desktop/build -c.extraMetadata.main=apps/desktop/dist/main/main.cjs --config.directories.output=dist --win nsis`（`CSC_IDENTITY_AUTO_DISCOVERY=false`） |
| 产物 | `dist/YTVDLT.Setup.0.3.4.exe` 229,241,057 B `sha256:c2548c98…cd12`；`dist/YTVDLT.Setup.0.3.4.exe.blockmap` 240,481 B `sha256:f57d4d11…8a1e`；`dist/latest.yml` 341 B `sha256:d861a32d…cce5` |
| latest.yml | `version: 0.3.4`，`path` / `files[0].url` 均为点号名 `YTVDLT.Setup.0.3.4.exe`，`size` 229,241,057，`sha512` 与安装包实算的 base64 逐字符一致；`releaseDate` 2026-12-03T09:57:00.352Z |
| 校验 | `check-release --latest-yml dist/latest.yml` **8 pass / 0 fail**；安装包 `FileVersion` / `ProductVersion` 均为 `0.3.4`；`win-unpacked/resources/runtime/runtime-manifest.json` 与源码树清单 SHA-256 相同；随包 yt-dlp / node / ffmpeg 均在位 |
| 发布 | **v0.3.4**，id `467550479`，`published_at` 2026-12-03T10:08:49Z，<https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.4>；tag `v0.3.4` 指向打包提交 `016a695` |
| 资产 | `latest.yml` 341 B `sha256:d861a32d…cce5`；`YTVDLT.Setup.0.3.4.exe.blockmap` 240,481 B `sha256:f57d4d11…8a1e`；`YTVDLT.Setup.0.3.4.exe` 229,241,057 B `sha256:c2548c98…cd12`。三个资产的 GitHub `digest` 均非空，且与本机实算逐字符一致 |
| latest.yml 回读 | 从 Release 下载 `latest.yml` 与本地逐字节相同（341 B，`d861a32d…cce5`） |
| 发布后校验 | ① `releases/latest` 返回 `v0.3.4`、`draft=false`；② 三个资产 `digest` 与本地 SHA-256 相同；③ `git rev-list -n1 v0.3.4` == 打包提交 `016a695`（发布时的 dev HEAD；发布后仅追加文档提交，未移动 tag） |
| 发布状态 | **已发布**（业主明确指令）；`main` 尚未合并本版，PR 仍由业主创建 |

## 0.3.5 构建（2026-12-09）

| 项 | 内容 |
|---|---|
| 版本 | 0.3.5（根 `package.json` 与 `apps/desktop/package.json` 同步；十进制进位） |
| 提交 | `134d9fc`（提版 + 随包说明 + CHANGELOG + 中英 README + 预算）。打包在提交前于工作树完成，**随包内容与该提交一致**（该提交另含不随包的文档 / 预算 / 测试改动） |
| 命令 | `node scripts/build-desktop.mjs` → `node node_modules/electron-builder/cli.js --config apps/desktop/electron-builder.yml --config.directories.output=dist-0.3.5 --win nsis`。用随包 `resources/runtime/win-x64/node.exe`（v24.22.2）跑（坑 153：本机 PATH 无 node / pnpm，pnpm 走 corepack 垫片）。**未打便携版**（铁律 9：便携版与更新清单属点名项） |
| 产物 | `dist-0.3.5/YTVDLT.Setup.0.3.5.exe` 229,256,611 B `sha256:d6281b58…a13b02`（完整 `d6281b582f121794425df0bd21114883cad3202c95b990a6b6c503d7f3a13b02`）；`YTVDLT.Setup.0.3.5.exe.blockmap` 240,826 B `sha256:c03523f6…ada6`；`latest.yml` 341 B `sha256:743f62b4…8ddc3` |
| latest.yml | `version: 0.3.5`，`path` / `files[0].url` 均为点号名 `YTVDLT.Setup.0.3.5.exe`（D-313 起本地构建名本身就是点号，无需手工改写），`size` 229,256,611，`sha512` 与安装包实算的 base64 一致，`releaseDate` 2026-12-09T10:21:10.324Z |
| 校验 | `check-release --latest-yml dist-0.3.5/latest.yml` → **8 pass / 0 fail**；asar 内验到本轮代码指纹（`arbitrateRuntimeState` / `sawActive` / `portableUnsupported` / `0.3.5`）；`win-unpacked/YTVDLT.exe` 版本资源含 0.3.5；打包未破坏根 `package.json`（14 条 scripts / 9 个 devDependencies 齐全） |
| 发布 | **待业主授权，且须先把 0.3.5 的提交合进 `main`**：`af81537`（D-331…D-336）已由 PR #28 合入 `main`（`82cfcf8`），`134d9fc` 仍在 `dev`；tag 必须指向 `main` 头（§11） |
| 未做 | 未打便携版；**未做安装 / 升级 / 卸载真机验证**（三条修复均只有自动化证据）；未发布 Release |

## 0.3.5 发布（2026-12-09）

| 项 | 值 |
|---|---|
| Release | **v0.3.5**，id `475024940`，`published_at` 2026-12-09T10:42:02Z，<https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.5> |
| 指向的提交 | `06c67c9`（PR #29 的合并提交，即发布时的 `main` 头）。与打包内容的差异为零：`git diff 134d9fc 06c67c9 -- apps packages` 为空 |
| 资产 | `latest.yml` 341 B `sha256:743f62b4…8ddc3`；`YTVDLT.Setup.0.3.5.exe.blockmap` 240,826 B `sha256:c03523f6…ada6`；`YTVDLT.Setup.0.3.5.exe` 229,256,611 B `sha256:d6281b58…a13b02`。三个资产的 GitHub `digest` **均非空**，且与本机实算逐字符一致 |
| 说明语言 | 英文（铁律 14）。四节：What changes for you / Reliability and honesty（D-331…D-336 可追溯括注）/ Verification / Assets |
| latest.yml | 本地构建名自 D-313 起就是点号名，`url` / `path` 无需手工改写；上传后线上资产名与清单一致 |
| 发布后校验 | ① `releases/latest` 返回 `v0.3.5`、`draft=false`，三个资产 `digest` 非空；② 本机 `sha256sum` 与资产 `digest` 逐字符相同；③ `git fetch --tags` 后 `git rev-list -n1 v0.3.5` == `06c67c9` == `main` 头 |
| 上传方式 | §11 固定路径：`git credential fill` 取凭据 → `POST /releases`（**先 draft**，避免出现「已公开但零资产」的窗口）→ `POST uploads.github.com/.../assets?name=<点号名>`（顺序 latest.yml → blockmap → exe）→ `PATCH {"draft":false}` |
| 未做 | **未做安装 / 升级 / 卸载真机验证**；未打便携版（铁律 9）；发布后仅追加本文档提交，**未移动 tag** |

## 0.3.6 构建（2026-12-13）

| 项 | 内容 |
|---|---|
| 版本 | 0.3.6（根 `package.json` 与 `apps/desktop/package.json` 同步；十进制进位） |
| 提交 | 见「发布」行（tag 指向的提交）。asar 内已逐条验到本轮 `release-notes.js`（含「账号与认证（全新）」与「本版更新内容面板」两段） |
| 命令 | `node scripts/build-desktop.mjs` → `node node_modules/electron-builder/cli.js --config apps/desktop/electron-builder.yml --config.directories.buildResources=apps/desktop/build --config.directories.output=dist-0.3.6 -c.extraMetadata.main=apps/desktop/dist/main/main.cjs -c.electronDist=node_modules/electron/dist --win nsis`。系统 node v22.23.4 直接跑 `cli.js`。**只打安装版**（铁律 9） |
| 产物（最终） | `dist-0.3.6/YTVDLT.Setup.0.3.6.exe` **229,418,206 B** `sha256:fe714e7349a10f39e6d49ea587a0b58c65c5a50478d4323d96c61154a038773c`；`*.blockmap` 241,045 B；`latest.yml` 341 B（`version: 0.3.6`，点号资产名，`size` 229,418,206） |
| 被作废的三轮 | ① `229,416,623 B / sha256:f127dcaa…`：首轮误带 `portable` 且 `release-notes` 数字非最终值。② `229,416,660 B / sha256:78eb8276…`：真实发布过一次，业主指出**说明只写了最后三条修复**（0.3.5 之后实际是 D-338…D-353），按完整变更集重写后重打。③ `229,417,982 B / sha256:25118327…`：**真实发布过一次且业主已安装**，`release-notes.js` 重写时漏了一个 `{`，浏览器把整段 `<script>` 判为语法错误、静默不执行 → 设置页「本版更新内容」永远显示「此版本没有附带更新说明」。修好括号、加门禁后重打为本行产物（同版本号原地替换资产，Release 对象与说明正文保留） |
| 校验 | 安装包与 `win-unpacked/YTVDLT.exe` 版本资源 = 0.3.6；256 档图标 DIB 载荷在 exe 内命中（坑 9）；`resources/runtime/` 三件套齐全；asar 2,138,xxx B、内含最终 `release-notes.js`；**无头 Chromium 复跑设置页**：`hasBook:true`、`forVersion('0.3.6')` 命中、点击后标题 `0.3.6 · 2026-12-13`、正文为账号体系那段；打包后就地还原被改写的根 `package.json`（坑 2），`git diff` 仅剩 `version` 一行 |
| 发布 | **v0.3.6**，tag 指向 `dev` 上本轮最后一个提交（`9403fd0`）；资产以「删旧传新」原地替换，Release id `480032060` 不变。**踩到一个新坑并已记进手册坑 74**：先删远端 tag 导致 Release 被 GitHub 打回 draft、`tag_name` 变成 `untagged-<sha>`，`/releases/latest` 一度返回占位 tag；用 `PATCH {tag_name, target_commitish, draft:false}` 恢复成 `v0.3.6` 并复验通过 |
| 门禁新增 | `scripts/check-ui-syntax.mjs`：把 `packages/ui/src` 下每个 `.js` 用 `vm.Script` 当**经典脚本**编译一次（只编译不执行），语法错误即红；已接入 `local-gate.mjs` 的常规链与 final seal，`tests/unit/gate-hardening.test.ts` 里钉住「当前树 0 失败」。**这道闸是事故后补的**：此前行数预算只数行、`check-release` 只 grep 版本字符串、typecheck 不覆盖纯 `.js` |
| 未做 | 未打便携版；**未做安装 / 升级 / 卸载真机验证**（本轮由业主在真机装第一个缺陷包复现，修好后可再次覆盖安装验证） |
| 教训 | ① 发版说明必须覆盖 **上一版 tag → 本次提交** 的全部用户可见变更（`git log --oneline <prevTag>..HEAD` 逐条过）；② **改完随包的渲染层文件必须跑单测**——`tests/unit/settings-release-notes.test.ts` 一秒就能抓住这次语法错误，我却只跑了 `check-file-size` / `check-release` 两个「只数行、只比字符串」的门就打了包。**这两个缺口现在都有闸**：说明覆盖范围靠 BUILD-HISTORY 这条规矩，语法靠 `check-ui-syntax` |

## 0.3.6 之后 · D-354 / D-355 更新安装链 P0 修复（待打包，尚未产出安装包）

| 项 | 内容 |
|---|---|
| 状态 | **代码与离线测试已完成，未打包、未产出新安装包、未发布**（业主 2026-12-15 指令：先不打包，等点名后再打测试版） |
| 组件升级（D-354） | `electron-builder` 26.18.0 → **26.18.1**（同步 `app-builder-lib` / `builder-util` / `dmg-builder` / `electron-builder-squirrel-windows` 26.18.1、`builder-util-runtime` 9.7.1）；`electron-updater` 6.8.11 → **6.8.12**；Electron 保持 45.2.2；`pnpm-lock.yaml` 已锁定；`templates/nsis` 26.18.0→26.18.1 零差异 |
| 代码修复（D-355） | 安装包外部暂存（`<temp>\YTVDLT-update\<uuid>\`，真实复制 + 复验 + realpath 边界）；`app-update-service` 移除 `openPath` 回退；等待器（BOM ps1 + `cmd start /B` 启动 + ACK/GO 武装 + 主 PID/同路径子进程等待 + 定向超时处理 + launch log/弹窗）；NSIS `customCheckAppRunning` 改 `ExecutablePath -ieq $env:YTVDLT_TARGET_EXE`（CIM，fail-closed）；暂存清理仅在目标版本启动且哈希相符时执行 |
| 打包后必须补的验证 | ① 检查最终 `dist-<ver>/YTVDLT.Setup.<ver>.exe` 的安装器与内嵌卸载器均注入本版 `installer.nsh`（`customCheckAppRunning` 使用 CIM 精确路径，不含 StartsWith/taskkill /IM）；② 真实安装 / 覆盖升级 / 卸载 / 静默升级；③ 用旧版本（D-328 之前的 0.3.4、以及 0.3.5/0.3.6）实际走「应用内检查更新→下载→安装→退出→安装器→升级→新版本启动」，核对 `updates\installer-launch.log` 的 `launched:` 与新版本号；④ 复测把安装包移出安装目录外仍可手装、以及不误杀其它目录同名进程；⑤ 打包记录（体积 / SHA-256 / asar 内验）按本节模板补写进 BUILD-HISTORY 并在 CHANGELOG 加行 |
| 未做 | 未打包、未真机验证、未发布、未开 PR / 未改版本号（0.3.6 保持不变） |

## 0.3.6 之后 · D-358 用户数据与安装目录解耦（待打包，尚未产出安装包）

| 项 | 内容 |
|---|---|
| 状态 | **代码、文档与自动化测试已完成，未打包、未产出新安装包、未发布、未改版本号**（业主未点名打包；按铁律 12 不主动打包/推送） |
| 数据目录（D-358 阶段 A） | `data-dir.ts`：NSIS 安装版无论安装目录是否可写一律 `%APPDATA%\YTVDLT`（`mode=appdata`，不再用写探针把可写安装目录判为 portable）；Portable 仅由 `PORTABLE_EXECUTABLE_DIR` 识别，可写用便携目录（`portable`），不可写回退 AppData 并记录原因（`portable-fallback`）；开发版保持历史 AppData（`development`）。`startup/environment.ts` 把 `PORTABLE_EXECUTABLE_DIR` 显式传入；未改 `appId` / `productName` / Chromium `userData` 与目录内部结构 |
| 旧数据迁移（D-358 阶段 B） | 新增 `apps/desktop/build/migrate-user-data.ps1`（PowerShell 5.1 纯 ASCII，脚本版本 1.0.0）；`installer.nsh::ytvdltMigrateUserData` 在 `customCheckAppRunning` 确认旧程序退出后、旧版本卸载与目录清理之前执行（安装器构建专用，`!ifndef BUILD_UNINSTALLER`）；只复制白名单（`config/`、`auth/` 含 Vault 密文逐字节、`thumbs/`、`logs/`、`runtime-state.json`、`runtime-hash-cache.json`、`updates/` 三个控制标记）到暂存目录 → 逐文件大小 + SHA-256 校验 → 合并进 `%APPDATA%\YTVDLT`（不覆盖不同字节）→ 最后原子写 `user-data-migration.json`（`scriptVersion` + 清单）；退出码 10 冲突 / 11 读写 / 12 校验 / 13 标记 / 14 源损坏或重解析点 / 15 参数，任何非零退出 `SetErrorLevel 2` + `Quit` 中止安装；冲突保留双方原始数据并写 `%APPDATA%\YTVDLT.migration-conflict-*\report.txt` + 完整副本；`work/`、`auth-work/`、安装包本体不迁移；日志 `%APPDATA%\YTVDLT-migration.log` |
| 应用内一致性（D-358 阶段 C） | 新增 `apps/desktop/src/main/task-request-repair.ts`：恢复任务快照时保留 D-236 实时代理重注入，并把旧的 `<安装目录>/work/<taskId>` 临时目录重定位到当前 `<dataDir>/work`（用户配置的 temp 目录、`.ytvdlt-incomplete`、私有模式分别处理）；ConfigStore / HistoryStore / TaskStore / AuthService / CookieVault / 缩略图缓存 / 运行时状态与哈希缓存零格式改动 |
| 打包后必须补的验证 | ① 检查最终 `dist-<ver>/YTVDLT.Setup.<ver>.exe` 安装器包含 `ytvdltMigrateUserData` 与内嵌 `migrate-user-data.ps1`、卸载器不含迁移调用、`customCheckAppRunning` 位于 `uninstallOldVersion` 前；② 用真实 0.3.5 / 0.3.6 安装版（数据在安装目录）走「检查更新/覆盖安装 → 旧程序退出 → 迁移 → 旧卸载器 → 新版启动」，核对主题/语言/下载路径/历史/任务快照/Profile/Vault 密文与迁移日志、标记；③ 全新 0.3.7 安装（无旧数据 no-op）、Portable 便携目录数据隔离与只读回退、Program Files 安装各走一遍；④ 制造一次冲突（目标已有不同 config）确认安装中止、双方数据保留、`report.txt` 可按指引处理；⑤ 打包记录（体积 / SHA-256 / asar 内验）按本节模板补写进 BUILD-HISTORY 并在 CHANGELOG 加行，release-notes 补本版双语条目 |
| 未做 | 未打包、未真机验证、未发布、未开 PR、未改版本号（0.3.6 保持不变） |

## 0.3.7 构建（2026-12-19）

| 项 | 内容 |
|---|---|
| 版本 | 0.3.7（根 `package.json` 与 `apps/desktop/package.json` 同步；十进制进位） |
| 提交 | `840defb`（提版 + `release-notes.js` 0.3.7 双语说明 + CHANGELOG；打包时工作树干净，含 D-354…D-364 全部代码） |
| 命令 | `node scripts/build-desktop.mjs` → `ELECTRON_BUILDER_BINARIES_MIRROR=... CSC_IDENTITY_AUTO_DISCOVERY=false node node_modules/electron-builder/cli.js --config apps/desktop/electron-builder.yml --config.directories.buildResources=apps/desktop/build -c.extraMetadata.main=apps/desktop/dist/main/main.cjs --config.directories.output=dist-0.3.7 -c.electronDist=node_modules/electron/dist --win nsis`。**只打安装版**（铁律 9） |
| 产物 | `dist-0.3.7/YTVDLT.Setup.0.3.7.exe` **229,436,742 B** `sha256:f9f732fe6a62cb476072edac2de8a3dd04e672ab24b1bb439daafe17134e4d29`；`YTVDLT.Setup.0.3.7.exe.blockmap` 240,884 B `sha256:52d9240e1d25f59978f66588bebde80bf5d6b68c55e2c1fd6a24ea3bd6d2ad40`；`latest.yml` 341 B `sha256:208bda10551990cf95d11ff49b407ad1d0c2d0d8b8de281e062e02d9f0a2adb0` |
| latest.yml | `version: 0.3.7`；`path` / `files[0].url` 均为点号名 `YTVDLT.Setup.0.3.7.exe`；`size` 229,436,742；`sha512` 与安装包实算 base64 一致；`releaseDate: 2026-12-19T03:15:28.761Z` |
| 校验 | `check-release --only latest-yml --latest-yml dist-0.3.7/latest.yml` PASS；`check-release --only cleanup-whitelist` 3/3 PASS；`win-unpacked/YTVDLT.exe` FileVersion 0.3.7 / ProductVersion 0.3.7.0；`win-unpacked/resources/runtime/runtime-manifest.json` 与源码树 SHA-256 相同；`app.asar` 2,181,021 B 含 0.3.7 随包说明中英文正文与 D-364 `punycode` 文本；打包后根 `package.json` 未被留改（git status 干净） |
| 发布 | **已发布**（见下一节） |
| 未做 | 未打便携版；**未做安装 / 升级 / 卸载真机验证**（D-355/D-356/D-358 的真机升级清单仍待业主在真机走查）；未发布前不得宣称升级不丢数据 |

## 0.3.7 发布（2026-12-19）

| 项 | 值 |
|---|---|
| Release | **v0.3.7**，id `488737556`，`published_at` 2026-12-19T03:25:51Z，<https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.7> |
| 指向的提交 | `49a0454298ea1b770e920bb889aac397e3c093a0`（提版 + 构建记录提交；业主于 2026-12-19T03:21:39Z 将 PR #42 合并进 `main` 为 `00b561165e84a0084fe874f7aef89466d72dae1a`，tag 指向 PR head `49a0454`，与合并后 `main` 的应用代码 diff 为 0；`main` push CI run `50437113192` success） |
| 资产 | `latest.yml` 341 B `sha256:208bda10551990cf95d11ff49b407ad1d0c2d0d8b8de281e062e02d9f0a2adb0`；`YTVDLT.Setup.0.3.7.exe.blockmap` 240,884 B `sha256:52d9240e1d25f59978f66588bebde80bf5d6b68c55e2c1fd6a24ea3bd6d2ad40`；`YTVDLT.Setup.0.3.7.exe` 229,436,742 B `sha256:f9f732fe6a62cb476072edac2de8a3dd04e672ab24b1bb439daafe17134e4d29`。三个资产的 GitHub `digest` 均非空，且与本机实算逐字符一致 |
| 说明语言 | 英文（铁律 14）：Updates and installation / Data directory and migration / Queue, UI and security / Verification / Assets |
| latest.yml 回读 | 从 Release 下载 `latest.yml` 与本地逐字节相同（341 B，`208bda10…adb0`） |
| 发布后校验 | ① `releases/latest` 返回 `v0.3.7`、`draft=false`、`name=YTVDLT 0.3.7`；② 三个资产 `digest` 与本地 `sha256sum` 逐字符相同；③ 远端 tag ref `refs/tags/v0.3.7` → `49a0454298ea1b770e920bb889aac397e3c093a0` == 发布时 `dev` HEAD（本机 `git fetch --tags` 遇到 schannel 瞬态握手失败，改用 GitHub API `git/ref/tags/v0.3.7` 校验）；④ PR #42 CI（run `50436666180`）success：222 files / 3981 passed / 3 skipped，覆盖率 93.28 / 86.84 / 94.18 / 93.28 |
| 上传方式 | §11 固定路径：`git credential fill` → `POST /releases`（**先 draft**）→ `uploads.github.com` 依次传 `latest.yml` → `blockmap` → `exe` → `PATCH {tag_name,target_commitish,draft:false}` |
| 未做 | **未做安装 / 升级 / 卸载真机验证**（0.3.5/0.3.6 数据迁移与旧卸载器链路仍待业主真机走查）；未打便携版（铁律 9）；发布后仅追加本文档与 README 数字提交（`30b441e`，在 `dev` 上，`apps/ packages/ scripts/` diff 为 0），未移动 tag |

## 0.3.8 构建（2026-12-29）

| 项 | 值 |
|---|---|
| 来源 | `dev` 分支；提版 + 本版说明 + 变更日志与 D-365…D-376 代码同批产物；唯一打包入口 `node scripts/pack-desktop.mjs --output=dist-0.3.8 --win=nsis`，设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/` |
| 随包运行时 | yt-dlp `2026.12.12`（`4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6`，23,676,803 B，`source: latest`）；node `v24.22.2`；ffmpeg dated tag `autobuild-2026-12-22-12-44`；`check-runtime` 3/3 required OK，`verify-pack-runtime` OK |
| 产物 | `dist-0.3.8/YTVDLT.Setup.0.3.8.exe` **229,548,063 B** `sha256:8306fb1368debb21d9d7c81d2802fdfb33ed3ce74c49b6a34b13fe04615f67df`；`YTVDLT.Setup.0.3.8.exe.blockmap` 239,798 B `sha256:4f5d904ef30f97154d912fd5df0cb5fca8248143806b9723bc7c8ed7f291fdaf`；`latest.yml` 341 B `sha256:6a60146fa8625bbc0877cf31d3ff1b638440facbd505912cacad012423954890` |
| latest.yml | `version: 0.3.8`；`path` / `files[0].url` 均为点号名 `YTVDLT.Setup.0.3.8.exe`；`size` 229,548,063；`releaseDate: 2026-12-29T14:15:37.547Z` |
| 校验 | `win-unpacked/YTVDLT.exe` ProductVersion `0.3.8.0`；`win-unpacked/resources/runtime/runtime-manifest.json` 与源码树 SHA-256 相同；打包后根 `package.json` 未被 electron-builder 留改；`check-release --version 0.3.8` 全项通过 |
| 打包插曲 | 首次运行在 `build-desktop.mjs` 清 `apps/desktop/dist` 时触发本机 safe-delete 守卫 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`（77 文件 > 50 阈值）；按 BUILD §6 避让方式把旧生成目录改名为 `apps/desktop/_tmp_dist_prev_*` 后原样重跑成功，未使用任何永久删除 |
| 未做 | 未打便携版（铁律 9）；未做安装 / 升级 / 卸载真机验证，D-355/D-356/D-358 的真机清单仍待业主走查 |

## 0.3.8 发布（2026-12-29）

| 项 | 值 |
|---|---|
| Release | **v0.3.8**，id `502510138`，`published_at` 2026-12-29T14:34:05Z，<https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.8> |
| 指向的提交 | `64179a76e70104702cf5b8603569051389ade9c4`（`dev` 上的提版 + 本版说明提交；tag 指向该提交，与 `main` 上的应用代码 diff 为 0；PR 与合并仍由业主自行操作） |
| 资产 | `latest.yml` 341 B `sha256:6a60146fa8625bbc0877cf31d3ff1b638440facbd505912cacad012423954890`；`YTVDLT.Setup.0.3.8.exe.blockmap` 239,798 B `sha256:4f5d904ef30f97154d912fd5df0cb5fca8248143806b9723bc7c8ed7f291fdaf`；`YTVDLT.Setup.0.3.8.exe` 229,548,063 B `sha256:8306fb1368debb21d9d7c81d2802fdfb33ed3ce74c49b6a34b13fe04615f67df`。三个资产的 GitHub `digest` 均非空且与本机实算逐字符一致 |
| 说明语言 | 英文（铁律 14）：导自 `release-notes.js` 的 0.3.8 `en` 正文，与设置页「本版更新内容」同源 |
| 上传方式 | §11 固定路径：`git credential fill` → `POST /releases`（**先 draft**，`target_commitish` 用 `dev` 提版完整 SHA）→ `uploads.github.com` 依次传 `latest.yml` → `blockmap` → `exe` → `PATCH {draft:false}` |
| 发布后校验 | ① `releases/latest` 返回 `v0.3.8`、`draft=false`、`name=YTVDLT 0.3.8`；② 三个资产 `digest` 与本地 SHA-256 逐字符相同；③ `git fetch --tags` 后 `git rev-list -n1 v0.3.8` == `git rev-parse HEAD` == `64179a76e70104702cf5b8603569051389ade9c4` |
| 未做 | **未做安装 / 升级 / 卸载真机验证**（D-355/D-356/D-358 清单仍待业主真机走查）；未打便携版（铁律 9）；发布后仅追加本文档的发布记录提交，未移动 tag |

## 0.3.9 构建（2027-01-01）

| 项 | 值 |
|---|---|
| 来源 | `dev` 分支 `761d103`（D-381…D-387 全部在库）之上按 D-388 压缩 `release-notes.js` 至 339 行并还原行数预算 375 后重打包；唯一打包入口 `node scripts/pack-desktop.mjs --output=dist-0.3.9 --win=nsis`，设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/` |
| 随包运行时 | yt-dlp `2026.12.12`（上游无更新版本，lock 仅 `updatedAt` 刷新）；`check-runtime` / `verify-pack-runtime` 在打包编排内通过 |
| 产物 | `dist-0.3.9/YTVDLT.Setup.0.3.9.exe` **229,562,133 B** `sha256:3574f2882f160684c5f49a10e852906ff21bc2acb4ebc8795e6773dcbb54f427`；`YTVDLT.Setup.0.3.9.exe.blockmap` 239,758 B `sha256:59410af297d6e735047e876f2ceb92790121990951bc316b53c2591ddf4ac402`；`latest.yml` 341 B `sha256:4fcc3295f9cd677c9d5e33ecff806a3b009cadab9bf8381b8804f5b6f78f8a7b` |
| latest.yml | `version: 0.3.9`；`path` / `files[0].url` 均为点号名 `YTVDLT.Setup.0.3.9.exe`；`size` 229,562,133；`releaseDate: 2027-01-01T15:13:46.453Z` |
| 校验 | `typecheck` 5/5；全量测试 4406 过 / 8 跳过 / 0 失败（`--retry=2` 消化真实进程用例在本机并行负载下的基础设施抖动，单跑均绿）；E2E 31/31 + 反例 5/5；`check-file-size` 0 violations；打包后根 `package.json` 保持发版基准（唯一入口内建还原，坑 2 未触发） |
| 打包插曲 | D-388 重打包前将旧构建目录改名为 `apps/desktop/_tmp_dist_prev_20270101-repack` 与 `dist-0.3.9-prev-20270101-repack` 规避本机 safe-delete 守卫（零删除）；沙盒内 coverage 汇总被守卫系统性阻断（worker 分片 >50 触发批量删除阈值），覆盖率门禁交由 CI 侧权威执行 |
| 未做 | 未打便携版（铁律 9）；未做安装 / 升级 / 卸载真机验证（D-355/D-356/D-358 清单仍待业主走查）；D-383/D-384 的安装版真机人工验收未做（见手册 §10） |
