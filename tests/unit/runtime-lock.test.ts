/**
 * D-322 · 打包取最新组件的决策层（`scripts/lib/runtime-lock.mjs`）。
 *
 * 真正下载的脚本没法在单测里跑，但「拿哪个 tag、拿不到怎么办、lock 长什么样」
 * 是纯函数。这里钉死三条：
 *   1. 正常响应 → 用上游 latest 的 tag + 资产尺寸；
 *   2. 缺 yt-dlp.exe 资产 / tag 为空 / 响应畸形 → **回落到钉住的版本**（打包不能卡死）；
 *   3. lock 是合并写入，历史区块不丢，并记录本次时间。
 */
import { describe, expect, it } from 'vitest';
import { pickYtdlpRelease, mergeLock, RUNTIME_LOCK_SCHEMA_VERSION } from '../../scripts/lib/runtime-lock.mjs';

const PINNED = { tag: '2026.10.26', sizeBytes: 23_575_744 };

describe('D-322 · pickYtdlpRelease', () => {
  it('uses the newest tag and the asset size when the payload is usable', () => {
    const picked = pickYtdlpRelease({
      tag: '2026.11.23',
      assets: [{ name: 'yt-dlp.exe', size: 23_627_865 }, { name: 'yt-dlp.tar.gz', size: 1 }],
    }, PINNED);
    expect(picked).toEqual({ tag: '2026.11.23', sizeBytes: 23_627_865, source: 'latest', fallback: false });
  });

  it('falls back to the pinned tag when the release has no yt-dlp.exe asset', () => {
    const picked = pickYtdlpRelease({ tag: '2026.11.23', assets: [{ name: 'yt-dlp.tar.gz', size: 1 }] }, PINNED);
    expect(picked).toEqual({ tag: PINNED.tag, sizeBytes: PINNED.sizeBytes, source: 'pinned', fallback: true });
  });

  it('falls back on an empty tag, a non-object payload, or a missing size', () => {
    for (const payload of [
      { tag: '', assets: [{ name: 'yt-dlp.exe', size: 10 }] },
      null,
      {},
      { tag: '2026.11.23', assets: [{ name: 'yt-dlp.exe' }] },
    ]) {
      const picked = pickYtdlpRelease(payload, PINNED);
      expect(picked.tag).toBe(PINNED.tag);
      expect(picked.fallback).toBe(true);
    }
  });
});

describe('D-322 · mergeLock', () => {
  it('keeps earlier sections and records the new one', () => {
    const now = '2026-12-04T08:00:00.000Z';
    const merged = mergeLock(
      { schemaVersion: 1, updatedAt: '2026-11-26T00:00:00.000Z', components: { node: { tag: 'v24.22.2' } } },
      { ytdlp: { tag: '2026.11.23' } },
      now,
    );
    expect(merged.schemaVersion).toBe(RUNTIME_LOCK_SCHEMA_VERSION);
    expect(merged.updatedAt).toBe(now);
    expect(merged.components.node).toEqual({ tag: 'v24.22.2' });
    expect(merged.components.ytdlp).toEqual({ tag: '2026.11.23' });
  });

  it('starts a fresh lock when the file is missing or corrupt', () => {
    for (const existing of [null, 'not-an-object']) {
      const merged = mergeLock(existing as never, { ytdlp: { tag: '2026.11.23' } }, '2026-12-04T08:00:00.000Z');
      expect(merged.components).toEqual({ ytdlp: { tag: '2026.11.23' } });
    }
  });
});
