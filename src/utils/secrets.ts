import '../network/secureRandom';
import nacl from 'tweetnacl';
import {argon2idAsync} from '@noble/hashes/argon2.js';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils.js';
import type Argon2 from 'react-native-argon2';
import {hasLoneSurrogate} from '../cloud/cloudCrypto';
import {concatBytes, decodeBase64, decodeUTF8, encodeBase64, encodeUTF8} from '../network/bytes';
import {parseSecretHash} from './locks';

export const SECRET_KDF = {m: 19456, t: 2, p: 1} as const;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const MAXMEM = 2 ** 27;
const CHECK_SECRET = 'Plural Star lock check ✦ 2026';
const CHECK_SALT_HEX = '506c7572616c537461724c6f636b2131';
const CHECK_HASH_HEX = '26bd6eb249a05687a86814f37334acc597fae2c29ec652cd4c0fd71397a7b4ed';
const NATIVE_TIMEOUT_MS = 20000;
const SEALED_FORMAT = /^argon2id:(\d{1,6}):(\d{1,2}):(\d):([0-9a-f]{32}):([A-Za-z0-9+/]+={0,2})$/;
const SEAL_LABEL = 'Plural Star sealed entry';
const SEAL_NONCE_LABEL = 'Plural Star sealed nonce';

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

const sealKey = (hash: Uint8Array): Uint8Array =>
  nacl.hash(concatBytes(utf8ToBytes(SEAL_LABEL), hash)).subarray(0, nacl.secretbox.keyLength);

export const sealWithSecretHash = (stored: string | undefined, text: string): string | undefined => {
  const parts = parseSecretHash(stored);
  if (!parts) return undefined;
  const key = sealKey(hexToBytes(parts.hash));
  const plain = decodeUTF8(text);
  const nonce = nacl.hash(concatBytes(utf8ToBytes(SEAL_NONCE_LABEL), key, plain)).subarray(0, nacl.secretbox.nonceLength);
  const box = nacl.secretbox(plain, nonce, key);
  return ['argon2id', parts.m, parts.t, parts.p, parts.salt, encodeBase64(concatBytes(nonce, box))].join(':');
};

export const openWithSecret = async (secret: string, sealed: string | undefined): Promise<string | null> => {
  const match = sealed ? SEALED_FORMAT.exec(sealed) : null;
  if (!match) return null;
  const params = {m: Number(match[1]), t: Number(match[2]), p: Number(match[3])};
  if (params.p < 1 || params.p > 4 || params.t < 1 || params.t > 10 || params.m < 8 * params.p || params.m > 65536) return null;
  try {
    const raw = decodeBase64(match[5]);
    const nonceLength = nacl.secretbox.nonceLength;
    if (raw.length < nonceLength + nacl.secretbox.overheadLength) return null;
    const key = sealKey(await derive(secret, hexToBytes(match[4]), params));
    const opened = nacl.secretbox.open(raw.subarray(nonceLength), raw.subarray(0, nonceLength), key);
    return opened ? encodeUTF8(opened) : null;
  } catch {
    return null;
  }
};
