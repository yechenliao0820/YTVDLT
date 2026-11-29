/**
 * copy-suffix — the queue-side duplicate-name policy around the pure
 * path-resolver primitives (`path-resolver/copy-suffix.ts`: `nextCopySuffix` /
 * `applyCopySuffix`) (P8 8A, D-306).
 *
 * Extracted VERBATIM from `task-queue.ts` as free functions over explicit
 * arguments: the filesystem scan takes injected `readdir`, the truncation
 * WARNING takes injected `appendJsonl` / `nowIso`, and the twin-claim
 * reservation takes the queue's OWN `copySuffixClaims` map (passed by
 * reference — the mutable field stays owned by the class, nothing is copied).
 * The class keeps only the call sites and the field itself.
 */
import type { TaskRecord } from '@ytvdlt/shared';
import { applyCopySuffix, nextCopySuffix } from '../path-resolver/copy-suffix.js';

/**
 * external online audit P3 · bounds for the copy-suffix scan when the output
 * template carries a path separator (`%(extractor)s/%(title)s [%(id)s].%(ext)s`
 * writes into `<videoDir>/<subdir>/`, which the flat readdir never saw — so
 * `nextCopySuffix` returned `''`, yt-dlp printed "has already been downloaded"
 * and exited 0 reusing the OLD file (坑 11 / D-101), and the user got a
 * Completed card without a new file).
 *
 * The scan descends at most `COPY_SUFFIX_SCAN_MAX_DEPTH` directory levels
 * below the output root and reads at most `COPY_SUFFIX_SCAN_MAX_DIRS`
 * directories. external online audit follow-up (D-273 leftover): only a
 * target that actually READS as a directory consumes the budget — a file
 * (readdir throws ENOTDIR) or an unreadable entry costs nothing. Counting
 * every attempt starved real subdirectories: 200+ files whose names sort
 * before the target subdirectory (the NTFS alphabetical norm) used up the
 * whole bound before the subdirectory was ever dequeued, its old copy was
 * never seen and yt-dlp silently reused the file. Past the bound the scan
 * stops HONESTLY: names already collected stay candidates, the walk just
 * ends, and one WARNING line goes to the log sink so the truncation is
 * visible instead of silent — the warning now truthfully means "read 200
 * real directories". The bound exists so a pathological tree can never turn
 * a name lookup into a whole-library walk; a flat template (no path
 * separator) never enters this path and keeps the exact pre-existing flat
 * readdir.
 */
export const COPY_SUFFIX_SCAN_MAX_DEPTH = 3;
export const COPY_SUFFIX_SCAN_MAX_DIRS = 200;
/**
 * D-278 (external audit P3, 2026-11-22 round): the walk ALSO stops after this
 * many file-system ENTRIES (names collected from successful readdirs). The
 * per-directory budget above bounds how many DIRECTORIES are read, but a
 * single directory whose readdir returns hundreds of thousands of names would
 * still push every one of them into the candidate list and the pending queue —
 * hundreds of thousands of guaranteed-ENOTDIR readdir attempts on the files
 * among them. One bounded number for total entries closes that: past the
 * bound the walk stops, the truncation WARNING reports both counters, and the
 * unseen remainder falls back to the documented D-101 behaviour (an unseen old
 * copy means yt-dlp may reuse it — never data corruption).
 */
export const COPY_SUFFIX_SCAN_MAX_ENTRIES = 10_000;

/**
 * D-237: a RUNNING twin's reservation (`<taskId> -> claim`). Claims live in
 * the queue's own map — the field stays there; functions below receive the
 * map (or entries) by reference and never own a copy.
 */
export interface CopySuffixClaim {
  dir: string;
  mediaId: string;
  suffix: string;
}

/** The filesystem + log seam the copy-suffix policy needs (injected, testable). */
export interface CopySuffixIo {
  readdir: (dir: string) => Promise<string[]>;
  appendJsonl: (line: string) => Promise<void>;
  nowIso: () => string;
}

/**
 * D-101 flat readdir, verbatim: names of the output root, `[]` when it
 * cannot be read — not created yet (first download into a new folder) means
 * nothing on disk to collide with; the in-flight twin scan still applies.
 */
export async function readOutputDirForCopySuffix(
  dir: string,
  io: Pick<CopySuffixIo, 'readdir'>,
): Promise<readonly string[]> {
  try {
    return await io.readdir(dir);
  } catch {
    return [];
  }
}

/**
 * external online audit P3: bounded scan of the output tree for copy-suffix
 * candidates when the template writes into subdirectories.
 *
 * Breadth-first from the output root, collecting the readdir names of every
 * directory reachable within `COPY_SUFFIX_SCAN_MAX_DEPTH` levels. Only a
 * target that actually READS as a directory counts toward
 * `COPY_SUFFIX_SCAN_MAX_DIRS`; a file (readdir throws ENOTDIR) or an
 * unreadable entry costs nothing — the catch-and-skip is the same style the
 * flat scan has always used, and a failed attempt no longer eats the budget
 * that a later target subdirectory still needs (external online audit
 * follow-up: per-attempt budgeting let 200 files sorted ahead of the target
 * subdirectory starve it past the bound). Candidates are BARE names:
 * `nextCopySuffix` matches the `[<id>]` token in the NAME, not the path, so
 * names from different levels collapse into one candidate list. Past the
 * bound the walk stops with the names already collected and logs one
 * `copySuffix.scanTruncated` WARNING through the existing logSink facility
 * (same line shape as the persist-failure and containment warnings) — the
 * truncation is reported, never silent.
 *
 * D-278 (external audit P3, second round): the walk additionally stops at
 * `COPY_SUFFIX_SCAN_MAX_ENTRIES` total entries (see the constant), and the
 * pending queue is drained with an index CURSOR instead of `shift()` — one
 * readdir of a huge directory pushes every name into the queue, and shift()
 * would make each dequeue O(n) for a quadratic total. Nothing is removed
 * from the array; the cursor simply walks it forward, so visit order is
 * byte-identical to the shift() version.
 */
export async function scanOutputTreeForCopySuffix(
  root: string,
  io: CopySuffixIo,
): Promise<readonly string[]> {
  const names: string[] = [];
  const pending: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  let encountered = 0;
  let cursor = 0;
  let truncated = false;
  while (cursor < pending.length) {
    if (visited >= COPY_SUFFIX_SCAN_MAX_DIRS || encountered >= COPY_SUFFIX_SCAN_MAX_ENTRIES) {
      truncated = true;
      break;
    }
    const next = pending[cursor];
    // D-279: `noUncheckedIndexedAccess` types an indexed read as possibly
    // undefined even though `cursor < pending.length` proves otherwise. The
    // explicit guard (the pre-D-278 `shift()` shape) keeps the compiler
    // honest without a non-null assertion, and the runtime branch is
    // unreachable — `pending` only ever grows inside this loop.
    if (next === undefined) break;
    cursor += 1;
    let entries: readonly string[];
    try {
      entries = await io.readdir(next.dir);
    } catch {
      // A file (ENOTDIR) or an unreadable directory: no names here and no
      // descent — the flat scan's catch style, extended to the tree walk.
      // This attempt does NOT consume the budget: only directories that
      // actually read do, so files (or unreadable entries) sorted ahead of
      // a target subdirectory can never starve it past the bound.
      continue;
    }
    visited += 1;
    const parent = `${next.dir.replace(/[\\/]+$/, '')}/`;
    for (const entry of entries) {
      if (typeof entry !== 'string' || entry === '') continue;
      // Total-entry bound (D-278): stop BEFORE the pending queue and the
      // candidate list can grow without limit on a huge directory.
      if (encountered >= COPY_SUFFIX_SCAN_MAX_ENTRIES) break;
      encountered += 1;
      names.push(entry);
      if (next.depth < COPY_SUFFIX_SCAN_MAX_DEPTH) {
        pending.push({ dir: `${parent}${entry}`, depth: next.depth + 1 });
      }
    }
  }
  if (truncated) {
    try {
      await io.appendJsonl(JSON.stringify({
        ts: io.nowIso(),
        level: 'WARNING',
        scope: 'task-queue',
        event: 'copySuffix.scanTruncated',
        payload: {
          visited,
          limit: COPY_SUFFIX_SCAN_MAX_DIRS,
          depth: COPY_SUFFIX_SCAN_MAX_DEPTH,
          collected: names.length,
          encountered,
          entryLimit: COPY_SUFFIX_SCAN_MAX_ENTRIES,
        },
      }));
    } catch { /* a dead log sink must not break the run */ }
  }
  return names;
}

/**
 * D-237: the file names readdir alone cannot see — each RUNNING twin's
 * claimed suffix encoded as a synthetic name. `nextCopySuffix` only looks
 * for the `[<id>]` token plus an optional trailing `(n)`, so
 * `[<id>]` / `[<id>]_(1)` reproduce exactly what the real files will look
 * like without touching the disk.
 */
export function syntheticCopySuffixNames(
  claims: ReadonlyMap<string, CopySuffixClaim>,
  dir: string,
  mediaId: string,
  selfId: string,
): string[] {
  const names: string[] = [];
  for (const [taskId, claim] of claims) {
    if (taskId === selfId || claim.dir !== dir || claim.mediaId !== mediaId) continue;
    names.push(`[${mediaId}]${claim.suffix === '' ? '' : claim.suffix}.mp4`);
  }
  return names;
}

/**
 * D-101: return a request whose output template avoids an existing file.
 *
 * The default template carries `[%(id)s]`, which is what makes detection
 * possible: scan the output directory for names containing `[<id>]`, take the
 * highest ` (n)` already there, and hand yt-dlp ` (n+1)`. D-237: the scan
 * also includes RUNNING twins' claims — their partials sit in their own
 * tempDir and are invisible to readdir, which let two concurrent downloads
 * of the same video pick the same final name. external online audit P3: a
 * template containing a path separator (`/` or `\`) writes into a
 * subdirectory of the output root (`%(extractor)s/…`, a static `Sub/…`), so
 * the scan follows the tree down —
 * bounded (`COPY_SUFFIX_SCAN_*`) — instead of only looking at the root; a
 * flat template keeps the exact flat readdir it always was. Anything
 * unexpected (custom template without the id token, unreadable directory,
 * template with no `%(ext)s`) returns the request untouched — naming is then
 * left exactly as the user configured it, and the duplicate is handled by the
 * history step instead of by guessing a filename.
 */
export async function withCopySuffix(
  record: TaskRecord,
  request: NonNullable<TaskRecord['request']>,
  io: CopySuffixIo,
  claims: Map<string, CopySuffixClaim>,
): Promise<NonNullable<TaskRecord['request']>> {
  const mediaId = record.mediaInfo?.id ?? '';
  const template = request.paths.outputTemplate;
  if (mediaId === '' || typeof template !== 'string' || !template.includes('%(id)s')) {
    return request;
  }
  const dir = request.format.extractAudio ? request.paths.audioDir : request.paths.videoDir;
  if (typeof dir !== 'string' || dir.trim() === '') return request;

  // Flat templates keep the byte-identical fast path; a template carrying a
  // path separator descends into the subdirectories it will actually write
  // into. external online audit follow-up (D-273 leftover): the check is
  // separator-CLASS based (`/` OR `\`) — the request sanitizer never
  // rewrites `\`, so a hand-edited `Sub\%(title)s…` config template used to
  // take the flat readdir while its files land in `<dir>\Sub\` and the old
  // copy was never seen.
  // D-275: the categorized-directory switches ALSO descend now. Their
  // subdirectory layers ride the `-o` template PREFIX built inside the plan
  // (`categorizedTemplatePrefix`), so the REQUEST template itself can stay
  // flat — the separator test alone would take the flat readdir while the
  // real files land in `<dir>/<extractor>[/<playlist>]\` and the old copy
  // was never seen.
  const names: readonly string[] = (/[\\/]/.test(template)
    || request.paths.subdirByExtractor === true
    || request.paths.subdirByPlaylist === true)
    ? await scanOutputTreeForCopySuffix(dir, io)
    : await readOutputDirForCopySuffix(dir, io);
  // D-237: a concurrent twin is invisible to readdir (its partials live in
  // its own tempDir), so its claim joins the scan before the suffix is chosen.
  const effectiveNames = [...names, ...syntheticCopySuffixNames(claims, dir, mediaId, record.id)];
  const suffix = nextCopySuffix(effectiveNames, mediaId);
  const applied = suffix === '' ? template : applyCopySuffix(template, suffix);
  // D-237: claim BEFORE spawning — the reservation must exist by the time
  // the next duplicate's withCopySuffix runs, not only once our file lands.
  // A template that cannot carry the suffix (no `%(ext)s` — applyCopySuffix
  // null) renders the BASE name, so the honest claim is `''`.
  claims.set(record.id, {
    dir, mediaId, suffix: applied === null ? '' : suffix,
  });
  if (applied === null || applied === template) return request;
  return { ...request, paths: { ...request.paths, outputTemplate: applied } };
}
