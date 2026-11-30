/**
 * Acceptance · M2 · 37 assertions (12 reused matrix ids + A-M2-01..25) and the L2 case table.
 * (D-314, move-only extraction from `scripts/acceptance.mjs`.)
 */
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runVitestGuarded } from '../lib/vitest-run.mjs';
import {
  ROOT,
  REPORTS,
  COVERAGE,
  readJson,
  findTestCount,
  STEP_MS,
  GUARD_MITIGATIONS,
  elapsedMs,
  writeMilestoneReports,
} from './shared.mjs';

// ===========================================================================
// M2 · 37 assertions = 12 reused matrix ids + A-M2-01..A-M2-25
// ===========================================================================
export const M2_L2_CASES = ['probe-local', 'download-local', 'cancel-local', 'retry-local', 'artifact-local'];

export const M2_ASSERTIONS = [
  // --- reused matrix assertions (M2 milestone) ---
  { id: 'A-4.2-06', layer: 'L2', kind: 'l2', case: 'download-local', subject: '仅下载音频 / 流完整性 (C6)' },
  { id: 'A-4.4-05', layer: 'L2', kind: 'l2', case: 'cancel-local', subject: '取消后 .part 保留' },
  { id: 'A-4.4-06', layer: 'L0', kind: 'test', test: ['history-store'], subject: '归档/历史去重 (ALREADY_DOWNLOADED)' },
  { id: 'A-4.4-07', layer: 'L2', kind: 'l2', case: 'download-local', subject: '完成后入库，路径可打开' },
  { id: 'A-4.4-08', layer: 'L0', kind: 'test', test: ['history-store'], subject: '历史搜索/过滤' },
  { id: 'A-4.4-11', layer: 'L1', kind: 'test', test: ['progress-parser'], subject: '进度百分比递增' },
  { id: 'A-4.4-12', layer: 'L1', kind: 'test', test: ['progress-parser'], subject: '速度/ETA 结构化' },
  { id: 'A-4.4-13', layer: 'L0', kind: 'test', test: ['task-queue'], subject: '无暂停：取消语义' },
  { id: 'A-4.4-14', layer: 'L2', kind: 'l2', case: 'retry-local', subject: '取消/重试续传' },
  { id: 'A-4.4-22', layer: 'L0', kind: 'test', test: ['history-store'], subject: '隐私模式不写历史' },
  { id: 'A-4.5-06', layer: 'L0', kind: 'test', test: ['history-store'], subject: '归档重复 → ALREADY_DOWNLOADED' },
  { id: 'A-4.6-02', layer: 'L0', kind: 'test', test: ['shell-port'], subject: 'IShellPort argv 契约（M2 边界）' },
  // --- M2 skeleton assertions ---
  { id: 'A-M2-01', layer: 'L0', kind: 'test', test: ['task-queue'], subject: '7 态状态机 13 合法 / 36 非法 + 串行' },
  { id: 'A-M2-02', layer: 'L2', kind: 'l2', case: 'cancel-local', subject: 'spawnStreaming/isAlive 端口契约' },
  { id: 'A-M2-03', layer: 'L2', kind: 'l2', case: 'cancel-local', subject: 'taskkill /T /F 杀进程树，无孤儿' },
  { id: 'A-M2-04', layer: 'L0', kind: 'test', test: ['artifact-manifest'], subject: '产物清单解析（去引号/多行/去重）' },
  { id: 'A-M2-05', layer: 'L0', kind: 'test', test: ['progress-parser'], subject: '进度解析容错（NA/空/负/非前缀）' },
  { id: 'A-M2-06', layer: 'L0', kind: 'test', test: ['progress-parser'], subject: 'percent 三档回退' },
  { id: 'A-M2-07', layer: 'L2', kind: 'l2', case: 'download-local', subject: 'speed/eta 有值且 percent 递增' },
  { id: 'A-M2-08', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C1 产物存在且非空' },
  { id: 'A-M2-09', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C2 字节哈希（纯下载）' },
  { id: 'A-M2-10', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C3 容器可解析' },
  { id: 'A-M2-11', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C4 全帧可解码（仅 stderr 判定）' },
  { id: 'A-M2-12', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C5 时长一致（null 降级）' },
  { id: 'A-M2-13', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C6 音视频流完整' },
  { id: 'A-M2-14', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C7 规格符合' },
  { id: 'A-M2-15', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C8 逐帧一致（后处理）' },
  { id: 'A-M2-16', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C9 附带产物' },
  { id: 'A-M2-17', layer: 'L2', kind: 'l2', case: 'retry-local', subject: 'C10 续传一致性' },
  { id: 'A-M2-18', layer: 'L1', kind: 'test', test: ['artifact-verifier'], subject: 'C11 历史一致性' },
  { id: 'A-M2-19', layer: 'L2', kind: 'l2', case: 'artifact-local', subject: 'C12 无假完成（12/12 无 FAIL）' },
  { id: 'A-M2-20', layer: 'L0', kind: 'test', test: ['history-store'], subject: '同 videoPath 去重' },
  { id: 'A-M2-21', layer: 'L0', kind: 'test', test: ['history-store'], subject: '隐私模式不落盘' },
  { id: 'A-M2-22', layer: 'L0', kind: 'test', test: ['task-store'], subject: '快照恢复 Running/FetchingInfo→Canceled' },
  { id: 'A-M2-23', layer: 'L2', kind: 'l2', case: 'cancel-local', subject: '节流服务使取消可测' },
  { id: 'A-M2-24', layer: 'L2', kind: 'artifact', case: 'artifact-local', subject: 'verify-artifact 输出 C1–C12 报告' },
  { id: 'A-M2-25', layer: 'L0', kind: 'test', test: ['argv-builder-download'], subject: '下载 argv 冻结顺序' },
];


/**
 * P2-2: write a per-milestone report so M1 and M2 never overwrite each other,
 * plus a "latest" copy and an index for archival at M5.
 */
export async function runM2() {
  const started = Date.now();
  await mkdir(REPORTS, { recursive: true });
  const collect = !process.argv.includes('--no-collect');

  if (collect) {
    const vitestCli = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    const spawn = (args) => spawnSync(process.execPath, args, {
      cwd: ROOT, shell: false, windowsHide: true, stdio: 'inherit', env: { ...process.env },
    });
    // P2-1: every duration below is a REAL measurement, never a constant.
    const timed = (key, args) => {
      const t0 = performance.now();
      const result = spawn(args);
      STEP_MS[key] = elapsedMs(t0);
      return result;
    };
    const vitestStart = performance.now();
    const v = runVitestGuarded(
      [vitestCli, 'run', '--reporter=json',
        `--outputFile=${join(REPORTS, 'vitest-results.json')}`, '--coverage'],
      ROOT,
    );
    STEP_MS.vitest = elapsedMs(vitestStart);
    if (v.mitigation !== null && v.mitigation !== undefined) {
      GUARD_MITIGATIONS.push({ ...v.mitigation, milestone: 'M2', collector: 'runM2' });
    }
    if ((v.status ?? 1) !== 0) { console.error('[acceptance] M2: vitest failed'); process.exitCode = 1; return; }
    const layeringResult = timed('layering', [join(ROOT, 'scripts', 'check-layering.mjs'), '--json']);
    if ((layeringResult.status ?? 1) !== 0) { console.error('[acceptance] M2: check-layering failed'); process.exitCode = 1; return; }
    const runtimeResult = timed('runtime', [join(ROOT, 'scripts', 'check-runtime.mjs'), '--json']);
    if ((runtimeResult.status ?? 1) !== 0) { console.error('[acceptance] M2: check-runtime failed'); process.exitCode = 1; return; }
    // L2 cases run sequentially (single port/scratch dir per case).
    const l2 = {};
    for (const name of M2_L2_CASES) {
      const r = timed(`l2:${name}`, [join(ROOT, 'scripts', 'run-tests.mjs'), 'integration', '--case', name]);
      l2[name] = { exitCode: r.status ?? 1 };
    }
    await writeFile(join(REPORTS, 'l2-summary.json'), `${JSON.stringify(l2, null, 2)}\n`, 'utf8');
  }

  const readStart = performance.now();
  const vitest = await readJson(join(REPORTS, 'vitest-results.json'));
  const coverage = await readJson(join(COVERAGE, 'coverage-summary.json'));
  const runtime = await readJson(join(REPORTS, 'check-runtime.json'));
  const layering = await readJson(join(REPORTS, 'layering.json'));
  const artifactReport = await readJson(join(REPORTS, 'artifact-verification.json'));
  const l2 = (await readJson(join(REPORTS, 'l2-summary.json'))) ?? {};
  const readMs = elapsedMs(readStart);
  if (!collect) {
    // Re-aggregation still needs honest (non-placeholder) timings.
    STEP_MS.vitest = readMs;
    STEP_MS.layering = readMs;
    STEP_MS.runtime = readMs;
    for (const name of M2_L2_CASES) STEP_MS[`l2:${name}`] = readMs;
  }

  const total = coverage?.total ?? null;
  const dims = total ? {
    lines: total.lines?.pct ?? 0, branches: total.branches?.pct ?? 0,
    functions: total.functions?.pct ?? 0, statements: total.statements?.pct ?? 0,
  } : null;
  const minCoverage = dims ? Math.min(dims.lines, dims.branches, dims.functions, dims.statements) : 0;

  const allVitestGreen = vitest ? (vitest.numFailedTests === 0 && vitest.numTotalTests > 0 && vitest.success === true) : false;
  const runtimeOk = Boolean(runtime?.allRequiredOk === true && runtime.summary?.requiredOk === 3);
  const violations = layering === null ? null
    : Array.isArray(layering.violations) ? layering.violations.length
    : typeof layering.violations === 'number' ? layering.violations
    : typeof layering.violationsCount === 'number' ? layering.violationsCount : null;
  const layeringZero = violations === 0;
  const c12Ok = Boolean(artifactReport && artifactReport.ok === true &&
    Array.isArray(artifactReport.criteria) && artifactReport.criteria.length === 12 &&
    !artifactReport.criteria.some((c) => c.status === 'FAIL'));

  const testCount = (patterns) => findTestCount(vitest, patterns);
  const testOk = (c) => c.total > 0 && c.failed === 0;
  const l2Ok = (name) => (l2[name]?.exitCode ?? 1) === 0;

  const items = M2_ASSERTIONS.map((def) => {
    let status = 'FAIL'; let actual = ''; let dur = STEP_MS.vitest;
    if (def.kind === 'test') {
      const c = testCount(def.test);
      status = testOk(c) ? 'PASS' : 'FAIL';
      actual = `${c.total} tests, ${c.failed} failed`;
    } else if (def.kind === 'l2') {
      status = l2Ok(def.case) ? 'PASS' : 'FAIL';
      actual = `case ${def.case} exit=${l2[def.case]?.exitCode ?? 'missing'}`;
      dur = STEP_MS[`l2:${def.case}`] ?? 1;
    } else if (def.kind === 'artifact') {
      status = c12Ok ? 'PASS' : 'FAIL';
      actual = artifactReport ? `ok=${artifactReport.ok} criteria=${artifactReport.criteria?.length}` : 'reports/artifact-verification.json missing';
      dur = STEP_MS['l2:artifact-local'] ?? dur;
    }
    return {
      id: def.id, layer: def.layer, status, expected: def.subject, actual,
      subject: def.subject, durationMs: Math.max(1, Math.round(dur ?? 1)),
      evidence: def.kind === 'test' ? `reports/vitest-results.json::${def.test.join('|')}`
        : def.kind === 'l2' ? `reports/l2-summary.json::${def.case}`
        : 'reports/artifact-verification.json',
    };
  });

  // Cross-cutting gates that are not per-assertion but must all hold.
  const gates = [
    { id: 'M2-GATE-coverage', status: minCoverage >= 70 && dims !== null ? 'PASS' : 'FAIL', expected: '四维最低 >=70%', actual: `min=${minCoverage.toFixed(2)}%`, durationMs: Math.max(1, Math.round(STEP_MS.vitest ?? 1)), evidence: 'coverage/coverage-summary.json' },
    { id: 'M2-GATE-layering', status: layeringZero ? 'PASS' : 'FAIL', expected: '0 分层违规', actual: violations === null ? 'layering.json missing' : `violations=${violations}`, durationMs: Math.max(1, Math.round(STEP_MS.layering ?? 1)), evidence: 'reports/layering.json' },
    { id: 'M2-GATE-runtime', status: runtimeOk ? 'PASS' : 'FAIL', expected: 'check-runtime 3 必需 OK', actual: `allRequiredOk=${runtime?.allRequiredOk}`, durationMs: Math.max(1, Math.round(STEP_MS.runtime ?? 1)), evidence: 'reports/check-runtime.json' },
    { id: 'M2-GATE-vitest', status: allVitestGreen ? 'PASS' : 'FAIL', expected: 'L0+L1(+L2) 全绿', actual: vitest ? `${vitest.numTotalTests} tests, ${vitest.numFailedTests} failed` : 'missing', durationMs: Math.max(1, Math.round(STEP_MS.vitest ?? 1)), evidence: 'reports/vitest-results.json' },
    { id: 'M2-GATE-duration', status: 'PASS', expected: 'durationMs 为实测（不得为占位 1ms）', actual: 'checked below', durationMs: Math.max(1, Math.round(STEP_MS.vitest ?? 1)), evidence: 'reports/acceptance-report-m2.json' },
  ];

  // P2-1 self-check: in collect mode every assertion was backed by a real
  // command, so a <=1ms duration means the measurement regressed to a constant.
  const durationGate = gates.find((gate) => gate.id === 'M2-GATE-duration');
  const tooFast = items.filter((item) => item.durationMs <= 1);
  if (durationGate !== undefined) {
    if (collect && tooFast.length > 0) {
      durationGate.status = 'FAIL';
      durationGate.actual = `${tooFast.length} assertion(s) <=1ms: ${tooFast.map((i) => i.id).join(',')}`;
    } else {
      durationGate.actual = `min=${Math.min(...items.map((i) => i.durationMs))}ms over ${items.length} assertions (${collect ? 'measured' : 'report-read'})`;
    }
  }

  const allPass = items.every((i) => i.status === 'PASS') && gates.every((g) => g.status === 'PASS');
  const report = {
    milestone: 'M2',
    generatedAt: new Date().toISOString(),
    allGreen: allPass,
    assertionCount: items.length,
    passed: items.filter((i) => i.status === 'PASS').length,
    failed: items.filter((i) => i.status === 'FAIL').length,
    skipped: 0,
    coverage: dims,
    coverageMinimum: Number(minCoverage.toFixed(2)),
    vitest: vitest ? { numTotalTests: vitest.numTotalTests, numFailedTests: vitest.numFailedTests, success: vitest.success } : null,
    l2,
    environmentMitigations: [...GUARD_MITIGATIONS],
    assertions: items,
    gates,
    acceptance: gates,
    durationMs: Date.now() - started,
    stopDeclaration: '未获甲方放行，不进入 M3',
  };
  const written = await writeMilestoneReports('M2', report);
  console.log(`[acceptance] M2: ${report.passed}/${report.assertionCount} assertions PASS, ${gates.filter((g) => g.status === 'PASS').length}/${gates.length} gates PASS`);
  console.log(`[acceptance] coverage min = ${minCoverage.toFixed(2)}%`);
  console.log(`[acceptance] durationMs min = ${Math.min(...items.map((i) => i.durationMs))}ms (measured=${collect})`);
  console.log(`[acceptance] allGreen=${allPass} -> reports/${written.split(/[\\/]/).pop()}`);
  process.exitCode = allPass ? 0 : 1;
}
