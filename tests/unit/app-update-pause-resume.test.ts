/**
 * D-383 T4 · 软件本体更新安装包：暂停 / HTTP Range 续传 / 重启恢复 / 校验门禁。
 *
 * A real local HTTP server (Range + ETag support) sits behind the response
 * transport seam; the service runs its production resumable pipeline against
 * real files in a temp updates directory. Only the network hop is redirected
 * to 127.0.0.1 — the identity (version / asset name / size / published SHA /
 * original asset URL) stays exactly what GitHub would serve.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Logger } from '@ytvdlt/core';
import type { IConfigStore } from '@ytvdlt/core';
import type { CorePorts, HttpPort } from '@ytvdlt/shared';
import {
  createAppUpdateService, type AppUpdateServiceDeps,
} from '../../apps/desktop/src/main/app-update-service.js';
import {
  resumableDownloadToFile, resumableMetaPath, resumablePartPath,
  type DownloadResponseContext,
} from '../../apps/desktop/src/main/adapters/http-download.js';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';

const REPO = { owner: 'yechenliao0820', repo: 'YTVDLT' };
const INSTALLER = Buffer.from([
  0x4d, 0x5a, 0x90, 0x00,
  ...Array.from({ length: 64 * 1024 - 4 }, (_, i) => (i * 17 + 3) % 253),
]);
const SHA = createHash('sha256').update(INSTALLER).digest('hex');
const ASSET = 'YTVDLT.Setup.0.2.1.exe';
const ASSET_URL = `https://github.com/yechenliao0820/YTVDLT/releases/download/v0.2.1/${ASSET}`;

interface Fixture {
  url: string;
  ranges: Array<{ range: string | null; ifRange: string | null }>;
  bodyRequests: number;
  close(): Promise<void>;
}

async function startFixture(options: { delayMs?: number; body?: Buffer; dropFirst?: boolean } = {}): Promise<Fixture> {
  const ranges: Array<{ range: string | null; ifRange: string | null }> = [];
  let bodyRequests = 0;
  let dropNext = options.dropFirst === true;
  const body = options.body ?? INSTALLER;
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const rangeHeader = req.headers['range'];
    const range = typeof rangeHeader === 'string' ? rangeHeader : null;
    ranges.push({
      range,
      ifRange: typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : null,
    });
    bodyRequests += 1;
    const baseHeaders = {
      'content-type': 'application/octet-stream',
      'etag': '"asset-v1"',
      'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
    };
    let payload: Buffer;
    let status = 200;
    const headers: Record<string, string> = { ...baseHeaders };
    if (range !== null) {
      const match = /^bytes=(\d+)-$/.exec(range);
      const start = match === null ? 0 : Number(match[1]);
      if (start >= body.length) {
        res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${body.length}`, 'content-length': '0' });
        res.end();
        return;
      }
      status = 206;
      payload = body.subarray(start);
      headers['content-range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
    } else {
      payload = body;
    }
    headers['content-length'] = String(payload.length);
    res.writeHead(status, headers);
    const delay = options.delayMs ?? 0;
    if (delay <= 0) {
      if (dropNext) {
        dropNext = false;
        res.write(payload.subarray(0, 8 * 1024), () => {
          setTimeout(() => { res.socket?.destroy(); }, 30);
        });
        return;
      }
      res.end(payload);
      return;
    }
    const step = Math.max(1024, Math.ceil(payload.length / 8));
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) { clearInterval(timer); return; }
      const chunk = payload.subarray(offset, Math.min(offset + step, payload.length));
      res.write(chunk);
      offset += chunk.length;
      if (offset >= payload.length) { clearInterval(timer); res.end(); }
    }, delay);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/asset/${ASSET}`,
    ranges,
    get bodyRequests() { return bodyRequests; },
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

function releaseJson(over: { version?: string; digest?: string; size?: number; name?: string } = {}): string {
  const version = over.version ?? '0.2.1';
  const name = over.name ?? ASSET;
  return JSON.stringify({
    tag_name: `v${version}`,
    name: `YTVDLT ${version}`,
    body: 'notes',
    html_url: `https://github.com/yechenliao0820/YTVDLT/releases/tag/v${version}`,
    published_at: '2026-12-31T10:00:00Z',
    draft: false,
    prerelease: false,
    assets: [{
      name,
      browser_download_url: `https://github.com/yechenliao0820/YTVDLT/releases/download/v${version}/${name}`,
      size: over.size ?? INSTALLER.length,
      digest: over.digest ?? `sha256:${SHA}`,
    }],
  });
}

const dirs: string[] = [];
function updatesDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-update-pause-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  const { rmSync } = await import('node:fs');
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

interface Harness {
  service: ReturnType<typeof createAppUpdateService>;
  dir: string;
  fixture: Fixture;
}

/** Only the network hop is redirected; the public GitHub URL drives identity. */
function localTransportOf(fixture: Fixture) {
  return async (ctx: DownloadResponseContext): Promise<Response> =>
    fetch(fixture.url, { headers: ctx.headers, signal: ctx.signal });
}

function makeService(dir: string, fixture: Fixture, release: string | (() => string) = releaseJson(), extra: Partial<AppUpdateServiceDeps> = {}) {
  const base = createInMemoryPorts();
  const http: HttpPort = {
    getText: async () => (typeof release === 'function' ? release() : release),
    getBytes: async () => new Uint8Array(),
  };
  const ports: CorePorts = { ...base.ports, http };
  const logger = new Logger({ ports, appVersion: '0.1.10' });
  const values = new Map<string, unknown>();
  const config = {
    get: (domain: string, key: string) => values.get(`${domain}.${key}`),
    setDomain: async (domain: string, patch: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(patch)) values.set(`${domain}.${key}`, value);
    },
  } as unknown as IConfigStore;
  const deps: AppUpdateServiceDeps = {
    ports, logger, config, currentVersion: '0.1.10', source: REPO, updatesDir: dir,
    openExternal: async () => undefined,
    quit: () => undefined,
    resumeDownloader: (request) => resumableDownloadToFile({
      ...request, openResponse: localTransportOf(fixture), hostPolicy: undefined, allowResolvedAddress: undefined,
    }),
    ...extra,
  };
  return { service: createAppUpdateService(deps), dir, fixture };
}

async function harness(options: { delayMs?: number; release?: string; digest?: string; size?: number; name?: string } = {}): Promise<Harness> {
  const fixture = await startFixture({ delayMs: options.delayMs ?? 12 });
  const dir = updatesDir();
  const release = options.release ?? releaseJson({
    ...(options.digest === undefined ? {} : { digest: options.digest }),
    ...(options.size === undefined ? {} : { size: options.size }),
    ...(options.name === undefined ? {} : { name: options.name }),
  });
  return { ...makeService(dir, fixture, release), fixture };
}

/** The stable staging base (`<asset>.<key>.download`) for a paused partial. */
function stagedBaseIn(dir: string): string {
  const part = readdirSync(dir).find((name) => name.endsWith('.download.part'));
  if (part === undefined) throw new Error('no paused .part file found');
  return part.slice(0, -'.part'.length);
}

function shaOfFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe('D-383 T4 · installer pause / resume', () => {
  it('pauses mid-download, keeps the partial, resumes from the saved offset and finishes verified', async () => {
    const h = await harness();
    try {
      await h.service.check({ manual: true });
      const downloading = h.service.perform('download');
      // Wait for real progress, then pause.
      for (let i = 0; i < 200 && h.service.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const paused = await h.service.perform('pause-download');
      const afterPause = await downloading;
      expect(paused.ok).toBe(true);
      expect(paused.action).toBe('pause-download');
      expect(afterPause.state.phase).toBe('paused');
      const saved = afterPause.state.downloadedBytes;
      expect(saved).toBeGreaterThan(0);
      expect(saved).toBeLessThan(INSTALLER.length);

      // Partial + metadata exist; the canonical installer does NOT.
      const staged = join(h.dir, stagedBaseIn(h.dir));
      expect(statSync(resumablePartPath(staged)).size).toBe(saved);
      expect(existsSync(resumableMetaPath(staged))).toBe(true);
      expect(existsSync(join(h.dir, ASSET))).toBe(false);
      // An incomplete download can never enter install().
      const early = await h.service.install();
      expect(early.ok).toBe(false);
      expect(early.message).toContain('尚未就绪');

      // Resume: must send Range from the saved offset and finish.
      h.fixture.ranges.length = 0;
      const resumed = await h.service.perform('resume-download');
      expect(resumed.ok).toBe(true);
      expect(resumed.state.phase).toBe('ready');
      const first = h.fixture.ranges[0];
      expect(first?.range).toBe(`bytes=${saved}-`);
      expect(first?.ifRange).toBe('"asset-v1"');
      // Final canonical installer: exact bytes, verified hash + PE header.
      const installer = join(h.dir, ASSET);
      expect(existsSync(installer)).toBe(true);
      expect(shaOfFile(installer)).toBe(SHA);
      expect(readFileSync(installer).equals(INSTALLER)).toBe(true);
      // Resume metadata and partial are cleaned up after completion.
      expect(existsSync(resumablePartPath(staged))).toBe(false);
      expect(existsSync(resumableMetaPath(staged))).toBe(false);
      expect(h.service.state().phase).toBe('ready');
      expect(h.service.state().downloadedBytes).toBe(INSTALLER.length);
    } finally { await h.fixture.close(); }
  });

  it('a restarted app discovers the valid partial as paused and never auto-resumes the network', async () => {
    const fixture = await startFixture({ delayMs: 12 });
    const dir = updatesDir();
    try {
      const first = makeService(dir, fixture).service;
      await first.check({ manual: true });
      const running = first.perform('download');
      for (let i = 0; i < 200 && first.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const paused = await first.perform('pause-download');
      await running;
      expect(paused.state.phase).toBe('paused');
      const saved = paused.state.downloadedBytes;

      // "Next launch": a brand-new service instance over the same directory.
      const requestsBefore = fixture.bodyRequests;
      const second = makeService(dir, fixture).service;
      const checked = await second.check({ manual: true });
      expect(checked.phase).toBe('paused');
      expect(checked.downloadedBytes).toBe(saved);
      expect(checked.totalBytes).toBe(INSTALLER.length);
      // No network body request was made by the discovery itself.
      expect(fixture.bodyRequests).toBe(requestsBefore);

      fixture.ranges.length = 0;
      const resumed = await second.perform('resume-download');
      expect(resumed.ok).toBe(true);
      expect(resumed.state.phase).toBe('ready');
      expect(fixture.ranges[0]?.range).toBe(`bytes=${saved}-`);
      expect(shaOfFile(join(dir, ASSET))).toBe(SHA);
    } finally { await fixture.close(); }
  });

  it('a new version never reuses the old partial and downloads fresh', async () => {
    const fixture = await startFixture({ delayMs: 12 });
    const dir = updatesDir();
    try {
      const first = makeService(dir, fixture).service;
      await first.check({ manual: true });
      const running = first.perform('download');
      for (let i = 0; i < 200 && first.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await first.perform('pause-download');
      await running;

      // A newer release with a different size + digest.
      const v2Body = Buffer.from([...INSTALLER, 1, 2, 3, 4]);
      const v2Sha = createHash('sha256').update(v2Body).digest('hex');
      const v2Fixture = await startFixture({ body: v2Body });
      try {
        const release2 = JSON.stringify({
          tag_name: 'v0.2.2', name: 'YTVDLT 0.2.2', body: 'notes',
          html_url: 'https://github.com/yechenliao0820/YTVDLT/releases/tag/v0.2.2',
          published_at: '2027-01-01T10:00:00Z', draft: false, prerelease: false,
          assets: [{
            name: ASSET.replace('0.2.1', '0.2.2'),
            browser_download_url: `https://github.com/yechenliao0820/YTVDLT/releases/download/v0.2.2/${ASSET.replace('0.2.1', '0.2.2')}`,
            size: v2Body.length,
            digest: `sha256:${v2Sha}`,
          }],
        });
        const second = makeService(dir, v2Fixture, release2).service;
        const checked = await second.check({ manual: true });
        expect(checked.phase).toBe('available');
        expect(checked.downloadedBytes).toBe(0);
        const done = await second.download();
        expect(done.phase).toBe('ready');
        // Fresh download: no Range header was sent for the new version.
        expect(v2Fixture.ranges.every((r) => r.range === null)).toBe(true);
        expect(shaOfFile(join(dir, ASSET.replace('0.2.1', '0.2.2')))).toBe(v2Sha);
      } finally { await v2Fixture.close(); }
    } finally { await fixture.close(); }
  });

  it('boot discovery finds a valid paused partial WITHOUT any network and keeps it through a failed check', async () => {
    const fixture = await startFixture({ delayMs: 12 });
    const dir = updatesDir();
    try {
      const first = makeService(dir, fixture).service;
      await first.check({ manual: true });
      const running = first.perform('download');
      for (let i = 0; i < 200 && first.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await first.perform('pause-download');
      await running;
      const saved = first.state().downloadedBytes;
      expect(saved).toBeGreaterThan(0);

      const requestsBefore = fixture.bodyRequests;
      // A new launch that never reaches check() (6 h auto-check throttle) still
      // exposes the paused download; no network request happens.
      const second = makeService(dir, fixture).service;
      await second.discoverPaused();
      const discovered = second.state();
      expect(discovered.phase).toBe('paused');
      expect(discovered.downloadedBytes).toBe(saved);
      expect(discovered.totalBytes).toBe(INSTALLER.length);
      expect(discovered.latest?.version).toBe('0.2.1');
      expect(fixture.bodyRequests).toBe(requestsBefore);

      // A manual check while paused refreshes the real release (notes) and
      // stays paused on the same valid partial.
      const checked = await second.check({ manual: true });
      expect(checked.phase).toBe('paused');
      expect(checked.downloadedBytes).toBe(saved);
      expect(checked.latest?.notes).toBe('notes');

      // A FAILED check must never erase the paused state (offline etc.).
      const third = makeService(dir, fixture, 'not-json').service;
      await third.discoverPaused();
      expect(third.state().phase).toBe('paused');
      const failed = await third.check({ manual: true });
      expect(failed.phase).toBe('paused');
      expect(failed.downloadedBytes).toBe(saved);

      // And the discovered service can really resume and finish.
      fixture.ranges.length = 0;
      const resumed = await second.perform('resume-download');
      expect(resumed.ok).toBe(true);
      expect(resumed.state.phase).toBe('ready');
      expect(fixture.ranges[0]?.range).toBe(`bytes=${saved}-`);
      expect(shaOfFile(join(dir, ASSET))).toBe(SHA);
    } finally { await fixture.close(); }
  });

  it('cancelling while paused deletes the partial + metadata and returns to available', async () => {
    const h = await harness();
    try {
      await h.service.check({ manual: true });
      const running = h.service.perform('download');
      for (let i = 0; i < 200 && h.service.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await h.service.perform('pause-download');
      await running;
      const staged = join(h.dir, stagedBaseIn(h.dir));
      const canceled = await h.service.perform('cancel-download');
      expect(canceled.ok).toBe(true);
      expect(canceled.state.phase).toBe('available');
      expect(canceled.state.downloadedBytes).toBe(0);
      expect(existsSync(resumablePartPath(staged))).toBe(false);
      expect(existsSync(resumableMetaPath(staged))).toBe(false);
      expect(existsSync(join(h.dir, ASSET))).toBe(false);
    } finally { await h.fixture.close(); }
  });

  it('a SHA-256 mismatch ends in error, never ready and never installable', async () => {
    const h = await harness({ digest: `sha256:${'c'.repeat(64)}` });
    try {
      await h.service.check({ manual: true });
      const state = await h.service.download();
      expect(state.phase).toBe('error');
      expect(existsSync(join(h.dir, ASSET))).toBe(false);
      const attempt = await h.service.install();
      expect(attempt.ok).toBe(false);
      expect(attempt.message).toContain('尚未就绪');
    } finally { await h.fixture.close(); }
  });

  it('a declared size mismatch ends in error and never publishes', async () => {
    const h = await harness({ size: INSTALLER.length + 123 });
    try {
      await h.service.check({ manual: true });
      const state = await h.service.download();
      expect(state.phase).toBe('error');
      expect(existsSync(join(h.dir, ASSET))).toBe(false);
    } finally { await h.fixture.close(); }
  });

  it('pause-download with nothing in flight is refused honestly', async () => {
    const h = await harness();
    try {
      await h.service.check({ manual: true });
      const paused = await h.service.perform('pause-download');
      expect(paused.ok).toBe(false);
      expect(paused.state.phase).toBe('available');
      const resumed = await h.service.perform('resume-download');
      expect(resumed.ok).toBe(false);
    } finally { await h.fixture.close(); }
  });

  it('a network interruption leaves a resumable partial; retrying download() resumes it', async () => {
    const fixture = await startFixture({ dropFirst: true });
    const dir = updatesDir();
    try {
      const svc = makeService(dir, fixture).service;
      await svc.check({ manual: true });
      const failed = await svc.download();
      expect(failed.phase).toBe('error');
      expect(existsSync(join(dir, ASSET))).toBe(false);
      const staged = join(dir, stagedBaseIn(dir));
      const partBytes = statSync(resumablePartPath(staged)).size;
      expect(partBytes).toBeGreaterThan(0);
      expect(partBytes).toBeLessThan(INSTALLER.length);
      fixture.ranges.length = 0;
      const retried = await svc.download();
      expect(retried.phase).toBe('ready');
      expect(fixture.ranges[0]?.range).toBe(`bytes=${partBytes}-`);
      expect(shaOfFile(join(dir, ASSET))).toBe(SHA);
    } finally { await fixture.close(); }
  });

  it('D-385: resumeDownloader wins over a legacy downloadInstaller when both are injected', async () => {
    const fixture = await startFixture({ delayMs: 12 });
    const dir = updatesDir();
    let legacyCalls = 0;
    let resumableCalls = 0;
    const svc = makeService(dir, fixture, releaseJson(), {
      downloadInstaller: async () => {
        legacyCalls += 1;
        throw new Error('legacy one-shot channel must not be used when resumeDownloader is present');
      },
      resumeDownloader: (request) => {
        resumableCalls += 1;
        return resumableDownloadToFile({
          ...request,
          openResponse: localTransportOf(fixture),
          hostPolicy: undefined,
          allowResolvedAddress: undefined,
        });
      },
    }).service;
    try {
      await svc.check({ manual: true });
      const running = svc.perform('download');
      for (let i = 0; i < 200 && svc.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const paused = await svc.perform('pause-download');
      expect(paused.ok).toBe(true);
      expect(paused.state.phase).toBe('paused');
      expect(legacyCalls).toBe(0);
      expect(resumableCalls).toBe(1);
      await running;
      const resumed = await svc.perform('resume-download');
      expect(resumed.ok).toBe(true);
      expect(resumed.state.phase).toBe('ready');
      expect(legacyCalls).toBe(0);
      expect(resumableCalls).toBe(2);
      expect(shaOfFile(join(dir, ASSET))).toBe(SHA);
    } finally { await fixture.close(); }
  });

  it('D-385: production host wires resumeDownloader and never downloadInstaller', () => {
    const hostPath = join(
      dirname(fileURLToPath(import.meta.url)),
      '../../apps/desktop/src/main/startup/host.ts',
    );
    const source = readFileSync(hostPath, 'utf8');
    const start = source.indexOf('appUpdater = createAppUpdateService({');
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf('\n    });', start);
    expect(end).toBeGreaterThan(start);
    const wiring = source.slice(start, end);
    expect(wiring).toContain('resumeDownloader: (request) => resumableDownloadToFile(');
    expect(wiring).toContain('openResponse: updateNetwork.openResponse');
    expect(wiring).not.toContain('downloadInstaller:');
  });

  it('D-386: staging identity ignores missing asset sizeBytes so restart discovery still finds the partial', async () => {
    const fixture = await startFixture({ delayMs: 12 });
    const dir = updatesDir();
    const release = releaseJson({ size: 0 });
    const svc = makeService(dir, fixture, release).service;
    const boot = makeService(dir, fixture, release).service;
    try {
      await svc.check({ manual: true });
      const running = svc.perform('download');
      for (let i = 0; i < 200 && svc.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await svc.perform('pause-download');
      await running;
      expect(svc.state().phase).toBe('paused');
      const saved = svc.state().downloadedBytes;
      await boot.discoverPaused();
      expect(boot.state().phase).toBe('paused');
      expect(boot.state().downloadedBytes).toBe(saved);
      const resumed = await boot.perform('resume-download');
      expect(resumed.ok).toBe(true);
      expect(resumed.state.phase).toBe('ready');
      expect(shaOfFile(join(dir, ASSET))).toBe(SHA);
    } finally { await fixture.close(); }
  });

  it('D-386: check() switching to a different release recycles the old paused partial', async () => {
    const fixture = await startFixture({ delayMs: 12 });
    const dir = updatesDir();
    let current = releaseJson({ version: '0.2.1' });
    const svc = makeService(dir, fixture, () => current).service;
    try {
      await svc.check({ manual: true });
      const running = svc.perform('download');
      for (let i = 0; i < 200 && svc.state().downloadedBytes < 8 * 1024; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await svc.perform('pause-download');
      await running;
      expect(svc.state().phase).toBe('paused');
      const staged = join(dir, stagedBaseIn(dir));
      expect(existsSync(resumablePartPath(staged))).toBe(true);
      expect(existsSync(resumableMetaPath(staged))).toBe(true);
      current = releaseJson({ version: '0.2.2' });
      const newer = await svc.check({ manual: true });
      expect(newer.phase).toBe('available');
      expect(existsSync(resumablePartPath(staged))).toBe(false);
      expect(existsSync(resumableMetaPath(staged))).toBe(false);
    } finally { await fixture.close(); }
  });
});
