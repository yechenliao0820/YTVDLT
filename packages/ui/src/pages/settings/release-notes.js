/**
 * D-287 · bundled "what's new" for RELEASED versions.
 *
 * Why a bundled file instead of the GitHub release body:
 *  - the settings page is a sandboxed `file://` document — it has no fs, and a
 *    `fetch()` of a local JSON is not reliable under the page CSP;
 *  - the release body is English-only, while this page speaks both languages;
 *  - the GitHub API is N3 (international) — the notes must be readable offline,
 *    exactly like the version string.
 *
 * The text is the SAME user-facing summary that the in-app update dialog showed
 * when this version was offered, so "what changed in my version" stays
 * available after the install instead of only on GitHub.
 *
 * Maintenance: append one entry per release, newest first, at the same time the
 * GitHub release body is written. `version` is the plain semver (no leading v).
 */
(function () {
  'use strict';

  var NOTES = [
    {
      version: '0.3.9',
      date: '2027-01-01',
      zh: [
        '本版把「暂停 / 继续」带进视频下载与软件更新两个场景，新增临时故障自动重试，并完成三轮审计闭环（D-381…D-386）。',
        '', '队列暂停与继续',
        '· 任务卡片与详情页新增「暂停 / 继续」：仅传输阶段可暂停，合并 / 后处理 / 校验阶段会如实说明原因；断点文件保留，继续下载沿用原任务按真实进度续传。',
        '· 暂停任务重启后保留且不自动启动；显式取消在任何状态胜出；重复点击暂停只允许一次在途，第二次会明确拒绝。',
        '', '更新安装包暂停与续传',
        '· 下载中可暂停；重启后自动识别有效部分文件为「已暂停」且不自动联网，继续时从真实字节数按 HTTP Range 续传。',
        '· 取消会清理未完成文件；未完成 / 未验证的字节永不进入安装；更新目标换版本时回收旧暂停部分。',
        '', '智能自动重试',
        '· 网络超时 / DNS / 429 / 站点不可用 / 引擎脚本类失败自动重试最多 3 次（3 / 9 / 27 秒确定性退避，429 为 15 / 45 / 120 秒），等待期不占并发槽。',
        '· 卡片与详情页显示「自动重试 1/3 · 剩余秒数 / 正在重新加入队列 / 已用尽」（中英双语）；403 / 登录 / 磁盘 / 引擎缺失 / 未知错误等永不自动重试，手动重试入口保留。',
        '', '验证：typecheck 5/5；全量单测 / 契约 / 集成 4406 项通过（8 项跳过，0 失败）；E2E 31/31 + 反例 5/5；打包运行时锁与交接对账通过。'
      ].join('\n'),
      en: [
        'This release brings pause/resume to both video downloads and the app update, adds smart automatic retry for transient failures, and closes three audit rounds (D-381…D-386).',
        '', 'Queue pause and resume',
        '· Queue cards and the detail page gain "Pause / Resume": pausing is allowed during the transfer stage only — merge / postprocess / verify stages explain why it is refused; partial files are kept and resuming continues the same task from real progress.',
        '· Paused tasks survive a restart without auto-starting; an explicit cancel always wins; a second concurrent pause is refused instead of overwriting the first.',
        '', 'Installer pause and resume',
        '· Installer downloads can be paused; after a restart a valid partial is discovered as "paused" without any network access and resumes from the real byte offset over HTTP Range.',
        '· Cancelling removes the partial files; unfinished / unverified bytes never reach install; switching to a different release recycles the old paused partial.',
        '', 'Smart automatic retry',
        '· Network timeout / DNS / HTTP 429 / site-unavailable / engine-script failures retry automatically up to 3 times (3 / 9 / 27 s deterministic backoff; 15 / 45 / 120 s for 429) without holding a concurrency slot.',
        '· Cards and the detail page show "auto retry 1/3 · seconds left / requeueing / exhausted" in both languages; 403 / auth / disk / missing engine / unknown errors never auto-retry, and the manual retry stays available.',
        '', 'Verified: typecheck 5/5; full unit / contract / integration suites 4406 passing with 8 skipped and 0 failed; E2E 31/31 plus 5/5 negative checks; pack runtime lock and handoff check pass.'
      ].join('\n'),
    },
    {
      version: '0.3.8',
      date: '2026-12-29',
      zh: [
        '本版把随包 yt-dlp 刷新到上游最新，补齐更新链与在线审计修复，并解决队列进度截断与「检查更新」无反馈两处真机问题（D-365…D-376）。',
        '', '引擎与打包',
        '· 打包统一从上游取最新 yt-dlp 并写入随包锁文件（本版 2026.12.12）；本地构建不再悄悄打进旧版引擎。',
        '· 引擎覆盖层落到可写用户数据目录，升级安装包时旧版引擎自动 carry-over；会话内换件后即时生效，无需重启。',
        '', '更新与账号',
        '· 应用内更新先把安装包复制到安装目录之外再启动，按完整 exe 路径识别进程；从 0.3.5 / 0.3.6 升级时迁移旧目录数据到 %APPDATA%/YTVDLT。',
        '· 升级到带更新引擎的新安装包后，不再把旧版覆盖提示成「发现新版本」，也不再因此白下载约 24 MB。',
        '· 旧版组件更新通道换件后补写运行时状态，避免回报成功却回落随包旧引擎。',
        '· 第三方登录 / 站点支持缓存与并发竞态修复，扫码登录后关窗不再被当作放弃，取消登录保留重试。',
        '', '队列与设置（本轮真机反馈）',
        '· 高级格式选择器生产接入：队列页可预览并选择仅视频流 / 仅音频流 / 合并流；字幕或目录拒绝后不再误报「格式预览已过期」。',
        '· 队列卡片进度行改为自然换行并附完整文本悬停提示，已下载大小、速度和剩余时间不再被截断（标题仍保持单行省略）。',
        '· 设置页手动点「检查更新」后总是给出明确反馈：已是最新版本 / 发现新版本 / 检查失败原因。',
        '', '验证：typecheck 5/5；全量 unit + contract 4157 过 / 6 跳过；覆盖率 statements 93.20 / branches 86.82 / functions 94.33 / lines 93.20；E2E 31/31 + 反例 5/5；本地快速门禁 8/8、打包运行时锁与交接对账通过。'
      ].join('\n'),
      en: [
        'This release refreshes the bundled yt-dlp to the latest upstream build, closes the update-chain and online-audit findings, and fixes two on-device UI issues: truncated queue progress and silent "Check for updates" (D-365…D-376).',
        '', 'Engine and packaging',
        '· Packaging now resolves the latest upstream yt-dlp and records it in a committed runtime lock (2026.12.12 in this build); local builds can no longer silently ship a stale engine.',
        '· In-app engine replacements land in a writable override under user data, carry over from 0.3.7 on upgrade, and take effect in the running session without a restart.',
        '', 'Updates and accounts',
        '· In-app installer updates stage outside the install directory before launch and identify processes by full executable path; upgrading from 0.3.5 / 0.3.6 migrates user data into %APPDATA%/YTVDLT.',
        '· After installing a package with a newer bundled engine, an older persisted hint no longer shows up as "new version available" or triggers a pointless ~24 MB download.',
        '· The legacy component-update channel now records runtime state after swapping, so a reported success does not fall back to the bundled engine on the next start.',
        '· Site-support cache and in-flight race fixes; closing the sign-in window after QR confirmation is no longer treated as cancellation, and a failed cancellation keeps the retry state.',
        '', 'Queue and settings (reported from on-device use)',
        '· The advanced format picker is now in production: preview and choose video-only / audio-only / merged streams in the queue; a subtitle or directory refusal no longer falsely reports "format preview expired".',
        '· Queue progress lines now wrap naturally and carry a full-text hover tooltip, so downloaded size, speed and remaining time are never truncated (titles stay single-line ellipsis).',
        '· Manually clicking "Check for updates" in Settings now always answers: already up to date, new version available, or the actual failure reason.',
        '', 'Verified: typecheck 5/5; full unit + contract 4157 passing with 6 skipped; coverage statements 93.20 / branches 86.82 / functions 94.33 / lines 93.20; E2E 31/31 plus 5/5 negative checks; quick gate 8/8, pack runtime lock and handoff check pass.'
      ].join('\n'),
    },
    {
      version: '0.3.7',
      date: '2026-12-19',
      zh: [
        '本版把更新安装链、数据目录与语言切换修到可信，并补上 IDN 公共后缀的 Cookie 边界（D-354…D-364）。',
        '', '更新与安装',
        '· 应用内更新先把安装包复制到安装目录之外，再交给等待器；等待器确认收到 ACK 并由主进程写入 GO 之后才真正启动安装器。进程按完整 exe 路径识别，只等待/结束本安装实例，不再按进程名误杀其它目录或便携版。',
        '· 从 0.3.5 / 0.3.6 升级时，若其它安装目录仍有 YTVDLT 实例在跑，会先中止并提示先关闭所有 YTVDLT 实例（含便携版）再重试或手动安装。',
        '· 等待器 ACK 超时从 3 秒放宽到 8 秒，慢机冷启动 PowerShell 不再偶发「安装器等待流程未能启动」。',
        '', '数据目录与旧数据迁移（重要）',
        '· 安装版数据一律落在 %APPDATA% 下的 YTVDLT，不再依赖安装目录是否可写；便携版才使用自己的便携目录，只读时回退到 AppData 并说明原因。',
        '· 首次从 0.3.5 / 0.3.6 升级时，安装器在卸载旧版前把旧安装目录里的配置、账号密文、历史、任务快照、封面、日志复制到 %APPDATA% 下的 YTVDLT：先复制到暂存目录并逐文件 SHA-256 校验，绝不覆盖不同字节；冲突时中止安装并保留双方副本与 report.txt。',
        '· 恢复任务时自动把旧的 <安装目录>/work/<taskId> 临时目录重定位到新的数据目录；未完成的临时下载文件不迁移。',
        '· 手动安装即使在目录页改了安装目录，也会从注册表记录的旧安装目录迁移数据；auth 目录里因异常中断留下的孤儿 vault/临时文件会记 WARN 忽略，不再让安装永久卡在错误码 14。',
        '', '队列与界面',
        '· 视频与音频分开下载时，视频流下载阶段卡片提前显示「音频流 · 尚未开始」，不再等到音频开始才突然出现第二行。',
        '· 切换中英文不再闪白：去掉整页纯色遮罩，重载后复用与页面跳转一致的 220 ms 左上角进入动画；打开设置与全屏同样无白屏。',
        '', '安全',
        '· 公共后缀表同时保存 Unicode 与 punycode（xn--）形式：手工导入的 Cookie 若带 .xn-- 这类 IDN 公共后缀，不再授权该后缀下其它站点（D-349 的 punycode 绕过已堵住）。',
        '', '验证：typecheck 5/5；全量 unit + contract（覆盖率门禁）、安全套件、离线集成与 CI 全绿；E2E 31/31 + 反例 5/5；文件预算 / 分层 / 导入环 / 发版检查 / 随包运行时校验通过。'
      ].join('\n'),
      en: [
        'This release makes the update-install chain, the user-data directory and the language switch trustworthy, and closes the IDN public-suffix cookie boundary (D-354…D-364).',
        '', 'Updates and installation',
        '· In-app updates now copy the installer outside the install directory before handing it to the waiter; the installer is launched only after the waiter observes ACK and the app writes GO. Processes are identified by full executable path, so only this installation is waited for or stopped — never another directory or portable copy by image name.',
        '· When upgrading from 0.3.5 / 0.3.6 while another install directory still runs YTVDLT, the upgrade stops first and asks you to close all YTVDLT instances (including portable) before retrying or installing manually.',
        '· The waiter ACK timeout is raised from 3 s to 8 s, so a cold PowerShell start on a slow machine no longer fails intermittently with "installer wait flow could not start".',
        '', 'Data directory and migration (important)',
        '· Installed builds keep user data under %APPDATA%/YTVDLT regardless of install-directory writability; only portable builds use their own folder, falling back to AppData with a stated reason when read-only.',
        '· On the first upgrade from 0.3.5 / 0.3.6, before uninstalling the old version the installer copies config, encrypted credentials, history, task snapshot, covers and logs from the old install directory into %APPDATA%/YTVDLT: staged first, per-file SHA-256 verified, never overwriting different bytes; on conflict the install aborts with both copies and report.txt preserved.',
        '· Restored tasks relocate old <install dir>/work/<taskId> temp paths to the new data directory; partial-download files are not migrated.',
        '· A manual install that changes the directory still migrates from the previously registered install location; orphaned auth vault/temp files left by an interrupted profile save are logged as WARN and ignored instead of blocking installation forever with error 14.',
        '', 'Queue and UI',
        '· During separate video and audio downloads the card shows "Audio stream · not started yet" while the video stream is still running, instead of popping a second row only when audio begins.',
        '· Switching between Chinese and English no longer flashes white: the full-page solid cover is removed and the reload reuses the same 220 ms top-left enter animation as page hops; Settings and full-screen stay flash-free too.',
        '', 'Security',
        '· The public-suffix table now stores both Unicode and punycode (xn--) forms: a manually imported cookie on a punycode IDN public suffix no longer authorizes sibling sites (the D-349 bypass is closed).',
        '', 'Verified: typecheck 5/5; full unit + contract (coverage gate), security suite, offline integration and CI all green; E2E 31/31 plus 5/5 negative checks; file-size budgets, layering, import cycles, release check and bundled-runtime verification pass.'
      ].join('\n'),
    },
    {
      version: '0.3.6',
      date: '2026-12-13',
      zh: [
        '本版是账号体系落地的一版：新增「账号与认证」，可以在应用内登录或导入自己的 Cookie；另含多流进度、界面观感、关机与错误提示的一批修复（D-338…D-353）。',
        '', '账号与认证（全新）',
        '· 设置 → 账号与认证：导入你自己的 Netscape cookies.txt，自己勾选哪些域名成为这个账号；凭据用系统密钥库加密，只导出该站声明来源的 Cookie，身份提供商（如 accounts.google.com）与登录页顺带设的第三方 Cookie 永不导出。',
        '· 应用内登录：Vimeo / Bilibili / YouTube 可以在应用内直接登录，每个站一个独立会话窗口、不加载本应用的任何桥。B 站扫码并在手机确认后，窗口不再卡在「请在手机上确认」；扫码完成可以直接关掉那个窗口，回来点「完成登录」即可——关窗不等于放弃登录。',
        '· 每个网站写明当前状态：「未登录」或「已登录：账号名」，已登录时按钮变成「重新登录」。此前不论有没有账号，那三行永远只显示「登录」，看不出凭据到底存没存下来。',
        '· 账号在入队前解析一次并绑定：预检、格式列表、字幕与播放列表预览、下载使用同一个账号。预览之后换了账号再确认播放列表，会被整批拒绝并提示重新预览，绝不用另一个账号的凭据去下你看到的那份列表。',
        '· 每个任务拿到自己那份短命的 Cookie 工作副本（只带本次下载所属站点的 Cookie，父子域算同一站），任务结束即删除。Cookie 值、工作副本路径、文件名不会出现在界面、日志、崩溃报告或任务快照里。',
        '· 公共后缀（co.uk / com.cn / github.io 这类）永远不能充当账号的授权域；凭据被删、过期或解不开时是明确报错，绝不静默退回匿名或换另一个账号。',
        '', '下载进度与大小',
        '· 视频与音频分别下载时，进度不再在中途跳回 0%：每条流单独跟踪，总体百分比按真实字节加权（不是把两个百分比平均），卡片下方列出「视频流 / 音频流」各自的状态。',
        '· 完成的任务报的是你真正拿到的文件大小：合并下载不再停在最后一条流上（245 MB 的视频曾显示成 50.8 MB），改为引擎实测的产物大小（「共 245.0 MB」）。传输字节与产物大小分开记录，互不冒充。',
        '', '界面观感',
        '· 页面切换不再先白一下：遮罩改为「页面就绪才撤」，进入新页面时带一个左上角放大动画。',
        '· 终态进度条按结果换色：取消=中性灰、失败=红，已完成仍是绿；取消徽标与其它徽标同尺寸。',
        '', '设置',
        '· 修「yt-dlp 引擎更新面永远显示正在检查」：装配层漏转发引擎更新状态，现在检查、下载、取消都有真实终态。',
        '', '队列与关机',
        '· 「本次队列全部完成后自动关机」改为以系统退出码为准：不再把「进程起来了」当成「系统已接受」，也不会误撤销你自己排好的那次关机。',
        '', '错误提示',
        '· 「需要登录」「这是别人的私有内容」「会员专属」「内容不可用」四类原因分开报，归属类不再被误归到「会员受限」。',
        '', '本版更新内容面板',
        '· 修 0.3.6 首个安装包上的「本版更新内容」显示为空：更新说明文件少了一处括号，浏览器判定整段脚本语法错误、静默不执行。已重发同名安装包，重装后即可看到这份说明。',
        '', '验证：typecheck 5/5；单测 3854 过 / 6 跳过；覆盖率四维 93.21 / 86.71 / 94.15 / 93.21；E2E 31/31 + 反例 5/5（0 px，未重建基线）；分层 / 文件预算 / 覆盖率棘轮 / 发版检查 / 随包运行时校验全部通过。'
      ].join('\n'),
      en: [
        'This release lands the account system — in-app sign-in and your own cookie import — plus a batch of progress, appearance, shutdown and error-reporting fixes (D-338…D-353).',
        '', 'Accounts & authentication (new)',
        '· Settings → Accounts & authentication: import your own Netscape cookies.txt and choose which domains become that account. Credentials are encrypted with the OS key store, and only the cookies of that site\'s declared origins are exported — identity providers such as accounts.google.com and third-party cookies the login page happens to set never leave the session.',
        '· In-app sign-in: Vimeo, Bilibili and YouTube can be signed into from inside the app, each in its own isolated session window with no bridge to the app. Bilibili no longer freezes on "confirm on your phone" after the QR scan, and you can simply close that window and press "Finish sign-in" — closing it is not abandoning the sign-in.',
        '· Every site states where you stand: "Not signed in" or "Signed in: <site>", with the button becoming "Sign in again". Before, those rows always read "Sign in", so you could not tell whether the credentials had been stored at all.',
        '· An account is resolved once, before a task joins the queue, and the pre-check, format list, subtitle and playlist previews and the download all use that same account. Confirming a playlist preview after switching accounts is refused as a whole batch with a request to preview again — never downloading the list you saw with somebody else\'s credentials.',
        '· Each task gets its own short-lived working copy of the cookies (only the cookies of the site being downloaded — parent and child hosts count as one site), deleted when the task ends. Cookie values, working-copy paths and file names never appear in the UI, the logs, crash reports or the task snapshot.',
        '· Public suffixes (co.uk, com.cn, github.io and friends) can never act as an account\'s authorized domain, and a deleted, expired or undecryptable profile is an explicit error — never a silent fall back to anonymous or to another account.',
        '', 'Progress and size',
        '· While video and audio download separately the bar no longer jumps back to 0%: each stream is tracked on its own, the task percentage is byte-weighted (never an average of percentages), and the card lists "video stream / audio stream" states under it.',
        '· A finished task reports the size of the file you actually got: a merged download no longer ends on its last stream (a 245 MB video once read 50.8 MB) but on the measured product size ("Total 245.0 MB"). Transfer bytes and product size are recorded separately and never pose as each other.',
        '', 'Appearance',
        '· Page switches no longer flash a white screen: the overlay is removed only when the page is ready, and the incoming page gets a small top-left zoom.',
        '· Terminal progress bars are coloured by outcome — cancelled = neutral grey, failed = red, completed stays green — and the cancel badge matches the other badges in size.',
        '', 'Settings',
        '· Fixed the yt-dlp engine panel sitting on "checking…" forever: the wiring layer dropped the engine-update status, so check / download / cancel now have real terminal states.',
        '', 'Queue and shutdown',
        '· "Shut down when this queue finishes" now trusts the system\'s exit code: a spawned process is no longer mistaken for an accepted request, and it never aborts a shutdown you scheduled yourself.',
        '', 'Error reporting',
        '· "Sign-in required", "this belongs to somebody else", "members-only" and "content unavailable" are now four distinct reasons; ownership errors are no longer filed under membership.',
        '', 'This panel',
        '· Fixed "what is new in this version" showing nothing on the first 0.3.6 installer: the notes file was missing a brace, so the browser rejected the whole script as a syntax error and silently never ran it. A corrected installer was published under the same version — reinstall to see this text.',
        '', 'Verified: typecheck 5/5; 3854 tests passing with 6 skipped; coverage 93.21 / 86.71 / 94.15 / 93.21; E2E 31/31 plus 5/5 negative checks (0 px, no baseline rebuild); layering, file-size budgets, coverage ratchet, release check and bundled-runtime verification all green.'
      ].join('\n'),
    },
    {
      version: '0.3.5',
      date: '2026-12-09',
      zh: [
        '本版以设置与更新体验为主，另含一批在线审计修复。',
        '', '下载控制（新增）',
        '· 设置 → 下载控制：限速、同时下载数、分片并发、仅 IPv4 四个开关，现在可以直接在界面里调（此前只能改配置文件）。',
        '', '引擎更新',
        '· 设置 → yt-dlp 引擎：看得见的「检查更新」、一键下载、实时进度与随时取消（此前点更新只有一句「更新中」，且无法取消）。',
        '· 便携版不再提供应用内引擎更新：便携版从临时目录运行，更新结果留不到下次启动；按钮会如实说明原因。',
        '· 引擎已换好但记账写盘失败时，仍然如实显示「已更新」，不再误报「下载失败」。',
        '', '更新与安装',
        '· 应用内点「安装」不再出现「点了确定、安装包自己消失」：安装器不再按安装目录前缀把自己当成应用杀掉。0.3.4 → 0.3.5 是第一次吃到这个修复的升级。',
        '· 设置页应用更新下载中可以直接取消，不必再等弹窗。',
        '· 覆盖安装、修复安装或便携版重启后，不再每次启动都误报「runtime incomplete」——文件其实是好的，下载也正常。',
        '', '队列',
        '· 新增「本次队列全部完成后自动关机」（30 / 60 / 120 / 300 秒，仅 Windows）：队列跑完才关机；任务失败、倒计时期间来了新任务、退出应用都会取消，并且只撤销本应用发起的关机。',
        '· 修复「取消勾选后再次勾选会立刻开始关机倒计时」的缺陷：每一轮勾选都必须重新见到进行中的任务。',
        '· 关机控件在一次通信抖动后不再永久停在「当前系统不支持自动关机」。',
        '', '命令模板',
        '· 设置 → 命令模板支持就地编辑：点「编辑」→ 改 → 「保存修改」或「取消编辑」。',
        '· 修复「保存期间点开另一行的编辑会被成功回调清掉」的竞态。',
        '', '下载',
        '· 元数据探测超过 30 秒被杀时，任务报「网络超时，可重试」，不再显示「未知错误」。',
        '· 全屏切换不再有 1–2 秒整页空白。',
        '', '验证：typecheck 5/5；单测 3404 过 / 6 跳过；E2E 31/31 + 反例 5/5；分层 / 文件预算 / 覆盖率棘轮 / 冻结门禁 / 随包运行时校验全部通过。'
      ].join('\n'),
      en: [
        'Mostly settings and update-experience work, plus a round of online-audit fixes.',
        '', 'Download controls (new)',
        '· Settings → Download control: speed limit, simultaneous downloads, fragment concurrency and IPv4-only are now adjustable in the UI (previously config-file only).',
        '', 'Engine updates',
        '· Settings → yt-dlp engine: a visible "check for updates", one-click download, live progress and cancel at any time (before, updating showed only "updating…" and could not be cancelled).',
        '· The portable build no longer offers in-app engine updates: it runs from a temp folder, so the result would not survive a restart. The button now says so.',
        '· When the engine was swapped but the bookkeeping write failed, the app still reports "updated" instead of "download failed".',
        '', 'Update and install',
        '· In-app install no longer ends with "clicked OK and the installer vanished": the installer no longer kills itself by matching the install-directory prefix. 0.3.4 → 0.3.5 is the first upgrade that gets this fix.',
        '· An app-update download can be cancelled straight from Settings, without waiting for the dialog.',
        '· An upgrade, a repair install or a portable restart no longer reports "runtime incomplete" on every launch — the files are fine and downloads work.',
        '', 'Queue',
        '· New "shut down when this queue finishes" (30 / 60 / 120 / 300 s, Windows only): it fires only after the queue drains; a failed task, a new task during the countdown or quitting cancels it, and only a shutdown this app started is ever aborted.',
        '· Fixed "unticking and re-ticking started the countdown immediately": every arm must see a running task again.',
        '· The shutdown control no longer stays stuck on "automatic shutdown is not supported" after a transient IPC hiccup.',
        '', 'Command templates',
        '· Settings → Command templates can be edited in place: Edit → change → Save changes or Cancel edit.',
        '· Fixed the race where opening another row while a save was in flight wiped the new edit session.',
        '', 'Downloads',
        '· A metadata probe killed by the 30 s limit now reports "network timeout, retryable" instead of "unknown error".',
        '· Switching fullscreen no longer blanks the page for 1–2 seconds.',
        '', 'Verification: typecheck 5/5; unit 3404 passed / 6 skipped; E2E 31/31 plus 5/5 negative checks; layering, file-size budgets, coverage ratchet, frozen gate and bundled-runtime check all green.'
      ].join('\n')
    },
    {
      version: '0.3.4',
      date: '2026-12-03',
      zh: [
        '本版全部是修复，没有新增下载功能。',
        '', '更新与安装',
        '· 应用内点「安装」改为「先退出、后安装」：不再弹「YTVDLT 正在运行 / 无法关闭」，也不会出现点了确定、安装包自己消失的情况。',
        '· 取消更新包下载不再显示「临时文件清理失败」；取消会直接释放暂存文件占用的磁盘空间。',
        '· 新增「安装完成后自动清理安装包」开关（设置 → 应用本体，默认开启）；关闭后安装包保留，重新打开开关会在下次启动清理。',
        '· 修复安装包清理标记：此前文件名规则只认 0.2.x 的旧命名，标记从未写出、清理实际未生效；现在按真实资产名记录与核对，并新增「本版更新内容」面板。',
        '· 安装包只有在后台等待器确认就绪后才退出应用；确认不到就退回直接打开安装包，不再出现「应用退了、安装器没起」。',
        '', '下载',
        '· 修复「只开按播放列表分类、不开按站点分类」时单视频文件落到盘符根目录（如 C:////）并导致任务报错的缺陷。',
        '· 删除任务记录时一并清理该任务的临时中间文件；无痕任务的临时文件改放私有目录。启动时只清空目录，带续传数据的目录保留。',
        '', '队列',
        '· 产物在已断开的网络盘或休眠外置盘时，队列页不再长时间转圈：单次文件检查最多等 1.2 秒，按「无法访问」显示。',
        '', '封面',
        '· 系统代理 / TUN / Fake-IP 环境下，YouTube 等境外站点封面能正常显示：直连被 Fake-IP 拒绝时自动改用 Chromium 网络栈重试（仍需 https 且通过公网校验）。',
        '· 封面抓取失败后 5 分钟内不再重复请求，日志不再刷屏。',
        '', '本版补充（在线审计）',
        '· 播放列表标题含 `%(`（如「Top 50%(Live) Sessions」）时，按播放列表分类的整批下载不再被 yt-dlp 拒绝；标题里的 % 统一改写为 _。',
        '· 安装包隔离失败时如实提示「文件仍在原路径」，不再显示一个并不存在的隔离路径。',
        '· 超长自定义命令模板按 token 边界截断，不再把 %(title)s 切成半个 token 导致任务失败。',
        '', '验证：typecheck 5/5；单测 3,275 过 / 6 跳过；契约 53/53；离线集成 43/43；E2E 31/31 + 反例 5/5。'
      ].join('\n'),
      en: [
        'A fixes-only release. No new download features.',
        '', 'Update and install',
        '· In-app install now quits first and installs after: no more "is running / cannot be closed" prompts, and no more "clicked OK and the installer vanished".',
        '· Cancelling an update download no longer reports a cleanup failure, and it frees the staged file immediately.',
        '· New "Delete the installer after updating" switch (Settings → App update, on by default). Turn it off to keep the package; re-enable it and the next launch cleans up.',
        '· The cleanup marker now accepts the real asset name. The old rule only matched the 0.2.x naming, so nothing was ever recorded and cleanup never ran.',
        '· The app only quits once the background waiter confirms the installer is armed; otherwise it falls back to opening the package directly, so an update can no longer vanish.',
        '', 'Downloads',
        '· Fixed single videos landing in the DRIVE ROOT (e.g. C:////) when only "group by playlist" was on, which also failed the task.',
        '· Removing a task now discards its temporary partial files; private-mode partials live under the private directory. The boot sweep only removes EMPTY folders, so resumable data is kept.',
        '', 'Queue',
        '· The queue page no longer hangs while a recorded file sits on a disconnected network share or a sleeping drive: each file check is capped at 1.2 s and shown as "unavailable".',
        '', 'Covers',
        '· YouTube covers now load behind a system proxy / TUN / Fake-IP: when the pinned fetch is refused for a fake-IP, the same https URL is retried through Chromium\'s network stack.',
        '· A failed cover fetch is not retried for 5 minutes, so the log no longer floods while a task runs.',
        '', 'Additional audit fixes',
        '· A playlist title containing `%(` (e.g. "Top 50%(Live) Sessions") no longer makes yt-dlp reject the whole playlist batch; `%` is rewritten to `_` in the baked directory layer.',
        '· When an installer cannot be quarantined, the message now says it is still at its original path instead of naming a path that does not exist.',
        '· Over-long custom output templates are truncated on token boundaries, so `%(title)s` can no longer be cut in half and fail the task.',
        '', 'Also in this release: Settings → App update → "What\'s new in this version", readable any time, offline, in both languages.',
        '', 'Verification: typecheck 5/5; 3,275 unit tests passed (6 skipped); 53/53 contract; 43/43 offline integration; E2E 31/31 + 5/5 negative checks.'
      ].join('\n'),
    },
    {
      version: '0.3.3',
      date: '2026-11-26',
      zh: [
        '本版是 0.3.2 之后两批在线审计的收尾，没有新增功能面。',
        '', '你会看到的变化',
        '· 分类下载落到真实目录：开启「按站点 / 按播放列表分目录」后，文件进入 <输出>/<站点>/<播放列表>/，不再生成字面量 %(extractor_key)s 目录。',
        '· 界面反馈恢复：队列状态行、删除确认里的「同时删除本地文件」复选框与说明、设置页「打开发布页」、日志页正文、批量任务行列表重新可见。',
        '· 损坏的 tasks.json 不再拖垮启动：恢复、入队、重试、删除照常；队列槽位始终补位。',
        '· 下载目录配置残留 %变量% 时当场拒绝并说明原因，不再写入字面量目录。',
        '', '可靠性与隐私',
        '· 无痕模式：开关经主进程确认后才建任务；无痕任务不写入 tasks.json；封面回收按删除时刻复核。',
        '· 配置、命令模板、历史导入改为先落盘后提交 + 逐元素校验；缩略图索引损坏先做字节备份。',
        '· 封面只走 https；带凭据的更新代理被拒绝。',
        '· 退出：第二次退出不再截断 5 秒清理预算；Alt+F4 / 关闭窗口回到队列。',
        '· yt-dlp 每次启动都带 --ignore-config --no-plugin-dirs。',
        '', '验证：typecheck 5/5；单测 3,078 过；E2E 31/31 + 反例 5/5；M5 验收 10/10 门；覆盖率 86.93%。'
      ].join('\n'),
      en: [
        'This release closes out two rounds of online audit work on top of 0.3.2. No new features.',
        '', 'What changes for you',
        '· Categorized downloads land in real folders: with "subfolder by site / playlist" enabled, files go to <output>/<Extractor>/<Playlist>/ instead of a literal %(extractor_key)s directory.',
        '· Restored UI feedback: the queue status line, the "also delete local files" checkbox and its explanation in the delete dialog, the "Open release page" button in Settings, the task-log body and the batch row list are visible again.',
        '· A damaged tasks.json no longer bricks the app: restore, enqueue, retry and delete keep working, and the queue always refills a freed slot.',
        '· A configured download folder that still contains an unresolved %VARIABLE% is refused up front with a clear message.',
        '', 'Reliability and privacy',
        '· Private mode: the switch is confirmed by the main process before any task is created; private tasks are never written to tasks.json; cover purge re-checks references at delete time.',
        '· Config, command templates and history import use persist-first / commit-after with per-element validation; a corrupt thumbnail index is backed up byte-for-byte before recovery.',
        '· Cover images only over HTTPS; update proxies carrying embedded credentials are rejected.',
        '· Quit path: a second quit request can no longer cut the 5 s cleanup budget; Alt+F4 and window close return to the queue.',
        '· yt-dlp isolation: every spawn uses --ignore-config --no-plugin-dirs.',
        '', 'Verification: typecheck 5/5; 3,078 unit tests passed; E2E 31/31 + 5/5 negative checks; M5 acceptance 10/10 gates; coverage 86.93%.'
      ].join('\n'),
    },
  ];

  function normalize(value) {
    return String(value === null || value === undefined ? '' : value)
      .trim()
      .replace(/^v/i, '');
  }

  function forVersion(version) {
    var wanted = normalize(version);
    if (wanted === '') return null;
    for (var i = 0; i < NOTES.length; i += 1) {
      if (NOTES[i].version === wanted) return NOTES[i];
    }
    return null;
  }

  globalThis.YTVDLTReleaseNotes = {
    forVersion: forVersion,
    versions: function () { return NOTES.map(function (entry) { return entry.version; }); },
  };
})();
