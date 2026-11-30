#!/usr/bin/env node
/**
 * P0 baseline gate · runtime import cycles (owner decision 2026-11-28, D-295).
 *
 * Builds the module graph of the production sources with the TypeScript AST
 * (the `typescript` package is an existing devDependency — no new dependency)
 * and reports RUNTIME cycles as strongly-connected components (Tarjan).
 *
 * Edge rules:
 *   - relative specifiers and `@ytvdlt/*` workspace packages are resolved
 *     (`@ytvdlt/<pkg>` via that workspace package's `main` field — the same
 *     resolution pnpm/node use, no tsconfig `paths` involved);
 *   - NodeNext-style `.js` specifiers resolve to their `.ts` source;
 *   - `node:*`, bare npm specifiers, `.css` / `.html` / JSON assets are NOT
 *     runtime edges of this graph;
 *   - `import type …` / `export type …` declarations are TYPE edges: the
 *     compiler elides them, so type-only cycles are allowed and excluded;
 *   - dynamic `import()` / `require()` of internal modules counts as a
 *     runtime edge (the subtitle picker is loaded that way).
 *
 * Existing cycles are recorded in `scripts/import-cycle-baseline.json` and
 * reported as "known (baseline)". Only a cycle whose signature is NOT in the
 * baseline fails the gate — the baseline may shrink, never silently grow.
 *
 * Modes:
 *   node scripts/check-import-cycles.mjs                   # check (default)
 *   node scripts/check-import-cycles.mjs --write-baseline  # (re)generate the
 *                                                          # baseline from the
 *                                                          # current graph
 *
 * Output: `reports/import-graph.json`. Exit 0 when no NEW cycles, 1 otherwise.
 */
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const ts = require('typescript');

const BASELINE_FILE = join(ROOT, 'scripts', 'import-cycle-baseline.json');
const REPORT_FILE = join(ROOT, 'reports', 'import-graph.json');

const SCAN_TARGETS = [
  'packages/shared/src',
  'packages/core/src',
  'packages/engine-ytdlp/src',
  'packages/ui/src',
  'apps/desktop/src',
];

async function collectSourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collectSourceFiles(full));
    else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.js'))) {
      files.push(full);
    }
  }
  return files;
}

/** Workspace package name -> absolute entry file (`main` field), the way the
 * bundler and vitest resolve `@ytvdlt/*` (no tsconfig `paths` in this repo). */
async function workspaceAliasMap() {
  const map = new Map();
  for (const pkgDir of ['packages/shared', 'packages/core', 'packages/engine-ytdlp', 'packages/ui']) {
    try {
      const pkg = JSON.parse(await readFile(join(ROOT, pkgDir, 'package.json'), 'utf8'));
      if (typeof pkg.name === 'string' && typeof pkg.main === 'string') {
        map.set(pkg.name, join(ROOT, pkgDir, ...(pkg.main.split('/'))));
      }
    } catch { /* package dir absent — nothing to map */ }
  }
  return map;
}

/** Resolve a module specifier to an absolute source file, or null when it is
 * external (node:*, npm package, asset). Mirrors NodeNext: a `.js` specifier
 * names the compiled sibling, so it maps onto the `.ts` source file. */
async function resolveSpecifier(specifier, importerAbs, aliases) {
  if (specifier.startsWith('@ytvdlt/')) {
    const entry = aliases.get(specifier);
    return entry ?? null;
  }
  if (!specifier.startsWith('.')) return null;
  const base = join(dirname(importerAbs), ...(specifier.split('/')));
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    `${base}.ts`,
    join(base, 'index.ts'),
    base.endsWith('.js') ? base : `${base}.js`,
    join(base, 'index.js'),
  ];
  for (const candidate of candidates) {
    try {
      const stat = await readFile(candidate, 'utf8'); // existence + read in one
      if (candidate.endsWith('.ts') || candidate.endsWith('.js')) return candidate;
      return null; // resolved to a non-source asset — not a graph edge
    } catch { /* try next candidate */ }
  }
  return null;
}

/** Collect internal runtime edges of one source file via the TS AST. */
export function edgesOf(absFile, content) {
  const kind = absFile.endsWith('.ts')
    ? ts.ScriptKind.TS
    : ts.ScriptKind.JS;
  const source = ts.createSourceFile(absFile, content, ts.ScriptTarget.ES2022, /* setParentNodes */ false, kind);
  const edges = [];
  /**
   * `import('./x.js')` / `require('./x.js')` with a single literal argument is
   * a RUNTIME edge — the module is loaded when the call runs, not at compile
   * time. The header of this file has always claimed these are modelled; only
   * `ImportDeclaration` / `ExportDeclaration` were actually visited, so a
   * dynamic cycle was invisible (D-313). Specifiers that resolve outside the
   * graph (node:*, bare packages) are dropped by resolveSpecifier as usual.
   */
  const dynamicCallSpecifier = (node) => {
    if (!ts.isCallExpression(node) || node.arguments.length !== 1) return null;
    const arg = node.arguments[0];
    if (arg.kind !== ts.SyntaxKind.StringLiteral && arg.kind !== ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
      return null;
    }
    const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
    return isDynamicImport || isRequire ? arg.text : null;
  };
  const visit = (node) => {
    // `import type … from 'x'` and `export type … from 'x'` are elided at
    // runtime — record them as type edges so the report shows them, but the
    // cycle detector only walks runtime edges.
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)) {
      const spec = node.moduleSpecifier;
      if (spec !== undefined && ts.isStringLiteral(spec)) {
        const isType =
          (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true) ||
          (ts.isExportDeclaration(node) && node.isTypeOnly === true);
        edges.push({ specifier: spec.text, type: isType ? 'type' : 'runtime' });
      }
    }
    const dynamic = dynamicCallSpecifier(node);
    if (dynamic !== null) edges.push({ specifier: dynamic, type: 'runtime' });
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return edges;
}

function normalize(file) {
  return relative(ROOT, file).split(sep).join('/');
}

async function buildGraph() {
  const aliases = await workspaceAliasMap();
  const nodes = new Map(); // normalized file -> { id, abs }
  const runtimeEdges = new Map(); // normalized file -> Set<normalized target>
  const typeEdges = new Map(); // normalized file -> Set<normalized target>
  const resolveCache = new Map(); // `${importer}|${specifier}` -> normalized|null

  for (const target of SCAN_TARGETS) {
    const dir = join(ROOT, ...target.split('/'));
    let files;
    try { files = await collectSourceFiles(dir); } catch { continue; }
    for (const abs of files) {
      const id = normalize(abs);
      nodes.set(id, { abs });
      runtimeEdges.set(id, new Set());
      typeEdges.set(id, new Set());
    }
  }

  for (const [id, { abs }] of nodes) {
    const content = await readFile(abs, 'utf8');
    for (const { specifier, type } of edgesOf(abs, content)) {
      const cacheKey = `${id}|${specifier}`;
      let resolved = resolveCache.get(cacheKey);
      if (resolved === undefined) {
        const absResolved = await resolveSpecifier(specifier, abs, aliases);
        resolved = absResolved === null ? null : normalize(absResolved);
        resolveCache.set(cacheKey, resolved);
      }
      if (resolved === null || !nodes.has(resolved)) continue;
      (type === 'type' ? typeEdges : runtimeEdges).get(id).add(resolved);
    }
  }
  return { nodes, runtimeEdges, typeEdges };
}

/** Tarjan SCC over the runtime graph; returns SCCs with >1 member or a self-loop. */
export function findCycles(nodes, runtimeEdges) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];
  let counter = 0;

  const strongconnect = (v) => {
    // Iterative Tarjan (recursion depth on a 250-node graph is fine either way,
    // but an explicit stack keeps the script portable across settings).
    const call = [[v, 0]];
    const iterators = new Map();
    iterators.set(v, [...(runtimeEdges.get(v) ?? [])].values());
    index.set(v, counter); low.set(v, counter); counter += 1;
    stack.push(v); onStack.add(v);
    while (call.length > 0) {
      const frame = call[call.length - 1];
      const [u] = frame;
      const it = iterators.get(u);
      let advanced = false;
      for (const w of it) {
        if (index.get(w) === undefined) {
          index.set(w, counter); low.set(w, counter); counter += 1;
          stack.push(w); onStack.add(w);
          iterators.set(w, [...(runtimeEdges.get(w) ?? [])].values());
          call.push([w, u]);
          advanced = true;
          break;
        } else if (onStack.has(w)) {
          low.set(u, Math.min(low.get(u), index.get(w)));
        }
      }
      if (advanced) continue;
      call.pop();
      if (call.length > 0) {
        const parent = call[call.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(u)));
      }
      if (low.get(u) === index.get(u)) {
        const component = [];
        for (;;) {
          const w = stack.pop();
          onStack.delete(w);
          component.push(w);
          if (w === u) break;
        }
        component.sort();
        if (component.length > 1 || (runtimeEdges.get(component[0]) ?? new Set()).has(component[0])) {
          sccs.push(component);
        }
      }
    }
  };

  for (const id of [...nodes.keys()].sort()) {
    if (index.get(id) === undefined) strongconnect(id);
  }
  sccs.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return sccs;
}

const cycleSignature = (cycle) => cycle.join(' -> ');

async function writeBaseline(graph, cycles) {
  const payload = {
    $comment: 'P0 import-cycle baseline (D-295). Each entry is one strongly-connected component of the RUNTIME import graph at baseline time, sorted node list joined by " -> ". The check only fails on a cycle whose signature is NOT listed here. Shrink freely when a cycle disappears; grow only with a decision record.',
    cycles: cycles.map(cycleSignature),
  };
  await writeFile(BASELINE_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[import-cycles] baseline written: ${cycles.length} known cycles -> ${relative(ROOT, BASELINE_FILE)}`);
}

async function check() {
  const graph = await buildGraph();
  const cycles = findCycles(graph.nodes, graph.runtimeEdges);
  const raw = await readFile(BASELINE_FILE, 'utf8');
  const baseline = new Set(JSON.parse(raw).cycles ?? []);

  const known = [];
  const newCycles = [];
  for (const cycle of cycles) {
    const signature = cycleSignature(cycle);
    (baseline.has(signature) ? known : newCycles).push(cycle);
  }

  const edgeCount = [...graph.runtimeEdges.values()].reduce((sum, set) => sum + set.size, 0);
  const typeEdgeCount = [...graph.typeEdges.values()].reduce((sum, set) => sum + set.size, 0);
  const report = {
    generatedAt: new Date().toISOString(),
    nodes: graph.nodes.size,
    runtimeEdges: edgeCount,
    typeEdges: typeEdgeCount,
    cyclesFound: cycles.length,
    knownBaselineCycles: known,
    newCycles,
  };
  await mkdir(dirname(REPORT_FILE), { recursive: true });
  await writeFile(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`[import-cycles] graph: ${graph.nodes.size} modules, ${edgeCount} runtime edges, ${typeEdgeCount} type edges`);
  for (const cycle of known) console.log(`[import-cycles] known (baseline): ${cycleSignature(cycle)}`);
  for (const cycle of newCycles) console.error(`[import-cycles] NEW CYCLE: ${cycleSignature(cycle)}`);
  console.log(`[import-cycles] ${cycles.length} cycles total, ${newCycles.length} new -> ${relative(ROOT, REPORT_FILE)}`);
  return newCycles.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--write-baseline')) {
    const graph = await buildGraph();
    const cycles = findCycles(graph.nodes, graph.runtimeEdges);
    await writeBaseline(graph, cycles);
  } else {
    process.exitCode = await check();
  }
}
