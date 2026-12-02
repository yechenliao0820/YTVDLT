/**
 * ProcessPort adapter — extracted verbatim from node-ports.ts (D-317 · S7B).
 *
 * D-133 / D-137 / D-144 / D-235 live here: byte-bounded spawn, the overflow
 * and timeout kills (both through killTree), and the settle deadline that
 * keeps a failed tree-kill from hanging the caller. Move-only extraction:
 * node-ports.ts re-exports OVERFLOW_SETTLE_GRACE_MS for the existing imports.
 */
import { spawn as spawnProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ProcessPort, SpawnResult } from '@ytvdlt/shared';
import { TERMINATION_UNCONFIRMED_MARKER } from '@ytvdlt/shared';
import { createStreamingProcessPort } from './process-streaming.js';
import { createBoundedOutput, OUTPUT_LIMIT_MARKER, type BoundedOutput } from './output-limiter.js';

/**
 * R1-07 — how long an overflowed child gets to die before the promise settles
 * without it.
 *
 * WHY A SECOND DEADLINE EXISTS: the overflow kill goes through `taskkill /T`,
 * which is an external process and can genuinely fail (the child already
 * exited, access denied, a PID recycled in the gap). `killTree()`'s rejection is
 * swallowed — correctly, there is nothing better to do — but then the only
 * thing that could settle the promise was the caller's `timeoutMs`. Every
 * current caller passes one; the next one might not, and the cost of that
 * mistake is a hung pre-check with no error at all.
 *
 * 5 s is deliberately longer than the ~2 s a Windows tree-kill takes in the
 * measured runs and shorter than every bounded caller's own timeout (20 s
 * pre-check, 30 s catalog list), so in practice this timer never fires first —
 * it is a floor, not the normal path. Asserted by a unit test so the bound
 * cannot silently grow past a caller's timeout.
 */
export const OVERFLOW_SETTLE_GRACE_MS = 5_000;

export function processPort(): ProcessPort {
  const streaming = createStreamingProcessPort();

  /**
   * D-133 (TASK-02): bounded `spawn()`.
   *
   * Counts BYTES, not characters — a CJK playlist title costs 3 UTF-8 bytes per
   * glyph, so a limit expressed in JS string length is off by up to 3x exactly
   * for the users this app ships to.
   *
   * Unbounded is the DEFAULT and is byte-identical to the legacy path: the
   * playlist probe passes ceilings, a metadata probe and every other caller
   * leave them unset. A normal download never reaches here at all (it uses
   * `spawnStreaming`), so no transfer can be killed by this.
   *
   * The overflow kill and the timeout kill both go through `killTree()` — a
   * bare `child.kill()` does not stop a yt-dlp onefile bootloader (§9 坑 21),
   * which is what the old timeout path used.
   */
  const spawn: ProcessPort['spawn'] = (file, argv, opts) => {
    const bounded = opts.maxStdoutBytes !== undefined || opts.maxStderrBytes !== undefined;
    const outLimit: BoundedOutput | null = bounded ? createBoundedOutput(opts.maxStdoutBytes) : null;
    const errLimit: BoundedOutput | null = bounded ? createBoundedOutput(opts.maxStderrBytes) : null;

    return new Promise((resolve) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawnProcess(file, [...argv], {
          shell: false,
          windowsHide: true,
          cwd: opts.cwd,
          env: { ...process.env, ...(opts.env ?? {}) },
        });
      } catch (error) {
        resolve({
          exitCode: null,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
          timedOut: false,
        });
        return;
      }

      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;
      let overflowed = false;
      /** T5: the caller's `signal` fired — the run was cancelled, not timed out. */
      let aborted = false;
      /** T5: the listener registered on the caller's signal, for teardown. */
      let abortListener: (() => void) | null = null;
      /** D-137: a `close`/`error` event is the only PROOF that the tree exited. */
      let exitObserved = false;
      /** null = not attempted / still in flight; false = the tree kill failed. */
      let killConfirmed: boolean | null = null;

      // The collector owns the accepted prefix once it exists; the plain string
      // is authoritative only on the unbounded path.
      const currentStdout = (): string => (outLimit === null ? stdout : outLimit.text());
      const currentStderr = (): string => (errLimit === null ? stderr : errLimit.text());
      const overflowNote = (): string => (overflowed ? `\n${OUTPUT_LIMIT_MARKER}` : '');
      /**
       * D-137 (F-03): stamped only when we must settle WITHOUT having seen the
       * child exit and the tree kill was not confirmed. It says "a process tree
       * MAY still be alive"; it never turns the result into a success — the
       * `exitCode: null` above keeps every success path closed.
       *
       * Deliberately a neutral fixed string, like OUTPUT_LIMIT_MARKER: no word
       * from the error-mapper keyword table, so it cannot be mislabelled as a
       * network/permission failure.
       */
      const terminationNote = (): string => (
        (overflowed || timedOut) && !exitObserved && killConfirmed !== true
          ? `\n${TERMINATION_UNCONFIRMED_MARKER}` : ''
      );

      let timer: NodeJS.Timeout | null = null;
      /** R1-07: the overflow deadline, kept separate from the caller's timeout. */
      let settleTimer: NodeJS.Timeout | null = null;
      const finish = (result: SpawnResult): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) { clearTimeout(timer); timer = null; }
        if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null; }
        // T5: the caller's signal must not keep a listener after we settled
        // (same listener-hygiene rule as the child's own events below).
        if (abortListener !== null && opts.signal !== undefined) {
          opts.signal.removeEventListener('abort', abortListener);
          abortListener = null;
        }
        // A settled result must never leave listeners behind (TASK-02 C:
        // "不能因为增加输出限制而引入新的进程泄漏或者监听器泄漏").
        child.stdout?.removeAllListeners();
        child.stderr?.removeAllListeners();
        child.removeAllListeners();
        resolve(result);
      };

      /**
       * D-137 (F-03): issue a tree kill and WAIT — with a bound — for its answer.
       * `killTree()` already checks liveness, retries once and falls back to a
       * direct SIGKILL, but its own `taskkill` spawn has no deadline. Racing it
       * against OVERFLOW_SETTLE_GRACE_MS keeps a stuck killer from hanging the
       * pre-check forever while still returning an honest boolean.
       */
      const terminate = (): Promise<boolean> => {
        let raceTimer: NodeJS.Timeout | null = null;
        const bounded = new Promise<boolean>((resolve) => {
          raceTimer = setTimeout(() => resolve(false), OVERFLOW_SETTLE_GRACE_MS);
        });
        const attempt = streaming.killTree(child.pid ?? null, child).catch(() => false);
        return Promise.race([attempt, bounded]).then((ok) => {
          if (raceTimer !== null) clearTimeout(raceTimer);
          // If the child already emitted `close`, we SAW it exit — that is at
          // least as strong as the killer's own liveness poll.
          killConfirmed = exitObserved ? true : ok;
          return killConfirmed;
        });
      };

      /** Kill the TREE on overflow; the flag decides how `close` is reported. */
      const killOnOverflow = (): void => {
        if (overflowed) return;
        overflowed = true;
        void terminate();
        // R1-07: the kill is best-effort — `taskkill` can fail (already gone, an
        // access-denied zombie, a PID recycled between the spawn and the kill),
        // and when it does the `close` event may never arrive. Without this
        // second deadline the promise would hang forever whenever the caller did
        // not pass `timeoutMs` (the metadata probes do pass one; a future caller
        // would be the bug). Settling here is honest: the result already says
        // `exitCode: null` + the overflow marker, so no caller can mistake it
        // for a clean run with a short answer.
        settleTimer = setTimeout(() => {
          settleTimer = null;
          finish({
            exitCode: null, stdout: currentStdout(),
            stderr: `${currentStderr()}${overflowNote()}${terminationNote()}`,
            timedOut,
          });
        }, OVERFLOW_SETTLE_GRACE_MS);
      };

      const onData = (stream: 'stdout' | 'stderr') => (chunk: Buffer | string): void => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        const limit = stream === 'stdout' ? outLimit : errLimit;
        if (limit === null) {
          // Unbounded: exact legacy accumulation, no per-chunk work.
          if (stream === 'stdout') stdout += buffer.toString('utf8');
          else stderr += buffer.toString('utf8');
          return;
        }
        if (limit.push(buffer) === 'exceeded') killOnOverflow();
      };

      child.stdout?.on('data', onData('stdout'));
      child.stderr?.on('data', onData('stderr'));

      if (opts.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          timedOut = true;
          // D-137: wait for the bounded tree-kill answer instead of resolving
          // the instant the kill is issued. A `close` event may already have
          // settled the promise (finish() is idempotent); otherwise this is the
          // honest report of whether the child actually stopped.
          void terminate().then(() => finish({
            exitCode: null, stdout: currentStdout(),
            stderr: `${currentStderr()}${terminationNote()}`, timedOut: true,
          }));
        }, opts.timeoutMs);
      }

      // T5 (append-only): `opts.signal` — the caller cancelled a bounded job.
      // Same kill path as the timeout (killTree / taskkill /T /F — 坑 21), same
      // bounded wait for EXIT EVIDENCE (坑 27: issuing a kill is not proof the
      // tree died), and `close` arriving after the abort reports a poisoned
      // `exitCode: null` exactly like a timeout kill, so no caller can mistake
      // a cancelled run for a clean short one. No stderr marker is appended:
      // the caller passed this signal, so it already knows the run was
      // cancelled — the engine maps `signal.aborted` to the CANCELLED state.
      if (opts.signal !== undefined) {
        const onAbort = (): void => {
          if (settled) return;
          aborted = true;
          void terminate().then(() => finish({
            exitCode: null, stdout: currentStdout(),
            stderr: currentStderr(), timedOut,
          }));
        };
        abortListener = onAbort;
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      child.on('error', (error: Error) => {
        exitObserved = true;
        finish({
          exitCode: null,
          stdout: currentStdout(),
          stderr: `${currentStderr()}${overflowed ? '' : error.message}${overflowNote()}`,
          timedOut,
        });
      });
      child.on('close', (code: number | null) => {
        exitObserved = true;
        finish({
          // An overflow OR timeout OR abort kill is NOT a clean exit: report a
          // null code so the caller errors out instead of `JSON.parse`-ing a
          // truncated blob. D-137: the timeout path now waits for the tree
          // kill, so `close` can legitimately arrive first with taskkill's exit
          // code (1); without `timedOut` here that code would masquerade as a
          // real run.
          exitCode: (overflowed || timedOut || aborted) ? null : code,
          stdout: currentStdout(),
          stderr: `${currentStderr()}${overflowNote()}`,
          timedOut,
        });
      });
    });
  };

  return {
    spawn,
    // M2 append-only: streaming spawn (pid + process-tree kill) and liveness.
    spawnStreaming: streaming.spawnStreaming,
    isAlive: streaming.isAlive,
  };
}
