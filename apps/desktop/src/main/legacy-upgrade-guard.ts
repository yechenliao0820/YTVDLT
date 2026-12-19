/**
 * D-357 · one-time migration guard for the 0.3.5 / 0.3.6 in-app upgrade.
 *
 * Why this exists (and why it is NOT a permanent restriction):
 *
 *   * `<= 0.3.4` — the old uninstaller killed every process whose path merely
 *     STARTED WITH `$INSTDIR`. D-355 already defused that: the installer is
 *     staged OUTSIDE the install tree, so the new installer can no longer be
 *     mistaken for "the running app". No guard needed.
 *   * `0.3.5` / `0.3.6` — D-328 replaced the prefix scan with
 *     `tasklist/taskkill /IM YTVDLT.exe`. That is a GLOBAL image-name kill: an
 *     upgrade launched from `C:\YTVDLT\YTVDLT.exe` would also terminate an
 *     unrelated instance in `D:\Portable\YTVDLT.exe`, because the new
 *     installer runs the OLD uninstaller that still carries that code.
 *   * The D-355 build (this one) and everything after it identify processes by
 *     full executable path (NSIS `customCheckAppRunning` + the waiter), so the
 *     moment a user has upgraded ONCE the old uninstaller is gone and the
 *     guard has nothing left to protect against.
 *
 * So the guard is deliberately an EXPLICIT list of the two affected versions,
 * never a `< 0.3.7` range: a range would keep punishing every future release
 * for a defect that no longer exists in it.
 *
 * Adjusting the list later: once a version can no longer be upgraded FROM
 * (it is old enough that no supported upgrade path starts there), delete its
 * entry and record the removal in `docs/DECISIONS.md`. Never ADD a version
 * that does not carry the D-328 global `taskkill /IM` uninstaller — that would
 * block upgrades for users who have no such hazard.
 *
 * The module is pure: the caller injects the process inventory, so every rule
 * below is unit-testable without spawning anything. The real CIM query lives
 * in `adapters/process-inventory.ts`.
 */
import { normalizeVersion, parseVersionSegments } from '@ytvdlt/core';
import { win32 as pathWin32 } from 'node:path';

/** Versions whose uninstaller still kills `YTVDLT.exe` by image name (D-328). */
export const LEGACY_GLOBAL_KILL_VERSIONS: readonly string[] = Object.freeze(['0.3.5', '0.3.6']);

export interface ProcessPathEntry {
  readonly pid: number;
  readonly name: string;
  /** `null` when the OS would not hand us the path (privilege / race). */
  readonly executablePath: string | null;
}

export type ProcessInventory =
  | { readonly ok: true; readonly processes: readonly ProcessPathEntry[] }
  | { readonly ok: false; readonly reason: string };

export type LegacyUpgradeVerdict =
  | { readonly kind: 'allow' }
  | { readonly kind: 'blocked'; readonly otherInstances: readonly string[]; readonly message: string }
  | { readonly kind: 'unknown'; readonly reason: string; readonly message: string };

export const LEGACY_BLOCKED_MESSAGE = '检测到其他安装目录中仍有 YTVDLT 实例运行。'
  + '当前版本的旧卸载程序可能影响这些实例。请先关闭所有 YTVDLT 实例（含便携版），再重新执行应用内更新或手动安装。';

export const LEGACY_UNKNOWN_MESSAGE = '无法确认其他安装目录中是否仍有 YTVDLT 实例运行（进程查询失败）。'
  + '当前版本的旧卸载程序可能影响这些实例。请先关闭所有 YTVDLT 实例（含便携版）后再重试或手动安装'
  + '——手动安装不会自动检测其他实例，旧卸载程序仍可能结束它们。';

/**
 * Version gate. An unparsable version is treated as "needs the guard":
 * refusing to prove the hazard is gone is the safe direction, and the guard
 * itself still allows the upgrade when no other instance exists.
 */
export function needsLegacyInstanceGuard(version: string): boolean {
  if (parseVersionSegments(version).length === 0) return true;
  return LEGACY_GLOBAL_KILL_VERSIONS.includes(normalizeVersion(version));
}

/**
 * Same normalization as the waiter / NSIS predicate: strip the long-path
 * prefix, unify separators, resolve `.`/`..`, drop trailing separators, and
 * compare case-insensitively. Identity stays "the same full path" — never a
 * directory prefix, never an image name.
 */
export function normalizeExePathForCompare(raw: string): string {
  let path = String(raw ?? '').trim();
  if (path === '') return '';
  if (/^\\\\\?\\UNC\\/i.test(path)) path = `\\\\${path.slice(8)}`;
  else if (/^\\\\\?\\/i.test(path)) path = path.slice(4);
  path = path.replace(/\//g, '\\');
  try {
    path = pathWin32.normalize(path);
  } catch {
    return '';
  }
  if (path.length > 3) path = path.replace(/\\+$/, '');
  return path.toLowerCase();
}

function leafNameOf(normalizedPath: string): string {
  const cut = normalizedPath.lastIndexOf('\\');
  return cut === -1 ? normalizedPath : normalizedPath.slice(cut + 1);
}

function unknown(reason: string): LegacyUpgradeVerdict {
  return { kind: 'unknown', reason, message: LEGACY_UNKNOWN_MESSAGE };
}

/**
 * Decide whether an in-app upgrade may proceed.
 *
 * `allow` is returned for every version outside the legacy list WITHOUT
 * touching the inventory — a fixed build must never inherit the restriction.
 * For a legacy version the answer is only `allow` when the inventory proves
 * that every `YTVDLT.exe` process on the machine belongs to THIS install path.
 */
export function evaluateLegacyUpgradeGuard(input: {
  readonly currentVersion: string;
  readonly appExePath: string;
  readonly inventory: ProcessInventory;
}): LegacyUpgradeVerdict {
  if (!needsLegacyInstanceGuard(input.currentVersion)) return { kind: 'allow' };

  const target = normalizeExePathForCompare(input.appExePath);
  if (target === '') return unknown('应用自身的可执行文件路径不可用');
  const leaf = leafNameOf(target);
  if (leaf === '') return unknown('应用自身的可执行文件路径不可用');

  if (!input.inventory.ok) return unknown(input.inventory.reason);

  const others: string[] = [];
  for (const entry of input.inventory.processes) {
    const name = String(entry.name ?? '').trim().toLowerCase();
    if (name !== leaf) continue;
    // A same-named process whose path we cannot read may well be another
    // install directory — "unknown" must never be silently upgraded to "fine".
    if (entry.executablePath === null || String(entry.executablePath).trim() === '') {
      return unknown(`无法读取同名进程（pid ${entry.pid}）的可执行文件路径`);
    }
    const candidate = normalizeExePathForCompare(entry.executablePath);
    if (candidate === '') return unknown(`无法解析同名进程（pid ${entry.pid}）的可执行文件路径`);
    // Same path = this installation (our own process and its Electron
    // children); a different path is a separate install directory.
    if (candidate !== target) others.push(String(entry.executablePath));
  }

  if (others.length === 0) return { kind: 'allow' };
  const detail = others.map((path) => `· ${path}`).join('\n');
  return {
    kind: 'blocked',
    otherInstances: others,
    message: `${LEGACY_BLOCKED_MESSAGE}\n${detail}`,
  };
}

export interface LegacyUpgradeGuardDeps {
  readonly inventory: () => Promise<ProcessInventory>;
  readonly appExePath: string;
}

/**
 * Never throws: an inventory failure is exactly the case the guard exists to
 * catch, so it degrades into `unknown` (which the caller must refuse).
 */
export function createLegacyUpgradeGuard(
  deps: LegacyUpgradeGuardDeps,
): (currentVersion: string) => Promise<LegacyUpgradeVerdict> {
  return async (currentVersion: string): Promise<LegacyUpgradeVerdict> => {
    // The probe is not even started for versions that cannot be affected.
    if (!needsLegacyInstanceGuard(currentVersion)) return { kind: 'allow' };
    let inventory: ProcessInventory;
    try {
      inventory = await deps.inventory();
    } catch (error) {
      return unknown(error instanceof Error ? error.message : String(error));
    }
    return evaluateLegacyUpgradeGuard({
      currentVersion,
      appExePath: deps.appExePath,
      inventory,
    });
  };
}
