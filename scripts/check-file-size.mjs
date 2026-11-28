#!/usr/bin/env node
/**
 * P0 baseline gate · file-size budgets (owner decision 2026-11-28, D-295).
 *
 * Purpose: stop the size regression before the split work starts. Rules:
 *   - existing files: each file's line count is registered as its budget in
 *     `scripts/file-size-budgets.json`; the budget may only DECREASE — any
 *     growth is a violation;
 *   - new files (absent from the budget file): soft limit 400 lines (warning),
 *     hard limit 600 lines (violation);
 *   - five files are registered as COHESIVE EXEMPTIONS with a reason each
 *     (`messages.js`, `task-queue.ts`, `thumbnail-cache.ts`,
 *     `app-update-service.ts`, `yt-dlp-engine.ts`): they are state/dictionary
 *     owners that legitimately grow until the planned split lands, so growth
 *     on them is reported as a warning carrying the recorded reason, not a
 *     violation. Dropping the exemption after a split is the intended
 *     lifecycle.
 *
 * Scan surface: production sources only — packages/{shared,core,engine-ytdlp,
 * ui}/src and apps/desktop/src, extensions .ts/.js/.css/.html. Tests live in
 * `tests/`, build output in `apps/desktop/dist` — neither is scanned.
 *
 * Modes:
 *   node scripts/check-file-size.mjs                  # check (default)
 *   node scripts/check-file-size.mjs --write-baseline # (re)generate budgets
 *                                                     # at CURRENT line counts
 *
 * Output: `reports/file-size.json` (Top 20 by size + violations + warnings).
 * Exit 0 when no violations, 1 otherwise.
 */
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BUDGET_FILE = join(ROOT, 'scripts', 'file-size-budgets.json');
const REPORT_FILE = join(ROOT, 'reports', 'file-size.json');

const SCAN_TARGETS = [
  'packages/shared/src',
  'packages/core/src',
  'packages/engine-ytdlp/src',
  'packages/ui/src',
  'apps/desktop/src',
];
const SOURCE_EXTENSIONS = ['.ts', '.js', '.css', '.html'];

const SOFT_LIMIT_NEW_FILE = 400;
const HARD_LIMIT_NEW_FILE = 600;

/**
 * Cohesive exemptions — the reason is part of the committed budget file so the
 * next maintainer sees WHY growth is tolerated here (manual §3.0: each of
 * these is the single owner of a state machine or a bilingual dictionary and
 * is scheduled for, or protected from, splitting by D-225 / D-226).
 */
const EXEMPTION_REASONS = {
  'packages/ui/src/i18n/messages.js':
    'bilingual dictionary (zh/en key catalogue must stay in lockstep, D-100); splitting by page would break the shared-key test',
  'packages/core/src/task-queue/task-queue.ts':
    'sole mutable-state owner of the queue state machine (D-226); pure functions already split out, the class body is cohesive',
  'apps/desktop/src/main/thumbnail-cache.ts':
    'thumbnail cache state machine: index persistence, purge marks and cooldown rules are one lifecycle (D-103/D-252/D-258/D-267)',
  'apps/desktop/src/main/app-update-service.ts':
    'app-update state machine: check/download/verify/install chain shares one phase model (D-93/D-104/D-219)',
  'packages/engine-ytdlp/src/yt-dlp-engine.ts':
    'engine adapter owner: spawn environment, stream handling and artifact handover are one process lifecycle (D-118/D-133/D-144)',
};

async function collectSourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collectSourceFiles(full));
    else if (entry.isFile() && SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      files.push(full);
    }
  }
  return files;
}

/** Editor-style line count: newline-terminated files do not count a phantom tail. */
function countLines(content) {
  const lines = content.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

async function scanCurrentTree() {
  const files = [];
  for (const target of SCAN_TARGETS) {
    const dir = join(ROOT, ...target.split('/'));
    let collected;
    try { collected = await collectSourceFiles(dir); } catch { continue; }
    for (const full of collected) {
      const rel = relative(ROOT, full).split(sep).join('/');
      const content = await readFile(full, 'utf8');
      files.push({ file: rel, lines: countLines(content) });
    }
  }
  files.sort((a, b) => b.lines - a.lines || (a.file < b.file ? -1 : 1));
  return files;
}

async function writeBaseline() {
  const files = await scanCurrentTree();
  const budgets = {};
  const exempt = {};
  for (const { file, lines } of files) {
    if (EXEMPTION_REASONS[file] !== undefined) {
      exempt[file] = { baseline: lines, reason: EXEMPTION_REASONS[file] };
    } else {
      budgets[file] = lines;
    }
  }
  const payload = {
    $comment: 'P0 file-size budgets (D-295). Existing files: budget = line count at baseline write; the budget may only DECREASE (growth is a violation). Files under `exempt` are cohesive state/dictionary owners (reason recorded) — their growth is a warning, not a violation, until the planned split removes the exemption. New files (absent here) follow softLimitNewFile (warning) / hardLimitNewFile (violation).',
    softLimitNewFile: SOFT_LIMIT_NEW_FILE,
    hardLimitNewFile: HARD_LIMIT_NEW_FILE,
    exempt,
    budgets,
  };
  await writeFile(BUDGET_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[file-size] baseline written: ${Object.keys(budgets).length} budgets + ${Object.keys(exempt).length} exemptions -> ${relative(ROOT, BUDGET_FILE)}`);
}

async function check() {
  const raw = await readFile(BUDGET_FILE, 'utf8');
  const config = JSON.parse(raw);
  const budgets = config.budgets ?? {};
  const exempt = config.exempt ?? {};
  const softNew = config.softLimitNewFile ?? SOFT_LIMIT_NEW_FILE;
  const hardNew = config.hardLimitNewFile ?? HARD_LIMIT_NEW_FILE;

  const files = await scanCurrentTree();
  const violations = [];
  const warnings = [];
  const seen = new Set();

  for (const { file, lines } of files) {
    seen.add(file);
    if (exempt[file] !== undefined) {
      if (lines > exempt[file].baseline) {
        warnings.push({
          kind: 'exempt-growth', file, lines, baseline: exempt[file].baseline,
          reason: exempt[file].reason,
        });
      }
      continue;
    }
    if (budgets[file] === undefined) {
      if (lines > hardNew) {
        violations.push({ kind: 'new-file-over-hard-limit', file, lines, limit: hardNew });
      } else if (lines > softNew) {
        warnings.push({ kind: 'new-file-over-soft-limit', file, lines, limit: softNew });
      }
      continue;
    }
    if (lines > budgets[file]) {
      violations.push({ kind: 'budget-growth', file, lines, budget: budgets[file] });
    }
  }

  // A budget entry whose file disappeared means the scan surface changed or a
  // file was moved without re-baselining — surface it, never silently stale.
  for (const file of Object.keys(budgets)) {
    if (!seen.has(file)) warnings.push({ kind: 'stale-budget-entry', file });
  }
  for (const file of Object.keys(exempt)) {
    if (!seen.has(file)) warnings.push({ kind: 'stale-exempt-entry', file });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    scannedFiles: files.length,
    totalLines: files.reduce((sum, f) => sum + f.lines, 0),
    top20: files.slice(0, 20),
    violations,
    warnings,
  };
  await mkdir(dirname(REPORT_FILE), { recursive: true });
  await writeFile(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`[file-size] scanned ${files.length} files, ${report.totalLines} lines total`);
  for (const v of violations) {
    console.error(`[file-size] VIOLATION ${v.kind}: ${v.file} (${v.lines} > ${v.budget ?? v.limit})`);
  }
  for (const w of warnings) {
    console.warn(`[file-size] warning ${w.kind}: ${w.file}${w.lines !== undefined ? ` (${w.lines})` : ''}`);
  }
  console.log(`[file-size] ${violations.length} violations, ${warnings.length} warnings -> ${relative(ROOT, REPORT_FILE)}`);
  return violations.length === 0 ? 0 : 1;
}

const writeBaselineRequested = process.argv.includes('--write-baseline');
if (writeBaselineRequested) {
  await writeBaseline();
} else {
  process.exitCode = await check();
}
