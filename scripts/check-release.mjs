#!/usr/bin/env node
/**
 * P0 gate · release consistency check (owner decision 2026-11-28, D-295).
 *
 * Verifies that the tree is consistent for the version being asked about —
 * the current one by default, or `--version X` before tagging a release:
 *
 *   1. version-consistency  — root `package.json` and
 *      `apps/desktop/package.json` carry the SAME version (manual §7: 两处必须一致);
 *   2. release-notes        — `packages/ui/src/pages/settings/release-notes.js`
 *      has an entry for the version (D-287: 打包前先补本版说明);
 *   3. changelog            — `docs/CHANGELOG.md` has a row for the version;
 *   4. build-history        — `docs/BUILD-HISTORY.md` has a section for the version;
 *   5. latest.yml           — when `dist-<version>/latest.yml` exists (or
 *      `--latest-yml <path>` is given), its `url`/`path` must reference the
 *      GitHub-normalised DOT asset name, never the spaced local name (§9 坑 18);
 *      absent dist is a SKIP, not a failure (dist/ is not committed);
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

const versionArgIndex = process.argv.indexOf('--version');
const version = versionArgIndex >= 0
  ? process.argv[versionArgIndex + 1]
  : JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')).version;
const latestYmlArgIndex = process.argv.indexOf('--latest-yml');
const latestYmlOverride = latestYmlArgIndex >= 0 ? process.argv[latestYmlArgIndex + 1] : undefined;

const checks = [];
const record = (id, status, detail) => {
  checks.push({ id, status, detail });
  const mark = status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL';
  console.log(`[release-check] ${mark} ${id}: ${detail}`);
};

// 1 · version consistency across the two package.json files.
const rootPkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const appPkg = JSON.parse(await readFile(join(ROOT, 'apps/desktop/package.json'), 'utf8'));
if (rootPkg.version === appPkg.version) {
  const consistent = version === rootPkg.version || versionArgIndex >= 0;
  record(
    'version-consistency',
    consistent ? 'pass' : 'fail',
    consistent
      ? `root=${rootPkg.version} app=${appPkg.version}${versionArgIndex >= 0 ? ` (checking future version ${version})` : ''}`
      : `root/app agree on ${rootPkg.version} but that is not the checked version ${version} — tag a release only after both files are bumped`,
  );
} else {
  record('version-consistency', 'fail', `root=${rootPkg.version} != app=${appPkg.version}`);
}

// 2 · the bundled release-notes catalogue carries the version.
const notesSource = await readFile(join(ROOT, ...RELEASE_NOTES.split('/')), 'utf8');
record(
  'release-notes',
  new RegExp(`version:\\s*['"]${escapeRegExp(version)}['"]`).test(notesSource) ? 'pass' : 'fail',
  new RegExp(`version:\\s*['"]${escapeRegExp(version)}['"]`).test(notesSource)
    ? `${RELEASE_NOTES} has a ${version} entry`
    : `${RELEASE_NOTES} has no ${version} entry — D-287 requires it before packaging`,
);

// 3 · CHANGELOG row.
const changelog = await readFile(join(ROOT, 'docs', 'CHANGELOG.md'), 'utf8');
record(
  'changelog',
  new RegExp(`\\|\\s*${escapeRegExp(version)}\\s*\\|`).test(changelog) ? 'pass' : 'fail',
  new RegExp(`\\|\\s*${escapeRegExp(version)}\\s*\\|`).test(changelog)
    ? `docs/CHANGELOG.md has a ${version} row`
    : `docs/CHANGELOG.md has no ${version} row`,
);

// 4 · BUILD-HISTORY section.
const buildHistory = await readFile(join(ROOT, 'docs', 'BUILD-HISTORY.md'), 'utf8');
record(
  'build-history',
  new RegExp(`^##\\s*${escapeRegExp(version)}[（ (]`, 'm').test(buildHistory) ? 'pass' : 'fail',
  new RegExp(`^##\\s*${escapeRegExp(version)}[（ (]`, 'm').test(buildHistory)
    ? `docs/BUILD-HISTORY.md has a ${version} section`
    : `docs/BUILD-HISTORY.md has no "## ${version}" section`,
);

// 5 · latest.yml asset naming (§9 pitfall 18) — only enforceable when the
// dist folder of that version is present; it is not committed to the repo.
const latestYmlPath = latestYmlOverride ?? join(ROOT, `dist-${version}`, 'latest.yml');
let latestYmlText = null;
try { latestYmlText = await readFile(latestYmlPath, 'utf8'); } catch { latestYmlText = null; }
if (latestYmlText === null) {
  record('latest-yml', 'skip', `${relative(ROOT, latestYmlPath)} not found (dist is not committed) — check again with --latest-yml before publishing`);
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

// 6 · drive the REAL cleanup module through its exported API with an
// in-memory storage port — the whitelist regex itself is never copied here.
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
const cleanupResults = [];
for (const [label, installerName, expected] of [
  ['dotted release asset', `YTVDLT.Setup.${version}.exe`, true],
  ['spaced local build name', `YTVDLT Setup ${version}.exe`, true],
  ['foreign name rejected', `SomeOtherTool.Setup.${version}.exe`, false],
]) {
  storage.clear();
  const accepted = await rememberPendingUpdate(
    memoryFiles, 'C:/tmp/updates', '0.0.1', version, `C:/tmp/updates/${installerName}`, sha256,
  );
  cleanupResults.push({ label, installerName, accepted, expected });
  record(
    'cleanup-whitelist',
    accepted === expected ? 'pass' : 'fail',
    `${label} "${installerName}" -> ${accepted ? 'accepted' : 'rejected'} (expected ${expected ? 'accept' : 'reject'})`,
  );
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
