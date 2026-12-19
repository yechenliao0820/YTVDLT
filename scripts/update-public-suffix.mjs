#!/usr/bin/env node
/**
 * Regenerate `packages/core/src/net/public-suffix.json` from the official list.
 *
 * Why a vendored snapshot instead of a dependency: this project has ZERO runtime
 * dependencies (D-61 whitelist), so `tldts` / `psl` are not options, and the
 * decision has to work offline on a packaged build.
 *
 * What is kept: every exact rule (including the single-label TLDs such as `com`,
 * so the predicate is truthful on its own rather than relying on a caller-side
 * floor) plus the wildcard / exception sets. 17k input lines collapse to the
 * rules alone — the alphabetical comment blocks in the source are dropped.
 *
 * Usage:
 *   node scripts/update-public-suffix.mjs            # fetch and rewrite
 *   node scripts/update-public-suffix.mjs --check     # fail if the file is stale
 *
 * `--check` only verifies the file is present, shaped correctly and not older
 * than 400 days; it does NOT hit the network (CI has no business fetching a
 * moving upstream list — same reasoning as `check-runtime.mjs`).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, domainToASCII } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(ROOT, 'packages', 'core', 'src', 'net', 'public-suffix.json');
const SOURCE_URL = 'https://publicsuffix.org/list/public_suffix_list.dat';
const MAX_AGE_DAYS = 400;

/** Add the punycode (`xn--`) form of every non-ASCII rule (D-364). */
export function addAsciiVariants(rules) {
  const add = (entries) => {
    const out = new Set(entries);
    for (const entry of entries) {
      const ascii = domainToASCII(entry);
      if (ascii !== '' && ascii !== entry) out.add(ascii);
    }
    return [...out].sort();
  };
  return {
    suffixes: add(rules.suffixes),
    wildcards: add(rules.wildcards),
    exceptions: add(rules.exceptions),
  };
}

/** Parse the official file into the three rule sets, keeping only what can matter. */
export function extractRules(text) {
  const suffixes = new Set();
  const wildcards = new Set();
  const exceptions = new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    const hash = rawLine.indexOf('//');
    const line = (hash >= 0 ? rawLine.slice(0, hash) : rawLine).trim();
    if (line === '') continue;
    if (line.startsWith('!')) {
      const exception = line.slice(1).trim().toLowerCase();
      if (exception !== '') exceptions.add(exception);
      continue;
    }
    if (line.startsWith('*.')) {
      const parent = line.slice(2).trim().toLowerCase();
      if (parent !== '') wildcards.add(parent);
      continue;
    }
    const domain = line.toLowerCase();
    if (domain !== '') suffixes.add(domain);
  }
  return {
    suffixes: [...suffixes].sort(),
    wildcards: [...wildcards].sort(),
    exceptions: [...exceptions].sort(),
  };
}

async function fetchList() {
  const response = await fetch(SOURCE_URL, { redirect: 'follow' });
  if (!response.ok) throw new Error(`[public-suffix] ${SOURCE_URL} → HTTP ${response.status}`);
  const text = await response.text();
  if (!text.includes('BEGIN ICANN DOMAINS')) {
    throw new Error('[public-suffix] response does not look like the public suffix list');
  }
  return text;
}

async function main() {
  const checkOnly = process.argv.includes('--check');

  if (checkOnly) {
    const existing = JSON.parse(await readFile(OUT, 'utf8'));
    const problems = [];
    for (const key of ['suffixes', 'wildcards', 'exceptions']) {
      if (!Array.isArray(existing[key])) problems.push(`${key} is not an array`);
    }
    if (!Array.isArray(existing.suffixes) || existing.suffixes.length < 5_000) {
      problems.push('suffixes looks truncated (< 5000 entries)');
    }
    const fetchedAt = Date.parse(String(existing.fetchedAt));
    if (!Number.isFinite(fetchedAt)) problems.push('fetchedAt is not a date');
    else {
      const ageDays = (Date.now() - fetchedAt) / 86_400_000;
      if (ageDays > MAX_AGE_DAYS) problems.push(`snapshot is ${Math.round(ageDays)} days old (limit ${MAX_AGE_DAYS})`);
    }
    if (!String(existing.$comment ?? '').includes('publicsuffix.org')) {
      problems.push('$comment does not name the upstream source');
    }
    for (const key of ['suffixes', 'wildcards', 'exceptions']) {
      if (!Array.isArray(existing[key])) continue;
      const set = new Set(existing[key]);
      for (const entry of existing[key]) {
        if (/[^\x00-\x7f]/.test(entry)) {
          const ascii = domainToASCII(entry);
          if (ascii !== '' && !set.has(ascii)) {
            problems.push(`${key} missing punycode variant ${ascii} for ${entry}`);
            if (problems.length > 20) break;
          }
        }
      }
    }
    if (problems.length > 0) {
      for (const problem of problems) console.error(`[public-suffix] STALE: ${problem}`);
      process.exitCode = 1;
      return;
    }
    console.log('[public-suffix] snapshot OK');
    return;
  }

  const text = await fetchList();
  const rules = addAsciiVariants(extractRules(text));
  const payload = {
    $comment: [
      'GENERATED FILE — do not edit by hand. Regenerate with:',
      '  node scripts/update-public-suffix.mjs',
      'Source: https://publicsuffix.org/list/public_suffix_list.dat (MPL-2.0).',
      'Only the rules that can matter are kept: multi-label exact rules plus the',
      'wildcard / exception sets. Single-label rules are covered by the existing',
      'two-label floor in `domainAuthorizesHost`. D-364: each non-ASCII rule is',
      'stored in both its Unicode form and its punycode (xn--) form, so ASCII /',
      'punycode cookie domains cannot bypass the public-suffix floor.',
    ].join('\n'),
    source: SOURCE_URL,
    license: 'MPL-2.0',
    fetchedAt: new Date().toISOString().slice(0, 10),
    suffixes: rules.suffixes,
    wildcards: rules.wildcards,
    exceptions: rules.exceptions,
  };
  await writeFile(OUT, `${JSON.stringify(payload, null, 0)}\n`, 'utf8');
  console.log(
    `[public-suffix] wrote ${rules.suffixes.length} suffixes, `
    + `${rules.wildcards.length} wildcards, ${rules.exceptions.length} exceptions `
    + `→ ${OUT}`,
  );
}

await main();
