/**
 * P8 8C (D-308) · app-update-artifacts — the file-artifact helpers of the
 * update chain, extracted verbatim from `app-update-service.ts`
 * (safeFileName / sidecar / isolateFile / installBaseline).
 *
 * The state-machine behaviours that consume them (cache reuse gate, publish,
 * install gating) stay pinned in app-update-service.test.ts /
 * app-update-service-cache.test.ts; here the helpers are exercised directly.
 * The sidecar round-trip and the isolation move use a real OS temp scratch
 * dir (self-owned, best-effort cleanup per the D-181 rmScratch discipline);
 * everything else is pure.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  installBaseline, isolateFile, readSidecar, safeFileName, sidecarPath, writeSidecar,
} from '../../apps/desktop/src/main/app-update-artifacts.js';
import type { AppReleaseAsset } from '@ytvdlt/shared';

const GOOD_HASH = 'a'.repeat(64);
const asset = (digest: string | null): AppReleaseAsset => ({
  name: 'YTVDLT Setup 0.3.4.exe', size: 1, downloadUrl: 'https://example.org/x',
  sha256: digest,
}) as AppReleaseAsset;

const scratchRoots: string[] = [];
afterAll(async () => {
  // Best-effort cleanup of the self-owned scratch dirs; a failure here must
  // never fail the suite (D-181 rmScratch discipline).
  for (const root of scratchRoots) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ytvdlt-update-artifacts-'));
  scratchRoots.push(dir);
  return dir;
}

describe('P8 8C · safeFileName — asset names come from JSON; never a path', () => {
  it('keeps a normal installer name untouched', () => {
    expect(safeFileName('YTVDLT Setup 0.3.4.exe')).toBe('YTVDLT Setup 0.3.4.exe');
  });

  it('rewrites every path-hostile character to an underscore and trims', () => {
    expect(safeFileName('a\\b/c:d*e?f"g<h>i|j.exe')).toBe('a_b_c_d_e_f_g_h_i_j.exe');
    expect(safeFileName('  spaced  name.exe  ')).toBe('spaced  name.exe');
  });

  it('falls back to the canonical installer name for empty / dot names', () => {
    expect(safeFileName('')).toBe('YTVDLT-Setup.exe');
    expect(safeFileName('   ')).toBe('YTVDLT-Setup.exe');
    expect(safeFileName('.')).toBe('YTVDLT-Setup.exe');
    expect(safeFileName('..')).toBe('YTVDLT-Setup.exe');
    // Dots INSIDE a real name are never rewritten (app-update-cleanup.test.ts pins this too).
    expect(safeFileName('YTVDLT.Setup.0.3.4.exe')).toBe('YTVDLT.Setup.0.3.4.exe');
  });
});

describe('P8 8C · sidecar — the D-104/D-219 diagnostic record (never a trust root)', () => {
  it('sidecarPath appends .sha256', () => {
    expect(sidecarPath(join('C:', 'updates', 'YTVDLT-Setup.exe'))).toBe(join('C:', 'updates', 'YTVDLT-Setup.exe') + '.sha256');
  });

  it('write → read round-trip: lowercased hex, newline terminated', async () => {
    const dir = await scratch();
    const target = join(dir, 'installer.exe');
    await writeSidecar(target, GOOD_HASH.toUpperCase());
    expect(await readFile(`${target}.sha256`, 'utf8')).toBe(`${GOOD_HASH}\n`);
    expect(await readSidecar(target)).toBe(GOOD_HASH);
  });

  it('a non-hex or wrong-length sidecar reads as null', async () => {
    const dir = await scratch();
    const target = join(dir, 'installer.exe');
    await writeSidecar(target, 'zz'.repeat(32));
    expect(await readSidecar(target)).toBeNull();
    await writeSidecar(target, GOOD_HASH.slice(0, 63));
    expect(await readSidecar(target)).toBeNull();
  });

  it('a missing sidecar is a quiet null, never a throw', async () => {
    const dir = await scratch();
    expect(await readSidecar(join(dir, 'never-written.exe'))).toBeNull();
  });
});

describe('P8 8C · isolateFile — move aside, never delete (D-318: honest result)', () => {
  it('renames the suspect aside and reports moved=true', async () => {
    const dir = await scratch();
    const target = join(dir, 'installer.exe');
    await writeFile(target, 'MZ-installer-bytes', 'utf8'); // a real installer file to move
    const isolated = await isolateFile(target, 'checksum-mismatch');
    expect(isolated.moved).toBe(true);
    expect(isolated.path.startsWith(`${target}.checksum-mismatch-`)).toBe(true);
    await expect(readFile(target, 'utf8')).rejects.toThrow();
    // The bytes live on under the isolated name — support can still inspect.
    expect(await readFile(isolated.path, 'utf8')).toBe('MZ-installer-bytes');
  });

  it('a missing target is reported as moved=false — never a fake path', async () => {
    const dir = await scratch();
    const target = join(dir, 'never-existed.exe');
    const isolated = await isolateFile(target, 'rejected');
    expect(isolated.moved).toBe(false);
    expect(isolated.path.startsWith(`${target}.rejected-`)).toBe(true);
    // The caller must say "still at the original path"; that path is absent here.
    await expect(readFile(target, 'utf8')).rejects.toThrow();
  });
});

describe('P8 8C · installBaseline — the D-219/D-253 NO-third-leg trust chain', () => {
  it('verified bytes win over the published digest', () => {
    expect(installBaseline(GOOD_HASH, asset('b'.repeat(64)))).toBe(GOOD_HASH);
  });

  it('the PUBLISHED digest is the root that holds when no verified hash was recorded', () => {
    expect(installBaseline(null, asset('b'.repeat(64)))).toBe('b'.repeat(64));
  });

  it('no verified hash and no published digest → null (install gate fails closed)', () => {
    expect(installBaseline(null, asset(null))).toBeNull();
    expect(installBaseline(null, null)).toBeNull();
    expect(installBaseline(null, {} as AppReleaseAsset)).toBeNull();
  });
});
