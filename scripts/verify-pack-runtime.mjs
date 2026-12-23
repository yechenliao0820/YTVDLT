#!/usr/bin/env node
/**
 * D-365 · formal-pack runtime lock check.
 *
 * Reads the committed `resources/runtime-lock.json` and the generated
 * `resources/runtime/win-x64/runtime-manifest.json`, then runs the pure
 * `packLockIssues()` comparison from `scripts/lib/runtime-lock.mjs`.
 * Prints OK or every FAIL issue and exits 1 on any mismatch.
 *
 * Run directly (no npm script; root package.json is frozen): `node scripts/verify-pack-runtime.mjs`
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packLockIssues } from './lib/runtime-lock.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LOCK_PATH = join(ROOT, 'resources', 'runtime-lock.json');
const MANIFEST_PATH = join(ROOT, 'resources', 'runtime', 'win-x64', 'runtime-manifest.json');

async function readOptional(filePath) {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

const lockText = await readOptional(LOCK_PATH);
const manifestText = await readOptional(MANIFEST_PATH);
const issues = packLockIssues(lockText, manifestText);

if (issues.length === 0) {
  console.log(`[verify-pack-runtime] OK — ${relative(ROOT, LOCK_PATH)} matches ${relative(ROOT, MANIFEST_PATH)} (yt-dlp.exe)`);
} else {
  console.error(`[verify-pack-runtime] FAIL — ${issues.length} issue(s):`);
  for (const issue of issues) console.error(`  - ${issue}`);
  process.exitCode = 1;
}
