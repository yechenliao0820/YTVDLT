#!/usr/bin/env node
/**
 * Unique packaging entry (direct `node scripts/pack-desktop.mjs`; no npm/pnpm
 * script — root package.json stays byte-identical to HEAD for frozen-gate R2).
 *
 * Runs the whole chain in order and stops at the first non-zero exit:
 *   1. fetch-runtime --only=all --latest --require-latest (strict latest yt-dlp)
 *   2. fetch-runtime --finalize (manifest from runtime-lock.json only)
 *   3. check-runtime.mjs
 *   4. verify-pack-runtime.mjs (lock vs manifest yt-dlp fields)
 *   5. build-desktop.mjs
 *   6. electron-builder (same flags as docs/BUILD.md §4)
 *
 * Usage:
 *   node scripts/pack-desktop.mjs [--win=nsis|nsis,portable] [--output=dist-<ver>]
 *
 * Defaults: `--win=nsis` (iron rule 9: installer only unless named) and
 * electron-builder's default `dist/` output.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON_BUILDER_CLI = join(ROOT, 'node_modules', 'electron-builder', 'cli.js');

function usage() {
  console.log('usage: node scripts/pack-desktop.mjs [--win=nsis[,portable]] [--output=<dir>]');
}

function parseArgs(argv) {
  const options = { win: 'nsis', output: null, help: false };
  const tokens = [...argv];
  while (tokens.length > 0) {
    const raw = tokens.shift();
    if (raw === '--help' || raw === '-h') options.help = true;
    else if (raw.startsWith('--win=')) options.win = raw.slice('--win='.length);
    else if (raw === '--win') {
      if (tokens.length === 0) throw new Error('--win requires a value');
      options.win = tokens.shift();
    } else if (raw.startsWith('--output=')) options.output = raw.slice('--output='.length);
    else if (raw === '--output') {
      if (tokens.length === 0) throw new Error('--output requires a value');
      options.output = tokens.shift();
    } else {
      throw new Error(`unknown argument: ${raw}`);
    }
  }
  const targets = options.win.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  if (targets.length === 0) throw new Error('--win must name at least one target (e.g. nsis)');
  for (const target of targets) {
    if (!/^[a-z][a-z0-9-]*$/.test(target)) throw new Error(`invalid --win target: ${JSON.stringify(target)}`);
  }
  options.winTargets = [...new Set(targets)];
  if (options.output !== null) {
    if (options.output === '' || /[\r\n\0]/.test(options.output)) throw new Error('--output must be a non-empty path');
  }
  return options;
}

function runStep(stepNumber, total, label, argv, extraEnv = {}) {
  console.log(`\n[pack-desktop] (${stepNumber}/${total}) ${label}`);
  const result = spawnSync(process.execPath, argv, {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, ...extraEnv },
  });
  if (result.error) {
    const error = new Error(`${label} could not start: ${result.error.message}`);
    error.exitCode = 1;
    throw error;
  }
  if (result.status !== 0) {
    const error = new Error(`${label} failed with exit code ${result.status ?? 'null'}`);
    error.exitCode = typeof result.status === 'number' && result.status !== 0 ? result.status : 1;
    throw error;
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[pack-desktop] ${error.message}`);
    usage();
    return 1;
  }
  if (options.help) {
    usage();
    return 0;
  }
  if (!existsSync(ELECTRON_BUILDER_CLI)) {
    console.error(`[pack-desktop] electron-builder CLI not found: ${ELECTRON_BUILDER_CLI} (run pnpm install first)`);
    return 1;
  }

  const scriptSteps = [
    ['fetch runtime (latest · strict)', ['scripts/fetch-runtime.mjs', '--only=all', '--latest', '--require-latest']],
    ['finalize runtime manifest', ['scripts/fetch-runtime.mjs', '--finalize']],
    ['check runtime', ['scripts/check-runtime.mjs']],
    ['verify pack runtime lock', ['scripts/verify-pack-runtime.mjs']],
    ['build desktop bundle', ['scripts/build-desktop.mjs']],
  ];
  const builderArgs = [
    ELECTRON_BUILDER_CLI,
    '--config', 'apps/desktop/electron-builder.yml',
    '--config.directories.buildResources=apps/desktop/build',
    '-c.extraMetadata.main=apps/desktop/dist/main/main.cjs',
    ...(options.output === null ? [] : [`--config.directories.output=${options.output}`]),
    '--win', ...options.winTargets,
  ];
  const total = scriptSteps.length + 1;
  const packageJsonPath = join(ROOT, 'package.json');
  let exitCode = 0;
  let stepNumber = 0;
  let restoreFailed = false;
  try {
    for (const [label, argv] of scriptSteps) {
      stepNumber += 1;
      runStep(stepNumber, total, label, argv);
    }
    // electron-builder rewrites the root package.json in place (handbook §9
    // pitfall 2); restore the exact bytes afterwards even if packaging fails.
    const packageJsonBefore = await readFile(packageJsonPath, 'utf8');
    try {
      stepNumber += 1;
      runStep(stepNumber, total, 'electron-builder package', builderArgs, {
        CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? 'false',
      });
    } finally {
      // D-367: a failing restore must never mask electron-builder's own exit
      // code — report it separately and keep the original outcome.
      try {
        const packageJsonAfter = await readFile(packageJsonPath, 'utf8').catch(() => null);
        if (packageJsonAfter !== packageJsonBefore) {
          await writeFile(packageJsonPath, packageJsonBefore, 'utf8');
          console.log('[pack-desktop] restored root package.json after electron-builder');
        }
      } catch (restoreError) {
        restoreFailed = true;
        console.error(`[pack-desktop] WARNING: could not restore root package.json: ${restoreError.message}`);
      }
    }
  } catch (error) {
    console.error(`[pack-desktop] FAILED: ${error.message}`);
    exitCode = error.exitCode ?? 1;
  }
  if (exitCode !== 0) return exitCode;
  if (restoreFailed) {
    console.error('[pack-desktop] FAILED: root package.json was left rewritten by electron-builder; restore it by hand');
    return 1;
  }
  const output = options.output === null ? 'dist/' : `${options.output}/`;
  console.log(`\n[pack-desktop] OK — targets=${options.winTargets.join(',')} output=${output}`);
  return 0;
}

process.exitCode = await main();
