/**
 * Acceptance · CLI dispatch (D-314, move-only extraction).
 *
 * `scripts/acceptance.mjs` stays the entry point (thin wrapper) so every
 * existing command line — local-gate, docs, CI — keeps working unchanged.
 *
 *   node scripts/acceptance.mjs --milestone M1   (default)
 *   node scripts/acceptance.mjs --milestone M5 --no-collect
 */
import { mkdir } from 'node:fs/promises';
import { REPORTS } from './shared.mjs';
import { runM1 } from './m1.mjs';
import { runM2 } from './m2.mjs';
import { runM3 } from './m3.mjs';
import { runM4 } from './m4.mjs';
import { runM5 } from './m5.mjs';

async function main() {
  await mkdir(REPORTS, { recursive: true });
  // Accept both `--milestone=M2` and `--milestone M2` (the brief uses the space form).
  const milestoneArgIndex = process.argv.findIndex((a) => a === '--milestone' || a.startsWith('--milestone='));
  const milestone = milestoneArgIndex === -1
    ? 'M1'
    : (process.argv[milestoneArgIndex].includes('=')
      ? process.argv[milestoneArgIndex].split('=')[1]
      : process.argv[milestoneArgIndex + 1]) ?? 'M1';
  if (milestone === 'M2') { await runM2(); return; }
  if (milestone === 'M3') { await runM3(); return; }
  if (milestone === 'M4') { await runM4(); return; }
  if (milestone === 'M5') { await runM5(); return; }
  await runM1();
}

main().catch((error) => {
  console.error(`[acceptance] fatal: ${error.stack || error.message}`);
  process.exitCode = 1;
});
