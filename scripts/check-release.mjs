#!/usr/bin/env node
/**
 * P0 gate · release consistency check (owner decision 2026-11-28, D-295).
 *
 * Verifies that the tree is consistent for the version being asked about —
 * the current one by default, or `--version X` before tagging a release.
 * `--version X` NAMES the version to check; it does not excuse a mismatch —
 * X must equal the version in both package.json files (D-313), otherwise a
 * release is about to be tagged off a tree that was never bumped.
 *
 * `--only <id[,id...]>` restricts the run to the named checks (everything not
 * selected is reported SKIP). The pack workflow uses `--only latest-yml`
 * because BUILD-HISTORY only gets its `## <version>` section AFTER the
 * installer exists — the other checks would be red on a legitimate first
 * build of a new version.
 *
 * Checks:
 *   1. version-consistency  — root `package.json` and
 *      `apps/desktop/package.json` carry the SAME version (manual §7: 两处必须一致);
 *   2. release-notes        — `packages/ui/src/pages/settings/release-notes.js`
 *      has an entry for the version (D-287: 打包前先补本版说明);
 *   3. changelog            — `docs/CHANGELOG.md` has a row for the version;
 *   4. build-history        — `docs/BUILD-HISTORY.md` has a section for the version;
 *   5. latest.yml           — when `dist-<version>/latest.yml` exists (or
 *      `--latest-yml <path>` is given), its `url`/`path` must reference the
 *      GitHub-normalised DOT asset name, never the spaced local name (§9 坑 18);
 *      an absent DEFAULT dist is a SKIP (dist/ is not committed), but an
 *      EXPLICIT `--latest-yml <path>` that does not exist is a FAIL (D-316: the
 *      caller named a file; looking at nothing is not a pass);
 *   6. cleanup-whitelist    — the REAL cleanup module is imported (tsx, no
 *      regex duplicated here) and driven through its exported
 *      `rememberPendingUpdate()` with in-memory storage: the dotted release
 *      asset name `YTVDLT.Setup.<version>.exe` must be accepted, the spaced
 *      local build name `YTVDLT Setup <version>.exe` must be accepted, and a
 *      foreign name must be rejected.
 *
 * The TS import needs the tsx loader; when missing, the script re-executes
 * itself with `node --import tsx` once, so plain `node scripts/check-release.mjs`
 * works as long as tsx is installed (it is an existing devDependency).
 *
 * Output: `reports/release-check.json`. Exit 0 when every non-skipped check
 * passes, 1 otherwise.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPORT_FILE = join(ROOT, 'reports', 'release-check.json');
const RELEASE_NOTES = 'packages/ui/src/pages/settings/release-notes.js';

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function loadCleanupModuleViaTsx() {
  const self = fileURLToPath(import.meta.url);
  const child = spawnSync(
    process.execPath,
    ['--import', 'tsx', self, ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, YTVDLT_RELEASE_CHECK_TSX: '1' }, cwd: ROOT },
  );
  process.exit(child.status ?? 1);
}

const cleanupModule = await (async () => {
  try {
    // Reuse the production module itself — the whitelist regex is NOT copied.
    return await import('../apps/desktop/src/main/app-update-cleanup.ts');
  } catch (cause) {
    if (process.env.YTVDLT_RELEASE_CHECK_TSX !== '1') {
      console.warn('[release-check] TS import needs the tsx loader — re-executing with --import tsx ...');
      await loadCleanupModuleViaTsx();
    }
    console.error('[release-check] cannot import the cleanup module even with tsx:', cause);
    process.exit(1);
  }
})();

/**
 * `--flag value` reader. A missing / empty / next-flag value is a usage error,
 * never a silent fallback: `--version` without a value used to fall through to
 * the tree version, and `--latest-yml` without a value used to fall back to the
 * default path — both report a pass the caller did not ask for (D-313).
 */
function optionValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (typeof value !== 'string' || value.trim() === '' || value.startsWith('--')) {
    console.error(`[release-check] usage: ${flag} <value> — 缺少取值，拒绝把空值当作通过`);
    process.exit(2);
  }
  return value.trim();
}

const KNOWN_CHECKS = [
  'version-consistency', 'release-notes', 'changelog', 'build-history',
  'latest-yml', 'cleanup-whitelist',
];

const requestedVersion = optionValue('--version');
const latestYmlOverride = optionValue('--latest-yml');
const onlyArg = optionValue('--only');
const onlyChecks = onlyArg === undefined
  ? null
  : new Set(onlyArg.split(',').map((id) => id.trim()).filter((id) => id.length > 0));
if (onlyChecks !== null) {
  const unknown = [...onlyChecks].filter((id) => !KNOWN_CHECKS.includes(id));
  if (onlyChecks.size === 0 || unknown.length > 0) {
    console.error(`[release-check] usage: --only <${KNOWN_CHECKS.join('|')}>[,id...]（收到 ${onlyArg}）`);
    process.exit(2);
  }
}

const checks = [];
const record = (id, status, detail) => {
  checks.push({ id, status, detail });
  const mark = status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL';
  console.log(`[release-check] ${mark} ${id}: ${detail}`);
};

/** `--only` gate: an excluded check is recorded SKIP, never dropped silently. */
const wants = (id) => {
  if (onlyChecks === null || onlyChecks.has(id)) return true;
  record(id, 'skip', `--only=${[...onlyChecks].join(',')} 未选择该检查`);
  return false;
};

// 1 · version consistency across the two package.json files.
const rootPkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const appPkg = JSON.parse(await readFile(join(ROOT, 'apps/desktop/package.json'), 'utf8'));
const version = requestedVersion ?? rootPkg.version;
if (wants('version-consistency')) {
  if (rootPkg.version !== appPkg.version) {
    record('version-consistency', 'fail', `root=${rootPkg.version} != app=${appPkg.version}`);
  } else if (requestedVersion !== undefined && requestedVersion !== rootPkg.version) {
    // D-313: the old `|| versionArgIndex >= 0` made ANY --version value pass,
    // so `--version 9.9.9` reported a consistent tree. A version that is not
    // in both files cannot be released from this tree.
    record(
      'version-consistency',
      'fail',
      `--version ${requestedVersion} 与仓库版本 ${rootPkg.version} 不一致 — 先把 root 与 apps/desktop 两个 package.json 一起升到该版本再发版`,
    );
  } else {
    record(
      'version-consistency',
      'pass',
      `root=${rootPkg.version} app=${appPkg.version}${requestedVersion !== undefined ? ` (checking version ${requestedVersion})` : ''}`,
    );
  }
}

// 2 · the bundled release-notes catalogue carries the version.
if (wants('release-notes')) {
  const notesSource = await readFile(join(ROOT, ...RELEASE_NOTES.split('/')), 'utf8');
  const hasEntry = new RegExp(`version:\\s*['"]${escapeRegExp(version)}['"]`).test(notesSource);
  record(
    'release-notes',
    hasEntry ? 'pass' : 'fail',
    hasEntry
      ? `${RELEASE_NOTES} has a ${version} entry`
      : `${RELEASE_NOTES} has no ${version} entry — D-287 requires it before packaging`,
  );
}

// 3 · CHANGELOG row.
if (wants('changelog')) {
  const changelog = await readFile(join(ROOT, 'docs', 'CHANGELOG.md'), 'utf8');
  const hasRow = new RegExp(`\\|\\s*${escapeRegExp(version)}\\s*\\|`).test(changelog);
  record(
    'changelog',
    hasRow ? 'pass' : 'fail',
    hasRow ? `docs/CHANGELOG.md has a ${version} row` : `docs/CHANGELOG.md has no ${version} row`,
  );
}

// 4 · BUILD-HISTORY section.
if (wants('build-history')) {
  const buildHistory = await readFile(join(ROOT, 'docs', 'BUILD-HISTORY.md'), 'utf8');
  const hasSection = new RegExp(`^##\\s*${escapeRegExp(version)}[（ (]`, 'm').test(buildHistory);
  record(
    'build-history',
    hasSection ? 'pass' : 'fail',
    hasSection
      ? `docs/BUILD-HISTORY.md has a ${version} section`
      : `docs/BUILD-HISTORY.md has no "## ${version}" section`,
  );
}

// 5 · latest.yml asset naming (§9 pitfall 18) — the default dist folder is not
// committed, so its absence is a SKIP. An EXPLICIT `--latest-yml <path>` is a
// different contract (D-316): the caller named one concrete file, and a file
// that is not there means the check looked at nothing. That must FAIL, not
// skip — otherwise a typo'd path in desktop-pack silently passes the step that
// exists to catch an asset-name mismatch.
if (wants('latest-yml')) {
  const explicitLatestYml = latestYmlOverride !== undefined;
  const latestYmlPath = latestYmlOverride ?? join(ROOT, `dist-${version}`, 'latest.yml');
  let latestYmlText = null;
  try { latestYmlText = await readFile(latestYmlPath, 'utf8'); } catch { latestYmlText = null; }
  if (latestYmlText === null) {
    record(
      'latest-yml',
      explicitLatestYml ? 'fail' : 'skip',
      explicitLatestYml
        ? `${relative(ROOT, latestYmlPath)} not found — an explicit --latest-yml path must exist; a missing file is a FAIL, not a SKIP`
        : `${relative(ROOT, latestYmlPath)} not found (dist is not committed) — check again with --latest-yml before publishing`,
    );
  } else {
    const dotted = `YTVDLT.Setup.${version}.exe`;
    const spaced = `YTVDLT Setup ${version}.exe`;
    const referencesDotted = latestYmlText.includes(dotted);
    const referencesSpaced = latestYmlText.includes(spaced);
    record(
      'latest-yml',
      referencesDotted && !referencesSpaced ? 'pass' : 'fail',
      referencesDotted && !referencesSpaced
        ? `latest.yml references the GitHub-normalised asset name ${dotted}`
        : `latest.yml must reference ${dotted} (spaced name present: ${referencesSpaced}, dotted present: ${referencesDotted})`,
    );
  }
}

// 6 · drive the REAL cleanup module through its exported API with an
// in-memory storage port — the whitelist regex itself is never copied here.
if (wants('cleanup-whitelist')) {
  const storage = new Map();
  const memoryFiles = {
    read: async (path) => {
      const value = storage.get(path);
      if (value === undefined) throw new Error(`ENOENT: ${path}`);
      return value;
    },
    write: async (path, data) => { storage.set(path, data); },
    isRegularFile: async () => true,
    hash: async () => 'x',
    list: async () => [],
    remove: async () => {},
  };
  const { rememberPendingUpdate } = cleanupModule;
  const sha256 = 'a'.repeat(64);
  for (const [label, installerName, expected] of [
    ['dotted release asset', `YTVDLT.Setup.${version}.exe`, true],
    ['spaced local build name', `YTVDLT Setup ${version}.exe`, true],
    ['foreign name rejected', `SomeOtherTool.Setup.${version}.exe`, false],
  ]) {
    storage.clear();
    const accepted = await rememberPendingUpdate(
      memoryFiles, 'C:/tmp/updates', '0.0.1', version, `C:/tmp/updates/${installerName}`, sha256,
    );
    record(
      'cleanup-whitelist',
      accepted === expected ? 'pass' : 'fail',
      `${label} "${installerName}" -> ${accepted ? 'accepted' : 'rejected'} (expected ${expected ? 'accept' : 'reject'})`,
    );
  }
}

const failed = checks.filter((c) => c.status === 'fail');
const skipped = checks.filter((c) => c.status === 'skip');
const report = {
  generatedAt: new Date().toISOString(),
  version,
  checks,
  passed: failed.length === 0,
};
await mkdir(dirname(REPORT_FILE), { recursive: true });
await writeFile(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`[release-check] version ${version}: ${checks.length - failed.length - skipped.length} pass, ${skipped.length} skip, ${failed.length} fail -> ${relative(ROOT, REPORT_FILE)}`);
process.exitCode = failed.length === 0 ? 0 : 1;
