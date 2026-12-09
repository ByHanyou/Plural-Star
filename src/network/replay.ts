import { logError } from '../utils/log';
import type { StorageAdapter } from './adapters';
import { REPLAY_SEEN_KEY } from './types';

export const REPLAY_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
const PER_SENDER_MAX = 2000;
const TOTAL_MAX = 10000;
const PERSIST_DELAY_MS = 2000;
const MID_MAX_CHARS = 32;

type StoredSeen = Record<string, [string, number][]>;

export class ReplayGuard {
  private seen = new Map<string, Map<string, number>>();
  private total = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly storage: StorageAdapter) {}

  async load(): Promise<void> {
    const stored = await this.storage.get<StoredSeen>(REPLAY_SEEN_KEY, null);
    this.seen = new Map();
    this.total = 0;
    if (!stored || typeof stored !== 'object') return;
    const now = Date.now();
    for (const [peerId, entries] of Object.entries(stored)) {
      if (!Array.isArray(entries)) continue;
      const list = new Map<string, number>();
      for (const entry of entries) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'number') continue;
        const expiresAt = entry[1] * 1000;
        if (expiresAt > now) list.set(entry[0], expiresAt);
      }
      if (list.size === 0) continue;
      this.seen.set(peerId, list);
      this.total += list.size;
    }
    this.trimTotal();
  }

  accept(peerId: string, mid: string, sentAt: number): boolean {
    const now = Date.now();
    if (!mid || mid.length > MID_MAX_CHARS || !Number.isSafeInteger(sentAt) || now - sentAt > REPLAY_WINDOW_MS) return false;
    let list = this.seen.get(peerId);
    if (list?.has(mid)) return false;
    if (!list) {
      list = new Map();
      this.seen.set(peerId, list);
    }
    list.set(mid, Math.max(now, sentAt) + REPLAY_WINDOW_MS);
    this.total++;
    for (const [oldMid, expiresAt] of list) {
      if (expiresAt > now && list.size <= PER_SENDER_MAX) break;
      list.delete(oldMid);
      this.total--;
    }
    this.trimTotal();
    this.persistSoon();
    return true;
  }

  async reset(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.seen = new Map();
    this.total = 0;
    await this.storage.remove(REPLAY_SEEN_KEY);
  }

  private trimTotal(): void {
    while (this.total > TOTAL_MAX) {
      let largest: [string, Map<string, number>] | null = null;
      for (const pair of this.seen) {
        if (!largest || pair[1].size > largest[1].size) largest = pair;
      }
      if (!largest) return;
      const oldest = largest[1].keys().next();
      if (oldest.done) return;
      largest[1].delete(oldest.value);
      this.total--;
      if (largest[1].size === 0) this.seen.delete(largest[0]);
    }
  }

  private persistSoon(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.persist().catch(e => logError('network', e));
    }, PERSIST_DELAY_MS);
  }

  private persist(): Promise<void> {
    const out: StoredSeen = {};
    for (const [peerId, list] of this.seen) {
      if (list.size > 0) out[peerId] = [...list].map(([mid, expiresAt]) => [mid, Math.ceil(expiresAt / 1000)]);
    }
    return this.storage.set(REPLAY_SEEN_KEY, out);
  }
}
