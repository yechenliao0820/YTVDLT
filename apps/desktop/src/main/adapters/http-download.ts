/**
 * Streaming download for release assets (0.2.1, D-93).
 *
 * `HttpPort.getBytes` is the wrong tool here: the installer is ~220 MB, and
 * buffering that in the main process — twice, once for the write and once for
 * the hash — is how an update becomes an OOM. This adapter streams to
 * `<target>.part`, reports bytes as they land, and only renames on success, so
 * an interrupted download never leaves a half file that looks installable.
 *
 * This file is allowed to use `node:*`: it is a main-process adapter, not Core.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  MAX_HTTP_REDIRECTS, allowAnyHttpUrl, fetchFollowingRedirects, type RedirectPolicy,
} from './http-policy.js';

/**
 * D-214 (append-only): the ONE seam an update-only transport can replace.
 *
 * The installer is ~220 MB, so this adapter — not the transport — still owns
 * the `.part` file, the byte ceiling, the idle deadline, the SHA-256 digest,
 * the progress callback and the cancellation cleanup. The injected transport
 * only supplies a fetch-shaped `Response` whose body is a real stream; it must
 * enforce `urlPolicy` on the initial URL AND on every redirect hop, cap the
 * chain at `maxRedirects`, and abort the underlying request when `signal`
 * fires (headers AND full body).
 *
 * Leaving this unset keeps the D-143 `node:http(s)` transport with DNS
 * pinning exactly as before — the ordinary (non-update) path is untouched.
 */
export interface DownloadResponseContext {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly signal: AbortSignal;
  /** Applied by the transport to hop 0 and to every Location. */
  readonly urlPolicy: (rawUrl: string) => boolean;
  readonly maxRedirects: number;
}

export interface DownloadProgress {
  readonly downloadedBytes: number;
  readonly totalBytes: number | null;
}

export interface DownloadRequest {
  readonly url: string;
  readonly targetPath: string;
  /** From the release asset; used when the CDN omits `content-length`. */
  readonly expectedBytes?: number | null;
  readonly onProgress?: (progress: DownloadProgress) => void;
  /** Abort when no byte arrived for this long. Defaults to 45 s. */
  readonly idleTimeoutMs?: number;
  /** Hard ceiling; a "installer" bigger than this is a bug or an attack. */
  readonly maxBytes?: number;
  /**
   * D-137 (F-05): applied to the initial URL AND to every redirect hop.
   * Production passes `isTrustedReleaseHost`; omitted callers keep the bounded
   * chain with the permissive default (used by offline cancellation tests).
   */
  readonly hostPolicy?: (url: string) => boolean;
  /**
   * D-143: checked against EVERY address EVERY hop's hostname resolves to; the
   * socket is then pinned to the verified addresses. Production passes
   * `isPublicResolvedAddress` so a public-looking release host that quietly
   * resolves to a private/loopback IP (DNS rebinding) is refused. Omitted =
   * URL check only, as before D-143.
   */
  readonly allowResolvedAddress?: (address: string) => boolean;
  /**
   * D-214 (append-only, OPTIONAL): update-only Electron/Chromium transport.
   * When present, `hostPolicy` is forwarded as `urlPolicy` and every hop is
   * re-checked by the transport; `allowResolvedAddress` is deliberately NOT
   * forwarded — the Chromium stack resolves the target itself (proxy-side DNS
   * / Fake-IP), so Node-level address pinning does not apply to this channel.
   * The new security boundary is the URL allowlist + default TLS verification.
   */
  readonly openResponse?: (context: DownloadResponseContext) => Promise<Response>;
  readonly signal?: AbortSignal;
  readonly trashPartial?: (path: string) => Promise<void>;
}

export class PartialCleanupError extends Error {}

export interface DownloadResult {
  readonly path: string;
  readonly bytes: number;
  /** SHA-256 of the bytes on disk, lowercase hex. */
  readonly sha256: string;
}

const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;

export async function downloadToFile(request: DownloadRequest): Promise<DownloadResult> {
  const maxBytes = request.maxBytes ?? DEFAULT_MAX_BYTES;
  const idleTimeoutMs = request.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const partPath = `${request.targetPath}.${randomUUID()}.part`;

  await mkdir(dirname(request.targetPath), { recursive: true });
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  request.signal?.addEventListener('abort', abort, { once: true });
  if (request.signal?.aborted) controller.abort();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const armIdleTimer = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
  };

  armIdleTimer();
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let created = false;
  try {
    // D-137: the release JSON is untrusted input. `redirect: 'follow'` used to
    // let a checked github.com URL bounce to an arbitrary host (or an http
    // downgrade) without this layer ever seeing the final address. Every hop is
    // now re-checked, the chain is capped, and the same AbortSignal covers it.
    // D-143: `allowResolvedAddress` (when the caller passes one) additionally
    // gates every resolved IP and pins the connection to the verified address.
    const headers = { 'user-agent': 'YTVDLT-updater' };
    let response: Response;
    if (request.openResponse !== undefined) {
      // D-214: the update-only Electron/Chromium transport owns the connection;
      // everything below (byte ceiling, `.part`, hash, progress, abort cleanup)
      // is unchanged and shared with the D-143 path.
      response = await request.openResponse({
        url: request.url,
        headers,
        signal: controller.signal,
        urlPolicy: request.hostPolicy ?? allowAnyHttpUrl.allow,
        maxRedirects: MAX_HTTP_REDIRECTS,
      });
    } else {
      const redirectPolicy: RedirectPolicy = request.hostPolicy === undefined
        ? allowAnyHttpUrl
        : {
          allow: request.hostPolicy,
          ...(request.allowResolvedAddress === undefined
            ? {}
            : { allowResolvedAddress: request.allowResolvedAddress }),
        };
      response = await fetchFollowingRedirects(request.url, {
        signal: controller.signal,
        headers,
      }, redirectPolicy);
    }
    if (!response.ok || response.body === null) {
      throw new Error(`HTTP ${response.status} for ${request.url}`);
    }

    const headerLength = Number(response.headers.get('content-length') ?? '');
    const totalBytes = Number.isFinite(headerLength) && headerLength > 0
      ? headerLength
      : (request.expectedBytes ?? null);
    if (totalBytes !== null && totalBytes > maxBytes) {
      throw new Error(`asset too large: ${totalBytes} bytes`);
    }

    controller.signal.throwIfAborted();
    handle = await open(partPath, 'wx');
    created = true;
    const hash = createHash('sha256');
    const reader = response.body.getReader();
    let downloadedBytes = 0;
    for (;;) {
      const chunk = await reader.read();
      controller.signal.throwIfAborted();
      if (chunk.done) break;
      const value = chunk.value;
      if (value === undefined) continue;
      downloadedBytes += value.byteLength;
      if (downloadedBytes > maxBytes) throw new Error(`asset too large: >${maxBytes} bytes`);
      armIdleTimer();
      hash.update(value);
      await handle.write(value);
      request.onProgress?.({ downloadedBytes, totalBytes });
    }
    await handle.sync();
    await handle.close();
    handle = null;
    controller.signal.throwIfAborted();

    if (downloadedBytes === 0) throw new Error('empty download');
    if (totalBytes !== null && downloadedBytes !== totalBytes) {
      throw new Error(`size mismatch: expected ${totalBytes}, got ${downloadedBytes}`);
    }

    await rename(partPath, request.targetPath);
    return {
      path: request.targetPath,
      bytes: downloadedBytes,
      sha256: hash.digest('hex').toLowerCase(),
    };
  } catch (error) {
    if (handle !== null) await handle.close().catch(() => undefined);
    if (created) {
      const aborted = controller.signal.aborted;
      if (aborted) {
        // D-289: a CANCELLED download leaves app-owned temp with a one-shot
        // UUID. Recycling it kept the bytes on disk until the user emptied the
        // bin (226 MB for an installer) — the exact "wasted space" the user
        // complained about. Delete it now; the recycle bin stays as the
        // fallback when the file is still locked by AV / the indexer, and a
        // failing cleanup never masks the cancel (D-285).
        try {
          await unlink(partPath);
        } catch {
          if (request.trashPartial !== undefined) {
            await request.trashPartial(partPath).catch(() => undefined);
          }
        }
      } else {
        try {
          if (request.trashPartial === undefined) throw new Error('回收站不可用');
          await request.trashPartial(partPath);
        } catch (cleanupError) {
          // A REAL failure (network error, size mismatch, …): the leftover
          // bytes are worth reporting, exactly as before.
          throw new PartialCleanupError(`临时文件清理失败，文件保留在 ${partPath}：${String(cleanupError)}`);
        }
      }
    }
    throw error;
  } finally {
    if (idleTimer !== null) clearTimeout(idleTimer);
    request.signal?.removeEventListener('abort', abort);
  }
}

/** `%1` / `%2` — a Windows executable starts with `MZ`. */
export async function looksLikeExecutable(path: string): Promise<boolean> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(2);
    const read = await handle.read(buffer, 0, 2, 0);
    return read.bytesRead === 2 && buffer[0] === 0x4d && buffer[1] === 0x5a;
  } finally {
    await handle.close();
  }
}

/** Size on disk, or -1 when missing. */
export async function fileSize(path: string): Promise<number> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : -1;
  } catch {
    return -1;
  }
}


// ===========================================================================
// D-383 · Update-installer pause / HTTP Range resume
// ---------------------------------------------------------------------------
// `downloadToFile` above is the FROZEN one-shot path (random `.part`, cancel
// deletes it, failure recycles it). The installer pause feature adds a SECOND,
// independent pipeline below; the installer is still verified and published by
// AppUpdateService exactly as before. The one-shot function is not touched.
//
// Files, all next to the stable staging path (chosen by the caller):
//   <target>.part          stable partial bytes (only ever append-verified)
//   <target>.resume.json   resume metadata (atomic tmp+rename writes)
//   <target>               staging name — ONLY ever created by the final rename
//                          AFTER size + SHA-256 of the whole file verified.
// Nothing here trusts a `.part` just because it exists: metadata structure,
// identity (version / asset / size / published SHA-256 / URL), file size and
// resource validators are all re-checked before a single byte is appended.
// ===========================================================================

export interface ResumableDownloadIdentity {
  readonly version: string;
  readonly assetName: string;
  /** Original release-asset URL — never the CDN redirect target / signed URL. */
  readonly url: string;
  readonly expectedBytes: number | null;
  /** Published SHA-256 (lowercase hex) — the ONLY trust baseline. */
  readonly expectedSha256: string;
}

export interface ResumeMetadata {
  readonly schemaVersion: 1;
  readonly version: string;
  readonly assetName: string;
  readonly url: string;
  readonly expectedBytes: number;
  readonly expectedSha256: string;
  readonly downloadedBytes: number;
  /** Strong ETag only (`W/` weak tags are never stored). */
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly updatedAt: string;
}

export interface ResumableDownloadRequest extends ResumableDownloadIdentity {
  readonly targetPath: string;
  readonly onProgress?: (progress: DownloadProgress) => void;
  readonly idleTimeoutMs?: number;
  readonly maxBytes?: number;
  readonly hostPolicy?: (url: string) => boolean;
  readonly allowResolvedAddress?: (address: string) => boolean;
  readonly openResponse?: (context: DownloadResponseContext) => Promise<Response>;
  /** Abort that keeps the partial file + metadata and answers `{kind:'paused'}`. */
  readonly pauseSignal?: AbortSignal;
  /** Abort that abandons the download and deletes partial file + metadata. */
  readonly cancelSignal?: AbortSignal;
  readonly trashPartial?: (path: string) => Promise<void>;
  /** Injected clock for deterministic metadata timestamps (tests). */
  readonly nowIso?: () => string;
}

export type ResumableDownloadOutcome =
  | { readonly kind: 'completed'; readonly result: DownloadResult }
  | { readonly kind: 'paused'; readonly downloadedBytes: number; readonly totalBytes: number | null }
  | { readonly kind: 'canceled' };

export function resumablePartPath(targetPath: string): string {
  return `${targetPath}.part`;
}

export function resumableMetaPath(targetPath: string): string {
  return `${targetPath}.resume.json`;
}

const RESUME_SCHEMA_VERSION = 1;
const RESUME_CHECKPOINT_BYTES = 2 * 1024 * 1024;
const RESUME_CHECKPOINT_MS = 1000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

interface ResumeValidation {
  readonly meta: ResumeMetadata;
  readonly partBytes: number;
}

function normalizeExpectedBytes(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
}

/** Strong ETag only: `W/"..."` is weak and never used for range validation. */
function strongEtagOf(headers: Headers): string | null {
  const raw = headers.get('etag');
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === '' || /^W\//i.test(trimmed)) return null;
  return trimmed;
}

function lastModifiedOf(headers: Headers): string | null {
  const raw = headers.get('last-modified');
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function parseContentRange(
  value: string | null,
): { start: number; end: number; total: number | null } | null {
  if (value === null) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim());
  if (match === null) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  if (total !== null && (!Number.isFinite(total) || total <= end)) return null;
  return { start, end, total };
}

function parseUnsatisfiedRangeTotal(value: string | null): number | null {
  if (value === null) return null;
  const match = /^bytes\s+\*\/(\d+)$/i.exec(value.trim());
  if (match === null) return null;
  const total = Number(match[1]);
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Strict structural + identity check of a parsed metadata object. */
function parseResumeMetadata(value: unknown, identity: ResumableDownloadIdentity): ResumeMetadata | null {
  if (!isPlainRecord(value)) return null;
  if (value['schemaVersion'] !== RESUME_SCHEMA_VERSION) return null;
  for (const key of ['version', 'assetName', 'url', 'expectedSha256', 'updatedAt'] as const) {
    if (typeof value[key] !== 'string' || (value[key] as string) === '') return null;
  }
  for (const key of ['etag', 'lastModified'] as const) {
    const field = value[key];
    if (field !== null && typeof field !== 'string') return null;
  }
  if (typeof value['expectedBytes'] !== 'number' || !Number.isFinite(value['expectedBytes'])
    || value['expectedBytes'] <= 0) return null;
  if (typeof value['downloadedBytes'] !== 'number' || !Number.isInteger(value['downloadedBytes'])
    || value['downloadedBytes'] <= 0) return null;
  if (value['version'] !== identity.version) return null;
  if (value['assetName'] !== identity.assetName) return null;
  if (value['url'] !== identity.url) return null;
  const expectedSha = identity.expectedSha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expectedSha)) return null;
  if ((value['expectedSha256'] as string).toLowerCase() !== expectedSha) return null;
  const identityBytes = normalizeExpectedBytes(identity.expectedBytes);
  if (identityBytes !== null && value['expectedBytes'] !== identityBytes) return null;
  if ((value['downloadedBytes'] as number) > (value['expectedBytes'] as number)) return null;
  // No usable validator = cannot prove the remote resource is still the same
  // bytes; refuse resume (a fresh download is the safe fallback).
  const etag = value['etag'] as string | null;
  const lastModified = value['lastModified'] as string | null;
  if (etag === null && lastModified === null) return null;
  if (etag !== null && /^W\//i.test(etag)) return null;
  return value as unknown as ResumeMetadata;
}

/**
 * D-383: parse a resume metadata file WITHOUT an identity to compare against
 * (boot discovery). Returns the typed metadata when its shape, bounds and
 * validator rules are valid; the caller must STILL re-validate it against the
 * `.part` file and the identity it reconstructs (`inspectResumeDownload`).
 */
export async function readStoredResumeMetadata(metaPath: string): Promise<ResumeMetadata | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  if (parsed['schemaVersion'] !== RESUME_SCHEMA_VERSION) return null;
  for (const key of ['version', 'assetName', 'url', 'expectedSha256', 'updatedAt'] as const) {
    if (typeof parsed[key] !== 'string' || (parsed[key] as string) === '') return null;
  }
  for (const key of ['etag', 'lastModified'] as const) {
    const field = parsed[key];
    if (field !== null && typeof field !== 'string') return null;
  }
  if (typeof parsed['expectedBytes'] !== 'number' || !Number.isFinite(parsed['expectedBytes'])
    || parsed['expectedBytes'] <= 0) return null;
  if (typeof parsed['downloadedBytes'] !== 'number' || !Number.isInteger(parsed['downloadedBytes'])
    || parsed['downloadedBytes'] <= 0
    || parsed['downloadedBytes'] > parsed['expectedBytes']) return null;
  if (!SHA256_HEX_RE.test(String(parsed['expectedSha256']).toLowerCase())) return null;
  const etag = parsed['etag'] as string | null;
  const lastModified = parsed['lastModified'] as string | null;
  if (etag === null && lastModified === null) return null;
  if (etag !== null && /^W\//i.test(etag)) return null;
  return parsed as unknown as ResumeMetadata;
}

/**
 * Validate the on-disk resume state for `targetPath`. Returns `null` on ANY
 * mismatch (missing metadata, malformed shape, identity mismatch, missing or
 * wrong-sized `.part`) — the caller must then start from zero, never append.
 */
export async function readValidResumeState(
  targetPath: string,
  identity: ResumableDownloadIdentity,
): Promise<ResumeValidation | null> {
  const partPath = resumablePartPath(targetPath);
  const metaPath = resumableMetaPath(targetPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    return null;
  }
  const meta = parseResumeMetadata(parsed, identity);
  if (meta === null) return null;
  let size: number;
  try {
    const info = await stat(partPath);
    if (!info.isFile()) return null;
    size = info.size;
  } catch {
    return null;
  }
  if (size <= 0 || size !== meta.downloadedBytes) return null;
  return { meta, partBytes: size };
}

export interface ResumeDiscovery {
  readonly downloadedBytes: number;
  readonly totalBytes: number | null;
}

/**
 * Read-only discovery for AppUpdateService: does a VALID partial download
 * exist for this identity? Never modifies anything, never touches the network.
 */
export async function inspectResumeDownload(
  targetPath: string,
  identity: ResumableDownloadIdentity,
): Promise<ResumeDiscovery | null> {
  const state = await readValidResumeState(targetPath, identity);
  if (state === null) return null;
  return {
    downloadedBytes: state.partBytes,
    totalBytes: normalizeExpectedBytes(identity.expectedBytes) ?? state.meta.expectedBytes,
  };
}

/**
 * Delete the partial file + metadata (cancel / invalid cache). Direct unlink
 * first; the recycle bin is only a fallback when a lock prevents unlink.
 */
export async function discardResumeDownload(
  targetPath: string,
  trashPartial?: (path: string) => Promise<void>,
): Promise<void> {
  const paths = [resumablePartPath(targetPath), resumableMetaPath(targetPath)];
  for (const path of paths) {
    try {
      await unlink(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') continue;
      if (trashPartial !== undefined) {
        try { await trashPartial(path); } catch { /* best effort */ }
      }
    }
  }
}

async function writeResumeMetadata(metaPath: string, meta: ResumeMetadata): Promise<void> {
  const tmp = `${metaPath}.${randomUUID()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  await rename(tmp, metaPath);
}

/** Stream-hash the first `length` bytes of `partPath` (never loads it whole). */
async function hashExistingPrefix(partPath: string, length: number): Promise<ReturnType<typeof createHash>> {
  const hash = createHash('sha256');
  const handle = await open(partPath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (position < length) {
      const want = Math.min(buffer.length, length - position);
      const read = await handle.read(buffer, 0, want, position);
      if (read.bytesRead <= 0) throw new Error('resume part shorter than declared');
      hash.update(buffer.subarray(0, read.bytesRead));
      position += read.bytesRead;
    }
    return hash;
  } finally {
    await handle.close();
  }
}

function fetchResponseFor(
  request: ResumableDownloadRequest,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  if (request.openResponse !== undefined) {
    return request.openResponse({
      url: request.url,
      headers,
      signal,
      urlPolicy: request.hostPolicy ?? allowAnyHttpUrl.allow,
      maxRedirects: MAX_HTTP_REDIRECTS,
    });
  }
  const redirectPolicy: RedirectPolicy = request.hostPolicy === undefined
    ? allowAnyHttpUrl
    : {
      allow: request.hostPolicy,
      ...(request.allowResolvedAddress === undefined
        ? {}
        : { allowResolvedAddress: request.allowResolvedAddress }),
    };
  return fetchFollowingRedirects(request.url, { signal, headers }, redirectPolicy);
}

/** Why a partial response was rejected. `null` = every check passed. */
function partialResponseProblem(
  response: Response,
  offset: number,
  expectedBytes: number | null,
  stored: ResumeMetadata,
): string | null {
  const range = parseContentRange(response.headers.get('content-range'));
  if (range === null) return '206 without a valid Content-Range';
  if (range.start !== offset) return `Content-Range start ${range.start} !== local offset ${offset}`;
  if (range.total === null) return 'Content-Range total is unknown (*)';
  if (range.end !== range.total - 1) return 'Content-Range does not extend to the last byte';
  if (expectedBytes !== null && range.total !== expectedBytes) {
    return `remote size ${range.total} !== expected ${expectedBytes}`;
  }
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (!Number.isFinite(declared) || declared !== range.end - range.start + 1) {
      return 'Content-Length does not match Content-Range';
    }
  }
  const responseEtag = strongEtagOf(response.headers);
  if (stored.etag !== null && responseEtag !== null && responseEtag !== stored.etag) {
    return 'ETag changed';
  }
  const responseLastModified = lastModifiedOf(response.headers);
  if (stored.etag === null && stored.lastModified !== null
    && responseLastModified !== null && responseLastModified !== stored.lastModified) {
    return 'Last-Modified changed';
  }
  return null;
}

/**
 * Resumable installer download (D-383). See the banner comment above for the
 * invariants. Resolves ONLY on: verified completion, user pause (partial kept),
 * or user cancel (partial discarded). Every failure throws after doing its best
 * to preserve a CONSISTENT partial (network interruption) or discard an
 * INVALID one (validation / checksum failure).
 */
export async function resumableDownloadToFile(
  request: ResumableDownloadRequest,
): Promise<ResumableDownloadOutcome> {
  const maxBytes = request.maxBytes ?? DEFAULT_MAX_BYTES;
  const idleTimeoutMs = request.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const nowIso = request.nowIso ?? (() => new Date().toISOString());
  const expectedSha = request.expectedSha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expectedSha)) throw new Error('resumable download requires a published sha256');
  const expectedBytes = normalizeExpectedBytes(request.expectedBytes);
  const partPath = resumablePartPath(request.targetPath);
  const metaPath = resumableMetaPath(request.targetPath);
  await mkdir(dirname(request.targetPath), { recursive: true });

  let freshRetriesLeft = 1;

  for (;;) {
    const validated = await readValidResumeState(request.targetPath, request);
    if (validated === null) {
      // Any stale / mismatched / unfinished metadata is NOT resumable.
      await discardResumeDownload(request.targetPath, request.trashPartial);
    }
    let offset = validated?.partBytes ?? 0;
    let stored: ResumeMetadata | null = validated?.meta ?? null;
    let etag = stored?.etag ?? null;
    let lastModified = stored?.lastModified ?? null;
    let hash: ReturnType<typeof createHash> | null = null;
    let total: number | null = expectedBytes;

    if (offset > 0) hash = await hashExistingPrefix(partPath, offset);

    let abortedBy: 'pause' | 'cancel' | null = null;
    const controller = new AbortController();
    const abortWith = (reason: 'pause' | 'cancel'): void => {
      if (abortedBy === null) abortedBy = reason;
      controller.abort();
    };
    const onPause = (): void => abortWith('pause');
    const onCancel = (): void => abortWith('cancel');
    if (request.pauseSignal?.aborted === true) abortWith('pause');
    else if (request.cancelSignal?.aborted === true) abortWith('cancel');
    request.pauseSignal?.addEventListener('abort', onPause, { once: true });
    request.cancelSignal?.addEventListener('abort', onCancel, { once: true });

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const armIdle = (): void => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
    };
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    let written = offset;
    let lastCheckpointBytes = offset;
    let lastCheckpointAt = Date.now();
    let response: Response | null = null;

    const currentMeta = (bytes: number): ResumeMetadata => ({
      schemaVersion: RESUME_SCHEMA_VERSION,
      version: request.version,
      assetName: request.assetName,
      url: request.url,
      expectedBytes: expectedBytes ?? total ?? bytes,
      expectedSha256: expectedSha,
      downloadedBytes: bytes,
      etag,
      lastModified,
      updatedAt: nowIso(),
    });

    const cleanupListeners = (): void => {
      if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
      request.pauseSignal?.removeEventListener('abort', onPause);
      request.cancelSignal?.removeEventListener('abort', onCancel);
    };

    try {
      if (abortedBy !== null) throw Object.assign(new Error('aborted'), { abortedBy });
      armIdle();
      const headers: Record<string, string> = { 'user-agent': 'YTVDLT-updater' };
      if (offset > 0) {
        headers['range'] = `bytes=${offset}-`;
        const validator = etag ?? lastModified;
        if (validator !== null) headers['if-range'] = validator;
      }
      response = await fetchResponseFor(request, headers, controller.signal);
      const status = response.status;

      let append = false;
      if (offset > 0) {
        if (status === 206) {
          const problem = partialResponseProblem(response, offset, expectedBytes, stored as ResumeMetadata);
          if (problem !== null) {
            await response.body?.cancel().catch(() => undefined);
            await discardResumeDownload(request.targetPath, request.trashPartial);
            if (freshRetriesLeft-- > 0) { cleanupListeners(); continue; }
            throw new Error(`断点续传响应校验失败：${problem}`);
          }
          const range = parseContentRange(response.headers.get('content-range'));
          total = range?.total ?? expectedBytes;
          etag = strongEtagOf(response.headers) ?? etag;
          lastModified = lastModifiedOf(response.headers) ?? lastModified;
          append = true;
        } else if (status === 200) {
          // Server ignored Range (or If-Range failed): NEVER append a full
          // body to the old bytes. Truncate to zero and restart from byte 0.
          offset = 0;
          written = 0;
          hash = createHash('sha256');
          etag = strongEtagOf(response.headers);
          lastModified = lastModifiedOf(response.headers);
        } else if (status === 416) {
          await response.body?.cancel().catch(() => undefined);
          const remoteTotal = parseUnsatisfiedRangeTotal(response.headers.get('content-range'));
          const completeLocally = (expectedBytes !== null && offset === expectedBytes)
            || (remoteTotal !== null && offset === remoteTotal && remoteTotal > 0
              && (expectedBytes === null || remoteTotal === expectedBytes));
          if (completeLocally) {
            const digest = (hash as ReturnType<typeof createHash>).digest('hex').toLowerCase();
            if (digest === expectedSha) {
              await rename(partPath, request.targetPath);
              await unlink(metaPath).catch(() => undefined);
              cleanupListeners();
              return {
                kind: 'completed',
                result: { path: request.targetPath, bytes: offset, sha256: digest },
              };
            }
            await discardResumeDownload(request.targetPath, request.trashPartial);
            if (freshRetriesLeft-- > 0) { cleanupListeners(); continue; }
            throw new Error('已有下载文件校验失败，请重新下载');
          }
          await discardResumeDownload(request.targetPath, request.trashPartial);
          if (freshRetriesLeft-- > 0) { cleanupListeners(); continue; }
          throw new Error(`HTTP 416 for ${request.url}`);
        } else {
          await response.body?.cancel().catch(() => undefined);
          throw new Error(`HTTP ${status} for ${request.url}`);
        }
      } else if (status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${status} for ${request.url}`);
      } else {
        etag = strongEtagOf(response.headers);
        lastModified = lastModifiedOf(response.headers);
      }

      if (response.body === null) throw new Error(`HTTP ${status} without a body`);
      const headerLength = Number(response.headers.get('content-length') ?? '');
      const headerTotal = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : null;
      if (!append) {
        if (headerTotal !== null) total = headerTotal;
        if (expectedBytes !== null && headerTotal !== null && headerTotal !== expectedBytes) {
          throw new Error(`size mismatch: expected ${expectedBytes}, server declares ${headerTotal}`);
        }
        if (total === null) total = expectedBytes;
      }
      // D-383 audit fix: the ceiling also applies to a 206 append (a tampered
      // or stale metadata must not let a resumed transfer exceed maxBytes).
      if (total !== null && total > maxBytes) throw new Error(`asset too large: ${total} bytes`);
      const progressTotal = expectedBytes ?? total;

      if (handle === null) {
        handle = await open(partPath, append ? 'r+' : 'w+');
        if (!append) {
          await handle.truncate(0);
        }
        hash = hash ?? createHash('sha256');
        written = append ? offset : 0;
        lastCheckpointBytes = written;
      }
      if (abortedBy !== null) throw Object.assign(new Error('aborted'), { abortedBy });

      const reader = response.body.getReader();
      for (;;) {
        if (abortedBy !== null) throw Object.assign(new Error('aborted'), { abortedBy });
        const chunk = await reader.read();
        if (abortedBy !== null) throw Object.assign(new Error('aborted'), { abortedBy });
        if (chunk.done) break;
        const value = chunk.value;
        if (value === undefined) continue;
        if (written + value.byteLength > maxBytes) throw new Error(`asset too large: >${maxBytes} bytes`);
        armIdle();
        const wrote = await handle.write(value, 0, value.byteLength, written);
        if (wrote.bytesWritten !== value.byteLength) throw new Error(`short write: ${wrote.bytesWritten}/${value.byteLength}`);
        (hash as ReturnType<typeof createHash>).update(value);
        written += wrote.bytesWritten;
        request.onProgress?.({ downloadedBytes: written, totalBytes: progressTotal });
        const sinceBytes = written - lastCheckpointBytes;
        const sinceMs = Date.now() - lastCheckpointAt;
        if (sinceBytes >= RESUME_CHECKPOINT_BYTES || sinceMs >= RESUME_CHECKPOINT_MS) {
          await handle.sync();
          await writeResumeMetadata(metaPath, currentMeta(written));
          lastCheckpointBytes = written;
          lastCheckpointAt = Date.now();
        }
      }
      await handle.sync();
      await handle.close();
      handle = null;
      cleanupListeners();
      if (abortedBy !== null) throw Object.assign(new Error('aborted'), { abortedBy });

      const declaredTotal = expectedBytes ?? total;
      if (declaredTotal !== null && written !== declaredTotal) {
        await discardResumeDownload(request.targetPath, request.trashPartial);
        throw new Error(`size mismatch: expected ${declaredTotal}, got ${written}`);
      }
      if (written === 0) throw new Error('empty download');
      const digest = (hash as ReturnType<typeof createHash>).digest('hex').toLowerCase();
      if (digest !== expectedSha) {
        await discardResumeDownload(request.targetPath, request.trashPartial);
        if (offset > 0 && freshRetriesLeft-- > 0) continue;
        throw new Error('SHA-256 不匹配');
      }
      await rename(partPath, request.targetPath);
      await unlink(metaPath).catch(() => undefined);
      return {
        kind: 'completed',
        result: { path: request.targetPath, bytes: written, sha256: digest },
      };
    } catch (error) {
      cleanupListeners();
      if (handle !== null) {
        try { await handle.sync(); } catch { /* best effort */ }
        await handle.close().catch(() => undefined);
        handle = null;
      }
      const abortError = error as { abortedBy?: 'pause' | 'cancel' } | null;
      const reason = abortedBy ?? abortError?.abortedBy ?? null;
      if (reason === 'pause') {
        // Keep the partial bytes; only persist metadata when the file has
        // content. A pause before any byte arrived leaves nothing to resume.
        if (written > 0) await writeResumeMetadata(metaPath, currentMeta(written)).catch(() => undefined);
        else await discardResumeDownload(request.targetPath, request.trashPartial);
        return { kind: 'paused', downloadedBytes: written, totalBytes: expectedBytes ?? total };
      }
      if (reason === 'cancel') {
        await discardResumeDownload(request.targetPath, request.trashPartial);
        return { kind: 'canceled' };
      }
      // D-386: keep a consistent partial; discard a 0-byte one symmetrically to pause.
      if (written > 0) {
        const stillThere = await stat(partPath).then((info) => info.isFile() && info.size === written).catch(() => false);
        if (stillThere) await writeResumeMetadata(metaPath, currentMeta(written)).catch(() => undefined);
      } else await discardResumeDownload(request.targetPath, request.trashPartial);
      throw error;
    }
  }
}
