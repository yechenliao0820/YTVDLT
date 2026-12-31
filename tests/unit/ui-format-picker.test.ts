/**
 * T14 / T15 · live format picker + DOWNLOAD_START payload wiring.
 *
 * Loaded through the import-based ui-harness so v8 coverage sees the classic
 * script, with a fake DOM that deliberately lacks `firstChild` /
 * `getBoundingClientRect` (manual §9 pit 60). No fixture channel is used.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  installUiGlobals, loadUiModule, uiNode,
  type UiGlobals, type UiNode,
} from './helpers/ui-harness.js';

type TestNode = UiNode & { parentNode: TestNode | null };

function node(tag = 'div'): TestNode {
  const n = uiNode(tag) as unknown as TestNode;
  n.parentNode = null;
  const appendChild = n.appendChild.bind(n);
  n.appendChild = (child: UiNode): UiNode => { (child as TestNode).parentNode = n; return appendChild(child); };
  const removeChild = n.removeChild.bind(n);
  n.removeChild = (child: UiNode): UiNode => {
    (child as TestNode).parentNode = null;
    return removeChild(child);
  };
  return n;
}

function makeDoc() {
  const head = node('head');
  const body = node('body');
  const doc: Record<string, any> = {
    head, body,
    createElement(tag?: string): TestNode { return node(tag ?? 'div'); },
    getElementById(id: string): TestNode | null {
      return findById(body, id) ?? findById(head, id);
    },
  };
  return { doc, head, body };
}

function t(key: string, params?: Record<string, unknown> | null): string {
  return params === undefined || params === null ? key : `${key}${JSON.stringify(params)}`;
}

function findById(root: UiNode, id: string): TestNode | null {
  if (root.getAttribute('id') === id) return root as TestNode;
  for (const child of root.children) {
    const hit = findById(child, id);
    if (hit !== null) return hit;
  }
  return null;
}
function findRows(root: UiNode, group: string): TestNode[] {
  const out: TestNode[] = [];
  const walk = (current: UiNode): void => {
    if (current.getAttribute('data-group') === group && current.getAttribute('id')?.startsWith('format-row-')) {
      out.push(current as TestNode);
      return;
    }
    for (const child of current.children) walk(child);
  };
  walk(root);
  return out;
}
function findRow(root: UiNode, group: string, formatId: string): TestNode | null {
  return findRows(root, group).find((n) => n.getAttribute('data-format-id') === formatId) ?? null;
}

const DTO = {
  previewId: '00000000-0000-4000-8000-000000000001',
  media: { title: 'Fixture <img onerror=alert(1)>', uploader: 'Studio', durationSec: 212, extractorKey: 'youtube' },
  formats: [
    { formatId: '137', ext: 'mp4', width: 1920, height: 1080, vcodec: 'h264', acodec: 'none',
      filesize: 1000, filesizeApprox: null, tbr: 800, fps: 30, note: '<script>alert(1)</script>' },
    { formatId: '251', ext: 'webm', width: null, height: null, vcodec: 'none', acodec: 'opus',
      filesize: null, filesizeApprox: null, tbr: 128, fps: null, note: null },
    { formatId: '250', ext: 'webm', width: null, height: null, vcodec: 'none', acodec: 'opus',
      filesize: 200, filesizeApprox: null, tbr: 64, fps: null, note: null },
    { formatId: '22', ext: 'mp4', width: 1280, height: 720, vcodec: 'h264', acodec: 'aac',
      filesize: 3000, filesizeApprox: null, tbr: 500, fps: 30, note: null },
  ],
  counts: { videoOnly: 1, audioOnly: 2, merged: 1 },
  recommended: { videoFormatId: '137', audioFormatId: '251' },
  empty: false,
  truncated: false,
  expiresAt: '2099-01-01T00:00:00.000Z',
};

let globals: UiGlobals | null = null;
let api: any;

beforeAll(async () => {
  globals = installUiGlobals({ bridge: null });
  // Import order mirrors the queue page: the model/bridge exist before the
  // download controller, and `restore()` is called once in afterAll (pit 36).
  await loadUiModule('pages/queue/queue-model.js', globals);
  await loadUiModule('ipc-bridge.js', globals);
  await loadUiModule('formats/format-picker-dom.js', globals);
  await loadUiModule('formats/format-picker.js', globals);
  await loadUiModule('pages/queue/queue-download.js', globals);
  api = (globals.window as any).YTVDLT.formats;
});

afterAll(() => {
  globals?.restore();
  globals = null;
});

function harness(url = 'https://example.org/watch?v=abc') {
  const { doc, head, body } = makeDoc();
  const anchor = node('form');
  anchor.setAttribute('id', 'queue-paste-form');
  const field = node('input');
  field.setAttribute('id', 'queue-url');
  field.value = url;
  anchor.appendChild(field);
  body.appendChild(anchor);
  const calls: Array<{ channel: string; payload: unknown }> = [];
  const call = vi.fn(async (channel: string, payload: unknown) => {
    calls.push({ channel, payload });
    return { ok: true, preview: DTO };
  });
  const notifies: string[] = [];
  const picker = api.create({
    doc, t, call, notify: (msg: string) => notifies.push(msg), getUrl: () => field.value,
  });
  picker.mount(anchor, '', null);
  return { doc, head, body, anchor, field, call, calls, notifies, picker };
}

describe('format picker · live rendering and selection', () => {
  it('fetches once on open, renders three groups, and never renders a URL or HTML', async () => {
    const h = harness();
    expect(findById(h.anchor, 'queue-formats-open')).not.toBeNull();
    h.picker.open();
    await Promise.resolve();
    expect(h.call).toHaveBeenCalledTimes(1);
    expect(h.calls[0]).toEqual({ channel: 'FORMAT_PREVIEW', payload: { url: 'https://example.org/watch?v=abc' } });
    expect(findRows(h.body, 'video-only')).toHaveLength(1);
    expect(findRows(h.body, 'audio-only')).toHaveLength(2);
    expect(findRows(h.body, 'merged')).toHaveLength(1);
    // All site-supplied text is textContent; innerHTML is never assigned.
    expect(findRow(h.body, 'video-only', '137')?.innerHTML).toBe('');
    expect(findById(h.body, 'format-media')?.textContent).toContain('<img onerror=alert(1)>');
    const serialised = JSON.stringify(h.body.children.map((c) => c.textContent));
    expect(serialised).not.toContain('https://example.org/watch');
    expect(serialised).not.toContain('SUPERSECRET');
  });

  it('keeps the default download behaviour until the user confirms', () => {
    const h = harness();
    expect(h.picker.getSelection()).toBeNull();
    h.picker.open();
    return Promise.resolve().then(() => {
      // Even with a preview loaded, an unconfirmed picker yields no selection.
      expect(h.picker.getSelection()).toBeNull();
      expect(findById(h.anchor, 'queue-formats-chip')?.getAttribute('hidden')).toBe('true');
      expect(findById(h.body, 'format-confirm')?.getAttribute('disabled')).toBe('disabled');
    });
  });

  it('selects video + audio, applies recommendation, and freezes the selection on confirm', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findRow(h.body, 'video-only', '137')?.click();
    findRow(h.body, 'audio-only', '251')?.click();
    findRow(h.body, 'audio-only', '250')?.click();
    expect(findRow(h.body, 'video-only', '137')?.getAttribute('aria-pressed')).toBe('true');
    expect(findRow(h.body, 'audio-only', '251')?.getAttribute('aria-pressed')).toBe('true');
    expect(findById(h.body, 'format-summary-text')?.textContent).toContain('137');
    expect(findById(h.body, 'format-summary-text')?.textContent).toContain('251 + 250');
    // Unknown total size shows the dash rather than inventing 0.
    expect(findById(h.body, 'format-summary-text')?.textContent).toContain('format.estimated');
    expect(h.picker.confirm()).toBe(true);
    expect(h.picker.getSelection()).toEqual({
      previewId: DTO.previewId, videoFormatId: '137', audioFormatIds: ['251', '250'],
    });
    expect(findById(h.anchor, 'queue-formats-chip')?.hasAttribute('hidden')).toBe(false);
  });

  it('merged selection is mutually exclusive with audio-only and video-only', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findRow(h.body, 'merged', '22')?.click();
    findRow(h.body, 'audio-only', '251')?.click();
    expect(findRow(h.body, 'merged', '22')?.getAttribute('aria-pressed')).toBe('false');
    expect(findRow(h.body, 'audio-only', '251')?.getAttribute('aria-pressed')).toBe('true');
    expect(h.picker.confirm()).toBe(true);
    expect(h.picker.getSelection()).toEqual({
      previewId: DTO.previewId, videoFormatId: null, audioFormatIds: ['251'],
    });
  });

  it('warns in the summary when only a video-only stream is selected (silent file)', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findRow(h.body, 'video-only', '137')?.click();
    expect(findById(h.body, 'format-summary-text')?.textContent).toContain('format.note.videoOnlyNoAudio');
    findRow(h.body, 'audio-only', '251')?.click();
    expect(findById(h.body, 'format-summary-text')?.textContent).not.toContain('format.note.videoOnlyNoAudio');
    findRow(h.body, 'merged', '22')?.click();
    expect(findById(h.body, 'format-summary-text')?.textContent).not.toContain('format.note.videoOnlyNoAudio');
    // Still confirmable: an explicit silent-video download stays possible.
    expect(h.picker.confirm()).toBe(true);
    expect(h.picker.getSelection()).toEqual({ previewId: DTO.previewId, videoFormatId: '22', audioFormatIds: [] });
  });

  it('apply recommended picks the highest-tbr video and audio', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    expect(h.picker.confirm()).toBe(true);
    expect(h.picker.getSelection()).toEqual({
      previewId: DTO.previewId, videoFormatId: '137', audioFormatIds: ['251'],
    });
  });
});

describe('format picker · invalidation, error states and ticket release', () => {
  it('URL change clears selection and releases the old ticket', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    expect(h.picker.getSelection()?.previewId).toBe(DTO.previewId);
    h.field.value = 'https://example.org/watch?v=changed';
    h.picker.onUrlChanged(h.field.value);
    expect(h.calls.some((c) => c.channel === 'FORMAT_PREVIEW_CANCEL'
      && (c.payload as { previewId: string }).previewId === DTO.previewId)).toBe(true);
    expect(h.picker.getSelection()).toBeNull();
    expect(h.picker.state.phase).toBe('stale');
  });

  it('empty list and probe failure produce distinct states, never a fake selection', async () => {
    const h = harness();
    h.picker.renderPreview({ ...DTO, empty: true, formats: [], recommended: { videoFormatId: null, audioFormatId: null } });
    expect(h.picker.state.phase).toBe('empty');
    expect(findById(h.body, 'format-alert')?.textContent).toContain('format.note.noFormats');
    expect(h.picker.confirm()).toBe(false);
  });

  it('onEnqueueResult clears the selection after success and marks expired on refusal', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    expect(h.picker.onEnqueueResult({ accepted: false, code: 'FORMAT_SELECTION_INVALID' }))
      .toContain('format.error.selectionInvalid');
    expect(h.picker.getSelection()).toBe(false);
    expect(h.picker.state.phase).toBe('expired');
  });

  it('a non-format refusal keeps the confirmed selection and lets the page report the real reason', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    for (const result of [
      { accepted: false, code: 'SITE_UNSUPPORTED', enqueued: false },
      { accepted: false, code: 'PRECHECK_CANCELLED', enqueued: false },
      null,
    ]) {
      expect(h.picker.onEnqueueResult(result)).toBeNull();
      expect(h.picker.state.confirmed).not.toBeNull();
      expect(h.picker.getSelection()).toEqual({
        previewId: DTO.previewId, videoFormatId: '137', audioFormatIds: ['251'],
      });
    }
  });

  it('D-375: a refusal after the ticket was spent clears confirmation without claiming format expiry', async () => {
    const h = harness();
    for (const code of [
      'SUBTITLE_NO_MANUAL_TRACK', 'SUBTITLE_LANGUAGE_UNKNOWN',
      'PRIVATE_DIR_UNRESOLVABLE', 'DOWNLOAD_DIR_UNRESOLVABLE',
      'AUTH_VAULT_CORRUPT', 'AUTH_PROFILE_NOT_FOUND', 'AUTH_DOMAIN_NOT_ALLOWED',
    ]) {
      h.picker.open();
      await Promise.resolve();
      findById(h.body, 'format-recommend')?.click();
      expect(h.picker.onEnqueueResult({ accepted: false, code, enqueued: false })).toBeNull();
      expect(h.picker.state.confirmed).toBeNull();
      expect(h.picker.state.preview).toBeNull();
      expect(h.picker.state.phase).toBe('idle');
      expect(h.picker.getSelection()).toBeNull();
    }
  });

  it('D-378: a SUBTITLE-ticket refusal (even a PREVIEW_* code) never blames the format preview', async () => {
    const h = harness();
    for (const code of ['PREVIEW_EXPIRED', 'PREVIEW_CONSUMED', 'PREVIEW_URL_MISMATCH', 'SUBTITLE_NO_MANUAL_TRACK']) {
      h.picker.open();
      await Promise.resolve();
      findById(h.body, 'format-recommend')?.click();
      const result = h.picker.onEnqueueResult({
        accepted: false, code, enqueued: false, ticket: 'subtitle', spent: ['format'],
      });
      // Silent: the subtitle picker (or the page) owns the real sentence.
      expect(result).toBeNull();
      expect(h.notifies.some((key) => String(key).startsWith('format.error.'))).toBe(false);
      // The format ticket was already consumed by this request → stale confirmation gone.
      expect(h.picker.state.confirmed).toBeNull();
      expect(h.picker.state.preview).toBeNull();
      expect(h.picker.state.phase).toBe('idle');
      expect(h.picker.getSelection()).toBeNull();
    }
  });

  it('D-378: a subtitle refusal issued BEFORE the format ticket was spent keeps the format selection', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    const result = h.picker.onEnqueueResult({
      accepted: false, code: 'SUBTITLE_EMBED_UNSUPPORTED', enqueued: false, ticket: 'subtitle', spent: [],
    });
    expect(result).toBeNull();
    expect(h.picker.state.confirmed).not.toBeNull();
    expect(h.picker.state.phase).not.toBe('expired');
    expect(h.picker.getSelection()).not.toBe(false);
  });

  it('D-378: an enqueue-stage refusal (post both tickets) clears the stale format confirmation silently', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    const result = h.picker.onEnqueueResult({
      accepted: false, code: 'PRIVATE_DIR_UNRESOLVABLE', enqueued: false,
      ticket: 'enqueue', spent: ['format', 'subtitle'],
    });
    expect(result).toBeNull();
    expect(h.picker.state.confirmed).toBeNull();
    expect(h.picker.state.phase).toBe('idle');
    expect(h.picker.getSelection()).toBeNull();
  });

  it('FORMAT_COMBO_UNSUPPORTED is a dead-ticket refusal with its own sentence', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    expect(h.picker.onEnqueueResult({ accepted: false, code: 'FORMAT_COMBO_UNSUPPORTED' }))
      .toContain('format.error.comboUnsupported');
    expect(h.picker.getSelection()).toBe(false);
    expect(h.picker.state.phase).toBe('expired');
  });

  it('an expired confirmation blocks the submission, reopens the modal and explains why', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    h.picker.state.confirmed.expiresAt = '2000-01-01T00:00:00.000Z';
    expect(h.picker.getSelection()).toBe(false);
    expect(h.picker.state.phase).toBe('expired');
    expect(h.notifies).toContain('format.state.expired');
    expect(findById(h.body, 'format-modal')?.hasAttribute('hidden')).toBe(false);
    expect(findById(h.body, 'format-alert')?.textContent).toContain('format.state.expired');
  });

  it('a stale URL on submission is surfaced instead of silently doing nothing', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    h.field.value = 'https://example.org/watch?v=edited';
    expect(h.picker.getSelection()).toBe(false);
    expect(h.picker.state.phase).toBe('stale');
    expect(h.notifies).toContain('format.state.stale');
    expect(findById(h.body, 'format-modal')?.hasAttribute('hidden')).toBe(false);
  });

  it('applying a recommendation with no rated rows clears the stale highlight', async () => {
    const h = harness();
    h.picker.renderPreview({ ...DTO, recommended: { videoFormatId: null, audioFormatId: null } });
    findRow(h.body, 'video-only', '137')?.click();
    expect(findRow(h.body, 'video-only', '137')?.getAttribute('aria-pressed')).toBe('true');
    findById(h.body, 'format-recommend')?.click();
    expect(h.picker.state.videoFormatId).toBeNull();
    expect(h.picker.getSelection()).toBeNull();
    expect(findRow(h.body, 'video-only', '137')?.getAttribute('aria-pressed')).toBe('false');
    expect(findById(h.body, 'format-summary-text')?.textContent).toContain('format.error.confirmDisabled');
  });

  it('formats bytes with MiB/GiB and unknown as a dash', () => {
    expect(api.formatBytes(null)).toBe('—');
    expect(api.formatBytes(1024)).toBe('1.0 KiB');
    expect(api.formatBytes(1024 * 1024)).toBe('1.0 MiB');
    expect(api.formatBytes(1024 * 1024 * 1024)).toBe('1.0 GiB');
  });
});

describe('format picker · error, cache and boundary branches', () => {
  it('invalid URL, probe failure, rejection and cache-hit open paths', async () => {
    const h = harness('javascript:alert(1)');
    h.picker.open();
    expect(h.picker.state.phase).toBe('error');
    expect(h.picker.state.errorKey).toBe('format.error.invalidUrl');
    expect(h.call).not.toHaveBeenCalled();

    const fail = harness();
    fail.call.mockResolvedValueOnce({ ok: false, code: 'PREVIEW_FAILED' });
    fail.picker.open();
    await Promise.resolve();
    expect(fail.picker.state.errorKey).toBe('format.error.failed');

    const reject = harness();
    reject.call.mockRejectedValueOnce(new Error('IPC_ERROR'));
    reject.picker.open();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(reject.picker.state.phase).toBe('error');

    const cached = harness();
    cached.picker.open();
    await Promise.resolve();
    cached.picker.cancel();
    cached.picker.open();
    await Promise.resolve();
    // A still-valid preview is reused instead of spawning a second probe.
    expect(cached.call).toHaveBeenCalledTimes(1);
    expect(cached.picker.state.phase).toBe('ready');
  });

  it('caps multi-audio selection at four and shows the truncated hint', async () => {
    const h = harness();
    const many = {
      ...DTO,
      formats: [
        ...DTO.formats,
        ...['252', '249', '248', '247'].map((formatId) => ({
          formatId, ext: 'webm', width: null, height: null, vcodec: 'none', acodec: 'opus',
          filesize: 100, filesizeApprox: null, tbr: 32, fps: null, note: null,
        })),
      ],
      counts: { videoOnly: 1, audioOnly: 6, merged: 1 },
      truncated: true,
    };
    h.picker.renderPreview(many);
    expect(findById(h.body, 'format-alert')?.textContent).toContain('format.note.truncated');
    for (const id of ['251', '250', '252', '249', '248']) {
      findRow(h.body, 'audio-only', id)?.click();
    }
    expect(h.picker.state.audioFormatIds).toHaveLength(4);
    expect(findById(h.body, 'format-row-audio-only-248')?.getAttribute('aria-pressed')).toBe('false');
    expect(h.notifies).toContain('format.note.multiAudio');
  });

  it('chip clear and URL change with no preview are safe no-ops', async () => {
    const h = harness();
    h.picker.onUrlChanged('https://example.org/watch?v=first');
    expect(h.picker.state.url).toBe('https://example.org/watch?v=first');
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    findById(h.anchor, 'queue-formats-clear')?.click();
    expect(h.picker.getSelection()).toBeNull();
    expect(findById(h.anchor, 'queue-formats-chip')?.getAttribute('hidden')).toBe('true');
    h.picker.close();
    expect(findById(h.body, 'format-modal')?.getAttribute('hidden')).toBe('true');
  });

  it('wires every built-in button and the search filter', async () => {
    const h = harness();
    findById(h.anchor, 'queue-formats-open')?.click();
    await Promise.resolve();
    const search = findById(h.body, 'format-search');
    search!.value = '137';
    search!.dispatch('input');
    expect(findRows(h.body, 'video-only')).toHaveLength(1);
    expect(findRows(h.body, 'audio-only')).toHaveLength(0);
    findById(h.body, 'format-recommend')?.click();
    findById(h.body, 'format-clear')?.click();
    expect(h.picker.getSelection()).toBeNull();
    findById(h.body, 'format-recommend')?.click();
    findById(h.body, 'format-close')?.click();
    expect(findById(h.body, 'format-modal')?.getAttribute('hidden')).toBe('true');
    findById(h.body, 'format-cancel')?.click();
    expect(findById(h.body, 'format-modal')?.getAttribute('hidden')).toBe('true');
  });
});

describe('download payload wiring · T15', () => {
  it('adds the three format keys only after confirmation; default payload is unchanged', async () => {
    {
      const create = (globals!.window as any).YTVDLTQueueDownload;
      const makeCtx = (formatSelection: unknown) => create({
        doc: makeDoc().doc,
        t,
        call: vi.fn(),
        notify: vi.fn(),
        refresh: vi.fn(),
        isLive: () => false,
        getChoice: () => ({ kind: 'video', videoQuality: '1080p', audioQuality: 'best', audioFormat: 'auto' }),
        getSubtitlePicker: () => null,
        getPlaylistImport: () => null,
        getFormatPicker: () => ({ getSelection: () => formatSelection }),
      });
      const legacy = makeCtx(null);
      expect(legacy.downloadPayload('https://example.org/watch?v=abc')).toEqual({
        url: 'https://example.org/watch?v=abc', kind: 'video', quality: '1080p',
      });
      const chosen = makeCtx({ previewId: DTO.previewId, videoFormatId: '137', audioFormatIds: ['251'] });
      expect(chosen.downloadPayload('https://example.org/watch?v=abc')).toEqual({
        url: 'https://example.org/watch?v=abc', kind: 'video', quality: '1080p',
        formatPreviewId: DTO.previewId, videoFormatId: '137', audioFormatIds: ['251'],
      });
      const stale = makeCtx(false);
      expect(stale.downloadPayload('https://example.org/watch?v=abc')).toBeNull();
    }
  });

  it('a DOWNLOAD_START refusal that is not about formats reaches the user as itself', async () => {
    const h = harness();
    h.picker.open();
    await Promise.resolve();
    findById(h.body, 'format-recommend')?.click();
    h.call.mockResolvedValue({ accepted: false, enqueued: false, code: 'SITE_UNSUPPORTED', reason: 'x' });
    const notifies: string[] = [];
    const create = (globals!.window as any).YTVDLTQueueDownload;
    const controller = create({
      doc: h.doc,
      t,
      call: h.call,
      notify: (msg: string) => notifies.push(msg),
      refresh: vi.fn(),
      isLive: () => false,
      getChoice: () => ({ kind: 'video', videoQuality: '1080p', audioQuality: 'best', audioFormat: 'auto' }),
      getSubtitlePicker: () => null,
      getPlaylistImport: () => null,
      getFormatPicker: () => h.picker,
    });
    controller.enqueueSingleDownload('https://example.org/watch?v=abc');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(notifies).toContain('queue.precheck.blocked.site');
    // The confirmation is still alive: the ticket was never spent.
    expect(h.picker.getSelection()).toEqual({
      previewId: DTO.previewId, videoFormatId: '137', audioFormatIds: ['251'],
    });
  });
});
