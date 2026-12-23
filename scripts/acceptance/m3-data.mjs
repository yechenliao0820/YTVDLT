/**
 * Acceptance · M3 test-file map (D-314, move-only extraction).
 *
 * A pure data table (test-file substring → M3 requirement ids). It lives in its
 * own module so m3.mjs stays under the 600-line budget (D-314 业主目标: 5 个
 * 里程碑文件均 <600)；m3 / m4 / m5 all import it unchanged.
 */

/**
 * P3-5: every test file in `vitest-results.json` maps to >=1 assertion/gate id.
 * This map is EXPLICIT (not derived by a tautology): a new unmapped test file
 * makes `M3-GATE-file-coverage` FAIL.
 */

export const M3_TEST_FILE_MAP = {
  'dialog-dto.contract.test.ts': ['A-M3-01', 'A-M3-02', 'A-M3-03', 'A-M3-04', 'A-4.2-04'],
  'download-engine.contract.test.ts': ['A-4.6-04', 'A-4.1-05', 'A-D329'],
  'download-engine.download.contract.test.ts': ['A-4.2-06', 'A-4.4-25', 'A-D182'],
  'json-mapper.contract.test.ts': ['A-4.1-05', 'A-4.1-01'],
  'playlist-fixture.contract.test.ts': ['A-4.1-05', 'A-M3-04'],
  'argv-builder-download.test.ts': ['A-M3-11', 'A-4.2-01'],
  'argv-builder-m3.test.ts': ['A-M3-11', 'A-4.2-01', 'A-4.3-05', 'A-4.4-25'],
  'argv-builder.test.ts': ['A-4.1-01', 'A-4.5-02'],
  'argv-compliance.test.ts': ['A-4.4-26', 'A-4.6-04', 'A-4.5-04'],
  'artifact-manifest.test.ts': ['A-4.2-11', 'A-4.2-12'],
  'artifact-verifier.test.ts': ['A-4.2-11', 'A-4.2-06', 'A-4.5-07'],
  'config-store.test.ts': ['A-4.4-01', 'A-4.4-02', 'A-4.4-03', 'A-D145', 'A-D147', 'A-D173'],
  'download-flags.test.ts': ['A-4.2-11', 'A-4.3-06', 'A-M3-12'],
  'download-plan.test.ts': ['A-M3-10', 'A-4.2-03', 'A-4.3-01', 'A-4.4-27'],
  'electron-shell-port.test.ts': ['A-M3-12', 'A-4.6-02'],
  'error-mapper.test.ts': ['A-4.5-01', 'A-4.5-02', 'A-4.5-04', 'A-4.5-07'],
  'fake-engine.test.ts': ['A-4.2-06'],
  'format-selector.test.ts': ['A-4.2-02', 'A-4.2-03', 'A-4.2-07', 'A-M3-10'],
  'history-store.test.ts': ['A-4.4-02', 'A-4.4-27'],
  'json-mapper.test.ts': ['A-4.1-01', 'A-4.1-05'],
  'layering.test.ts': ['A-4.6-04'],
  'logger.test.ts': ['A-4.4-30', 'A-4.5-01'],
  'path-resolver.test.ts': ['A-M3-07', 'A-M3-08', 'A-M3-09', 'A-4.4-03', 'A-4.6-01'],
  'progress-parser.test.ts': ['A-M3-12', 'A-D345'],
  'stream-progress.test.ts': ['A-D345'],
  'task-queue-streams.test.ts': ['A-D345'],
  'queue-streams.test.ts': ['A-D345'],
  'queue-format-streams.test.ts': ['A-D345'],
  'queue-model-streams.test.ts': ['A-D345'],
  'queue-model-streams.test.ts': ['A-D345'],
  'queue-format-streams.test.ts': ['A-D345'],
  'multistream-progress.test.ts': ['A-D345'],
  'redactor-m3.test.ts': ['A-4.4-30', 'A-4.4-26'],
  'runtime-resolver.test.ts': ['A-4.4-25'],
  'shared-contract.test.ts': ['A-4.6-04', 'A-M3-11'],
  'shell-port.test.ts': ['A-4.6-02'],
  'subtitle-planner.test.ts': ['A-4.3-01', 'A-4.3-03', 'A-4.3-05', 'A-M3-10'],
  'task-queue.test.ts': ['A-M3-12', 'A-4.5-07', 'A-D183'],
  'task-store.test.ts': ['A-M3-12', 'A-D159', 'A-D161'],
  'u3-verify-manifest-preserve.test.ts': ['A-4.6-01', 'A-4.2-11'],
  'vitest-run-guard.test.ts': ['M3-GATE-b0-r2-1'],
  // M2 L2 offline integration cases (present in the full vitest JSON report).
  'probe-local.test.ts': ['A-4.1-05'],
  'download-local.test.ts': ['A-4.2-06', 'A-M3-11'],
  'cancel-local.test.ts': ['A-M3-12'],
  'retry-local.test.ts': ['A-M3-12'],
  'artifact-local.test.ts': ['A-4.2-11', 'A-4.5-07'],
  // M4 test files (append-only; the map is shared by M3 and M4 gates).
  'state-machine-m4.test.ts': ['A-M4-01'],
  'task-queue-concurrency.test.ts': ['A-M4-02'],
  'task-recovery.test.ts': ['A-M4-03'],
  'task-host.test.ts': ['A-M4-03', 'A-D358'],
  'playlist-batch.test.ts': ['A-M4-04'],
  'playlist-batch.contract.test.ts': ['A-M4-04'],
  'command-template.test.ts': ['A-M4-05', 'A-M4-06'],
  'task-detail.test.ts': ['A-M4-06'],
  'notifications.test.ts': ['A-M4-07'],
  'm4-host.test.ts': ['A-M4-09'],
  'request-builder.test.ts': ['A-M4-09'],
  // M5 test files (append-only; the map is shared by the M3/M4/M5 gates).
  'appearance.test.ts': ['A-4.4-20', 'A-4.6-06'],
  'ui-global-state.test.ts': ['A-4.4-20', 'A-M5-00'],
  'i18n.test.ts': ['A-4.4-21'],
  'shortcuts.test.ts': ['A-4.1-02'],
  'task-view.test.ts': ['A-4.4-16'],
  'm5-channels.test.ts': ['A-M5-00', 'A-4.4-16', 'A-D186'],
  'm5-host.test.ts': ['A-M5-00'],
  'bootstrap.test.ts': ['A-M5-00', 'A-4.1-02', 'A-D147', 'A-D247'],
  'crash-guard.test.ts': ['A-4.5-08'],
  'platform-policy.test.ts': ['A-4.6-07'],
  // M5-4 frozen gate (D-61): one file, both frozen gates.
  'frozen-gate.test.ts': ['M3-GATE-frozen', 'M4-GATE-frozen', 'A-D181', 'A-D354'],
  // M5-4 packaging seam: data dir probe + installer path resolution.
  'data-dir.test.ts': ['A-M5-00', 'A-D358'],
  'runtime-paths.test.ts': ['A-M5-00'],
  // M5-5 update kernel + assembly (D-62).
  'self-updater.test.ts': ['A-4.4-28', 'A-D174'],
  'engine-update-local.test.ts': ['A-4.4-28'],
  'task-queue-intake.test.ts': ['A-4.4-28', 'A-M4-02'],
  'app-updater.test.ts': ['A-4.4-29'],
  // M5-5 follow-up (D-67): component updates over HTTP + the feed contract.
  'component-updater.test.ts': ['A-4.4-28', 'A-4.4-29', 'A-D161', 'A-D247'],
  'http-update-source.test.ts': ['A-4.4-28'],
  // D-173…D-187 · 2026-11-14 两轮修复与 UI 覆盖率轮的新测试文件（归属见各 A-Dxxx）。
  'ipc-gateway-config.test.ts': ['A-D175'],
  'runtime-startup-check.test.ts': ['A-D176'],
  'win-startup.test.ts': ['A-D177'],
  'task-log-copy.test.ts': ['A-D178'],
  'settings-autostart-repaint.test.ts': ['A-D178'],
  'task-snapshot-persist.test.ts': ['A-D179'],
  'path-containment.test.ts': ['A-D184'],
  'task-queue-containment.test.ts': ['A-D184'],
  // P8 8A (D-306): the pure cores extracted from task-queue.ts + their own tests.
  'artifact-acceptance.test.ts': ['A-D184', 'A-D306'],
  'task-queue-copy-suffix.test.ts': ['A-D306'],
  'subtitle-ownership.test.ts': ['A-D131', 'A-D306'],
  // P8 8B (D-307): thumbnail-cache's pure index DTO layer + report shapes.
  'thumbnail-index.test.ts': ['A-D307'],
  'thumbnail-report.test.ts': ['A-D307'],
  // P8 8C (D-308): app-update-service's pure file-artifact helpers.
  'app-update-artifacts.test.ts': ['A-D308'],
  'artifact-containment-actions.test.ts': ['A-D184'],
  'ui-module-load-smoke.test.ts': ['A-D187'],
  // A-D187 的静态半边：HTML 引用的本地 script/href 必须存在（不构建、不起浏览器）。
  'ui-asset-references.test.ts': ['A-D187'],
  // D-228 · 更新链路传输层专属离线单测（D-214 缺口补齐）；文件映射到本断言。
  'electron-update-network.test.ts': ['A-D228'],
  'ui-queue-page.test.ts': ['A-D187'],
  'ui-subtitle-picker.test.ts': ['A-D187'],
  'ui-txt-import.test.ts': ['A-D187'],
  'ui-settings-page.test.ts': ['A-D187'],
  'ui-supported-sites.test.ts': ['A-D187'],
  'ui-playlist-import.test.ts': ['A-D187'],
  'ui-update-dialog.test.ts': ['A-D187'],
  'ui-task-detail-page.test.ts': ['A-D187'],
  'ui-i18n-runtime.test.ts': ['A-D187'],
  'ui-about.test.ts': ['A-D187'],
  'ui-shortcuts.test.ts': ['A-D187'],
  'ui-task-log.test.ts': ['A-D187'],
  'ui-shell-family.test.ts': ['A-D187'],
  'ui-dialog-state.test.ts': ['A-D187'],
  'ui-theme.test.ts': ['A-D187'],
  'ui-playlist-batch.test.ts': ['A-D187'],
  // D-198 · D-170 session 权限门的生产接线（session-permission-gate）。
  'session-permission-gate.test.ts': ['A-D198'],
  // D-203/D-204 · D-195 完整启动恢复链 fail-closed 收口（restore-chain-fail-closed）。
  'restore-chain-fail-closed.test.ts': ['A-D203'],
  // A-D206 · Windows 真实文件系统符号链接 / junction 安全测试（win-fs-link-security）。
  'win-fs-link-security.test.ts': ['A-D206'],
  // D-245 · 配置/插件隔离前缀覆盖每一次 yt-dlp spawn（config-isolation-argv）。
  'config-isolation-argv.test.ts': ['A-D245'],
  // D-275：真实随包 yt-dlp 的分类目录落地实测（A-D275）。
  'categorized-dir-local.test.ts': ['A-D275'],
  // D-247 · 退出安全：退出路径取消在跑下载 + 有界等待子进程退出证据（shutdown-cancel）；
  // Alt+F4 语义回归 close→托盘（app-menu / bootstrap 菜单接线）；component-updater
  // 版本探测补 D-245 前缀。四处测试文件共享同一条 A-D247 断言。
  'shutdown-cancel.test.ts': ['A-D247'],
  // 0.2.1 (D-91…D-94, D-97): menu wiring, GitHub-release app update, engine check.
  'app-menu.test.ts': ['A-M5-00', 'A-D247'],
  // D-257 · 第二次退出请求不再绕过硬清理窗口（外部审计 P2）：before-quit 闩在清理
  // promise 在飞时对一切再次 quit preventDefault 并挂起、多次重复请求合并、清理
  // 自身末尾 quit 前置位放行、结算后照常直通；electron-entry 接线钉点防旧无条件
  // 直通回流。
  'shutdown-quit-gate.test.ts': ['A-D257'],
  'app-update.test.ts': ['A-4.4-29'],
  'app-update-service.test.ts': ['A-4.4-29', 'A-D355', 'A-D357'],
  // 0.2.2 (D-101): repeated downloads get a numbered name instead of an error.
  'copy-suffix.test.ts': ['A-4.2-11', 'A-4.4-27'],
  // 0.2.2 (D-101): repeated downloads get a numbered name instead of an error.
  'copy-suffix.test.ts': ['A-4.2-11', 'A-4.4-27'],
  // D-103: cover-cache retention (Core policy / main adapter / IPC integration).
  'thumbnail-cache-policy.test.ts': ['A-M5-00'],
  'thumbnail-cache.test.ts': ['A-M5-00'],
  'thumbnail-cache-local.test.ts': ['A-M5-00'],
  // D-104: cached-installer integrity; D-105: portable E2E browser discovery.
  'app-update-service-cache.test.ts': ['A-4.4-29', 'A-D355'],
  'browser-discovery.test.ts': ['A-M3-06'],
  // D-107: the queue card tells a real percent from "unknown" (no fake 0%).
  'queue-progress.test.ts': ['A-4.4-16', 'A-4.4-21'],
  // D-109: one-line failure brief on the card + its stable error bucket.
  'failure-summary.test.ts': ['A-4.4-16', 'A-4.5-07'],
  // D-135 (R2-01): 0.2.1 / 0.2.2 与 TASK-01/02/03 的测试文件补登记。
  // 每一条都对应上面新增的真断言（或既有断言），不是为了让门禁变绿而填的空数组。
  'about-licence.test.ts': ['A-D121'],
  'app-update-cancel.test.ts': ['A-D114'],
  'app-update-cleanup.test.ts': ['A-D114'],
  'app-version.test.ts': ['A-D114'],
  'artifact-classify.test.ts': ['A-STAGE4'],
  'artifact-verifier-subtitles.test.ts': ['A-STAGE4'],
  'engine-subtitle-artifacts.test.ts': ['A-STAGE4'],
  'local-file-status-adapter.test.ts': ['A-D120'],
  'local-file-status.test.ts': ['A-D120'],
  'lowest-quality-local.test.ts': ['A-TASK01'],
  'playlist-batch-ipc.test.ts': ['A-D130'],
  'playlist-batch-m4.test.ts': ['A-D130'],
  'playlist-import-ui.test.ts': ['A-D130'],
  'playlist-preview-cache.test.ts': ['A-D130'],
  'playlist-preview-service.test.ts': ['A-D130'],
  'playlist-probe-local.test.ts': ['A-D130'],
  'playlist-queue-routing.test.ts': ['A-D130'],
  'postprocess-parser.test.ts': ['A-D115'],
  'preview-cache.test.ts': ['A-STAGE2'],
  'probe-output-limit.test.ts': ['A-TASK02'],
  'queue-delete.test.ts': ['A-D116'],
  'queue-file-status.test.ts': ['A-D120'],
  'queue-stage.test.ts': ['A-D115'],
  'real-temp-isolation.test.ts': ['A-D118-RESUME'],
  'settings-app-update.test.ts': ['A-D114'],
  'site-support.test.ts': ['A-TASK03'],
  'subtitle-argv-local.test.ts': ['A-STAGE3'],
  'subtitle-artifact-local.test.ts': ['A-STAGE4'],
  'subtitle-choice.test.ts': ['A-STAGE3'],
  'subtitle-discard.test.ts': ['A-D131'],
  'subtitle-download-argv.test.ts': ['A-STAGE3'],
  'subtitle-download-channel.test.ts': ['A-STAGE3'],
  'subtitle-dto.test.ts': ['A-STAGE4'],
  'subtitle-final-acceptance.test.ts': ['A-STAGE4'],
  'subtitle-manifest.test.ts': ['A-STAGE4'],
  'subtitle-picker.test.ts': ['A-STAGE5'],
  'subtitle-preview-channel.test.ts': ['A-STAGE2'],
  'subtitle-preview-dto.test.ts': ['A-STAGE2'],
  'subtitle-preview-local.test.ts': ['A-STAGE2'],
  'subtitle-preview-service.test.ts': ['A-STAGE2'],
  'subtitle-print-argv.test.ts': ['A-STAGE4'],
  'supported-sites-panel.test.ts': ['A-TASK03'],
  'task-detail-folder.test.ts': ['A-D120'],
  'task-file-status-ipc.test.ts': ['A-D120'],
  'task-queue-stage.test.ts': ['A-D115'],
  'task-queue-subtitles.test.ts': ['A-STAGE4'],
  'task-removal-idempotent.test.ts': ['A-D116'],
  'txt-import-batch.test.ts': ['A-D129'],
  'txt-import-file.test.ts': ['A-D129'],
  'txt-import-parse.test.ts': ['A-D129'],
  'txt-import-service.test.ts': ['A-D129'],
  'txt-import-ui.test.ts': ['A-D129'],
  'update-dialog-cancel.test.ts': ['A-D114'],
  'update-dialog-history.test.ts': ['A-D114'],
  'volume.test.ts': ['A-D118'],
  'queue-failure.test.ts': ['A-4.4-16', 'A-4.4-21'],
  'queue-live-fixture.test.ts': ['A-4.4-16'],
  'task-detail-live-fixture.test.ts': ['A-M4-06'],
  // D-137 · 本轮新增的 4 个回归测试文件（受控本地 HTTP 服务器 / 真实子进程
  // / 纯函数 / 真实 SiteSupportService），挂到新补的 A-D137；后两个另外挂到
  // 语义最接近的既有断言，便于交叉追溯。判定逻辑与门禁口径未改。
  'http-network-boundary.test.ts': ['A-D137'],
  'ipc-trust-boundary.test.ts': ['A-D137'],
  'site-support-context.test.ts': ['A-D137', 'A-TASK03'],
  'termination-confirmation.test.ts': ['A-D137', 'A-TASK02'],
  // D-142…D-148 · 同 A-D137 的既定做法：每个新决策先补真断言 id，再把本轮
  // 新增的测试文件登记进来，绝不硬挂到不相关的旧断言上。判定逻辑与门禁口径
  // 未改；这些测试文件在 vitest 里真挂了或被跳过，对应断言就会红。
  'task-queue-cancel-failure.test.ts': ['A-D142'],
  'http-dns-pinning.test.ts': ['A-D143'],
  'stream-tail-buffer.test.ts': ['A-D144'],
  'node-ports-atomic-write.test.ts': ['A-D145'],
  'star-prompt-policy.test.ts': ['A-D148'],
  'star-prompt-ipc.test.ts': ['A-D148'],
  'star-prompt-ui.test.ts': ['A-D148'],
  // D-150…D-156 · 外部审计修复轮（同 D-142…D-148 的既定做法）：本轮 4 个
  // 新增测试文件各挂到自己的真断言，绝不硬挂到不相关的旧断言上。判定逻辑
  // 与门禁口径未改；文件在 vitest 里真挂了，对应断言就会红。
  'http-ipv6-whitelist.test.ts': ['A-D152'],
  'progress-pending-limit.test.ts': ['A-D153'],
  'precheck-cancel.test.ts': ['A-D156', 'A-D160'],
  'precheck-cancel-ui.test.ts': ['A-D156', 'A-D160'],
  // D-324 · 命令模板就地编辑 + Windows 队列完成后自动关机。三个新测试文件
  // 各挂同一条真断言（状态仍由 findTestCount 对 vitest 结果计数，任一文件
  // 失败或被跳过，A-D324 就会红）。
  'power-off-service.test.ts': ['A-D324', 'A-D350'],
  'power-off-ipc.test.ts': ['A-D324'],
  'ui-power-off.test.ts': ['A-D324'],
  // D-327 · download-control panel. Two new files: the backend DTO/validation
  // surface and the panel's DOM/save flow. Both hang off the one assertion, so
  // either file failing (or being skipped) turns A-D327 red.
  'download-control-ipc.test.ts': ['A-D327'],
  'ui-download-panel.test.ts': ['A-D327'],
  // D-328 / D-329 · 安装脚本不再按 $INSTDIR 前缀杀进程；探测超时不再误报 UNKNOWN。
  'installer-script.test.ts': ['A-D328', 'A-D355', 'A-D358'],
  // D-355 · 外部暂存 + 等待器 + 启动清理（新测试文件 + 既有服务测试扩展）。
  'app-update-staging.test.ts': ['A-D355'],
  // D-356 · 等待器进程身份统一到 CIM ExecutablePath（三态）。
  'installer-waiter.test.ts': ['A-D355', 'A-D356'],
  // D-357 · 0.3.5 / 0.3.6 一次性历史升级预检（新测试文件 + 既有服务测试扩展）。
  'legacy-upgrade-guard.test.ts': ['A-D357'],
  // D-358 · NSIS/Portable 数据目录分流 + 旧版本用户数据迁移（新测试文件 + 既有测试扩展）。
  'user-data-migration.test.ts': ['A-D358'],
  'data-dir.test.ts': ['A-M5-00', 'A-D358'],
  'task-host.test.ts': ['A-M4-03', 'A-D358'],
  // D-343 · A2 Cookie Resolver 与下载链路集成。六个新测试文件各挂 A-D343
  // （状态仍由 findTestCount 对真实 vitest 结果计数，任一文件失败或被跳过，
  // A-D343 就会红）。
  'auth-cookie-resolver.test.ts': ['A-D343'],
  'auth-cookie-lease.test.ts': ['A-D343'],
  'auth-runtime.test.ts': ['A-D343'],
  'task-queue-auth-lease.test.ts': ['A-D343'],
  'site-support-auth.test.ts': ['A-D343'],
  'm4-intake-auth.test.ts': ['A-D343'],
  'auth-work-io.test.ts': ['A-D343'],
  // D-346 · A3 应用内登录与 Auth Provider Registry。四个新测试文件各挂 A-D346
  // （状态仍由 findTestCount 对真实 vitest 结果计数，任一文件失败或被跳过，
  // A-D346 就会红）。
  'auth-provider-registry.test.ts': ['A-D346'],
  'auth-cookie-export.test.ts': ['A-D346'],
  'auth-login-service.test.ts': ['A-D346'],
  'auth-login-adapters.test.ts': ['A-D346'],
  // D-348 · 三站接入（Vimeo / Bilibili / YouTube）与认证下载链路。
  'auth-provider-sites.test.ts': ['A-D348'],
  // D-349 · 公共后缀边界、播放列表票据账号、取消登录清理。
  'auth-cookie-public-suffix.test.ts': ['A-D349'],
  // D-366 · 运行时覆盖分层 + 0.3.7 存量引擎 carry-over。
  'runtime-overrides.test.ts': ['A-D366'],
};

/** Honest, separately-listed deviations (never reported as PASS assertions). */
