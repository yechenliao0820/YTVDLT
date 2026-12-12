/**
 * A2 (D-343) · 三条入队链路都要写认证绑定。
 *
 * 断言重点：单视频 / 播放列表 / TXT 三条链路都解析一次并把绑定写进
 * `TaskRecord.auth`；解析失败是**拒绝入队**（单视频抛带码错误，批量给逐条失败行），
 * 绝不静默变成匿名任务；没有 resolveAuth 时行为与 A2 之前逐字相同。
 */
import { describe, expect, it } from 'vitest';
import type { DownloadEngine, DownloadRequest, EngineEvent, PlaylistInfo } from '@ytvdlt/shared';
import { createM4Host } from '../../apps/desktop/src/main/m4-host.js';
import { authRefusalCode } from '../../apps/desktop/src/main/auth/auth-refusal.js';
import type { AuthIntakeResolution } from '../../apps/desktop/src/main/auth/auth-refusal.js';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';

const PROFILE = '11111111-2222-3333-4444-555555555555';
const BINDING = { profileId: PROFILE, providerId: 'manual:example.org' };

const playlist = (): PlaylistInfo => ({
  id: 'PL1', title: 'Fixture', _type: 'playlist', extractor_key: 'generic',
  webpage_url: 'https://example.org/playlist',
  entries: [
    { id: 'a1', title: 'E1', url: 'https://example.org/watch?v=a1', duration: 1, _type: 'url' },
    { id: 'a2', title: 'E2', url: 'https://example.org/watch?v=a2', duration: 2, _type: 'url' },
  ],
});

function engine(): DownloadEngine {
  return {
    async version() { return 'fake'; },
    async probe() {
      return {
        id: 'x', title: 't', uploader: null, uploader_id: null, duration: 1, thumbnail: null,
        webpage_url: 'https://example.org/v', extractor_key: 'generic', description: null,
        upload_date: null, ext: 'mp4', formats: [], subtitles: {}, automatic_captions: {},
        chapters: null, _type: 'video' as const,
      };
    },
    async probePlaylist() { return playlist(); },
    download(req: DownloadRequest, onEvent: (e: EngineEvent) => void) {
      queueMicrotask(() => {
        onEvent({
          type: 'completed', taskId: req.taskId,
          artifacts: [{ taskId: req.taskId, path: `${req.paths.videoDir}/${req.taskId}.mp4`, kind: 'video', sizeBytes: 1 }],
        });
      });
      return { pid: 1, cancel: async () => true };
    },
    async selfUpdate() {
      return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
    },
  };
}

const verifier = {
  async verify() {
    return {
      taskId: 'x', artifacts: [], postprocessed: false,
      criteria: [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }],
      ok: true, failureCode: null, durationMs: 1,
    };
  },
};

async function setup(
  resolveAuth?: (url: string) => Promise<AuthIntakeResolution>,
) {
  const mem = createInMemoryPorts();
  const host = await createM4Host({
    ports: mem.ports,
    engine: engine(),
    verifier,
    jsRuntimePath: 'C:/runtime/node.exe',
    appVersion: '0.1.0',
    engineVersion: '2026.10.26',
    ...(resolveAuth === undefined ? {} : { resolveAuth }),
  });
  return { host, mem };
}

const bind = async (): Promise<AuthIntakeResolution> => ({ ok: true, binding: BINDING });
const anonymous = async (): Promise<AuthIntakeResolution> => ({ ok: true, binding: null });
const refuse = async (): Promise<AuthIntakeResolution> => ({
  ok: false, code: 'AUTH_VAULT_CORRUPT', message: '凭据存储已损坏',
});

describe('入队 · 单视频', () => {
  it('writes the binding resolved at intake', async () => {
    const { host } = await setup(bind);
    const [taskId] = await host.enqueueSingle({ url: 'https://example.org/v', kind: 'video' });
    const record = host.task.queue.get(taskId ?? '');
    expect(record?.auth?.profileId).toBe(PROFILE);
    expect(record?.auth?.providerId).toBe('manual:example.org');
    expect(typeof record?.auth?.boundAt).toBe('string');
    // No path, no cookie value in the record.
    expect(JSON.stringify(record?.auth)).not.toContain('auth-work');
    host.dispose();
  });

  it('writes no binding for an anonymous download', async () => {
    const { host } = await setup(anonymous);
    const [taskId] = await host.enqueueSingle({ url: 'https://example.org/v', kind: 'video' });
    expect(host.task.queue.get(taskId ?? '')?.auth).toBeUndefined();
    host.dispose();
  });

  it('refuses to enqueue when the store cannot be read', async () => {
    const { host } = await setup(refuse);
    await expect(host.enqueueSingle({ url: 'https://example.org/v', kind: 'video' }))
      .rejects.toThrow();
    const error = await host.enqueueSingle({ url: 'https://example.org/v', kind: 'video' })
      .catch((cause: unknown) => cause);
    expect(authRefusalCode(error)).toBe('AUTH_VAULT_CORRUPT');
    expect(host.task.queue.list()).toHaveLength(0);
    host.dispose();
  });

  it('without resolveAuth nothing changes (regression)', async () => {
    const { host } = await setup();
    const [taskId] = await host.enqueueSingle({ url: 'https://example.org/v', kind: 'video' });
    expect(host.task.queue.get(taskId ?? '')?.auth).toBeUndefined();
    host.dispose();
  });
});

describe('入队 · 播放列表批量', () => {
  it('binds every entry with its own resolution', async () => {
    const { host } = await setup(bind);
    const report = await host.enqueuePlaylistBatchWithReport({
      selectedIds: ['a1', 'a2'],
      playlistUrl: 'https://example.org/playlist',
      kind: 'video',
      playlist: playlist(),
    });
    expect(report.enqueued).toBe(2);
    for (const id of report.taskIds) {
      expect(host.task.queue.get(id)?.auth?.profileId).toBe(PROFILE);
    }
    host.dispose();
  });

  it('reports a refusal as a per-entry failure and enqueues nothing', async () => {
    const { host } = await setup(refuse);
    const report = await host.enqueuePlaylistBatchWithReport({
      selectedIds: ['a1', 'a2'],
      playlistUrl: 'https://example.org/playlist',
      kind: 'video',
      playlist: playlist(),
    });
    expect(report.enqueued).toBe(0);
    expect(report.failed).toBe(2);
    expect(report.failures[0]?.reason).toContain('AUTH_VAULT_CORRUPT');
    host.dispose();
  });
});

describe('入队 · TXT 批量', () => {
  it('binds every URL', async () => {
    const { host } = await setup(bind);
    const result = await host.enqueueTxtBatch({
      urls: ['https://example.org/a', 'https://example.org/b'],
      kind: 'video',
    });
    expect(result.enqueued).toBe(2);
    for (const id of result.taskIds) {
      expect(host.task.queue.get(id)?.auth?.profileId).toBe(PROFILE);
    }
    host.dispose();
  });

  it('turns a refusal into a per-URL failure row carrying the stable code', async () => {
    const { host } = await setup(refuse);
    const result = await host.enqueueTxtBatch({
      urls: ['https://example.org/a'],
      kind: 'video',
    });
    expect(result.enqueued).toBe(0);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.reason).toContain('AUTH_VAULT_CORRUPT');
    host.dispose();
  });
});
