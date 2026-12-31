export * from './state-machine.js';
// Task-6 split: the pure clusters moved out of `task-queue.ts`. The named
// export below keeps the ORIGINAL barrel surface intact (same symbols, same
// shapes); the `export *` lines only add the new module paths.
export * from './concurrency.js'; export * from './snapshot-projection.js'; export * from './auto-retry.js';
export * from './history-entry.js';
export * from './app-error.js';
export * from './private-cleanup.js';
// P8 8A split (D-306): three more pure cores join the same barrel surface.
export * from './artifact-acceptance.js';
export * from './copy-suffix.js';
export * from './subtitle-ownership.js';
export * from './probe-abort.js'; // Task 3: shared probe-abort seam
export {
  TaskQueue, normalizeConcurrency, DEFAULT_CONCURRENCY, MAX_CONCURRENCY,
  type TaskQueueDeps, type AuthLeaseAcquire,
} from './task-queue.js';
