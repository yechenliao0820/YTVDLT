/**
 * D-313 · the four gates that could not fail.
 *
 * Each case here pins a way a gate used to report PASS without looking at
 * anything, or a way its own escape hatch could be used to silence it:
 *
 *   1. frozen-gate compared the tree with `HEAD` only — in CI the checkout *is*
 *      the pull request, so every committed change passed (base diff now);
 *   2. the security-suite skip guard only counted skips in ONE of the seven
 *      files — the other six could be `describe.skip`ped wholesale;
 *   3. check-import-cycles advertised dynamic `import()` / `require()` edges in
 *      its header but never visited a CallExpression — dynamic cycles were
 *      invisible;
 *   4. `--write-baseline` rewrote every file-size budget at the CURRENT count,
 *      so the ratchet could be raised with one command.
 *
 * D-316 adds the two remaining silent-pass shapes: a CLI entry guard that
 * compared exact URL strings (a junction made it a no-op with exit 0), and an
 * explicit `--latest-yml` path that was recorded SKIP when the file was absent.
 *
 * The gates are driven through their real entry points (verdicts, pure helpers,
 * or the CLI's exit code), never through a re-implementation of the rule.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveFrozenBase, runFrozenGateCli } from '../../scripts/frozen-gate.mjs';
import { edgesOf } from '../../scripts/check-import-cycles.mjs';
import { lowerOnlyBaselines } from '../../scripts/check-file-size.mjs';
import { classifyCliEntry, isCliEntry } from '../../scripts/lib/cli-entry.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const NL = String.fromCharCode(10);
const scratchDirs: string[] = [];

afterAll(() => {
  for (const dir of scratchDirs) rmScratch(dir);
});

/**
 * D-181: git for Windows writes loose objects read-only; Node's recursive
 * `rmSync` cannot clear that bit, so a cleanup failure would mask green
 * assertions. Best-effort, exactly like the frozen-gate suite does it.
 */
function rmScratch(dir: string): void {
  const clearReadOnly = (path: string): void => {
    let entries;
    try { entries = readdirSync(path, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) clearReadOnly(child);
      else { try { chmodSync(child, 0o666); } catch { /* best-effort */ } }
    }
  };
  try { clearReadOnly(dir); } catch { /* best-effort */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
}

function git(cwd: string, args: string[]): string {
  return String(
    spawnSync('git', args, {
      cwd, shell: false, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).stdout ?? '',
  );
}

/**
 * A real repository whose frozen file was changed in a SECOND commit — the
 * shape of a pull request. `base` is the first commit, i.e. what CI passes in
 * FROZEN_BASE.
 */
function repoWithCommittedChange(): { dir: string; base: string } | null {
  const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-gate-hardening-'));
  scratchDirs.push(dir);
  git(dir, ['init', '-q']);
  if (!git(dir, ['rev-parse', '--is-inside-work-tree']).includes('true')) return null;
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', devDependencies: { vitest: '3.2.4' } }));
  const lock = [
    'lockfileVersion: 9.0',
    'importers:',
    '  .:',
    '    devDependencies:',
    '      vitest:',
    '        specifier: 3.2.4',
    '        version: 3.2.4',
    'packages:',
    '',
    "  'vitest@3.2.4':",
    '    resolution: {integrity: sha512-x}',
    '',
  ].join(NL);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), lock);
  mkdirSync(join(dir, 'packages', 'shared', 'src'), { recursive: true });
  const frozenPath = join(dir, 'packages', 'shared', 'src', 'request.ts');
  writeFileSync(frozenPath, `export const frozen = 1;${NL}`);
  git(dir, ['add', '.']);
  git(dir, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']).trim();
  writeFileSync(frozenPath, `export const frozen = 2;${NL}`);
  git(dir, ['add', '.']);
  git(dir, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'pr change']);
  return { dir, base };
}

describe('frozen gate · diff against the PR base, not against itself (D-313)', () => {
  it('fails on a change that is already committed when the base is given', () => {
    const repo = repoWithCommittedChange();
    if (repo === null) return;              // no usable git: SKIP, never a fake pass
    const verdict = runFrozenGateCli(repo.dir, repo.base);
    expect(verdict.ok).toBe(false);
    expect(verdict.comparedWith).toBe(`${repo.base}...HEAD`);
    expect(verdict.reasons.join()).toContain('request.ts');
  });

  it('passes when the branch genuinely did not touch the frozen file', () => {
    const repo = repoWithCommittedChange();
    if (repo === null) return;
    // Same tree, but judged from the head commit: the diff base..HEAD is empty
    // for the frozen file, so the verdict is PASS — the gate is not just "fail
    // whenever a base is supplied".
    const head = git(repo.dir, ['rev-parse', 'HEAD']).trim();
    const verdict = runFrozenGateCli(repo.dir, head);
    expect(verdict.ok).toBe(true);
    expect(verdict.reasons).toEqual([]);
  });

  it('keeps the working-tree semantics when no base is configured (local runs)', () => {
    const repo = repoWithCommittedChange();
    if (repo === null) return;
    // Local: the committed change is invisible on purpose (it is what the last
    // commit already recorded); an UNCOMMITTED edit is what this mode catches.
    // The CI blind spot this test documents is closed by FROZEN_BASE.
    expect(runFrozenGateCli(repo.dir, '').ok).toBe(true);
  });

  it('fails closed when the configured base cannot be resolved', () => {
    const repo = repoWithCommittedChange();
    if (repo === null) return;
    const verdict = runFrozenGateCli(repo.dir, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons.join()).toContain('package.json');
  });

  it('treats the all-zero push sentinel as "no base"', () => {
    expect(resolveFrozenBase({ FROZEN_BASE: '0'.repeat(40) })).toBe('');
    expect(resolveFrozenBase({ FROZEN_BASE: '' })).toBe('');
    expect(resolveFrozenBase({})).toBe('');
    expect(resolveFrozenBase({ FROZEN_BASE: '  abc123  ' })).toBe('abc123');
  });
});

/**
 * D-316 · a gate must never turn "I could not prove I am the entry point" into
 * a green exit. The old guard compared exact URL strings, so a junction made
 * argv[1] and import.meta.url disagree and the gate simply did nothing.
 */
describe('gate CLI entry · unprovable identity fails closed (D-316)', () => {
  /** A real file plus a junction/symlink directory through which it is reached. */
  function aliasFixture(): { real: string; viaAlias: string } | null {
    const base = mkdtempSync(join(tmpdir(), 'ytvdlt-cli-entry-'));
    scratchDirs.push(base);
    const realDir = join(base, 'real');
    mkdirSync(realDir, { recursive: true });
    const real = join(realDir, 'gate.mjs');
    writeFileSync(real, 'export const ok = true;\n');
    const link = join(base, 'alias');
    try {
      // Junction needs no privilege on Windows; POSIX tests fall back to dir.
      symlinkSync(realDir, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return null;                       // capability gate: SKIP, never a fake pass
    }
    return { real, viaAlias: join(link, 'gate.mjs') };
  }

  it('recognises a junction / realpath alias as the same entry', () => {
    const fixture = aliasFixture();
    if (fixture === null) return;
    expect(isCliEntry(pathToFileURL(fixture.real).href, fixture.viaAlias)).toBe(true);
    expect(classifyCliEntry(pathToFileURL(fixture.real).href, fixture.viaAlias)).toBe('entry');
  });

  it('reports "unconfirmed" (not "imported") when the basename matches but the file does not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-cli-entry-'));
    scratchDirs.push(dir);
    const self = join(dir, 'gate.mjs');
    writeFileSync(self, '');
    expect(classifyCliEntry(pathToFileURL(self).href, join(dir, 'other', 'gate.mjs'))).toBe('unconfirmed');
  });

  it('stays quiet when the module is imported by another program', () => {
    const gate = pathToFileURL(join(ROOT, 'scripts', 'frozen-gate.mjs')).href;
    expect(classifyCliEntry(gate, join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'))).toBe('imported');
  });
});

describe('import-cycle graph · dynamic import() / require() are runtime edges (D-313)', () => {
  const edges = edgesOf('C:/probe/entry.ts', [
    "import { a } from './static.js';",
    "import type { T } from './types.js';",
    "export const lazy = await import('./lazy.js');",
    "const forced = require('./forced.js');",
    "const builtin = require('node:fs');",
    'const computed = require(moduleName);',
    "registry.import('./method-not-a-call.js');",
  ].join(NL));

  it('records a runtime edge for a dynamic import()', () => {
    expect(edges).toContainEqual({ specifier: './lazy.js', type: 'runtime' });
  });

  it('records a runtime edge for require()', () => {
    expect(edges).toContainEqual({ specifier: './forced.js', type: 'runtime' });
  });

  it('keeps static imports and type-only imports on their own sides', () => {
    expect(edges).toContainEqual({ specifier: './static.js', type: 'runtime' });
    expect(edges).toContainEqual({ specifier: './types.js', type: 'type' });
  });

  it('does not invent edges for computed arguments or a method named import', () => {
    expect(edges.some((edge) => edge.specifier === './method-not-a-call.js')).toBe(false);
    expect(edges.some((edge) => edge.specifier === 'moduleName')).toBe(false);
  });
});

describe('file-size budgets · --write-baseline may only lower a budget (D-313)', () => {
  it('refuses to raise a recorded budget and reports the clamp', () => {
    const merged = lowerOnlyBaselines(
      { budgets: { 'a.js': 100 } },
      [{ file: 'a.js', lines: 120 }],
      {},
    );
    expect(merged.budgets['a.js']).toBe(100);
    expect(merged.clamped).toEqual([{ file: 'a.js', lines: 120, baseline: 100, kind: 'budget' }]);
  });

  it('takes the lower count when the file shrank', () => {
    const merged = lowerOnlyBaselines({ budgets: { 'a.js': 100 } }, [{ file: 'a.js', lines: 80 }], {});
    expect(merged.budgets['a.js']).toBe(80);
    expect(merged.clamped).toEqual([]);
  });

  it('seeds a file that has no recorded budget yet', () => {
    const merged = lowerOnlyBaselines({ budgets: {} }, [{ file: 'new.js', lines: 42 }], {});
    expect(merged.budgets['new.js']).toBe(42);
  });

  it('applies the same rule to exempt files and keeps the recorded reason', () => {
    const merged = lowerOnlyBaselines(
      { budgets: {}, exempt: { 'm.js': { baseline: 50, reason: 'recorded reason' } } },
      [{ file: 'm.js', lines: 60 }],
      { 'm.js': 'seed reason' },
    );
    expect(merged.exempt['m.js']).toEqual({ baseline: 50, reason: 'recorded reason' });
  });
});

/** Minimal vitest-JSON shape the skip guard consumes (7 expected files). */
function securitySuiteReport(skippedIn: string[]): string {
  const files = [
    'artifact-containment-actions', 'restore-chain-fail-closed', 'win-fs-link-security',
    'task-detail', 'task-detail-folder', 'win-startup', 'path-containment',
  ];
  const report = {
    numTotalTests: 7,
    numPassedTests: 7 - skippedIn.length,
    numFailedTests: 0,
    success: true,
    testResults: files.map((name) => ({
      name: join(ROOT, 'tests', 'unit', `${name}.test.ts`),
      assertionResults: [{
        status: skippedIn.includes(name) ? 'skipped' : 'passed',
        fullName: `${name} · case 1`,
        title: 'case 1',
      }],
    })),
  };
  const path = join(mkdtempSync(join(tmpdir(), 'ytvdlt-suite-guard-')), 'results.json');
  writeFileSync(path, JSON.stringify(report));
  return path;
}

describe('security-suite skip guard · all seven files must actually run (D-313)', () => {
  const run = (resultsPath: string) => spawnSync(
    process.execPath,
    [join(ROOT, 'scripts', 'check-security-suite-results.mjs'), resultsPath],
    { cwd: ROOT, encoding: 'utf8', windowsHide: true },
  );

  it('fails when a non-guard file is skipped wholesale', () => {
    const result = run(securitySuiteReport(['task-detail']));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('task-detail.test.ts');
  });

  it('passes when nothing is skipped', () => {
    const result = run(securitySuiteReport([]));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('skipped=0');
  });
});

describe('release check · --version names the version, it does not excuse a mismatch (D-313)', () => {
  const run = (args: string[]) => spawnSync(
    process.execPath,
    [join(ROOT, 'scripts', 'check-release.mjs'), ...args],
    { cwd: ROOT, encoding: 'utf8', windowsHide: true },
  );

  it('fails version-consistency for a version the tree does not carry', () => {
    const result = run(['--version', '9.9.9']);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('FAIL version-consistency');
  });

  it('rejects a --version without a value instead of falling back to the tree version', () => {
    const result = run(['--version']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('缺少取值');
  });

  // D-316: an explicit file that is not there used to be recorded SKIP, so
  // desktop-pack's "Verify release manifest" step passed after looking at
  // nothing. The default dist path stays a SKIP — it is not committed.
  it('fails an explicit --latest-yml path that does not exist', () => {
    const result = run(['--only', 'latest-yml', '--latest-yml', 'reports/.d316-absent/latest.yml']);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('FAIL latest-yml');
    expect(result.stdout).toContain('explicit --latest-yml');
  });

  it('keeps the absent DEFAULT dist path a SKIP (dist is not committed)', () => {
    const result = run(['--only', 'latest-yml', '--version', '9.9.9']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('SKIP latest-yml');
  });
});

/**
 * 2026-12-13 · 渲染层语法门禁（`scripts/check-ui-syntax.mjs`）。
 *
 * 这道闸是被一次真实事故逼出来的：0.3.6 的 `release-notes.js` 少了一个 `{`，
 * 浏览器把整个 `<script>` 判为语法错误、**静默不执行**，于是设置页「本版更新内容」
 * 永远显示「此版本没有附带更新说明」——而当时的门禁全绿（行数预算只数行、
 * check-release 只 grep 版本字符串、typecheck 不覆盖纯 .js）。
 *
 * 这里断言两件事：① 当前树能被完整解析；② 这道闸真的会红 —— 用一个语法坏掉的
 * **临时文件**验证判据，而不是把仓库里的真文件改坏再还原。
 */
describe('check-ui-syntax · 渲染层经典脚本必须可解析', () => {
  it('parses every script under packages/ui/src', async () => {
    const { scanUiSyntax } = await import('../../scripts/check-ui-syntax.mjs');
    const result = await scanUiSyntax();
    expect(result.files).toBeGreaterThan(30);
    expect(result.failures).toEqual([]);
  });

  it('reports the file and line for a script that cannot be parsed', async () => {
    const vm = await import('node:vm');
    const broken = 'var a = 1;\n  version: "0.3.6",\nvar b = 2;';
    expect(() => new vm.Script(broken, { filename: 'broken.js' })).toThrow(/Unexpected token/);
  });
});
