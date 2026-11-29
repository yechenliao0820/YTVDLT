#!/usr/bin/env node
/**
 * P9 gate · coverage ratchet (owner task book P9, D-309).
 *
 * A ratchet over the vitest v8 coverage summary: coverage may go up or hold
 * its line, but a meaningful DROP is a violation. Rules:
 *   - per package/directory (`packages/shared` / `packages/core` /
 *     `packages/engine-ytdlp` / `packages/ui` / `apps/desktop`), each of the
 *     four dimensions (lines / statements / functions / branches) recorded in
 *     `scripts/coverage-baseline.json` must not drop by MORE than 0.5
 *     percentage points vs the baseline (exactly 0.5 still passes);
 *   - a source file that is NEW since the baseline (absent from the
 *     baseline's file set) and shows 0% covered lines is a violation — new
 *     files must be executed by a test or a harness load, never silently
 *     dead. Files already 0% at baseline time are recorded in the baseline
 *     (composition roots such as `electron-entry.ts` are offline by design,
 *     B1/D-39) and are grandfathered.
 *
 * Input: `coverage/coverage-summary.json` — written by `run-tests.mjs
 * --coverage` (i.e. the package.json `test` command). The script never runs
 * tests itself; run it after a coverage run (in `verify:full` the
 * `coverage-ratchet` stage follows the `tests` stage directly, so the summary
 * is fresh). A missing or unparseable summary is a violation, not a skip.
 *
 * Modes:
 *   node scripts/check-coverage-ratchet.mjs                  # check (default)
 *   node scripts/check-coverage-ratchet.mjs --write-baseline # (re)generate
 *                                                     # the baseline from the
 *                                                     # CURRENT summary
 *
 * Output: `reports/coverage-ratchet.json`. Exit 0 when no violations, 1
 * otherwise. Pure local: no network, no CI, no git.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SUMMARY_FILE = join(ROOT, 'coverage', 'coverage-summary.json');
const BASELINE_FILE = join(ROOT, 'scripts', 'coverage-baseline.json');
const REPORT_FILE = join(ROOT, 'reports', 'coverage-ratchet.json');

/** Ratchet tolerance (owner task book P9): a drop of MORE than this fails. */
const MAX_DROP_PERCENT_POINTS = 0.5;
const DIMENSIONS = ['lines', 'statements', 'functions', 'branches'];

/** Coverage-include roots (vitest.config.ts) → baseline group key. */
const GROUPS = [
  { key: 'packages/shared', prefix: 'packages/shared/src/' },
  { key: 'packages/core', prefix: 'packages/core/src/' },
  { key: 'packages/engine-ytdlp', prefix: 'packages/engine-ytdlp/src/' },
  { key: 'packages/ui', prefix: 'packages/ui/src/' },
  { key: 'apps/desktop', prefix: 'apps/desktop/src/' },
];

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** vitest writes ABSOLUTE native-separator keys; normalise to repo-relative posix. */
function toRepoRelative(absoluteKey) {
  const posix = absoluteKey.split('\\').join('/');
  const prefix = `${ROOT.split('\\').join('/')}/`;
  return posix.startsWith(prefix) ? posix.slice(prefix.length) : posix;
}

function groupOf(repoPath) {
  return GROUPS.find((group) => repoPath.startsWith(group.prefix)) ?? null;
}

/**
 * Aggregate the summary into per-group four-dimension coverage and a
 * per-file line map. Per-file pcts are never averaged — covered/total are
 * summed per group and the pct recomputed, so big files weigh correctly.
 */
function digestSummary(summary) {
  const groups = {};
  for (const { key } of GROUPS) {
    groups[key] = {};
    for (const dim of DIMENSIONS) groups[key][dim] = { covered: 0, total: 0, pct: null };
  }
  const files = {};
  for (const [absoluteKey, entry] of Object.entries(summary)) {
    if (absoluteKey === 'total') continue;
    const repoPath = toRepoRelative(absoluteKey);
    const group = groupOf(repoPath);
    if (group !== null) {
      for (const dim of DIMENSIONS) {
        const bucket = entry?.[dim];
        if (bucket && typeof bucket.covered === 'number' && typeof bucket.total === 'number') {
          groups[group.key][dim].covered += bucket.covered;
          groups[group.key][dim].total += bucket.total;
        }
      }
    }
    files[repoPath] = round2(entry?.lines?.pct ?? 0);
  }
  for (const { key } of GROUPS) {
    for (const dim of DIMENSIONS) {
      const { covered, total } = groups[key][dim];
      groups[key][dim].pct = total > 0 ? round2((covered / total) * 100) : null;
    }
  }
  return { groups, files };
}

async function loadSummary() {
  try {
    const parsed = JSON.parse(await readFile(SUMMARY_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.total) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeBaseline(summary) {
  const { groups, files } = digestSummary(summary);
  const payload = {
    $comment: 'P9 coverage ratchet baseline (D-309). groups: per package/directory four-dimension coverage (covered/total summed from coverage/coverage-summary.json, pct recomputed — never an average of per-file pcts). files: repo-relative source path -> covered lines pct, the set of files known at baseline write time. Ratchet rules enforced by scripts/check-coverage-ratchet.mjs: any dimension of any group dropping MORE than maxDropPercentPoints vs here is a violation; a file absent from `files` that shows 0% covered lines is a violation (new files must be tested or harness-loaded). Files at 0% AT baseline time are grandfathered (offline composition roots, B1/D-39). Regenerate with --write-baseline after a legitimate coverage change.',
    generatedAt: new Date().toISOString(),
    maxDropPercentPoints: MAX_DROP_PERCENT_POINTS,
    groups,
    files,
  };
  await writeFile(BASELINE_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[coverage-ratchet] baseline written: ${Object.keys(groups).length} groups, ${Object.keys(files).length} files -> ${relative(ROOT, BASELINE_FILE)}`);
}

async function check(summary) {
  let baseline;
  try {
    baseline = JSON.parse(await readFile(BASELINE_FILE, 'utf8'));
  } catch {
    console.error('[coverage-ratchet] VIOLATION baseline-missing: scripts/coverage-baseline.json unreadable — run `node scripts/check-coverage-ratchet.mjs --write-baseline` after a coverage run');
    return 1;
  }
  const maxDrop = typeof baseline.maxDropPercentPoints === 'number'
    ? baseline.maxDropPercentPoints
    : MAX_DROP_PERCENT_POINTS;
  const { groups, files } = digestSummary(summary);

  const violations = [];
  const warnings = [];

  // Rule 1 · per-group four-dimension ratchet (drop > maxDrop fails).
  for (const { key } of GROUPS) {
    const baseGroup = baseline.groups?.[key];
    const nowGroup = groups[key];
    if (!baseGroup) {
      violations.push({ kind: 'baseline-group-missing', group: key });
      continue;
    }
    for (const dim of DIMENSIONS) {
      const basePct = baseGroup?.[dim]?.pct;
      const nowPct = nowGroup?.[dim]?.pct;
      if (typeof basePct !== 'number') {
        violations.push({ kind: 'baseline-dimension-missing', group: key, dimension: dim });
        continue;
      }
      if (typeof nowPct !== 'number') {
        violations.push({ kind: 'group-empty', group: key, dimension: dim, baseline: basePct });
        continue;
      }
      const drop = round2(basePct - nowPct);
      if (drop > maxDrop + 1e-9) {
        violations.push({
          kind: 'coverage-drop', group: key, dimension: dim,
          baseline: basePct, current: nowPct, drop, maxDropPercentPoints: maxDrop,
        });
      }
    }
  }

  // Rule 2 · a file new since the baseline must not be 0% covered.
  const baselineFiles = baseline.files ?? {};
  const baselineKeys = new Set(Object.keys(baselineFiles).map((key) => key.toLowerCase()));
  const currentKeys = new Set(Object.keys(files).map((key) => key.toLowerCase()));
  for (const [repoPath, pct] of Object.entries(files)) {
    if (!baselineKeys.has(repoPath.toLowerCase()) && pct === 0) {
      violations.push({ kind: 'zero-coverage-new-file', file: repoPath, linesPct: 0 });
    }
  }
  // Baseline entries whose file vanished: surface, never silently stale.
  for (const repoPath of Object.keys(baselineFiles)) {
    if (!currentKeys.has(repoPath.toLowerCase())) {
      warnings.push({ kind: 'stale-baseline-file', file: repoPath });
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    summaryFile: relative(ROOT, SUMMARY_FILE),
    baselineFile: relative(ROOT, BASELINE_FILE),
    maxDropPercentPoints: maxDrop,
    groups: Object.fromEntries(GROUPS.map(({ key }) => [key, {
      baseline: baseline.groups?.[key] ?? null,
      current: groups[key],
    }])),
    filesKnown: Object.keys(files).length,
    violations,
    warnings,
  };
  await mkdir(dirname(REPORT_FILE), { recursive: true });
  await writeFile(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`[coverage-ratchet] ${GROUPS.length} groups, ${Object.keys(files).length} files vs baseline (maxDrop ${maxDrop}pp)`);
  for (const v of violations) {
    if (v.kind === 'coverage-drop') {
      console.error(`[coverage-ratchet] VIOLATION coverage-drop: ${v.group}/${v.dimension} ${v.baseline}% -> ${v.current}% (drop ${v.drop}pp > ${v.maxDropPercentPoints}pp)`);
    } else if (v.kind === 'zero-coverage-new-file') {
      console.error(`[coverage-ratchet] VIOLATION zero-coverage-new-file: ${v.file} (new since baseline, 0% lines — test it or load it via a harness)`);
    } else {
      console.error(`[coverage-ratchet] VIOLATION ${v.kind}: ${v.group ?? ''}${v.dimension ? `/${v.dimension}` : ''}`);
    }
  }
  for (const w of warnings) console.warn(`[coverage-ratchet] warning ${w.kind}: ${w.file}`);
  console.log(`[coverage-ratchet] ${violations.length} violations, ${warnings.length} warnings -> ${relative(ROOT, REPORT_FILE)}`);
  return violations.length === 0 ? 0 : 1;
}

const summary = await loadSummary();
if (summary === null) {
  console.error('[coverage-ratchet] coverage/coverage-summary.json missing or unreadable — run the coverage suite first (package.json "test": node scripts/run-tests.mjs all --coverage); the ratchet never fakes a pass from stale input');
  process.exitCode = 1;
} else if (process.argv.includes('--write-baseline')) {
  await writeBaseline(summary);
} else {
  process.exitCode = await check(summary);
}
