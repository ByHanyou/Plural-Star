const HASH_FORMAT = /^argon2id:(\d{1,6}):(\d{1,2}):(\d):([0-9a-f]{32}):([0-9a-f]{64})$/;

export interface SecretHashParts {
  m: number;
  t: number;
  p: number;
  salt: string;
  hash: string;
}

export const parseSecretHash = (v: unknown): SecretHashParts | null => {
  if (typeof v !== 'string') return null;
  const match = HASH_FORMAT.exec(v);
  if (!match) return null;
  const m = Number(match[1]);
  const t = Number(match[2]);
  const p = Number(match[3]);
  if (p < 1 || p > 4 || t < 1 || t > 10 || m < 8 * p || m > 65536) return null;
  return {m, t, p, salt: match[4], hash: match[5]};
};

export const secretSet = (hash?: string, legacy?: string): boolean => !!parseSecretHash(hash) || !!legacy;

export const entryLocked = (e: {password?: string; passwordHash?: string; locked?: boolean}): boolean =>
  !!e.locked || secretSet(e.passwordHash, e.password);
