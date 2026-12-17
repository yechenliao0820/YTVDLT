/**
 * D-345 · `queue-model.js` stream projection (direct, import route).
 *
 * The page tests exercise the happy path; these pin the FILTERS, because a bad
 * row reaching the card would print `NaN%` or label an unknown stream as audio.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installUiGlobals, loadUiModule, type UiGlobals } from './helpers/ui-harness.js';

let globals: UiGlobals;
let model: {
  toTask: (item: unknown) => Record<string, unknown>;
  toStreams: (value: unknown) => unknown[];
  isMultiStream: (task: unknown) => boolean;
};

beforeAll(async () => {
  globals = installUiGlobals();
  await loadUiModule('pages/queue/queue-model.js', globals);
  model = globals.window.YTVDLT.queueModel as unknown as typeof model;
});

afterAll(() => {
  globals?.restore();
});

const row = (patch: Record<string, unknown> = {}) => ({
  streamId: '137', kind: 'video', formatId: '137', percent: 10,
  status: 'downloading', downloadedBytes: 1, totalBytes: 10, ...patch,
});

describe('D-345 · toStreams filters anything unusable', () => {
  it('non-array input is an empty list, never a crash', () => {
    expect(model.toStreams(undefined)).toEqual([]);
    expect(model.toStreams(null)).toEqual([]);
    expect(model.toStreams('x')).toEqual([]);
  });

  it('rows without an id / with an unknown kind / unknown status are dropped', () => {
    expect(model.toStreams([
      row(),
      { ...row(), streamId: '' },
      { ...row(), kind: 'gif' },
      { ...row(), status: 'paused' },
      null,
      7,
    ])).toHaveLength(1);
  });

  it('non-numeric numbers become null instead of NaN on the card', () => {
    const [only] = model.toStreams([row({ percent: '9%', downloadedBytes: 'x', totalBytes: {} })]) as Record<string, unknown>[];
    expect(only?.['percent']).toBeNull();
    expect(only?.['downloadedBytes']).toBeNull();
    expect(only?.['totalBytes']).toBeNull();
  });
});

describe('D-345 · toTask guards', () => {
  it('an unknown streamMode degrades to `unknown` instead of trusting the wire', () => {
    const task = model.toTask({ id: 't1', state: 'Running', percent: 40, streamMode: 'sideways', streams: [row()] });
    expect(task['streamMode']).toBe('unknown');
  });

  it('a missing stream list is an empty array and is not "multi"', () => {
    const task = model.toTask({ id: 't1', state: 'Running', percent: 40 });
    expect(task['streams']).toEqual([]);
    expect(model.isMultiStream(task)).toBe(false);
  });

  it('two rows are `multi`; one row is not', () => {
    expect(model.isMultiStream({ streams: [row(), row()] })).toBe(true);
    expect(model.isMultiStream({ streams: [row()] })).toBe(false);
    expect(model.isMultiStream(undefined)).toBe(false);
  });
});

describe('D-359 · pending audio stream', () => {
  it('maps the DTO flag strictly by === true', () => {
    expect(model.toTask({ id: 't1', awaitsAudioStream: true })['awaitsAudioStream']).toBe(true);
    expect(model.toTask({ id: 't1', awaitsAudioStream: 'yes' })['awaitsAudioStream']).toBe(false);
    expect(model.toTask({ id: 't1' })['awaitsAudioStream']).toBe(false);
  });

  it('one video stream with a pending audio stream is multi; other kinds / no flag are not', () => {
    expect(model.isMultiStream({ streams: [row()], awaitsAudioStream: true })).toBe(true);
    expect(model.isMultiStream({ streams: [row({ kind: 'audio' })], awaitsAudioStream: true })).toBe(false);
    expect(model.isMultiStream({ streams: [row({ kind: 'muxed' })], awaitsAudioStream: true })).toBe(false);
    expect(model.isMultiStream({ streams: [row()], awaitsAudioStream: false })).toBe(false);
  });
});
