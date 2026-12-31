/**
 * D-378 · quit-time private purge must AWAIT its per-task temp-dir removal.
 *
 * D-292 promised that removing a private record also discards its app-owned
 * `<private>/work/<taskId>` temp dir (title-bearing `.part`). The wiring in
 * `startup/shutdown.ts` used `void discardTaskTempDir(...)`, so the purge
 * resolved while the async lstat/realpath/rm chain was still in flight and the
 * process could exit before the files were gone. This pins the awaited form.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installShutdownPipeline, type ShutdownRefs } from '../../apps/desktop/src/main/startup/shutdown.js';
import type { M5Host } from '../../apps/desktop/src/main/m5-host.js';

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe('D-378 · 退出无痕清理等待每任务临时目录删除', () => {
  it('clearPrivateHistory resolves only after the title-bearing .part tree is gone', async () => {
    const base = mkdtempSync(join(tmpdir(), 'ytvdlt-shutdown-tmp-'));
    temps.push(base);
    const taskId = 'private-task-0001';
    const workDir = join(base, 'work', taskId);
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(workDir, 'Secret Video Title.part'), 'partial bytes');

    const records = [{
      id: taskId, state: 'Canceled', privateMode: true,
      request: { paths: { tempDir: workDir } },
    }];
    const queue = {
      list: () => records.slice(),
      remove: async (id: string): Promise<boolean> => {
        const index = records.findIndex((record) => record.id === id);
        if (index < 0) return false;
        records.splice(index, 1);
        return true;
      },
    };
    const refs = {
      hostRef: { m4: { task: { queue } } } as unknown as M5Host,
      thumbnailsRef: null,
      subtitlePreviewRef: null,
      formatPreviewRef: null,
    } as ShutdownRefs;
    const { clearPrivateHistory } = installShutdownPipeline({
      app: { on: () => undefined, quit: () => undefined },
      refs,
      forwardLog: () => undefined,
    });

    await clearPrivateHistory();
    expect(records).toHaveLength(0);
    // The callback's promise is awaited by purgePrivateRecords, so the tree is
    // already gone when clearPrivateHistory resolves (before D-378 it could
    // still exist here, losing the race against process exit).
    expect(existsSync(workDir)).toBe(false);
  });
});
