// Tron and USDT on Tron, from the same 12 words (the address TronLink shows). Written by the swarm's Muse Ember workers
// against a hidden test (swarm/jobs/walnero-tron), reviewed by hand. TronGrid builds each payment; this file decodes the
// bytes and checks every field before signing, and signs its own hash of them, so a lying server can't redirect a payment.
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { createBase58check, hex } from '@scure/base';
import type { HDKey } from '@scure/bip32';

const b58c = createBase58check(sha256);

export const TRON_PATH = "m/44'/195'/0'/0/0";

function pad64(s: string): string {
  return s.length >= 64 ? s.slice(-64) : '0'.repeat(64 - s.length) + s;
}

export function tronAddress(publicKey: Uint8Array): string {
  let uncompressed: Uint8Array;
  if (publicKey.length === 33) {
    uncompressed = secp256k1.Point.fromBytes(publicKey).toBytes(false);
  } else {
    uncompressed = publicKey;
  }
  const hash = keccak_256(uncompressed.slice(1));
  const bytes = new Uint8Array(21);
  bytes[0] = 0x41;
  bytes.set(hash.slice(-20), 1);
  return b58c.encode(bytes);
}

export function tronAccount(root: HDKey): { address: string } {
  const derived = root.derive(TRON_PATH);
  if (!derived.publicKey) throw new Error('Missing public key');
  return { address: tronAddress(derived.publicKey) };
}

export function tronPrivateKey(root: HDKey): Uint8Array {
  const derived = root.derive(TRON_PATH);
  if (!derived.privateKey) throw new Error('Missing private key');
  return derived.privateKey;
}

export function isTronAddress(text: string): boolean {
  try {
    const decoded = b58c.decode(text.trim());
    return decoded.length === 21 && decoded[0] === 0x41;
  } catch {
    return false;
  }
}

export function toHexAddress(address: string): string {
  return hex.encode(b58c.decode(address.trim()));
}

export function fromHexAddress(hex41: string): string {
  let s = hex41.trim();
  if (s.startsWith('0x') || s.startsWith('0X')) s = s.slice(2);
  return b58c.encode(hex.decode(s));
}

export function toUnits(text: string, decimals: number): bigint {
  const s = text.trim();
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) {
    throw new Error('Enter an amount, like 0.01');
  }
  const parts = s.split('.');
  const intPart = parts[0] || '0';
  const fracPart = parts[1] || '';
  if (fracPart.length > decimals) {
    throw new Error('Too many decimals for this token');
  }
  const base = 10n ** BigInt(decimals);
  const intVal = BigInt(intPart || '0') * base;
  const fracVal = fracPart ? BigInt(fracPart.padEnd(decimals, '0')) : 0n;
  return intVal + fracVal;
}

export function fromUnits(value: bigint, decimals: number): string {
  if (value === 0n) return '0';
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const intPart = abs / base;
  const rem = abs % base;
  let result: string;
  if (rem === 0n) {
    result = intPart.toString();
  } else {
    const frac = rem.toString().padStart(decimals, '0').replace(/0+$/, '');
    result = `${intPart.toString()}.${frac}`;
  }
  return negative ? '-' + result : result;
}

export interface TronNet { name: string; api: string; explorer: string }

export function tronNet(mainnet: boolean): TronNet {
  if (mainnet) {
    return { name: 'Tron', api: 'https://api.trongrid.io', explorer: 'https://tronscan.org/#/transaction/' };
  }
  return { name: 'Tron Shasta test network', api: 'https://api.shasta.trongrid.io', explorer: 'https://shasta.tronscan.org/#/transaction/' };
}

export async function call(net: TronNet, path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    if (body !== undefined) {
      res = await fetch(net.api + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      });
    } else {
      res = await fetch(net.api + path, {
        method: 'GET',
        signal: AbortSignal.timeout(12000),
      });
    }
  } catch {
    throw new Error("Couldn't reach Tron. Check your connection.");
  }
  if (!res.ok) {
    throw new Error("Couldn't reach Tron. Check your connection.");
  }
  return await res.json();
}

export async function trxBalance(net: TronNet, address: string): Promise<bigint> {
  const json = await call(net, '/wallet/getaccount', { address, visible: true });
  return BigInt(json.balance ?? 0);
}

export async function accountExists(net: TronNet, address: string): Promise<boolean> {
  const json = await call(net, '/wallet/getaccount', { address, visible: true });
  return 'address' in json && json.address !== undefined && json.address !== null;
}

export async function trc20Balance(net: TronNet, token: string, address: string): Promise<bigint> {
  const json = await call(net, '/wallet/triggerconstantcontract', {
    owner_address: address,
    contract_address: token,
    function_selector: 'balanceOf(address)',
    parameter: pad64(toHexAddress(address).slice(2)),
    visible: true,
  });
  const result = json.constant_result?.[0];
  if (!result) return 0n;
  return BigInt('0x' + result);
}

// Protobuf decoding

interface ProtoField { field: number; wire: number; varint: bigint; bytes: Uint8Array }

function readVarint(bytes: Uint8Array, pos: number): { value: bigint; next: number } {
  let value = 0n;
  let shift = 0n;
  let i = pos;
  while (i < bytes.length) {
    const b = bytes[i]!;
    value |= BigInt(b & 0x7f) << shift;
    i++;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return { value, next: i };
}

function parseFields(bytes: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    const keyResult = readVarint(bytes, pos);
    const key = keyResult.value;
    pos = keyResult.next;
    const fieldNumber = Number(key >> 3n);
    const wireType = Number(key & 7n);
    if (wireType === 0) {
      const v = readVarint(bytes, pos);
      pos = v.next;
      fields.push({ field: fieldNumber, wire: wireType, varint: v.value, bytes: new Uint8Array() });
    } else if (wireType === 2) {
      const lenResult = readVarint(bytes, pos);
      pos = lenResult.next;
      const len = Number(lenResult.value);
      const data = bytes.slice(pos, pos + len);
      pos += len;
      fields.push({ field: fieldNumber, wire: wireType, varint: 0n, bytes: data });
    } else if (wireType === 1) {
      const data = bytes.slice(pos, pos + 8);
      pos += 8;
      fields.push({ field: fieldNumber, wire: wireType, varint: 0n, bytes: data });
    } else if (wireType === 5) {
      const data = bytes.slice(pos, pos + 4);
      pos += 4;
      fields.push({ field: fieldNumber, wire: wireType, varint: 0n, bytes: data });
    } else {
      break;
    }
  }
  return fields;
}

export interface RawTx { refBlockBytes: string; refBlockHash: string; expiration: number; timestamp: number; feeLimit: number; contracts: { type: number; typeUrl: string; value: Uint8Array }[]; unknown: number[] }

// The only fields a payment Walnero asked for has, with their wire types. Anything else (a memo in field 10, scripts, auths)
// costs extra bandwidth or fees that the shown fee leaves out, so planTron refuses it. Keyed by field number.
const RAW_FIELDS: Record<number, number> = { 1: 2, 4: 2, 8: 0, 11: 2, 14: 0, 18: 0 };
const TRANSFER_FIELDS: Record<number, number> = { 1: 2, 2: 2, 3: 0 };
const TRIGGER_FIELDS: Record<number, number> = { 1: 2, 2: 2, 3: 0, 4: 2 };
// Real payments TronGrid built measured 132 bytes (TRX) and 211 bytes (USDT); these leave room for big amounts only.
const MAX_RAW_BYTES = { trx: 170, token: 250 };

function onlyFields(fields: ProtoField[], allowed: Record<number, number>): boolean {
  return fields.every((f) => allowed[f.field] === f.wire);
}

export function decodeRaw(rawHex: string): RawTx {
  const bytes = hex.decode(rawHex);
  const fields = parseFields(bytes);
  let refBlockBytes = '';
  let refBlockHash = '';
  let expiration = 0;
  let timestamp = 0;
  let feeLimit = 0;
  const contracts: { type: number; typeUrl: string; value: Uint8Array }[] = [];
  const unknown = fields.filter((f) => RAW_FIELDS[f.field] !== f.wire).map((f) => f.field);
  for (const f of fields) {
    if (f.field === 1 && f.wire === 2) refBlockBytes = hex.encode(f.bytes);
    else if (f.field === 4 && f.wire === 2) refBlockHash = hex.encode(f.bytes);
    else if (f.field === 8 && f.wire === 0) expiration = Number(f.varint);
    else if (f.field === 11 && f.wire === 2) {
      const contractFields = parseFields(f.bytes);
      let type = 0;
      let typeUrl = '';
      let value = new Uint8Array();
      if (!onlyFields(contractFields, { 1: 0, 2: 2 })) unknown.push(11);
      for (const cf of contractFields) {
        if (cf.field === 1 && cf.wire === 0) type = Number(cf.varint);
        else if (cf.field === 2 && cf.wire === 2) {
          const anyFields = parseFields(cf.bytes);
          if (!onlyFields(anyFields, { 1: 2, 2: 2 })) unknown.push(11);
          for (const af of anyFields) {
            if (af.field === 1 && af.wire === 2) typeUrl = new TextDecoder().decode(af.bytes);
            else if (af.field === 2 && af.wire === 2) value = af.bytes as Uint8Array<ArrayBuffer>;
          }
        }
      }
      contracts.push({ type, typeUrl, value });
    } else if (f.field === 14 && f.wire === 0) timestamp = Number(f.varint);
    else if (f.field === 18 && f.wire === 0) feeLimit = Number(f.varint);
  }
  return { refBlockBytes, refBlockHash, expiration, timestamp, feeLimit, contracts, unknown };
}

export function decodeTransfer(value: Uint8Array): { owner: string; to: string; amount: bigint } {
  const fields = parseFields(value);
  let owner = '';
  let to = '';
  let amount = 0n;
  for (const f of fields) {
    if (f.field === 1 && f.wire === 2) owner = b58c.encode(f.bytes);
    else if (f.field === 2 && f.wire === 2) to = b58c.encode(f.bytes);
    else if (f.field === 3 && f.wire === 0) amount = f.varint;
  }
  return { owner, to, amount };
}

export function decodeTrigger(value: Uint8Array): { owner: string; contract: string; callValue: bigint; data: string } {
  const fields = parseFields(value);
  let owner = '';
  let contract = '';
  let callValue = 0n;
  let data = '';
  for (const f of fields) {
    if (f.field === 1 && f.wire === 2) owner = b58c.encode(f.bytes);
    else if (f.field === 2 && f.wire === 2) contract = b58c.encode(f.bytes);
    else if (f.field === 3 && f.wire === 0) callValue = f.varint;
    else if (f.field === 4 && f.wire === 2) data = hex.encode(f.bytes);
  }
  return { owner, contract, callValue, data };
}

export interface TronToken { address: string; symbol: string; decimals: number }
export interface TronPlan { txID: string; rawHex: string; rawData: any; from: string; to: string; amount: bigint; fee: bigint; token: TronToken | null }

export const ACTIVATION_FEE = 1_100_000n;
export const BANDWIDTH_FEE = 350_000n;

export async function planTron(net: TronNet, from: string, to: string, amount: bigint | 'all', token?: TronToken | null): Promise<TronPlan> {
  const toTrimmed = to.trim();
  if (!isTronAddress(toTrimmed)) {
    throw new Error(`That isn't a valid ${net.name} address`);
  }
  if (toTrimmed === from) {
    throw new Error("That's this wallet's own address");
  }
  const toAddr = toTrimmed;
  const bal = await trxBalance(net, from);
  const res = await call(net, '/wallet/getaccountresource', { address: from, visible: true });
  const freeLeft = (res.freeNetLimit ?? 0) - (res.freeNetUsed ?? 0);
  const bandwidth = freeLeft >= 400 ? 0n : BANDWIDTH_FEE;

  let value: bigint;
  let fee: bigint;
  let feeLimit: number | undefined = undefined;
  let data: string | undefined = undefined;
  let tx: any;

  if (!token) {
    fee = bandwidth + ((await accountExists(net, toAddr)) ? 0n : ACTIVATION_FEE);
    if (amount === 'all') {
      value = bal - fee;
      if (value <= 0n) throw new Error("You don't have enough TRX to cover the network fee");
    } else {
      value = amount;
      if (value <= 0n) throw new Error('Enter an amount above zero');
      if (value + fee > bal) throw new Error("You don't have enough TRX for that and its network fee");
    }
    tx = await call(net, '/wallet/createtransaction', { owner_address: from, to_address: toAddr, amount: Number(value), visible: true });
    if (tx.Error) {
      throw new Error(String(tx.Error).replace(/^class [\w.]+ : /, ''));
    }
  } else {
    const have = await trc20Balance(net, token.address, from);
    value = amount === 'all' ? have : amount;
    if (value <= 0n) {
      if (amount === 'all') throw new Error(`You have no ${token.symbol} to send`);
      throw new Error('Enter an amount above zero');
    }
    if (value > have) throw new Error(`You don't have enough ${token.symbol}`);
    const parameter = pad64(toHexAddress(toAddr).slice(2)) + pad64(value.toString(16));
    data = 'a9059cbb' + parameter;
    const est = await call(net, '/wallet/triggerconstantcontract', { owner_address: from, contract_address: token.address, function_selector: 'transfer(address,uint256)', parameter, visible: true });
    let energy = BigInt(est.energy_used ?? 0);
    if (energy === 0n) energy = 130000n;
    const params = await call(net, '/wallet/getchainparameters');
    const energyFee = BigInt(params.chainParameter.find((p: any) => p.key === 'getEnergyFee')?.value ?? 420);
    const burn = energy * energyFee * 12n / 10n;
    fee = burn + bandwidth;
    feeLimit = Number(burn > 100_000_000n ? 100_000_000n : burn);
    if (fee > bal) throw new Error("You need some TRX to pay this payment's network fee");
    const res2 = await call(net, '/wallet/triggersmartcontract', { owner_address: from, contract_address: token.address, function_selector: 'transfer(address,uint256)', parameter, fee_limit: feeLimit, call_value: 0, visible: true });
    if (res2.result?.result !== true || !res2.transaction) {
      throw new Error('Tron refused to build that payment');
    }
    tx = res2.transaction;
  }

  // Verify
  try {
    const txID = hex.encode(sha256(hex.decode(tx.raw_data_hex)));
    if (txID !== tx.txID) throw new Error('mismatch txID');
    const raw = decodeRaw(tx.raw_data_hex);
    if (raw.unknown.length) throw new Error('extra fields');
    if (tx.raw_data_hex.length / 2 > (token ? MAX_RAW_BYTES.token : MAX_RAW_BYTES.trx)) throw new Error('too big');
    if (raw.contracts.length !== 1) throw new Error('contracts');
    const only = raw.contracts[0]!;
    if (!onlyFields(parseFields(only.value), token ? TRIGGER_FIELDS : TRANSFER_FIELDS)) throw new Error('extra fields');
    if (!token) {
      if (only.type !== 1) throw new Error('type');
      const decoded = decodeTransfer(only.value);
      if (decoded.owner !== from || decoded.to !== toAddr || decoded.amount !== value) throw new Error('transfer');
    } else {
      if (only.type !== 31) throw new Error('type');
      const decoded = decodeTrigger(only.value);
      if (decoded.owner !== from || decoded.contract !== token.address || decoded.callValue !== 0n || decoded.data !== (data as string).toLowerCase()) throw new Error('trigger');
      if (raw.feeLimit !== feeLimit) throw new Error('feeLimit');
    }
    const now = Date.now();
    if (!(raw.expiration > now && raw.expiration <= now + 24 * 60 * 60 * 1000)) throw new Error('expiration');
    return { txID, rawHex: tx.raw_data_hex, rawData: tx.raw_data, from, to: toAddr, amount: value, fee, token: token ?? null };
  } catch (e) {
    if (e instanceof Error && e.message === 'The Tron server built a different payment than asked. Nothing was signed.') throw e;
    throw new Error('The Tron server built a different payment than asked. Nothing was signed.');
  }
}

export function signTron(plan: TronPlan, privateKey: Uint8Array): { txID: string; signature: string } {
  if (tronAddress(secp256k1.getPublicKey(privateKey, true)) !== plan.from) {
    throw new Error("That key is not this wallet's Tron key");
  }
  const sig = secp256k1.sign(hex.decode(plan.txID), privateKey, { prehash: false, format: 'recovered' });
  const recovery = sig[0];
  const rest = sig.slice(1);
  const out = new Uint8Array(65);
  out.set(rest, 0);
  out[64] = recovery! + 27;
  return { txID: plan.txID, signature: hex.encode(out) };
}

export async function broadcastTron(net: TronNet, plan: TronPlan, signature: string): Promise<string> {
  const json = await call(net, '/wallet/broadcasttransaction', { txID: plan.txID, raw_data: plan.rawData, raw_data_hex: plan.rawHex, signature: [signature], visible: true });
  if (json.result === true) {
    return json.txid ?? plan.txID;
  }
  let msg: string;
  const rawMsg = json.message;
  if (typeof rawMsg === 'string' && rawMsg.length > 0 && rawMsg.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(rawMsg)) {
    try {
      msg = new TextDecoder().decode(hex.decode(rawMsg));
      if (!msg) msg = json.message ?? json.code ?? 'Tron refused the payment';
    } catch {
      msg = json.message ?? json.code ?? 'Tron refused the payment';
    }
  } else {
    msg = json.message ?? json.code ?? 'Tron refused the payment';
  }
  throw new Error(msg);
}

export interface TronTx { hash: string; incoming: boolean; amount: string; symbol: string; token: string | null; fee?: string; confirmed: boolean; confirmations: number; time: number; height?: number; to?: string[]; on?: string; failed?: boolean }

export async function tronHistory(net: TronNet, address: string, tokens: TronToken[]): Promise<TronTx[]> {
  const me = address;
  const results: TronTx[] = [];
  try {
    const json = await call(net, `/v1/accounts/${address}/transactions?limit=20`);
    const data = json?.data ?? [];
    for (const tx of data) {
      try {
        const contract = tx?.raw_data?.contract?.[0];
        if (!contract || contract.type !== 'TransferContract') continue;
        const val = contract.parameter?.value;
        if (!val?.owner_address || !val?.to_address) continue;
        const owner = fromHexAddress(val.owner_address);
        const toAddr = fromHexAddress(val.to_address);
        if (owner !== me && toAddr !== me) continue;
        const incoming = toAddr === me;
        const entry: TronTx = {
          hash: tx.txID,
          incoming,
          amount: fromUnits(BigInt(val.amount), 6),
          symbol: 'TRX',
          token: null,
          confirmed: true,
          confirmations: 19,
          time: Math.floor(tx.block_timestamp / 1000),
          failed: !!(tx.ret?.[0]?.contractRet && tx.ret[0].contractRet !== 'SUCCESS'),
        };
        if (!incoming) {
          entry.fee = fromUnits(BigInt((tx.net_fee ?? 0) + (tx.energy_fee ?? 0)), 6);
          entry.to = [toAddr];
        } else {
          entry.on = me;
        }
        if (tx.blockNumber !== undefined && tx.blockNumber !== null) entry.height = tx.blockNumber;
        results.push(entry);
      } catch {
        continue;
      }
    }
  } catch {
    // ignore
  }
  for (const token of tokens) {
    try {
      const json = await call(net, `/v1/accounts/${address}/transactions/trc20?limit=20&contract_address=${token.address}`);
      const data = json?.data ?? [];
      for (const item of data) {
        try {
          if (item?.token_info?.address !== token.address) continue;
          const incoming = item.to === me;
          const entry: TronTx = {
            hash: item.transaction_id,
            incoming,
            amount: fromUnits(BigInt(item.value), token.decimals),
            symbol: token.symbol,
            token: token.address,
            confirmed: true,
            confirmations: 19,
            time: Math.floor(item.block_timestamp / 1000),
          };
          if (!incoming) entry.to = [item.to];
          else entry.on = me;
          results.push(entry);
        } catch {
          continue;
        }
      }
    } catch {
      continue;
    }
  }
  results.sort((a, b) => b.time - a.time);
  return results.slice(0, 30);
}
