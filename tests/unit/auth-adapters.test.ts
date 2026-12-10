/**
 * D-342 · A1 两个 Electron 适配器的契约测试。
 *
 * 这两个文件是整个认证链路里唯一 `import 'electron'` 的地方，所以它们的覆盖
 * 只能靠 mock。断言的是**契约**而不是实现细节：
 *   - `safe-storage.ts` 只用 Electron 45 推荐的异步三件套，**永不**调用已
 *     `@deprecated` 的同步 API，也**永不**调用 `setUsePlainTextEncryption()`
 *     （那就是「静默降级明文」的入口）；
 *   - `auth-file-picker.ts` 的读取是**有界**的：即使文件在 stat 之后变大，
 *     也越不过 `AUTH_LIMITS.maxFileBytes`；路径从不离开适配器。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dialog, safeStorage } from 'electron';
import { open } from 'node:fs/promises';
import { AUTH_LIMITS } from '../../apps/desktop/src/main/auth/auth-constants.js';
import { createSafeStoragePort } from '../../apps/desktop/src/main/adapters/safe-storage.js';
import { createAuthFilePicker } from '../../apps/desktop/src/main/adapters/auth-file-picker.js';

vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (plain: string) => Buffer.from(`enc:${plain}`)),
    decryptStringAsync: vi.fn(async () => ({ result: 'plain', shouldReEncrypt: true })),
    // 以下四个在 Electron 45 里要么已 @deprecated，要么是明文降级入口：必须零调用。
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
    setUsePlainTextEncryption: vi.fn(),
    getSelectedStorageBackend: vi.fn(),
  },
  dialog: { showOpenDialog: vi.fn() },
}));

vi.mock('node:fs/promises', () => ({ open: vi.fn() }));

interface FakeHandle {
  stat: () => Promise<{ isFile: () => boolean }>;
  read: (
    buffer: Buffer, offset: number, length: number, position: number,
  ) => Promise<{ bytesRead: number }>;
  close: () => Promise<void>;
}

function handleOf(options: { isFile?: boolean; fill?: 'all' | 'none' | 'throw'; statThrows?: boolean } = {}): {
  handle: FakeHandle;
  closed: () => number;
} {
  let closed = 0;
  const handle: FakeHandle = {
    stat: async () => {
      if (options.statThrows === true) throw new Error('EACCES');
      return { isFile: () => options.isFile !== false };
    },
    read: async (buffer, offset, length) => {
      if (options.fill === 'throw') throw new Error('EIO');
      if (options.fill === 'none') return { bytesRead: 0 };
      buffer.fill(0x61, offset, offset + length);
      return { bytesRead: length };
    },
    close: async () => { closed += 1; },
  };
  return { handle, closed: () => closed };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('safe-storage adapter', () => {
  it('uses only the async safeStorage trio', async () => {
    const port = createSafeStoragePort();
    expect(await port.isAvailable()).toBe(true);
    expect(safeStorage.isAsyncEncryptionAvailable).toHaveBeenCalledTimes(1);

    const cipher = await port.encrypt('secret');
    expect(safeStorage.encryptStringAsync).toHaveBeenCalledWith('secret');
    expect(Buffer.from(cipher).toString()).toBe('enc:secret');

    const decrypted = await port.decrypt(cipher);
    expect(safeStorage.decryptStringAsync).toHaveBeenCalledTimes(1);
    expect(decrypted).toEqual({ value: 'plain', shouldReEncrypt: true });
  });

  it('never touches the deprecated sync APIs or the plaintext downgrade', async () => {
    const port = createSafeStoragePort();
    await port.isAvailable();
    await port.encrypt('x');
    await port.decrypt(new Uint8Array([1]));
    const mocked = safeStorage as unknown as Record<string, ReturnType<typeof vi.fn>>;
    expect(mocked['isEncryptionAvailable']).not.toHaveBeenCalled();
    expect(mocked['encryptString']).not.toHaveBeenCalled();
    expect(mocked['decryptString']).not.toHaveBeenCalled();
    expect(mocked['setUsePlainTextEncryption']).not.toHaveBeenCalled();
    expect(mocked['getSelectedStorageBackend']).not.toHaveBeenCalled();
  });
});

describe('auth file picker adapter', () => {
  it('reports a canceled dialog without touching the filesystem', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] } as never);
    expect(await createAuthFilePicker().pick()).toEqual({
      canceled: true, code: '', bytes: new Uint8Array(0),
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses a non-.txt path before opening it', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false, filePaths: ['C:/secrets/cookies.json'],
    } as never);
    const result = await createAuthFilePicker().pick();
    expect(result.code).toBe('AUTH_FILE_NOT_FOUND');
    expect(open).not.toHaveBeenCalled();
  });

  it('maps an unopenable file and a non-file to AUTH_FILE_NOT_FOUND', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false, filePaths: ['C:/x/cookies.txt'],
    } as never);
    vi.mocked(open).mockRejectedValueOnce(new Error('EACCES') as never);
    expect((await createAuthFilePicker().pick()).code).toBe('AUTH_FILE_NOT_FOUND');

    const { handle } = handleOf({ isFile: false });
    vi.mocked(open).mockResolvedValueOnce(handle as never);
    expect((await createAuthFilePicker().pick()).code).toBe('AUTH_FILE_NOT_FOUND');
  });

  it('returns the bytes and always closes the handle', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false, filePaths: ['C:/x/cookies.txt'],
    } as never);
    const { handle, closed } = handleOf({ fill: 'none' });
    vi.mocked(open).mockResolvedValueOnce(handle as never);
    const result = await createAuthFilePicker().pick();
    expect(result.canceled).toBe(false);
    expect(result.code).toBe('');
    expect(result.bytes.byteLength).toBe(0);
    expect(closed()).toBe(1);
  });

  it('rejects a file that grew past the limit — the bound is the read, not stat', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false, filePaths: ['C:/x/cookies.txt'],
    } as never);
    // stat 报的是「很小」，但读起来填满整个缓冲区：事前 stat 拦不住，只有有界读取能拦。
    const { handle, closed } = handleOf({ fill: 'all' });
    vi.mocked(open).mockResolvedValueOnce(handle as never);
    const result = await createAuthFilePicker().pick();
    expect(result.code).toBe('AUTH_FILE_TOO_LARGE');
    expect(result.bytes.byteLength).toBe(0);
    expect(closed()).toBe(1);
    expect(AUTH_LIMITS.maxFileBytes).toBe(10 * 1024 * 1024);
  });

  it('maps a read failure to AUTH_FILE_NOT_FOUND and still closes', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false, filePaths: ['C:/x/cookies.txt'],
    } as never);
    const { handle, closed } = handleOf({ fill: 'throw' });
    vi.mocked(open).mockResolvedValueOnce(handle as never);
    expect((await createAuthFilePicker().pick()).code).toBe('AUTH_FILE_NOT_FOUND');
    expect(closed()).toBe(1);
  });
});
