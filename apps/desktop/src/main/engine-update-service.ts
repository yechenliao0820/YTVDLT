/**
 * engine-update-service.ts — yt-dlp 引擎的「检查 → 提示 → 一键下载 → 取消」（D-321）。
 *
 * 为什么单独一层：D-94 的 `ComponentUpdater` 把「查版本 + 下载 + 换件」塞在同一个
 * 阻塞调用里——设置页点「立即更新」后只有一句「更新中」，没有进度、没有取消，
 * 用户唯一的出路是退出应用。而引擎恰恰是最不能停的组件（它一坏，所有下载都失败）。
 *
 * 这一层只做**编排**，不重写已验证的换件逻辑：
 *   - 版本查询复用 `ComponentUpdater.check()`（GitHub `/releases/latest`）；
 *   - 二进制用 `downloadToFile` 流式落盘（可取消、带进度、校验 SHA-256）；
 *   - 换件、暂停队列、等空闲、`.bak`、回滚、换后复验，全部交给 `SelfUpdater`
 *     （D-62/D-171/P3-1 的语义一字不改）；
 *   - 成功后写 `runtime-state.json`（D-319），让下一次启动自检认这次合法更新。
 *
 * 取消是可重入的：取消只把状态退回 `available`，随时可以再点一次下载；不做
 * 断点续传（yt-dlp 每周发版，续传的字节很快作废），但**不留下半截文件**。
 */
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type {
  ComponentVersionCheck, CorePorts, EngineUpdateActionResult, EngineUpdateState, QueueIntakeGate,
} from '@ytvdlt/shared';
import type { ILogger } from '@ytvdlt/core';
import { SelfUpdater, parseChecksums } from '@ytvdlt/engine-ytdlp';
import { downloadToFile, type DownloadRequest, type DownloadResult } from './adapters/http-download.js';
import { isStrictlyNewerVersion, parseNumericVersion } from './runtime-overrides.js';
import { isPortableRuntime, nodeRuntimeStateIo, recordRuntimeState } from './runtime-state.js';

/** Same shape `SelfUpdater` needs; kept structural so tests need no core ports. */
export type EngineIntakeGateLike = QueueIntakeGate;

export interface EngineUpdateDeps {
  readonly ports: CorePorts;
  readonly logger: ILogger;
  /** Effective engine path used for probes / checks (bundle or verified override). */
  readonly enginePath: string;
  /**
   * D-367: re-resolvable effective engine path. Wins over `enginePath` for the
   * SelfUpdater's installed-version / up-to-date probes, so a second update in
   * the same session sees the override the first one installed.
   */
  readonly enginePathProvider?: () => string;
  /**
   * D-367: called after a verified swap + bookkeeping, so the host can
   * re-resolve the effective engine in the running session. Optional; a
   * throwing hook is logged and never turns a verified update into a failure.
   */
  readonly onUpdated?: () => Promise<void> | void;
  /**
   * D-366: where the verified replacement (and its `.bak`) is written. Defaults
   * to `enginePath`; production passes `<dataDir>/runtime-overrides/yt-dlp.exe`.
   */
  readonly targetPath?: string;
  /** `<dataDir>/runtime-state.json` — D-319 的有效运行时状态。 */
  readonly statePath: string;
  /** `<dataDir>/runtime-hash-cache.json` — 换件后同步缓存，省掉下次 279 MB 重算。 */
  readonly cachePath: string;
  /** `<feed>/SHA2-256SUMS` 的取数器（policy 由装配层决定）。 */
  readonly fetchChecksums: () => Promise<string>;
  /** `<feed>/yt-dlp.exe` 的绝对 URL。 */
  readonly binaryUrl: string;
  /** `ComponentUpdater.check()` 的 yt-dlp 那一项。 */
  readonly checkLatest: () => Promise<ComponentVersionCheck>;
  /** 上次自动检查发现、并已写进 config 的版本（重启后仍能提示）。 */
  readonly readPersistedLatest: () => string;
  readonly persistLatest: (version: string) => Promise<void>;
  readonly intakeGate: EngineIntakeGateLike | null;
  /**
   * D-333: 便携版把随包运行时放在会被清空的临时解包目录里，就地换件的结果留不到
   * 下一次启动。缺省由 `isPortableRuntime()` 判定；测试显式传入。
   */
  readonly portable?: boolean;
  /** Test seams; production uses the shipped streaming adapter. */
  readonly download?: (request: DownloadRequest) => Promise<DownloadResult>;
  readonly hostPolicy?: (url: string) => boolean;
  readonly openResponse?: DownloadRequest['openResponse'];
  /**
   * Test seam for the staging file + post-swap stat. Production leaves this
   * unset and uses `node:fs`; tests bridge it to their in-memory filesystem so
   * the whole flow stays offline.
   */
  readonly fileIo?: EngineFileIo;
}

export interface EngineFileIo {
  readFile(path: string): Promise<Uint8Array>;
  stat(path: string): Promise<{ size: number; mtimeMs: number }>;
  remove(path: string): Promise<void>;
  /** D-366: create the override directory before the first swap (optional test seam). */
  mkdir?(dir: string): Promise<void>;
}

const nodeEngineFileIo: EngineFileIo = {
  readFile: (path: string) => fs.readFile(path),
  async stat(path: string): Promise<{ size: number; mtimeMs: number }> {
    const info = await fs.stat(path);
    return { size: info.size, mtimeMs: info.mtimeMs };
  },
  remove: (path: string) => fs.rm(path, { force: true }),
  mkdir: (dir: string) => fs.mkdir(dir, { recursive: true }).then(() => undefined),
};

const MAX_ENGINE_BYTES = 96 * 1024 * 1024;
const IDLE_TIMEOUT_MS = 45_000;
/** D-171 parity: wait for running downloads before touching the binary. */
const QUEUE_IDLE_TIMEOUT_MS = 60_000;
/** D-333: 便携版如实说明为什么没有「立即更新」，而不是报「已是最新」。 */
export const PORTABLE_ENGINE_UPDATE_MESSAGE =
  '便携版从临时目录运行，应用内更新引擎的结果无法保留到下次启动；请改用安装版以获得引擎更新';

function emptyState(installedVersion: string): EngineUpdateState {
  return {
    phase: 'idle',
    installedVersion,
    latestVersion: null,
    updateAvailable: false,
    downloadedBytes: 0,
    totalBytes: null,
    message: '',
    checkedAt: null,
    canCancel: false,
  };
}

/** D-333: 同一个表面，但明确「这个构建不能就地换引擎」。 */
function unsupportedState(installedVersion: string): EngineUpdateState {
  return { ...emptyState(installedVersion), message: PORTABLE_ENGINE_UPDATE_MESSAGE, supported: false };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class EngineUpdateService {
  private readonly deps: EngineUpdateDeps;
  private readonly portable: boolean;
  private state: EngineUpdateState;
  private controller: AbortController | null = null;
  private pending: Promise<EngineUpdateActionResult> | null = null;
  private checking = false;

  constructor(deps: EngineUpdateDeps & { readonly installedVersion: string }) {
    this.deps = deps;
    this.portable = deps.portable ?? isPortableRuntime();
    this.state = this.portable
      ? unsupportedState(deps.installedVersion)
      : emptyState(deps.installedVersion);
    if (this.portable) return;
    // D-321: the start-up auto-check persists what it found, so a user who
    // never opens Settings still sees 「发现新版本 x」 the next time they do.
    const persisted = deps.readPersistedLatest();
    // D-375 (audit P2-1): a persisted hint written by an earlier in-app engine
    // swap survives the app upgrade that bundles a newer engine. Inequality
    // alone would then offer the older override as "发现新版本" and trigger a
    // pointless ~24 MB download. Only a strictly newer hint seeds `available`;
    // an unknown installed version keeps the legacy hint behaviour.
    const newer = persisted !== '' && persisted !== deps.installedVersion
      && (deps.installedVersion === '' || isStrictlyNewerVersion(persisted, deps.installedVersion));
    if (newer) {
      this.state = {
        ...this.state,
        phase: 'available',
        latestVersion: persisted,
        updateAvailable: true,
        message: `发现新版本 ${persisted}，可以一键下载`,
      };
    }
  }

  /** Pure read — the settings page polls this on the same tick as the app updater. */
  stateOf(): EngineUpdateState {
    return { ...this.state };
  }

  /** Called once at start-up with the version the runtime check probed. */
  setInstalledVersion(version: string): void {
    if (version === '' || version === this.state.installedVersion) return;
    this.state = { ...this.state, installedVersion: version };
  }

  async check(): Promise<EngineUpdateActionResult> {
    if (this.portable) return this.result(false, 'check', this.state.message);
    if (this.checking
      || this.state.phase === 'downloading'
      // D-334: 换件进行中同样不能让检查插进来——它会覆写 state，面板短暂显示与事实不符。
      || this.state.phase === 'installing') {
      return this.result(false, 'check', '已有更新任务在进行');
    }
    this.checking = true;
    this.state = { ...this.state, phase: 'checking', message: '', canCancel: false };
    // D-369 (P4-1): a download may start while `checkLatest()` (or
    // `persistLatest()`) is in flight — e.g. the panel was already `available`
    // from the persisted hint. Once a download owns `state`, this check must
    // never overwrite its downloading/installing/done phase with a stale answer.
    const superseded = (): boolean => this.pending !== null || this.state.phase !== 'checking';
    try {
      const item = await this.deps.checkLatest();
      if (superseded()) {
        await this.deps.logger.info('engine-update', 'check result superseded by an engine update task', {
          phase: this.state.phase,
        });
        return this.result(true, 'check', this.state.message);
      }
      if (item.error !== null) {
        this.state = {
          ...this.state, phase: 'error', canCancel: false,
          message: `检查失败：${item.error}`,
        };
        return this.result(false, 'check', this.state.message);
      }
      const latest = item.latestVersion ?? '';
      if (latest !== '') await this.deps.persistLatest(latest);
      // D-369: `persistLatest` is async too; re-check before touching `state`.
      if (superseded()) {
        await this.deps.logger.info('engine-update', 'check result superseded by an engine update task', {
          phase: this.state.phase,
        });
        return this.result(true, 'check', this.state.message);
      }
      this.state = {
        ...this.state,
        phase: item.updateAvailable ? 'available' : 'done',
        installedVersion: item.installedVersion || this.state.installedVersion,
        latestVersion: latest === '' ? null : latest,
        updateAvailable: item.updateAvailable,
        checkedAt: new Date().toISOString(),
        downloadedBytes: 0,
        totalBytes: null,
        canCancel: false,
        message: item.updateAvailable
          ? `发现新版本 ${latest}，可以一键下载`
          : '已是最新版本',
      };
      await this.deps.logger.info('engine-update', 'check finished', {
        installed: this.state.installedVersion, latest, updateAvailable: item.updateAvailable,
      });
      return this.result(true, 'check', this.state.message);
    } catch (error) {
      if (superseded()) {
        await this.deps.logger.info('engine-update', 'check failure superseded by an engine update task', {
          phase: this.state.phase, detail: messageOf(error),
        });
        return this.result(false, 'check', messageOf(error));
      }
      this.state = { ...this.state, phase: 'error', canCancel: false, message: `检查失败：${messageOf(error)}` };
      return this.result(false, 'check', this.state.message);
    } finally {
      // D-378: `checking` spans the WHOLE check — including the async
      // `persistLatest` and the state write — so a second check() cannot slip
      // in while the first one is still persisting, or the two answers race.
      this.checking = false;
    }
  }

  /**
   * One-click download. Returns only when the transfer + swap finished, failed
   * or was cancelled — the renderer polls `stateOf()` for progress meanwhile.
   */
  async download(): Promise<EngineUpdateActionResult> {
    if (this.portable) return this.result(false, 'download', this.state.message);
    if (this.state.phase === 'downloading') {
      return this.result(false, 'download', '正在下载');
    }
    if (!this.state.updateAvailable) {
      return this.result(false, 'download', '当前没有可下载的更新');
    }
    if (this.pending !== null) return this.pending;
    this.pending = this.runDownload();
    try {
      return await this.pending;
    } finally {
      this.pending = null;
    }
  }

  /** Abort the transfer; the binary on disk is never touched before verify. */
  async cancel(): Promise<EngineUpdateActionResult> {
    if (this.portable) return this.result(false, 'cancel-download', this.state.message);
    // D-334: 换件已经开始，SelfUpdater 不消费 abort 信号——此时「取消」只能谎报成功。
    if (this.state.phase === 'installing') {
      return this.result(false, 'cancel-download', '正在替换引擎，无法取消');
    }
    const pending = this.pending;
    if (this.controller === null || pending === null) {
      return this.result(false, 'cancel-download', '当前没有正在下载的更新');
    }
    this.controller.abort();
    await pending.catch(() => undefined);
    return this.result(true, 'cancel-download', this.state.message);
  }

  private async runDownload(): Promise<EngineUpdateActionResult> {
    const { deps } = this;
    // D-367: probes / up-to-date checks must run against the CURRENT effective
    // engine, not the path captured at start-up.
    const enginePath = deps.enginePathProvider?.() ?? deps.enginePath;
    const targetPath = deps.targetPath ?? enginePath;
    const controller = new AbortController();
    this.controller = controller;
    const stagingPath = `${targetPath}.download`;
    this.state = {
      ...this.state, phase: 'downloading', downloadedBytes: 0, totalBytes: null,
      message: '正在下载引擎…', canCancel: true,
    };
    try {
      // D-366: the override directory may not exist yet — create it first.
      await (deps.fileIo ?? nodeEngineFileIo).mkdir?.(dirname(targetPath));
      // 1) Checksums first: an update without a verifiable expectation must not
      //    even start (the binary is executable content).
      const sums = await deps.fetchChecksums();
      const entry = parseChecksums(sums, 'yt-dlp.exe');
      if (entry === null) {
        return this.fail('下载源没有提供 yt-dlp.exe 的 SHA-256，已放弃更新（现有引擎未改动）');
      }
      controller.signal.throwIfAborted();

      // 2) Stream to a staging file with progress + cancel.
      const down = deps.download ?? downloadToFile;
      const file = await down({
        url: deps.binaryUrl,
        targetPath: stagingPath,
        maxBytes: MAX_ENGINE_BYTES,
        idleTimeoutMs: IDLE_TIMEOUT_MS,
        signal: controller.signal,
        ...(deps.hostPolicy === undefined ? {} : { hostPolicy: deps.hostPolicy }),
        ...(deps.openResponse === undefined ? {} : { openResponse: deps.openResponse }),
        onProgress: (progress) => {
          this.state = {
            ...this.state,
            downloadedBytes: progress.downloadedBytes,
            totalBytes: progress.totalBytes,
          };
        },
      });
      if (file.sha256.toLowerCase() !== entry.sha256.toLowerCase()) {
        await this.discard(stagingPath);
        return this.fail('校验失败：下载内容与 SHA2-256SUMS 不一致（现有引擎未改动）');
      }
      this.state = { ...this.state, phase: 'installing', canCancel: false, message: '校验通过，正在替换引擎…' };

      // 3) Swap through SelfUpdater: pause intake → wait idle → .bak → rename →
      //    post-swap hash → rollback on any failure. Unchanged D-62/D-171/P3-1.
      const bytes = await (deps.fileIo ?? nodeEngineFileIo).readFile(stagingPath);
      // D-369: only a version observed by a check in THIS session can stand in
      // for a failed post-swap `--version` probe. A persisted hint from an older
      // session may be older than the bytes just downloaded, so it is not used.
      const checkedLatest = this.state.checkedAt === null ? null : this.state.latestVersion;
      const expectedVersion = checkedLatest !== null && parseNumericVersion(checkedLatest) !== null
        ? checkedLatest
        : undefined;
      const updater = new SelfUpdater({
        ports: deps.ports,
        logger: deps.logger,
        source: {
          kind: 'official-release',
          fetchChecksums: async () => sums,
          fetchEngineBinary: async () => new Uint8Array(bytes),
        },
        intakeGate: deps.intakeGate,
        enginePath,
        targetPath,
        channel: 'stable',
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      });
      const result = await updater.update();
      await this.discard(stagingPath);

      if (!result.changed) {
        this.state = {
          ...this.state, phase: result.reason === 'up-to-date' ? 'done' : 'error',
          canCancel: false,
          message: result.reason === 'up-to-date' ? '已是最新版本'
            : result.reason === 'queue-busy' ? '有下载任务正在进行，稍后再更新'
              : result.reason === 'version-unreadable'
                ? (result.rolledBack === true
                  ? '无法读取新引擎的版本号，已回滚到原引擎'
                  : '无法读取新引擎的版本号，更新未完成')
                : `更新未完成（${result.reason ?? '未知原因'}）`,
        };
        return this.result(result.reason === 'up-to-date', 'download', this.state.message);
      }

      // D-369: SelfUpdater only returns changed:true with a non-empty version
      // (probe -> checked release version -> rollback). Keep a defensive guard
      // here so `''` can never reach runtime-state.json / persisted hints even
      // if that contract regresses.
      const toVersion = result.toVersion.trim();

      // 4) Record the verified replacement (D-319) + refresh the hash cache.
      // D-334: 引擎已经换好——记账失败只能降级告警，绝不能说成「下载失败」，
      // 也不能静默吞掉写不进去的 state（无条目时下次启动会误报损坏，且重试不自愈）。
      try {
        const stat = await (deps.fileIo ?? nodeEngineFileIo).stat(targetPath).catch(() => null);
        if (stat === null) {
          await deps.logger.warn('engine-update', 'post-swap stat failed; runtime state not recorded');
        } else if (toVersion === '') {
          await deps.logger.warn('engine-update', 'updated engine reported no version; runtime state not recorded');
        } else {
          const recorded = await recordRuntimeState(nodeRuntimeStateIo, deps.statePath, 'yt-dlp.exe', {
            sha256: entry.sha256.toLowerCase(),
            sizeBytes: stat.size,
            version: toVersion,
            source: 'component-update',
            updatedAt: new Date().toISOString(),
          });
          if (!recorded) {
            await deps.logger.warn('engine-update', 'runtime state could not be written');
          }
          await this.patchHashCache(targetPath, stat.size, stat.mtimeMs, entry.sha256.toLowerCase());
        }
        if (toVersion !== '') await deps.persistLatest(toVersion);
      } catch (error) {
        await deps.logger.warn('engine-update', 'post-swap bookkeeping failed', {
          detail: messageOf(error),
        });
      }
      // D-367: the effective engine just changed — let the host re-resolve it so
      // the running session stops using the binary it started with.
      if (deps.onUpdated !== undefined) {
        try {
          await deps.onUpdated();
        } catch (hookError) {
          await deps.logger.warn('engine-update', 'post-update refresh failed', {
            detail: messageOf(hookError),
          });
        }
      }
      this.state = {
        ...this.state,
        phase: 'done',
        installedVersion: toVersion === '' ? this.state.installedVersion : toVersion,
        latestVersion: toVersion === '' ? this.state.latestVersion : toVersion,
        updateAvailable: false,
        canCancel: false,
        message: toVersion === '' ? '引擎已更新，但版本号无法读取，请重新检查更新' : `已更新到 ${toVersion}`,
      };
      await deps.logger.info('engine-update', 'engine updated', {
        from: result.fromVersion, to: toVersion,
      });
      return this.result(true, 'download', this.state.message);
    } catch (error) {
      await this.discard(stagingPath);
      if (controller.signal.aborted) {
        this.state = {
          ...this.state, phase: 'available', canCancel: false, downloadedBytes: 0,
          message: '已取消下载，可以重新下载',
        };
        return this.result(true, 'cancel-download', this.state.message);
      }
      return this.fail(`下载失败：${messageOf(error)}`);
    } finally {
      this.controller = null;
    }
  }

  /** D-319 配套：把刚装好的引擎写进哈希缓存，下一次启动不再重算 23 MB。 */
  private async patchHashCache(
    absolutePath: string, sizeBytes: number, mtimeMs: number, sha256: string,
  ): Promise<void> {
    const key = absolutePath.replace(/[\\/]+/g, '/').toLowerCase();
    try {
      const parsed = JSON.parse(await fs.readFile(this.deps.cachePath, 'utf8')) as {
        schemaVersion?: unknown; entries?: Record<string, unknown>;
      };
      if (parsed.schemaVersion !== 1 || typeof parsed.entries !== 'object' || parsed.entries === null) return;
      parsed.entries[key] = { sizeBytes, mtimeMs, sha256 };
      await nodeRuntimeStateIo.writeTextAtomic(this.deps.cachePath, JSON.stringify(parsed));
    } catch {
      // Missing/corrupt cache or a read-only data dir: the next start re-hashes.
      // Never let cache housekeeping turn a verified update into a failure.
    }
  }

  private async discard(path: string): Promise<void> {
    await (this.deps.fileIo ?? nodeEngineFileIo).remove(path).catch(() => undefined);
  }

  private fail(message: string): EngineUpdateActionResult {
    this.state = { ...this.state, phase: 'error', canCancel: false, message };
    void this.deps.logger.warn('engine-update', 'engine update failed', { message });
    return this.result(false, 'download', message);
  }

  private result(ok: boolean, action: EngineUpdateActionResult['action'], message: string): EngineUpdateActionResult {
    return { ok, action, message, state: this.stateOf() };
  }
}

/** 供 host 装配：构造时带上启动自检探测到的已安装版本。 */
export function createEngineUpdateService(
  deps: EngineUpdateDeps & { readonly installedVersion: string },
): EngineUpdateService {
  return new EngineUpdateService(deps);
}
