/**
 * §6.1 (D-358) · data-directory resolution: NSIS vs Portable vs Development.
 *
 * NSIS installs always use `%APPDATA%\YTVDLT` (even in a writable folder);
 * only the portable target (explicit `PORTABLE_EXECUTABLE_DIR`) may keep data
 * beside the exe, with a recorded AppData fallback when that folder is
 * read-only. Dev builds keep the historical AppData location.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createNodeProbePort, resolveDataDir, type DataDirOptions, type ProbePort,
} from '../../apps/desktop/src/main/data-dir.js';

interface FakeProbe extends ProbePort {
  readonly writes: string[];
  readonly removals: string[];
}

function fakeProbe(behaviour: { failWrite?: boolean; failUnlink?: boolean } = {}): FakeProbe {
  const writes: string[] = [];
  const removals: string[] = [];
  return {
    writes,
    removals,
    async writeTextAtomic(path: string) {
      if (behaviour.failWrite === true) throw new Error('EACCES: permission denied');
      writes.push(path);
    },
    async unlink(path: string) {
      if (behaviour.failUnlink === true) throw new Error('EBUSY');
      removals.push(path);
    },
    async exists(path: string) {
      return writes.includes(path) && !removals.includes(path);
    },
  };
}

const APPDATA_DIR = 'C:/Users/leo/AppData/Roaming/YTVDLT';
const PORTABLE_DIR = 'D:/Tools/YTVDLT';

const packaged = (overrides: Partial<DataDirOptions> = {}): DataDirOptions => ({
  exeDir: 'C:/Program Files/YTVDLT',
  fallbackDir: APPDATA_DIR,
  isPackaged: true,
  portableDir: null,
  ...overrides,
});

describe('data dir · NSIS installs always use AppData (§6.1-1/2/7)', () => {
  it('ignores a writable install directory (NSIS installed into a user-writable path)', async () => {
    const probe = fakeProbe();
    const result = await resolveDataDir(
      packaged({ exeDir: 'C:/Users/leo/AppData/Local/Programs/YTVDLT' }),
      probe,
    );
    expect(result.mode).toBe('appdata');
    expect(result.dataDir).toBe(APPDATA_DIR);
    expect(result.writable).toBe(true);
    expect(result.reason).toContain('NSIS');
    // The write probe is never attempted for an NSIS install: a successful
    // probe must not be able to promote the install dir into portable mode.
    expect(probe.writes).toEqual([]);
  });

  it('uses AppData when installed under Program Files', async () => {
    const probe = fakeProbe();
    const result = await resolveDataDir(packaged({ exeDir: 'C:/Program Files/YTVDLT' }), probe);
    expect(result.mode).toBe('appdata');
    expect(result.dataDir).toBe(APPDATA_DIR);
    expect(result.configDir).toBe(join(APPDATA_DIR, 'config'));
    expect(result.logsDir).toBe(join(APPDATA_DIR, 'logs'));
    expect(probe.writes).toEqual([]);
  });

  it('never lets a write-probe success classify an NSIS install as portable', async () => {
    for (const portableDir of [undefined, null, '', '   ']) {
      const probe = fakeProbe();
      const result = await resolveDataDir(packaged({ portableDir }), probe);
      expect(result.mode).toBe('appdata');
      expect(result.dataDir).toBe(APPDATA_DIR);
      expect(probe.writes).toEqual([]);
    }
  });
});

describe('data dir · Portable identifies itself via PORTABLE_EXECUTABLE_DIR (§6.1-3/4/5)', () => {
  it('uses the portable directory when it accepts the write probe', async () => {
    const probe = fakeProbe();
    const result = await resolveDataDir(packaged({ exeDir: PORTABLE_DIR, portableDir: PORTABLE_DIR }), probe);
    expect(result.mode).toBe('portable');
    expect(result.writable).toBe(true);
    expect(result.dataDir).toBe(PORTABLE_DIR);
    expect(result.configDir).toBe(join(PORTABLE_DIR, 'config'));
    expect(result.logsDir).toBe(join(PORTABLE_DIR, 'logs'));
    expect(result.reason).toContain('便携');
    expect(probe.writes).toEqual([join(PORTABLE_DIR, '.ytvdlt-write-probe')]);
    expect(probe.removals).toEqual(probe.writes);
  });

  it('falls back to AppData safely and records the reason when the portable dir is read-only', async () => {
    const probe = fakeProbe({ failWrite: true });
    const result = await resolveDataDir(packaged({ exeDir: PORTABLE_DIR, portableDir: PORTABLE_DIR }), probe);
    expect(result.mode).toBe('portable-fallback');
    expect(result.writable).toBe(false);
    expect(result.dataDir).toBe(APPDATA_DIR);
    expect(result.reason).toContain('EACCES');
    expect(result.reason).toContain('回退');
    expect(probe.removals).toEqual([]);
  });

  it('stays portable when only the cleanup unlink fails', async () => {
    const probe = fakeProbe({ failUnlink: true });
    const result = await resolveDataDir(packaged({ exeDir: PORTABLE_DIR, portableDir: PORTABLE_DIR }), probe);
    expect(result.mode).toBe('portable');
    expect(result.dataDir).toBe(PORTABLE_DIR);
  });

  it('honours a custom probe file name inside the portable directory', async () => {
    const probe = fakeProbe();
    await resolveDataDir(
      packaged({ exeDir: 'D:/apps', portableDir: 'D:/apps', probeFileName: '.portable-check' }),
      probe,
    );
    expect(probe.writes).toEqual([join('D:/apps', '.portable-check')]);
  });
});

describe('data dir · development builds (§6.1-6)', () => {
  it('keeps the historical %APPDATA% location and never probes the exe dir', async () => {
    const probe = fakeProbe();
    const result = await resolveDataDir(packaged({ isPackaged: false, exeDir: 'C:/repo' }), probe);
    expect(result.mode).toBe('development');
    expect(result.dataDir).toBe(APPDATA_DIR);
    expect(probe.writes).toEqual([]);
  });

  it('stays on AppData even if PORTABLE_EXECUTABLE_DIR leaks into a dev shell', async () => {
    const probe = fakeProbe();
    const result = await resolveDataDir(
      packaged({ isPackaged: false, exeDir: 'C:/repo', portableDir: 'C:/repo' }),
      probe,
    );
    expect(result.mode).toBe('development');
    expect(result.dataDir).toBe(APPDATA_DIR);
    expect(probe.writes).toEqual([]);
  });
});

describe('data dir · mode, reason and paths stay consistent (§6.1-8)', () => {
  it('maps every mode to one data root, one writable flag and a non-empty reason', async () => {
    const cases = [
      { options: packaged(), mode: 'appdata', dir: APPDATA_DIR, writable: true, keyword: 'NSIS' },
      {
        options: packaged({ exeDir: PORTABLE_DIR, portableDir: PORTABLE_DIR }),
        mode: 'portable', dir: PORTABLE_DIR, writable: true, keyword: 'portable',
      },
      {
        options: packaged({ exeDir: PORTABLE_DIR, portableDir: PORTABLE_DIR }),
        mode: 'portable-fallback', dir: APPDATA_DIR, writable: false, keyword: '回退',
      },
      {
        options: packaged({ isPackaged: false }), mode: 'development', dir: APPDATA_DIR,
        writable: true, keyword: 'dev',
      },
    ] as const;
    for (const item of cases) {
      const probe = fakeProbe({ failWrite: item.mode === 'portable-fallback' });
      const result = await resolveDataDir(item.options, probe);
      expect(result.mode).toBe(item.mode);
      expect(result.dataDir).toBe(item.dir);
      expect(result.writable).toBe(item.writable);
      expect(result.configDir).toBe(join(item.dir, 'config'));
      expect(result.logsDir).toBe(join(item.dir, 'logs'));
      expect(result.reason).toContain(item.keyword);
    }
  });
});

describe('data dir · real probe adapter', () => {
  it('writes then deletes a real file in a temp directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-probe-'));
    const probe = createNodeProbePort();
    const target = join(dir, '.ytvdlt-write-probe');
    await probe.writeTextAtomic(target, 'ok');
    expect(await probe.exists(target)).toBe(true);
    await probe.unlink(target);
    expect(await probe.exists(target)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});
