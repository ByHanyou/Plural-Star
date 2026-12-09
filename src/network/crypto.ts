import './secureRandom';
import nacl from 'tweetnacl';
import { asRecord } from '../utils';
import { log } from '../utils/log';
import { concatBytes, encodeBase64, decodeBase64, encodeUTF8, decodeUTF8 } from './bytes';
import { Identity, FriendIdentity } from './identity';
import { peerIdFromEd25519PublicKey } from './peerid';
import { NetMessage } from './types';

interface Envelope {
  v: number;
  from: { ed: string; box: string };
  n: string;
  ct: string;
  sig: string;
}

const isEnvelope = (v: unknown): v is Envelope => {
  const e = asRecord(v);
  const from = asRecord(e?.from);
  return !!e && e.v === 1 && !!from && typeof from.ed === 'string' && typeof from.box === 'string'
    && typeof e.n === 'string' && typeof e.ct === 'string' && typeof e.sig === 'string';
};

export const sealMessage = (
  self: Identity,
  recipientBoxPublicKey: Uint8Array,
  message: NetMessage,
  subId?: string,
): string => {
  const stamped = {...message, ...(subId ? {dev: subId} : {}), mid: encodeBase64(nacl.randomBytes(12)), sentAt: Date.now()};
  const plaintext = decodeUTF8(JSON.stringify(stamped));
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const ct = nacl.box(plaintext, nonce, recipientBoxPublicKey, self.boxSecretKey);
  const sig = nacl.sign.detached(concatBytes(nonce, ct), self.edSecretKey);
  const envelope: Envelope = {
    v: 1,
    from: { ed: encodeBase64(self.edPublicKey), box: encodeBase64(self.boxPublicKey) },
    n: encodeBase64(nonce),
    ct: encodeBase64(ct),
    sig: encodeBase64(sig),
  };
  return encodeBase64(decodeUTF8(JSON.stringify(envelope)));
};

export interface OpenedMessage {
  sender: FriendIdentity;
  message: NetMessage;
  dev?: string;
  stamp?: { mid: string; sentAt: number };
}

export const openMessage = (
  self: Identity,
  senderPeerId: string,
  payloadBase64: string,
): OpenedMessage | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(encodeUTF8(decodeBase64(payloadBase64)));
  } catch {
    return null;
  }
  if (!isEnvelope(parsed)) return null;
  const envelope = parsed;

  let edPub: Uint8Array;
  let boxPub: Uint8Array;
  let nonce: Uint8Array;
  let ct: Uint8Array;
  let sig: Uint8Array;
  try {
    edPub = decodeBase64(envelope.from.ed);
    boxPub = decodeBase64(envelope.from.box);
    nonce = decodeBase64(envelope.n);
    ct = decodeBase64(envelope.ct);
    sig = decodeBase64(envelope.sig);
  } catch {
    return null;
  }
  if (edPub.length !== 32 || boxPub.length !== 32 || nonce.length !== nacl.box.nonceLength || sig.length !== nacl.sign.signatureLength) return null;

  const derivedPeerId = peerIdFromEd25519PublicKey(edPub);
  if (derivedPeerId !== senderPeerId) {
    log.warn('network', 'sender peer_id does not match signed identity - dropping');
    return null;
  }

  if (!nacl.sign.detached.verify(concatBytes(nonce, ct), sig, edPub)) {
    log.warn('network', 'envelope signature invalid - dropping');
    return null;
  }

  const plaintext = nacl.box.open(ct, nonce, boxPub, self.boxSecretKey);
  if (!plaintext) {
    log.warn('network', 'box.open failed - dropping');
    return null;
  }

  let body: unknown;
  try {
    body = JSON.parse(encodeUTF8(plaintext));
  } catch {
    return null;
  }
  const message = asRecord(body);
  if (!message) return null;
  const { mid, sentAt, ...rest } = message;
  const stamp = typeof mid === 'string' && typeof sentAt === 'number' && Number.isSafeInteger(sentAt) ? { mid, sentAt } : undefined;

  return {
    sender: { peerId: derivedPeerId, edPublicKey: edPub, boxPublicKey: boxPub },
    message: rest as NetMessage,
    dev: typeof message.dev === 'string' ? message.dev : undefined,
    ...(stamp ? { stamp } : {}),
  };
};
