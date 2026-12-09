const STAMPS = 'changedAt';

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const stampsOf = (v: Fields): Record<string, number> => {
  const raw = v[STAMPS];
  const out: Record<string, number> = {};
  if (!isFields(raw)) return out;
  for (const [k, t] of Object.entries(raw)) {
    if (typeof t === 'number' && Number.isFinite(t)) out[k] = t;
  }
  return out;
};

export const stampSettings = <T extends object>(prev: T | null | undefined, next: T, now: number = Date.now()): T => {
  const before: Fields = isFields(prev) ? prev : {};
  const after = next as Fields;
  const stamps = {...stampsOf(before), ...stampsOf(after)};
  let changed = false;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k === STAMPS || same(before[k], after[k])) continue;
    stamps[k] = now;
    changed = true;
  }
  return changed ? ({...next, [STAMPS]: stamps} as T) : next;
};

export const mergeSettingsRaw = (incomingRaw: string, localRaw: string | null): string => {
  if (localRaw == null) return incomingRaw;
  let local: unknown;
  let incoming: unknown;
  try {
    local = JSON.parse(localRaw);
    incoming = JSON.parse(incomingRaw);
  } catch {
    return incomingRaw;
  }
  if (!isFields(local) || !isFields(incoming)) return incomingRaw;
  const mine: Fields = local;
  const theirs: Fields = incoming;
  const localStamps = stampsOf(mine);
  const incomingStamps = stampsOf(theirs);
  const out: Fields = {};
  const stamps: Record<string, number> = {};
  let tookLocal = false;
  for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    if (k === STAMPS) continue;
    const lt = localStamps[k] ?? 0;
    const it = incomingStamps[k] ?? 0;
    const from: Fields = lt > it ? mine : theirs;
    if (from === mine && !same(mine[k], theirs[k])) tookLocal = true;
    if (k in from) out[k] = from[k];
    const t = Math.max(lt, it);
    if (t > 0) stamps[k] = t;
  }
  if (!tookLocal) return incomingRaw;
  out[STAMPS] = stamps;
  return JSON.stringify(out);
};
