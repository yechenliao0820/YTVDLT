/**
 * Acceptance · shared plumbing (D-314, move-only extraction from
 * `scripts/acceptance.mjs`): repo paths, report readers, evidence collection,
 * the guard-mitigation registry, the milestone-report writer and the frozen
 * guards that BOTH M3 and M4 call.
 */
import { readFile, writeFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runVitestGuarded } from '../lib/vitest-run.mjs';
import { checkFrozen } from '../frozen-gate.mjs';

// D-314: this file lives one level deeper than the old single-file script
// (scripts/acceptance/), so ROOT takes three dirnames to reach the repo root.
export const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const REPORTS = join(ROOT, 'reports');
export const COVERAGE = join(ROOT, 'coverage');

export async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}
export async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

/**
 * D-203…D-207 验收轮（A-D206 计数语义）：skipped / pending / todo 不计入
 * failed。依据：win-fs-link-security 的 5 个能力门用例（文件符号链接
 * EPERM、UNC 管理员共享不可稳定构造）在无开发者模式的本地机上显式
 * ctx.skip（带 reason，可数可见）——那是"能力缺席"的诚实登记，不是安全
 * 断言失败；把它们计成 failed 会让本地 M5 门永远红。安全强度不因此下降：
 * CI（windows-latest 管理员 runner）上这些用例必须全部执行，skipped=0 由
 * Security suite 步骤的 scripts/check-security-suite-results.mjs 强制
 * （skipped>0 → exit 1，不许放宽）；本地跳过面本身由套件 C-1 用例钉住
 * （只允许来自能力判定，reason 可追溯）。skipped 计数单独返回并在断言
 * actual 里显式展示，绝不静默。
 */
export function findTestCount(results, patterns) {
  if (!results || !Array.isArray(results.testResults)) return { total: 0, failed: 0, skipped: 0 };
  let total = 0;
  let failed = 0;
  let skipped = 0;
  for (const file of results.testResults) {
    const name = String(file.name ?? '');
    if (!patterns.some((p) => name.includes(p))) continue;
    for (const assertion of file.assertionResults ?? []) {
      total += 1;
      if (assertion.status === 'skipped' || assertion.status === 'pending' || assertion.status === 'todo') {
        skipped += 1;
      } else if (assertion.status !== 'passed') {
        failed += 1;
      }
    }
  }
  return { total, failed, skipped };
}

/** Real per-step timings (ms), attributed to each assertion's durationMs. */
export const STEP_MS = { vitest: 0, layering: 0, runtime: 0, u3: 0, docs: 0 };
/**
 * Disclosed environment mitigations (DECISIONS D-29 / B0 D-31).
 * B0: this is now an ARRAY OF STRUCTURED OBJECTS (full runVitestGuarded
 * mitigation: originalStatus / runId / startedAt / evidenceMtime /
 * coverageMinimum / reasons), never a bare marker string.
 * Empty on clean hosts.
 */
export const GUARD_MITIGATIONS = [];

/** Clamp to a non-zero integer millisecond measurement. */
export function elapsedMs(startedAt) {
  return Math.max(1, Math.round(performance.now() - startedAt));
}

/**
 * Produce REAL evidence (not hand-written) by running the full L0+L1+L2 suite
 * with the JSON reporter + v8 coverage, then refresh the runtime/U3/layering
 * reports. Every spawn uses argv[] + shell:false + windowsHide:true.
 */
export function collectEvidence() {
  const vitestCli = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  const run = (scriptArgs) => spawnSync(process.execPath, scriptArgs, {
    cwd: ROOT,
    shell: false,
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env },
  });

  const vitestStart = performance.now();
  const vitestResult = runVitestGuarded(
    [vitestCli, 'run',
      '--reporter=json', `--outputFile=${join(REPORTS, 'vitest-results.json')}`,
      '--coverage'],
    ROOT,
  );
  STEP_MS.vitest = elapsedMs(vitestStart);
  if (vitestResult.mitigation !== null && vitestResult.mitigation !== undefined) {
    GUARD_MITIGATIONS.push({ ...vitestResult.mitigation, milestone: 'M1', collector: 'collectEvidence' });
  }
  if ((vitestResult.status ?? 1) !== 0) {
    console.error('[acceptance] evidence collection: vitest suite failed');
    return false;
  }

  const extras = [
    ['layering', 'scripts/check-layering.mjs', ['--json']],
    ['runtime', 'scripts/check-runtime.mjs', ['--json']],
    ['u3', 'scripts/u3-verify.mjs', ['--json']],
  ];
  for (const [key, script, args] of extras) {
    const stepStart = performance.now();
    const result = run([join(ROOT, script), ...args]);
    STEP_MS[key] = elapsedMs(stepStart);
    if ((result.status ?? 1) !== 0) {
      console.error(`[acceptance] evidence collection: ${script} failed`);
      return false;
    }
  }
  return true;
}


export async function writeMilestoneReports(milestone, report) {
  const key = String(milestone).toLowerCase();
  const body = `${JSON.stringify(report, null, 2)}\n`;
  const perMilestone = join(REPORTS, `acceptance-report-${key}.json`);
  await writeFile(perMilestone, body, 'utf8');
  await writeFile(join(REPORTS, 'acceptance-report.json'), body, 'utf8');
  const indexPath = join(REPORTS, 'acceptance-index.json');
  let index = {};
  try { index = JSON.parse(await readFile(indexPath, 'utf8')); } catch { index = {}; }
  const summary = {
    path: `reports/acceptance-report-${key}.json`,
    generatedAt: report.generatedAt,
    allGreen: report.allGreen === true,
    passed: report.passed,
    total: report.assertionCount,
  };
  index.latest = { milestone, ...summary };
  index.milestones = { ...(index.milestones ?? {}), [milestone]: summary };
  await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  return perMilestone;
}

function gitRun(args) {
  return spawnSync('git', args, {
    cwd: ROOT, shell: false, windowsHide: true, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env },
  });
}

/** Compare a frozen block against HEAD via a REAL `git show` command. */
export function frozenBlocksIdentical() {
  const normalize = (text) => String(text).replace(/\r\n/g, '\n');
  const emRe = /const EXPECTED_MINIMAL: readonly string\[\] = \[[\s\S]*?\n\];/;
  const fcRe = /export const DOWNLOAD_ARGV_FROZEN_ORDER: readonly string\[\] = \[[\s\S]*?\] as const;/;
  const emWork = normalize(readFileSync(join(ROOT, 'tests', 'unit', 'argv-builder-download.test.ts'), 'utf8'));
  const fcWork = normalize(readFileSync(join(ROOT, 'packages', 'engine-ytdlp', 'src', 'argv-builder-download.ts'), 'utf8'));
  const emHeadRun = gitRun(['show', 'HEAD:tests/unit/argv-builder-download.test.ts']);
  const fcHeadRun = gitRun(['show', 'HEAD:packages/engine-ytdlp/src/argv-builder-download.ts']);
  if (emHeadRun.status !== 0 || fcHeadRun.status !== 0) return false;
  const emHead = normalize(emHeadRun.stdout ?? '');
  const fcHead = normalize(fcHeadRun.stdout ?? '');
  const emA = emRe.exec(emWork); const emB = emRe.exec(emHead);
  const fcA = fcRe.exec(fcWork); const fcB = fcRe.exec(fcHead);
  return emA !== null && emB !== null && fcA !== null && fcB !== null
    && emA[0] === emB[0] && fcA[0] === fcB[0];
}

/** Last frozen-gate verdict, surfaced in the gate `actual` field (D-61). */
export let FROZEN_VERDICT = { ok: true, reasons: [], stats: { removedPackages: [], addedPackages: [], versionChanges: 0 } };

/**
 * Frozen-file guard (D-50 + D-61 option A).
 *
 * request.ts must be byte-identical; package.json may only gain the two
 * allow-listed packaging dependencies; the lockfile must not lose a package or
 * an importer declaration. The old blanket `git diff` check is gone — see
 * `scripts/frozen-gate.mjs` for why (a real install re-resolves transitives).
 */
export function frozenFilesUntouched() {
  const showHead = (path) => {
    const run = gitRun(['show', `HEAD:${path}`]);
    return run.status === 0 ? (run.stdout ?? '') : null;
  };
  const diffFor = (path) => {
    const run = gitRun(['diff', 'HEAD', '--', path]);
    return run.status === 0 ? (run.stdout ?? '') : null;
  };

  const coreDiff = diffFor('packages/shared/src/request.ts');
  const lockDiff = diffFor('pnpm-lock.yaml');
  const pkgHeadText = showHead('package.json');
  const lockHead = showHead('pnpm-lock.yaml');
  if (coreDiff === null || pkgHeadText === null) return false;

  const pkgWorkText = readFileSync(join(ROOT, 'package.json'), 'utf8');
  let pkgHead;
  let pkgWork;
  try {
    pkgHead = JSON.parse(pkgHeadText);
    pkgWork = JSON.parse(pkgWorkText);
  } catch {
    FROZEN_VERDICT = { ok: false, reasons: ['package.json 无法解析为 JSON'], stats: { removedPackages: [], addedPackages: [], versionChanges: 0 } };
    return false;
  }

  const verdict = checkFrozen({
    coreDiff,
    pkgHead,
    pkgWork,
    lockHead,
    lockWork: readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8'),
    lockDiff: lockDiff ?? '',
  });

  // `ytvdltPlannedDependencies` is a registry of NOT-installed future deps;
  // it is not an installed dependency and must not be mistaken for one.
  const occurrences = (pkgWorkText.match(/"test:e2e"\s*:/g) ?? []).length;
  const shapeOk = occurrences === 1 && pkgWorkText.includes('ytvdltPlannedDependencies');
  const reasons = [...verdict.reasons];
  if (!shapeOk) reasons.push('package.json 结构校验失败（test:e2e 须唯一且保留 ytvdltPlannedDependencies）');

  FROZEN_VERDICT = { ...verdict, ok: verdict.ok && shapeOk, reasons };
  return FROZEN_VERDICT.ok;
}
