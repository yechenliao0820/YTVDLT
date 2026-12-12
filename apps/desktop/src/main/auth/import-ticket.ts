/**
 * A1 · 导入票据（D-342）。
 *
 * 两步导入的中间态。票据只驻留主进程内存，**不落盘**：任务书要求「导入暂存文件
 * 必须放在受控的 auth-work 子目录并在消费/失败/过期后清理」，本实现选择更严格的一档
 * ——票据期内凭据根本不写出磁盘，因此不存在可被恢复 / 同步 / 取证的暂存文件。
 *
 * 三条硬约束：TTL、单次消费、绑定发起导入的 webContents。
 */
import { AUTH_ID_RE, AUTH_LIMITS, type AuthCode } from './auth-constants.js';
import type { CookieParseStats, ParsedCookie } from './cookie-parse.js';

export interface ImportTicket {
  readonly importId: string;
  /** 发起导入的 webContents id；消费时必须一致。 */
  readonly senderId: number;
  readonly expiresAt: number;
  readonly cookies: readonly ParsedCookie[];
  readonly domains: readonly string[];
  readonly stats: CookieParseStats;
}

export type TicketResult<T> =
  | { ok: true; readonly value: T }
  | { ok: false; readonly code: AuthCode };

export interface ImportTicketStore {
  issue(
    senderId: number,
    nowEpochMs: number,
    payload: {
      readonly cookies: readonly ParsedCookie[];
      readonly domains: readonly string[];
      readonly stats: CookieParseStats;
    },
  ): TicketResult<ImportTicket>;
  consume(importId: string, senderId: number, nowEpochMs: number): TicketResult<ImportTicket>;
  /** 丢弃所有已过期票据；返回丢弃数量。启动与每次签发前都会跑。 */
  sweep(nowEpochMs: number): number;
  size(): number;
}

export function createImportTicketStore(deps: {
  readonly newId: () => string;
}): ImportTicketStore {
  const live = new Map<string, ImportTicket>();

  const sweep = (nowEpochMs: number): number => {
    let dropped = 0;
    for (const [importId, ticket] of [...live]) {
      if (ticket.expiresAt <= nowEpochMs) {
        live.delete(importId);
        dropped += 1;
      }
    }
    return dropped;
  };

  return {
    issue(senderId, nowEpochMs, payload) {
      sweep(nowEpochMs);
      const importId = deps.newId();
      // 主进程颁发，形状必须可控；生成器异常时宁可拒绝也不签发一个可预测的 id。
      if (!AUTH_ID_RE.test(importId)) return { ok: false, code: 'AUTH_TICKET_INVALID' };
      if (live.size >= AUTH_LIMITS.maxLiveTickets) {
        // 淘汰最旧的一张：Map 按插入序迭代，一次误点不会把名额永久占满。
        const oldest = live.keys().next();
        if (!oldest.done) live.delete(oldest.value);
      }
      const ticket: ImportTicket = {
        importId,
        senderId,
        expiresAt: nowEpochMs + AUTH_LIMITS.importTicketTtlMs,
        cookies: payload.cookies,
        domains: payload.domains,
        stats: payload.stats,
      };
      live.set(importId, ticket);
      return { ok: true, value: ticket };
    },

    consume(importId, senderId, nowEpochMs) {
      const ticket = live.get(importId);
      if (ticket === undefined) return { ok: false, code: 'AUTH_TICKET_INVALID' };
      // 票据不属于这个 webContents：拒绝，但**不销毁**——否则别的窗口可以靠猜 id
      // 把别人的导入流程打掉。真正的防线仍是 bootstrap 的 sender 信任门。
      if (ticket.senderId !== senderId) {
        return { ok: false, code: 'AUTH_TICKET_SENDER_MISMATCH' };
      }
      // 单次消费：无论成败都先摘除，过期与成功走同一条路。
      live.delete(importId);
      if (ticket.expiresAt <= nowEpochMs) return { ok: false, code: 'AUTH_TICKET_EXPIRED' };
      return { ok: true, value: ticket };
    },

    sweep,
    size: () => live.size,
  };
}
