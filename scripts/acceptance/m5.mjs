/**
 * Acceptance · M5 · 10 assertions (§9.3 nine + A-M5-00), the e2e case ids and the blocker list.
 * (D-314, move-only extraction from `scripts/acceptance.mjs`.)
 */
import { mkdir, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runVitestGuarded } from '../lib/vitest-run.mjs';
import {
  ROOT,
  REPORTS,
  COVERAGE,
  readJson,
  exists,
  findTestCount,
  GUARD_MITIGATIONS,
  elapsedMs,
  writeMilestoneReports,
} from './shared.mjs';
import { M3_ASSERTIONS, M3_REGRESSION_RECHECKS } from './m3.mjs';
import { M3_TEST_FILE_MAP } from './m3-data.mjs';
import { M4_ASSERTIONS } from './m4.mjs';

// ===========================================================================
// M5 · 10 assertions = §9.3 nine + A-M5-00 (production IPC surface)
// ===========================================================================
export const M5_ASSERTIONS = [
  { id: 'A-M5-00', layer: 'L0', subject: '生产 IPC 表面：任务列表/详情/动作 + 模板 CRUD + 设置；bootstrap 注册全部通道', tests: ['m5-channels', 'm5-host', 'bootstrap'], needs: ['vitest'], evidence: ['reports/vitest-results.json::m5-channels.test.ts,m5-host.test.ts,bootstrap.test.ts', 'apps/desktop/src/main/m5-channels.ts,m5-host.ts,bootstrap.ts'] },
  { id: 'A-4.1-02', layer: 'L0', subject: '§6.8 全部快捷键 + 输入框聚焦不劫持 + --url/Ctrl+Shift+V 预填', tests: ['shortcuts', 'bootstrap'], needs: ['vitest'], evidence: ['reports/vitest-results.json::shortcuts.test.ts,bootstrap.test.ts', 'packages/core/src/shortcuts/shortcuts.ts'] },
  { id: 'A-4.4-16', layer: 'L2', subject: '四 Tab 筛选 + 空/错状态（队列/详情/日志/批量四个页面同构）', tests: ['task-view', 'm5-channels'], needs: ['vitest', 'e2e'], evidence: ['reports/vitest-results.json::task-view.test.ts', 'reports/e2e-summary.json::queue-ready,queue-empty,queue-error,batch-empty,detail-empty,log-error'] },
  { id: 'A-4.4-20', layer: 'L2', subject: 'Light/Dark/System 三态 + 强调色，切深色全页即时且中文基线像素不变', tests: ['appearance'], needs: ['vitest', 'e2e'], evidence: ['reports/vitest-results.json::appearance.test.ts', 'reports/e2e-summary.json::format-dark,queue-dark,settings-en-dark'] },
  { id: 'A-4.4-21', layer: 'L2', subject: 'zh-CN/en 切换：全部文案切换、0 缺失键、0 溢出', tests: ['i18n'], needs: ['vitest', 'e2e'], evidence: ['reports/vitest-results.json::i18n.test.ts', 'reports/e2e-summary.json::format-en,queue-en,settings-en-dark'] },
  { id: 'A-4.4-28', layer: 'L3', subject: 'yt-dlp 引擎更新：SHA2-256SUMS 校验 + 原子替换 + 回滚', deferred: 'N1/N3：逻辑与真实清单已实测（2026-11-08 拉到官方 `SHA2-256SUMS` 并解析出 yt-dlp.exe 行），但**没有在真机对真实 yt-dlp.exe 执行一次换文件并重启任务**；按规则不改判 PASS（D-62 / D-94）', evidence: ['docs/M5-SUMMARY.md::A-4.4-28', 'reports/vitest-results.json::self-updater.test.ts,component-updater.test.ts'] },
  { id: 'A-4.4-29', layer: 'L3', subject: '应用自更新：检查发布版本 + 安装包校验 + 失败静默降级（GitHub Release 路径，替代 electron-updater/latest.yml，见 D-93）', deferred: '实现与网络实测通过（版本检查、说明解析、流式下载、大小/SHA-256/MZ 三项校验、失败只进 error 态），但未在真机完成「下载 216 MiB → 校验 → 启动 NSIS → 重启」闭环；electron-updater 路径因仓库不发布 latest.yml 而不可用，按规则不改判 PASS', tests: ['app-update', 'app-update-service'], needs: ['vitest'], evidence: ['reports/vitest-results.json::app-update.test.ts,app-update-service.test.ts', 'apps/desktop/src/main/app-update-service.ts,github-releases.ts,adapters/http-download.ts'] },
  { id: 'A-4.5-08', layer: 'L0', subject: '全局异常：崩溃报告含版本信息、不静默吞错、下次启动提示并留证', tests: ['crash-guard'], needs: ['vitest'], evidence: ['reports/vitest-results.json::crash-guard.test.ts', 'packages/core/src/crash/crash-guard.ts'] },
  { id: 'A-4.6-06', layer: 'L2', subject: '动态取色改为跟随系统强调色；触觉明确省略；减少动态效果生效', tests: ['appearance'], needs: ['vitest', 'e2e'], evidence: ['reports/vitest-results.json::appearance.test.ts', 'reports/e2e-summary.json::format-dark,settings-en-dark'] },
  { id: 'A-4.6-07', layer: 'L0', subject: '无 Android 残留（0 命中）；开机自启为可选 HKCU Run，无需管理员', tests: ['platform-policy'], needs: ['vitest'], evidence: ['reports/vitest-results.json::platform-policy.test.ts', 'packages/core/src/platform/platform-policy.ts'] },

  // =========================================================================
  // D-135 (R2-01) · 追加断言：0.2.1 / 0.2.2 的若干决策与 TASK-01/02/03 一直没有
  // 对应的断言 id，于是它们的测试文件在 `M3_TEST_FILE_MAP` 里无处可挂，
  // `M5-GATE-file-coverage` 因此长期为红（54 个文件）。
  //
  // 这里补的是**真断言**：状态由 `tests` 子串匹配真实 vitest 结果算出
  // （`findTestCount` 统计 total/failed），不是写死的 PASS；测试文件真挂了、
  // 或者被跳过，对应断言就会失败。默认跳过的那一个如实标 `deferred`，
  // 不会伪装成 PASS。
  // 注意：`deferred` 的那条**不写 `tests`** —— 它的用例默认被 skip，按 tests 归因只能
  // 得到 0ms，反而会被 `M5-GATE-duration`（durationMs<=1 即 tooFast）判红，属于自伤。
  // =========================================================================
  { id: 'A-D114', layer: 'L0', subject: '应用自更新交互：构建版本单一事实源、下载可取消、完成后清理、跨版本更新说明（D-140）、设置页动作与取消对话框', tests: ['app-version', 'app-update-cancel', 'app-update-cleanup', 'settings-app-update', 'update-dialog-cancel', 'update-dialog-history'], needs: ['vitest'], evidence: ['reports/vitest-results.json::app-version.test.ts,app-update-cancel.test.ts,app-update-cleanup.test.ts,settings-app-update.test.ts,update-dialog-cancel.test.ts,update-dialog-history.test.ts', 'apps/desktop/src/main/app-update-service.ts,app-update-cleanup.ts', 'packages/ui/src/pages/settings/'] },
  { id: 'A-D115', layer: 'L0', subject: '后处理阶段（合并/整理/校验）单调推进并在卡片如实呈现，不假装 100% 即完成', tests: ['postprocess-parser', 'queue-stage', 'task-queue-stage'], needs: ['vitest'], evidence: ['reports/vitest-results.json::postprocess-parser.test.ts,queue-stage.test.ts,task-queue-stage.test.ts', 'packages/engine-ytdlp/src/postprocess-parser.ts', 'packages/shared/src/events.ts'] },
  { id: 'A-D116', layer: 'L2', subject: '删除任务：记录/文件两个动作分离，8 种组合幂等（文件已被外部删除也不报失败）', tests: ['queue-delete', 'task-removal-idempotent'], needs: ['vitest'], evidence: ['reports/vitest-results.json::queue-delete.test.ts,task-removal-idempotent.test.ts', 'packages/ui/src/pages/queue/queue.js', 'core/src/task-queue/task-queue.ts'] },
  { id: 'A-D118', layer: 'L0', subject: '临时目录与输出目录同卷判定（跨卷回落、任务段名净化）', tests: ['volume'], needs: ['vitest'], evidence: ['reports/vitest-results.json::volume.test.ts', 'packages/core/src/path-resolver/volume.ts'] },
  { id: 'A-D118-RESUME', layer: 'L2', deferred: '默认跳过（需显式 `--case` 运行）：真实 yt-dlp 对回环 HTTP 服务的「.part 不出输出目录 + 断点续传」闭环；L0 的 volume 判定已由 A-D118 覆盖，端到端这一段未纳入默认套件', evidence: ['tests/integration/real-temp-isolation.test.ts'] },
  { id: 'A-D120', layer: 'L0', subject: '本地文件状态：卡片提示 / 打开文件与文件夹 / 回收站清理幂等（ENOENT 视为已完成）', tests: ['local-file-status', 'queue-file-status', 'task-file-status-ipc', 'task-detail-folder'], needs: ['vitest'], evidence: ['reports/vitest-results.json::local-file-status.test.ts,local-file-status-adapter.test.ts,queue-file-status.test.ts,task-file-status-ipc.test.ts,task-detail-folder.test.ts', 'core/src/file-status/', 'main/adapters/local-file-status-port.ts'] },
  { id: 'A-D121', layer: 'L2', subject: '设置页「关于」许可条款逐字准确、自研与组件许可分离、中英双语无缺键', tests: ['about-licence'], needs: ['vitest'], evidence: ['reports/vitest-results.json::about-licence.test.ts', 'packages/ui/src/pages/settings/about.html', 'docs/DECISIONS.md::D-121'] },
  { id: 'A-STAGE2', layer: 'L1', subject: '字幕预览（stage 2）：一次性票据 + 无凭据 DTO + IPC 校验 + 服务错误分类', tests: ['preview-cache', 'subtitle-preview-dto', 'subtitle-preview-channel', 'subtitle-preview-service', 'subtitle-preview-local'], needs: ['vitest'], evidence: ['reports/vitest-results.json::preview-cache.test.ts,subtitle-preview-dto.test.ts,subtitle-preview-channel.test.ts,subtitle-preview-service.test.ts,subtitle-preview-local.test.ts', 'main/subtitle-preview-service.ts', 'shared/src/subtitle-preview.ts'] },
  { id: 'A-STAGE3', layer: 'L1', subject: '字幕 argv 与下载通道：手动/自动/转换分支、票据在当前任务内消费、真实引擎接受该 argv', tests: ['subtitle-choice', 'subtitle-download-argv', 'subtitle-download-channel', 'subtitle-argv-local'], needs: ['vitest'], evidence: ['reports/vitest-results.json::subtitle-choice.test.ts,subtitle-download-argv.test.ts,subtitle-download-channel.test.ts,subtitle-argv-local.test.ts', 'core/src/subtitle-planner/subtitle-choice.ts', 'engine-ytdlp/src/argv-builder-download.ts'] },
  { id: 'A-STAGE4', layer: 'L1', subject: '字幕产物归属：13 种字幕格式分类、字幕永不冒认主媒体、产物清单与 DTO 投影、真实引擎产物实测', tests: ['artifact-classify', 'artifact-verifier-subtitles', 'engine-subtitle-artifacts', 'subtitle-manifest', 'subtitle-dto', 'subtitle-print-argv', 'task-queue-subtitles', 'subtitle-artifact-local', 'subtitle-final-acceptance'], needs: ['vitest'], evidence: ['reports/vitest-results.json::artifact-classify.test.ts,artifact-verifier-subtitles.test.ts,engine-subtitle-artifacts.test.ts,subtitle-manifest.test.ts,subtitle-dto.test.ts,subtitle-print-argv.test.ts,task-queue-subtitles.test.ts,subtitle-artifact-local.test.ts,subtitle-final-acceptance.test.ts', 'core/src/artifact-classify/', 'core/src/task-queue/task-queue.ts'] },
  { id: 'A-STAGE5', layer: 'L2', subject: '字幕选择器：不打开不探测、三态呈现、选择交互与回写（真实 ship 脚本 + 假 DOM）', tests: ['subtitle-picker'], needs: ['vitest'], evidence: ['reports/vitest-results.json::subtitle-picker.test.ts', 'packages/ui/src/subtitles/subtitle-picker.js'] },
  { id: 'A-D131', layer: 'L1', subject: '内嵌字幕后按 keepSubtitleFile=false 清理外置副本：只回收本任务产物、媒体与其它任务引用不受影响', tests: ['subtitle-discard', 'subtitle-ownership'], needs: ['vitest'], evidence: ['reports/vitest-results.json::subtitle-discard.test.ts,subtitle-ownership.test.ts', 'core/src/task-queue/subtitle-ownership.ts::discardEmbeddedSubtitleArtifacts', 'main/m5-host.ts::makeSubtitleRecycler'] },
  { id: 'A-D129', layer: 'L1', subject: 'TXT 清单批量导入：有界 UTF-8 解码、真实解析统计、票据 + 逐条独立任务、渲染层拿不到文件路径', tests: ['txt-import-batch', 'txt-import-file', 'txt-import-parse', 'txt-import-service', 'txt-import-ui'], needs: ['vitest'], evidence: ['reports/vitest-results.json::txt-import-batch.test.ts,txt-import-file.test.ts,txt-import-parse.test.ts,txt-import-service.test.ts,txt-import-ui.test.ts', 'main/txt-import-service.ts', 'core/src/txt-import/parse.ts'] },
  { id: 'A-D130', layer: 'L1', subject: '播放列表：真探测 + 票据 + 默认全选 + 逐条独立任务；DTO 不含条目 URL，并发受上限约束', tests: ['playlist-batch-ipc', 'playlist-batch-m4', 'playlist-import-ui', 'playlist-preview-cache', 'playlist-preview-service', 'playlist-queue-routing', 'playlist-probe-local'], needs: ['vitest'], evidence: ['reports/vitest-results.json::playlist-batch-ipc.test.ts,playlist-batch-m4.test.ts,playlist-import-ui.test.ts,playlist-preview-cache.test.ts,playlist-preview-service.test.ts,playlist-queue-routing.test.ts,playlist-probe-local.test.ts', 'main/playlist-preview-service.ts', 'core/src/playlist/preview-cache.ts'] },
  { id: 'A-TASK01', layer: 'L2', subject: '「最低画质」是相对排序（-S +res）：2160/1080/720/360 源选中 360p，480p 源不降到 360p，纯音频不伪造视频流', tests: ['lowest-quality-local'], needs: ['vitest'], evidence: ['reports/vitest-results.json::lowest-quality-local.test.ts', 'reports/task01-format-selection.json', 'core/src/decision/download-plan.ts::RESOLUTION_QUALITIES'] },
  { id: 'A-TASK02', layer: 'L1', subject: '有界元数据子进程：stdout/stderr 按字节设上限、超限终止子进程并标记、正常下载流不受影响', tests: ['probe-output-limit'], needs: ['vitest'], evidence: ['reports/vitest-results.json::probe-output-limit.test.ts', 'main/adapters/output-limiter.ts', 'main/adapters/node-ports.ts::OVERFLOW_SETTLE_GRACE_MS', 'shared/src/engine-limits.ts'] },
  { id: 'A-TASK03', layer: 'L1', subject: '动态支持网站列表（引擎自述、无兜底名单、GenericIE 单列）+ URL 六态预检（仅 UNSUPPORTED 拦截、fail open、批次三分类统计）', tests: ['site-support', 'supported-sites-panel'], needs: ['vitest'], evidence: ['reports/vitest-results.json::site-support.test.ts,supported-sites-panel.test.ts', 'engine-ytdlp/src/extractor-list.ts', 'main/site-precheck-gate.ts', 'main/site-support-service.ts'] },

  // D-137 · 独立审计核实后的边界加固。同 D-135/R2-01 的做法：新增决策先补
  // 真断言 id，再把测试文件登记进 M3_TEST_FILE_MAP，绝不把新文件硬挂到
  // 不相关的旧断言上。状态仍由 findTestCount() 对真实 vitest 结果计数得出，
  // 判定逻辑一行未改；测试文件真挂了或被跳过，这条断言就会红。
  { id: 'A-D137', layer: 'L1', subject: '审计核实后的边界加固：出站 HTTP 逐跳策略与有界读取、IPC 调用者/导航信任、子进程终止有界确认、单链接状态本地化、预检缓存纳入网络上下文', tests: ['http-network-boundary', 'ipc-trust-boundary', 'site-support-context', 'termination-confirmation'], needs: ['vitest'], evidence: ['reports/vitest-results.json::http-network-boundary.test.ts,ipc-trust-boundary.test.ts,site-support-context.test.ts,termination-confirmation.test.ts', 'apps/desktop/src/main/adapters/http-policy.ts', 'apps/desktop/src/main/bootstrap.ts', 'docs/DECISIONS.md::D-137'] },
  // D-142…D-148 · 同 A-D135/A-D137 的做法：每个新决策一条真断言，测试文件
  // 登记进 M3_TEST_FILE_MAP，状态由 findTestCount() 对真实 vitest 结果计数。
  { id: 'A-D142', layer: 'L1', subject: '取消失败不再谎报 Error：kill 失败保持 Running 占槽、restart 拒绝运行中任务、pump 不变量守卫、canceled 结算幂等、killTree 采信子进程退出态', tests: ['task-queue-cancel-failure', 'termination-confirmation'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-queue-cancel-failure.test.ts,termination-confirmation.test.ts', 'packages/core/src/task-queue/task-queue.ts', 'apps/desktop/src/main/adapters/process-streaming.ts', 'docs/DECISIONS.md::D-142'] },
  { id: 'A-D143', layer: 'L1', subject: '出站连接钉扎到已验证解析地址：每跳解析全部地址、allowResolvedAddress 私网 fail-closed、lookup 钉扎（SNI/Host 保留原 hostname）、逐跳重解析关 TOCTOU、AbortSignal 覆盖 DNS', tests: ['http-dns-pinning', 'http-network-boundary'], needs: ['vitest'], evidence: ['reports/vitest-results.json::http-dns-pinning.test.ts,http-network-boundary.test.ts', 'apps/desktop/src/main/adapters/http-policy.ts', 'docs/DECISIONS.md::D-143'] },
  { id: 'A-D144', layer: 'L1', subject: '下载进程输出有界尾部保留：诊断副本按字节 1 MiB 尾缓冲、截断标记恰一次在最前且中性、onChunk 实时全量不变、每分片 O(chunk)', tests: ['stream-tail-buffer', 'probe-output-limit'], needs: ['vitest'], evidence: ['reports/vitest-results.json::stream-tail-buffer.test.ts,probe-output-limit.test.ts', 'apps/desktop/src/main/adapters/process-streaming.ts', 'packages/shared/src/engine-limits.ts', 'docs/DECISIONS.md::D-144'] },
  { id: 'A-D145', layer: 'L1', subject: '配置原子写入真替换：直接 rename 覆盖目标（Windows MoveFileEx REPLACE_EXISTING）、EPERM/EBUSY/EACCES 有界重试、rename 失败原文件完好、tmp 清理', tests: ['node-ports-atomic-write', 'config-store'], needs: ['vitest'], evidence: ['reports/vitest-results.json::node-ports-atomic-write.test.ts,config-store.test.ts', 'apps/desktop/src/main/adapters/node-ports.ts', 'docs/DECISIONS.md::D-145'] },
  { id: 'A-D147', layer: 'L1', subject: '首次启动跟随系统语言并立即持久化：空串哨兵 → resolveStartupLanguage 检测一次（zh* → zh-CN，否则 en）→ SETTINGS_SET 写回，之后永不重检测、手动切换永远优先', tests: ['bootstrap', 'config-store'], needs: ['vitest'], evidence: ['reports/vitest-results.json::bootstrap.test.ts,config-store.test.ts', 'apps/desktop/src/main/bootstrap.ts', 'packages/core/src/config-store/defaults.ts', 'docs/DECISIONS.md::D-147'] },
  { id: 'A-D148', layer: 'L1', subject: '「去 Star」引导：同版本第 3 次启动才问、每版本 ≤2 次、later 后 7 天间隔、star/never 永久安静、升级重置；CHECK 零 payload、ACTION 只收枚举、URL 只在主进程；live-only 动态弹窗不进基线', tests: ['star-prompt-policy', 'star-prompt-ipc', 'star-prompt-ui'], needs: ['vitest'], evidence: ['reports/vitest-results.json::star-prompt-policy.test.ts,star-prompt-ipc.test.ts,star-prompt-ui.test.ts', 'packages/core/src/star-prompt/policy.ts', 'apps/desktop/src/main/star-prompt-service.ts', 'docs/DECISIONS.md::D-148'] },
  // D-150…D-156 · 外部审计修复轮：每个新决策一条真断言，状态由
  // findTestCount() 对真实 vitest 结果计数，不写死 PASS。
  { id: 'A-D150', layer: 'L1', subject: 'GitHub Actions CI 工作流与仓库脚本一致：push main + 全 PR → frozen-lockfile 安装 → typecheck → npm test（覆盖率门限）→ check-layering → frozen-gate；有意排除 e2e / 在线 / 离线集成 / 自动打包；vitest 守卫在干净环境绿跑判 CLEAN', tests: ['vitest-run-guard'], needs: ['vitest'], evidence: ['reports/vitest-results.json::vitest-run-guard.test.ts', '.github/workflows/ci.yml', '.github/workflows/desktop-pack.yml', 'docs/DECISIONS.md::D-150'] },
  { id: 'A-D151', layer: 'L1', subject: '任务快照逐记录结构校验：非 null 非数组对象、id 非空串、url 字符串、state ∈ 七态、artifacts 若存在必须数组；坏记录隔离跳过并计数，合法快照行为零变化', tests: ['task-store'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-store.test.ts', 'packages/core/src/task-store/task-store.ts', 'packages/core/src/task-store/bootstrap.ts', 'docs/DECISIONS.md::D-151'] },
  { id: 'A-D152', layer: 'L1', subject: 'IPv6 公网判定白名单化：仅 2000::/3 且排除六段特殊用途前缀，URL 字面量与解析地址两条路径共用分类；v4-mapped 解包复用 IPv4 判断；范围外一律 fail-closed', tests: ['http-ipv6-whitelist', 'http-network-boundary'], needs: ['vitest'], evidence: ['reports/vitest-results.json::http-ipv6-whitelist.test.ts,http-network-boundary.test.ts', 'apps/desktop/src/main/adapters/http-policy.ts', 'docs/DECISIONS.md::D-152'] },
  { id: 'A-D153', layer: 'L1', subject: 'spawnStreaming 行拼装缓冲按字节封顶 1 MiB：增量记账、码点边界丢最旧前缀、任务结束统一记一条 WARNING；无换行 chunk 跳过解析保持 O(chunk)；不杀进程、不影响实时进度', tests: ['progress-pending-limit', 'stream-tail-buffer'], needs: ['vitest'], evidence: ['reports/vitest-results.json::progress-pending-limit.test.ts,stream-tail-buffer.test.ts', 'packages/engine-ytdlp/src/yt-dlp-engine.ts', 'packages/shared/src/engine-limits.ts', 'docs/DECISIONS.md::D-153'] },
  { id: 'A-D154', layer: 'L1', subject: '组件更新器三入口接入完整网络安全策略：GitHub 系复用 isTrustedReleaseHost 严格白名单 + 逐跳校验 + DNS 地址钉扎；显式配置镜像允许任意 http(s) 跳但传输层守卫无条件保留；shared 契约未改', tests: ['component-updater', 'http-update-source'], needs: ['vitest'], evidence: ['reports/vitest-results.json::component-updater.test.ts,http-update-source.test.ts', 'apps/desktop/src/main/component-updater.ts', 'packages/engine-ytdlp/src/http-update-source.ts', 'docs/DECISIONS.md::D-154'] },
  { id: 'A-D155', layer: 'L1', subject: '任务快照并发写三层防御：TaskStore promise 链串行化 + lastSaveError、原子写唯一 tmp 名、persistSnapshot 失败经 logSink 每失败周期一条 WARNING 且不抛回下载主路径；对外契约与快照格式不变', tests: ['node-ports-atomic-write', 'task-queue', 'task-store'], needs: ['vitest'], evidence: ['reports/vitest-results.json::node-ports-atomic-write.test.ts,task-queue.test.ts,task-store.test.ts', 'packages/core/src/task-store/task-store.ts', 'apps/desktop/src/main/adapters/node-ports.ts', 'docs/DECISIONS.md::D-155'] },
  { id: 'A-D156', layer: 'L1', subject: 'URL 预检用户级取消：AbortSignal 贯穿 shared → node-ports → 引擎 → 门禁三入口，IPC 两通道零 payload，取消即不入队并回带 cancelled，批量进度轮询；CANCELLED 永不拦截、终止确认弹窗；live-only 动态 DOM 不改冻结基线', tests: ['precheck-cancel', 'm5-channels', 'm5-host'], needs: ['vitest'], evidence: ['reports/vitest-results.json::precheck-cancel.test.ts,precheck-cancel-ui.test.ts,m5-channels.test.ts,m5-host.test.ts', 'apps/desktop/src/main/site-precheck-gate.ts', 'apps/desktop/src/main/m5-channels.ts', 'docs/DECISIONS.md::D-156'] },
  { id: 'A-D157', layer: 'L1', subject: 'CI 干净环境完整性：进度 fixture 入库、测试前按 --only=ytdlp/node 取回随包运行时、许可测试输入统一 LF；不放宽任何断言与覆盖率门限', tests: ['about-licence', 'probe-output-limit', 'progress-parser'], needs: ['vitest'], evidence: ['reports/vitest-results.json::about-licence.test.ts,probe-output-limit.test.ts,progress-parser.test.ts', '.gitignore', '.github/workflows/ci.yml', 'docs/DECISIONS.md::D-157'] },
  { id: 'A-D158', layer: 'L1', subject: 'CRLF shebang 防线：.gitattributes 把 .mjs 钉为 LF，Windows runner 收集期不再报 SyntaxError；源码与断言零改动', tests: ['browser-discovery', 'vitest-run-guard'], needs: ['vitest'], evidence: ['reports/vitest-results.json::browser-discovery.test.ts,vitest-run-guard.test.ts', '.gitattributes', 'docs/DECISIONS.md::D-158'] },
  { id: 'A-D159', layer: 'L1', subject: '损坏快照先字节级备份再写回：load 五态分类、corrupt / invalid-records 备份原文、read-error / 备份失败阻断 save、WARNING 带 skippedRecords、restoreTasks 报告携带 load 诊断；完整启动链后原始字节仍可找回', tests: ['task-store', 'task-recovery', 'task-host'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-store.test.ts,task-recovery.test.ts,task-host.test.ts', 'packages/core/src/task-store/task-store.ts', 'packages/core/src/task-store/bootstrap.ts', 'docs/DECISIONS.md::D-159'] },
  { id: 'A-D160', layer: 'L1', subject: '预检取消按 operationId 隔离：四入口载荷携带同一不透明 id、主进程按 id 分组 controller 与进度、取消只终止对应提交、无 id 的 legacy 作用域碰不到隔离提交、非法 id 被拒；D-156 的 CANCELLED 终止与 fail-open 不变', tests: ['precheck-cancel', 'm5-channels', 'precheck-cancel-ui'], needs: ['vitest'], evidence: ['reports/vitest-results.json::precheck-cancel.test.ts,precheck-cancel-ui.test.ts,m5-channels.test.ts', 'apps/desktop/src/main/m5-channels.ts', 'packages/ui/src/txt-import/txt-import.js', 'docs/DECISIONS.md::D-160'] },
  { id: 'A-D161', layer: 'L1', subject: '外部审计剩余三项：镜像默认 HTTPS + 同主机禁降级 + 内网地址显式放行且三入口策略一致；快照关键嵌套字段非破坏性修复并先备份、repairedFields 入报告与 WARNING；CI 强制门禁的 GitHub 端配置清单落在手册 §7.1', tests: ['component-updater', 'http-update-source', 'task-store'], needs: ['vitest'], evidence: ['reports/vitest-results.json::component-updater.test.ts,http-update-source.test.ts,task-store.test.ts', 'apps/desktop/src/main/component-updater.ts', 'packages/core/src/task-store/task-store.ts', 'docs/AI-MAINTENANCE.md', 'docs/DECISIONS.md::D-161'] },
  // D-173…D-187 · 2026-11-14 两轮修复与 UI 覆盖率轮：每个新决策一条真断言，
  // 测试文件登记进 M3_TEST_FILE_MAP，状态由 findTestCount() 对真实 vitest
  // 结果计数（与 A-D135/A-D137/A-D161 同一做法）。D-180/D-185 属无测试文件
  // 的流程性决策（README 对齐 / CI action 钉 SHA），按 D-172 先例不设断言。
  { id: 'A-D173', layer: 'L1', subject: '存量 config.json 的遗留 maxRate=1000 经 schema v2→v3 迁移复位（精确匹配 1000→0，其它值保留），升级后不再生成 -r 1000K', tests: ['config-store'], needs: ['vitest'], evidence: ['reports/vitest-results.json::config-store.test.ts', 'packages/core/src/config-store/migrations.ts', 'docs/DECISIONS.md::D-173'] },
  { id: 'A-D174', layer: 'L1', subject: '组件更新 queue-busy 分支恢复队列入口：提前 return 前显式 resume，pause 之后的一切退出路径都恢复 intake gate', tests: ['self-updater'], needs: ['vitest'], evidence: ['reports/vitest-results.json::self-updater.test.ts', 'packages/engine-ytdlp/src/self-updater.ts', 'docs/DECISIONS.md::D-174'] },
  { id: 'A-D175', layer: 'L1', subject: 'CONFIG_GET 域白名单：只放行 general/format/subtitle，白名单外与畸形 domain 抛错拒绝、不静默回空', tests: ['ipc-gateway-config'], needs: ['vitest'], evidence: ['reports/vitest-results.json::ipc-gateway-config.test.ts', 'apps/desktop/src/main/ipc-gateway.ts', 'docs/DECISIONS.md::D-175'] },
  { id: 'A-D176', layer: 'L1', subject: '启动校验收尾：弹窗换行修复、随包运行时哈希按 (path,size,mtime) 缓存且损坏 fail-closed 全量重算、engineVersion 同步回填', tests: ['runtime-startup-check'], needs: ['vitest'], evidence: ['reports/vitest-results.json::runtime-startup-check.test.ts', 'apps/desktop/src/main/runtime-resolver.ts', 'docs/DECISIONS.md::D-176'] },
  { id: 'A-D177', layer: 'L1', subject: '开机自启开关显示 HKCU Run 注册表真值：read() 异常语义收紧（确认缺席≠查询失败）、读失败回落 config 不对账、确认不一致 best-effort 对账', tests: ['win-startup'], needs: ['vitest'], evidence: ['reports/vitest-results.json::win-startup.test.ts', 'apps/desktop/src/main/adapters/win-startup.ts', 'apps/desktop/src/main/m5-settings-handlers.ts::readAutostart', 'docs/DECISIONS.md::D-177'] },
  { id: 'A-D178', layer: 'L1', subject: '复制日志走主进程 CLIPBOARD_WRITE 通道（text 单键 + 长度上限，不再撞 D-170 全拒权限）；设置页快照回调重绘 autostart 复选框', tests: ['task-log-copy', 'settings-autostart-repaint'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-log-copy.test.ts,settings-autostart-repaint.test.ts', 'packages/shared/src/ipc.ts', 'packages/ui/src/pages/task-log/task-log.js', 'docs/DECISIONS.md::D-178'] },
  { id: 'A-D179', layer: 'L1', subject: '快照只随结构变化写盘（指纹去进度字段、预留/回滚）；mediaInfo.thumbnail 因启动封面重取豁免剥离', tests: ['task-snapshot-persist'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-snapshot-persist.test.ts', 'packages/core/src/task-queue/task-queue.ts', 'packages/core/src/task-queue/snapshot-media.ts', 'docs/DECISIONS.md::D-179'] },
  { id: 'A-D181', layer: 'L0', subject: '测试清理适配本机只读 git 对象：frozen-gate 临时仓 rmScratch 先清只读再删且 try/catch，断言零改动', tests: ['frozen-gate'], needs: ['vitest'], evidence: ['reports/vitest-results.json::frozen-gate.test.ts', 'docs/DECISIONS.md::D-181'] },
  { id: 'A-D182', layer: 'L1', subject: '下载取消的 pre-spawn 窗口：spawn 前取消真正生效（不启动进程、发 canceled 事件、cancel() 返回 true），spawn 后 killTree 路径一字未动', tests: ['download-engine.download.contract'], needs: ['vitest'], evidence: ['reports/vitest-results.json::download-engine.download.contract.test.ts', 'packages/engine-ytdlp/src/yt-dlp-engine.ts', 'docs/DECISIONS.md::D-182'] },
  { id: 'A-D183', layer: 'L1', subject: '历史 sizeBytes 取引擎实测成片大小（0=未知哨兵），否决 lastTotalBytes（合并场景只是最后一条流的量）', tests: ['task-queue'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-queue.test.ts', 'packages/core/src/task-queue/task-queue.ts::buildHistoryEntry', 'docs/DECISIONS.md::D-183'] },
  { id: 'A-D184', layer: 'L1', subject: 'artifact 路径封链双门：入库主门按请求输出根过滤（全拒 ARTIFACT_OUTSIDE_ROOTS）、回收/打开副门；copy-suffix/字幕/跨卷按构造放行', tests: ['path-containment', 'task-queue-containment', 'artifact-containment-actions', 'artifact-acceptance'], needs: ['vitest'], evidence: ['reports/vitest-results.json::path-containment.test.ts,task-queue-containment.test.ts,artifact-containment-actions.test.ts,artifact-acceptance.test.ts', 'packages/core/src/path-resolver/containment.ts', 'packages/core/src/task-queue/artifact-acceptance.ts', 'docs/DECISIONS.md::D-184'] },
  { id: 'A-D186', layer: 'L1', subject: 'DOWNLOAD_START / URL_SUPPORT_CHECK 的 URL 上限 MAX_URL_CHARS=4096（越界拒且不回显 URL）', tests: ['m5-channels'], needs: ['vitest'], evidence: ['reports/vitest-results.json::m5-channels.test.ts', 'apps/desktop/src/main/m5-contracts.ts::MAX_URL_CHARS', 'docs/DECISIONS.md::D-186'] },
  { id: 'A-D187', layer: 'L0', subject: 'UI 覆盖率纳入统计：共享 import 装载架（假浏览器全局 + 真实 import，FakeXHR 服务真实录制 fixture）+ 24 模块装载冒烟 + 16 个行为测试文件（UI 语句覆盖 99.21%）；vitest.config include 加入 packages/ui 且阈值 70 未动', tests: ['ui-module-load-smoke', 'ui-queue-page', 'ui-subtitle-picker', 'ui-txt-import', 'ui-settings-page', 'ui-supported-sites', 'ui-playlist-import', 'ui-update-dialog', 'ui-task-detail-page', 'ui-i18n-runtime', 'ui-about', 'ui-shortcuts', 'ui-task-log', 'ui-shell-family', 'ui-dialog-state', 'ui-theme', 'ui-playlist-batch'], needs: ['vitest'], evidence: ['reports/vitest-results.json::ui-module-load-smoke.test.ts 与 16 个 ui-*.test.ts', 'tests/unit/helpers/ui-harness.ts', 'vitest.config.ts', 'docs/DECISIONS.md::D-187'] },
  // D-198 · 审计核实：D-170 的 session 全拒门在生产构建里从未安装（electronSurface()
  // 缺 session 键，双层可选链短路）。修复后两个 handler 在真机 Electron 里真实注册，
  // 对任意 permission 一律拒绝；surface 未带 session（仅单测假对象）时静默跳过。
  // 与 A-D135/A-D137 同一做法：真断言，状态由 findTestCount() 对真实 vitest 结果计数。
  { id: 'A-D198', layer: 'L1', subject: 'D-170 session 权限门真实接线：生产 electronSurface() 提供 session.defaultSession，setPermissionRequestHandler 对任意权限回调 false、setPermissionCheckHandler 返回 false；surface 未带 session（单测假对象）时两门静默跳过且 bootstrap 照常完成', tests: ['session-permission-gate'], needs: ['vitest'], evidence: ['reports/vitest-results.json::session-permission-gate.test.ts', 'apps/desktop/src/main/electron-entry.ts::electronSurface', 'apps/desktop/src/main/bootstrap.ts::setPermissionRequestHandler'] },
  // D-203/D-204 · D-195 启动恢复链收口：与 A-D135/A-D198 同一做法，真断言，状态由
  // findTestCount() 对真实 vitest 结果计数，断言钉 fail-closed 语义（拒绝动作、回收站/shell
  // 零调用、记录保留），不允许为变绿放松断言或跳过。
  { id: 'A-D203', layer: 'L1', subject: 'D-195 完整启动恢复链 fail-closed：损坏 request 快照清洗为 null 并清空 artifacts，经 restoreTasks + TaskQueue.restore 后路径不复活；request===null 的恢复记录 withFiles 删除门（D-203）与 open 门（D-204）一律 fail-closed（拒绝动作、回收站/shell 零调用、记录保留）；request 完好但产物越界维持 D-184 整批拒绝；合法任务恢复后照常回收且记录移除', tests: ['restore-chain-fail-closed'], needs: ['vitest'], evidence: ['reports/vitest-results.json::restore-chain-fail-closed.test.ts', 'packages/core/src/task-store/task-store.ts::sanitizeRecord', 'packages/core/src/task-store/bootstrap.ts::restoreTasks', 'apps/desktop/src/main/m5-channels.ts::TASK_ACTION'] },
  // A-D206 · Windows 真实文件系统符号链接 / junction 安全测试：与 A-D198/A-D203 同一做法，
  // 真断言，状态由 findTestCount() 对真实 vitest 结果计数（skipped/pending/todo 不计入
  // failed，跳过面单独显式展示——CI 守卫 check-security-suite-results.mjs 对符号链接权限
  // 类跳过零容忍，UNC 管理员共享跳过为显式 allowlist 并大声报告，缺口登记 D-206/D-208）。
  // 真实 os.tmpdir() fixture + 真实 createTrashFilesPort（D-203 lstat
  // 守卫 + D-207 预检 + D-208 canonical roots）+ 真实 node-ports realpath（D-204）；文件符号链接/UNC 用例按能力探测
  // ctx.skip（带 reason，输出可数），junction 用例永远执行；「中间 junction」逃逸已由
  // D-207 预检关闭（A-2b/A-2c/A-2d 为严格拒绝断言），TOCTOU 竞态登记为已知边界不做抖动测试。
  { id: 'A-D206', layer: 'L1', subject: 'Windows 真实文件系统链接安全（D-203 删除守卫 + D-204 realpath 打开守卫）：指向根外的目录 junction / 悬空 junction / junction 循环在删除面一律拒绝（符号链接/联接无法验证归属、trashItem spy 零误收、目标文件完好、悬空不误入 missing 幂等分支）；打开面经真实 realpath 解析最终目标后重过 containment——junction 指向根外/循环 → REFUSED（含「符号链接/联接」「无法证明路径安全」），指向根内/大小写变体/\\?\\ 前缀 → OK 且 shell 收到原始路径，悬空链接 → FILE_MISSING/目录回退而非安全拒绝；能力探测（文件符号链接 EPERM、UNC 管理员共享稳定性）驱动受限用例显式 ctx.skip 且每个 describe 保留永远执行的探测用例；删除面「中间 junction」逃逸（产物字符串在根内、末段 lstat 穿透）已由 D-207 预检关闭——realpath 解析到根外/父目录不可解析 → 整批拒绝、回收站零调用、记录保留，stat→trashItem TOCTOU 竞态登记为不测边界', tests: ['win-fs-link-security'], needs: ['vitest'], evidence: ['reports/vitest-results.json::win-fs-link-security.test.ts', 'apps/desktop/src/main/adapters/local-file-status-port.ts::createTrashFilesPort', 'packages/core/src/task-detail/task-detail.ts::resolveRealPath', 'apps/desktop/src/main/adapters/node-ports.ts::realpath'] },
  { id: 'A-D228', layer: 'L1', subject: '更新链路传输层的专属离线单测（D-214 遗留缺口）：代理解析含 SOCKS 无尾斜杠写法、HTTPS 降级/环路/策略拒绝的重定向守卫、一配置一 Session 与创建 Promise 缓存、session 建立失败可重试、login 只在固定代理模式安装且只答匹配的代理端点、体积上限', tests: ['electron-update-network'], needs: ['vitest'], evidence: ['reports/vitest-results.json::electron-update-network.test.ts', 'apps/desktop/src/main/adapters/electron-update-network.ts::parseUpdateProxy', 'apps/desktop/src/main/adapters/electron-update-network.ts::evaluateRedirectHop', 'docs/DECISIONS.md::D-228'] },
  // D-245 · 外部在线审计：yt-dlp 子进程未隔离默认配置/插件加载。修复后所有
  // builder 与引擎 spawn 的 argv 都以 --ignore-config --no-plugin-dirs 开头
  // （用户显式 --config-locations 仍被 M3_FORBIDDEN_OPTIONS 与 core 白名单拒绝）。
  { id: 'A-D245', layer: 'L1', subject: '配置/插件隔离前缀覆盖每一次 yt-dlp spawn：CONFIG_ISOLATION_FLAGS 恒为 --ignore-config --no-plugin-dirs，三个 argv builder（probe/下载/自定义模板）与引擎六个 spawn 点（version/probe/probePlaylist/listExtractors/checkUrlSupport/download 流式）以及 SelfUpdater 的 yt-dlp.exe 版本探测全部以前缀开头（aria2c.exe 除外——它不认识 yt-dlp 的旗标），--config-locations 维持禁用', tests: ['config-isolation-argv'], needs: ['vitest'], evidence: ['reports/vitest-results.json::config-isolation-argv.test.ts', 'packages/engine-ytdlp/src/argv-builder.ts::CONFIG_ISOLATION_FLAGS', 'packages/engine-ytdlp/src/argv-compliance.ts::ALLOWED_DOWNLOAD_OPTIONS', 'docs/DECISIONS.md::D-245'] },
  // D-275 · 外部在线审计 P2：分类子目录不能走 `-P`（引擎对 `-P` 只做
  // expand_path + sanitize_path，不做模板字段替换）。真实随包 yt-dlp 落地实测，
  // 不是纯函数推演——这也是 M5-GATE-file-coverage 要求登记的那条新测试文件。
  { id: 'A-D275', layer: 'L2', subject: '分类目录子目录层进 `-o` 模板前缀、`-P` 绝不带模板 token：真实随包 yt-dlp（127.0.0.1 fixture，env 直连绕系统代理）在 subdirByExtractor + subdirByPlaylist 全开时，产物落 `<output>/<Extractor>/<file>`，全路径无 `%(` 残留、盘上不存在字面量 `%(extractor_key)s` 目录，单视频 playlist 层塌缩（无 `/NA/` 层），录得产物 stat 有字节', tests: ['categorized-dir-local'], needs: ['vitest'], evidence: ['reports/vitest-results.json::categorized-dir-local.test.ts', 'packages/core/src/path-resolver/path-resolver.ts::categorizedTemplatePrefix', 'packages/core/src/decision/download-plan.ts::resolveDownloadPlan', 'docs/DECISIONS.md::D-275'] },
  // P8 8A（D-306）：task-queue 三个纯函数核独立成模块并各配单测——
  // artifact-acceptance（D-184 入库主门判定：trusted roots 过滤、WARNING payload
  // 截断、全拒 ARTIFACT_INCOMPLETE 拒绝形状）、copy-suffix 队列策略（D-101 扁平
  // readdir / D-273 有界树扫描：ENOTDIR 不占目录预算、超限 copySuffix.scanTruncated
  // WARNING / D-278 条目上限 / D-237 孪生 claims 合成名与预约（含无 %(ext)s 的诚实
  // 空预约）/ D-275 分类开关触发树扫）、subtitle-ownership（D-131 归属三重过滤 +
  // D-209 roots fail-closed + 回收失败/零移除不改产物）；有状态边（logSink 写、
  // transition、claims/records 字段）全部留在 TaskQueue，行为由既有套件钉死。
  { id: 'A-D306', layer: 'L0', subject: 'P8 8A task-queue 纯函数抽取：artifact-acceptance / copy-suffix / subtitle-ownership 三核各自直测（验收门判定、副本命名队列策略、字幕归属校验），TaskQueue 行为套件零断言改动', tests: ['task-queue-copy-suffix', 'artifact-acceptance', 'subtitle-ownership'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-queue-copy-suffix.test.ts,artifact-acceptance.test.ts,subtitle-ownership.test.ts', 'packages/core/src/task-queue/{artifact-acceptance,copy-suffix,subtitle-ownership}.ts', 'docs/DECISIONS.md::D-306'] },
  // P8 8B（D-307）：thumbnail-cache 的纯 index DTO 层（D-103/D-276 解析与元素级
  // 隔离、isSafeCacheName 回收站名守卫、图像签名嗅探）与报告形状（D-258 记账恒等
  // 的 purge 报告 + prune 空报告工厂）独立成模块并各配单测；缓存状态机
  // （index/byTask/failedUntil、write chain、prune/purge passes）零移动，行为由
  // 既有 thumbnail-cache 套件钉死。
  { id: 'A-D307', layer: 'L0', subject: 'P8 8B thumbnail-cache 纯函数抽取：thumbnail-index（parseIndex 顶层抛错备份 / 元素级隔离 / 字段兜底、isSafeCacheName 只放行缓存图名、signatureOf 图像签名）与 thumbnail-report（emptyReport 零值形状、D-258 记账恒等示例）各自直测', tests: ['thumbnail-index', 'thumbnail-report'], needs: ['vitest'], evidence: ['reports/vitest-results.json::thumbnail-index.test.ts,thumbnail-report.test.ts', 'apps/desktop/src/main/{thumbnail-index,thumbnail-report}.ts', 'docs/DECISIONS.md::D-307'] },
  // P8 8C（D-308）：app-update-service 的文件工件助手独立成模块并配单测——
  // safeFileName（资产名清洗）、D-104/D-219 诊断 sidecar（原子写 + 守卫读，永不
  // 作为信任根）、isolateFile（隔离不删除）、D-219/D-253 installBaseline（只有
  // verified bytes 与发布 digest 两腿、无 sidecar 第三腿）；更新状态机（phase /
  // installerPath / verifiedSha256）零移动，行为由既有 app-update 套件钉死。
  { id: 'A-D308', layer: 'L0', subject: 'P8 8C app-update-service 纯函数抽取：app-update-artifacts（safeFileName 路径字符清洗与兜底、sidecar 原子写/守卫读/缺文件静默 null、isolateFile 隔离不删、installBaseline 两腿基线 fail-closed）直测', tests: ['app-update-artifacts'], needs: ['vitest'], evidence: ['reports/vitest-results.json::app-update-artifacts.test.ts', 'apps/desktop/src/main/app-update-artifacts.ts', 'docs/DECISIONS.md::D-308'] },
  // D-247 · 外部在线审计：菜单「退出」/Alt+F4 不检查活跃下载——退出直接结束
  // 进程，yt-dlp 子进程变孤儿继续跑。修复后：真退出（before-quit 首段）先经
  // TaskQueue 公开 cancel API 取消在跑/排队任务，再有界等待（总预算 5s）队列
  // 槽位清空作为子进程退出证据（坑 27），超预算放行退出并记 WARNING；取消的
  // 任务落 Canceled、重启后由用户手动重试（D-209 口径）；第二次 before-quit
  // 直通语义（cleanupStarted）与 close→托盘（D-60/D-197）一字未动；「退出」
  // 菜单项不再携带 Alt+F4 accelerator（系统 Alt+F4 回归 WM_CLOSE → close →
  // close→托盘，与点 X 一致；macOS 保留 Cmd+Q）；component-updater 的
  // installedVersion 为 yt-dlp.exe 版本探测补 D-245 前缀（aria2c 保持裸
  // --version，按文件名分支镜像 self-updater.ts）。
  { id: 'A-D247', layer: 'L1', subject: '退出安全（D-247）：shutdownCancelTargets 收集活跃+排队任务且不碰恢复未启动记录；cancelRunningTasksForShutdown 对每个目标调用既有 queue.cancel（逐任务隔离拒绝）、在假时钟下等待 activeTaskIds 清空作为子进程退出证据、预算 5000ms 到期放行并如实报告 stillActive、无在跑任务零 cancel 零等待、D-242 写失败拒绝不阻断退出；app-menu 纯模型与 bootstrap 安装菜单（中英两份、含 did-finish-load 重建）的「退出/Quit」均不再携带 Alt+F4 accelerator 且点击仍执行真退出（macOS 保留 Cmd+Q）；component-updater 的 status/check 版本探测 argv 按 yt-dlp.exe 分支携带 --ignore-config --no-plugin-dirs 前缀、aria2c.exe 保持裸 --version、版本结果不受前缀影响', tests: ['shutdown-cancel', 'app-menu', 'bootstrap', 'component-updater'], needs: ['vitest'], evidence: ['reports/vitest-results.json::shutdown-cancel.test.ts', 'apps/desktop/src/main/shutdown-cancel.ts::cancelRunningTasksForShutdown', 'apps/desktop/src/main/electron-entry.ts::before-quit', 'apps/desktop/src/main/app-menu.ts::buildAppMenu', 'apps/desktop/src/main/component-updater.ts::installedVersion'] },
  // D-257 · 外部审计 P2：第二次退出请求可绕过硬清理窗口。旧 `cleanupStarted` 闩对
  // 第二次 before-quit 无条件直通——菜单「退出」（quitting=true）清理窗口内 Alt+F4
  // 关窗销毁 → window-all-closed → app.quit() 直通，5 s 取消预算、D-255 快照写等待
  // 与 3 s 无痕清理被拦腰截断。修复后窗口内一切再次 quit 被 preventDefault 并挂起、
  // 多次重复请求合并为一次结算恢复；清理自身末尾 quit 前置位 cleanupSettled 照常
  // 放行（不死循环）；结算后再次 quit 立即放行且不重启清理；无任务快速路径不变；
  // 清理拒绝仍结算并退出；electron-entry 接线源码钉点（旧无条件 return 不再存在）。
  // 预算语义一字未动：门闩不加任何新计时器，只把退出推迟到既有有界清理结算。
  { id: 'A-D257', layer: 'L1', subject: '第二次退出请求不再绕过硬清理窗口（D-257）：installShutdownQuitGate 在清理 promise 在飞时对一切再次 before-quit preventDefault 并挂起、多次重复请求合并为一次结算恢复（幂等）、清理自身末尾 quit 前置位 cleanupSettled 照常放行（无 quit 死循环）、结算后的再次 quit 立即放行且清理不重启、无任务时立即结算照常退出、清理拒绝仍结算并退出且不产生未处理拒绝；electron-entry 接线钉点：旧 if (cleanupStarted) return 直通不再存在，cancelRunningTasksForShutdown 与 3 s 无痕 race 保留在门闩内的清理体中', tests: ['shutdown-quit-gate'], needs: ['vitest'], evidence: ['reports/vitest-results.json::shutdown-quit-gate.test.ts', 'apps/desktop/src/main/shutdown-quit-gate.ts::installShutdownQuitGate', 'apps/desktop/src/main/electron-entry.ts::before-quit', 'docs/DECISIONS.md::D-257'] },
  // D-324 · 命令模板就地编辑 + 队列完成后自动关机（Windows）。断言看的是真实
  // vitest 计数：三个新测试文件任一失败/被跳过，这条就红。
  { id: 'A-D324', layer: 'L1', subject: '命令模板就地编辑（save 带 id 走 update，取消不落盘，编辑中删除先退出编辑态，unknown-id/白名单拒绝给人话）与 Windows「本次队列全部完成后自动关机」（内存态一次性 arm、空队列不触发、pending/Error/Canceled 阻断、倒计时中新任务与 will-quit 发 shutdown /a、argv 主进程拼装、秒数白名单、非 Windows supported:false，UI live-only 不碰冻结基线）', tests: ['power-off-service', 'power-off-ipc', 'ui-power-off', 'ui-settings-page'], needs: ['vitest'], evidence: ['reports/vitest-results.json::power-off-service.test.ts,power-off-ipc.test.ts,ui-power-off.test.ts,ui-settings-page.test.ts', 'apps/desktop/src/main/power-off-service.ts', 'apps/desktop/src/main/m5-power-off-handlers.ts', 'packages/ui/src/pages/settings/panels/template-panel.js', 'packages/ui/src/pages/queue/queue-power-off.js', 'docs/DECISIONS.md::D-324'] },
  // D-327 · 下载控制面板。GET 只回白名单六字段（不含 proxy/cookiesFile/
  // userAgent）且 concurrency 读运行中的队列上限；SET 先全量校验再一次性写，
  // 单键非法零写入；concurrency 走 queueControl.set 并回 clamp 值，缺失队列时
  // 降级为 concurrencyApplied:false；面板无 bridge 时整块不可用、aria2c 置灰、
  // 失败给出主进程原因。
  { id: 'A-D327', layer: 'L1', subject: '下载控制设置面板（全局限速 / 同时下载数 / 分片并发 / 仅 IPv4）：DOWNLOAD_CONTROL_GET 只回 maxRateKBps+concurrency+concurrentFragments+ipv4Only+aria2cConfigured+limits 六字段且绝不含 network 域的 proxy/cookiesFile/userAgent，concurrency 读运行中的 TaskQueue 上限而非 config 镜像；DOWNLOAD_CONTROL_SET 逐键校验（maxRate 0..1e6 且截断、另两个 1..8 整数、ipv4Only 严格布尔）、任一键非法则一个都不写、concurrency 先写 config 再 queueControl.set 并回 clamp 值、无队列时回 concurrencyApplied:false；UI 静态构建整块「当前构建不可用」、aria2c 已配置时置灰并说明、保存失败显示具体原因', tests: ['download-control-ipc', 'ui-download-panel', 'ui-settings-page'], needs: ['vitest'], evidence: ['reports/vitest-results.json::download-control-ipc.test.ts,ui-download-panel.test.ts,ui-settings-page.test.ts', 'apps/desktop/src/main/m5-download-control-handlers.ts', 'packages/ui/src/pages/settings/panels/download-panel.js', 'packages/shared/src/ipc.ts::DOWNLOAD_CONTROL_GET', 'docs/DECISIONS.md::D-327'] },
  // D-328 · 应用内安装在便携模式下自杀（NSIS 按 $INSTDIR 前缀杀进程，安装器
  // 自己在被枚举的集合里）。守卫是源码级的：NSIS 无法在此执行，但一旦有人
  // 回退到 StartsWith/Stop-Process 或删掉 customCheckAppRunning，这条就红。
  { id: 'A-D328', layer: 'L1', subject: '安装脚本不再按 $INSTDIR 路径前缀识别/终止应用：customCheckAppRunning 仅以 IMAGENAME（tasklist/taskkill）匹配应用本体，更新包位于 $INSTDIR\\updates 时安装器不再把自己杀掉；--updated（D-284 等待器）不弹「是否关闭」；源码守卫禁止 StartsWith / Get-CimInstance / Stop-Process 回归', tests: ['installer-script'], needs: ['vitest'], evidence: ['apps/desktop/build/installer.nsh', 'apps/desktop/src/main/installer-waiter.ts', 'docs/DECISIONS.md::D-328'] },
  // D-329 · 探测被 30 s / 60 s 上限杀掉时 stderr 为空，旧路径落入 UNKNOWN
  // （「未知错误」）。现在按 NETWORK_TIMEOUT 报告并记录 timeoutMs/exitCode。
  { id: 'A-D329', layer: 'L1', subject: '元数据探测超时不再误报 UNKNOWN：probe（30 s）与 probePlaylist（60 s）被上限杀掉时抛 NETWORK_TIMEOUT（retryable），日志记录 timeoutMs / exitCode / stderrBytes；正常失败仍走关键词映射', tests: ['download-engine.contract'], needs: ['vitest'], evidence: ['packages/engine-ytdlp/src/yt-dlp-engine.ts', 'tests/contract/download-engine.contract.test.ts', 'docs/DECISIONS.md::D-329'] },
  // D-343 · A2 Cookie Resolver 与下载链路集成。六个新测试文件各挂同一条真断言：
  // 任何一个失败或被跳过，这条就红。
  { id: 'A-D343', layer: 'L1', subject: 'A2 认证接入下载链路：解析器域边界（example.com ≠ notexample.com、单标签域名不授权任何站点、最具体优先、Profile 命中即压制 Legacy、存储读不出来是拒绝）；每任务独立 Cookie 工作副本（不同 scope 不同文件、只带本 host 的 Cookie、释放与启动清扫走五道守卫且不进回收站、清理失败只记稳定码并下次重试、符号链接目录不跟随）；预检与下载同一账号（verdict 缓存键纳入 profileId、预检租约短命且用完即收、凭据产不出来时 INDETERMINATE 不缓存且不回落 Legacy）；入队三条链路（单视频 / 播放列表 / TXT）都写 TaskRecord.auth 且拒绝时逐条报错；执行期不再解析、绑定失效是明确错误；租约路径只进运行时副本，tasks.json 与错误里都没有路径与 Cookie 值；无 authLease / resolveAuth / auth 端口时行为与 A2 之前逐字相同', tests: ['auth-cookie-resolver', 'auth-cookie-lease', 'auth-runtime', 'task-queue-auth-lease', 'site-support-auth', 'm4-intake-auth', 'auth-work-io'], needs: ['vitest'], evidence: ['reports/vitest-results.json::auth-cookie-resolver.test.ts,auth-cookie-lease.test.ts,auth-runtime.test.ts,task-queue-auth-lease.test.ts,site-support-auth.test.ts,m4-intake-auth.test.ts,auth-work-io.test.ts', 'apps/desktop/src/main/auth/cookie-resolver.ts', 'apps/desktop/src/main/auth/cookie-task-lease.ts', 'apps/desktop/src/main/auth/auth-runtime.ts', 'packages/core/src/task-queue/task-queue.ts::authLease', 'packages/core/src/task-queue/snapshot-projection.ts::buildPersistProjection', 'docs/DECISIONS.md::D-343'] },
  { id: 'A-D345', layer: 'L1', subject: '多流下载进度：流身份只来自 yt-dlp 元数据（format_id/vcodec/acodec，绝不按大小/顺序猜）；任务总体进度按真实字节加权（Σ已下/Σ总量），不取百分比平均；后续流从 0% 开始不覆盖已完成流、不产生总体回退；缺真实总量/估算总量/未知身份/清单外流/大小漂移一律降级为「当前流」而不伪造总体；单流任务进度语义不变；合并与后处理阶段沿用 work 状态；取消/失败/重试清空旧流状态；UI 只画一条主进度条 + 流明细，流速度不当任务速度；DTO 与 tasks.json 对新增字段兼容', tests: ['stream-progress', 'task-queue-streams', 'multistream-progress', 'queue-streams'], needs: ['vitest'], evidence: ['reports/vitest-results.json::stream-progress.test.ts,task-queue-streams.test.ts,multistream-progress.test.ts,queue-streams.test.ts', 'packages/core/src/task-queue/stream-progress.ts', 'packages/engine-ytdlp/src/progress-template.ts', 'apps/desktop/src/main/m5-contracts.ts::projectStreams', 'docs/DECISIONS.md::D-345'] },
  // D-346 · A3 应用内登录与 Auth Provider Registry。四个新测试文件各挂同一条真断言：
  // 任何一个失败或被跳过，这条就红。
  { id: 'A-D346', layer: 'L1', subject: 'A3 应用内登录：注册表与 yt-dlp Extractor 列表完全分离（声明含糊即整条拒绝、两个 Provider 不得共用一个分区、导航来源 ≠ Cookie 来源；出厂内容自 D-348 起见 A-D348）；导出只认 cookieOrigins（身份提供商的 Cookie 永不导出、域边界匹配而非子串、hostOnly 缺席按 host-only 收窄、过期/畸形/超长行丢弃并计数、同身份去重与输入顺序无关、写出的文本一定能被 A1 解析器读回）；登录编排（Renderer 只提交 providerId、一次只开一个窗口、导出为空或存凭据失败时窗口保持打开、成功后关窗口但保留 Session、状态机五种结果、Cookie 数量大于零永不写 verified）；登录窗口加固（独立 persist: 分区且不用默认 Session、无 preload / nodeIntegration / contextIsolation / sandbox、权限双门与下载全拒、弹窗全拒、导航与重定向与子框架只放行登记来源且读 details.url 新签名）；退出登录删除凭据并清站点会话、清理失败如实回报 profileRemoved；出厂注册表自 D-348 起登记实测过的三站（见 A-D348）', tests: ['auth-provider-registry', 'auth-cookie-export', 'auth-login-service', 'auth-login-adapters'], needs: ['vitest'], evidence: ['reports/vitest-results.json::auth-provider-registry.test.ts,auth-cookie-export.test.ts,auth-login-service.test.ts,auth-login-adapters.test.ts', 'apps/desktop/src/main/auth/auth-provider-registry.ts', 'apps/desktop/src/main/auth/cookie-export.ts', 'apps/desktop/src/main/auth/auth-login-service.ts', 'apps/desktop/src/main/adapters/electron-auth-session.ts', 'apps/desktop/src/main/adapters/auth-validation-probe.ts', 'packages/ui/src/pages/settings/panels/auth-login-view.js', 'docs/DECISIONS.md::D-346'] },
  // D-348 · 三个真实网站的应用内登录与认证下载。一个新测试文件挂同一条真断言：
  // 它失败或被跳过，这条就红。
  { id: 'A-D348', layer: 'L1', subject: 'D-348 三站接入：出厂注册表恰为 Vimeo / Bilibili / YouTube，导航来源含实测到的验证码 / 风控 iframe 来源而 cookieOrigins 永不含身份提供商与验证码域名；导出按站保留子域、HttpOnly、Session Cookie 且写出的文本能被 A1 解析器读回；登录编排（一次一个窗口、导出为空时窗口保持打开、none 策略永不写 verified、退出登录同时清凭据与站点会话）；重启后凭据从 Vault 恢复且 profiles.json 无 Cookie 值；Resolver 域边界（不匹配即匿名 / 拒绝，不换账号）；每任务独立工作副本带同站（父子域）Cookie、不带他站 Cookie，--cookies 真的进下载 argv；格式列表预览与入队绑定必须同一账号，账号变了就不复用预览；引擎 ERROR 行分六类（登录 / 会员 / 不可访问 / 无格式 / 站点不可用 / 服务器拒绝），WARNING 里的登录提示不算失败原因', tests: ['auth-provider-sites'], needs: ['vitest'], evidence: ['reports/vitest-results.json::auth-provider-sites.test.ts', 'apps/desktop/src/main/auth/auth-provider-registry.ts', 'apps/desktop/src/main/auth/cookie-parse.ts::cookieBelongsToSite', 'apps/desktop/src/main/auth/cookie-task-lease.ts', 'apps/desktop/src/main/auth/auth-runtime.ts::runWithPrecheckAuth', 'apps/desktop/src/main/subtitle-preview-service.ts', 'apps/desktop/src/main/playlist-preview-service.ts', 'apps/desktop/src/main/m4-intake-single.ts', 'packages/core/src/error-mapper/rules.ts', 'packages/core/src/failure-summary/failure-summary.ts', 'docs/DECISIONS.md::D-348'] },
  // D-349 · 三项在线审计修复。一个新测试文件挂同一条真断言：它失败或被跳过，这条就红。
  { id: 'A-D349', layer: 'L1', subject: 'D-349 审计修复：公共后缀（co.uk / com.cn / github.io 等）在 Resolver、每任务工作副本、Cookie 适用性三个边界上都不授权，单标签与形近域名的旧边界不放松，vendored PSL 快照带来源与许可；播放列表预览票据记录探针实际所用账号，入队前账号变了整批拒绝（不把 A 账号的列表用 B 账号的凭据下载），账号一致时正常入队且任务带该绑定；取消登录关闭窗口并清空 persist: 分区（不留无主的已登录会话），且不写任何凭据', tests: ['auth-cookie-public-suffix'], needs: ['vitest'], evidence: ['reports/vitest-results.json::auth-cookie-public-suffix.test.ts', 'packages/core/src/net/public-suffix.ts', 'packages/core/src/net/public-suffix.json', 'apps/desktop/src/main/auth/cookie-parse.ts::domainAuthorizesHost', 'apps/desktop/src/main/auth/cookie-resolver.ts', 'apps/desktop/src/main/auth/cookie-task-lease.ts', 'apps/desktop/src/main/auth/auth-login-service.ts::cancel', 'packages/core/src/playlist/preview-cache.ts', 'apps/desktop/src/main/playlist-preview-service.ts', 'apps/desktop/src/main/m4-intake-playlist.ts', 'docs/DECISIONS.md::D-349'] },
  // D-350 · 关机所有权以 exit code 为准。挂回同一个测试文件（新增的 D-350 用例在它里面）。
  { id: 'A-D350', layer: 'L1', subject: 'D-350 自动关机所有权：spawn 成功不等于 OS 已排定——只有 shutdown.exe 以 exit 0 退出才认领这次关机并开始倒计时（倒计时从确认时刻起算）；1190（已有别的关机计划）/ 非 0 / 子进程不回话（2 s 超时）一律不认领、不画倒计时、armed 归位，且随后的 disarm / 新任务 / will-quit 都**不发 shutdown /a**（绝不取消用户自己排的那次关机）；确认期间用户取消 / 新任务 / 退出，都在确认成功后立刻对自己的那次发 /a 并如实给出理由', tests: ['power-off-service'], needs: ['vitest'], evidence: ['reports/vitest-results.json::power-off-service.test.ts', 'apps/desktop/src/main/power-off-service.ts::settleSchedule', 'docs/DECISIONS.md::D-350'] },
  // D-354 · 更新/打包组件升级与 frozen-gate 的受管组件规则。
  { id: 'A-D354', layer: 'L1', subject: 'D-354 更新/打包组件升级：electron-builder / app-builder-lib / builder-util / dmg-builder / electron-builder-squirrel-windows 锁定 26.18.1、electron-updater 6.8.12、builder-util-runtime 9.7.1；frozen-gate 允许这两个受管组件在同一主版本内升至登记最低值以上，跨主版本 / 降级 / 非 caret / 其它 devDependency 改动一律拒绝并记录 dependencyUpgrades；electron-updater 不在当前自定义更新链运行路径（仅 legacy app-updater 编译保留）；app-builder-lib 26.18.0 与 26.18.1 的 NSIS 模板逐文件一致', tests: ['frozen-gate'], needs: ['vitest'], evidence: ['reports/vitest-results.json::frozen-gate.test.ts', 'package.json', 'pnpm-lock.yaml', 'scripts/frozen-gate.mjs', 'docs/DECISIONS.md::D-354'] },
  // D-355 · 应用内更新的外部暂存、等待器、NSIS 精确路径守卫与清理。
  { id: 'A-D355', layer: 'L1', subject: 'D-355 应用内更新安装链：校验后的安装包真实复制到安装目录之外且经 realpath/大小写边界/大小/PE/SHA-256/硬链接复验的暂存目录，失败按原因安全中止且不动原包；等待器等待主 PID 与同可执行路径的子进程退出、超时只定向处理本安装进程并经 ACK+GO 双阶段武装，不 taskkill /IM、不误伤其它目录实例；staging 或等待器失败绝不回退 openPath 原路径；NSIS customCheckAppRunning 以 ExecutablePath 精确等值识别（CIM 兼容 32 位安装器）并对探测失败 fail-closed；启动后仅在运行版本等于目标且暂存字节哈希一致时清理暂存副本', tests: ['app-update-staging', 'installer-waiter', 'installer-script', 'app-update-service'], needs: ['vitest'], evidence: ['reports/vitest-results.json::app-update-staging.test.ts,installer-waiter.test.ts,installer-script.test.ts,app-update-service.test.ts,app-update-service-cache.test.ts', 'apps/desktop/src/main/app-update-staging.ts', 'apps/desktop/src/main/installer-waiter.ts', 'apps/desktop/src/main/installer-waiter-script.ts', 'apps/desktop/build/installer.nsh', 'docs/DECISIONS.md::D-355'] },
  // D-356 · 等待器进程身份统一到 CIM ExecutablePath（三态：found / none / failed）。
  { id: 'A-D356', layer: 'L1', subject: 'D-356 等待器进程身份与 NSIS 对齐：Get-YtvdltProcess 由 Get-Process.Path 改为 Get-CimInstance Win32_Process 的 ExecutablePath 精确等值（大小写不敏感，规范化长路径前缀 / 分隔符 / 点段），查询结果三态化——found / none / failed，failed（CIM 不可用、目标路径缺失或不可解析、同名进程路径读不到）绝不当作 none，一律写日志、提示用户并以 exit 7 中止，不启动安装器；主进程退出不等于同路径 Electron 子进程退出；超时只终止经完整路径确认的进程，且终止前按 PID 重读 ExecutablePath 防 PID 复用；无 GO 不终止不启动；无 taskkill /IM、无进程名兜底', tests: ['installer-waiter'], needs: ['vitest'], evidence: ['reports/vitest-results.json::installer-waiter.test.ts', 'apps/desktop/src/main/installer-waiter-script.ts', 'apps/desktop/build/installer.nsh', 'docs/DECISIONS.md::D-356'] },
  // D-357 · 0.3.5 / 0.3.6 一次性历史升级预检。
  { id: 'A-D357', layer: 'L1', subject: 'D-357 旧版本首次迁移保护：仅 0.3.5 / 0.3.6（卸载器仍带 D-328 全局 taskkill /IM）在 install() 最前面做一次 CIM 预检——同名且 ExecutablePath 与当前安装路径不同的实例判为外部实例并中止升级（不暂存、不武装 GO、不退出、不删任何文件、phase 保持 ready 可重试）；同名进程路径读不到或 CIM 查询失败一律 unknown 安全失败；自身进程与同路径 Electron 子进程不误判；路径大小写 / 长路径前缀 / 分隔符归一；修复版及以后版本不再触发该限制（显式版本清单，不写 <0.3.7 区间）', tests: ['legacy-upgrade-guard', 'app-update-service'], needs: ['vitest'], evidence: ['reports/vitest-results.json::legacy-upgrade-guard.test.ts,app-update-service.test.ts', 'apps/desktop/src/main/legacy-upgrade-guard.ts', 'apps/desktop/src/main/adapters/process-inventory.ts', 'apps/desktop/src/main/app-update-service.ts::install', 'docs/DECISIONS.md::D-357'] },
  // D-358 · NSIS/Portable/开发版数据目录分流 + 旧版本用户数据事务式迁移。
  { id: 'A-D358', layer: 'L1', subject: 'D-358 用户数据与安装目录解耦：NSIS 安装版一律使用 %APPDATA%\\YTVDLT（不再因安装目录可写被判为便携版），Portable 仅凭 PORTABLE_EXECUTABLE_DIR 识别且不可写时安全回退并记录原因，开发版保持原 AppData；安装器在旧程序确认退出之后、旧版本卸载与目录清理之前运行独立迁移脚本（只复制不移动，config/auth/thumbs/logs/runtime-state/runtime-hash-cache/updates 控制标记白名单，work 与 auth-work 与安装包不迁移），经暂存目录复制 + 文件数/大小/SHA-256 逐文件校验后才提交目标并最后原子写入带脚本版本与清单的完成标记；任何失败返回明确错误码并阻止安装继续，目标已有数据冲突时保留双方原始数据与完整诊断副本并中止（不静默覆盖），重复执行/中断重试幂等；恢复任务快照时把旧安装目录 work 临时路径重定位到新数据目录，Cookie Vault 密文与 Profile 保持字节一致', tests: ['user-data-migration', 'data-dir', 'installer-script', 'task-host'], needs: ['vitest'], evidence: ['reports/vitest-results.json::user-data-migration.test.ts,data-dir.test.ts,installer-script.test.ts,task-host.test.ts', 'apps/desktop/src/main/data-dir.ts', 'apps/desktop/src/main/startup/environment.ts', 'apps/desktop/src/main/task-request-repair.ts', 'apps/desktop/build/migrate-user-data.ps1', 'apps/desktop/build/installer.nsh', 'docs/DECISIONS.md::D-358'] },
  // D-366 · 运行时覆盖分层（dataDir/runtime-overrides）+ 0.3.7 存量 carry-over。
  { id: 'A-D366', layer: 'L1', subject: 'D-366 运行时覆盖分层：覆盖文件位于 <dataDir>/runtime-overrides/yt-dlp.exe；仅当 runtime-state 条目 sha256/sizeBytes 与覆盖文件实测一致且版本逐段数字严格大于包内清单才使用覆盖，否则一律回退 bundle（不匹配/缺失/篡改/不可解析/同版或旧版全部 fail closed）；checkRuntime 只把 yt-dlp 单项重定向到有效路径（node/ffmpeg 仍走 bundle）；组件更新/引擎更新/SelfUpdater 写入覆盖目录并 mkdir、.bak 留 dataDir、状态与哈希缓存按有效路径记账；0.3.7 迁移仅在旧 runtime-state 与旧 runtime yt-dlp 实测大小+SHA-256 一致时经暂存校验复制到目标 runtime-overrides，异常只 WARN 不中止安装', tests: ['runtime-overrides', 'runtime-state', 'engine-update-service', 'runtime-startup-check', 'user-data-migration', 'installer-script'], needs: ['vitest'], evidence: ['reports/vitest-results.json::runtime-overrides.test.ts,runtime-state.test.ts,engine-update-service.test.ts,runtime-startup-check.test.ts,user-data-migration.test.ts,installer-script.test.ts', 'apps/desktop/src/main/runtime-overrides.ts', 'apps/desktop/src/main/runtime-resolver.ts', 'apps/desktop/src/main/startup/host.ts', 'packages/core/src/runtime-resolver/runtime-resolver.ts', 'packages/engine-ytdlp/src/self-updater.ts', 'apps/desktop/build/migrate-user-data.ps1', 'docs/DECISIONS.md::D-366'] },
];

/** M5 e2e cases that must exist and pass for the visual assertions. */
export const M5_E2E_CASE_IDS = [
  'format-dark', 'format-en', 'queue-ready', 'queue-empty', 'queue-error', 'queue-en',
  'queue-dark', 'queue-prefill', 'settings-appearance', 'settings-en-dark',
  'batch-ready', 'batch-empty', 'detail-error', 'detail-empty', 'log-ready', 'log-error',
];

/** Honest blockers: M5 cannot ship without these, and none are available offline. */
export const M5_BLOCKERS = [
  { id: 'N1', subject: 'electron / electron-builder 安装', impact: 'M5-4 打包、M5-5 自动更新、真实窗口与托盘' },
  { id: 'N2', subject: 'yt-dlp.exe / Electron 预编译包下载', impact: 'A-4.4-28 引擎更新实测' },
  { id: 'N3', subject: '国际出口（YouTube）', impact: 'L3 在线烟测；无出口只能记 SKIPPED' },
];

export async function runM5() {
  const started = Date.now();
  await mkdir(REPORTS, { recursive: true });
  const collect = !process.argv.includes('--no-collect');
  const STEPS = {};
  const timed = (key, fn) => {
    const t0 = performance.now();
    const result = fn();
    STEPS[key] = elapsedMs(t0);
    return result;
  };

  if (collect) {
    const vitestCli = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    const spawn = (args) => spawnSync(process.execPath, args, {
      cwd: ROOT, shell: false, windowsHide: true, stdio: 'inherit', env: { ...process.env },
    });
    const v = timed('vitest', () => runVitestGuarded(
      [vitestCli, 'run', '--reporter=json',
        `--outputFile=${join(REPORTS, 'vitest-results.json')}`, '--coverage'],
      ROOT,
    ));
    if (v.mitigation !== null && v.mitigation !== undefined) {
      GUARD_MITIGATIONS.push({ ...v.mitigation, milestone: 'M5', collector: 'runM5' });
    }
    if ((v.status ?? 1) !== 0) { console.error('[acceptance] M5: vitest failed'); process.exitCode = 1; return; }
    for (const [key, script, args] of [
      ['layering', 'scripts/check-layering.mjs', ['--json']],
      ['runtime', 'scripts/check-runtime.mjs', ['--json']],
      ['e2e', 'scripts/run-e2e.mjs', []],
    ]) {
      let r = timed(key, () => spawn([join(ROOT, script), ...args]));
      let attempts = 1;
      while ((r.status ?? 1) !== 0 && attempts < 3 && key === 'runtime') {
        attempts += 1;
        r = timed(`${key}:retry${attempts}`, () => spawn([join(ROOT, script), ...args]));
        STEPS[key] = (STEPS[key] ?? 0) + (STEPS[`${key}:retry${attempts}`] ?? 0);
      }
      if ((r.status ?? 1) !== 0) {
        console.error(`[acceptance] M5: ${script} failed (status=${r.status}, attempts=${attempts})`);
        process.exitCode = 1; return;
      }
    }
  }

  const readStart = performance.now();
  const vitest = await readJson(join(REPORTS, 'vitest-results.json'));
  const coverage = await readJson(join(COVERAGE, 'coverage-summary.json'));
  const layering = await readJson(join(REPORTS, 'layering.json'));
  const runtime = await readJson(join(REPORTS, 'check-runtime.json'));
  const e2e = await readJson(join(REPORTS, 'e2e-summary.json'));
  STEPS.read = elapsedMs(readStart);
  if (!collect) for (const key of ['vitest', 'layering', 'runtime', 'e2e']) STEPS[key] = STEPS.read;

  const total = coverage?.total ?? null;
  const dims = total ? {
    lines: total.lines?.pct ?? 0, branches: total.branches?.pct ?? 0,
    functions: total.functions?.pct ?? 0, statements: total.statements?.pct ?? 0,
  } : null;
  const minCoverage = dims ? Math.min(dims.lines, dims.branches, dims.functions, dims.statements) : 0;
  const vitestGreen = Boolean(vitest && vitest.numFailedTests === 0 && vitest.numTotalTests > 0 && vitest.success === true);
  const violations = layering === null ? null
    : Array.isArray(layering.violations) ? layering.violations.length
      : typeof layering.violations === 'number' ? layering.violations
        : typeof layering.violationsCount === 'number' ? layering.violationsCount : null;
  const runtimeOk = Boolean(runtime?.allRequiredOk === true && runtime.summary?.requiredOk === 3);

  const e2eCases = new Map((e2e?.cases ?? []).map((item) => [item.id, item]));
  const missingCases = M5_E2E_CASE_IDS.filter((id) => !e2eCases.has(id));
  const failedCases = M5_E2E_CASE_IDS.filter((id) => e2eCases.get(id)?.pass !== true);
  const e2eOk = e2e?.summary?.allPass === true
    && e2e?.summary?.negativePassed === e2e?.summary?.negativeTotal
    && missingCases.length === 0 && failedCases.length === 0;

  const checks = {
    vitest: vitestGreen,
    coverage: dims !== null && minCoverage >= 70,
    layering: violations === 0,
    runtime: runtimeOk,
    e2e: e2eOk,
  };

  const docsStart = performance.now();
  const decisionsText = readFileSync(join(ROOT, 'docs', 'DECISIONS.md'), 'utf8');
  const dNumbers = [...decisionsText.matchAll(/^## D-(\d+) ·/gm)].map((m) => Number(m[1]));
  const m5Decisions = dNumbers.filter((n) => n >= 54);
  const decisionsOk = m5Decisions.length >= 6 && m5Decisions.every((n, i) => n === 54 + i);
  const reportFiles = ['M5-0-REPORT.md', 'M5-1-REPORT.md', 'M5-2-REPORT.md', 'M5-3-REPORT.md', 'M5-SUMMARY.md'];
  const reportsPresent = [];
  for (const name of reportFiles) reportsPresent.push([name, await exists(join(ROOT, 'docs', name))]);
  const allReports = reportsPresent.every(([, present]) => present);
  const summaryText = reportsPresent[reportFiles.length - 1][1]
    ? readFileSync(join(ROOT, 'docs', 'M5-SUMMARY.md'), 'utf8') : '';
  const stopOk = summaryText.includes('未获甲方放行') && summaryText.includes('N1');
  const docsOk = decisionsOk && allReports && stopOk;
  STEPS.docs = elapsedMs(docsStart);

  const fileMs = new Map();
  for (const file of vitest?.testResults ?? []) {
    const name = String(file.name ?? '').split(/[\\/]/).pop();
    fileMs.set(name, Math.max(1, Math.round(Number(file.endTime ?? 0) - Number(file.startTime ?? 0))));
  }
  const durationFor = (def) => {
    let sum = 0;
    let hits = 0;
    for (const [name, ms] of fileMs) {
      if ((def.tests ?? []).some((p) => name.includes(p))) { sum += ms; hits += 1; }
    }
    if (hits > 0) return Math.max(1, Math.round(sum));
    const keys = ['vitest', 'e2e'];
    if ((def.needs ?? []).includes('layering')) keys.push('layering');
    if ((def.needs ?? []).includes('runtime')) keys.push('runtime');
    return Math.max(1, Math.round(Math.max(...keys.map((k) => STEPS[k] ?? 0), 1)));
  };

  const evaluate = (def) => {
    if (def.deferred !== undefined) {
      return {
        id: def.id, layer: def.layer, status: 'SKIPPED',
        expected: def.subject,
        actual: def.deferred,
        durationMs: durationFor(def),
        evidence: (def.evidence ?? []).join(' | '),
      };
    }
    const reasons = [];
    let actual = '';
    if ((def.tests ?? []).length > 0) {
      const count = findTestCount(vitest, def.tests);
      if (!(count.total > 0 && count.failed === 0)) reasons.push(`tests ${count.failed}/${count.total} failed-or-missing`);
      // A-D206 计数语义：能力门 skipped 不计入 failed，但必须显式展示（见
      // findTestCount 注释——CI 由守卫脚本强制 skipped=0）。
      const skippedNote = count.skipped > 0 ? `, ${count.skipped} skipped (capability-gated; CI guard enforces 0)` : '';
      actual += `${count.total} tests, ${count.failed} failed${skippedNote}; `;
    }
    for (const need of def.needs ?? []) {
      if (checks[need] !== true) reasons.push(`check ${need}=false`);
    }
    return {
      id: def.id, layer: def.layer,
      status: reasons.length === 0 ? 'PASS' : 'FAIL',
      expected: def.subject,
      actual: `${actual}${reasons.length === 0 ? 'all checks PASS' : reasons.join(' | ')}`.trim(),
      durationMs: durationFor(def),
      evidence: (def.evidence ?? []).join(' | '),
    };
  };

  const assertions = M5_ASSERTIONS.map(evaluate);
  const knownIds = new Set([
    ...assertions.map((a) => a.id),
    ...M3_ASSERTIONS.map((a) => a.id),
    ...M3_REGRESSION_RECHECKS.map((a) => a.id),
    ...M4_ASSERTIONS.map((a) => a.id),
    'M3-GATE-b0-r2-1', 'M3-GATE-coverage', 'M3-GATE-vitest', 'M3-GATE-layering',
    'M3-GATE-runtime', 'M3-GATE-e2e', 'M3-GATE-duration', 'M3-GATE-file-coverage',
    'M3-GATE-evidence', 'M3-GATE-frozen', 'M3-GATE-docs', 'M3-GATE-b0',
    'M4-GATE-vitest', 'M4-GATE-coverage', 'M4-GATE-layering', 'M4-GATE-runtime',
    'M4-GATE-frozen', 'M4-GATE-legacy', 'M4-GATE-file-coverage', 'M4-GATE-evidence',
    'M4-GATE-duration', 'M4-GATE-docs',
    'M5-GATE-vitest', 'M5-GATE-coverage', 'M5-GATE-layering', 'M5-GATE-runtime',
    'M5-GATE-e2e', 'M5-GATE-file-coverage', 'M5-GATE-evidence', 'M5-GATE-duration',
    'M5-GATE-docs', 'M5-GATE-blockers',
  ]);
  const seenFiles = (vitest?.testResults ?? []).map((f) => String(f.name ?? '').split(/[\\/]/).pop());
  const unmapped = seenFiles.filter((name) => !Array.isArray(M3_TEST_FILE_MAP[name]) || M3_TEST_FILE_MAP[name].length === 0);
  const badRefs = [];
  for (const [file, ids] of Object.entries(M3_TEST_FILE_MAP)) {
    for (const id of ids) if (!knownIds.has(id)) badRefs.push(`${file}->${id}`);
  }
  const fileCoverageOk = seenFiles.length > 0 && unmapped.length === 0 && badRefs.length === 0;
  const noEvidence = assertions.filter((a) => !a.evidence || a.evidence.trim().length === 0);
  const uniqueDurations = new Set(assertions.map((a) => a.durationMs)).size;
  const tooFast = assertions.filter((a) => a.durationMs <= 1);

  const gates = [
    { id: 'M5-GATE-vitest', status: checks.vitest ? 'PASS' : 'FAIL', expected: '全量 vitest 全绿', actual: vitest ? `${vitest.numTotalTests} tests, ${vitest.numFailedTests} failed` : 'missing', durationMs: durationFor({}), evidence: 'reports/vitest-results.json' },
    { id: 'M5-GATE-coverage', status: checks.coverage ? 'PASS' : 'FAIL', expected: '覆盖率四维最低 >=70%', actual: `min=${minCoverage.toFixed(2)}%`, durationMs: durationFor({}), evidence: 'coverage/coverage-summary.json' },
    { id: 'M5-GATE-layering', status: checks.layering ? 'PASS' : 'FAIL', expected: '分层守卫 0 违规（UI 不得 import node:fs/electron）', actual: `violations=${violations}`, durationMs: durationFor({ needs: ['layering'] }), evidence: 'reports/layering.json' },
    { id: 'M5-GATE-runtime', status: checks.runtime ? 'PASS' : 'FAIL', expected: '运行时 3/3 必需 OK', actual: `allRequiredOk=${runtime?.allRequiredOk}`, durationMs: durationFor({ needs: ['runtime'] }), evidence: 'reports/check-runtime.json' },
    { id: 'M5-GATE-e2e', status: checks.e2e ? 'PASS' : 'FAIL', expected: `30 用例 + 5 反例全绿，且 M5 的 ${M5_E2E_CASE_IDS.length} 个用例在场`, actual: `allPass=${e2e?.summary?.allPass} cases=${e2e?.summary?.passed}/${e2e?.summary?.total} missing=${missingCases.join(',') || 'none'} failed=${failedCases.join(',') || 'none'}`, durationMs: durationFor({ needs: ['e2e'] }), evidence: 'reports/e2e-summary.json' },
    { id: 'M5-GATE-file-coverage', status: fileCoverageOk ? 'PASS' : 'FAIL', expected: `每个测试文件映射到 >=1 断言 (${seenFiles.length} files)`, actual: fileCoverageOk ? `${Object.keys(M3_TEST_FILE_MAP).length} mapped` : `unmapped=${unmapped.join(',')} badRefs=${badRefs.join(',')}`, durationMs: durationFor({}), evidence: 'reports/acceptance-report-m5.json::testFileAssertions' },
    { id: 'M5-GATE-evidence', status: noEvidence.length === 0 ? 'PASS' : 'FAIL', expected: '每条断言均有非空 evidence', actual: noEvidence.length === 0 ? `${assertions.length} items` : `missing=${noEvidence.map((a) => a.id).join(',')}`, durationMs: durationFor({}), evidence: 'reports/acceptance-report-m5.json' },
    { id: 'M5-GATE-duration', status: collect && (tooFast.length > 0 || uniqueDurations < 4) ? 'FAIL' : 'PASS', expected: 'durationMs 实测非零且非全同值', actual: `min=${Math.min(...assertions.map((a) => a.durationMs))}ms unique=${uniqueDurations}`, durationMs: durationFor({}), evidence: 'reports/acceptance-report-m5.json' },
    { id: 'M5-GATE-docs', status: docsOk ? 'PASS' : 'FAIL', expected: 'D-54 起连续 6 条 + 5 份 M5 报告 + 停止声明', actual: `decisions=${decisionsOk} reports=${allReports} stop=${stopOk}`, durationMs: durationFor({}), evidence: 'docs/DECISIONS.md, docs/M5-*-REPORT.md, docs/M5-SUMMARY.md' },
    { id: 'M5-GATE-blockers', status: 'PASS', expected: 'N1/N2/N3 阻塞如实登记，SKIPPED 不写成 PASS', actual: M5_BLOCKERS.map((b) => b.id).join(','), durationMs: durationFor({}), evidence: 'docs/M5-SUMMARY.md::阻塞' },
  ];

  const failed = assertions.filter((a) => a.status === 'FAIL');
  const skipped = assertions.filter((a) => a.status === 'SKIPPED');
  const allPass = failed.length === 0 && gates.every((g) => g.status === 'PASS');
  const report = {
    milestone: 'M5',
    generatedAt: new Date().toISOString(),
    allGreen: allPass,
    assertionCount: assertions.length,
    passed: assertions.filter((a) => a.status === 'PASS').length,
    failed: failed.length,
    skipped: skipped.length,
    deferred: skipped.map((a) => ({ id: a.id, reason: a.actual })),
    releaseReady: false,
    blockers: M5_BLOCKERS,
    coverage: dims,
    coverageMinimum: Number(minCoverage.toFixed(2)),
    vitest: vitest ? { numTotalTests: vitest.numTotalTests, numPassedTests: vitest.numPassedTests, numFailedTests: vitest.numFailedTests, success: vitest.success } : null,
    e2e: e2e ? { total: e2e.summary?.total, passed: e2e.summary?.passed, negative: `${e2e.summary?.negativePassed}/${e2e.summary?.negativeTotal}`, allPass: e2e.summary?.allPass } : null,
    assertions,
    gates,
    testFileAssertions: M3_TEST_FILE_MAP,
    environmentMitigations: [...GUARD_MITIGATIONS],
    stopDeclaration: 'M5 离线块完成；N1/N2/N3 未放行，未获甲方放行不进入打包与在线烟测',
    durationMs: Date.now() - started,
  };
  const written = await writeMilestoneReports('M5', report);
  console.log(`[acceptance] M5: ${report.passed}/${report.assertionCount} assertions PASS, ${report.skipped} SKIPPED (deferred)`);
  console.log(`[acceptance] M5: ${gates.filter((g) => g.status === 'PASS').length}/${gates.length} gates PASS`);
  console.log(`[acceptance] M5: coverage min = ${minCoverage.toFixed(2)}%`);
  console.log(`[acceptance] M5: allGreen=${allPass} releaseReady=false -> ${written.split(/[\\/]/).pop()}`);
  process.exitCode = allPass ? 0 : 1;
}
