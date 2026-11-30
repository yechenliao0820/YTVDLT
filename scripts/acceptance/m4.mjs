/**
 * Acceptance · M4 · 8 skeleton assertions (A-M4-01..08) + 4 original acceptance criteria.
 * (D-314, move-only extraction from `scripts/acceptance.mjs`.)
 */
import { mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runVitestGuarded } from '../lib/vitest-run.mjs';
import { writeLegacyClosure, validateLegacyClosure } from '../lib/legacy-closure.mjs';
import {
  ROOT,
  REPORTS,
  COVERAGE,
  readJson,
  exists,
  findTestCount,
  GUARD_MITIGATIONS,
  elapsedMs,
  writeMilestoneReports,
  frozenBlocksIdentical,
  FROZEN_VERDICT,
  frozenFilesUntouched,
} from './shared.mjs';
import { M3_ASSERTIONS, M3_REGRESSION_RECHECKS } from './m3.mjs';
import { M3_TEST_FILE_MAP } from './m3-data.mjs';
import { M5_ASSERTIONS } from './m5.mjs';

// ===========================================================================
// M4 · 8 skeleton assertions (A-M4-01..08) + 4 original acceptance criteria
// ===========================================================================
export const M4_ASSERTIONS = [
  { id: 'A-M4-01', layer: 'L0', subject: '7 态状态机：13 合法 / 36 非法逐条拒绝 + ordinal 优先级', tests: ['state-machine-m4', 'task-queue'], needs: ['vitest'], evidence: ['reports/vitest-results.json::state-machine-m4.test.ts', 'packages/core/src/task-queue/state-machine.ts'] },
  { id: 'A-M4-02', layer: 'L0', subject: '并发上限 3（可配 1..8）/ 自动补位 / 上限 1 严格串行', tests: ['task-queue-concurrency', 'task-queue'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-queue-concurrency.test.ts', 'packages/core/src/task-queue/task-queue.ts'] },
  { id: 'A-M4-03', layer: 'L0', subject: '快照原子写 + 强杀恢复（Running→Canceled，保留进度，可重试）', tests: ['task-recovery', 'task-host', 'task-store'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-recovery.test.ts,task-host.test.ts', 'apps/desktop/src/main/task-host.ts'] },
  { id: 'A-M4-04', layer: 'L1', subject: 'probePlaylist 真实实现 + 5 条→5 独立任务 + 并发不超限 + IPC 契约', tests: ['playlist-batch', 'playlist-batch.contract', 'download-engine.contract'], needs: ['vitest'], evidence: ['reports/vitest-results.json::playlist-batch.test.ts,playlist-batch.contract.test.ts', 'packages/core/src/playlist/batch.ts'] },
  { id: 'A-M4-05', layer: 'L0', subject: '命令模板 CRUD + 正向白名单 + 16 类恶意输入全部 CUSTOM_COMMAND_REJECTED', tests: ['command-template', 'argv-compliance'], needs: ['vitest'], evidence: ['reports/vitest-results.json::command-template.test.ts', 'packages/core/src/command-template/validate.ts'] },
  { id: 'A-M4-06', layer: 'L0', subject: '任务日志逐行缓冲 + 错误报告凭据掩码 + 详情 7 项操作', tests: ['task-detail', 'command-template'], needs: ['vitest'], evidence: ['reports/vitest-results.json::task-detail.test.ts', 'packages/core/src/task-detail/task-detail.ts'] },
  { id: 'A-M4-07', layer: 'L0', subject: '托盘四类通知 + 节流去重 + 关窗最小化 + 无 Electron 降级', tests: ['notifications'], needs: ['vitest'], evidence: ['reports/vitest-results.json::notifications.test.ts', 'apps/desktop/src/main/tray.ts,notifications.ts'] },
  { id: 'A-M4-08', layer: 'L0', subject: 'M4-0 QA 收口：legacy 证据由脚本生成且计数与同批真实运行一致', tests: ['vitest-run-guard'], needs: ['vitest', 'legacy'], evidence: ['reports/m3-legacy-closure.json', 'scripts/lib/legacy-closure.mjs'] },
  { id: 'A-M4-09', layer: 'L0', subject: '生产装配：createM4Host 接线恢复/批量入队/通知/模板/详情，五域请求由配置装配', tests: ['m4-host', 'request-builder'], needs: ['vitest'], evidence: ['reports/vitest-results.json::m4-host.test.ts,request-builder.test.ts', 'apps/desktop/src/main/m4-host.ts'] },
];

export const M4_ACCEPTANCE = [
  { id: 'M4-ACCEPT-1', layer: 'L0', subject: '① 入队 7 → 同时运行 <=3 且自动补位；上限 1 严格串行', from: 'A-M4-02' },
  { id: 'M4-ACCEPT-2', layer: 'L0', subject: '② 下载中强杀 → 重启任务仍在、显示上次进度、Canceled 且可重试', from: 'A-M4-03' },
  { id: 'M4-ACCEPT-3', layer: 'L1', subject: '③ 选 5 条 → 5 个独立任务、独立进度、并发不超限', from: 'A-M4-04' },
  { id: 'M4-ACCEPT-4', layer: 'L0', subject: '④ 模板 CRUD + argv 数组化 + 白名单，恶意输入不执行', from: 'A-M4-05' },
];

/** Real per-script collection attempt counts for the current M3 run. */
export async function runM4() {
  const started = Date.now();
  await mkdir(REPORTS, { recursive: true });
  const collect = !process.argv.includes('--no-collect');
  const STEPS = {};
  const timed = (key, fn) => {
    const t0 = performance.now();
    const result = fn();
    STEPS[key] = elapsedMs(t0);
    return result;
  };

  if (collect) {
    const vitestCli = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    const spawn = (args) => spawnSync(process.execPath, args, {
      cwd: ROOT, shell: false, windowsHide: true, stdio: 'inherit', env: { ...process.env },
    });
    const v = timed('vitest', () => runVitestGuarded(
      [vitestCli, 'run', '--reporter=json',
        `--outputFile=${join(REPORTS, 'vitest-results.json')}`, '--coverage'],
      ROOT,
    ));
    if (v.mitigation !== null && v.mitigation !== undefined) {
      GUARD_MITIGATIONS.push({ ...v.mitigation, milestone: 'M4', collector: 'runM4' });
    }
    if ((v.status ?? 1) !== 0) { console.error('[acceptance] M4: vitest failed'); process.exitCode = 1; return; }
    for (const [key, script, args] of [
      ['layering', 'scripts/check-layering.mjs', ['--json']],
      ['runtime', 'scripts/check-runtime.mjs', ['--json']],
    ]) {
      let r = timed(key, () => spawn([join(ROOT, script), ...args]));
      let attempts = 1;
      while ((r.status ?? 1) !== 0 && attempts < 3 && key === 'runtime') {
        attempts += 1;
        r = timed(`${key}:retry${attempts}`, () => spawn([join(ROOT, script), ...args]));
        STEPS[key] = (STEPS[key] ?? 0) + (STEPS[`${key}:retry${attempts}`] ?? 0);
      }
      if ((r.status ?? 1) !== 0) {
        console.error(`[acceptance] M4: ${script} failed (status=${r.status}, attempts=${attempts})`);
        process.exitCode = 1; return;
      }
    }
  }

  const readStart = performance.now();
  const vitest = await readJson(join(REPORTS, 'vitest-results.json'));
  const coverage = await readJson(join(COVERAGE, 'coverage-summary.json'));
  const layering = await readJson(join(REPORTS, 'layering.json'));
  const runtime = await readJson(join(REPORTS, 'check-runtime.json'));
  const guard = await readJson(join(REPORTS, 'vitest-guard.json'));
  if (collect && vitest !== null) await writeLegacyClosure(vitest);
  const legacy = await readJson(join(REPORTS, 'm3-legacy-closure.json'));
  const legacyProblems = validateLegacyClosure(legacy, vitest);
  STEPS.read = elapsedMs(readStart);
  if (!collect) for (const key of ['vitest', 'layering', 'runtime']) STEPS[key] = STEPS.read;

  const total = coverage?.total ?? null;
  const dims = total ? {
    lines: total.lines?.pct ?? 0, branches: total.branches?.pct ?? 0,
    functions: total.functions?.pct ?? 0, statements: total.statements?.pct ?? 0,
  } : null;
  const minCoverage = dims ? Math.min(dims.lines, dims.branches, dims.functions, dims.statements) : 0;
  const vitestGreen = Boolean(vitest && vitest.numFailedTests === 0 && vitest.numTotalTests > 0 && vitest.success === true);
  const violations = layering === null ? null
    : Array.isArray(layering.violations) ? layering.violations.length
      : typeof layering.violations === 'number' ? layering.violations
        : typeof layering.violationsCount === 'number' ? layering.violationsCount : null;
  const runtimeOk = Boolean(runtime?.allRequiredOk === true && runtime.summary?.requiredOk === 3);
  const frozenOk = timed('frozen', () => frozenBlocksIdentical());
  const lockOk = timed('lock', () => frozenFilesUntouched());

  const docsStart = performance.now();
  const decisionsText = readFileSync(join(ROOT, 'docs', 'DECISIONS.md'), 'utf8');
  const dNumbers = [...decisionsText.matchAll(/^## D-(\d+) ·/gm)].map((m) => Number(m[1]));
  const m4Decisions = dNumbers.filter((n) => n >= 46 && n <= 52);
  const decisionsOk = m4Decisions.length === 7 && m4Decisions.every((n, i) => n === 46 + i);
  const reportFiles = ['M4-0-REPORT.md', 'M4-1-REPORT.md', 'M4-2-REPORT.md', 'M4-3-REPORT.md', 'M4-4-REPORT.md', 'M4-5-REPORT.md', 'M4-6-REPORT.md'];
  const reportsPresent = [];
  for (const name of reportFiles) reportsPresent.push([name, await exists(join(ROOT, 'docs', name))]);
  const allReports = reportsPresent.every(([, present]) => present);
  const m4Report = await exists(join(ROOT, 'docs', 'M4-6-REPORT.md'))
    ? readFileSync(join(ROOT, 'docs', 'M4-6-REPORT.md'), 'utf8') : '';
  const docsOk = decisionsOk && allReports && m4Report.includes('未获甲方放行，不进入 M5');
  STEPS.docs = elapsedMs(docsStart);

  const checks = {
    vitest: vitestGreen,
    coverage: dims !== null && minCoverage >= 70,
    layering: violations === 0,
    runtime: runtimeOk,
    frozen: frozenOk,
    lock: lockOk,
    legacy: legacyProblems.length === 0,
    docs: docsOk,
  };

  const testCount = (patterns) => findTestCount(vitest, patterns ?? []);
  const fileMs = new Map();
  for (const file of vitest?.testResults ?? []) {
    const name = String(file.name ?? '').split(/[\\/]/).pop();
    fileMs.set(name, Math.max(1, Math.round(Number(file.endTime ?? 0) - Number(file.startTime ?? 0))));
  }
  const durationFor = (def) => {
    let sum = 0;
    let hits = 0;
    for (const [name, ms] of fileMs) {
      if ((def.tests ?? []).some((p) => name.includes(p))) { sum += ms; hits += 1; }
    }
    if (hits > 0) return Math.max(1, Math.round(sum));
    const keys = ['vitest'];
    if ((def.needs ?? []).includes('layering')) keys.push('layering');
    if ((def.needs ?? []).includes('runtime')) keys.push('runtime');
    if ((def.needs ?? []).includes('frozen') || (def.needs ?? []).includes('lock')) keys.push('frozen');
    if ((def.needs ?? []).includes('legacy')) keys.push('read');
    return Math.max(1, Math.round(Math.max(...keys.map((k) => STEPS[k] ?? 0), 1)));
  };

  const evaluate = (def) => {
    const reasons = [];
    let actual = '';
    if ((def.tests ?? []).length > 0) {
      const c = testCount(def.tests);
      if (!(c.total > 0 && c.failed === 0)) reasons.push(`tests ${c.failed}/${c.total} failed-or-missing`);
      actual += `${c.total} tests, ${c.failed} failed; `;
    }
    for (const need of def.needs ?? []) {
      if (checks[need] !== true) reasons.push(`check ${need}=false`);
    }
    if (def.id === 'A-M4-08' && legacyProblems.length > 0) reasons.push(`legacy: ${legacyProblems.join(' | ')}`);
    const status = reasons.length === 0 ? 'PASS' : 'FAIL';
    return {
      id: def.id, layer: def.layer, status,
      expected: def.subject,
      actual: `${actual}${status === 'PASS' ? 'all checks PASS' : reasons.join(' | ')}`.trim(),
      durationMs: durationFor(def),
      evidence: (def.evidence ?? []).join(' | '),
    };
  };

  const assertions = M4_ASSERTIONS.map(evaluate);
  const acceptance = M4_ACCEPTANCE.map((def) => {
    const source = assertions.find((a) => a.id === def.from);
    return {
      id: def.id, layer: def.layer,
      status: source?.status === 'PASS' ? 'PASS' : 'FAIL',
      expected: def.subject,
      actual: `source=${def.from} status=${source?.status ?? 'missing'}`,
      durationMs: source?.durationMs ?? 1,
      evidence: `reports/acceptance-report-m4.json::${def.from}`,
    };
  });

  const knownIds = new Set([
    ...assertions.map((a) => a.id),
    ...M3_ASSERTIONS.map((a) => a.id),
    ...M3_REGRESSION_RECHECKS.map((a) => a.id),
    'M3-GATE-b0-r2-1', 'M3-GATE-coverage', 'M3-GATE-vitest', 'M3-GATE-layering',
    'M3-GATE-runtime', 'M3-GATE-e2e', 'M3-GATE-duration', 'M3-GATE-file-coverage',
    'M3-GATE-evidence', 'M3-GATE-frozen', 'M3-GATE-docs', 'M3-GATE-b0',
    'M4-GATE-vitest', 'M4-GATE-coverage', 'M4-GATE-layering', 'M4-GATE-runtime',
    'M4-GATE-frozen', 'M4-GATE-legacy', 'M4-GATE-file-coverage', 'M4-GATE-evidence',
    'M4-GATE-duration', 'M4-GATE-docs',
    // M5 ids share the same map (M5 has its own gates; M4 only needs to know them).
    ...M5_ASSERTIONS.map((a) => a.id),
  ]);
  const seenFiles = (vitest?.testResults ?? []).map((f) => String(f.name ?? '').split(/[\\/]/).pop());
  const unmapped = seenFiles.filter((name) => !Array.isArray(M3_TEST_FILE_MAP[name]) || M3_TEST_FILE_MAP[name].length === 0);
  const badRefs = [];
  for (const [file, ids] of Object.entries(M3_TEST_FILE_MAP)) {
    for (const id of ids) if (!knownIds.has(id)) badRefs.push(`${file}->${id}`);
  }
  const fileCoverageOk = seenFiles.length > 0 && unmapped.length === 0 && badRefs.length === 0;
  const noEvidence = assertions.filter((a) => !a.evidence || a.evidence.trim().length === 0);
  const uniqueDurations = new Set(assertions.map((a) => a.durationMs)).size;
  const tooFast = assertions.filter((a) => a.durationMs <= 1);

  const gates = [
    { id: 'M4-GATE-vitest', status: checks.vitest ? 'PASS' : 'FAIL', expected: '全量 vitest 全绿', actual: vitest ? `${vitest.numTotalTests} tests, ${vitest.numFailedTests} failed` : 'missing', durationMs: durationFor({}), evidence: 'reports/vitest-results.json' },
    { id: 'M4-GATE-coverage', status: checks.coverage ? 'PASS' : 'FAIL', expected: '覆盖率四维最低 >=70%', actual: `min=${minCoverage.toFixed(2)}%`, durationMs: durationFor({}), evidence: 'coverage/coverage-summary.json' },
    { id: 'M4-GATE-layering', status: checks.layering ? 'PASS' : 'FAIL', expected: '分层守卫 0 违规', actual: `violations=${violations}`, durationMs: durationFor({ needs: ['layering'] }), evidence: 'reports/layering.json' },
    { id: 'M4-GATE-runtime', status: checks.runtime ? 'PASS' : 'FAIL', expected: '运行时 3/3 必需 OK', actual: `allRequiredOk=${runtime?.allRequiredOk}`, durationMs: durationFor({ needs: ['runtime'] }), evidence: 'reports/check-runtime.json' },
    { id: 'M4-GATE-frozen', status: checks.frozen && checks.lock ? 'PASS' : 'FAIL', expected: '冻结 argv 不变；request.ts 零改动、lock 无依赖消失（D-61）', actual: `frozen=${frozenOk} lock=${lockOk} reasons=${JSON.stringify(FROZEN_VERDICT.reasons)} versionChanges=${FROZEN_VERDICT.stats.versionChanges}`, durationMs: durationFor({ needs: ['frozen'] }), evidence: 'tests/unit/argv-builder-download.test.ts::EXPECTED_MINIMAL, scripts/frozen-gate.mjs' },
    { id: 'M4-GATE-legacy', status: checks.legacy ? 'PASS' : 'FAIL', expected: 'legacy 证据由脚本生成且计数与同批运行一致', actual: legacyProblems.length === 0 ? `${legacy.summary.total} tests` : legacyProblems.join(' | '), durationMs: durationFor({ needs: ['legacy'] }), evidence: 'reports/m3-legacy-closure.json' },
    { id: 'M4-GATE-file-coverage', status: fileCoverageOk ? 'PASS' : 'FAIL', expected: `每个测试文件映射到 >=1 断言（${seenFiles.length} files）`, actual: fileCoverageOk ? `${Object.keys(M3_TEST_FILE_MAP).length} mapped` : `unmapped=${unmapped.join(',')} badRefs=${badRefs.join(',')}`, durationMs: durationFor({}), evidence: 'reports/acceptance-report-m4.json::testFileAssertions' },
    { id: 'M4-GATE-evidence', status: noEvidence.length === 0 ? 'PASS' : 'FAIL', expected: '每条断言均有非空 evidence', actual: `${assertions.length} items`, durationMs: durationFor({}), evidence: 'reports/acceptance-report-m4.json' },
    { id: 'M4-GATE-duration', status: collect && (tooFast.length > 0 || uniqueDurations < 4) ? 'FAIL' : 'PASS', expected: 'durationMs 实测非零且非全同值', actual: `min=${Math.min(...assertions.map((a) => a.durationMs))}ms unique=${uniqueDurations}`, durationMs: durationFor({}), evidence: 'reports/acceptance-report-m4.json' },
    { id: 'M4-GATE-docs', status: checks.docs ? 'PASS' : 'FAIL', expected: 'D-46…D-52 连续 + 7 份块报告 + M4-6 停下声明', actual: `decisions=${decisionsOk} reports=${allReports} stop=${m4Report.includes('未获甲方放行，不进入 M5')}`, durationMs: durationFor({}), evidence: 'docs/DECISIONS.md, docs/M4-*-REPORT.md' },
  ];

  const allPass = assertions.every((a) => a.status === 'PASS')
    && acceptance.every((a) => a.status === 'PASS')
    && gates.every((g) => g.status === 'PASS');
  const report = {
    milestone: 'M4',
    generatedAt: new Date().toISOString(),
    allGreen: allPass,
    assertionCount: assertions.length,
    passed: assertions.filter((a) => a.status === 'PASS').length,
    failed: assertions.filter((a) => a.status === 'FAIL').length,
    skipped: 0,
    coverage: dims,
    coverageMinimum: Number(minCoverage.toFixed(2)),
    vitest: vitest ? { numTotalTests: vitest.numTotalTests, numPassedTests: vitest.numPassedTests, numFailedTests: vitest.numFailedTests, success: vitest.success } : null,
    assertions,
    acceptance,
    gates,
    testFileAssertions: M3_TEST_FILE_MAP,
    legacyClosure: legacy ? { sourceRunId: legacy.sourceRunId, summary: legacy.summary, durationMs: legacy.durationMs } : null,
    environmentMitigations: [...GUARD_MITIGATIONS],
    stopDeclaration: '未获甲方放行，不进入 M5',
    durationMs: Date.now() - started,
  };
  const written = await writeMilestoneReports('M4', report);
  console.log(`[acceptance] M4: ${report.passed}/${report.assertionCount} assertions PASS`);
  console.log(`[acceptance] M4: ${gates.filter((g) => g.status === 'PASS').length}/${gates.length} gates PASS, ${acceptance.filter((a) => a.status === 'PASS').length}/${acceptance.length} acceptance PASS`);
  console.log(`[acceptance] M4: coverage min = ${minCoverage.toFixed(2)}%`);
  console.log(`[acceptance] M4: allGreen=${allPass} -> reports/${written.split(/[\\/]/).pop()}`);
  process.exitCode = allPass ? 0 : 1;
}
