import '../network/secureRandom';
import nacl from 'tweetnacl';
import {argon2idAsync} from '@noble/hashes/argon2.js';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils.js';
import type Argon2 from 'react-native-argon2';
import {hasLoneSurrogate} from '../cloud/cloudCrypto';
import {parseSecretHash} from './locks';

export const SECRET_KDF = {m: 19456, t: 2, p: 1} as const;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const MAXMEM = 2 ** 27;
const CHECK_SECRET = 'Plural Star lock check ✦ 2026';
const CHECK_SALT_HEX = '506c7572616c537461724c6f636b2131';
const CHECK_HASH_HEX = '26bd6eb249a05687a86814f37334acc597fae2c29ec652cd4c0fd71397a7b4ed';
const NATIVE_TIMEOUT_MS = 20000;

type KdfParams = {m: number; t: number; p: number};

let nativeCheck: Promise<boolean> | null = null;

const nativeArgon2 = async (secret: string, salt: Uint8Array, params: KdfParams): Promise<Uint8Array | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const argon2: typeof Argon2 = require('react-native-argon2').default;
    const out = await Promise.race([
      argon2(secret, bytesToHex(salt), {
        mode: 'argon2id',
        iterations: params.t,
        memory: params.m,
        parallelism: params.p,
        hashLength: HASH_BYTES,
        saltEncoding: 'hex',
      }),
      new Promise<null>(resolve => (timer = setTimeout(() => resolve(null), NATIVE_TIMEOUT_MS))),
    ]);
    if (!out || typeof out.rawHash !== 'string') return null;
    const bytes = hexToBytes(out.rawHash);
    return bytes.length === HASH_BYTES ? bytes : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const nativeTrusted = (): Promise<boolean> => {
  if (!nativeCheck) {
    nativeCheck = nativeArgon2(CHECK_SECRET, hexToBytes(CHECK_SALT_HEX), SECRET_KDF).then(out => !!out && bytesToHex(out) === CHECK_HASH_HEX);
  }
  return nativeCheck;
};

const derive = async (secret: string, salt: Uint8Array, params: KdfParams): Promise<Uint8Array> => {
  if (!hasLoneSurrogate(secret) && (await nativeTrusted())) {
    const fast = await nativeArgon2(secret, salt, params);
    if (fast) return fast;
  }
  return argon2idAsync(utf8ToBytes(secret), salt, {m: params.m, t: params.t, p: params.p, dkLen: HASH_BYTES, maxmem: MAXMEM, asyncTick: 20});
};

export const hashSecret = async (secret: string): Promise<string> => {
  const salt = nacl.randomBytes(SALT_BYTES);
  const hash = await derive(secret, salt, SECRET_KDF);
  return ['argon2id', SECRET_KDF.m, SECRET_KDF.t, SECRET_KDF.p, bytesToHex(salt), bytesToHex(hash)].join(':');
};

export const verifySecret = async (secret: string, stored: string): Promise<boolean> => {
  const parts = parseSecretHash(stored);
  if (!parts) return false;
  const got = await derive(secret, hexToBytes(parts.salt), parts);
  return nacl.verify(got, hexToBytes(parts.hash));
};

export const checkSecret = async (input: string, hash?: string, legacy?: string): Promise<boolean> => {
  try {
    if (hash && parseSecretHash(hash)) return await verifySecret(input, hash);
    return !!legacy && input === legacy;
  } catch {
    return false;
  }
};

export const migrateSecret = async (hash?: string, legacy?: string): Promise<string | undefined> =>
  hash && parseSecretHash(hash) ? hash : legacy ? hashSecret(legacy) : undefined;

export const nextSecretHash = async (on: boolean, typed: string, hash?: string, legacy?: string): Promise<string | undefined> =>
  !on ? undefined : typed ? hashSecret(typed) : migrateSecret(hash, legacy);
