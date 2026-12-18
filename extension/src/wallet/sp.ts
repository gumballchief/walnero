// Sending to Bitcoin silent payment addresses (BIP352): the one-time Taproot output key for each sp1 recipient, from the
// coins being spent. Written by the swarm's Muse Ember/Spark workers against BIP352's official test vectors
// (swarm/jobs/walnero-sp), reviewed by hand.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bech32m, hex } from '@scure/base';

export interface SpRecipient { address: string; hrp: string; version: number; scan: Uint8Array; spend: Uint8Array }

const SP_ERROR = "That isn't a silent payment address";
const TOO_MANY = 'Too many outputs for one silent payment address';

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (const b of bytes) {
    v = (v << 8n) | BigInt(b);
  }
  return v;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function ser32(k: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (k >>> 24) & 0xff;
  out[1] = (k >>> 16) & 0xff;
  out[2] = (k >>> 8) & 0xff;
  out[3] = k & 0xff;
  return out;
}

function taggedHash(tag: string, msg: Uint8Array): Uint8Array {
  const tagBytes = new TextEncoder().encode(tag);
  const tagHash = sha256(tagBytes);
  return sha256(concatBytes([tagHash, tagHash, msg]));
}

function serP(p: any): Uint8Array {
  return p.toBytes(true);
}

export function decodeSpAddress(address: string): SpRecipient {
  const normalized = address.trim().toLowerCase();
  let hrp: string;
  let words: ArrayLike<number>;
  try {
    const b32: any = bech32m;
    const decoded: any = b32.decode(normalized, 1023);
    if (Array.isArray(decoded)) {
      hrp = decoded[0];
      words = decoded[1];
    } else {
      hrp = decoded.prefix !== undefined ? decoded.prefix : (decoded.hrp !== undefined ? decoded.hrp : decoded[0]);
      words = decoded.words !== undefined ? decoded.words : (decoded.data !== undefined ? decoded.data : decoded[1]);
    }
  } catch {
    throw new Error(SP_ERROR);
  }
  if (hrp !== 'sp' && hrp !== 'tsp') {
    throw new Error(SP_ERROR);
  }
  if (!words || (words as any).length === 0) {
    throw new Error(SP_ERROR);
  }
  const version = (words as any)[0];
  if (typeof version !== 'number' || version < 0 || version > 31 || version === 31) {
    throw new Error(SP_ERROR);
  }
  let data: Uint8Array;
  try {
    const b32: any = bech32m;
    const raw: any = b32.fromWords(Array.from(words as any).slice(1));
    data = raw instanceof Uint8Array ? new Uint8Array(raw) : Uint8Array.from(raw);
  } catch {
    throw new Error(SP_ERROR);
  }
  if (version === 0) {
    if (data.length !== 66) throw new Error(SP_ERROR);
  } else {
    if (data.length < 66) throw new Error(SP_ERROR);
  }
  const scan = data.slice(0, 33);
  const spend = data.slice(33, 66);
  try {
    secp256k1.Point.fromBytes(scan);
    secp256k1.Point.fromBytes(spend);
  } catch {
    throw new Error(SP_ERROR);
  }
  return { address: normalized, hrp, version, scan, spend };
}

export function isSpAddress(text: string, mainnet: boolean): boolean {
  try {
    const r = decodeSpAddress(text);
    return mainnet ? r.hrp === 'sp' : r.hrp === 'tsp';
  } catch {
    return false;
  }
}

export interface SpInput { txid: string; vout: number; privateKey: Uint8Array; taproot: boolean }

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

export function spOutputKeys(inputs: SpInput[], recipients: string[]): string[] {
  if (recipients.length > 2323) {
    throw new Error(TOO_MANY);
  }
  const n = secp256k1.Point.CURVE().n;
  const G = secp256k1.Point.BASE;

  const decodedRecipients: SpRecipient[] = recipients.map((r: string) => decodeSpAddress(r));

  const groups: { scan: Uint8Array; indices: number[]; members: SpRecipient[] }[] = [];
  for (let i = 0; i < decodedRecipients.length; i++) {
    const rec = decodedRecipients[i]!;
    let g: { scan: Uint8Array; indices: number[]; members: SpRecipient[] } | null = null;
    for (const cand of groups) {
      if (bytesEqual(cand.scan, rec.scan)) {
        g = cand;
        break;
      }
    }
    if (g === null) {
      const ng = { scan: rec.scan, indices: [] as number[], members: [] as SpRecipient[] };
      groups.push(ng);
      g = ng;
    }
    g.indices.push(i);
    g.members.push(rec);
    if (g.members.length > 2323) {
      throw new Error(TOO_MANY);
    }
  }

  for (const g of groups) {
    if (g.members.length > 2323) {
      throw new Error(TOO_MANY);
    }
  }

  let a = 0n;
  for (const input of inputs) {
    let d = bytesToBigInt(input.privateKey);
    if (input.taproot) {
      const p = G.multiply(d);
      if (p.y % 2n === 1n) {
        d = n - d;
      }
    }
    a = (a + d) % n;
  }
  if (a === 0n) {
    throw new Error("These coins cancel out, so a silent payment can't be made from them");
  }

  const A = G.multiply(a);

  let outpointL: Uint8Array | null = null;
  for (const input of inputs) {
    const txidBytes = hex.decode(input.txid);
    const reversed = txidBytes.slice().reverse();
    const voutBytes = new Uint8Array(4);
    voutBytes[0] = input.vout & 0xff;
    voutBytes[1] = (input.vout >>> 8) & 0xff;
    voutBytes[2] = (input.vout >>> 16) & 0xff;
    voutBytes[3] = (input.vout >>> 24) & 0xff;
    const outpoint = concatBytes([reversed, voutBytes]);
    if (outpointL === null || compareBytes(outpoint, outpointL) < 0) {
      outpointL = outpoint;
    }
  }
  if (outpointL === null) outpointL = new Uint8Array(0);

  const inputHashBytes = taggedHash('BIP0352/Inputs', concatBytes([outpointL, serP(A)]));
  const inputHashRaw = bytesToBigInt(inputHashBytes);
  if (inputHashRaw === 0n || inputHashRaw >= n) {
    throw new Error('Invalid input hash');
  }
  const inputHash = inputHashRaw % n;

  const results: string[] = new Array(decodedRecipients.length);
  const ecdhScalar = (inputHash * a) % n;

  for (const g of groups) {
    const Bscan = secp256k1.Point.fromBytes(g.scan);
    const ecdh = Bscan.multiply(ecdhScalar);
    const ecdhSer = serP(ecdh);
    for (let k = 0; k < g.members.length; k++) {
      if (k > 2323) {
        throw new Error(TOO_MANY);
      }
      const tBytes = taggedHash('BIP0352/SharedSecret', concatBytes([ecdhSer, ser32(k)]));
      const t = bytesToBigInt(tBytes);
      if (t === 0n || t >= n) {
        throw new Error('Invalid shared secret');
      }
      const Bspend = secp256k1.Point.fromBytes(g.members[k]!.spend);
      const P = Bspend.add(G.multiply(t));
      const keyBytes = serP(P).slice(1);
      results[g.indices[k]!] = hex.encode(keyBytes);
    }
  }

  return results;
}
