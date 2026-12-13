#!/usr/bin/env node
/**
 * P1 gate · local gate orchestration (owner task book P1, D-296).
 *
 * Chains the P0 baseline gates (plus build / type / test evidence) into ONE
 * local command used to accept every later task of the P0–P9 series. No CI:
 * nothing here touches `.github`, no network access, no git fetch/pull/push —
 * every stage is a local process spawned with an argv[] (never a shell string).
 *
 *   node scripts/local-gate.mjs --quick
 *     typecheck → build-desktop → check-layering → frozen-gate →
 *     check-file-size → check-import-cycles → check-release
 *   node scripts/local-gate.mjs --full
 *     quick + tests (run-tests all --coverage, the package.json `test`
 *     command) + coverage-ratchet (P9: coverage vs the committed baseline —
 *     no per-group drop > 0.5pp, no 0%-covered new file) + integration
 *     (run-tests integration) + e2e (run-e2e --negative-checks) +
 *     FINAL SEAL (P9 owner task book, D-309): check-file-size /
 *     check-import-cycles / check-release re-run as the LAST blocking items.
 *     The owner's six blocking checks for --full are: npm test (= the tests
 *     stage), run-tests integration, run-e2e --negative-checks, and the three
 *     tree-consistency gates re-sealed after the whole suite so the run can
 *     never end green on an inconsistent tree. The quick prefix keeps the
 *     three gates in their P1 positions, so they run early (fast feedback)
 *     AND last (final seal).
 *
 * Deviations from the task-book wording, recorded on purpose (D-296):
 *   - "pnpm typecheck": turbo needs the pnpm binary, which does not exist on
 *     this machine — the stage runs the five tsconfigs directly, the exact
 *     command each package's own `typecheck` script carries.
 *   - "check-release --check": scripts/check-release.mjs accepts only
 *     --version / --latest-yml; an unknown flag would be silently ignored,
 *     so the stage calls it bare instead of passing a no-op flag.
 *   - "npm test": there is no npm on this machine — the stage spawns the
 *     same command the package.json `test` script carries.
 *   - e2e needs a headless Chrome; when scripts/lib/find-browser.mjs finds
 *     none, the stage is SKIPped (status "skip", guidance in the report) —
 *     never a fake pass.
 *
 * Fail-fast: stages run serially; the first failing stage stops the run and
 * the remaining stages are recorded as notRun. Every completed run writes
 * reports/local-gate.json (reports/ is gitignored).
 *
 * Child environment (manual §9 pitfall 45): http(s)_proxy is forced to a dead
 * value and NO_PROXY covers loopback — yt-dlp (Python) otherwise reads the
 * Windows registry proxy and routes the integration fixture traffic through
 * it, faking 502 failures. The gate is offline by contract (no child needs a
 * real proxy), so the override also enforces the no-network constraint rather
 * than merely hoping for it.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { resolveBrowserExecutable, resolveVersionPolicy } from './lib/find-browser.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPORT_FILE = join(ROOT, 'reports', 'local-gate.json');

const TYPECHECK_PACKAGES = [
  'packages/shared', 'packages/core', 'packages/engine-ytdlp', 'packages/ui', 'apps/desktop',
];
const NODE = process.execPath;

const argv = process.argv.slice(2);
const wantsQuick = argv.includes('--quick');
const wantsFull = argv.includes('--full');
if (wantsQuick === wantsFull) {
  console.error('[local-gate] usage: node scripts/local-gate.mjs --quick | --full (exactly one)');
  process.exit(2);
}
const mode = wantsQuick ? 'quick' : 'full';

/** Pitfall-45 env: no child of this offline gate may route through a proxy. */
function childEnv() {
  return {
    ...process.env,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
    http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  };
}

/**
 * Spawn one local command; output streams through (stdio inherit) so the
 * operator sees the failing stage's own diagnostics. Resolves with exit
 * evidence, never throws.
 */
function runCommand(args) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(NODE, args, {
      cwd: ROOT, shell: false, windowsHide: true, stdio: 'inherit', env: childEnv(),
    });
    child.on('error', (error) => resolve({
      exitCode: null, error: error.message,
      durationMs: Math.max(1, Math.round(performance.now() - started)),
    }));
    child.on('exit', (code) => resolve({
      exitCode: code, error: null,
      durationMs: Math.max(1, Math.round(performance.now() - started)),
    }));
  });
}

/** Five sequential `tsc --noEmit` runs; the first failing tsconfig ends the stage. */
async function runTypecheck() {
  for (const pkg of TYPECHECK_PACKAGES) {
    const verdict = await runCommand([
      'node_modules/typescript/bin/tsc', '--noEmit', '-p', `${pkg}/tsconfig.json`,
    ]);
    if (verdict.exitCode !== 0 || verdict.error !== null) {
      return {
        pass: false, exitCode: verdict.exitCode,
        note: `${pkg} tsc failed${verdict.error ? `: ${verdict.error}` : ''}`,
      };
    }
  }
  return { pass: true, exitCode: 0, note: `${TYPECHECK_PACKAGES.length}/5 tsconfigs clean` };
}

function commandStage(name, args, passNote) {
  return async () => {
    const verdict = await runCommand(args);
    const pass = verdict.exitCode === 0 && verdict.error === null;
    return {
      pass, exitCode: verdict.exitCode,
      note: pass ? passNote : (verdict.error ?? `exit code ${verdict.exitCode}`),
    };
  };
}

/** E2E stage: SKIP (with the discovery guidance) when no browser is found. */
function e2eStage() {
  return async () => {
    const policy = resolveVersionPolicy();
    const browser = resolveBrowserExecutable({ expectedVersion: policy.expected });
    if (browser.path === null) {
      return {
        skip: true, pass: true, exitCode: null,
        note: `SKIP — no headless browser found; e2e was NOT executed (first guidance line: ${browser.guidance.split('\n')[0]})`,
        guidance: browser.guidance,
      };
    }
    const verdict = await runCommand(['scripts/run-e2e.mjs', '--negative-checks']);
    const pass = verdict.exitCode === 0 && verdict.error === null;
    return {
      pass, exitCode: verdict.exitCode,
      note: pass
        ? `browser=${relative(ROOT, browser.path) || browser.path} (source=${browser.source})`
        : (verdict.error ?? `exit code ${verdict.exitCode}`),
    };
  };
}

const QUICK_STAGES = [
  {
    name: 'typecheck', command: 'node node_modules/typescript/bin/tsc --noEmit -p <pkg>/tsconfig.json ×5',
    run: runTypecheck,
  },
  {
    name: 'build-desktop', command: 'node scripts/build-desktop.mjs',
    run: commandStage('build-desktop', ['scripts/build-desktop.mjs'], 'main + preload bundled, renderer copied'),
  },
  {
    name: 'check-layering', command: 'node scripts/check-layering.mjs',
    run: commandStage('check-layering', ['scripts/check-layering.mjs'], '0 violations expected'),
  },
  {
    // 2026-12-13: 渲染层是经典脚本，语法错误的表现是「整段静默不执行」——
    // 0.3.6 的 release-notes.js 少一个 `{`，设置页更新说明整块失效而所有门禁全绿。
    name: 'check-ui-syntax', command: 'node scripts/check-ui-syntax.mjs',
    run: commandStage('check-ui-syntax', ['scripts/check-ui-syntax.mjs'], 'every renderer script parses as a classic script'),
  },
  {
    name: 'frozen-gate', command: 'node scripts/frozen-gate.mjs',
    run: commandStage('frozen-gate', ['scripts/frozen-gate.mjs'], 'request.ts byte-frozen; package.json / lockfile rules pass'),
  },
  {
    name: 'check-file-size', command: 'node scripts/check-file-size.mjs',
    run: commandStage('check-file-size', ['scripts/check-file-size.mjs'], '0 violations expected'),
  },
  {
    name: 'check-import-cycles', command: 'node scripts/check-import-cycles.mjs',
    run: commandStage('check-import-cycles', ['scripts/check-import-cycles.mjs'], '0 new cycles expected'),
  },
  {
    name: 'check-release', command: 'node scripts/check-release.mjs',
    run: commandStage('check-release', ['scripts/check-release.mjs'], 'release consistency for the current version'),
  },
];

const FULL_EXTRA_STAGES = [
  {
    name: 'tests', command: 'node scripts/run-tests.mjs all --coverage (mirrors package.json "test")',
    run: commandStage('tests', ['scripts/run-tests.mjs', 'all', '--coverage'], 'unit + contract with coverage thresholds'),
  },
  {
    name: 'coverage-ratchet',
    command: 'node scripts/check-coverage-ratchet.mjs',
    run: commandStage(
      'coverage-ratchet',
      ['scripts/check-coverage-ratchet.mjs'],
      'coverage vs baseline: no per-group drop > 0.5pp, no 0%-covered new file (D-309)',
    ),
  },
  {
    name: 'integration', command: 'node scripts/run-tests.mjs integration',
    run: commandStage('integration', ['scripts/run-tests.mjs', 'integration'], 'offline integration cases (real bundled yt-dlp, 127.0.0.1 fixtures)'),
  },
  {
    name: 'e2e', command: 'node scripts/run-e2e.mjs --negative-checks',
    run: e2eStage(),
  },
  // P9 final blocking seal (owner task book P9, D-309): the LAST stages of a
  // --full run. After every test stage has executed, the three
  // tree-consistency gates re-run — the suite itself may have touched the
  // tree (build output, coverage, reports), and the run must not end green on
  // a tree whose budgets / cycle baseline / release consistency no longer
  // hold. Fail-fast keeps them blocking: the first red seal stops the run.
  {
    name: 'check-file-size-final', command: 'node scripts/check-file-size.mjs (final seal)',
    run: commandStage('check-file-size-final', ['scripts/check-file-size.mjs'], 'final seal: line budgets hold (budgets only decrease)'),
  },
  {
    name: 'check-import-cycles-final', command: 'node scripts/check-import-cycles.mjs (final seal)',
    run: commandStage('check-import-cycles-final', ['scripts/check-import-cycles.mjs'], 'final seal: no new import cycles'),
  },
  {
    // 最终章再验一次：测试/构建阶段可能写过树，语法错误必须仍为零。
    name: 'check-ui-syntax-final', command: 'node scripts/check-ui-syntax.mjs (final seal)',
    run: commandStage('check-ui-syntax-final', ['scripts/check-ui-syntax.mjs'], 'final seal: every renderer script still parses'),
  },
  {
    name: 'check-release-final', command: 'node scripts/check-release.mjs (final seal)',
    run: commandStage('check-release-final', ['scripts/check-release.mjs'], 'final seal: release consistency for the current version'),
  },
];

async function main() {
  const stages = mode === 'quick' ? QUICK_STAGES : [...QUICK_STAGES, ...FULL_EXTRA_STAGES];
  const results = [];
  let failed = false;

  console.log(`[local-gate] mode=${mode} node=${process.version} root=${ROOT}`);
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index];
    console.log(`[local-gate] === stage ${index + 1}/${stages.length}: ${stage.name} ===`);
    const started = performance.now();
    let outcome;
    try {
      outcome = await stage.run();
    } catch (error) {
      outcome = { pass: false, exitCode: null, note: `stage crashed: ${error?.stack ?? String(error)}` };
    }
    const durationMs = Math.max(1, Math.round(performance.now() - started));
    const status = outcome.skip === true ? 'skip' : (outcome.pass ? 'pass' : 'fail');
    console.log(`[local-gate] ${status.toUpperCase()} ${stage.name} (${(durationMs / 1000).toFixed(1)}s)${outcome.note ? ` — ${outcome.note}` : ''}`);
    results.push({
      name: stage.name,
      command: stage.command,
      status,
      exitCode: outcome.exitCode ?? null,
      durationMs,
      ...(outcome.note ? { note: outcome.note } : {}),
      ...(outcome.guidance ? { guidance: outcome.guidance } : {}),
    });
    if (status === 'fail') { failed = true; break; }
  }

  const notRun = failed ? stages.slice(results.length).map((stage) => stage.name) : [];
  if (notRun.length > 0) console.log(`[local-gate] fail-fast — not run: ${notRun.join(', ')}`);
  const passed = results.filter((r) => r.status === 'pass').length;
  const skipped = results.filter((r) => r.status === 'skip').length;
  const failedCount = results.filter((r) => r.status === 'fail').length;
  console.log(`[local-gate] ${failed ? 'FAIL' : 'PASS'}: ${passed} passed, ${skipped} skipped, ${failedCount} failed${notRun.length > 0 ? `, ${notRun.length} not run` : ''}`);

  try {
    mkdirSync(join(ROOT, 'reports'), { recursive: true });
    writeFileSync(REPORT_FILE, `${JSON.stringify({
      generatedAt: new Date().toISOString(),
      mode,
      node: { version: process.version, execPath: NODE },
      root: ROOT,
      proxyOverride: {
        httpProxy: 'http://127.0.0.1:9', noProxy: '127.0.0.1,localhost',
        reason: 'manual §9 pitfall 45: keep the offline gate off the system proxy (yt-dlp reads the registry proxy otherwise)',
      },
      stages: results,
      notRun,
      summary: { total: stages.length, passed, skipped, failed: failedCount, notRun: notRun.length },
      passed: !failed,
    }, null, 2)}\n`, 'utf8');
    console.log(`[local-gate] report -> ${relative(ROOT, REPORT_FILE)}`);
  } catch (error) {
    console.error(`[local-gate] could not write report: ${error.message}`);
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error(`[local-gate] fatal: ${error?.stack ?? String(error)}`);
  process.exitCode = 1;
});
