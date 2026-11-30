/**
 * Acceptance · M1 (D-314, move-only extraction from `scripts/acceptance.mjs`):
 * 17 assertions + the five M1 acceptance criteria, aggregated from REAL
 * evidence (`reports/*.json`, `coverage/coverage-summary.json`).
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ROOT,
  REPORTS,
  COVERAGE,
  readJson,
  exists,
  findTestCount,
  STEP_MS,
  GUARD_MITIGATIONS,
  elapsedMs,
  collectEvidence,
  writeMilestoneReports,
} from './shared.mjs';

const M1_ASSERTIONS = [
  { id: 'A-4.1-03', layer: 'L0', subject: 'ConfigStore saved_links 持久化 + 损坏回退' },
  { id: 'A-4.1-04', layer: 'L1', subject: 'JsonMapper -> MediaInfo 字段齐全' },
  { id: 'A-4.4-19', layer: 'L0', subject: 'ConfigStore 分域/schemaVersion/迁移/原子写' },
  { id: 'A-4.4-30', layer: 'L0', subject: 'Logger JSONL + 12 类敏感键脱敏' },
  { id: 'A-4.5-03', layer: 'L0', subject: 'example.invalid -> UNSUPPORTED_SITE' },
  { id: 'A-4.5-05', layer: 'L0', subject: '超时/DNS/403/429 四类互斥' },
  { id: 'A-4.5-09', layer: 'L0', subject: 'AppError.report 全字段且脱敏' },
  { id: 'A-INF-01', layer: 'L0', subject: 'monorepo 骨架 + 分层铁律 + shared 导出齐全' },
  { id: 'A-INF-02', layer: 'L4-packaging', subject: '运行时资源 + manifest SHA-256 + extraResources' },
  { id: 'A-INF-03', layer: 'L2', subject: 'U3 本地直链实测结论' },
  { id: 'A-INF-04', layer: 'L0', subject: 'check-runtime 4 项 / 负向专用错误码' },
  { id: 'A-INF-05', layer: 'L0', subject: 'ArgvBuilder probe 分支 argv 顺序 + URL 白名单' },
  { id: 'A-INF-06', layer: 'L0', subject: 'Core 覆盖率四维最低 >=70% + npm test 全绿' },
  { id: 'A-INF-07', layer: 'L2', subject: 'YtDlpEngine.probe() 对本地直链返回 MediaInfo' },
  { id: 'A-INF-08', layer: 'L1', subject: '录制 fixture 驱动 JsonMapper 全绿、不触网' },
  { id: 'A-INF-09', layer: 'L0', subject: 'M1 汇报 + acceptance-report + DECISIONS + 停下声明' },
  { id: 'A-INF-10', layer: 'L1', subject: 'DownloadEngine 5 方法 + FakeEngine 同接口' },
];

const ACCEPTANCE_FIVE = [
  { id: 'M1-ACCEPT-1', layer: 'L0', subject: '① npm run check-runtime 4 项通过' },
  { id: 'M1-ACCEPT-2', layer: 'L1', subject: '② fixture 驱动 JsonMapper 单测全绿' },
  { id: 'M1-ACCEPT-3', layer: 'L2', subject: '③ probe() 对本地 fixture 返回完整 MediaInfo' },
  { id: 'M1-ACCEPT-4', layer: 'L0', subject: '④ ArgvBuilder 骨架单测覆盖 probe 分支' },
  { id: 'M1-ACCEPT-5', layer: 'L0', subject: '⑤ Core 覆盖率四维最低 >=70%' },
];


export async function runM1() {
  // D-314: this was the dispatch-less default branch of main(); the label it
  // reports is always M1.
  const milestone = 'M1';
  const started = Date.now();
  await mkdir(REPORTS, { recursive: true });
  // Default: always regenerate evidence from real commands. `--no-collect`
  // allows a fast re-aggregation when reports are already fresh.
  const collect = !process.argv.includes('--no-collect');
  if (collect && !collectEvidence()) {
    process.exitCode = 1;
    return;
  }

  const readStart = performance.now();
  const vitest = await readJson(join(REPORTS, 'vitest-results.json'));
  const coverage = await readJson(join(COVERAGE, 'coverage-summary.json'));
  const runtime = await readJson(join(REPORTS, 'check-runtime.json'));
  const u3 = await readJson(join(REPORTS, 'u3.json'));
  const layering = await readJson(join(REPORTS, 'layering.json'));
  const readMs = elapsedMs(readStart);
  // `--no-collect` mode still needs non-zero timings: attribute the real
  // report-read cost.
  if (!collect) {
    STEP_MS.vitest = readMs;
    STEP_MS.layering = readMs;
    STEP_MS.runtime = readMs;
    STEP_MS.u3 = readMs;
  }

  const totalCoverage = coverage?.total ?? null;
  const dims = totalCoverage
    ? {
        lines: totalCoverage.lines?.pct ?? 0,
        branches: totalCoverage.branches?.pct ?? 0,
        functions: totalCoverage.functions?.pct ?? 0,
        statements: totalCoverage.statements?.pct ?? 0,
      }
    : null;
  const minCoverage = dims ? Math.min(dims.lines, dims.branches, dims.functions, dims.statements) : 0;

  const counts = {
    shared: findTestCount(vitest, ['shared-contract']),
    config: findTestCount(vitest, ['config-store']),
    logger: findTestCount(vitest, ['logger.test']),
    errorMapper: findTestCount(vitest, ['error-mapper']),
    runtimeResolver: findTestCount(vitest, ['runtime-resolver']),
    argv: findTestCount(vitest, ['argv-builder']),
    jsonMapper: findTestCount(vitest, ['json-mapper']),
    layering: findTestCount(vitest, ['layering']),
    fakeEngine: findTestCount(vitest, ['fake-engine', 'download-engine.contract']),
    contract: findTestCount(vitest, ['tests/contract']),
    integration: findTestCount(vitest, ['probe-local']),
  };

  const statusOf = (condition, expected, actual, evidence, dur = STEP_MS.vitest) => ({
    status: condition ? 'PASS' : 'FAIL',
    expected,
    actual,
    evidence,
    dur,
  });

  const testOk = (c) => c.total > 0 && c.failed === 0;
  const allVitestGreen = vitest
    ? vitest.numFailedTests === 0 && vitest.numTotalTests > 0 && vitest.success === true
    : false;

  const runtimeOk = Boolean(
    runtime?.allRequiredOk === true &&
    Array.isArray(runtime.items) && runtime.items.length === 4 &&
    runtime.summary?.requiredOk === 3 &&
    runtime.items.filter((i) => i.required && i.status === 'OK').length === 3,
  );
  const u3Supported = u3?.conclusion === 'SUPPORTED';
  const probeOk = u3Supported && u3.probe?.ok === true;
  const downloadOk = u3Supported && u3.download?.exitCode === 0 && u3.download?.artifact?.c1Ok === true;

  // P2-2: STRICT gate — no fallback. `reports/layering.json` missing,
  // unparseable, malformed, or any violation => A-INF-01 FAILS.
  // check-layering.mjs writes `violations` as an ARRAY (plus `violationsCount`);
  // we accept either shape, but a missing/unparseable report can never pass.
  const layeringViolations = (() => {
    if (layering === null) return null;
    if (Array.isArray(layering.violations)) return layering.violations.length;
    if (typeof layering.violations === 'number') return layering.violations;
    if (typeof layering.violationsCount === 'number') return layering.violationsCount;
    return null;
  })();
  const layeringZero = layeringViolations === 0;
  const layeringDetail = layeringViolations === null
    ? 'layering.json missing/unparseable/malformed'
    : `violations=${layeringViolations}`;

  const docsStart = performance.now();
  const decisionsExists = await exists(join(ROOT, 'docs', 'DECISIONS.md'));
  const reportExists = await exists(join(ROOT, 'docs', 'M1-REPORT.md'));
  const builderExists = await exists(join(ROOT, 'apps', 'desktop', 'electron-builder.yml'));
  const manifestExists = await exists(join(ROOT, 'resources', 'runtime', 'win-x64', 'runtime-manifest.json'));
  const schemaExists = await exists(join(ROOT, 'resources', 'runtime', 'win-x64', 'runtime-manifest.schema.json'));
  const sumsExists = await exists(join(ROOT, 'resources', 'runtime', 'win-x64', 'SHA2-256SUMS'));
  const licenseExists = await exists(join(ROOT, 'resources', 'runtime', 'win-x64', 'FFMPEG-LICENSE.txt'));
  STEP_MS.docs = elapsedMs(docsStart);

  const resolved = {
    'A-4.1-03': statusOf(testOk(counts.config), 'ConfigStore 单测全绿（saved_links + 损坏回退）', `${counts.config.total} tests, ${counts.config.failed} failed`, 'reports/vitest-results.json::config-store.test.ts'),
    'A-4.1-04': statusOf(testOk(counts.jsonMapper) && testOk(counts.contract), 'JsonMapper 字段映射全绿', `${counts.jsonMapper.total + counts.contract.total} tests`, 'reports/vitest-results.json::json-mapper*'),
    'A-4.4-19': statusOf(testOk(counts.config), '分域/schemaVersion/迁移/原子写单测全绿', `${counts.config.total} tests`, 'reports/vitest-results.json::config-store.test.ts'),
    'A-4.4-30': statusOf(testOk(counts.logger), 'JSONL + 12 类敏感键全掩码', `${counts.logger.total} tests`, 'reports/vitest-results.json::logger.test.ts'),
    'A-4.5-03': statusOf(testOk(counts.errorMapper), 'UNSUPPORTED_SITE 映射', `${counts.errorMapper.total} tests`, 'reports/vitest-results.json::error-mapper.test.ts'),
    'A-4.5-05': statusOf(testOk(counts.errorMapper), '4 类网络错误互斥', `${counts.errorMapper.total} tests`, 'reports/vitest-results.json::error-mapper.test.ts'),
    'A-4.5-09': statusOf(testOk(counts.errorMapper) && testOk(counts.logger), 'report 全字段且脱敏', `${counts.errorMapper.total + counts.logger.total} tests`, 'reports/vitest-results.json::error-mapper/logger'),
    'A-INF-01': statusOf(
      testOk(counts.shared) && testOk(counts.layering) && layeringZero,
      'shared 导出齐全 + layering.json 存在且 0 违规',
      `shared=${counts.shared.total}, layeringTests=${counts.layering.total}, ${layeringDetail}`,
      'reports/layering.json (strict), reports/vitest-results.json',
      Math.max(STEP_MS.vitest, STEP_MS.layering),
    ),
    'A-INF-02': statusOf(manifestExists && schemaExists && sumsExists && licenseExists && builderExists && runtimeOk, '运行时资源 + manifest + extraResources 前置', `manifest=${manifestExists}, sums=${sumsExists}, license=${licenseExists}, builder=${builderExists}`, 'resources/runtime/win-x64/**, apps/desktop/electron-builder.yml', STEP_MS.runtime),
    'A-INF-03': statusOf(u3Supported && probeOk && downloadOk, 'U3 = SUPPORTED，probe+下载退出 0', `conclusion=${u3?.conclusion ?? 'N/A'}`, 'reports/u3.json, reports/u3-probe-raw.json', STEP_MS.u3),
    'A-INF-04': statusOf(runtimeOk, 'check-runtime 3 必需 OK + aria2c OPTIONAL', `allRequiredOk=${runtime?.allRequiredOk ?? 'N/A'}`, 'reports/check-runtime.json', STEP_MS.runtime),
    'A-INF-05': statusOf(testOk(counts.argv), 'ArgvBuilder probe 分支 argv 顺序 + 白名单', `${counts.argv.total} tests`, 'reports/vitest-results.json::argv-builder.test.ts'),
    'A-INF-06': statusOf(allVitestGreen && minCoverage >= 70 && dims !== null, 'lines/branches/functions/statements 最低 >=70% 且 npm test 全绿', `min=${minCoverage.toFixed(2)}% dims=${JSON.stringify(dims)}`, 'coverage/coverage-summary.json, reports/vitest-results.json'),
    'A-INF-07': statusOf(probeOk && testOk(counts.integration), 'probe() 本地直链返回完整 MediaInfo', `integration=${counts.integration.total} tests, U3=${u3?.conclusion ?? 'N/A'}`, 'tests/integration/offline/probe-local.test.ts, reports/u3.json'),
    'A-INF-08': statusOf(testOk(counts.contract) && testOk(counts.jsonMapper), '录制 fixture 映射全绿、不触网不 spawn', `${counts.contract.total + counts.jsonMapper.total} tests`, 'tests/contract/json-mapper.contract.test.ts'),
    'A-INF-09': statusOf(decisionsExists && reportExists, 'M1 汇报 + DECISIONS + 停下声明', `DECISIONS=${decisionsExists}, M1-REPORT=${reportExists}`, 'docs/DECISIONS.md, docs/M1-REPORT.md', STEP_MS.docs),
    'A-INF-10': statusOf(testOk(counts.fakeEngine) && testOk(counts.shared), 'DownloadEngine 5 方法 + FakeEngine 同接口', `${counts.fakeEngine.total} tests`, 'tests/contract/download-engine.contract.test.ts'),
  };

  const accept = {
    'M1-ACCEPT-1': statusOf(runtimeOk, 'check-runtime 4 项', `allRequiredOk=${runtime?.allRequiredOk}`, 'reports/check-runtime.json', STEP_MS.runtime),
    'M1-ACCEPT-2': statusOf(testOk(counts.contract), 'JsonMapper fixture 全绿', `${counts.contract.total} tests`, 'reports/vitest-results.json'),
    'M1-ACCEPT-3': statusOf(probeOk, 'probe() 完整 MediaInfo', `U3=${u3?.conclusion ?? 'N/A'}`, 'reports/u3.json', STEP_MS.u3),
    'M1-ACCEPT-4': statusOf(testOk(counts.argv), 'ArgvBuilder probe 分支', `${counts.argv.total} tests`, 'reports/vitest-results.json'),
    'M1-ACCEPT-5': statusOf(minCoverage >= 70 && allVitestGreen, '覆盖率四维最低 >=70%', `min=${minCoverage.toFixed(2)}%`, 'coverage/coverage-summary.json'),
  };

  // P3-1: durationMs is the REAL measured cost of that assertion's evidence.
  const item = (def, extra) => ({
    id: def.id,
    layer: def.layer,
    status: extra.status,
    expected: extra.expected,
    actual: extra.actual,
    subject: def.subject,
    durationMs: Math.max(1, Math.round(extra.dur ?? 0)),
    evidence: extra.evidence,
  });

  const assertions = M1_ASSERTIONS.map((def) => item(def, resolved[def.id]));
  const acceptance = ACCEPTANCE_FIVE.map((def) => item(def, accept[def.id]));
  const allPass = [...assertions, ...acceptance].every((a) => a.status === 'PASS');

  const report = {
    milestone,
    generatedAt: new Date().toISOString(),
    allGreen: allPass,
    assertionCount: assertions.length,
    passed: assertions.filter((a) => a.status === 'PASS').length,
    failed: assertions.filter((a) => a.status === 'FAIL').length,
    skipped: assertions.filter((a) => a.status === 'SKIPPED').length,
    coverage: dims,
    coverageMinimum: Number(minCoverage.toFixed(2)),
    vitest: vitest ? {
      numTotalTests: vitest.numTotalTests,
      numFailedTests: vitest.numFailedTests,
      success: vitest.success,
    } : null,
    assertions,
    acceptance,
    // B0: structured mitigation objects (never strings).
    environmentMitigations: [...GUARD_MITIGATIONS],
    stopDeclaration: '未获甲方放行，不进入 M2',
  };
  report.durationMs = Date.now() - started;

  // P2-2: per-milestone file (+ latest copy + index) so M1/M2 never clobber each other.
  const written = await writeMilestoneReports(milestone, report);
  console.log(`[acceptance] ${milestone}: ${report.passed}/${assertions.length} assertions PASS, ` +
    `${acceptance.filter((a) => a.status === 'PASS').length}/${acceptance.length} acceptance PASS`);
  console.log(`[acceptance] coverage min = ${minCoverage.toFixed(2)}% (lines/branches/functions/statements)`);
  console.log(`[acceptance] allGreen=${allPass} -> reports/${written.split(/[\\/]/).pop()}`);
  process.exitCode = allPass ? 0 : 1;
}
