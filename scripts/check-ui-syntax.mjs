#!/usr/bin/env node
/**
 * Renderer-syntax gate (2026-12-13, 事故后补).
 *
 * 为什么有这道闸：`packages/ui/src` 是**经典脚本**（不是模块、不走打包器），
 * 浏览器 `<script src>` 里语法错误的表现是「整段静默不执行」——没有红屏、没有日志，
 * 只有一个功能默默失效。0.3.6 就是这样：`release-notes.js` 少了一个 `{`，
 * 设置页「本版更新内容」于是永远显示「此版本没有附带更新说明」，而把它打进了安装包
 * 也没人拦（`check-file-size` 只数行、`check-release` 只 grep 版本字符串、typecheck 不覆盖 .js）。
 *
 * 判据只有一条：每个 `.js` 必须能被 **当作经典脚本** 解析。用 `vm.Script` 而不是
 * `import()` / `require()`：后两者会把文件当模块或执行它，而这里要验的正是
 * 「浏览器按 `<script>` 逐行读它时会不会报语法错误」。
 *
 * 只读：不写任何产物，除了 `reports/ui-syntax.json`。
 *
 * 用法：node scripts/check-ui-syntax.mjs
 */
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { classifyCliEntry } from './lib/cli-entry.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPORT_FILE = join(ROOT, 'reports', 'ui-syntax.json');

/** 渲染层源码（构建时逐字节复制进 `apps/desktop/dist`，所以源头通过即可）。 */
const SCAN_TARGET = 'packages/ui/src';

async function collectScripts(dir) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await collectScripts(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * 把每个文件当作经典脚本解析一次。
 * @returns {{ files: number, failures: Array<{file: string, message: string, line: number|null}> }}
 */
export async function scanUiSyntax() {
  const dir = join(ROOT, ...SCAN_TARGET.split('/'));
  const files = (await collectScripts(dir)).sort();
  const failures = [];
  for (const full of files) {
    const rel = relative(ROOT, full).split(sep).join('/');
    const source = await readFile(full, 'utf8');
    try {
      // `vm.Script` 只编译不执行——语法错误在这里就抛，副作用为零。
      new vm.Script(source, { filename: rel });
    } catch (error) {
      const stack = String(error && error.stack ? error.stack : error);
      const lineMatch = /:(\d+)\s*$/m.exec(stack) ?? /:(\d+):\d+/.exec(stack);
      failures.push({
        file: rel,
        message: String(error && error.message ? error.message : error),
        line: lineMatch === null ? null : Number(lineMatch[1]),
      });
    }
  }
  return { files: files.length, failures };
}

async function report(result) {
  await mkdir(join(ROOT, 'reports'), { recursive: true });
  await writeFile(REPORT_FILE, `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    scannedFiles: result.files,
    failures: result.failures,
  }, null, 2)}\n`, 'utf8');
}

const cliEntry = classifyCliEntry(import.meta.url);
if (cliEntry === 'unconfirmed') {
  console.error(
    '[ui-syntax] refusing to exit 0: argv[1] looks like this gate but its identity could not be confirmed '
    + `(${process.argv[1]} vs ${fileURLToPath(import.meta.url)}) — re-run as \`node scripts/check-ui-syntax.mjs\``,
  );
  process.exitCode = 2;
} else if (cliEntry === 'entry') {
  const result = await scanUiSyntax();
  await report(result);
  if (result.failures.length === 0) {
    console.log(`[ui-syntax] ${result.files} classic scripts parsed, 0 failures -> reports/ui-syntax.json`);
  } else {
    for (const failure of result.failures) {
      console.error(`[ui-syntax] FAIL ${failure.file}${failure.line === null ? '' : `:${failure.line}`} — ${failure.message}`);
    }
    console.error(`[ui-syntax] ${result.failures.length} of ${result.files} scripts cannot be parsed as a classic script`);
    process.exitCode = 1;
  }
}
