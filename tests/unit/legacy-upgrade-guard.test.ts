/**
 * D-357 · legacy-upgrade guard (0.3.5 / 0.3.6 only).
 *
 * The rule under test: those two builds ship an uninstaller that still kills
 * `YTVDLT.exe` by image name (D-328), so an in-app upgrade launched from one of
 * them must refuse to run while ANOTHER install directory still has a live
 * instance. Every other version — including the fixed one — must not inherit
 * that restriction, and a query that cannot be trusted must never become
 * "no other instance".
 */
import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import {
  copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LEGACY_BLOCKED_MESSAGE, LEGACY_GLOBAL_KILL_VERSIONS, LEGACY_UNKNOWN_MESSAGE,
  createLegacyUpgradeGuard, evaluateLegacyUpgradeGuard, needsLegacyInstanceGuard,
  normalizeExePathForCompare,
  type ProcessInventory, type ProcessPathEntry,
} from '../../apps/desktop/src/main/legacy-upgrade-guard.js';
import {
  buildProcessInventoryScript, createCimProcessInventory, parseProcessInventory,
} from '../../apps/desktop/src/main/adapters/process-inventory.js';

const APP = 'C:\\Program Files\\YTVDLT\\YTVDLT.exe';
const OTHER = 'D:\\Portable\\YTVDLT.exe';

const ok = (processes: readonly ProcessPathEntry[]): ProcessInventory => ({ ok: true, processes });
const entry = (pid: number, path: string | null, name = 'YTVDLT.exe'): ProcessPathEntry => ({
  pid, name, executablePath: path,
});

describe('D-357 · version rule', () => {
  it('covers exactly the two versions that carry the D-328 global kill', () => {
    expect([...LEGACY_GLOBAL_KILL_VERSIONS]).toEqual(['0.3.5', '0.3.6']);
    expect(needsLegacyInstanceGuard('0.3.5')).toBe(true);
    expect(needsLegacyInstanceGuard('v0.3.6')).toBe(true);
    expect(needsLegacyInstanceGuard('0.3.6-beta')).toBe(true);
  });

  it('leaves every other version alone — before, between and after', () => {
    expect(needsLegacyInstanceGuard('0.3.4')).toBe(false);
    expect(needsLegacyInstanceGuard('0.3.7')).toBe(false);
    expect(needsLegacyInstanceGuard('0.4.0')).toBe(false);
    expect(needsLegacyInstanceGuard('1.0.0')).toBe(false);
  });

  it('fails closed on a version it cannot parse', () => {
    expect(needsLegacyInstanceGuard('')).toBe(true);
    expect(needsLegacyInstanceGuard('nightly')).toBe(true);
  });
});

describe('D-357 · path identity', () => {
  it('normalizes case, separators, long-path prefix and dot segments', () => {
    const base = normalizeExePathForCompare(APP);
    expect(normalizeExePathForCompare(APP.toUpperCase())).toBe(base);
    expect(normalizeExePathForCompare('C:/Program Files/YTVDLT/YTVDLT.exe')).toBe(base);
    expect(normalizeExePathForCompare('\\\\?\\C:\\Program Files\\YTVDLT\\YTVDLT.exe')).toBe(base);
    expect(normalizeExePathForCompare('C:\\Program Files\\YTVDLT\\..\\YTVDLT\\YTVDLT.exe')).toBe(base);
    expect(normalizeExePathForCompare('C:\\Program Files\\YTVDLT\\YTVDLT.exe\\')).toBe(base);
    expect(normalizeExePathForCompare('  C:\\Program Files\\YTVDLT\\YTVDLT.exe  ')).toBe(base);
  });

  it('keeps different directories different and handles UNC + Chinese', () => {
    expect(normalizeExePathForCompare(OTHER)).not.toBe(normalizeExePathForCompare(APP));
    expect(normalizeExePathForCompare('\\\\?\\UNC\\nas\\share\\YTVDLT.exe'))
      .toBe(normalizeExePathForCompare('\\\\nas\\share\\YTVDLT.exe'));
    expect(normalizeExePathForCompare('D:\\下载 目录\\YTVDLT.exe'))
      .toBe(normalizeExePathForCompare('d:\\下载 目录\\ytvdlt.exe'));
  });

  it('returns empty for garbage', () => {
    expect(normalizeExePathForCompare('')).toBe('');
    expect(normalizeExePathForCompare('   ')).toBe('');
  });
});

describe('D-357 · verdict table', () => {
  const verdictFor = (currentVersion: string, inventory: ProcessInventory) =>
    evaluateLegacyUpgradeGuard({ currentVersion, appExePath: APP, inventory });

  it('0.3.4 with another instance: allowed (D-355 staging already covers it)', () => {
    const verdict = verdictFor('0.3.4', ok([entry(11, OTHER)]));
    expect(verdict.kind).toBe('allow');
  });

  it('0.3.5 / 0.3.6 with another instance: blocked, with the diagnostic path', () => {
    for (const version of ['0.3.5', '0.3.6']) {
      const verdict = verdictFor(version, ok([entry(11, OTHER)]));
      expect(verdict.kind).toBe('blocked');
      if (verdict.kind !== 'blocked') throw new Error('unreachable');
      expect(verdict.otherInstances).toEqual([OTHER]);
      expect(verdict.message).toContain(LEGACY_BLOCKED_MESSAGE);
      expect(verdict.message).toContain(OTHER);
    }
  });

  it('0.3.5 / 0.3.6 without another instance: allowed', () => {
    for (const version of ['0.3.5', '0.3.6']) {
      expect(verdictFor(version, ok([entry(11, APP), entry(12, APP)])).kind).toBe('allow');
      expect(verdictFor(version, ok([])).kind).toBe('allow');
    }
  });

  it('the fixed version and later never trigger the legacy precheck', () => {
    for (const version of ['0.3.7', '0.4.0']) {
      expect(verdictFor(version, ok([entry(11, OTHER)])).kind).toBe('allow');
      // Even a broken query is irrelevant for a version that cannot be hurt.
      expect(verdictFor(version, { ok: false, reason: 'CIM down' }).kind).toBe('allow');
    }
  });

  it('a protected version with a failed query is UNKNOWN, never "no other instance"', () => {
    const verdict = verdictFor('0.3.5', { ok: false, reason: 'CIM 查询失败' });
    expect(verdict.kind).toBe('unknown');
    if (verdict.kind !== 'unknown') throw new Error('unreachable');
    expect(verdict.message).toContain(LEGACY_UNKNOWN_MESSAGE);
    expect(verdict.reason).toContain('CIM');
  });

  it('our own process and same-path Electron children are not other instances', () => {
    const verdict = verdictFor('0.3.5', ok([
      entry(11, APP),
      entry(12, APP.toUpperCase()),
      entry(13, 'C:/Program Files/YTVDLT/YTVDLT.exe'),
      entry(14, '\\\\?\\C:\\Program Files\\YTVDLT\\YTVDLT.exe'),
    ]));
    expect(verdict.kind).toBe('allow');
  });

  it('a different path with the same file name IS another instance', () => {
    const verdict = verdictFor('0.3.5', ok([
      entry(11, APP),
      entry(12, 'C:\\YTVDLT\\YTVDLT.exe'),
      entry(13, 'D:\\Portable\\YTVDLT.exe'),
    ]));
    expect(verdict.kind).toBe('blocked');
    if (verdict.kind !== 'blocked') throw new Error('unreachable');
    expect(verdict.otherInstances).toHaveLength(2);
  });

  it('case differences alone never make an instance "other"', () => {
    expect(verdictFor('0.3.5', ok([entry(11, 'c:\\program files\\ytvdlt\\ytvdlt.exe')])).kind).toBe('allow');
  });

  it('a same-named process whose path cannot be read blocks the upgrade', () => {
    const verdict = verdictFor('0.3.5', ok([entry(11, APP), entry(12, null)]));
    expect(verdict.kind).toBe('unknown');
  });

  it('unrelated processes are ignored', () => {
    const verdict = verdictFor('0.3.5', ok([
      entry(11, 'C:\\Windows\\System32\\svchost.exe', 'svchost.exe'),
      entry(12, 'C:\\YTVDLT\\Uninstall YTVDLT.exe', 'Uninstall YTVDLT.exe'),
      entry(13, 'C:\\Program Files\\YTVDLT\\YTVDLT.exe'),
    ]));
    expect(verdict.kind).toBe('allow');
  });

  it('an unusable app path is unknown, not "allowed"', () => {
    const verdict = evaluateLegacyUpgradeGuard({
      currentVersion: '0.3.5', appExePath: '   ', inventory: ok([]),
    });
    expect(verdict.kind).toBe('unknown');
  });
});

describe('D-357 · guard factory', () => {
  it('does not even query the inventory for a version outside the list', async () => {
    let calls = 0;
    const guard = createLegacyUpgradeGuard({
      appExePath: APP,
      inventory: async () => { calls += 1; return ok([entry(11, OTHER)]); },
    });
    expect((await guard('0.3.7')).kind).toBe('allow');
    expect(calls).toBe(0);
    expect((await guard('0.3.5')).kind).toBe('blocked');
    expect(calls).toBe(1);
  });

  it('turns a throwing inventory into unknown instead of propagating', async () => {
    const guard = createLegacyUpgradeGuard({
      appExePath: APP,
      inventory: async () => { throw new Error('powershell missing'); },
    });
    const verdict = await guard('0.3.5');
    expect(verdict.kind).toBe('unknown');
  });
});

describe('D-357 · inventory adapter (pure parts)', () => {
  it('parses a well-formed payload, including an unreadable path', () => {
    const parsed = parseProcessInventory(JSON.stringify([
      { pid: 1, name: 'YTVDLT.exe', path: 'C:\\a\\YTVDLT.exe' },
      { pid: 2, name: 'YTVDLT.exe', path: null },
    ]));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('unreachable');
    expect(parsed.processes[0]?.executablePath).toBe('C:\\a\\YTVDLT.exe');
    expect(parsed.processes[1]?.executablePath).toBeNull();
  });

  it('rejects anything it cannot trust', () => {
    expect(parseProcessInventory('').ok).toBe(false);
    expect(parseProcessInventory('not json').ok).toBe(false);
    expect(parseProcessInventory('[{"pid":"1","name":"a","path":null}]').ok).toBe(false);
    expect(parseProcessInventory('[{"pid":1,"path":"C:\\\\a.exe"}]').ok).toBe(false);
    expect(parseProcessInventory('[{"pid":1,"name":"a","path":42}]').ok).toBe(false);
  });

  it('queries CIM, never Get-Process', () => {
    const script = buildProcessInventoryScript();
    expect(script).toContain('Get-CimInstance Win32_Process');
    expect(script).not.toContain('Get-Process');
    expect(script).toContain('ConvertTo-Json');
  });

  it('reports a spawn failure instead of an empty inventory', async () => {
    const inventory = createCimProcessInventory({
      spawn: () => { throw new Error('ENOENT'); },
    });
    const result = await inventory();
    expect(result.ok).toBe(false);
  });

  it('turns a non-zero PowerShell exit into {ok:false} — never an empty inventory', async () => {
    const inventory = createCimProcessInventory({
      spawn: () => {
        let stderrListener: ((chunk: Buffer) => void) | null = null;
        let closeListener: ((code: number | null) => void) | null = null;
        return {
          stdout: { on: () => undefined },
          stderr: {
            on: (event: 'data', listener: (chunk: Buffer) => void) => {
              if (event === 'data') stderrListener = listener;
            },
          },
          on: (event: 'error' | 'close', listener: (code?: number | null) => void) => {
            if (event === 'close') closeListener = listener as (code: number | null) => void;
            setImmediate(() => {
              stderrListener?.(Buffer.from('WMI outage'));
              closeListener?.(2);
            });
          },
          kill: () => undefined,
        };
      },
    });
    const result = await inventory();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.reason).toContain('WMI outage');
  });
});

describe('D-357 · real Windows inventory', () => {
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

  function exeCopy(dir: string): string {
    const target = join(dir, 'YTVDLT.exe');
    if (!existsSync(target)) {
      try { linkSync(process.execPath, target); } catch { copyFileSync(process.execPath, target); }
    }
    return target;
  }

  it('sees an instance in another directory and blocks a legacy upgrade', async () => {
    if (process.platform !== 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'ytvdlt-legacy-guard-'));
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const exeA = exeCopy(dirA);
    const exeB = exeCopy(dirB);
    const mine = spawn(exeA, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true });
    const other = spawn(exeB, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true });
    try {
      await sleep(1200);
      const guard = createLegacyUpgradeGuard({
        appExePath: exeA,
        inventory: createCimProcessInventory(),
      });

      // 0.3.5 + a live instance elsewhere → refuse, and name it.
      const blocked = await guard('0.3.5');
      expect(blocked.kind).toBe('blocked');
      if (blocked.kind !== 'blocked') throw new Error('unreachable');
      expect(blocked.otherInstances.some((path) => path.toLowerCase() === exeB.toLowerCase())).toBe(true);
      // Our own process and its same-path siblings are never "other".
      expect(blocked.otherInstances.some((path) => path.toLowerCase() === exeA.toLowerCase())).toBe(false);

      // The fixed version is not restricted at all.
      expect((await guard('0.3.7')).kind).toBe('allow');

      // Once OUR other instance is gone it must no longer be reported. The
      // machine may still hold an unrelated YTVDLT.exe from another suite,
      // which the guard is right to keep blocking on; the "no other instance
      // ⇒ allow" rule itself is pinned by the verdict table above.
      other.kill();
      await sleep(1500);
      const after = await guard('0.3.5');
      const others = after.kind === 'blocked'
        ? after.otherInstances.map((path) => path.toLowerCase())
        : [];
      expect(others).not.toContain(exeB.toLowerCase());
    } finally {
      try { mine.kill(); } catch { /* ignore */ }
      try { other.kill(); } catch { /* ignore */ }
      try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);
});
