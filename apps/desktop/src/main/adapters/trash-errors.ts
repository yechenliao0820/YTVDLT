/**
 * Trash error classification shared by the pre-flight gate and the executor
 * (D-317 · S9). Kept in its own module so trash-preflight.ts and
 * local-file-status-port.ts can both use it without importing each other.
 */

/**
 * Electron's `shell.trashItem` can reject with an OS error whose `code` is
 * absent. Only an explicit not-found errno / Windows shell code counts as
 * "already gone"; permission, sharing-violation and unknown errors stay errors.
 */
export function classifyTrashError(error: unknown): 'missing' | 'error' {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const text = error instanceof Error ? error.message : String(error);
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
  if (/\bENOENT\b/.test(text) || /\bERROR_FILE_NOT_FOUND\b/.test(text)) return 'missing';
  return 'error';
}

export function reasonOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code !== '' ? `${code}: ${text}` : text;
}

/** The real errno of a filesystem error, `UNKNOWN` when the code is absent. */
export function errnoOf(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code !== '' ? code : 'UNKNOWN';
}

/** D-204-style reason detail: the real errno plus the OS message. */
export function errnoDetail(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  const code = errnoOf(error);
  return code !== 'UNKNOWN' && !detail.includes(code) ? `${code}: ${detail}` : detail;
}
