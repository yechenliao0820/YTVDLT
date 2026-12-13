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
      version: '0.3.6',
      date: '2026-12-13',
      zh: [
        '本版修三处真机反馈的缺陷，都发生在「看起来在跑、其实没生效」的位置。',
        '',
        '登录（Bilibili / Vimeo / YouTube）',
        '· 修「扫码确认后登录窗口一直停在『请在手机上确认』」：B 站的扫码流程最后要跳到一个跨域中转域，登录窗口的导航白名单里漏了它，页面就停在跳转前那一帧。现在会正常显示「登录成功，正在跳转」。',
        '· 扫码完成后可以直接关掉登录窗口，再回来点「完成登录」——关窗不再等于放弃这次登录（只有「取消登录」才清站点会话）。',
        '· 「账号与认证」里每个网站现在会写明状态：「未登录」/「已登录：账号名」，已登录时按钮变成「重新登录」。以前不论有没有登录都只显示「登录」，看不出凭据到底存没存下来。',
        '· 登录窗口拦下未登记的跳转时会写一条日志（只记域名与路径，不记参数），排查不用再靠猜。',
        '',
        '下载大小',
        '· 修「视频 + 音频分别下载完，总大小只显示音频流」：合并下载的分母一直没拿到（引擎在进度输出里不给这份清单），于是完成卡片只能报最后一条流。现在所有流都下载完就按各自真实字节合计，完成后显示的是文件夹里那个文件的真实大小（例如「100.0% · 共 245.0 MB」）。',
        '· 传输口径（下载了多少字节）与产物口径（文件多大）分开记录，互不冒充；重试会清掉上一次的产物大小。',
        '',
        '其他',
        '· README 的界面截图重新生成，并新增「账号与认证」一图。',
        '',
        '验证：typecheck 5/5；单测 3852 过 / 6 跳过；覆盖率四维 93.20 / 86.70 / 94.15 / 93.20；E2E 31/31 + 反例 5/5（0 px，未重建基线）；分层 / 文件预算 / 覆盖率棘轮 / 发版检查 / 随包运行时校验全部通过。'
      ].join('\n'),
      en: [
        'Three defects reported from a real machine, all of them in the "looks like it ran, but nothing happened" category.',
        '',
        'Sign-in (Bilibili / Vimeo / YouTube)',
        '· Fixed the sign-in window freezing on "confirm on your phone": Bilibili\'s QR flow ends with a hop to a cross-domain relay which the navigation allow-list did not declare, so the page stopped one frame before the redirect. It now reaches "signed in, redirecting".',
        '· After scanning you can simply close the sign-in window and press "Finish sign-in" — closing the window no longer means abandoning the sign-in (only "Cancel sign-in" clears the site session).',
        '· Each site in Accounts & authentication now states its real status: "Not signed in" / "Signed in: <account>", and the button becomes "Sign in again". Before, it always read "Sign in", so you could not tell whether the credentials were stored at all.',
        '· A navigation refused by the sign-in window now leaves a log line (origin and path only, never the query string), so triage stops being guesswork.',
        '',
        'Download size',
        '· Fixed "video + audio downloaded separately and the total only shows the audio stream": the merged download never had a denominator (the engine does not expose that list in its progress output), so the finished card could only report the last stream. Once every stream finished, the sizes are now summed from their own exact byte counts, and a completed task shows the real size of the file in your folder (e.g. "100.0% · 245.0 MB total").',
        '· Transfer figures (bytes downloaded) and product size (file size) are kept apart and never pose as each other; a retry clears the previous product size.',
        '',
        'Other',
        '· README screenshots regenerated, including a new "Accounts & authentication" shot.',
        '',
        'Verified: typecheck 5/5; 3852 unit/integration tests passing with 6 skipped; coverage 93.20 / 86.70 / 94.15 / 93.20; E2E 31/31 plus 5/5 negative checks (0 px, no baseline rebuild); layering, file-size budgets, coverage ratchet, release check and bundled-runtime verification all green.'
      ].join('\n'),
    },
    {
      version: '0.3.5',
      date: '2026-12-09',
      zh: [
        '本版以设置与更新体验为主，另含一批在线审计修复。',
        '',
        '下载控制（新增）',
        '· 设置 → 下载控制：限速、同时下载数、分片并发、仅 IPv4 四个开关，现在可以直接在界面里调（此前只能改配置文件）。',
        '',
        '引擎更新',
        '· 设置 → yt-dlp 引擎：看得见的「检查更新」、一键下载、实时进度与随时取消（此前点更新只有一句「更新中」，且无法取消）。',
        '· 便携版不再提供应用内引擎更新：便携版从临时目录运行，更新结果留不到下次启动；按钮会如实说明原因。',
        '· 引擎已换好但记账写盘失败时，仍然如实显示「已更新」，不再误报「下载失败」。',
        '',
        '更新与安装',
        '· 应用内点「安装」不再出现「点了确定、安装包自己消失」：安装器不再按安装目录前缀把自己当成应用杀掉。0.3.4 → 0.3.5 是第一次吃到这个修复的升级。',
        '· 设置页应用更新下载中可以直接取消，不必再等弹窗。',
        '· 覆盖安装、修复安装或便携版重启后，不再每次启动都误报「runtime incomplete」——文件其实是好的，下载也正常。',
        '',
        '队列',
        '· 新增「本次队列全部完成后自动关机」（30 / 60 / 120 / 300 秒，仅 Windows）：队列跑完才关机；任务失败、倒计时期间来了新任务、退出应用都会取消，并且只撤销本应用发起的关机。',
        '· 修复「取消勾选后再次勾选会立刻开始关机倒计时」的缺陷：每一轮勾选都必须重新见到进行中的任务。',
        '· 关机控件在一次通信抖动后不再永久停在「当前系统不支持自动关机」。',
        '',
        '命令模板',
        '· 设置 → 命令模板支持就地编辑：点「编辑」→ 改 → 「保存修改」或「取消编辑」。',
        '· 修复「保存期间点开另一行的编辑会被成功回调清掉」的竞态。',
        '',
        '下载',
        '· 元数据探测超过 30 秒被杀时，任务报「网络超时，可重试」，不再显示「未知错误」。',
        '· 全屏切换不再有 1–2 秒整页空白。',
        '',
        '验证：typecheck 5/5；单测 3404 过 / 6 跳过；E2E 31/31 + 反例 5/5；分层 / 文件预算 / 覆盖率棘轮 / 冻结门禁 / 随包运行时校验全部通过。'
      ].join('\n'),
      en: [
        'Mostly settings and update-experience work, plus a round of online-audit fixes.',
        '',
        'Download controls (new)',
        '· Settings → Download control: speed limit, simultaneous downloads, fragment concurrency and IPv4-only are now adjustable in the UI (previously config-file only).',
        '',
        'Engine updates',
        '· Settings → yt-dlp engine: a visible "check for updates", one-click download, live progress and cancel at any time (before, updating showed only "updating…" and could not be cancelled).',
        '· The portable build no longer offers in-app engine updates: it runs from a temp folder, so the result would not survive a restart. The button now says so.',
        '· When the engine was swapped but the bookkeeping write failed, the app still reports "updated" instead of "download failed".',
        '',
        'Update and install',
        '· In-app install no longer ends with "clicked OK and the installer vanished": the installer no longer kills itself by matching the install-directory prefix. 0.3.4 → 0.3.5 is the first upgrade that gets this fix.',
        '· An app-update download can be cancelled straight from Settings, without waiting for the dialog.',
        '· An upgrade, a repair install or a portable restart no longer reports "runtime incomplete" on every launch — the files are fine and downloads work.',
        '',
        'Queue',
        '· New "shut down when this queue finishes" (30 / 60 / 120 / 300 s, Windows only): it fires only after the queue drains; a failed task, a new task during the countdown or quitting cancels it, and only a shutdown this app started is ever aborted.',
        '· Fixed "unticking and re-ticking started the countdown immediately": every arm must see a running task again.',
        '· The shutdown control no longer stays stuck on "automatic shutdown is not supported" after a transient IPC hiccup.',
        '',
        'Command templates',
        '· Settings → Command templates can be edited in place: Edit → change → Save changes or Cancel edit.',
        '· Fixed the race where opening another row while a save was in flight wiped the new edit session.',
        '',
        'Downloads',
        '· A metadata probe killed by the 30 s limit now reports "network timeout, retryable" instead of "unknown error".',
        '· Switching fullscreen no longer blanks the page for 1–2 seconds.',
        '',
        'Verification: typecheck 5/5; unit 3404 passed / 6 skipped; E2E 31/31 plus 5/5 negative checks; layering, file-size budgets, coverage ratchet, frozen gate and bundled-runtime check all green.'
      ].join('\n')
    },
    {
      version: '0.3.4',
      date: '2026-12-03',
      zh: [
        '本版全部是修复，没有新增下载功能。',
        '',
        '更新与安装',
        '· 应用内点「安装」改为「先退出、后安装」：不再弹「YTVDLT 正在运行 / 无法关闭」，也不会出现点了确定、安装包自己消失的情况。',
        '· 取消更新包下载不再显示「临时文件清理失败」；取消会直接释放暂存文件占用的磁盘空间。',
        '· 新增「安装完成后自动清理安装包」开关（设置 → 应用本体，默认开启）；关闭后安装包保留，重新打开开关会在下次启动清理。',
        '· 修复安装包清理标记：此前文件名规则只认 0.2.x 的旧命名，标记从未写出、清理实际未生效；现在按真实资产名记录与核对，并新增「本版更新内容」面板。',
        '· 安装包只有在后台等待器确认就绪后才退出应用；确认不到就退回直接打开安装包，不再出现「应用退了、安装器没起」。',
        '',
        '下载',
        '· 修复「只开按播放列表分类、不开按站点分类」时单视频文件落到盘符根目录（如 C:////）并导致任务报错的缺陷。',
        '· 删除任务记录时一并清理该任务的临时中间文件；无痕任务的临时文件改放私有目录。启动时只清空目录，带续传数据的目录保留。',
        '',
        '队列',
        '· 产物在已断开的网络盘或休眠外置盘时，队列页不再长时间转圈：单次文件检查最多等 1.2 秒，按「无法访问」显示。',
        '',
        '封面',
        '· 系统代理 / TUN / Fake-IP 环境下，YouTube 等境外站点封面能正常显示：直连被 Fake-IP 拒绝时自动改用 Chromium 网络栈重试（仍需 https 且通过公网校验）。',
        '· 封面抓取失败后 5 分钟内不再重复请求，日志不再刷屏。',
        '',
        '本版补充（在线审计）',
        '· 播放列表标题含 `%(`（如「Top 50%(Live) Sessions」）时，按播放列表分类的整批下载不再被 yt-dlp 拒绝；标题里的 % 统一改写为 _。',
        '· 安装包隔离失败时如实提示「文件仍在原路径」，不再显示一个并不存在的隔离路径。',
        '· 超长自定义命令模板按 token 边界截断，不再把 %(title)s 切成半个 token 导致任务失败。',
        '',
        '验证：typecheck 5/5；单测 3,275 过 / 6 跳过；契约 53/53；离线集成 43/43；E2E 31/31 + 反例 5/5。'
      ].join('\n'),
      en: [
        'A fixes-only release. No new download features.',
        '',
        'Update and install',
        '· In-app install now quits first and installs after: no more "is running / cannot be closed" prompts, and no more "clicked OK and the installer vanished".',
        '· Cancelling an update download no longer reports a cleanup failure, and it frees the staged file immediately.',
        '· New "Delete the installer after updating" switch (Settings → App update, on by default). Turn it off to keep the package; re-enable it and the next launch cleans up.',
        '· The cleanup marker now accepts the real asset name. The old rule only matched the 0.2.x naming, so nothing was ever recorded and cleanup never ran.',
        '· The app only quits once the background waiter confirms the installer is armed; otherwise it falls back to opening the package directly, so an update can no longer vanish.',
        '',
        'Downloads',
        '· Fixed single videos landing in the DRIVE ROOT (e.g. C:////) when only "group by playlist" was on, which also failed the task.',
        '· Removing a task now discards its temporary partial files; private-mode partials live under the private directory. The boot sweep only removes EMPTY folders, so resumable data is kept.',
        '',
        'Queue',
        '· The queue page no longer hangs while a recorded file sits on a disconnected network share or a sleeping drive: each file check is capped at 1.2 s and shown as "unavailable".',
        '',
        'Covers',
        '· YouTube covers now load behind a system proxy / TUN / Fake-IP: when the pinned fetch is refused for a fake-IP, the same https URL is retried through Chromium\'s network stack.',
        '· A failed cover fetch is not retried for 5 minutes, so the log no longer floods while a task runs.',
        '',
        'Additional audit fixes',
        '· A playlist title containing `%(` (e.g. "Top 50%(Live) Sessions") no longer makes yt-dlp reject the whole playlist batch; `%` is rewritten to `_` in the baked directory layer.',
        '· When an installer cannot be quarantined, the message now says it is still at its original path instead of naming a path that does not exist.',
        '· Over-long custom output templates are truncated on token boundaries, so `%(title)s` can no longer be cut in half and fail the task.',
        '',
        'Also in this release: Settings → App update → "What\'s new in this version", readable any time, offline, in both languages.',
        '',
        'Verification: typecheck 5/5; 3,275 unit tests passed (6 skipped); 53/53 contract; 43/43 offline integration; E2E 31/31 + 5/5 negative checks.'
      ].join('\n'),
    },
    {
      version: '0.3.3',
      date: '2026-11-26',
      zh: [
        '本版是 0.3.2 之后两批在线审计的收尾，没有新增功能面。',
        '',
        '你会看到的变化',
        '· 分类下载落到真实目录：开启「按站点 / 按播放列表分目录」后，文件进入 <输出>/<站点>/<播放列表>/，不再生成字面量 %(extractor_key)s 目录。',
        '· 界面反馈恢复：队列状态行、删除确认里的「同时删除本地文件」复选框与说明、设置页「打开发布页」、日志页正文、批量任务行列表重新可见。',
        '· 损坏的 tasks.json 不再拖垮启动：恢复、入队、重试、删除照常；队列槽位始终补位。',
        '· 下载目录配置残留 %变量% 时当场拒绝并说明原因，不再写入字面量目录。',
        '',
        '可靠性与隐私',
        '· 无痕模式：开关经主进程确认后才建任务；无痕任务不写入 tasks.json；封面回收按删除时刻复核。',
        '· 配置、命令模板、历史导入改为先落盘后提交 + 逐元素校验；缩略图索引损坏先做字节备份。',
        '· 封面只走 https；带凭据的更新代理被拒绝。',
        '· 退出：第二次退出不再截断 5 秒清理预算；Alt+F4 / 关闭窗口回到队列。',
        '· yt-dlp 每次启动都带 --ignore-config --no-plugin-dirs。',
        '',
        '验证：typecheck 5/5；单测 3,078 过；E2E 31/31 + 反例 5/5；M5 验收 10/10 门；覆盖率 86.93%。'
      ].join('\n'),
      en: [
        'This release closes out two rounds of online audit work on top of 0.3.2. No new features.',
        '',
        'What changes for you',
        '· Categorized downloads land in real folders: with "subfolder by site / playlist" enabled, files go to <output>/<Extractor>/<Playlist>/ instead of a literal %(extractor_key)s directory.',
        '· Restored UI feedback: the queue status line, the "also delete local files" checkbox and its explanation in the delete dialog, the "Open release page" button in Settings, the task-log body and the batch row list are visible again.',
        '· A damaged tasks.json no longer bricks the app: restore, enqueue, retry and delete keep working, and the queue always refills a freed slot.',
        '· A configured download folder that still contains an unresolved %VARIABLE% is refused up front with a clear message.',
        '',
        'Reliability and privacy',
        '· Private mode: the switch is confirmed by the main process before any task is created; private tasks are never written to tasks.json; cover purge re-checks references at delete time.',
        '· Config, command templates and history import use persist-first / commit-after with per-element validation; a corrupt thumbnail index is backed up byte-for-byte before recovery.',
        '· Cover images only over HTTPS; update proxies carrying embedded credentials are rejected.',
        '· Quit path: a second quit request can no longer cut the 5 s cleanup budget; Alt+F4 and window close return to the queue.',
        '· yt-dlp isolation: every spawn uses --ignore-config --no-plugin-dirs.',
        '',
        'Verification: typecheck 5/5; 3,078 unit tests passed; E2E 31/31 + 5/5 negative checks; M5 acceptance 10/10 gates; coverage 86.93%.'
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
