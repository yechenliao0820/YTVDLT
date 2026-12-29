# YTVDLT

[English](README.md) · **简体中文**

[![最新版本](https://img.shields.io/github/v/release/yechenliao0820/YTVDLT?style=flat-square&color=1d63b8)](https://github.com/yechenliao0820/YTVDLT/releases)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4?style=flat-square)
![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)
![Renderer](https://img.shields.io/badge/renderer-zero--dependency-eef2f6?style=flat-square)
![License](https://img.shields.io/badge/license-Non--Commercial-orange?style=flat-square)

Windows 桌面视频 / 音频下载器。**装上就能用**：`yt-dlp`、FFmpeg、Node.js 与
aria2c 全部随包，不需要预装 Python / Node / FFmpeg，不用配 `PATH`，也不会在
首次启动时弹「找不到引擎」。

- 平台：Windows 10（1809+）/ Windows 11，x64
- 外壳：Electron 45 + TypeScript；渲染层是纯 HTML/CSS/JS，**零运行时依赖**
- 下载引擎：随包 `yt-dlp`，可校验、可在运行时替换
- 可维护性：单向分层约束让全部队列逻辑都能离线测试

## 最新版本 — 0.3.7

| | |
|---|---|
| 发布日期 | 2026-12-19 |
| 安装包 | `YTVDLT.Setup.0.3.7.exe` —— NSIS 安装版，Windows x64，229,436,742 B |
| SHA-256 | `f9f732fe6a62cb476072edac2de8a3dd04e672ab24b1bb439daafe17134e4d29` |
| 标签 / 发版基准 | `v0.3.7` |
| 下载 | [Release 0.3.7](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.7) · [全部版本](https://github.com/yechenliao0820/YTVDLT/releases) |

**0.3.7 改了什么** —— 更新可靠性、稳定的数据目录，外加两处可信修复（D-354…D-364）。

**更新与安装。** 应用内更新先把安装包复制到安装目录之外，只通过 ACK/GO 等待器启动；
进程按完整 exe 路径识别，只处理本安装实例。等待器 ACK 预算提高到 8 秒，覆盖慢机冷启动
PowerShell；0.3.5 / 0.3.6 的一次性升级预检在另一安装目录仍有实例运行时先行中止，提示先
关闭所有 YTVDLT 实例（含便携版）。

**数据目录与迁移。** 安装版的数据固定放在 `%APPDATA%\YTVDLT`，不再取决于安装目录是否
可写；只有便携版使用自己的目录。从 0.3.5 / 0.3.6 升级时，安装器在卸载旧版前把旧安装
目录里的配置、加密账号、历史、任务快照、封面与日志迁移出来——先暂存、逐文件 SHA-256
校验，冲突时中止安装并保留双方副本。手动安装即使改了安装目录，也按注册表记录的旧安装
位置迁移；异常中断留下的 auth 孤儿 vault/临时文件会记 WARN 忽略，不再让安装卡在错误码 14。

**队列、界面与安全。** 视频与音频分开下载时，队列卡片在视频流阶段就提前显示「音频流 ·
尚未开始」；切换中英文不再闪白（去掉遮罩，重载复用 220 ms 页面进入动画）；公共后缀
快照同时保存 Unicode 与 punycode（`xn--`）变体，IDN 公共后缀不再能授权无关兄弟站点。
D-354 同时升级到 electron-builder 26.18.1 / electron-updater 6.8.12。

安装包**未做代码签名**，首次运行 SmartScreen 会提示一次。

## 截图

以下图片全部由**真实 UI 页面**在无头 Chromium 中重新渲染生成，尺寸
1280×800（任务详情页为 1280×480）。任务行是注入真实渲染层的代表性示例数据
（与 E2E 用例同一机制），因此一张图里能同时看到下载中、解析中、已完成、
已取消、失败，以及两种本地文件状态提示；其中一条合并下载显示的是**产物大小**
（「共 308 MB」）而不是某一条流。账号图是**全新安装**的状态（三站均未登录）；
登录成功后该行会变成「已登录：<站点>」，按钮变成「重新登录」。

| 下载队列 —— 浅色主题（中文），含文件状态提示 | 下载队列 —— 深色主题（英文） |
|---|---|
| ![队列](docs/assets/queue.png) | ![队列·深色](docs/assets/queue-dark.png) |

| 设置 —— 分区目录跟随滚动 | 设置 → 关于 —— 许可表格与英文许可全文 |
|---|---|
| ![设置](docs/assets/settings.png) | ![许可声明](docs/assets/settings-licence.png) |

| 设置 → 账号与认证 —— 每个网站的登录状态与手动导入 |
|---|
| ![账号与认证](docs/assets/settings-auth.png) |

| 删除确认 —— 清理文件需显式勾选 | 更新弹窗 —— 说明来自 GitHub Release |
|---|---|
| ![删除对话框](docs/assets/delete-dialog.png) | ![更新弹窗](docs/assets/update-dialog.png) |

| 任务详情 —— 产物、状态与七项操作 |
|---|
| ![任务详情](docs/assets/task-detail.png) |

仓库的社交预览图也同步更新为 1280×640（`docs/assets/social-preview.png`）。

重新生成：`node scripts/capture-readme-shots.mjs`（只写 `docs/assets/*.png`，
不碰 git 与 E2E 基线）。

## 它是什么

一个只做三件事的 Electron 外壳：编排队列、渲染静态界面、把 `yt-dlp` 当子进程
管起来。真正有意思的是分层边界：

- `packages/core` 是纯 TypeScript，**禁止** import `node:fs`、
  `node:child_process`、`electron`；所有外部能力都通过注入的 port 进来。
- `packages/engine-ytdlp` 负责拼 argv、解析进度行、校验产物；网络与磁盘仍然
  来自 port。
- `packages/ui` 是一组零依赖静态页面，只通过一个白名单 `contextBridge` 与主
  进程通信；渲染层**不碰文件系统**。
- `apps/desktop/src/main/adapters/` 才是真正接入 `node:*` 与 Electron 能力的地方。

也正因为这条边界，队列逻辑、进度解析、更新判定、错误映射与本地文件状态探测
都能用内存文件系统离线测试。`scripts/check-layering.mjs` 强制这条约束。

## 功能

### 下载

- 粘贴链接，选**视频**或**音频**，再选分辨率档位（best / 2160p / 1440p /
  1080p / 720p / 480p / 360p / lowest）或音频码率（192 / 128 / 64 / 32 kbps，
  可转 MP3 / M4A）。**最低画质重新变成一个真选项**：它按**相对排序**向引擎要
  最小的流，而不是把某个数字钉死——所以只有 480p 的源就取 480p，纯音频源也
  不会凭空长出一条视频流。（D-133）
- 批量导入：粘贴 TXT 清单（一行一个 URL）或播放列表链接。播放列表会实时解析、
  预览条目并默认全选，一次确认生成 N 个独立任务；每条都能单独取消 / 重试。
  （D-129、D-130）
- **可选的分类目录。** 开启「按站点分目录 / 按播放列表分目录」后，下载产物落进
  `<输出>/<站点>/<播放列表>/` 而不是平铺一个文件夹——目录层是引擎输出模板的
  一部分，磁盘上的目录树与配置所见一致。（D-275）
- **「支持的网站」读的是你自己那个引擎。** 面板列出随包 `yt-dlp` 实际报告的
  内容（`--list-extractors`）——站点数、子提取器数、引擎版本——支持搜索、排序、
  刷新与分页。**刻意不做兜底名单**：读不到引擎就如实说明，绝不编造站点名。
  `GenericIE` 单独说明，因为它会认领任何 http(s) URL。（D-134）
- **URL 入队前的支持状态预检。** 提交时由同一个引擎判定
  `SUPPORTED` / `UNSUPPORTED` / `NO_MEDIA` / `INDETERMINATE` / `TIMEOUT` /
  `CANCELLED` 六种状态，**只有「明确不支持」才拦截**；其余一律放行，真失败时
  按引擎自己更准确的错误失败。一个「页面里没有视频」不会被报成「站点不支持」。
  单链接输入框会在**创建任务之前**先问引擎：明确拒绝用界面语言显示；预检
  未确认（无媒体 / 不确定 / 超时）会先问「是否仍要加入队列」，不再静默入队。
  **预检现在可以取消**：单链接输入框提供停止按钮，TXT / 播放列表批量导入显示
  「已检查 / 总数」并带取消操作。取消会终止引擎子进程，且**一个任务都不入队**，
  批量结果明确标记「已取消」。（D-134、D-139、D-156）
- 真实文件名：不再隐式启用 `--restrict-filenames`，中文标题、空格与标点得以
  保留；存量配置经 schema v1 → v2 自动迁移。重复下载会另存为独立的
  ` (1)` / ` (2)` 副本，不再误报 `ALREADY_DOWNLOADED`。（D-110、D-101）
- 进度不只是百分比：已下载 / 总大小、实时速度、剩余时间；引擎报不出来的字段
  单独隐藏，不拿 0 冒充。未知百分比保持不确定动画，真正的 `0` 仍显示
  `0.0%`。（D-107、D-111、D-112）
- **完成的任务报的是你拿到那个文件的大小。** 合并的 `video+audio` 下载要跑两段传输
  再合并，传输数字不是产物：245 MB 的视频过去会停在 50 MB 的音频流上。现在每条流
  单独跟踪、任务百分比按字节加权（绝不平均百分比），全部流结束后卡片显示磁盘上实测
  的文件大小。（D-345、D-353）
- 默认使用 yt-dlp 自带下载器。可选的外部 aria2c 会让 yt-dlp 完全不输出进度
  模板：A/B 实测同一条 17.6 MB 视频 aria2c **0 行**、原生 **6 行**；一段
  14 分 56 秒的 1080p HLS 分别为 89 秒与 24 秒（3.7 倍）。这是该视频与该
  测试环境下的结果，不代表所有站点都能获得同样提升。
- 有活动任务时队列每 400 ms 轮询，只就地更新数字，缩略图不闪烁；空闲时回到
  1.2 s。（D-112）
- **命令模板。** 在「设置 → 命令模板」保存一组命名的 yt-dlp 参数（每行一个），
  也可以删除。每个参数都由主进程按**正向白名单**校验——`--exec`、
  `--config-locations`、`--cookies-from-browser` 这类危险选项会被拒绝，而不是
  被信任。暂未提供就地编辑入口；底层 store 已支持。（D-139）
- 取消、重试、打开文件、打开文件夹、多选、排序、批量删除、清空历史。

### 产物可信

- 字幕语言过滤、自动字幕、嵌入与独立字幕文件，由下载计划落到 yt-dlp 参数。
- 每次下载后逐个校验产物：字节级检查、`ffprobe`、全解码、时长容差、流完整性。
  截断的文件会被判**失败**，而不是「已完成」。
- 到 100% 不代表结束：合并、后处理、校验都作为真实阶段显示（「合并视频中」/
  「整理中」），只有校验通过才出现绿色满条。（D-115）
- 任务详情页与日志页；错误报告可一键复制，其中的链接已脱敏。失败卡片还带一句
  普通用户能读懂的原因，例如「网络连接失败」。（D-109）

### 本地文件与任务生命周期

这是 0.2.8 的重点。任务历史记录与磁盘上的文件是两件事：

- **删除幂等**：`ENOENT` / `ENOTDIR` 表示本地清理已经完成，历史记录照常删除。
  文件占用、权限不足、磁盘不可用等错误**不会被吞掉**：记录保留，并回报真实
  的 OS 原因。（D-120）
- **不误伤其它任务**：若另一个在册任务仍引用同一物理文件，该文件跳过回收，
  不因删除一条记录而被删掉。删除范围绝不超出引擎为该任务登记的路径。
- **按需文件状态检测**：只检测已完成任务，只按记录里的产物路径 `stat`，
  **不扫描目录**。结果缓存 1.5 s，在加载、重新进入页面、点击打开操作时强制
  重查。状态分为 `present / missing / inaccessible / unavailable / invalid`。
- **反馈准确**：文件不存在不影响打开原文件夹；磁盘临时故障不会被误判成
  「用户删了文件」。卡片只加一句轻量提示，保留「已完成」徽章，不隐藏卡片、
  不自动删除历史。（D-120）
- 文件一律经 `shell.trashItem` 移入**回收站**，绝不 `rm -rf`。

### 使用体验

- 视频封面本地缓存：持久索引、可配置上限（128 MiB / 500 个文件 / 30 天）、
  自动清理、在用封面保护；被清理的封面同样进回收站。（D-103）
- 全局导航栏、全屏单一真相（菜单 F11 与界面按钮共用）、浅色 / 深色 / 跟随
  系统、强调色、减少动态效果、主窗口响应式布局。冻结截图页面仍保持固定的
  1280×800 画幅。（D-106）
- 中英文界面运行时切换，共用同一套键表。
- 无痕模式：关闭窗口时清空任务历史，**不动本地文件**。
- 下载位置可选：视频与音频可分别存放；选完先探测目录是否可写，不可写就不保存。
- 设置页按分区组织，左侧目录跟着滚动高亮，点一下就跳过去；设置 → 关于按
  层级列出许可信息。
- 版本号由主进程 `APP_INFO` 提供；页面跳转与语言切换不再丢版本，无法确认时
  显示 `v—` 而不是一个看似合理的旧号。（D-114）
- **首次启动跟随系统语言**：简体、繁体或任何中文系统默认中文界面，其余默认
  英文；识别结果立即持久化——之后每次启动都读保存的值，只有你在设置里手动
  切换才会变。（D-147）界面字典目前是简体中文 + 英文两套，繁体系统显示简体
  文案。
- **「觉得这个版本怎么样？」**：同一版本第 3 次启动、且没有进行中的任务时，
  会温和地问一次，喜欢就去 GitHub 点个 Star。每个版本最多出现 2 次，可以
  「以后再说」或「不再提醒」；升级到新版本才会重新问起。（D-148）

### 保持最新

更新刻意分成两条独立路径——引擎过旧会让所有下载失效，而软件本体可能完全正常。

| | 应用本体 | yt-dlp 引擎 |
|---|---|---|
| 来源 | 本仓库的 GitHub Releases | yt-dlp 官方发布源 |
| 检查 | 启动时（可关）、6 小时节流、或手动 | 启动时（可关）、24 小时节流、或手动 |
| 校验 | **复用缓存前**与**启动安装前**都重新计算 SHA-256；基准取发布 `digest` 或 `.sha256` sidecar，两者都没有就拒绝复用、重新下载 | `SHA2-256SUMS` |
| 应用 | 下载安装包，**由你**确认 NSIS 向导 | `.new` 原子替换，校验不过回滚 `.bak` |
| 忽略 | 「以后不再提示此版本」 | — |

可疑文件只改名隔离，绝不永久删除；软件本体从不静默安装。安装包就绪后按钮会
变成「立即安装」并真正发 `install`，不再回到 `download` 的循环。（D-104、D-119）

更新弹窗说明的是**你跳过的整段区间**：读发布列表，把「当前版本 → 待装版本」
之间的每个版本都留下，按版本号从旧到新一版一块。0.3.0 升 0.3.1 时读到的是
从实时发布列表聚合来的正文，而不是一段引用着某个你从未运行过的版本的固定
文案。（D-140）

### 账号与认证

YTVDLT 可以用**你自己的**站点凭据下载需要登录的内容。所有管理都在
「设置 → 账号与认证」里，下载引擎仍然是 yt-dlp——本应用不为任何网站重新开发下载器。

**手动导入 Cookie——始终可用的一条路。** 导入你自己导出的 Netscape `cookies.txt`。
原生对话框与**有界读取**（10 MiB / 100,000 行 / 50,000 条 Cookie / 单行 16 KiB，一律
按字节）都在主进程；渲染层拿不到路径、文件名或任何 Cookie 值。你选择这份文件里的
哪些域名成为该账号，同一站点再次导入会**明确替换**既有凭据。

**应用内登录——Vimeo、Bilibili、YouTube 已登记，可直接登录。** 每个站一个独立
Electron Session、一个不加载 Preload Bridge 的受控窗口；登录完成后只导出**该站声明来源**
的 Cookie，身份提供商（`accounts.google.com`）与登录页自带的第三方追踪 Cookie 永不导出。
导航白名单是**实测**填的，包含站点自己的验证码 / 风控帧（Vimeo 的 hCaptcha、哔哩哔哩的
风控 iframe）——不放行它们，登录根本走不完。三个站都采用「已保存，未验证」策略：应用不
按状态码猜登录是否生效，能不能下到、下到什么，由引擎与站点如实决定。

**每个网站会写明你的状态。** 站点行显示「未登录」或「已登录：<站点>」——过去它们永远只给
同一个「登录」按钮，存下来的账号和没存过完全长得一样。已登录的站点按钮变成「重新登录」；
在账号列表里退出登录会删除凭据**并清掉该站的会话**。

**说清边界，不粉饰。** 真实账号的完整登录链路**还没有在打包版上跑过**（需要你自己的账号，本项目
不用他人的凭据做测试）；若 Google 拒绝嵌入式登录，YouTube 请改用手动导入——能力不会因此关闭。
**关掉登录窗口不等于放弃这次登录**（D-351）：窗口只是站点让你认证的地方，扫码之后可以直接关掉
它，再回来点「完成登录」——站点的 Cookie 仍留在该站独立的会话分区里。**「取消登录」才是放弃**：
它同时清空该分区，下次登录要重新输密码（Vault 里已保存的账号不受影响，仍可正常下载）。若窗口
拦下了站点需要的一次跳转，应用会写一条带域名与路径的日志（**不记**带票据的参数），卡住的登录
可以从 `logs/app-*.jsonl` 里查，不用再猜。
逐站的实测依据、来源清单与仍未验证的部分记录在 `docs/DECISIONS.md` D-348。

**账号如何被使用。** 每个站点一个 Profile。下载链接在**入队前**解析一次并绑定账号，
预检与下载随后使用同一个账号。格式列表 / 字幕 / 播放列表预览也走同一个账号——预览探到的
文件清单不会被另一个账号的下载复用（账号变了就重新探）：**播放列表尤其严格，预览之后换了
账号再确认下载，会被整批拒绝并提示重新预览**，绝不用另一个账号的凭据去下你看到的那份列表。
每个任务拿到**自己那份**短命 Cookie 工作副本，放在 `<dataDir>/auth-work/` 下、只带本次下载**所属站点**的 Cookie（父子域算同一
站：`player.vimeo.com` 的链接会带上 `vimeo.com` 的登录 Cookie），任务结束即删除（直接 unlink，
不进回收站）。Profile 已删除、已过期或无法解密时是**明确报错**——绝不悄悄换成另一个
账号、不回落 legacy `network.cookiesFile`、也不退化成匿名下载。

**凭据存在哪。** Cookie 用系统密钥库（Electron `safeStorage`）加密后放在
`<dataDir>/auth/vault/`；只有非敏感元数据（id、显示名、域名、状态、计数）是明文。
系统加密不可用时应用**拒绝**保存，绝不降级成明文。Cookie 值、密码、Token 与工作副本
路径都不会进入渲染层、日志、崩溃 / 错误报告、普通配置导出或任务快照。

**刻意不支持。** 读取 Chrome / Edge 配置或任何其他浏览器凭据库（`--cookies-from-browser`
在三处被拦截）；绕过 Google 的嵌入式 OAuth 政策（政策不允许嵌入式 User-Agent 时，应用
只提供手动导入，没有任何绕法）；以及任何绕过 DRM、付费墙、会员、验证码、反机器人、地区或
年龄限制、或生成 PO Token 之类安全挑战的能力。站点拒绝请求时，应用如实终止并报错——
不换账号重试、不退回匿名、不做技术绕法。

**Cookie 只对「同一个网站」生效。** 判断依据是域名的**注册边界**，不是简单的后缀截断：
`example.com` 的凭据绝不会发给 `notexample.com`；`co.uk`、`com.cn`、`github.io` 这类**公共
后缀**（第三方可以在其上各自注册站点）永远不能作为账号的授权域名——即便有人把带这种域的
Cookie 文件导进来，它也一个网站都覆盖不到（D-349）。

**失败原因分别说清。** 登录失效、账号没有该资源的权限、视频不可访问、没有可下载格式、
站点临时故障，是五句不同的话，取自引擎自己的 `ERROR:` 行；引擎在 `WARNING` 行提一句「登录
才有的字幕」不会被当成下载失败的原因。

**已知限制。** Cookie 文件存在**不等于**凭据有效：导入后的账号显示「已配置，未验证」，
只有验证策略给出肯定结论才升级；无法可靠验证的站点就诚实地停在未验证。是否过期由
站点说了算，应用不猜。

### 已知限制

如实列出，不粉饰：

- 播放列表批量入口已接通真实链路（实时预览 → 默认全选 → 一次确认 → N 个独立
  任务）；队列页 live 格式选择器也已接通生产链路（仅视频 / 仅音频 / 合并流 → 结构化选择 →
  `DownloadRequest.format.formatId` → `-f`）；M3 遗留的「播放列表选择」对话框与
  逐格式选择对话框仍为 fixture 预览，作为冻结基线保留，不参与生产路径。格式选择器目前由
  自动化测试（真实 handler → 请求 → argv 链路）与随包 yt-dlp 的离线 `--simulate` 验证，
  **尚未**在打包窗口里对真实站点实际点过；只选视频流不选音频是允许的，结果是不含声音的
  视频文件（面板会在汇总行提示）。
- 安装包未签名；错误报告里仍可能出现 `Engine: unknown`；后处理阶段没有速度 /
  剩余时间，因为引擎不报。
- 「支持的网站」面板与 URL 预检已在真实引擎上做过**离线与在线**验证：2026-11-12
  的两轮在线审计覆盖专用提取器、两种 GenericIE 页面、无媒体页、年龄限制视频与
  不可用视频，**误报 0 项**；「最低画质」在 144/240/360/480/720/1080 六档源上
  实际落到 **144p**（最低档）。DNS 重绑定防护已闭合（D-143）：每条出站连接都钉
  在策略校验过的解析地址上，每次重定向重新解析、重新校验；残余局限（如解析器
  本身被控持）见 D-143「未覆盖」。边界加固沿革见 `DECISIONS.md` D-137 / D-138 /
  D-143。
- 0.3.1 已做真机验证（2026-11-15）：打包安装版上 8 项核心链路全部通过——启动与
  版本真相、应用更新检查（说明实时聚合）、组件状态、真实下载入库、打开文件夹、
  带文件删除（回收站）、下载中取消、二次启动深链预填。0.3.2 至 0.3.5 靠自动化
  门禁（类型检查、全量测试与覆盖率、带反例的截图 E2E）加上打包产物检查（版本
  资源、asar 内容、图标载荷、SHA-256）验证，没有安装后逐项点击。因此关窗到托盘
  的修复（D-220 / D-224，自 0.3.2 起随版）按「代码已修、待现场确认」看待。
  YouTube 等站点需要可达的网络（直连或经你自己的代理）。
- 应用更新每次下载整包（无差量），便携版不参与自更新；便携版同样**不能**就地
  更新随包 yt-dlp——它从临时目录运行、退出即清空（D-333），需要更新引擎请用安装版。
- 不宣称覆盖所有真实设备与所有视频网站；「工程质量与验证」一节的数字是自动化
  测试结论，不是真机全量试用。
- 认证链路（Cookie Vault、每任务凭据工作副本、三站应用内登录）目前由自动化测试与一次
  隔离会话探针覆盖，**真实账号的登录还没有在打包版上完整跑过**；三个站点登记的是实测到的
  登录入口与来源，不等于「已证明能登录成功」（D-348）。

完整清单见 [`docs/AI-MAINTENANCE.md`](docs/AI-MAINTENANCE.md) §10。

## 版本演进 — 0.2.2 → 0.3.7

三十一天十四个版本。主线从界面打磨，走到下载核心的正确性，再走到「文件在应用之外
被移动或删除」这类边界情况，随后是一轮覆盖安全、隐私与真机验证的大加固，最后用
几轮审计把「无痕」和「队列持久化」这两件事做到名副其实。

| 版本 | 日期 | 重点 | 决策 | Release |
|---|---|---|---|---|
| 0.2.2 | 2026-11-08 | 设置页分区与滚动目录、等待动画、重复下载另存 `(1)` 副本、README 拆分中英 | D-99…D-102 | [v0.2.2](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.2) |
| 0.2.3 | 2026-11-09 | 缩略图缓存清理、更新器 SHA-256 复验、E2E 浏览器自动发现 | D-103…D-105 | [v0.2.3](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.3) |
| 0.2.4 | 2026-11-09 | 全局导航 / 全屏 / 主题 / 响应式、真实进度、失败简报、启动流程审计 | D-106…D-109 | [v0.2.4](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.4) |
| 0.2.5 | 2026-11-09 | 中文文件名恢复、去掉默认 aria2c 恢复进度、400 ms 轮询与局部更新 | D-110…D-112 | [v0.2.5](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.5) |
| 0.2.6 | 2026-11-09 | `APP_INFO` 版本真相、下载后处理阶段、更安全的删除确认、默认视频库、任务级临时文件隔离 | D-114…D-118 | [v0.2.6](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.6) |
| 0.2.7 | 2026-11-09 | 更新器安装状态机、卡片按钮高度随窗口适配 | D-119 | [v0.2.7](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.7) |
| 0.2.8 | 2026-11-10 | 幂等删除、按需本地文件状态检测、许可分层与完整英文许可全文 | D-120 / D-121 | [v0.2.8](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.8) |
| 0.2.9 | 2026-11-10 | 可编辑区域原生右键编辑菜单、设置页占位符显示 `—` 而非虚构路径 | D-122 / D-123 | [v0.2.9](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.9) |
| 0.3.0 | 2026-11-12 | 字幕链路、TXT / 播放列表批量导入、引擎输出硬上限、动态「支持的网站」与 URL 六态预检、HTTP / IPC / 子进程终止边界加固、命令模板 | D-124…D-139 | [v0.3.0](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.0) |
| **0.3.1** | **2026-11-15** | 0.3.0 之后全部增量，经真机验证：出站连接 DNS 钉扎、每页 CSP + 会话权限一律拒绝、配置原子写入与损坏快照备份、配置域白名单、URL 预检可取消、首启跟随系统语言、深链预填修复、下载目录盘符根拒绝、校验超时如实记 SKIPPED | D-140…D-213 | [v0.3.1](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.1) |
| **0.3.2** | **2026-11-17** | 无痕开关由主进程确认后才提示、且永不落盘（崩溃不会复活私有记录）；入队/重试/删除在快照写失败时如实上报而不是吞掉；历史读取不再依赖存在性探测；更新器拒绝安装一个没能发布的安装包；并随版带入 D-234…D-238 的审计修复 | D-234…D-243 | [v0.3.2](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.2) |
| **0.3.3** | **2026-11-26** | 两轮在线审计的收尾，无新增功能面：分类下载落进真实的 `<站点>/<播放列表>` 目录；队列状态行、删除确认复选框、发布页按钮、日志正文、批量行列表恢复可见；损坏的 `tasks.json` 不再拖垮启动；下载目录残留 `%变量%` 当场拒绝；配置 / 模板 / 历史写入 persist-first；封面只走 https；第二次退出不再截断关窗清理 | D-244…D-282 | [v0.3.3](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.3) |
| **0.3.4** | **2026-12-03** | 更新链修复与审计收尾：应用内安装改为「先退出、后安装」；取消更新下载不再报清理失败；新增「安装完成后自动清理安装包」开关；播放列表标题含 `%(` 不再让整批下载失败；隔离失败如实提示原路径；超长 `-o` 模板按 token 边界截断 | D-284…D-318 | [v0.3.4](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.4) |
| **0.3.5** | **2026-12-09** | 设置与更新体验，外加两批在线审计修复：新增「下载控制」面板（限速 / 同时下载数 / 分片并发 / 仅 IPv4）；引擎更新做成看得见的检查 + 一键下载 + 进度 + 取消；便携版不再提供应用内换引擎并如实说明原因；命令模板就地编辑；新增「本次队列全部完成后自动关机」；覆盖安装 / 修复安装 / 便携重启不再误报 runtime incomplete；应用内安装不再杀掉安装器自己；探测超 30 秒被杀改报网络超时；全屏切换不再整页空白 | D-319…D-336 | [v0.3.5](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.5) |

| **0.3.6** | **2026-12-13** | 账号体系落地 + 一批正确性与观感修复（D-338…D-353，78 个文件）：新增「账号与认证」（手动导入 cookies.txt 且加密存储；Vimeo / Bilibili / YouTube 应用内登录，独立会话、只导出该站声明来源；账号在预检/预览/下载全程绑定；每任务独立 Cookie 工作副本；公共后缀永不授权）；多流进度按字节加权、不再跳回 0%，完成态报实测产物大小；页面切换不再白屏、终态进度条按结果换色；修引擎面板永远「正在检查」；关机所有权以系统退出码为准；归属类错误与会员类分开。收尾是三条真机修复：B 站扫码后不再卡在「请在手机上确认」（跨域回跳未登记）、关窗不再等于取消登录、每个网站显示真实登录状态。README 截图重新生成并新增账号图。 | D-338…D-353 | [v0.3.6](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.6) |
| **0.3.7** | **2026-12-19** | 更新可靠性与数据安全（D-354…D-364，较 0.3.6 变更 58 个文件）：应用内安装包暂存到安装目录之外、等待器 ACK/GO 武装、按完整 exe 路径处理进程（electron-builder 26.18.1 / electron-updater 6.8.12）；0.3.5/0.3.6 跨目录实例一次性升级预检，等待器 ACK 预算 8 秒；安装版数据固定落 `%APPDATA%\YTVDLT`，安装器以暂存 + 逐文件 SHA-256 + 冲突中止迁移旧安装目录的配置/凭据/历史/任务/封面/日志——手动改目录也按注册表旧位置迁移，auth 孤儿 vault 记 WARN 忽略；恢复任务重定位旧 work 路径；队列卡片预告未开始的音频流；切换中英文不再闪白；IDN 公共后缀补 punycode 变体堵住 D-349 绕过。 | D-354…D-364 | [v0.3.7](https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.3.7) |

0.3.7 已发布，到 D-364 为止的工作全部在包里。明细见
[`docs/CHANGELOG.md`](docs/CHANGELOG.md) 与 [`docs/DECISIONS.md`](docs/DECISIONS.md)。

版本流水见 [`docs/CHANGELOG.md`](docs/CHANGELOG.md)，每条决策的现象 / 根因 /
取舍 / 验证见 [`docs/DECISIONS.md`](docs/DECISIONS.md)。

## 工程质量与验证

每一次改动都过同一套门禁；下表是仓库的**当前状态**（各版本的发布数字见
[`docs/CHANGELOG.md`](docs/CHANGELOG.md)，各决策的证据见
[`docs/DECISIONS.md`](docs/DECISIONS.md)）：

| 门禁 | 结果 |
|---|---|
| `pnpm typecheck` | 5/5 工作区包通过（逐包 `tsc --noEmit`） |
| 单元 / 契约 / 集成测试 | **222 个文件 3981 项通过、3 项跳过（能力门）、0 失败** |
| 覆盖率 | 语句 93.28% / 分支 86.84% / 函数 94.18% / 行 93.28%（门槛 70，未上调；零依赖 UI 渲染层同样纳入覆盖） |
| 截图 E2E | 31/31 用例 + 5/5 反例；近期审计修复轮未触碰任何截图基线 |
| `check-layering` / `frozen-gate` / `request.ts` 冻结 | 0 违规 / 通过 / 逐字节一致 |
| CI | GitHub Actions（`ci.yml`，`windows-latest`）在每次推送 `main` 与每个 PR 上跑类型检查、全量测试与覆盖率、分层守卫和冻结文件门；分支保护要求其通过才能合并，全部 action 钉在 commit SHA |

最初的 CI 在干净 runner 上失败，原因只有环境类三种（fixture 缺失、按设计不入库
的随包运行时、CRLF 检出）——修复只是补 fixture、测试前取回运行时、统一行尾，
**未放宽任何断言**（D-157 / D-158）。随后 UI 覆盖率纳入统计（D-187）：装载架在
假浏览器全局下装载零依赖渲染层脚本，让覆盖率提供器看得见它们。

若要改动代码，这几条不变量值得先知道：

- 文件删除只有一个原语 `shell.trashItem`，适配层不做任何永久 unlink。
- `TASK_LIST` 不返回媒体 URL；渲染层也拿不到远端缩略图 URL，只拿本地缓存路径。
  任务快照不携带代理密码，也不携带签名 CDN 链接。
- `packages/core` 不 import 任何 `node:*`，`check-layering.mjs` 会拦。
- 每个 IPC payload 进入 handler 前都经过显式键白名单校验。
- 「支持的网站」名单与 URL 判定都来自**正在运行的那个引擎**，刻意没有写死的
  兜底名单；入队门禁是 **fail open**——只有明确「不支持」才拦截。

以上是自动化测试结论，不代表所有 Windows 设备、DPI 设置或视频站点
都已实测覆盖。

## 环境要求

- Windows 10 1809+ 或 Windows 11，x64
- 无需 Python / Node.js / FFmpeg，也不用配 `PATH`——运行时随包

## 安装

1. 打开 [Releases](https://github.com/yechenliao0820/YTVDLT/releases)，下载
   `YTVDLT.Setup.<版本>.exe`。
2. 安装包**未签名**，SmartScreen 会拦一次：点「更多信息 → 仍要运行」。
3. 启动后粘贴链接，点「粘贴并解析」。新安装默认保存到 Windows **「视频」库**
   下的 `YTVDLT`（由主进程 `app.getPath('videos')` 解析，跟随 OneDrive / 库
   重定向），音频在其 `Audio` 子目录；存量配置不强制迁移。（D-117）

## 数据落在哪

| 内容 | 路径 |
|---|---|
| 默认下载目录（新安装） | `%USERVIDEOS%/YTVDLT` 与 `…/YTVDLT/Audio`，由主进程运行时展开 |
| 配置 / 日志（安装目录可写） | `<exe 所在目录>\config\config.json`、`\logs\app-YYYYMMDD.jsonl` |
| 配置 / 日志（装到只读目录，如 `C:\Program Files`） | `%APPDATA%\YTVDLT\config\…` |
| 封面缓存 / 下载好的更新包 | `<dataDir>\thumbs\…`、`<dataDir>\updates\…` |
| 任务级工作文件 | `<dataDir>/work/<taskId>/`（与输出同卷）—— `.part`、`.ytdl`、分片索引、产物清单；残留是续传凭据，不是垃圾 |

## 从源码构建

需要 Node.js 22 与 pnpm 9。

```bash
pnpm install
pnpm typecheck                 # 5 个工作区包
npm test                       # vitest + v8 覆盖率（门限 70%）
node scripts/run-e2e.mjs       # 截图/DOM 基线 + 必须失败的反例
node scripts/handoff-check.mjs # 文档数字与仓库现状对账

node scripts/build-desktop.mjs # 打包主进程 + preload，拷贝渲染层
node scripts/capture-readme-shots.mjs  # 可选：重新生成 docs/assets/*.png

CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --config apps/desktop/electron-builder.yml \
  --config.directories.buildResources=apps/desktop/build \
  --config.directories.output=dist-<版本> \
  -c.extraMetadata.main=apps/desktop/dist/main/main.cjs \
  -c.electronDist=node_modules/electron/dist \
  --win nsis
```

其中四个参数不是装饰：

| 参数 | 为什么必须 |
|---|---|
| `--config apps/desktop/electron-builder.yml` | 配置文件不在仓库根 |
| `--config.directories.buildResources=apps/desktop/build` | 否则 electron-builder 会退回 Electron 默认图标 |
| `-c.extraMetadata.main=apps/desktop/dist/main/main.cjs` | 根 `package.json` 没有 `main`（它同时是工作区根） |
| `-c.electronDist=node_modules/electron/dist` | 复用已解压的 Electron，CDN 抖动不会弄坏构建 |

**顺序不能反**：`build-desktop.mjs` 必须先于 `electron-builder`，否则 asar 里
装的是上一版前端。`electron-builder` 也可能就地改写根 `package.json`，打包后
要检查并还原。

## 目录结构

```
apps/desktop/          Electron 外壳：主进程、preload、打包配置
packages/shared/       纯类型 + IPC 契约（禁 node:*、禁 electron）
packages/core/         纯逻辑：队列、校验、配置、错误映射
packages/engine-ytdlp/ yt-dlp 适配：argv、进度解析、产物清单
packages/ui/           零依赖静态渲染层（pages/styles/i18n）
scripts/               构建、测试、验收、截图与烟测驱动
docs/                  决策、维护手册、各里程碑报告
```

依赖方向单向，由 `scripts/check-layering.mjs` 强制：

```
ui  ←  preload  ←  apps/desktop
        ↑
   shared  ←  core  ←  engine-ytdlp
```

## 文档

| 想了解 | 看哪份 |
|---|---|
| 怎么改、改哪里、改完怎么验 | [`docs/AI-MAINTENANCE.md`](docs/AI-MAINTENANCE.md) |
| 每个版本改了什么 | [`docs/CHANGELOG.md`](docs/CHANGELOG.md) |
| 某个决定为什么这么定（编号 D-xx 的决策记录） | [`docs/DECISIONS.md`](docs/DECISIONS.md) |
| 各版本交付口径与已知边界 | [`docs/DELIVERY-REPORT.md`](docs/DELIVERY-REPORT.md) |
| 构建环境与打包的坑 | [`docs/BUILD.md`](docs/BUILD.md) |
| 验收口径与证据 | [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md) |
| 产物考据与被淘汰的版本 | [`docs/BUILD-HISTORY.md`](docs/BUILD-HISTORY.md) |
| 随包二进制、版本与许可全文 | [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md) |

## 第三方组件

每个组件**各自**遵循其原许可，本项目的许可不改变这些条款。

| 组件 | 许可 | 使用方式 |
|---|---|---|
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense | 独立进程，可替换 |
| FFmpeg / ffprobe | LGPL-3.0 | 动态链接的 shared 构建，DLL 可替换 |
| aria2c | GPL-2.0-or-later | 独立进程，可选的分段下载器 |
| Electron | MIT | 应用外壳 |
| Node.js | MIT | 随包运行时 |

全文与合规说明见 [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md)。

## 许可

**YTVDLT 非商业许可 1.0** —— 见 [`LICENSE`](LICENSE)。完整英文文本同时嵌入
在「设置 → 关于」中。

- **非商业**用途免费：个人学习、研究、教学、公益。
- 可阅读、修改、分发代码，但必须保留许可与署名，修改版要显著标注。
- 商业使用需事先取得作者书面授权。
- 属于 **source-available（源码可得）**，不是 OSI 意义的开源，**不是 MIT**。

## 免责声明

YTVDLT 只是 `yt-dlp` 的前端。下载什么、是否遵守所用网站的服务条款与著作权法，
由你负责。本项目不绕过 DRM，不分发也不托管任何媒体内容。

<details>
<summary>仓库历史</summary>

原始 `.git`（2026-11-05 至 11-07 的开发历史）在 2026-11-07 的一次目录迁移事故中
丢失，且无远端副本可恢复。当前仓库为事故后重建：代码与文档完整，但提交哈希与
原始历史不一致。找回的提交线索见
[`docs/GIT-HISTORY-RECOVERED.md`](docs/GIT-HISTORY-RECOVERED.md)。

</details>
