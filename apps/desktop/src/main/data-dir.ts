/**
 * Data-directory resolution for the packaged app (M5-4 / §6.2-⑧, D-358).
 *
 * Three runtime shapes are decided by explicit signals, never by "can we
 * write next to the exe":
 *   - Portable (electron-builder `portable` target) exports
 *     `PORTABLE_EXECUTABLE_DIR`; data lives beside the portable exe when that
 *     folder accepts the write probe, otherwise it falls back to AppData and
 *     the reason is recorded.
 *   - NSIS-installed builds always use `%APPDATA%\YTVDLT` — the install
 *     directory is rewritten by every update, so user data must not live
 *     there even when the folder happens to be writable.
 *   - Development builds keep `%APPDATA%\YTVDLT` (historical profile).
 *
 * `process.cwd()` is never consulted: it is inherited from whoever launched
 * the exe and says nothing about the app. Ports are injected, so the whole
 * decision is L0-testable without touching a real disk layout.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

export interface ProbePort {
  writeTextAtomic(path: string, text: string): Promise<void>;
  unlink(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

export interface DataDirOptions {
  /** Folder that holds the executable (kept for callers; not part of the decision). */
  exeDir: string;
  /** `%APPDATA%\YTVDLT` — always writable for the current user. */
  fallbackDir: string;
  isPackaged: boolean;
  /** `PORTABLE_EXECUTABLE_DIR` for the portable target; absent/empty otherwise. */
  portableDir?: string | null;
  /** Test seam; defaults to `.ytvdlt-write-probe`. */
  probeFileName?: string;
}

export type DataDirMode = 'portable' | 'portable-fallback' | 'appdata' | 'development';

export interface DataDirResolution {
  readonly dataDir: string;
  readonly configDir: string;
  readonly logsDir: string;
  readonly mode: DataDirMode;
  /** True for dev AppData, NSIS AppData and a successful portable probe; false only for the portable→AppData fallback. */
  readonly writable: boolean;
  /** Human-readable justification, logged and shown in the About box. */
  readonly reason: string;
}

/** Real filesystem probe — main process only. */
export function createNodeProbePort(): ProbePort {
  return {
    async writeTextAtomic(path: string, text: string): Promise<void> {
      const tmp = `${path}.tmp`;
      const handle = await fs.open(tmp, 'w');
      try {
        await handle.writeFile(text, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      // D-370: rename-over-existing is atomic on this platform (same primitive
      // as runtime-state.ts). Removing the target first left a window where a
      // failed rename lost the old file and stranded the .tmp beside it.
      try {
        await fs.rename(tmp, path);
      } catch (error) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
    },
    async unlink(path: string): Promise<void> {
      await fs.rm(path, { force: true });
    },
    async exists(path: string): Promise<boolean> {
      try {
        await fs.stat(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}

function resolution(dataDir: string, mode: DataDirMode, writable: boolean, reason: string): DataDirResolution {
  return {
    dataDir,
    configDir: join(dataDir, 'config'),
    logsDir: join(dataDir, 'logs'),
    mode,
    writable,
    reason,
  };
}

/**
 * Decide where config/logs live.
 *
 * Dev builds keep `%APPDATA%\YTVDLT`; NSIS installs always use `%APPDATA%\YTVDLT`
 * (never the install directory); only the portable target may opt into the exe
 * directory, and only when it accepted the write probe.
 */
export async function resolveDataDir(
  options: DataDirOptions,
  probe: ProbePort,
): Promise<DataDirResolution> {
  if (!options.isPackaged) {
    return resolution(options.fallbackDir, 'development', true, 'dev build: %APPDATA%\\YTVDLT');
  }
  const portableDir = typeof options.portableDir === 'string' ? options.portableDir.trim() : '';
  if (portableDir === '') {
    return resolution(
      options.fallbackDir,
      'appdata',
      true,
      'NSIS 安装版：用户数据固定存 %APPDATA%\\YTVDLT（不写安装目录）',
    );
  }
  const probePath = join(portableDir, options.probeFileName ?? '.ytvdlt-write-probe');
  try {
    await probe.writeTextAtomic(probePath, 'ok');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return resolution(
      options.fallbackDir,
      'portable-fallback',
      false,
      `portable 目录不可写（${detail}）→ 回退 %APPDATA%\\YTVDLT`,
    );
  }
  // Cleanup failure must not demote a writable portable dir; a leftover probe
  // file is harmless and the next launch overwrites it.
  try {
    await probe.unlink(probePath);
  } catch {
    /* ignore */
  }
  return resolution(portableDir, 'portable', true, 'portable：数据与便携 exe 同目录');
}
