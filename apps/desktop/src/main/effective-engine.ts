/**
 * effective-engine.ts — 会话内可重解析的「有效引擎」（D-367）。
 *
 * D-366 把应用内引擎更新写进 `<dataDir>/runtime-overrides/yt-dlp.exe`，但有效
 * 路径只在启动时解析一次：更新成功后，当前会话的 engine / ComponentUpdater /
 * EngineUpdateService 仍握着启动时的 bundle 路径——下载继续跑旧引擎，「检查
 * 更新」把旧版本当成 installedVersion 再报一次 updateAvailable。
 *
 * 这里把「当前有效引擎」做成一个可刷新的持有者：所有消费方经访问器取值，更新
 * 成功后重解析一次（bundle 清单 + runtime-state.json + 覆盖文件实测 size/sha256，
 * 判定仍由 `runtime-overrides.ts` 的纯函数给出）。解析抛错时保持原值并记一条
 * warn——刷新失败绝不把正在跑的会话切到一个没验证过的路径。
 */
import { join } from 'node:path';
import { validateManifest } from '@ytvdlt/core';
import type { CorePorts } from '@ytvdlt/shared';
import {
  overridePathFor, resolveEffectiveYtdlpEngine, YTDLP_MANIFEST_PATH,
} from './runtime-overrides.js';
import { nodeRuntimeStateIo, readRuntimeState, type RuntimeStateIo } from './runtime-state.js';

/** What every consumer needs to know about the engine in use right now. */
export interface EffectiveEngineSnapshot {
  readonly path: string;
  readonly version: string;
  readonly useOverride: boolean;
  readonly reason: string;
}

export interface EffectiveEngineRefDeps {
  /** fs + hash only: the override is observed, never written, from here. */
  readonly ports: CorePorts;
  /** Bundled runtime directory (holds `runtime-manifest.json` + `yt-dlp.exe`). */
  readonly runtimeDir: string;
  readonly dataDir: string;
  readonly statePath: string;
  /** Test seam for reading `runtime-state.json` (production uses node io). */
  readonly stateIo?: RuntimeStateIo;
  readonly logger?: {
    info(scope: string, message: string, detail?: Record<string, unknown>): Promise<void> | void;
    warn(scope: string, message: string, detail?: Record<string, unknown>): Promise<void> | void;
  };
}

export interface EffectiveEngineRef {
  path(): string;
  version(): string;
  useOverride(): boolean;
  reason(): string;
  /**
   * Re-resolve from disk. Returns true when path or version changed. Never
   * throws: a failed resolution keeps the current answer (fail-safe).
   */
  refresh(): Promise<boolean>;
}

export function createEffectiveEngineRef(
  deps: EffectiveEngineRefDeps,
  initial: EffectiveEngineSnapshot,
): EffectiveEngineRef {
  let current = initial;
  // Serialized so two updates finishing close together can never interleave
  // their resolutions; `chain` itself never rejects, so the queue cannot wedge.
  let chain: Promise<boolean> = Promise.resolve(false);

  const resolve = async () => {
    const manifest = validateManifest(
      await deps.ports.fs.readText(join(deps.runtimeDir, 'runtime-manifest.json')),
    );
    const state = await readRuntimeState(deps.stateIo ?? nodeRuntimeStateIo, deps.statePath);
    return resolveEffectiveYtdlpEngine({
      manifest,
      state,
      bundlePath: join(deps.runtimeDir, YTDLP_MANIFEST_PATH),
      overridePath: overridePathFor(deps.dataDir),
      io: { fs: deps.ports.fs, hash: deps.ports.hash },
    });
  };

  const run = async (): Promise<boolean> => {
    try {
      const next = await resolve();
      const changed = next.path !== current.path || next.version !== current.version;
      current = {
        path: next.path,
        version: next.version,
        useOverride: next.useOverride,
        reason: next.reason,
      };
      await deps.logger?.info('runtime', 'effective engine refreshed', {
        path: next.path, version: next.version, useOverride: next.useOverride,
        reason: next.reason, changed,
      });
      return changed;
    } catch (error) {
      await deps.logger?.warn('runtime', 'effective engine refresh failed; keeping current', {
        detail: error instanceof Error ? error.message : String(error),
        path: current.path,
      });
      return false;
    }
  };

  return {
    path: () => current.path,
    version: () => current.version,
    useOverride: () => current.useOverride,
    reason: () => current.reason,
    refresh: async () => {
      const next = chain.then(() => run());
      chain = next.catch(() => false);
      return next;
    },
  };
}
