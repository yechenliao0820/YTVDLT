/**
 * M4 path helpers — moved out of `m4-host.ts` (P6 拆分, D-302).
 *
 * Three helpers that turn config values + injected options into concrete
 * request paths; every input arrives as an argument and nothing here reads
 * state on its own:
 *   - `resolveTempDirFor()`: the per-task temp directory (D-118/D-291);
 *   - `withExpandedPaths()`: the D-79/D-117 `%VAR%` expansion for the
 *     user-facing directories (consumed by `readDefaults()` in m4-defaults.ts);
 *   - `resolveAria2cPath()`: the D-111 external-downloader choice.
 *
 * No `electron` import; layering untouched (main → core/shared only). The
 * bodies are moved verbatim from `m4-host.ts`; `resolveTempDirFor` and
 * `withExpandedPaths` gain `export` (the intake modules consume them), while
 * `m4-host.ts` keeps re-exporting `resolveAria2cPath` so its old public
 * surface is preserved.
 */
import type { DownloadRequest, NetworkDomain, PathsDomain } from '@ytvdlt/shared';
import { expandEnvVars, PRIVATE_OUTPUT_DIR, resolveDownloadTempDir } from '@ytvdlt/core';

/**
 * D-118: resolve THIS task's temp directory and write it into the request.
 *
 * The request is the only place the engine and the plan both read, so resolving
 * it once here keeps three things in lockstep: `-P temp:` (argv), the child's
 * cwd/TEMP, and the artifact manifest. Every branch returns a directory that is
 * on the same volume as the final media, except an explicit user setting.
 *
 * `''` means "no safe directory" — callers must then fall back to yt-dlp's own
 * behaviour rather than inventing a path.
 */
export function resolveTempDirFor(
  request: DownloadRequest,
  taskId: string,
  expandPath: ((raw: string) => string) | undefined,
  internalWorkDir: string | undefined,
): string {
  const expand = expandPath ?? ((raw: string) => expandEnvVars(raw, process.env));
  const paths = request.paths;
  // Private mode writes into %LOCALAPPDATA%; comparing volumes against the
  // user's Videos folder would be wrong there.
  const privateDir = paths.privateMode === true ? expand(PRIVATE_OUTPUT_DIR) : '';
  const outputDir = privateDir !== ''
    ? privateDir
    : (request.format.extractAudio ? paths.audioDir : paths.videoDir);
  /**
   * D-291: a private-mode task must NOT park its `.part` files in the shared
   * `<dataDir>/work` tree. Partial names are derived from the video title, so
   * a cancelled private download left a title-bearing file OUTSIDE the private
   * directory — exactly the residue private mode exists to avoid. Routing the
   * work root under the private directory keeps it on the same volume (the
   * final move stays a rename) and inside the tree the private close purges.
   */
  const internalWork = privateDir !== ''
    ? `${privateDir.replace(/[\\/]+$/, '')}/work`
    : (internalWorkDir ?? '');
  const resolved = resolveDownloadTempDir({
    outputDir,
    configuredTempDir: typeof paths.tempDir === 'string' ? paths.tempDir : '',
    internalWorkDir: internalWork,
    taskId,
  });
  return resolved ?? '';
}

/**
 * D-79: expand `%USERPROFILE%`-style tokens in the user-facing directories.
 *
 * The shipped defaults carry those tokens, and a spawned `yt-dlp` never expands
 * them: the download landed in a literal `%USERPROFILE%` folder and the artifact
 * manifest was empty, so every fresh install failed with `ARTIFACT_INCOMPLETE`.
 * The stored config keeps the author's original string — only the request gets
 * the absolute path — so the settings UI still shows what the user typed.
 *
 * D-117: the expander is injected so `%USERVIDEOS%` (the real Windows Videos
 * folder, which is NOT an environment variable) resolves to the same path the
 * settings page shows and the engine writes to.
 */
export function withExpandedPaths(
  paths: Partial<PathsDomain>,
  expandPath?: (raw: string) => string,
): Partial<PathsDomain> {
  const expand = expandPath ?? ((raw: string): string => expandEnvVars(raw, process.env));
  const expanded: Partial<PathsDomain> = { ...paths };
  const keys = ['videoDir', 'audioDir', 'commandDir', 'tempDir'] as const;
  for (const key of keys) {
    const value = expanded[key];
    if (typeof value === 'string') {
      (expanded as Record<string, unknown>)[key] = expand(value);
    }
  }
  return expanded;
}

/**
 * D-111: which external downloader (if any) a request may use.
 *
 * Three cases, deliberately:
 *   ''        = explicitly OFF (same as the default now);
 *   'bundled' = explicit opt-in to the shipped `aria2c.exe`;
 *   a path    = the user's own `aria2c.exe`.
 *
 * Anything else — including "not configured" — resolves to `null`: yt-dlp uses
 * its own downloader. Until 0.2.4 the bundled binary was selected implicitly
 * for every task, and that silently broke the progress bar: with
 * `--downloader aria2c` yt-dlp gets no byte counters for single-file formats,
 * so `--progress-template` emits nothing and the queue card can only show the
 * indeterminate "preparing" animation until the task jumps to Completed.
 * The native downloader (with `--concurrent-fragments`) reports
 * downloaded/total/speed/ETA continuously and measured ~3.7x faster on HLS
 * downloads, so aria2c is now an explicit choice instead of the default.
 */
export function resolveAria2cPath(
  configured: NetworkDomain['aria2cPath'] | undefined,
  bundled: string | undefined,
): NetworkDomain['aria2cPath'] {
  if (configured === '') return null;
  if (configured === 'bundled') {
    return bundled !== undefined && bundled.trim() !== '' ? bundled : null;
  }
  if (typeof configured === 'string' && configured.trim() !== '') return configured;
  return null;
}
