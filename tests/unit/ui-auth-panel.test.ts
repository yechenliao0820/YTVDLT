/**
 * D-342 · A1 「账号与认证」面板行为测试。
 *
 * 面板是 settings 页面里唯一由 IPC 驱动的认证界面，它的分支（导入 / 确认 / 两步删除 /
 * 各种失败码）必须真的被跑过——否则 `packages/ui` 的覆盖率会被这个新文件拉低到
 * 棘轮线以下。断言的是**行为**：点了什么、调了哪个通道、发了什么 payload、
 * 界面上显示了什么状态码文案。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installUiGlobals, loadUiModule, uiNode, type UiGlobals } from './helpers/ui-harness.js';

const CHANNELS = {
  list: 'ytvdlt:auth:profile:list',
  import: 'ytvdlt:auth:profile:import',
  confirm: 'ytvdlt:auth:profile:importConfirm',
  remove: 'ytvdlt:auth:profile:delete',
};

let factory: (ctx: unknown) => { install: () => boolean };

beforeAll(async () => {
  const globals: UiGlobals = installUiGlobals({ bridge: null });
  await loadUiModule('pages/settings/panels/auth-panel.js', globals);
  factory = (globals.window as unknown as {
    YTVDLTSettingsPanels: { auth: (ctx: unknown) => { install: () => boolean } };
  }).YTVDLTSettingsPanels.auth;
  globals.restore();
});

afterAll(() => { vi.restoreAllMocks(); });

const PROFILE = {
  profileId: '11111111-2222-3333-4444-555555555555',
  providerId: 'manual:example.com',
  displayName: 'example.com',
  cookieDomains: ['example.com', 'www.example.com'],
  source: 'manual-import',
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  validationStatus: 'imported',
  lastValidatedAt: null,
  stats: { cookieCount: 2, sessionCount: 1, expiredDropped: 0, httpOnlyCount: 1 },
};

function makeDoc(
  scrollNode?: unknown,
  nullIds: readonly string[] = [],
  stripReplaceChildren = false,
) {
  const nodes = new Map<string, ReturnType<typeof uiNode>>();
  return {
    createElement: (tag = 'div') => {
      const node = uiNode(tag);
      if (stripReplaceChildren) delete (node as { replaceChildren?: unknown }).replaceChildren;
      return node;
    },
    getElementById: (id: string) => {
      if (nullIds.includes(id)) return null;
      if (id === 'settings-scroll' && scrollNode !== undefined) return scrollNode;
      let node = nodes.get(id);
      if (node === undefined) {
        node = uiNode();
        nodes.set(id, node);
      }
      return node;
    },
  };
}

interface Call { readonly channel: string; readonly payload: unknown }

function makeCtx(doc: unknown, replies: Record<string, unknown | (() => unknown)>) {
  const calls: Call[] = [];
  const ctx = {
    doc,
    t: (key: string, params?: Record<string, unknown>) =>
      (params === undefined ? key : `${key}${JSON.stringify(params)}`),
    call: (channel: string, payload: unknown) => {
      calls.push({ channel, payload });
      if (!(channel in replies)) return null;
      const reply = replies[channel];
      const value = typeof reply === 'function' ? (reply as () => unknown)() : reply;
      if (value === null) return null;
      return Promise.resolve(value);
    },
    notify: () => undefined,
  };
  return { ctx, calls };
}

function find(root: any, id: string): any {
  if (root === null || root === undefined) return null;
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const hit = find(child, id);
    if (hit !== null) return hit;
  }
  return null;
}

function findAll(root: any, attr: string): any[] {
  const out: any[] = [];
  if (root === null || root === undefined) return out;
  if (root.attrs !== undefined && root.attrs[attr] !== undefined) out.push(root);
  for (const child of root.children ?? []) out.push(...findAll(child, attr));
  return out;
}

function textOf(root: any): string {
  if (root === null || root === undefined) return '';
  let out = typeof root.textContent === 'string' ? root.textContent : '';
  for (const child of root.children ?? []) out += textOf(child);
  return out;
}

const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });

async function setup(
  replies: Record<string, unknown | (() => unknown)>,
  scrollNode?: unknown,
  nullIds: readonly string[] = [],
  stripReplaceChildren = false,
) {
  const doc = makeDoc(scrollNode, nullIds, stripReplaceChildren);
  const { ctx, calls } = makeCtx(doc, replies);
  const installed = factory(ctx).install();
  await flush();
  const host = doc.getElementById('settings-scroll') as { children?: unknown[] };
  const section = host.children?.[0] ?? null;
  return { doc, calls, installed, section };
}

describe('auth panel · 装载与列表', () => {
  it('mounts one unavailable sentence when there is no bridge', async () => {
    const { installed, section, calls } = await setup({});
    expect(installed).toBe(true);
    expect(calls.map((call) => call.channel)).toEqual([CHANNELS.list]);
    expect(textOf(section)).toContain('settings.auth.title');
    expect(textOf(section)).toContain('settings.auth.error.unavailable');
  });

  it('returns false when the scroll host cannot take children', async () => {
    const { installed } = await setup({}, {});
    expect(installed).toBe(false);
  });

  it('paints one row per profile with name, domains, status, source and time', async () => {
    const { section } = await setup({ [CHANNELS.list]: { available: true, profiles: [PROFILE] } });
    const list = find(section, 'settings-auth-list');
    expect(list.children).toHaveLength(1);
    const row = textOf(list.children[0]);
    expect(row).toContain('example.com');
    expect(row).toContain('www.example.com');
    expect(row).toContain('settings.auth.status.imported');
    expect(row).toContain('settings.auth.source.manualImport');
    expect(row).toContain('2026-12-10T00:00:00.000Z');
  });

  it('shows the empty sentence when no profile is configured', async () => {
    const { section } = await setup({ [CHANNELS.list]: { available: true, profiles: [] } });
    expect(textOf(find(section, 'settings-auth-list'))).toContain('settings.auth.empty');
  });

  it('surfaces a stable failure code from LIST', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [], code: 'AUTH_VAULT_CORRUPT' },
    });
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.corrupt');
  });

  it('surfaces a build without the auth service', async () => {
    const { section } = await setup({ [CHANNELS.list]: { available: false, profiles: [] } });
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });
});

describe('auth panel · 两步导入', () => {
  const ticket = {
    ok: true,
    importId: '22222222-2222-3333-4444-555555555555',
    expiresAt: 1,
    domains: ['example.com', 'other.com'],
    stats: { parsed: 3, expiredDropped: 1, session: 0, httpOnly: 1, secure: 2 },
    fileBytes: 120,
  };

  it('imports, shows the ticket summary and the domain checkboxes', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: ticket,
    });
    find(section, 'settings-auth-import').click();
    await flush();
    expect(calls.some((call) => call.channel === CHANNELS.import)).toBe(true);
    const pending = find(section, 'settings-auth-pending');
    expect(pending.getAttribute('hidden')).toBe('false');
    expect(textOf(find(section, 'settings-auth-summary'))).toContain('settings.auth.summary');
    expect(findAll(section, 'data-auth-domain')).toHaveLength(2);
  });

  it('reports an import failure and keeps the pending box closed', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: { ok: false, code: 'AUTH_FILE_TOO_LARGE' },
    });
    find(section, 'settings-auth-import').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.fileTooLarge');
    expect(find(section, 'settings-auth-pending').getAttribute('hidden')).toBe('true');
  });

  it('sends only the checked domains on confirm', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: ticket,
      [CHANNELS.confirm]: { ok: true, profile: PROFILE, replaced: false },
    });
    find(section, 'settings-auth-import').click();
    await flush();
    const boxes = findAll(section, 'data-auth-domain');
    boxes[1].checked = false;
    find(section, 'settings-auth-confirm').click();
    await flush();
    const confirm = calls.find((call) => call.channel === CHANNELS.confirm);
    expect(confirm?.payload).toEqual({
      importId: ticket.importId,
      domains: ['example.com'],
    });
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.imported');
  });

  it('says so when the import replaced an existing profile', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: ticket,
      [CHANNELS.confirm]: { ok: true, profile: PROFILE, replaced: true },
    });
    find(section, 'settings-auth-import').click();
    await flush();
    find(section, 'settings-auth-confirm').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.replaced');
  });

  it('closes the ticket on a failed confirm and reports the code', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: ticket,
      [CHANNELS.confirm]: { ok: false, code: 'AUTH_TICKET_EXPIRED' },
    });
    find(section, 'settings-auth-import').click();
    await flush();
    find(section, 'settings-auth-confirm').click();
    await flush();
    expect(find(section, 'settings-auth-pending').getAttribute('hidden')).toBe('true');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.ticket');
  });

  it('cancels a pending import without calling anything', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: ticket,
    });
    find(section, 'settings-auth-import').click();
    await flush();
    find(section, 'settings-auth-cancel').click();
    await flush();
    expect(find(section, 'settings-auth-pending').getAttribute('hidden')).toBe('true');
    expect(calls.some((call) => call.channel === CHANNELS.confirm)).toBe(false);
  });
});

describe('auth panel · 两步删除', () => {
  it('arms on the first click and only deletes on the second', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [PROFILE] },
      [CHANNELS.remove]: { ok: true },
    });
    const row = find(section, 'settings-auth-list').children[0];
    row.children[row.children.length - 1].click();
    await flush();
    expect(calls.some((call) => call.channel === CHANNELS.remove)).toBe(false);

    const armed = find(section, 'settings-auth-list').children[0];
    armed.children[armed.children.length - 1].click();
    await flush();
    expect(calls.find((call) => call.channel === CHANNELS.remove)?.payload)
      .toEqual({ profileId: PROFILE.profileId });
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.deleted');
  });

  it('reports a failed delete', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [PROFILE] },
      [CHANNELS.remove]: { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' },
    });
    for (let round = 0; round < 2; round += 1) {
      const row = find(section, 'settings-auth-list').children[0];
      row.children[row.children.length - 1].click();
      await flush();
    }
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.notFound');
  });
});

describe('auth panel · 降级与失败路径', () => {
  it('falls back to the generic sentence for an unknown code', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [], code: 'AUTH_SOMETHING_NEW' },
    });
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.generic');
  });

  it('falls back to the imported status for an unknown validation status', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [{ ...PROFILE, validationStatus: 'brand-new' }] },
    });
    expect(textOf(find(section, 'settings-auth-list'))).toContain('settings.auth.status.imported');
  });

  it('appends the section when there is no cache anchor to insert before', async () => {
    const { installed, doc } = await setup({ [CHANNELS.list]: { available: true, profiles: [] } }, undefined, ['section-cache']);
    expect(installed).toBe(true);
    expect((doc.getElementById('settings-scroll') as { children: unknown[] }).children).toHaveLength(1);
  });

  it('reports a bridge that vanished between install and import', async () => {
    const { section } = await setup({ [CHANNELS.list]: { available: true, profiles: [] } });
    // 第二次调用（import）没有配置应答 → call 返回 null。
    find(section, 'settings-auth-import').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });

  it('reports a rejected import / confirm / list', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: () => Promise.reject(new Error('bridge down')),
      [CHANNELS.confirm]: () => Promise.reject(new Error('bridge down')),
      [CHANNELS.remove]: () => Promise.reject(new Error('bridge down')),
    });
    find(section, 'settings-auth-import').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });

  it('reports a rejected LIST on the first paint', async () => {
    const { section } = await setup({ [CHANNELS.list]: () => Promise.reject(new Error('bridge down')) });
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });

  it('reports a rejected confirm and keeps the ticket closed', async () => {
    const ticket = {
      ok: true,
      importId: '33333333-2222-3333-4444-555555555555',
      expiresAt: 1,
      domains: ['example.com'],
      stats: { parsed: 1, expiredDropped: 0, session: 0, httpOnly: 0, secure: 0 },
      fileBytes: 10,
    };
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: ticket,
      [CHANNELS.confirm]: () => Promise.reject(new Error('bridge down')),
    });
    find(section, 'settings-auth-import').click();
    await flush();
    find(section, 'settings-auth-confirm').click();
    await flush();
    expect(find(section, 'settings-auth-pending').getAttribute('hidden')).toBe('true');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });
});

describe('auth panel · 边界与兼容路径', () => {
  const ticket = {
    ok: true,
    importId: '44444444-2222-3333-4444-555555555555',
    expiresAt: 1,
    domains: ['example.com', 'other.com'],
    stats: { parsed: 2, expiredDropped: 0, session: 0, httpOnly: 0, secure: 0 },
    fileBytes: 40,
  };

  it('installs only once even when called again', async () => {
    const doc = makeDoc();
    const { ctx } = makeCtx(doc, { [CHANNELS.list]: { available: true, profiles: [] } });
    const panel = factory(ctx);
    expect(panel.install()).toBe(true);
    await flush();
    expect(panel.install()).toBe(true);
    expect((doc.getElementById('settings-scroll') as { children: unknown[] }).children).toHaveLength(1);
  });

  it('ignores a confirm click when no ticket is pending', async () => {
    const { section, calls } = await setup({ [CHANNELS.list]: { available: true, profiles: [] } });
    find(section, 'settings-auth-confirm').click();
    await flush();
    expect(calls.some((call) => call.channel === CHANNELS.confirm)).toBe(false);
  });

  it('reports a bridge that vanished before delete', async () => {
    const { section } = await setup({ [CHANNELS.list]: { available: true, profiles: [PROFILE] } });
    for (let round = 0; round < 2; round += 1) {
      const row = find(section, 'settings-auth-list').children[0];
      row.children[row.children.length - 1].click();
      await flush();
    }
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });

  it('clears containers that have no replaceChildren (older / fake DOM)', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.import]: ticket,
    }, undefined, [], true);
    find(section, 'settings-auth-import').click();
    await flush();
    expect(findAll(section, 'data-auth-domain')).toHaveLength(2);
  });
});
