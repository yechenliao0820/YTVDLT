/**
 * D-383 T3 · resumable installer download over HTTP Range — local fixtures only.
 *
 * Every case asserts the BYTES ON DISK (size + SHA-256), never just a return
 * value: the whole point of this feature is that a resumed file is the same
 * file as a fresh one.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  resumableDownloadToFile, resumablePartPath, resumableMetaPath, readValidResumeState,
  inspectResumeDownload, discardResumeDownload,
  type ResumableDownloadRequest, type ResumeMetadata, type DownloadResponseContext,
} from '../../apps/desktop/src/main/adapters/http-download.js';

const BODY = Buffer.from(Array.from({ length: 64 * 1024 }, (_, i) => (i * 31 + 7) % 251));
const SHA = createHash('sha256').update(BODY).digest('hex');
const VERSION = '0.4.0';
const ASSET = 'YTVDLT.Setup.0.4.0.exe';

interface ServedRequest {
  url: string;
  range: string | null;
  ifRange: string | null;
}

type RangeMode =
  | 'normal'            // honour Range correctly (206)
  | 'ignore'            // always 200 full body
  | 'bad-start'         // 206 but Content-Range starts at offset+1
  | 'bad-total'         // 206 but total claims a different size
  | 'bad-length'        // 206 Content-Length mismatching the range
  | 'always-416'        // 416 for any Range request
  | 'complete-416';     // 416 with bytes */total

interface FixtureOptions {
  body?: Buffer;
  etag?: string | null;
  lastModified?: string | null;
  rangeMode?: RangeMode;
  /** Misbehave on the FIRST Range request only, then serve normal 200 to the retry. */
  rangeFailOnce?: boolean;
  delayMs?: number;
}

interface Fixture {
  url: string;
  requests: ServedRequest[];
  setOptions(next: Partial<FixtureOptions>): void;
  close(): Promise<void>;
}

async function startFixture(initial: FixtureOptions = {}): Promise<Fixture> {
  let opts: FixtureOptions = { body: BODY, etag: '"v1"', lastModified: 'Wed, 01 Jan 2025 00:00:00 GMT', ...initial };
  const requests: ServedRequest[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const body = opts.body ?? BODY;
    const rangeHeader = req.headers['range'];
    const range = typeof rangeHeader === 'string' ? rangeHeader : null;
    requests.push({
      url: req.url ?? '',
      range,
      ifRange: typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : null,
    });
    const baseHeaders: Record<string, string> = { 'content-type': 'application/octet-stream' };
    if (opts.etag !== null && opts.etag !== undefined) baseHeaders['etag'] = opts.etag;
    if (opts.lastModified !== null && opts.lastModified !== undefined) baseHeaders['last-modified'] = opts.lastModified;

    const mode = opts.rangeMode ?? 'normal';
    if (range !== null && opts.rangeFailOnce === true) {
      opts = { ...opts, rangeFailOnce: false, rangeMode: 'ignore' };
    }
    if (range !== null && (mode === 'always-416' || (mode === 'complete-416' && !range.includes('bytes=0-')))) {
      res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${body.length}`, 'content-length': '0' });
      res.end();
      return;
    }
    if (range !== null && mode !== 'ignore') {
      const match = /^bytes=(\d+)-$/.exec(range);
      const start = match === null ? 0 : Number(match[1]);
      if (start >= body.length) {
        res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${body.length}`, 'content-length': '0' });
        res.end();
        return;
      }
      let slice = body.subarray(start);
      let declaredStart = start;
      let declaredTotal = body.length;
      if (mode === 'bad-start') declaredStart = start + 1;
      if (mode === 'bad-total') declaredTotal = body.length + 10;
      const end = body.length - 1;
      const headers: Record<string, string> = {
        ...baseHeaders,
        'content-range': `bytes ${declaredStart}-${end}/${declaredTotal}`,
        'content-length': mode === 'bad-length' ? String(slice.length + 5) : String(slice.length),
        'accept-ranges': 'bytes',
      };
      res.writeHead(206, headers);
      sendBody(res, slice, opts.delayMs ?? 0);
      return;
    }
    res.writeHead(200, { ...baseHeaders, 'content-length': String(body.length), 'accept-ranges': 'bytes' });
    sendBody(res, body, opts.delayMs ?? 0);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/asset/${ASSET}`,
    requests,
    setOptions(next) { opts = { ...opts, ...next }; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function sendBody(res: ServerResponse, body: Buffer, delayMs: number): void {
  if (delayMs <= 0) {
    res.end(body);
    return;
  }
  let offset = 0;
  const step = Math.max(1024, Math.ceil(body.length / 8));
  const timer = setInterval(() => {
    if (res.destroyed) { clearInterval(timer); return; }
    const next = body.subarray(offset, Math.min(offset + step, body.length));
    res.write(next);
    offset += next.length;
    if (offset >= body.length) {
      clearInterval(timer);
      res.end();
    }
  }, Math.max(1, delayMs));
}

const dirs: string[] = [];
function workDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-http-resume-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir); } catch { /* ignore */ }
  }
});
function baseRequest(url: string, dir: string, overrides: Partial<ResumableDownloadRequest> = {}): ResumableDownloadRequest {
  return {
    url, targetPath: join(dir, `${ASSET}.stable.download`),
    version: VERSION, assetName: ASSET,
    expectedBytes: BODY.length, expectedSha256: SHA,
    nowIso: () => '2026-12-31T00:00:00.000Z',
    idleTimeoutMs: 10_000,
    ...overrides,
  };
}

function shaOf(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Pre-seed a paused partial of `bytes` bytes exactly as a pause would. */
function seedPartial(req: ResumableDownloadRequest, bytes: number, overrides: Partial<ResumeMetadata> = {}): void {
  mkdirSync(join(req.targetPath, '..'), { recursive: true });
  writeFileSync(resumablePartPath(req.targetPath), BODY.subarray(0, bytes));
  const meta: ResumeMetadata = {
    schemaVersion: 1, version: req.version, assetName: req.assetName, url: req.url,
    expectedBytes: req.expectedBytes as number, expectedSha256: req.expectedSha256,
    downloadedBytes: bytes, etag: '"v1"', lastModified: 'Wed, 01 Jan 2025 00:00:00 GMT',
    updatedAt: '2026-12-31T00:00:00.000Z', ...overrides,
  };
  writeFileSync(resumableMetaPath(req.targetPath), JSON.stringify(meta));
}

describe('D-383 T3 · fresh download and cancel', () => {
  it('downloads from byte 0, verifies size + SHA-256, and leaves no partial/meta behind', async () => {
    const fixture = await startFixture();
    try {
      const req = baseRequest(fixture.url, workDir());
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      if (outcome.kind !== 'completed') return;
      expect(outcome.result.bytes).toBe(BODY.length);
      expect(outcome.result.sha256).toBe(SHA);
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
      expect(existsSync(resumablePartPath(req.targetPath))).toBe(false);
      expect(existsSync(resumableMetaPath(req.targetPath))).toBe(false);
      expect(fixture.requests[0]?.range).toBeNull();
    } finally { await fixture.close(); }
  });

  it('cancel removes the partial file and metadata and answers canceled', async () => {
    const fixture = await startFixture({ delayMs: 20 });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      const cancel = new AbortController();
      const pending = resumableDownloadToFile({
        ...req,
        cancelSignal: cancel.signal,
        onProgress: (p) => { if (p.downloadedBytes > 0) cancel.abort(); },
      });
      const outcome = await pending;
      expect(outcome.kind).toBe('canceled');
      expect(existsSync(req.targetPath)).toBe(false);
      expect(existsSync(resumablePartPath(req.targetPath))).toBe(false);
      expect(existsSync(resumableMetaPath(req.targetPath))).toBe(false);
    } finally { await fixture.close(); }
  });
});

describe('D-383 T3 · pause / resume with HTTP Range', () => {
  it('pause keeps partial + metadata; resume sends Range + If-Range and completes the exact bytes', async () => {
    const fixture = await startFixture({ delayMs: 15 });
    try {
      const dir = workDir();
      const pause = new AbortController();
      const first = await resumableDownloadToFile({
        ...baseRequest(fixture.url, dir),
        pauseSignal: pause.signal,
        onProgress: (p) => { if (p.downloadedBytes >= 8 * 1024) pause.abort(); },
      });
      expect(first.kind).toBe('paused');
      if (first.kind !== 'paused') return;
      expect(first.downloadedBytes).toBeGreaterThan(0);
      expect(first.downloadedBytes).toBeLessThan(BODY.length);
      const req = baseRequest(fixture.url, dir);
      expect(existsSync(req.targetPath)).toBe(false);
      expect(statSync(resumablePartPath(req.targetPath)).size).toBe(first.downloadedBytes);
      const meta = JSON.parse(readFileSync(resumableMetaPath(req.targetPath), 'utf8')) as ResumeMetadata;
      expect(meta.downloadedBytes).toBe(first.downloadedBytes);
      expect(meta.expectedSha256).toBe(SHA);
      expect(meta.etag).toBe('"v1"');
      // The CDN redirect URL must never appear: only the original asset URL is stored.
      expect(meta.url).toBe(fixture.url);

      fixture.setOptions({ rangeMode: 'normal', delayMs: 0 });
      const second = await resumableDownloadToFile(baseRequest(fixture.url, dir));
      expect(second.kind).toBe('completed');
      const ranged = fixture.requests.find((r) => r.range !== null);
      expect(ranged?.range).toBe(`bytes=${first.downloadedBytes}-`);
      expect(ranged?.ifRange).toBe('"v1"');
      expect(shaOf(req.targetPath)).toBe(SHA);
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
      expect(existsSync(resumableMetaPath(req.targetPath))).toBe(false);
    } finally { await fixture.close(); }
  });

  it('206 with a wrong Content-Range start is never appended: falls back to a fresh download', async () => {
    const fixture = await startFixture({ rangeMode: 'bad-start', rangeFailOnce: true });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 20 * 1024);
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
      expect(fixture.requests.some((r) => r.range !== null)).toBe(true);
      expect(fixture.requests.some((r) => r.range === null)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('206 with a mismatching total length is rejected and the full file is re-downloaded', async () => {
    const fixture = await startFixture({ rangeMode: 'bad-total', rangeFailOnce: true });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 20 * 1024);
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('206 with a mismatching Content-Length is rejected and never appended', async () => {
    const fixture = await startFixture({ rangeMode: 'bad-length', rangeFailOnce: true });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 20 * 1024);
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('200 OK for a Range request NEVER appends: the partial is truncated and rewritten from byte 0', async () => {
    const fixture = await startFixture();
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 30 * 1024, { etag: '"old"', lastModified: null });
      fixture.setOptions({ rangeMode: 'ignore', etag: '"v1"' });
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      const bytes = readFileSync(req.targetPath);
      expect(bytes.length).toBe(BODY.length);
      expect(bytes.equals(BODY)).toBe(true);
      // The server saw the Range once, then answered 200; no byte of the old
      // partial survived in the output.
      expect(fixture.requests[0]?.range).toBe('bytes=30720-');
    } finally { await fixture.close(); }
  });

  it('a strong ETag change on the 206 response rejects the append', async () => {
    const fixture = await startFixture({ etag: '"v2"', rangeMode: 'normal', rangeFailOnce: true });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 16 * 1024, { etag: '"v1"', lastModified: null });
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('Last-Modified mismatch (no ETag) rejects the append', async () => {
    const fixture = await startFixture({ etag: null, lastModified: 'Thu, 02 Jan 2025 00:00:00 GMT', rangeFailOnce: true });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 16 * 1024, { etag: null, lastModified: 'Wed, 01 Jan 2025 00:00:00 GMT' });
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
      // Without a strong ETag the request used Last-Modified as If-Range.
      expect(fixture.requests[0]?.ifRange).toBe('Wed, 01 Jan 2025 00:00:00 GMT');
    } finally { await fixture.close(); }
  });
});

describe('D-383 T3 · byte ceiling also guards a resumed append', () => {
  it('rejects a 206 append whose total exceeds maxBytes and keeps the partial table intact', async () => {
    const fixture = await startFixture();
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 16 * 1024);
      await expect(resumableDownloadToFile({ ...req, maxBytes: 32 * 1024 })).rejects.toThrow(/asset too large/);
      expect(existsSync(req.targetPath)).toBe(false);
      // The partial was not appended to: still exactly the pre-resume size.
      expect(statSync(resumablePartPath(req.targetPath)).size).toBe(16 * 1024);
    } finally { await fixture.close(); }
  });
});

describe('D-383 T3 · 416 Range Not Satisfiable', () => {
  it('416 when the local partial is already complete verifies it and completes without re-downloading', async () => {
    const fixture = await startFixture({ rangeMode: 'always-416' });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, BODY.length);
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      if (outcome.kind !== 'completed') return;
      expect(outcome.result.sha256).toBe(SHA);
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
      expect(fixture.requests).toHaveLength(1);
      expect(fixture.requests[0]?.range).toBe(`bytes=${BODY.length}-`);
    } finally { await fixture.close(); }
  });

  it('416 on an incomplete partial discards it and re-downloads from zero (once)', async () => {
    const fixture = await startFixture({ rangeMode: 'always-416', rangeFailOnce: true });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 10 * 1024);
      const seen: Array<string | null> = [];
      const outcome = await resumableDownloadToFile(req);
      for (const r of fixture.requests) seen.push(r.range);
      expect(outcome.kind).toBe('completed');
      expect(seen[0]).toBe('bytes=10240-');
      expect(seen[1]).toBeNull();
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('a 416 on the resumed Range triggers exactly ONE fresh attempt (no loop)', async () => {
    const fixture = await startFixture({ rangeMode: 'always-416' });
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 10 * 1024);
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      // 1st request carried Range and got 416; 2nd had no Range → served 200.
      expect(fixture.requests.map((r) => r.range)).toEqual(['bytes=10240-', null]);
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });
});

describe('D-383 T3 · metadata validation and integrity', () => {
  it('corrupt metadata JSON is refused and a fresh download runs', async () => {
    const fixture = await startFixture();
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 16 * 1024);
      writeFileSync(resumableMetaPath(req.targetPath), '{not json');
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      expect(fixture.requests[0]?.range).toBeNull();
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('.part size differing from metadata is refused (never resumed)', async () => {
    const fixture = await startFixture();
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 16 * 1024);
      // The file grew after the metadata snapshot (crash between checkpoints).
      writeFileSync(resumablePartPath(req.targetPath), BODY.subarray(0, 20 * 1024));
      expect(await inspectResumeDownload(req.targetPath, req)).toBeNull();
      expect(await readValidResumeState(req.targetPath, req)).toBeNull();
      const outcome = await resumableDownloadToFile(req);
      expect(outcome.kind).toBe('completed');
      expect(fixture.requests[0]?.range).toBeNull();
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('metadata bound to another version / asset / sha / url is not reused', async () => {
    const fixture = await startFixture();
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir);
      seedPartial(req, 16 * 1024, { version: '0.3.9' });
      expect(await inspectResumeDownload(req.targetPath, req)).toBeNull();
      const meta = JSON.parse(readFileSync(resumableMetaPath(req.targetPath), 'utf8')) as ResumeMetadata;
      writeFileSync(resumableMetaPath(req.targetPath), JSON.stringify({ ...meta, version: VERSION, expectedSha256: 'a'.repeat(64) }));
      expect(await inspectResumeDownload(req.targetPath, req)).toBeNull();
      writeFileSync(resumableMetaPath(req.targetPath), JSON.stringify({ ...meta, version: VERSION, url: 'https://github.com/other/asset' }));
      expect(await inspectResumeDownload(req.targetPath, req)).toBeNull();
    } finally { await fixture.close(); }
  });

  it('a wrong published SHA-256 fails and discards the invalid partial', async () => {
    const fixture = await startFixture();
    try {
      const dir = workDir();
      const req = baseRequest(fixture.url, dir, { expectedSha256: 'b'.repeat(64) });
      await expect(resumableDownloadToFile(req)).rejects.toThrow(/SHA-256/);
      expect(existsSync(req.targetPath)).toBe(false);
      expect(existsSync(resumablePartPath(req.targetPath))).toBe(false);
      expect(existsSync(resumableMetaPath(req.targetPath))).toBe(false);
    } finally { await fixture.close(); }
  });

  it('a network interruption keeps a resumable partial; the next call resumes from it', async () => {
    const fixture = await startFixture();
    try {
      const dir = workDir();
      let failStream: (() => void) | null = null;
      let interrupted = false;
      // D-386: cut the body stream only AFTER the first 16 KiB is on disk.
      // Destroying a socket at ~16 KiB raced with the kernel/TCP RST buffer
      // and produced written=0 on Windows; openResponse makes it deterministic.
      const openResponse = async (_ctx: DownloadResponseContext): Promise<Response> => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(BODY.subarray(0, 16 * 1024));
            failStream = () => controller.error(new Error('ECONNRESET'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'content-length': String(BODY.length),
            'etag': '"v1"',
            'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
          },
        });
      };
      const req = baseRequest(fixture.url, dir, {
        openResponse,
        onProgress: (progress) => {
          if (!interrupted && progress.downloadedBytes >= 16 * 1024) {
            interrupted = true;
            failStream?.();
          }
        },
      });
      await expect(resumableDownloadToFile(req)).rejects.toThrow();
      const partBytes = statSync(resumablePartPath(req.targetPath)).size;
      expect(partBytes).toBe(16 * 1024);
      expect(partBytes).toBeLessThan(BODY.length);
      const discovered = await inspectResumeDownload(req.targetPath, req);
      expect(discovered?.downloadedBytes).toBe(partBytes);
      const outcome = await resumableDownloadToFile({ ...req, openResponse: undefined });
      expect(outcome.kind).toBe('completed');
      expect(fixture.requests.at(-1)?.range).toBe(`bytes=${partBytes}-`);
      expect(readFileSync(req.targetPath).equals(BODY)).toBe(true);
    } finally { await fixture.close(); }
  });

  it('D-386: a network interruption before any byte arrives leaves no 0-byte .part', async () => {
    const dir = workDir();
    const openResponse = async (): Promise<Response> => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.error(new Error('ECONNRESET')); },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(BODY.length), 'etag': '"v1"' },
      });
    };
    const req = baseRequest(`http://127.0.0.1:1/asset/${ASSET}`, dir, { openResponse });
    await expect(resumableDownloadToFile(req)).rejects.toThrow();
    expect(existsSync(resumablePartPath(req.targetPath))).toBe(false);
    expect(existsSync(resumableMetaPath(req.targetPath))).toBe(false);
  });

  it('discardResumeDownload removes both files (and tolerates already-missing ones)', async () => {
    const dir = workDir();
    const req = baseRequest('http://127.0.0.1:1/x', dir);
    seedPartial(req, 1024);
    await discardResumeDownload(req.targetPath);
    expect(existsSync(resumablePartPath(req.targetPath))).toBe(false);
    expect(existsSync(resumableMetaPath(req.targetPath))).toBe(false);
    await expect(discardResumeDownload(req.targetPath)).resolves.toBeUndefined();
  });
});

describe('D-383 T3 · redirect policy regression', () => {
  it('a redirect to a host the policy rejects is blocked and writes nothing', async () => {
    const origin = await startFixture();
    const other = createServer((_req, res) => {
      res.writeHead(200, { 'content-length': String(BODY.length) });
      res.end(BODY);
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const otherAddr = other.address();
    const otherPort = typeof otherAddr === 'object' && otherAddr !== null ? otherAddr.port : 0;
    const redirector = createServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${otherPort}/asset/${ASSET}` });
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, '127.0.0.1', resolve));
    const redirAddr = redirector.address();
    const redirPort = typeof redirAddr === 'object' && redirAddr !== null ? redirAddr.port : 0;
    try {
      const dir = workDir();
      const req = baseRequest(`http://127.0.0.1:${redirPort}/asset/${ASSET}`, dir, {
        hostPolicy: (url) => url.startsWith(`http://127.0.0.1:${redirPort}/`),
      });
      await expect(resumableDownloadToFile(req)).rejects.toThrow(/blocked outbound URL/);
      expect(existsSync(req.targetPath)).toBe(false);
      expect(existsSync(resumablePartPath(req.targetPath))).toBe(false);
    } finally {
      await origin.close();
      await new Promise<void>((resolve) => other.close(() => resolve()));
      await new Promise<void>((resolve) => redirector.close(() => resolve()));
    }
  });
});
