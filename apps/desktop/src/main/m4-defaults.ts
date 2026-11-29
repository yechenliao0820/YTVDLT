/**
 * M4 defaults assembly — moved out of `m4-host.ts` (P6 拆分, D-302).
 *
 * `readDefaults()` is the ONE place config becomes request defaults: every
 * intake path (single / playlist / TXT) calls it fresh per submission, so a
 * settings change between submissions takes effect on the next download.
 * The D-254 / D-279 refusal machinery moved with it — both are "a configured
 * root still carries an unresolved `%VAR%`" guards that fire HERE, before any
 * request exists.
 *
 * `m4-host.ts` re-exports the refusal codes / guards so its old public
 * surface is preserved. Path expansion and the aria2c choice live in
 * m4-paths.ts.
 */
import type {
  AdvancedDomain, FormatDomain, NetworkDomain, PathsDomain, SubtitleDomain,
} from '@ytvdlt/shared';
import {
  DEFAULT_PATH_TOKENS, expandEnvVars, hasUnresolvedEnvToken, PRIVATE_OUTPUT_DIR, toRateLimit,
} from '@ytvdlt/core';
import type { TaskHost } from './task-host.js';
import { resolveAria2cPath, withExpandedPaths } from './m4-paths.js';

/** The defaults bundle one `readDefaults()` call produces (one config read). */
export interface M4Defaults {
  format: Partial<FormatDomain>;
  subtitle: Partial<SubtitleDomain>;
  paths: Partial<PathsDomain>;
  network: Partial<NetworkDomain>;
  advanced: Partial<AdvancedDomain>;
}

/**
 * D-254: stable refusal code for a private-output directory that could not be
 * expanded to an absolute path. `expandEnvVars` keeps an unresolvable token
 * verbatim, so on a box where `%LOCALAPPDATA%` is missing (or an injected
 * expander that does not know the token) the private dir would degrade to the
 * LITERAL string `%LOCALAPPDATA%/YTVDLT/private` — a relative path that spawn
 * would turn into a real folder named `%LOCALAPPDATA%` (D-79 failure mode, pit
 * 3/43) and that the artifact containment gate would refuse wholesale. The
 * intake refuses BEFORE any request is built: no tokened path ever reaches
 * argv, an output root, or a TaskRecord.
 */
export const PRIVATE_DIR_UNRESOLVABLE = 'PRIVATE_DIR_UNRESOLVABLE';

/** D-254: the user-facing sentence carried by the refusal (renderer shows it verbatim). */
const PRIVATE_DIR_UNRESOLVABLE_MESSAGE =
  '无痕下载目录无法展开（系统缺少 %LOCALAPPDATA% 环境变量），已取消本次下载，避免文件写入字面量目录';

/** D-254: the tagged refusal error — stable code on the object, Chinese message inside. */
function privateDirUnresolvableError(): Error {
  const error = new Error(PRIVATE_DIR_UNRESOLVABLE_MESSAGE);
  (error as Error & { code?: string }).code = PRIVATE_DIR_UNRESOLVABLE;
  return error;
}

/**
 * D-254: type guard for the refusal above. The DOWNLOAD_START handler uses it
 * to answer the renderer with `{code, reason}` instead of letting the error
 * surface as a raw IPC rejection (`IPC_ERROR` + an Electron-prefixed sentence).
 */
export function isPrivateDirUnresolvableError(error: unknown): error is Error {
  return error instanceof Error
    && (error as Error & { code?: string }).code === PRIVATE_DIR_UNRESOLVABLE;
}

/**
 * D-279: the SAME fail-closed rule, now for the ordinary download roots.
 *
 * `expandEnvVars()` keeps an unresolvable `%NAME%` verbatim ON PURPOSE (a typo
 * stays visible in the settings field). D-254 already refused to let that reach
 * `-P` for the private directory; the configured `videoDir` / `audioDir` had no
 * such gate. A hand-edited or imported config carrying `%FOO%/Videos` therefore
 * spawned yt-dlp with a RELATIVE, literal `-P` (spawn never goes through a
 * shell, D-79): the app created a folder literally named `%FOO%` and every
 * artifact then failed the containment gate — a download that "worked" but
 * landed nowhere the app would accept, with no explanation.
 *
 * Refuse at intake instead, exactly like the private root: nothing is
 * enqueued, and the renderer receives a stable code it can localise.
 */
export const DOWNLOAD_DIR_UNRESOLVABLE = 'DOWNLOAD_DIR_UNRESOLVABLE';

const DOWNLOAD_DIR_UNRESOLVABLE_MESSAGE =
  '下载目录无法展开（配置里仍有无法识别的 %变量%），已取消本次下载，避免文件写入字面量目录；请在设置中重新选择下载位置';

function downloadDirUnresolvableError(): Error {
  const error = new Error(DOWNLOAD_DIR_UNRESOLVABLE_MESSAGE);
  (error as Error & { code?: string }).code = DOWNLOAD_DIR_UNRESOLVABLE;
  return error;
}

export function isDownloadDirUnresolvableError(error: unknown): error is Error {
  return error instanceof Error
    && (error as Error & { code?: string }).code === DOWNLOAD_DIR_UNRESOLVABLE;
}

/**
 * D-279: both refusals mean "a configured root still carries an unresolved
 * `%VAR%`". The batch paths only need the code (they build `<code>：<reason>`
 * rows), so one accessor keeps them from listing the two guards every time.
 */
export function dirUnresolvableCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === PRIVATE_DIR_UNRESOLVABLE || code === DOWNLOAD_DIR_UNRESOLVABLE) {
    return String(code);
  }
  return null;
}

/**
 * D-279: the `<code>：<reason>` row text for a batch failure entry. Private to
 * m4-host before the split; exported now because the intake modules build the
 * rows.
 */
export function dirUnresolvableReason(error: Error, code: string): string {
  return `${code}：${error.message}`;
}

export function readDefaults(
  config: TaskHost['config'],
  bundledAria2cPath?: string,
  expandPath?: (raw: string) => string,
): M4Defaults {
  const cast = <T>(domain: 'format' | 'subtitle' | 'paths' | 'network' | 'advanced'): T =>
    config.getDomain(domain) as unknown as T;
  const rawNetwork = config.getDomain('network') as Record<string, unknown>;
  const network = cast<Partial<NetworkDomain>>('network');
  // D-118: `paths.tempDir` stays EXACTLY as the user stored it (usually '').
  // Resolving it to a concrete directory is the per-task job of
  // `resolveTempDirFor()` — filling it here would make an internal default
  // indistinguishable from a user decision and defeat the volume check.
  //
  // D-229 (audit P1): private mode has ONE source — `general.privateMode`, the
  // key the queue toolbar writes through SETTINGS_SET and SETTINGS_GET reads
  // back. `paths.privateMode` is a legacy schema key that no writer ever set,
  // so reading it here silently produced `false` while the UI said "on": the
  // task went to the normal folder AND history.add() persisted it. The overlay
  // below is the only place config becomes a request, so every intake path
  // (single / playlist / TXT) now inherits the same answer.
  const general = config.getDomain('general') as Record<string, unknown>;
  const privateMode = general['privateMode'] === true;
  const expandedPaths = withExpandedPaths(cast<Partial<PathsDomain>>('paths'), expandPath);
  // D-279: the ordinary roots get the same fail-closed check as the private
  // one below, but ONLY for values the user actually changed. The shipped
  // defaults (`%USERVIDEOS%/…`) are resolved by the host contract — the
  // Electron entry injects `USERVIDEOS` before any request exists (D-117) —
  // and an environment that does not inject it (unit harnesses, CLI smoke)
  // must not be turned into "every download is refused", which is exactly what
  // an unconditional check did. Anything else still carrying a `%NAME%` after
  // expansion is a typo or an imported config: refuse at intake instead of
  // spawning a literal relative `-P` whose artifacts the containment gate then
  // rejects one by one.
  if (!privateMode) {
    const shippedDefaults = new Set<string>([DEFAULT_PATH_TOKENS.videoDir, DEFAULT_PATH_TOKENS.audioDir]);
    for (const root of [expandedPaths.videoDir, expandedPaths.audioDir]) {
      if (typeof root !== 'string' || root === '' || shippedDefaults.has(root)) continue;
      if (hasUnresolvedEnvToken(root)) throw downloadDirUnresolvableError();
    }
  }
  // D-229 part 2: the private ROOT is resolved HERE, not in the planner. The
  // request is the only place the engine and the artifact-containment gate both
  // look, so writing the expanded directory into `videoDir` / `audioDir` keeps
  // three things true at once: `-P` is absolute (no `%LOCALAPPDATA%` literal —
  // spawn never goes through a shell, D-79), the recorded artifacts stay inside
  // the request's own roots (D-184/D-203), and "open folder" points at where the
  // file really is.
  const privateDir = privateMode
    ? (expandPath ?? ((raw: string): string => expandEnvVars(raw, process.env)))(PRIVATE_OUTPUT_DIR)
      .replace(/[\\/]+$/, '')
    : '';
  // D-254: fail-closed. `expandEnvVars` leaves a missing variable verbatim, so
  // when the token cannot resolve the string above is STILL a `%…%` token —
  // relative, never absolute. Writing it into the request would put the literal
  // directory into `-P` (spawn has no shell, D-79) and every artifact would be
  // judged outside the request's own roots (D-184/203). Refuse HERE, before the
  // request exists: callers answer with `PRIVATE_DIR_UNRESOLVABLE` instead of
  // silently enqueuing a download that cannot land where promised.
  if (privateMode && hasUnresolvedEnvToken(privateDir)) {
    throw privateDirUnresolvableError();
  }
  const paths: Partial<PathsDomain> = {
    ...expandedPaths,
    privateMode,
    ...(privateMode ? { videoDir: privateDir, audioDir: privateDir } : {}),
  };
  return {
    format: cast<Partial<FormatDomain>>('format'),
    subtitle: cast<Partial<SubtitleDomain>>('subtitle'),
    paths,
    // D-111: configured downloader only — '' / unset means "use yt-dlp's own",
    // a path means "the user's exe", and 'bundled' opts into the shipped one.
    // D-165: `maxRate` (KB/s) becomes the plan's `rateLimit` here — this is the
    // one place config turns into a request, so the translation lives here and
    // nowhere else.
    network: {
      ...network,
      rateLimit: toRateLimit(rawNetwork['maxRate']),
      aria2cPath: resolveAria2cPath(network.aria2cPath, bundledAria2cPath),
    },
    advanced: cast<Partial<AdvancedDomain>>('advanced'),
  };
}
