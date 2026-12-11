/**
 * TaskHost — boot-time assembly of the M4 task queue (M4-3).
 *
 * Responsibilities, in order:
 *   1. read `general.concurrency` from ConfigStore (default 3, clamped 1..8);
 *   2. build `TaskStore` (`<configDir>/tasks.json`, atomic write);
 *   3. build the concurrent `TaskQueue`;
 *   4. restore the previous session's tasks (interrupted → `Canceled`).
 *
 * No `electron` import here on purpose: the host is L0-testable with injected
 * ports and never opens a window.
 */
import type { CorePorts, DownloadEngine } from '@ytvdlt/shared';
import {
  ConfigStore, HistoryStore, MIGRATIONS, TaskQueue, TaskStore, normalizeConcurrency, restoreTasks,
  type IArtifactVerifier, type IHistoryStore, type TaskQueueDeps,
} from '@ytvdlt/core';

export interface TaskHostOptions {
  ports: CorePorts;
  engine: DownloadEngine;
  verifier: IArtifactVerifier;
  /** Absolute path of the bundled node.exe (EJS runtime). */
  jsRuntimePath: string;
  /** Defaults to `<configDir>/tasks.json`. */
  snapshotPath?: string;
  /** Defaults to `<configDir>/config.json`. */
  configPath?: string;
  /** Test/CLI override; when absent `general.concurrency` wins. */
  concurrency?: number;
  history?: IHistoryStore;
  /**
   * D-131: recycle-bin hook for embedded-subtitle cleanup. Absent = no cleanup.
   * D-209: receives the record's trusted output roots (D-207 pre-flight scope).
   */
  recycleSubtitleFiles?: (
    paths: readonly string[],
    roots: readonly string[],
  ) => Promise<readonly string[]>;
  /** A2 (D-343): the per-run credential lease; absent = pre-A2 behaviour. */
  authLease?: TaskQueueDeps['authLease'];
}

export interface TaskHost {
  config: ConfigStore;
  store: TaskStore;
  queue: TaskQueue;
  history: IHistoryStore;
  /** Effective slot limit after clamping. */
  concurrency: number;
  /** What the boot recovery did (restored / interrupted / skipped / empty). */
  restore: Awaited<ReturnType<typeof restoreTasks>>;
}

export async function createTaskHost(options: TaskHostOptions): Promise<TaskHost> {
  const { ports } = options;
  const config = new ConfigStore({
    ports,
    ...(options.configPath === undefined ? {} : { filePath: options.configPath }),
    // D-110: the migration chain must actually run in production, otherwise a
    // stored v1 document keeps its retired `paths.restrictFilenames: true` and
    // every download keeps deleting the CJK characters from the file name.
    migrations: MIGRATIONS,
  });
  await config.load();

  const configured = options.concurrency ?? config.get<number>('general', 'concurrency');
  const concurrency = normalizeConcurrency(configured);

  const store = new TaskStore({
    ports,
    ...(options.snapshotPath === undefined ? {} : { filePath: options.snapshotPath }),
  });
  const history = options.history ?? new HistoryStore({ ports });
  const queue = new TaskQueue({
    ports,
    engine: options.engine,
    verifier: options.verifier,
    history,
    taskStore: store,
    jsRuntimePath: options.jsRuntimePath,
    concurrency,
    ...(options.recycleSubtitleFiles === undefined ? {} : { recycleSubtitleFiles: options.recycleSubtitleFiles }),
    ...(options.authLease === undefined ? {} : { authLease: options.authLease }),
    // D-236: the persisted snapshot blanks `network.proxy` (it can carry
    // `http://user:pass@host` and `tasks.json` is the file users attach to
    // bug reports). Re-inject the CURRENT config value at restore time — the
    // same accessor the update-network surface uses (`getDomain('network')`)
    // — so a restarted task neither loses its proxy nor revives a removed
    // one. Current config wins over any stale snapshot value.
    repairRestoredRequest: (request) => {
      const raw = config.getDomain('network')['proxy'];
      const proxy = typeof raw === 'string' && raw.trim() !== '' ? raw : null;
      return { ...request, network: { ...request.network, proxy } };
    },
  });

  const restore = await restoreTasks(queue, store);
  return { config, store, queue, history, concurrency, restore };
}
