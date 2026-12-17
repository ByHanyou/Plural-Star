import './secureRandom';
import nacl from 'tweetnacl';
import { concatBytes, encodeBase64, decodeBase64, decodeUTF8, encodeUTF8 } from './bytes';
import { bytesToHex } from '@noble/hashes/utils.js';
import { Identity, FriendIdentity } from './identity';
import { peerIdFromEd25519PublicKey } from './peerid';
import { asRecord } from '../utils';

export type RendezvousKind = 'friend' | 'sync';

const NS_PREFIX_FRIEND = 'psf2:';
const NS_PREFIX_SYNC = 'pss2:';
const OLD_NS_PREFIX_FRIEND = 'psf:';
const KEY_PREFIX_FRIEND = 'psf2-key:';
const KEY_PREFIX_SYNC = 'pss2-key:';

const codeDigest = (prefix: string, code: string): Uint8Array => nacl.hash(decodeUTF8(prefix + code.trim().toUpperCase()));

export const rendezvousNamespace = (code: string, kind: RendezvousKind = 'friend'): string =>
  bytesToHex(codeDigest(kind === 'sync' ? NS_PREFIX_SYNC : NS_PREFIX_FRIEND, code).subarray(0, 32));

export const oldFriendNamespace = (code: string): string =>
  bytesToHex(codeDigest(OLD_NS_PREFIX_FRIEND, code).subarray(0, 32));

const recordKey = (code: string, kind: RendezvousKind): Uint8Array =>
  codeDigest(kind === 'sync' ? KEY_PREFIX_SYNC : KEY_PREFIX_FRIEND, code).subarray(0, nacl.secretbox.keyLength);

const recordSigInput = (peerId: string, edPub: Uint8Array, boxPub: Uint8Array): Uint8Array =>
  concatBytes(decodeUTF8(peerId), edPub, boxPub);

export const makeRendezvousRecord = (id: Identity, code: string, kind: RendezvousKind): string => {
  const sig = nacl.sign.detached(
    recordSigInput(id.peerId, id.edPublicKey, id.boxPublicKey),
    id.edSecretKey,
  );
  const record = {
    peerId: id.peerId,
    edPublicKey: encodeBase64(id.edPublicKey),
    boxPublicKey: encodeBase64(id.boxPublicKey),
    sig: encodeBase64(sig),
  };
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const sealed = nacl.secretbox(decodeUTF8(JSON.stringify(record)), nonce, recordKey(code, kind));
  return encodeBase64(concatBytes(nonce, sealed));
};

export const openRendezvousRecord = (sealedBase64: string, code: string, kind: RendezvousKind): FriendIdentity | null => {
  let parsed: unknown;
  try {
    const raw = decodeBase64(sealedBase64);
    const nonceLength = nacl.secretbox.nonceLength;
    if (raw.length <= nonceLength + nacl.secretbox.overheadLength) return null;
    const opened = nacl.secretbox.open(raw.subarray(nonceLength), raw.subarray(0, nonceLength), recordKey(code, kind));
    if (!opened) return null;
    parsed = JSON.parse(encodeUTF8(opened));
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (!record || typeof record.peerId !== 'string') return null;
  if (typeof record.edPublicKey !== 'string' || typeof record.boxPublicKey !== 'string' || typeof record.sig !== 'string') return null;
  const peerId = record.peerId;
  const edPub = decodeBase64(record.edPublicKey);
  const boxPub = decodeBase64(record.boxPublicKey);
  const sig = decodeBase64(record.sig);
  if (edPub.length !== 32 || boxPub.length !== 32 || sig.length !== nacl.sign.signatureLength) return null;
  if (peerIdFromEd25519PublicKey(edPub) !== peerId) return null;
  if (!nacl.sign.detached.verify(recordSigInput(peerId, edPub, boxPub), sig, edPub)) {
    return null;
  }
  return { peerId, edPublicKey: edPub, boxPublicKey: boxPub };
};
