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
  providers: 'ytvdlt:auth:provider:list',
  loginStart: 'ytvdlt:auth:login:start',
  loginComplete: 'ytvdlt:auth:login:complete',
  loginCancel: 'ytvdlt:auth:login:cancel',
  logout: 'ytvdlt:auth:logout',
};

let factory: (ctx: unknown) => { install: () => boolean };

beforeAll(async () => {
  const globals: UiGlobals = installUiGlobals({ bridge: null });
  // D-346: the sign-in view must boot first — the panel reads its factory off
  // the shared registry when it installs (same order as index.html).
  await loadUiModule('pages/settings/panels/auth-login-view.js', globals);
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

  it('D-371: says the credentials are gone when deleting an embedded account fails to clear its session', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [PROFILE] },
      [CHANNELS.remove]: { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED', profileRemoved: true },
    });
    for (let round = 0; round < 2; round += 1) {
      const row = find(section, 'settings-auth-list').children[0];
      row.children[row.children.length - 1].click();
      await flush();
    }
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.logoutPartial');
  });

  it('maps a session-clear failure code to its specific sentence when nothing was removed', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [PROFILE] },
      [CHANNELS.remove]: { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED' },
    });
    for (let round = 0; round < 2; round += 1) {
      const row = find(section, 'settings-auth-list').children[0];
      row.children[row.children.length - 1].click();
      await flush();
    }
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.sessionClear');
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

describe('auth panel · A3 应用内登录', () => {
  const EMBEDDED_PROFILE = {
    ...PROFILE,
    providerId: 'demo-site',
    source: 'embedded-login',
    validationStatus: 'verified',
  };
  const EXPIRED_PROFILE = { ...EMBEDDED_PROFILE, validationStatus: 'expired' };
  const PROVIDERS = [
    { providerId: 'demo-site', displayName: 'Demo Site', loginMode: 'embedded-session', supportsEmbeddedLogin: true },
    { providerId: 'manual-site', displayName: 'Manual Site', loginMode: 'manual-only', supportsEmbeddedLogin: false },
  ];

  it('says honestly that no site supports in-app sign-in yet', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: [] },
    });
    expect(textOf(find(section, 'settings-auth-providers'))).toContain('settings.auth.loginNone');
    expect(findAll(section, 'data-auth-login')).toHaveLength(0);
  });

  it('offers a sign-in button only for a provider that allows embedded login', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
    });
    const buttons = findAll(section, 'data-auth-login');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-auth-login')).toBe('demo-site');
    expect(textOf(find(section, 'settings-auth-providers'))).toContain('settings.auth.manualOnly');
  });

  it('starts a login, shows the in-progress box, then finishes it', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginComplete]: {
        ok: true, profile: EMBEDDED_PROFILE, replaced: false,
        validationStatus: 'verified', exported: 2,
        dropped: { expired: 0, malformed: 0, outsideOrigins: 1, duplicates: 0 },
      },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    expect(calls.find((call) => call.channel === CHANNELS.loginStart)?.payload)
      .toEqual({ providerId: 'demo-site' });
    const box = find(section, 'settings-auth-login-box');
    expect(box.getAttribute('hidden')).toBe('false');
    expect(textOf(find(section, 'settings-auth-login-state'))).toContain('settings.auth.loginAwaiting');

    find(section, 'settings-auth-login-finish').click();
    await flush();
    expect(calls.find((call) => call.channel === CHANNELS.loginComplete)?.payload)
      .toEqual({ providerId: 'demo-site' });
    expect(box.getAttribute('hidden')).toBe('true');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.loginDone');
  });

  it('keeps the box open when the login is simply not finished yet', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginComplete]: { ok: false, code: 'AUTH_LOGIN_NO_CREDENTIALS' },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    find(section, 'settings-auth-login-finish').click();
    await flush();
    expect(find(section, 'settings-auth-login-box').getAttribute('hidden')).toBe('false');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.noCredentials');
  });

  it('drops the box when the window is already gone', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginComplete]: { ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    find(section, 'settings-auth-login-finish').click();
    await flush();
    expect(find(section, 'settings-auth-login-box').getAttribute('hidden')).toBe('true');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.loginNotActive');
  });

  it('reports a refused start, and cancel does nothing without an open login', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: false, code: 'AUTH_LOGIN_ACTIVE' },
      [CHANNELS.loginCancel]: { ok: true },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.loginActive');
    expect(find(section, 'settings-auth-login-box').getAttribute('hidden')).toBe('true');
    find(section, 'settings-auth-login-cancel').click();
    await flush();
    expect(calls.some((call) => call.channel === CHANNELS.loginCancel)).toBe(false);
  });

  it('cancels an open login through the main process', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginCancel]: { ok: true },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    find(section, 'settings-auth-login-cancel').click();
    await flush();
    expect(calls.find((call) => call.channel === CHANNELS.loginCancel)?.payload)
      .toEqual({ providerId: 'demo-site' });
    expect(find(section, 'settings-auth-login-box').getAttribute('hidden')).toBe('true');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.loginCanceled');
  });

  it('D-371: keeps the login box open when cancel fails so the user can retry', async () => {
    let cancelAttempt = 0;
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginCancel]: () => {
        cancelAttempt += 1;
        return cancelAttempt === 1
          ? { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED' }
          : { ok: true };
      },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    expect(find(section, 'settings-auth-login-box').getAttribute('hidden')).toBe('false');
    find(section, 'settings-auth-login-cancel').click();
    await flush();
    // The failed clear is not a successful cancel: box stays, error is shown.
    expect(find(section, 'settings-auth-login-box').getAttribute('hidden')).toBe('false');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.sessionClear');
    // Retry uses the same provider id and this time closes the box.
    find(section, 'settings-auth-login-cancel').click();
    await flush();
    expect(calls.filter((call) => call.channel === CHANNELS.loginCancel)).toHaveLength(2);
    expect(find(section, 'settings-auth-login-box').getAttribute('hidden')).toBe('true');
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.loginCanceled');
  });

  it('shows the source, the expiry hint and the account actions of an embedded profile', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [EXPIRED_PROFILE] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.logout]: { ok: true },
    });
    const row = find(section, 'settings-auth-list').children[0];
    const text = textOf(row);
    expect(text).toContain('settings.auth.source.embeddedLogin');
    expect(text).toContain('settings.auth.status.expired');
    expect(text).toContain('settings.auth.expiredHint');
    // 删除按钮仍然是这一行最后一个子节点（两步删除的既有约定）。
    expect(row.children[row.children.length - 1].getAttribute('data-auth-remove'))
      .toBe(EXPIRED_PROFILE.profileId);
    expect(findAll(section, 'data-auth-relogin')).toHaveLength(1);

    findAll(section, 'data-auth-logout')[0].click();
    await flush();
    expect(calls.find((call) => call.channel === CHANNELS.logout)?.payload)
      .toEqual({ profileId: EXPIRED_PROFILE.profileId });
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.loggedOut');
  });

  it('never offers sign-out for a manually imported account', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [PROFILE] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
    });
    expect(findAll(section, 'data-auth-logout')).toHaveLength(0);
    expect(findAll(section, 'data-auth-relogin')).toHaveLength(0);
  });

  it('says so when the credentials are gone but the session could not be cleared', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [EMBEDDED_PROFILE] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.logout]: { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED', profileRemoved: true },
    });
    findAll(section, 'data-auth-logout')[0].click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.logoutPartial');
  });

  it('re-logs in an embedded account with its provider id', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [EMBEDDED_PROFILE] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
    });
    findAll(section, 'data-auth-relogin')[0].click();
    await flush();
    expect(calls.find((call) => call.channel === CHANNELS.loginStart)?.payload)
      .toEqual({ providerId: 'demo-site' });
  });
});

describe('auth panel · A3 降级与兜底路径', () => {
  const EMBEDDED = {
    ...PROFILE,
    providerId: 'demo-site',
    source: 'embedded-login',
    validationStatus: 'verified',
  };
  const PROVIDERS = [
    { providerId: 'demo-site', displayName: 'Demo Site', loginMode: 'embedded-session', supportsEmbeddedLogin: true },
    { providerId: 'manual-site', displayName: 'Manual Site', loginMode: 'manual-only', supportsEmbeddedLogin: false },
  ];

  it('paints nothing when the provider channel is unavailable', async () => {
    const { section } = await setup({ [CHANNELS.list]: { available: true, profiles: [] } });
    // providers 通道没有应答 → call 返回 null → 不画任何东西，也不谎报「已接入」。
    expect(find(section, 'settings-auth-providers').children).toHaveLength(0);
  });

  it('falls back to the provider id when the reply carries no display name', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    expect(textOf(find(section, 'settings-auth-login-state'))).toContain('demo-site');
  });

  it('reports a bridge that vanished before finish, cancel and logout', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [EMBEDDED] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      // loginComplete / loginCancel / logout 都没有应答 → call 返回 null。
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    find(section, 'settings-auth-login-finish').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
    find(section, 'settings-auth-login-cancel').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
    findAll(section, 'data-auth-logout')[0].click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });

  it('ignores a finish click when no login is in progress', async () => {
    const { section, calls } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginComplete]: { ok: true },
    });
    find(section, 'settings-auth-login-finish').click();
    await flush();
    expect(calls.some((call) => call.channel === CHANNELS.loginComplete)).toBe(false);
  });

  it('falls back to the generic sentence for an unknown login code', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginComplete]: { ok: false, code: 'AUTH_SOMETHING_NEW' },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    find(section, 'settings-auth-login-finish').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.generic');
  });

  it('reports a reply that carries no code at all', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginComplete]: { ok: false },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    find(section, 'settings-auth-login-finish').click();
    await flush();
    expect(textOf(find(section, 'settings-auth-note'))).toContain('settings.auth.error.unavailable');
  });

  it('paints the provider list on a DOM without replaceChildren', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
    }, undefined, [], true);
    expect(findAll(section, 'data-auth-provider')).toHaveLength(2);
  });
});

/**
 * D-352 · 「设置里永远显示登录」的回归防线。
 *
 * 业主真机反馈：不论有没有登录，网站那一行永远只有「登录」，看不出账号到底有没有
 * 生效。网站列表来自注册表、登录状态来自 Profile 列表，两条异步链互不相识——
 * 于是行文案恒为「登录」。这里钉住三件事：未登录行说未登录、已登录行说已登录
 * 并把按钮改成「重新登录」、登录成功后同一行立刻变过来（不需要手动刷新页面）。
 */
describe('auth panel · D-352 每个网站的登录状态', () => {
  const EMBEDDED = {
    ...PROFILE,
    providerId: 'demo-site',
    displayName: 'Demo Site',
    source: 'embedded-login',
    validationStatus: 'verified',
  };
  const PROVIDERS = [
    { providerId: 'demo-site', displayName: 'Demo Site', loginMode: 'embedded-session', supportsEmbeddedLogin: true },
    { providerId: 'manual-site', displayName: 'Manual Site', loginMode: 'manual-only', supportsEmbeddedLogin: false },
  ];

  function providerRow(section: unknown, providerId: string) {
    return findAll(section, 'data-auth-provider')
      .find((node) => node.getAttribute('data-auth-provider') === providerId);
  }

  it('says "not signed in" and offers 登录 when the site has no profile', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
    });
    const row = providerRow(section, 'demo-site');
    expect(findAll(row, 'data-auth-state')[0]?.getAttribute('data-auth-state')).toBe('signed-out');
    expect(textOf(row)).toContain('settings.auth.providerSignedOut');
    expect(findAll(row, 'data-auth-login')[0]?.textContent).toBe('settings.auth.login');
  });

  it('says "signed in: <name>" and offers 重新登录 once a profile exists', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [EMBEDDED] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
    });
    const row = providerRow(section, 'demo-site');
    expect(findAll(row, 'data-auth-state')[0]?.getAttribute('data-auth-state')).toBe('signed-in');
    expect(textOf(row)).toContain('settings.auth.providerSignedIn');
    expect(textOf(row)).toContain('Demo Site');
    expect(findAll(row, 'data-auth-login')[0]?.textContent).toBe('settings.auth.relogin');
  });

  it('flags an expired profile in the same line', async () => {
    const { section } = await setup({
      [CHANNELS.list]: { available: true, profiles: [{ ...EMBEDDED, validationStatus: 'expired' }] },
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
    });
    expect(textOf(providerRow(section, 'demo-site'))).toContain('settings.auth.providerExpired');
  });

  it('flips the row to "signed in" right after a successful finish', async () => {
    let signedIn = false;
    const { section } = await setup({
      // The panel refreshes after a completed login, so the second LIST call
      // already sees the saved profile — the row must follow it without a
      // page reload.
      [CHANNELS.list]: () => ({ available: true, profiles: signedIn ? [EMBEDDED] : [] }),
      [CHANNELS.providers]: { available: true, providers: PROVIDERS },
      [CHANNELS.loginStart]: { ok: true, provider: PROVIDERS[0] },
      [CHANNELS.loginComplete]: {
        ok: true, profile: EMBEDDED, replaced: false, validationStatus: 'verified', exported: 2,
        dropped: { expired: 0, malformed: 0, outsideOrigins: 0, duplicates: 0 },
      },
    });
    findAll(section, 'data-auth-login')[0].click();
    await flush();
    signedIn = true;
    find(section, 'settings-auth-login-finish').click();
    await flush();
    const row = providerRow(section, 'demo-site');
    expect(textOf(row)).toContain('settings.auth.providerSignedIn');
    expect(findAll(row, 'data-auth-login')[0]?.textContent).toBe('settings.auth.relogin');
  });
});
