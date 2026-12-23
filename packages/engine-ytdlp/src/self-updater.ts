/**
 * SelfUpdater — engine (`yt-dlp.exe`) update orchestration (M5-5, D-62).
 *
 * Pure orchestration: every byte of I/O goes through `CorePorts`, so the whole
 * flow — checksum mismatch, mid-swap failure, rollback — is exercised offline
 * in L0 with an in-memory filesystem.
 *
 * Honest scope note: this is **logical** atomic replacement (write `.new`,
 * rename over the target, verify, roll back on mismatch), not a Windows
 * `ReplaceFile` transaction. A power cut between `rename()` and the verify step
 * can still leave the new binary in place; the `.bak` is kept until the verify
 * passes precisely so a manual rollback is always possible.
 *
 * Rules that must not be relaxed:
 *   - checksum mismatch writes NOTHING (no `.new`, no `.bak`, target untouched);
 *   - the backup is written before the target is touched;
 *   - `resume()` runs in `finally` (the `queue-busy` early return resumes
 *     explicitly, before its own return) — an update can never wedge the queue;
 *   - nothing here calls `TaskQueue.cancel()`; pausing is a flag, not a cancel.
 */
import type {
  CorePorts, EngineUpdateSource, QueueIntakeGate, UpdateChannel, UpdateResult,
  ChecksumEntry,
} from '@ytvdlt/shared';
import type { ILogger } from '@ytvdlt/core';
import { CONFIG_ISOLATION_FLAGS } from './argv-builder.js';

export interface SelfUpdaterDeps {
  readonly ports: CorePorts;
  readonly logger: ILogger;
  readonly source: EngineUpdateSource;
  /** Null when no queue is attached (CLI / check-runtime). */
  readonly intakeGate: QueueIntakeGate | null;
  /** Absolute path of the installed binary (yt-dlp.exe, aria2c.exe, …). */
  readonly enginePath: string;
  /**
   * D-366: where the verified replacement and its `.bak` are written. Defaults
   * to `enginePath`; the app passes `<dataDir>/runtime-overrides/yt-dlp.exe`
   * while `enginePath` remains the effective engine used for probes/checks.
   */
  readonly targetPath?: string;
  readonly channel: UpdateChannel;
  /**
   * D-67: which file to look up in `SHA2-256SUMS`. Defaults to `yt-dlp.exe`
   * (the original single-component behaviour); aria2c passes `aria2c.exe`.
   */
  readonly componentFileName?: string;
  /** Human label for logs, e.g. `yt-dlp`. Defaults to the file name. */
  readonly componentLabel?: string;
  /**
   * D-369: release version the caller verified this binary belongs to (the
   * freshly checked `latestVersion`). Used ONLY when the post-swap `--version`
   * probe returns `''`: the bytes already matched the release SHA-256 manifest,
   * so recording the known release version keeps the override activatable
   * instead of committing an empty version.
   */
  readonly expectedVersion?: string;
}

/** `SHA2-256SUMS` line: `<64 hex>  [*]<file>`. */
const CHECKSUM_LINE = /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/;

/** Directory component of an absolute path (engine package: no node:path). */
function directoryOf(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (index <= 0) return '';
  const dir = filePath.slice(0, index);
  return /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir;
}

/** D-171: how long a component swap waits for running downloads to finish. */
export const QUEUE_IDLE_TIMEOUT_MS = 60_000;

/**
 * `yt-dlp --version` → `2026.10.26`; `aria2c --version` → `aria2 1.35.0` → `1.35.0`.
 * Kept here (not in the caller) so every surface reports the same string.
 */
export function normalizeToolVersion(output: string): string {
  const firstLine = String(output ?? '').split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  const version = /(\d+(?:\.\d+)+)/.exec(firstLine);
  return version?.[1] ?? firstLine.trim().slice(0, 40);
}

export function parseChecksums(text: string, fileName: string): ChecksumEntry | null {
  const wanted = fileName.trim().toLowerCase();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const match = CHECKSUM_LINE.exec(raw.trim());
    if (match === null) continue;
    const hash = match[1];
    const name = match[2];
    if (hash === undefined || name === undefined) continue;
    if (name.toLowerCase() !== wanted) continue;
    return { sha256: hash.toLowerCase(), fileName: name };
  }
  return null;
}

export class SelfUpdater {
  private readonly deps: SelfUpdaterDeps;

  constructor(deps: SelfUpdaterDeps) {
    this.deps = deps;
  }

  static parseChecksums(text: string, fileName: string): ChecksumEntry | null {
    return parseChecksums(text, fileName);
  }

  private result(
    fromVersion: string,
    toVersion: string,
    changed: boolean,
    reason?: string,
    rolledBack = false,
  ): UpdateResult {
    return {
      fromVersion,
      toVersion,
      channel: this.deps.channel,
      changed,
      ...(rolledBack ? { rolledBack } : {}),
      ...(reason === undefined ? {} : { reason }),
    };
  }

  /** D-366: effective engine used for installed-version / up-to-date probes. */
  private async installedVersion(path: string = this.deps.enginePath): Promise<string> {
    // D-245: the engine's own `--version` probe must not inherit default
    // config/plugin loading either (a broken user config must not break the
    // version read or, worse, execute config-side effects). aria2c does NOT
    // know yt-dlp's flags — its own config opt-out is `--no-conf` — so the
    // prefix applies to the yt-dlp component only.
    const versionArgv = this.fileName() === 'yt-dlp.exe'
      ? [...CONFIG_ISOLATION_FLAGS, '--version']
      : ['--version'];
    try {
      const run = await this.deps.ports.process.spawn(path, versionArgv, {
        shell: false,
        windowsHide: true,
        timeoutMs: 15_000,
      });
      return normalizeToolVersion(run.stdout ?? '');
    } catch {
      return '';
    }
  }

  private targetPath(): string {
    return this.deps.targetPath ?? this.deps.enginePath;
  }

  /**
   * D-369: undo a swap whose installed version could not be determined. With a
   * prior target, restore `.bak` exactly like any other rollback; for a
   * first-ever override there is no backup, so remove the inert file instead
   * of leaving an unverifiable copy in runtime-overrides.
   */
  private async rollbackUnreadableVersion(targetPath: string, hadTarget: boolean): Promise<boolean> {
    if (hadTarget) return this.rollback();
    try {
      if (await this.deps.ports.fs.exists(targetPath)) {
        await this.deps.ports.fs.unlink(targetPath);
      }
      await this.deps.logger.warn('self-update', 'removed override with unreadable version (no prior target)', {
        enginePath: targetPath,
      });
      return true;
    } catch (error) {
      await this.deps.logger.error('self-update', 'failed to remove override with unreadable version', {
        enginePath: targetPath,
        detail: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** Restore `<targetPath>.bak` over the target; returns true when it worked. */
  private async rollback(): Promise<boolean> {
    const { ports, logger } = this.deps;
    const enginePath = this.targetPath();
    try {
      if (!(await ports.fs.exists(`${enginePath}.bak`))) return false;
      await ports.fs.rename(`${enginePath}.bak`, enginePath);
      await logger.warn('self-update', 'engine rolled back from .bak', { enginePath });
      return true;
    } catch (error) {
      await logger.error('self-update', 'rollback failed; .bak kept for manual recovery', {
        enginePath,
        detail: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private fileName(): string {
    return this.deps.componentFileName ?? 'yt-dlp.exe';
  }

  private label(): string {
    return this.deps.componentLabel ?? this.fileName();
  }

  async update(): Promise<UpdateResult> {
    const { ports, logger, source, intakeGate, enginePath, channel } = this.deps;
    const targetPath = this.targetPath();
    const fromVersion = await this.installedVersion();

    // 1) Checksum manifest — the only trusted source of truth.
    let entry: ChecksumEntry | null;
    try {
      entry = parseChecksums(await source.fetchChecksums(), this.fileName());
    } catch (error) {
      await logger.error('self-update', 'checksum manifest unavailable', {
        source: source.kind,
        detail: error instanceof Error ? error.message : String(error),
      });
      return this.result(fromVersion, fromVersion, false, 'manifest-unavailable');
    }
    if (entry === null) {
      await logger.warn('self-update', `no checksum line for ${this.fileName()}; refusing to swap`, {
        source: source.kind,
        component: this.label(),
      });
      return this.result(fromVersion, fromVersion, false, 'no-checksum-line');
    }

    // 1b) Already current? Skip the write entirely — repeated clicks must be cheap
    //     and must never churn a working binary.
    try {
      if (await ports.fs.exists(enginePath)
        && (await ports.hash.sha256File(enginePath)).toLowerCase() === entry.sha256) {
        await logger.info('self-update', 'component already up to date', {
          component: this.label(), version: fromVersion,
        });
        return this.result(fromVersion, fromVersion, false, 'up-to-date');
      }
    } catch {
      // A read error means "unknown", not "current" — fall through and update.
    }

    // 2) Binary + verify BEFORE touching the disk.
    let bytes: Uint8Array;
    try {
      bytes = await source.fetchEngineBinary();
    } catch (error) {
      await logger.error('self-update', 'engine binary download failed', {
        source: source.kind,
        detail: error instanceof Error ? error.message : String(error),
      });
      return this.result(fromVersion, fromVersion, false, 'download-failed');
    }

    const actual = (await ports.hash.sha256Bytes(bytes)).toLowerCase();
    if (actual !== entry.sha256) {
      await logger.error('self-update', 'checksum mismatch; nothing written', {
        expected: entry.sha256,
        actual,
        source: source.kind,
      });
      return this.result(fromVersion, fromVersion, false, 'checksum-mismatch');
    }

    // 3) Pause intake, wait for the slots to drain, swap, verify, clean up.
    intakeGate?.pause();
    // D-171: `pause()` stops new work only; a transfer that is already running
    // keeps `yt-dlp.exe` open and the rename below fails. Wait for the queue to
    // go idle, and refuse to swap at all when it does not.
    // D-196: `pause()` has already happened. A rejected `waitForIdle()`
    // propagates BEFORE the swap's try/finally below, so release the gate here
    // or the queue stays parked until a restart. D-174's busy-branch resume
    // (and its ordering before logger.error) is deliberately left untouched —
    // this closes the ONE missing exit path rather than rewriting the block.
    let idle: boolean;
    try {
      idle = intakeGate?.waitForIdle === undefined
        ? true
        : await intakeGate.waitForIdle(QUEUE_IDLE_TIMEOUT_MS);
    } catch (error) {
      intakeGate?.resume();
      throw error;
    }
    if (!idle) {
      // This return sits before the try/finally below, so it must release the
      // gate itself — resume before anything that can throw, or a busy queue
      // would stay parked until the next update or a restart (D-171 wedge).
      intakeGate?.resume();
      await logger.error('self-update', 'queue still busy; update deferred', {
        timeoutMs: QUEUE_IDLE_TIMEOUT_MS,
      });
      return this.result(fromVersion, fromVersion, false, 'queue-busy');
    }
    try {
      // D-366: the override directory may not exist yet on first update.
      const targetDir = directoryOf(targetPath);
      if (targetDir !== '') await ports.fs.mkdir(targetDir);
      const hadTarget = await ports.fs.exists(targetPath);
      if (hadTarget) {
        await ports.fs.writeBytesAtomic(`${targetPath}.bak`, await ports.fs.readBytes(targetPath));
      }
      await ports.fs.writeBytesAtomic(`${targetPath}.new`, bytes);
      await ports.fs.rename(`${targetPath}.new`, targetPath);

      const swapped = (await ports.hash.sha256File(targetPath)).toLowerCase();
      if (swapped !== entry.sha256) {
        await logger.error('self-update', 'post-swap checksum mismatch; rolling back', {
          expected: entry.sha256,
          actual: swapped,
        });
        const rolledBack = await this.rollback();
        return this.result(fromVersion, fromVersion, false, 'checksum-mismatch', rolledBack);
      }

      // D-369: the override layer only activates a file whose recorded version
      // is parseable AND strictly newer than the bundle. A transient AV/indexer
      // lock can make the post-swap `--version` probe fail; fall back to the
      // release version the caller just checked, and if that is absent too, roll
      // back rather than commit an empty version (which would sit in
      // runtime-state.json as `version: ''`, keep the override inert forever
      // and print "已更新到 " with no version).
      let toVersion = await this.installedVersion(targetPath);
      if (toVersion === '') {
        const expected = (this.deps.expectedVersion ?? '').trim();
        if (expected !== '') {
          toVersion = expected;
          await logger.warn('self-update', 'version probe failed after swap; using checked release version', {
            component: this.label(), version: expected,
          });
        }
      }
      if (toVersion === '') {
        const rolledBack = await this.rollbackUnreadableVersion(targetPath, hadTarget);
        await logger.error('self-update', 'post-swap version unreadable; update rolled back', {
          component: this.label(), rolledBack,
        });
        return this.result(fromVersion, fromVersion, false, 'version-unreadable', rolledBack);
      }

      // P3-1: the swap and its post-swap hash check have already succeeded, so
      // the update is committed — deleting the `.bak` is housekeeping only. On
      // Windows AV/indexers routinely hold a freshly written exe's neighbour
      // locked (EBUSY/EPERM); letting that error reach the catch below would
      // roll back a verified-good binary and misreport `swap-failed`. Keep the
      // `.bak` for manual cleanup and continue on the success path.
      try {
        await ports.fs.unlink(`${targetPath}.bak`);
      } catch (cleanupError) {
        await logger.warn('self-update', 'update succeeded but .bak cleanup failed; backup kept', {
          enginePath: targetPath,
          detail: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        });
      }
      await logger.info('self-update', 'component updated', {
        component: this.label(), fromVersion, toVersion, channel,
      });
      return this.result(fromVersion, toVersion, true);
    } catch (error) {
      await logger.error('self-update', 'swap failed; rolling back', {
        detail: error instanceof Error ? error.message : String(error),
      });
      const rolledBack = await this.rollback();
      return this.result(fromVersion, fromVersion, false, 'swap-failed', rolledBack);
    } finally {
      // Every exit after `pause()` must resume: the swap paths get it here,
      // the `queue-busy` return above resumes on its own. Never leave the
      // queue parked, even if the process is about to die.
      intakeGate?.resume();
    }
  }
}
