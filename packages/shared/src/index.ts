/**
 * @ytvdlt/shared — frozen M1 contract surface (A-INF-01 check point).
 *
 * Pure TypeScript types + constants ONLY. No I/O, no `node:*`, no `electron`.
 * All cross-layer data crosses through these DTOs; `packages/core` and
 * `packages/engine-ytdlp` never import Electron or Node built-ins.
 */

export * from './errors.js';
export * from './events.js';
export * from './media.js';
export * from './request.js';
export * from './runtime.js';
export * from './engine.js';
export * from './ipc.js';
export * from './ports.js';
export * from './progress.js'; // M2 additions (append-only)
export * from './verification.js';
export * from './task.js';
export * from './history.js';
// M3 additions (append-only): independent types, five frozen domains untouched.
export * from './download-plan.js';
export * from './dialog-dto.js';
export * from './update.js'; // M5 additions: update domain types, no I/O
// 0.2.1 (append-only): GitHub-release app update + component version lookup.
export * from './app-update.js';
// Subtitle preview (append-only, separate from the frozen `request.ts`): the
// whitelisted DTO the renderer may see, and the ticket failure buckets.
export * from './subtitle-preview.js';
// Stage 4 (append-only): subtitle artifacts produced by a task, their link to
// the media, and the requested-vs-produced outcome.
export * from './subtitle-artifact.js';
// Playlist batch import (append-only): display-safe preview DTO + ticket codes.
export * from './playlist-preview.js';
// D-133 (append-only): byte ceilings for bounded metadata spawns, shared between
// the engine (which requests them) and the desktop adapter (which enforces them).
export * from './engine-limits.js';
// TASK-03 (append-only): "what can this engine parse" + the six-state URL
// pre-check vocabulary. Types and constants only; no list of sites lives here.
export * from './site-support.js';
// Task 3 (append-only): format-preview DTO + structured selection types.
export * from './format-preview.js';
