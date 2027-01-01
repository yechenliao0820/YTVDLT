/**
 * AppUpdateService — the app's own updater over GitHub Releases (0.2.1, D-93).
 *
 * Why not `electron-updater` (which is still wired as `app-updater.ts`): that
 * library needs `latest.yml` + `.blockmap` published next to the installer. The
 * public repository publishes only `YTVDLT-Setup-<version>.exe`, so the generic
 * feed answers 404 and the built-in updater can only ever report "degraded".
 *
 * What this service does instead, in four separate steps the user controls:
 *
 *   1. `check()`    — read `/releases/latest`, compare versions;
 *   2. `download()` — stream the installer, report bytes, verify before ready;
 *   3. `install()`  — hand the verified file to the OS and quit;
 *   4. everything else (page, skip, dismiss) — never touches the network.
 *
 * Invariants that must not be relaxed:
 *   - a failed check/download NEVER changes the running app (phase → `error`);
 *   - nothing becomes installable without a PUBLISHED SHA-256 digest — a
 *     release whose asset carries no `digest` cannot prove its installer, so
 *     the download is rejected instead of falling back to size + PE header
 *     (a self-computed hash proves nothing about the first download);
 *   - a downloaded installer must additionally pass size + SHA-256 + PE header
 *     checks — a truncated 220 MB exe is the classic silent failure;
 *   - D-104: a REUSED cache file gets the SAME hash check as a fresh download,
 *     and the ONLY baseline is the current release's published `digest`. The
 *     `.sha256` sidecar written at first download is diagnostics only — a
 *     self-computed hash is not a trust root and never authorizes reuse. With
 *     no published digest the cache is refused and the installer is
 *     downloaded again (which then fails the digest gate above);
 *   - `install()` re-verifies all three on the bytes about to be launched, so
 *     a file replaced between "ready" and "install" cannot be executed;
 *   - the installer URL must be a GitHub host (see `isTrustedReleaseHost`).
 *
 * D-140: `check()` also reads the release LIST, so a user who skipped several
 * versions gets one block per version instead of a single body that refers to a
 * version they never ran. That lookup is best-effort — failing it must never
 * turn a perfectly good "update available" into an error.
 */
import { readdir, readFile, rename } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import {
  isolateFile, installBaseline, readSidecar, safeFileName, writeSidecar, type IsolateResult,
} from './app-update-artifacts.js';
import {
  rememberStagedInstall, stageInstaller, type StageInstallerRequest, type StageInstallerResult,
} from './app-update-staging.js';
import type {
  AppRelease, AppReleaseAsset, AppReleaseNote, AppUpdateAction, AppUpdateActionResult,
  AppUpdateState, CorePorts, HttpPort,
} from '@ytvdlt/shared';
import type { IConfigStore, ILogger } from '@ytvdlt/core';
import { collectReleaseNotes, isNewerVersion } from '@ytvdlt/core';
import {
  fetchLatestRelease, fetchReleaseList, isTrustedReleaseHost, type ReleaseSource,
} from './github-releases.js';
import {
  downloadToFile, fileSize, looksLikeExecutable, PartialCleanupError,
  discardResumeDownload, inspectResumeDownload, readStoredResumeMetadata,
  resumableDownloadToFile,
  type DownloadRequest, type DownloadResult, type ResumableDownloadIdentity,
  type ResumableDownloadOutcome, type ResumableDownloadRequest,
} from './adapters/http-download.js';
import { isPublicResolvedAddress } from './adapters/http-policy.js';
import { createUpdateCleanupFiles, rememberPendingUpdate } from './app-update-cleanup.js';
import {
  createLegacyUpgradeGuard, type LegacyUpgradeVerdict,
} from './legacy-upgrade-guard.js';
import { createCimProcessInventory } from './adapters/process-inventory.js';

/** Where the update settings live (advanced domain, same place as D-67). */
export const APP_UPDATE_CONFIG = Object.freeze({
  domain: 'advanced' as const,
  autoCheckKey: 'autoCheckAppUpdate',
  skippedKey: 'skippedAppVersion',
  lastCheckKey: 'lastAppUpdateCheckAt',
});

/** At most one automatic check per this window; manual checks ignore it. */
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface AppUpdateServiceDeps {
  readonly ports: CorePorts;
  readonly logger: ILogger;
  readonly config: IConfigStore;
  readonly currentVersion: string;
  readonly source: ReleaseSource;
  /** `<dataDir>/updates` — created on demand. */
  readonly updatesDir: string;
  /** Electron `shell.openExternal`; injected so tests stay offline. */
  readonly openExternal: (url: string) => Promise<void>;
  /** Quit after the installer process is launched. */
  readonly quit: () => void;
  readonly trashPartial?: (path: string) => Promise<void>;
  /**
   * D-214 (append-only, OPTIONAL): the update-only Electron/Chromium HttpPort.
   * `check()` and the D-140 release-history lookup (`notesSince`) use it, so
   * the GitHub Releases JSON is reachable under an OS proxy / TUN / Fake-IP.
   * Absent (offline unit tests) keeps `ports.http` exactly as before.
   */
  readonly updateHttp?: HttpPort;
  /**
   * D-143: the installer downloader. Defaults to the real `downloadToFile`
   * (D-137 redirect policy + D-143 DNS pinning); injected by tests so they
   * stay offline — the old global-`fetch` stub stopped working when the
   * transport moved to `node:http`/`node:https`.
   *
   * D-214: legacy one-shot seam kept verbatim for the pre-D-383 offline tests
   * (`.part`, byte ceiling, SHA-256, PE check, cancellation with `net.request()`
   * as its transport). Production does NOT inject it (D-385) and the resumable
   * flow takes precedence whenever `resumeDownloader` is present.
   */
  readonly downloadInstaller?: (request: DownloadRequest) => Promise<DownloadResult>;
  /**
   * D-383 (append-only, OPTIONAL): the resumable installer downloader used by
   * default (HTTP Range + stable `.part` + resume metadata). Tests inject a
   * controllable implementation; absent = the real `resumableDownloadToFile`.
   * Production injects `createProductionResumeDownloader` (D-385). Only when
   * `resumeDownloader` is absent AND `downloadInstaller` is present does the
   * legacy one-shot flow below run.
   */
  readonly resumeDownloader?: (request: ResumableDownloadRequest) => Promise<ResumableDownloadOutcome>;
  /**
   * D-243 (append-only, OPTIONAL): the rename primitive used when a verified
   * staging file is published under its release name. Defaults to
   * `node:fs/promises.rename`. Tests inject a failing implementation to pin
   * the "publish failed ⇒ NOT installable" contract without having to make the
   * real filesystem refuse a same-volume rename.
   */
  readonly renameFile?: (from: string, to: string) => Promise<void>;
  /**
   * D-355 (append-only, OPTIONAL): external staging seam. Defaults to the
   * real `stageInstaller` (copy into a validated `<temp>\YTVDLT-update\<uuid>`
   * outside `installDir`, then re-verify size / PE / SHA-256 / file identity).
   */
  readonly stageInstaller?: (request: StageInstallerRequest) => Promise<StageInstallerResult>;
  /** Install directory for staging (`dirname(process.execPath)` by default). */
  readonly installDir?: string;
  /** App exe whose exact path the waiter must wait for. */
  readonly appExePath?: string;
  /**
   * D-284 / D-355 (append-only, OPTIONAL): schedule the STAGED installer to
   * start AFTER this process has exited, and report whether the scheduling
   * itself succeeded (ACK).
   *
   * There is deliberately NO `openPath` fallback: when staging or the waiter
   * fails, `install()` fails safely and keeps the original package for a
   * retry / manual install. Launching from `<dataDir>/updates` is exactly what
   * let an old uninstaller's `$INSTDIR` prefix kill the new installer.
   */
  readonly launchAfterExit?: (
    installerPath: string,
    context: InstallerScheduleContext,
  ) => Promise<boolean>;
  /**
   * D-357 (append-only, OPTIONAL): the one-time migration guard for the
   * versions whose uninstaller still kills `YTVDLT.exe` by image name.
   * Defaults to the real CIM-backed guard, which is a NO-OP (no query at all)
   * for every version outside that list, so the fixed build never inherits the
   * restriction.
   */
  readonly legacyUpgradeGuard?: (currentVersion: string) => Promise<LegacyUpgradeVerdict>;
}

export interface InstallerScheduleContext {
  readonly appExePath: string;
  readonly launchLogPath: string;
}

export interface AppUpdateService {
  state(): AppUpdateState;
  /** `manual` skips the 6 h throttle and is what the settings button triggers. */
  check(options?: { manual?: boolean }): Promise<AppUpdateState>;
  download(): Promise<AppUpdateState>;
  install(): Promise<AppUpdateActionResult>;
  openPage(): Promise<AppUpdateActionResult>;
  skipCurrentVersion(): Promise<AppUpdateState>;
  dismiss(): AppUpdateState;
  /** True when this launch should run an automatic check. */
  shouldAutoCheck(): boolean;
  perform(action: AppUpdateAction): Promise<AppUpdateActionResult>;
  /**
   * D-384: offline boot discovery. Scans `<updatesDir>` for a valid paused
   * installer partial (metadata + `.part` + identity re-check) and exposes it
   * as `paused` with the saved byte count. NEVER touches the network and
   * never starts a download — it only makes the resume entry visible even when
   * the 6 h auto-check throttle would skip `check()`.
   */
  discoverPaused(): Promise<void>;
  /** Stop responding to anything new (called on `before-quit`). */
  dispose(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// P8 8C (D-308): the artifact helpers (safeFileName / sidecar / isolateFile /
// installBaseline) moved verbatim to app-update-artifacts.ts; the service
// consumes them as imports. `installBaseline` is re-exported below so the
// original public surface (and the existing tests' import path) is unchanged.
export { installBaseline } from './app-update-artifacts.js';

export function createAppUpdateService(deps: AppUpdateServiceDeps): AppUpdateService {
  const { ports, logger, config } = deps;
  /**
   * D-243: the publish hop only. Everything else in this module keeps using the
   * real `rename` — a test must be able to make the PUBLISH fail while the
   * surrounding staging / isolation / sidecar writes still work.
   */
  const renameForPublish = deps.renameFile ?? rename;
  const legacyGuard = deps.legacyUpgradeGuard ?? createLegacyUpgradeGuard({
    inventory: createCimProcessInventory(),
    appExePath: deps.appExePath ?? process.execPath,
  });

  let phase: AppUpdateState['phase'] = 'idle';
  let latest: AppRelease | null = null;
  let message = '';
  let downloadedBytes = 0;
  let totalBytes: number | null = null;
  let installerPath: string | null = null;
  /** Hash actually verified on the bytes now in `installerPath` (D-104). */
  let verifiedSha256: string | null = null;
  let lastCheckedAt: string | null = null;
  /** D-140: per-version notes for the interval the user skipped, oldest first. */
  let releaseNotes: readonly AppReleaseNote[] = [];
  let omittedReleaseNotes = 0;
  let disposed = false;
  let downloadController: AbortController | null = null;
  let downloadFinished: Promise<void> | null = null;
  /** D-383: abort that PAUSES the resumable download (partial kept + metadata). */
  let pauseController: AbortController | null = null;

  const skippedVersion = (): string => {
    const value = config.get<string>(APP_UPDATE_CONFIG.domain, APP_UPDATE_CONFIG.skippedKey);
    return typeof value === 'string' ? value.trim() : '';
  };

  const canAutoInstall = (): boolean => ports.env.platform() === 'win32'
    && latest !== null && latest.installer !== null;

  function state(): AppUpdateState {
    return {
      phase,
      currentVersion: deps.currentVersion,
      latest,
      releaseNotes,
      omittedReleaseNotes,
      message,
      downloadedBytes,
      totalBytes,
      skippedVersion: skippedVersion(),
      lastCheckedAt,
      canAutoInstall: canAutoInstall(),
    };
  }

  function fail(text: string): AppUpdateState {
    phase = 'error';
    message = text;
    return state();
  }

  function result(ok: boolean, action: AppUpdateAction, text: string): AppUpdateActionResult {
    return { ok, action, message: text, state: state() };
  }

  async function persistCheckTime(iso: string): Promise<void> {
    lastCheckedAt = iso;
    try {
      await config.setDomain(APP_UPDATE_CONFIG.domain, { [APP_UPDATE_CONFIG.lastCheckKey]: iso });
    } catch (error) {
      // A read-only config must not turn a successful check into a failure.
      await logger.warn('app-update', 'could not persist last check time', { detail: messageOf(error) });
    }
  }

  /**
   * D-140: rebuild the "what changed since your build" stack.
   *
   * Best-effort by design — a failed history lookup must never turn a valid
   * "update available" into an error. When the list endpoint is unreachable
   * (offline, rate-limited, GitHub outage) the latest release's own body is
   * still better than an empty dialog, so that is the fallback.
   */
  async function notesSince(
    http: CorePorts['http'],
    release: AppRelease,
  ): Promise<{ notes: readonly AppReleaseNote[]; omitted: number }> {
    const fallback = (): { notes: readonly AppReleaseNote[]; omitted: number } => {
      const digest = collectReleaseNotes([release], deps.currentVersion, release.version);
      return { notes: digest.blocks, omitted: digest.omitted };
    };
    if (http === undefined) return fallback();
    try {
      const list = await fetchReleaseList(http, deps.source);
      if (list.length === 0) return fallback();
      const digest = collectReleaseNotes(list, deps.currentVersion, release.version);
      if (digest.blocks.length === 0) return fallback();
      const hasLatest = digest.blocks.some((block) => block.version === release.version);
      if (hasLatest) return { notes: digest.blocks, omitted: digest.omitted };
      // The list is paginated and the newest release must never be missing from
      // the dialog: append the authoritative single-release body when it is.
      const latestOnly = collectReleaseNotes([release], deps.currentVersion, release.version);
      return { notes: [...digest.blocks, ...latestOnly.blocks], omitted: digest.omitted };
    } catch (error) {
      await logger.warn('app-update', 'release history unavailable; showing the latest notes only', {
        detail: messageOf(error),
      });
      return fallback();
    }
  }

  /**
   * D-383: identity that binds a resume metadata file to ONE release asset
   * (version + asset name + expected size + published SHA-256 + original URL).
   * The URL stored is the original release-asset URL, never a CDN redirect /
   * signed URL.
   */
  function resumeIdentityOf(release: AppRelease, asset: AppReleaseAsset): ResumableDownloadIdentity {
    return {
      version: release.version,
      assetName: asset.name,
      url: asset.url,
      expectedBytes: asset.sizeBytes > 0 ? asset.sizeBytes : null,
      expectedSha256: (asset.sha256 ?? '').trim().toLowerCase(),
    };
  }

  /**
   * D-383: STABLE staging path for one release asset — the same version and
   * asset always resolve to the same `.download` base, so a paused partial is
   * found again after a restart. It is namespaced by a hash of the identity so
   * a new version (or a re-cut asset) can never reuse an older partial.
   */
  function stagingTargetOf(release: AppRelease, asset: AppReleaseAsset): string {
    // D-386: identity excludes sizeBytes — when the release omits a size,
    // `currentMeta` falls back to the downloaded byte count while a rebuild
    // from metadata carries that count as `sizeBytes`, so hashing size made
    // restart discovery compute a different path. The published SHA-256
    // already pins the exact content (and therefore its size).
    const identity = resumeIdentityOf(release, asset);
    const key = createHash('sha256')
      .update([identity.version, identity.assetName, identity.expectedSha256, identity.url].join('\n'), 'utf8')
      .digest('hex')
      .slice(0, 16);
    return `${deps.updatesDir}/${safeFileName(asset.name)}.${key}.download`;
  }

  /**
   * D-383: after a release is known, show a VALID leftover partial as
   * `paused` (bytes already saved). Read-only, never touches the network: a
   * boot must never resume a download by itself.
   */
  async function discoverPartial(release: AppRelease): Promise<void> {
    const asset = release.installer;
    if (asset === null || asset.sha256 === null) return;
    const found = await inspectResumeDownload(stagingTargetOf(release, asset), resumeIdentityOf(release, asset))
      .catch(() => null);
    if (found === null) return;
    phase = 'paused';
    downloadedBytes = found.downloadedBytes;
    totalBytes = found.totalBytes;
    message = `已暂停下载 ${asset.name}（已保存 ${formatBytesForMessage(found.downloadedBytes)}），可继续下载`;
  }

  function formatBytesForMessage(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  /**
   * D-384: rebuild a minimal AppRelease from stored resume metadata. The six
   * identity fields in the metadata are exactly what `stagingTargetOf` and
   * `resumeIdentityOf` consume, so the reconstructed object re-derives the SAME
   * staging path and identity hash the paused download used.
   */
  function releaseFromResumeMeta(meta: {
    readonly version: string; readonly assetName: string; readonly url: string;
    readonly expectedBytes: number; readonly expectedSha256: string;
  }): AppRelease {
    return {
      version: meta.version,
      tag: `v${meta.version}`,
      name: `YTVDLT ${meta.version}`,
      notes: '',
      pageUrl: '',
      publishedAt: '',
      installer: {
        name: meta.assetName,
        url: meta.url,
        sizeBytes: meta.expectedBytes,
        sha256: meta.expectedSha256,
      },
    };
  }

  /**
   * D-384: offline boot discovery (see interface doc). Read-only, never throws:
   * a corrupt metadata file or an unreadable directory simply yields nothing.
   */
  async function discoverPaused(): Promise<void> {
    if (disposed || phase !== 'idle' || latest !== null) return;
    let names: string[];
    try {
      names = await readdir(deps.updatesDir);
    } catch {
      return;
    }
    const found: Array<{ updatedAt: string; release: AppRelease; downloadedBytes: number; totalBytes: number | null }> = [];
    for (const name of names) {
      if (!name.endsWith('.resume.json')) continue;
      const metaPath = `${deps.updatesDir}/${name}`;
      const target = metaPath.slice(0, -'.resume.json'.length);
      const meta = await readStoredResumeMetadata(metaPath).catch(() => null);
      if (meta === null) continue;
      if (!isNewerVersion(meta.version, deps.currentVersion)) continue;
      if (!isTrustedReleaseHost(meta.url)) continue;
      const release = releaseFromResumeMeta(meta);
      const asset = release.installer;
      if (asset === null) continue;
      // The metadata must be the one THIS identity derives — a renamed or
      // hand-copied file for another path is ignored, never resumed.
      if (stagingTargetOf(release, asset) !== target) continue;
      const state = await inspectResumeDownload(target, resumeIdentityOf(release, asset)).catch(() => null);
      if (state === null) continue;
      found.push({
        updatedAt: meta.updatedAt,
        release,
        downloadedBytes: state.downloadedBytes,
        totalBytes: state.totalBytes,
      });
    }
    if (found.length === 0) return;
    // Newest metadata first; a stale orphan for another version is ignored.
    found.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    const best = found[0] as (typeof found)[number];
    latest = best.release;
    installerPath = null;
    verifiedSha256 = null;
    releaseNotes = [];
    omittedReleaseNotes = 0;
    downloadedBytes = best.downloadedBytes;
    totalBytes = best.totalBytes ?? (best.release.installer?.sizeBytes ?? null);
    phase = 'paused';
    message = `已暂停下载 ${best.release.installer?.name ?? ''}（已保存 ${formatBytesForMessage(best.downloadedBytes)}），可继续下载`;
    await logger.info('app-update', 'paused installer partial discovered at boot', {
      version: best.release.version, bytes: best.downloadedBytes,
    });
  }

  async function check(options: { manual?: boolean } = {}): Promise<AppUpdateState> {
    if (disposed) return state();
    // D-384 audit: a paused download no longer blocks a check — the check may
    // refresh notes/latest, and `discoverPartial(release)` re-establishes the
    // paused phase when the SAME asset's partial is still valid. Every failure
    // or "nothing newer" exit restores the paused snapshot first so a failed
    // check never erases the resume entry.
    if (phase === 'checking' || phase === 'downloading') return state();
    const pausedBefore = phase === 'paused'
      ? { latest, downloadedBytes, totalBytes, message }
      : null;
    const restorePaused = (): boolean => {
      if (pausedBefore === null) return false;
      latest = pausedBefore.latest;
      downloadedBytes = pausedBefore.downloadedBytes;
      totalBytes = pausedBefore.totalBytes;
      message = pausedBefore.message;
      phase = 'paused';
      return true;
    };
    const manual = options.manual === true;

    if (!manual) {
      const raw = config.get<string>(APP_UPDATE_CONFIG.domain, APP_UPDATE_CONFIG.lastCheckKey);
      if (typeof raw === 'string' && raw.trim() !== '' && !Number.isNaN(Date.parse(raw))) {
        lastCheckedAt = raw;
      }
    }

    phase = 'checking';
    message = '';
    try {
      // D-214: both `/releases/latest` and `/releases` (notesSince) share the
      // update-only HttpPort — one proxy-aware Chromium session, same GitHub
      // URL allowlist on hop 0 and every redirect.
      const http = deps.updateHttp ?? ports.http;
      if (http === undefined) {
        if (restorePaused()) return state();
        return fail('当前构建不支持网络请求');
      }
      const release = await fetchLatestRelease(http, deps.source);
      await persistCheckTime(ports.clock.nowIso());
      if (release === null) {
        if (restorePaused()) return state();
        return fail('未能读取发布信息（GitHub 无可用版本）');
      }

      if (!isNewerVersion(release.version, deps.currentVersion)) {
        latest = null;
        installerPath = null;
        verifiedSha256 = null;
        releaseNotes = [];
        omittedReleaseNotes = 0;
        phase = 'idle';
        message = `已是最新版本（${deps.currentVersion}）`;
        if (restorePaused()) return state();
        return state();
      }

      latest = release;
      installerPath = null;
      verifiedSha256 = null;
      downloadedBytes = 0;
      totalBytes = release.installer?.sizeBytes ?? null;
      // D-140: the dialog explains the whole skipped interval, not just the
      // newest body. A failure here degrades to `latest.notes`, never to an error.
      const digest = await notesSince(http, release);
      releaseNotes = digest.notes;
      omittedReleaseNotes = digest.omitted;
      phase = 'available';
      message = `发现新版本 ${release.version}`;
      await logger.info('app-update', 'new version available', {
        current: deps.currentVersion,
        latest: release.version,
        notesFor: releaseNotes.length,
      });
      // D-386: switching check() to a different asset leaves the previous
      // paused partial with no UI entry until a restart. Recycle it now.
      const pausedAsset = pausedBefore?.latest?.installer ?? null;
      const oldTarget = pausedBefore?.latest !== null && pausedBefore?.latest !== undefined && pausedAsset !== null
        ? stagingTargetOf(pausedBefore.latest, pausedAsset)
        : null;
      const newTarget = release.installer === null ? null : stagingTargetOf(release, release.installer);
      if (oldTarget !== null && oldTarget !== newTarget) {
        await discardResumeDownload(oldTarget, deps.trashPartial).catch(() => undefined);
      }
      // D-383: a valid partial from an earlier session turns this into `paused`
      // (resume offered, never started automatically).
      await discoverPartial(release);
      return state();
    } catch (error) {
      const detail = messageOf(error);
      await logger.warn('app-update', 'check failed; staying on the current build', { detail });
      if (restorePaused()) return state();
      return fail(`检查更新失败：${detail}`);
    }
  }

  /**
   * D-104: reuse a previously verified file instead of re-downloading 220 MB —
   * but ONLY after recomputing its SHA-256 and matching the CURRENT release's
   * published `digest`. Size + `MZ` alone cannot detect a corrupted or
   * substituted cache file.
   *
   * Tightened: the local `.sha256` sidecar no longer authorizes reuse. It
   * records a hash THIS app computed — matching it proves only that the bytes
   * did not change since this app last saw them, not that those bytes were
   * authentic in the first place (the sidecar inherits whatever trust the
   * first download had, which is exactly what is in question). When GitHub
   * publishes no digest there is no trustworthy baseline, so the cache is
   * refused and the installer is downloaded again — where the install gate
   * rejects digest-less releases outright.
   */
  async function verifiedCachedFile(
    asset: AppReleaseAsset,
  ): Promise<{ path: string; sha256: string } | null> {
    const path = `${deps.updatesDir}/${safeFileName(asset.name)}`;
    const size = await fileSize(path);
    if (size <= 0) return null;
    if (asset.sizeBytes > 0 && size !== asset.sizeBytes) return null;
    if (!(await looksLikeExecutable(path).catch(() => false))) return null;

    // Fail-closed: without the published digest there is no trustworthy
    // baseline — the sidecar (a self-computed hash) is not one.
    if (asset.sha256 === null) return null;
    const expected = asset.sha256.toLowerCase();
    const actual = await ports.hash.sha256File(path).catch(() => null);
    if (actual === null || actual.toLowerCase() !== expected) {
      const isolated = await isolateFile(path, 'checksum-mismatch');
      await logger.warn('app-update', 'cached installer failed SHA-256; isolated and re-downloading', {
        detail: isolated.moved ? isolated.path : `isolation failed; file left at ${path}`,
      });
      return null;
    }
    // Published digest is authoritative: keep the sidecar in sync for
    // diagnostics on later launches (it never authorizes reuse by itself).
    if ((await readSidecar(path)) !== expected) {
      await writeSidecar(path, expected).catch(() => undefined);
    }
    return { path, sha256: expected };
  }

  /**
   * D-233 (audit P3) · publish a VERIFIED staging file under the release name.
   *
   * Two invariants, both about not destroying something the user may still
   * need:
   *  1. an existing file at the canonical name is MOVED ASIDE, never deleted
   *     (`.replaced-<ts>`, same "isolate, don't delete" rule as the rejected
   *     download), so a failed upgrade leaves both copies on disk;
   *  2. if that move cannot be confirmed, the publish is ABANDONED and the
   *     verified bytes stay at the staging name — overwriting an unconfirmed
   *     destination is exactly the data loss this exists to prevent.
   *
   * D-243 (audit P2): the staging path is NOT an install path. Returning it as
   * `{path: stagedPath}` let `download()` mark the state `ready` and
   * `install()` hand `<asset>.<uuid>.download` to `shell.openPath()` — Windows
   * decides by file association what that means: nothing (an error), or some
   * unrelated program launched while the app reports "installer started" and
   * quits. The caller now treats "not at the canonical name" as a FAILURE; the
   * verified bytes are still kept (never deleted) for support, and the message
   * says where they are.
   */
  async function publishVerifiedInstaller(
    stagedPath: string,
    canonicalPath: string,
  ): Promise<{ path: string; reason: string }> {
    let movedAside: IsolateResult | null = null;
    if ((await fileSize(canonicalPath)) >= 0) {
      movedAside = await isolateFile(canonicalPath, 'replaced');
      // D-318: a failed rename leaves the old file AT the canonical name; do
      // not pretend it moved, and do not let the publish overwrite it.
      if (!movedAside.moved && (await fileSize(canonicalPath)) >= 0) {
        return { path: stagedPath, reason: `existing file could not be moved aside (${canonicalPath})` };
      }
      if (movedAside.moved && (await fileSize(movedAside.path)) < 0) {
        return { path: stagedPath, reason: `existing file could not be moved aside (${movedAside.path})` };
      }
      await logger.warn('app-update', 'existing installer kept aside; publishing the new one', {
        detail: movedAside.moved ? movedAside.path : `isolation failed; file left at ${canonicalPath}`,
      });
    }
    try {
      await renameForPublish(stagedPath, canonicalPath);
      return { path: canonicalPath, reason: '' };
    } catch (error) {
      // Swap failed: put the previous file back under its own name (best
      // effort) and report the staging path so the caller can name it. Neither
      // version is lost; nothing is installable.
      if (movedAside !== null && movedAside.moved && (await fileSize(canonicalPath)) < 0) {
        await rename(movedAside.path, canonicalPath).catch(() => undefined);
      }
      return { path: stagedPath, reason: messageOf(error) };
    }
  }

  /**
   * D-383: share the post-download verification + publish tail between the
   * legacy one-shot flow and the resumable flow. Every check is unchanged:
   * published digest presence, declared size, SHA-256, PE header, then the
   * D-233 publish-aside swap. Only bytes that passed ALL checks become `ready`.
   */
  async function finishVerifiedDownload(
    release: AppRelease,
    asset: AppReleaseAsset,
    canonical: string,
    target: string,
    result: DownloadResult,
    signal: AbortSignal,
  ): Promise<AppUpdateState> {
    signal.throwIfAborted();
    const problems: string[] = [];
    if (asset.sha256 === null) {
      problems.push('发布数据缺少 SHA-256 摘要，无法证明安装包完整性，拒绝自动安装');
    }
    if (asset.sizeBytes > 0 && result.bytes !== asset.sizeBytes) {
      problems.push(`大小不符（${result.bytes}/${asset.sizeBytes}）`);
    }
    if (asset.sha256 !== null && result.sha256 !== asset.sha256) {
      problems.push('SHA-256 不匹配');
    }
    if (!(await looksLikeExecutable(target))) problems.push('不是有效的 Windows 可执行文件');

    signal.throwIfAborted();
    if (problems.length > 0) {
      const rejected = await isolateFile(target, 'rejected');
      await logger.error('app-update', 'installer verification failed', { problems });
      installerPath = null;
      verifiedSha256 = null;
      phase = 'error';
      message = `安装包校验失败：${problems.join('；')}（${rejected.moved
        ? `文件已隔离为 ${rejected.path}`
        : `隔离失败，文件仍在原路径 ${target}`}）`;
      return state();
    }

    const published = await publishVerifiedInstaller(target, canonical);
    if (published.path !== canonical) {
      await logger.warn('app-update', 'could not publish installer under its release name', {
        detail: published.reason,
      });
      installerPath = null;
      verifiedSha256 = null;
      phase = 'error';
      message = `安装包已校验，但无法发布为 ${canonical}（${published.reason}）；已停止安装。文件保留在 ${published.path}，可重试或前往发布页手动下载`;
      return state();
    }

    await writeSidecar(published.path, result.sha256).catch(async (error: unknown) => {
      await logger.warn('app-update', 'could not write checksum sidecar', {
        detail: error instanceof Error ? error.message : String(error),
      });
    });
    signal.throwIfAborted();
    installerPath = published.path;
    verifiedSha256 = result.sha256.toLowerCase();
    downloadedBytes = result.bytes;
    totalBytes = result.bytes;
    phase = 'ready';
    message = `已下载并校验 ${asset.name}`;
    await logger.info('app-update', 'installer downloaded and verified', {
      version: release.version, bytes: result.bytes,
    });
    return state();
  }

  async function download(): Promise<AppUpdateState> {
    if (disposed) return state();
    if (phase === 'downloading') return state();
    const release = latest;
    if (release === null || release.installer === null) {
      return fail('当前发布未提供安装包，请前往发布页手动下载');
    }
    const asset = release.installer;
    if (!isTrustedReleaseHost(asset.url)) {
      return fail('安装包地址不在 GitHub 域名下，已拒绝下载');
    }

    const controller = new AbortController();
    downloadController = controller;
    let finishDownload: () => void = () => {};
    downloadFinished = new Promise<void>((resolve) => { finishDownload = resolve; });
    phase = 'downloading';
    message = `正在下载 ${asset.name}`;
    downloadedBytes = 0;
    totalBytes = asset.sizeBytes > 0 ? asset.sizeBytes : null;
    /**
     * D-233: the staging path of THIS attempt, remembered so the abort branch
     * can discard a completed-but-unverified staging file.
     */
    let stagedPath: string | null = null;
    try {
      const cached = await verifiedCachedFile(asset);
      controller.signal.throwIfAborted();
      if (cached !== null) {
        installerPath = cached.path;
        verifiedSha256 = cached.sha256;
        downloadedBytes = asset.sizeBytes;
        phase = 'ready';
        message = '安装包已就绪（复用上次下载，SHA-256 已复验）';
        return state();
      }

      const canonical = `${deps.updatesDir}/${safeFileName(asset.name)}`;

      // ---- legacy injected seam (tests): one-shot flow, unchanged ---------
      // D-385: the resumable flow wins when both are present, so a stray
      // `downloadInstaller` can never silently disable pause / Range resume.
      if (deps.downloadInstaller !== undefined && deps.resumeDownloader === undefined) {
        const target = `${deps.updatesDir}/${safeFileName(asset.name)}.${randomUUID()}.download`;
        stagedPath = target;
        const result = await deps.downloadInstaller({
          url: asset.url,
          targetPath: target,
          expectedBytes: asset.sizeBytes > 0 ? asset.sizeBytes : null,
          hostPolicy: isTrustedReleaseHost,
          allowResolvedAddress: isPublicResolvedAddress,
          signal: controller.signal,
          ...(deps.trashPartial === undefined ? {} : { trashPartial: deps.trashPartial }),
          onProgress: (progress) => {
            downloadedBytes = progress.downloadedBytes;
            if (progress.totalBytes !== null) totalBytes = progress.totalBytes;
          },
        });
        return await finishVerifiedDownload(release, asset, canonical, target, result, controller.signal);
      }

      // ---- D-383 resumable flow (production default) ----------------------
      if (asset.sha256 === null || !/^[0-9a-f]{64}$/.test(asset.sha256.trim().toLowerCase())) {
        // No published digest = no trust baseline; resume metadata requires one.
        return fail('安装包校验失败：发布数据缺少 SHA-256 摘要，无法证明安装包完整性，拒绝自动安装');
      }
      const target = stagingTargetOf(release, asset);
      stagedPath = target;
      const pause = new AbortController();
      pauseController = pause;
      // Resume UI starts from the REAL on-disk size, never from 0 %.
      const existing = await inspectResumeDownload(target, resumeIdentityOf(release, asset)).catch(() => null);
      if (existing !== null) {
        downloadedBytes = existing.downloadedBytes;
        totalBytes = existing.totalBytes;
      }
      const outcome = await (deps.resumeDownloader ?? resumableDownloadToFile)({
        targetPath: target,
        ...resumeIdentityOf(release, asset),
        hostPolicy: isTrustedReleaseHost,
        allowResolvedAddress: isPublicResolvedAddress,
        pauseSignal: pause.signal,
        cancelSignal: controller.signal,
        ...(deps.trashPartial === undefined ? {} : { trashPartial: deps.trashPartial }),
        nowIso: () => ports.clock.nowIso(),
        onProgress: (progress) => {
          downloadedBytes = progress.downloadedBytes;
          if (progress.totalBytes !== null) totalBytes = progress.totalBytes;
        },
      });

      if (outcome.kind === 'paused') {
        phase = 'paused';
        downloadedBytes = outcome.downloadedBytes;
        totalBytes = outcome.totalBytes ?? totalBytes;
        message = `已暂停下载 ${asset.name}（已保存 ${formatBytesForMessage(outcome.downloadedBytes)}），可继续下载`;
        await logger.info('app-update', 'installer download paused; partial kept', {
          version: release.version, bytes: outcome.downloadedBytes,
        });
        return state();
      }
      if (outcome.kind === 'canceled') {
        phase = 'available';
        message = '已取消下载，可以重新下载';
        downloadedBytes = 0;
        return state();
      }
      return await finishVerifiedDownload(release, asset, canonical, target, outcome.result, controller.signal);
    } catch (error) {
      if (controller.signal.aborted && !(error instanceof PartialCleanupError)) {
        // D-233: an abort that lands between "bytes finished" and "verified"
        // leaves a complete staging file. It is not publishable and the cache
        // never looks at that name, so recycle it (never a permanent delete).
        if (stagedPath !== null && (await fileSize(stagedPath)) >= 0) {
          const trash = deps.trashPartial;
          if (trash !== undefined) {
            await trash(stagedPath).catch(async (cleanupError: unknown) => {
              await logger.warn('app-update', 'cancelled download left a staging file', {
                detail: messageOf(cleanupError),
              });
            });
          }
        }
        phase = 'available';
        message = '已取消下载，可以重新下载';
        downloadedBytes = 0;
        return state();
      }
      const detail = messageOf(error);
      await logger.warn('app-update', 'installer download failed', { detail });
      return fail(`下载失败：${detail}`);
    } finally {
      pauseController = null;
      downloadController = null;
      downloadFinished = null;
      finishDownload();
    }
  }

  /**
   * D-383: pause the installer download. Resolves only when the resumable
   * pipeline really answered `paused` (bytes saved + metadata written); a
   * network error or a completion that beat the pause is reported honestly
   * (never shown as a clean paused state).
   */
  async function pauseDownload(): Promise<AppUpdateActionResult> {
    if (phase === 'paused') return result(true, 'pause-download', message);
    if (phase !== 'downloading') {
      return result(false, 'pause-download', '当前没有正在下载的更新');
    }
    if (pauseController === null) {
      return result(false, 'pause-download', '当前下载方式不支持暂停');
    }
    pauseController.abort();
    const pending = downloadFinished;
    if (pending !== null) await pending;
    // Read through a helper: the awaited pause changed `phase` across the
    // await boundary and TS control-flow narrowing cannot see it.
    const after = currentPhase();
    if (after === 'paused') {
      return result(true, 'pause-download', message);
    }
    return result(false, 'pause-download', after === 'ready' ? '下载已完成，无需暂停' : (message || '暂停未生效'));
  }

  function currentPhase(): AppUpdateState['phase'] {
    return phase;
  }

  async function cancelDownload(): Promise<AppUpdateActionResult> {
    // D-383: cancelling while paused abandons the saved partial for real —
    // both the `.part` and its resume metadata are removed.
    if (phase === 'paused' && latest !== null && latest.installer !== null) {
      const target = stagingTargetOf(latest, latest.installer);
      await discardResumeDownload(target, deps.trashPartial).catch(() => undefined);
      installerPath = null;
      verifiedSha256 = null;
      downloadedBytes = 0;
      phase = 'available';
      message = '已取消下载，已清理未完成的部分文件';
      await logger.info('app-update', 'paused installer download cancelled; partial removed', {});
      return result(true, 'cancel-download', message);
    }
    const pending = downloadFinished;
    if (pending === null || downloadController === null) {
      return result(false, 'cancel-download', '当前没有正在下载的更新');
    }
    downloadController.abort();
    await pending;
    return result(phase === 'available', 'cancel-download', message);
  }

  async function install(): Promise<AppUpdateActionResult> {
    if (installerPath === null || phase !== 'ready') {
      return result(false, 'install', '安装包尚未就绪');
    }
    // D-357: the legacy migration guard runs BEFORE anything is verified,
    // staged, armed or quit. A refusal leaves the package on disk, the phase
    // on `ready` and the app running, so closing the other instance and
    // pressing 「安装」 again simply works.
    const verdict = await legacyGuard(deps.currentVersion);
    if (verdict.kind !== 'allow') {
      if (verdict.kind === 'blocked') {
        await logger.warn('app-update', 'legacy upgrade guard blocked the in-app install', {
          version: deps.currentVersion, others: verdict.otherInstances,
        });
      } else {
        await logger.error('app-update', 'legacy upgrade guard could not confirm the process state', {
          version: deps.currentVersion, detail: verdict.reason,
        });
      }
      message = verdict.message;
      return result(false, 'install', verdict.message);
    }
    const executable = installerPath;
    // D-243 (audit P2): a belt for the path above. Only a published `.exe` may
    // be handed to the OS: a `.download` staging file, a `.replaced-*` copy or
    // anything else would be opened by FILE ASSOCIATION — an arbitrary program,
    // with the app reporting success and then quitting. Refuse and say why.
    if (!/\.exe$/i.test(executable)) {
      installerPath = null;
      verifiedSha256 = null;
      phase = 'error';
      const refusal = `安装包文件名不是 .exe（${executable}），已拒绝启动，以免交给系统按文件关联打开其它程序`;
      message = refusal;
      return result(false, 'install', refusal);
    }
    // D-104: the file may have been swapped or damaged AFTER `ready`. Re-run
    // all three checks on the exact bytes we are about to hand to the OS.
    // D-219: the baseline is a hash verified on these bytes or the published
    // digest — the local sidecar is never consulted here.
    const asset = latest?.installer ?? null;
    const baseline = installBaseline(verifiedSha256, asset);
    const expected = baseline === null ? null : baseline.toLowerCase();
    const problems: string[] = [];
    if (!(await looksLikeExecutable(executable).catch(() => false))) problems.push('PE 文件头无效');
    const size = await fileSize(executable);
    if (asset !== null && asset.sizeBytes > 0 && size !== asset.sizeBytes) {
      problems.push(`大小不符（${size}/${asset.sizeBytes}）`);
    }
    const actual = expected === null ? null : await ports.hash.sha256File(executable).catch(() => null);
    if (expected === null || actual === null || actual.toLowerCase() !== expected) {
      problems.push('SHA-256 不匹配或缺少可信基准');
    }
    if (problems.length > 0) {
      const isolated = await isolateFile(executable, 'install-rejected');
      installerPath = null;
      verifiedSha256 = null;
      phase = 'error';
      message = `安装前完整性校验失败：${problems.join('；')}（${isolated.moved
        ? `文件已隔离为 ${isolated.path}`
        : `隔离失败，文件仍在原路径 ${executable}`}，请重新下载）`;
      return result(false, 'install', message);
    }
    // D-355: copy the verified installer OUTSIDE the install directory and
    // re-verify the copy. The launch path is never `<dataDir>/updates` again:
    // in portable mode that is `$INSTDIR\updates`, which an old uninstaller's
    // `$INSTDIR` prefix scan kills as "the running app".
    const baselineSha256 = expected ?? '';
    let staged: StageInstallerResult;
    try {
      staged = await (deps.stageInstaller ?? stageInstaller)({
        sourcePath: executable,
        installDir: deps.installDir ?? dirname(process.execPath),
        expectedSha256: baselineSha256,
        expectedBytes: asset?.sizeBytes ?? null,
        hashFile: (path) => ports.hash.sha256File(path),
        looksLikeExecutable,
      });
    } catch (error) {
      staged = { ok: false, code: 'STAGE_COPY_FAILED', reason: messageOf(error) };
    }
    if (!staged.ok) {
      await logger.error('app-update', 'installer staging failed; install aborted', {
        code: staged.code, detail: staged.reason,
      });
      installerPath = null;
      verifiedSha256 = null;
      phase = 'error';
      message = `无法将安装包暂存到安装目录之外：${staged.reason}。已中止安装，原安装包保留在 ${executable}，可重试或手动安装`;
      return result(false, 'install', message);
    }
    const stagedPath = staged.stagedPath;
    await logger.info('app-update', 'installer staged outside install directory', {
      path: stagedPath, bytes: size,
    });
    try {
      if (latest !== null && expected !== null) {
        const recorded = await rememberPendingUpdate(
          createUpdateCleanupFiles((path) => ports.hash.sha256File(path)), deps.updatesDir,
          deps.currentVersion, latest.version, executable, expected,
        ).catch(async (error: unknown) => {
          await logger.warn('app-update', 'could not record installer cleanup', { detail: messageOf(error) });
          return false;
        });
        // D-289: a rejected file name used to be a silent no-op. Installing
        // still proceeds, but the miss is now visible in the log instead of
        // quietly disabling cleanup forever.
        if (!recorded) {
          await logger.warn('app-update', 'installer cleanup marker not written; the package will be kept', {
            fileName: executable.split(/[\\/]/).pop() ?? executable,
          });
        }
        const stagedRecorded = await rememberStagedInstall(deps.updatesDir, {
          fromVersion: deps.currentVersion,
          targetVersion: latest.version,
          sha256: baselineSha256,
          stagingDir: dirname(stagedPath),
          stagedPath,
          createdAt: ports.clock.nowIso(),
        }).catch(() => false);
        if (!stagedRecorded) {
          await logger.warn('app-update', 'staged installer cleanup marker not written; the temp copy will be kept', {
            path: stagedPath,
          });
        }
      }
      // D-355: no `openPath` fallback. Without a working waiter the install
      // fails safely and both files stay on disk for a retry / manual install.
      if (deps.launchAfterExit === undefined) {
        await logger.error('app-update', 'no deferred installer launcher configured; install aborted', {});
        installerPath = null;
        verifiedSha256 = null;
        phase = 'error';
        message = `当前构建没有可用的安装器等待流程，已中止安装（不会从原下载目录直接启动）。原安装包保留在 ${executable}，暂存副本在 ${stagedPath}`;
        return result(false, 'install', message);
      }
      const launchLogPath = join(deps.updatesDir, 'installer-launch.log');
      const scheduled = await deps.launchAfterExit(stagedPath, {
        appExePath: deps.appExePath ?? process.execPath,
        launchLogPath,
      }).catch(async (error: unknown) => {
        await logger.error('app-update', 'deferred installer launch failed', { detail: messageOf(error) });
        return false;
      });
      if (scheduled) {
        await logger.info('app-update', 'installer scheduled after exit', {
          path: stagedPath, log: launchLogPath,
        });
        // The IPC answer must reach the renderer before the window closes.
        // The waiter independently waits for THIS pid and its children, so
        // this delay only decides how soon cleanup starts, never the install.
        setTimeout(() => {
          try { deps.quit(); } catch { /* already quitting */ }
        }, 300);
        return result(true, 'install', '应用即将退出，退出后自动开始安装');
      }
      await logger.error('app-update', 'deferred installer launch failed; install aborted (no fallback)', {
        path: stagedPath,
      });
      installerPath = null;
      verifiedSha256 = null;
      phase = 'error';
      message = `安装器等待流程未能启动，已中止安装（未从原下载目录启动）。原安装包保留在 ${executable}，暂存副本在 ${stagedPath}，可重试或手动运行`;
      return result(false, 'install', message);
    } catch (error) {
      installerPath = null;
      verifiedSha256 = null;
      phase = 'error';
      message = `无法安排安装程序：${messageOf(error)}`;
      return result(false, 'install', message);
    }
  }

  async function openPage(): Promise<AppUpdateActionResult> {
    const url = latest?.pageUrl ?? '';
    if (!/^https:\/\/([a-z0-9-]+\.)*github\.com\//i.test(url)) {
      return result(false, 'open-page', '没有可用的发布页地址');
    }
    try {
      await deps.openExternal(url);
      return result(true, 'open-page', '已在浏览器打开发布页');
    } catch (error) {
      return result(false, 'open-page', messageOf(error));
    }
  }

  async function applySkipCurrentVersion(): Promise<{ ok: boolean; state: AppUpdateState }> {
    const version = latest?.version ?? '';
    if (version === '') return { ok: true, state: state() };
    try {
      await config.setDomain(APP_UPDATE_CONFIG.domain, { [APP_UPDATE_CONFIG.skippedKey]: version });
      message = `已忽略 ${version}，下个版本发布后会再提示`;
      return { ok: true, state: state() };
    } catch (error) {
      message = `无法保存忽略设置：${messageOf(error)}`;
      return { ok: false, state: state() };
    }
  }

  async function skipCurrentVersion(): Promise<AppUpdateState> {
    return (await applySkipCurrentVersion()).state;
  }

  function dismiss(): AppUpdateState {
    // D-383: dismissing the dialog must not lose a paused download's phase.
    if (phase !== 'downloading' && phase !== 'paused') {
      phase = latest === null ? 'idle' : 'available';
    }
    return state();
  }

  function shouldAutoCheck(): boolean {
    if (disposed) return false;
    const enabled = config.get<boolean>(APP_UPDATE_CONFIG.domain, APP_UPDATE_CONFIG.autoCheckKey);
    if (enabled === false) return false;
    const raw = config.get<string>(APP_UPDATE_CONFIG.domain, APP_UPDATE_CONFIG.lastCheckKey);
    if (typeof raw !== 'string' || raw.trim() === '') return true;
    const last = Date.parse(raw);
    if (Number.isNaN(last)) return true;
    return Date.now() - last >= AUTO_CHECK_INTERVAL_MS;
  }

  async function perform(action: AppUpdateAction): Promise<AppUpdateActionResult> {
    switch (action) {
      case 'check': {
        const next = await check({ manual: true });
        return { ok: next.phase !== 'error', action, message: next.message, state: next };
      }
      case 'download': {
        const next = await download();
        return { ok: next.phase === 'ready', action, message: next.message, state: next };
      }
      case 'cancel-download':
        return cancelDownload();
      case 'pause-download':
        return pauseDownload();
      case 'resume-download': {
        if (phase !== 'paused') {
          return result(false, 'resume-download', '当前没有已暂停的更新下载');
        }
        const next = await download();
        return { ok: next.phase !== 'error', action, message: next.message, state: next };
      }
      case 'install':
        return install();
      case 'open-page':
        return openPage();
      case 'skip-version': {
        // D-370: propagate the save outcome — a failed config write used to be
        // reported as ok:true with only a message string.
        const next = await applySkipCurrentVersion();
        return { ok: next.ok, action, message: next.state.message, state: next.state };
      }
      case 'dismiss':
        return { ok: true, action, message: '', state: dismiss() };
      default:
        return result(false, action, '未知操作');
    }
  }

  return {
    state,
    check,
    download,
    install,
    openPage,
    skipCurrentVersion,
    dismiss,
    shouldAutoCheck,
    perform,
    discoverPaused,
    dispose: () => { disposed = true; },
  };
}
