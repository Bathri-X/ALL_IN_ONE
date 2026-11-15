import type { LockCheck, LockKey, LockStore } from '../core/locks';
import { rpc } from '../core/supabase';

/** Production lock store: lock_check() in Postgres validates the session and slides the idle timeout. */
export const dbLockStore: LockStore = {
  async check(userId: string, page: LockKey, tokenHash: string | null): Promise<LockCheck> {
    const r = await rpc<string>('lock_check', { p_user: userId, p_page: page, p_token_hash: tokenHash });
    return r === 'open' || r === 'ok' ? r : 'locked';
  },
};
