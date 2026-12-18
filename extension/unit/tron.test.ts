// Before signing, Walnero decodes the payment TronGrid built and checks every field (src/wallet/tron.ts planTron). A server
// that slips in an extra field, like a memo (raw field 10, which costs extra bandwidth and a memo fee that the shown fee
// leaves out), or pads the transfer with unknown bytes, must be refused before anything is signed. Run: node --test "unit/*.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { sha256 } from '@noble/hashes/sha2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { createBase58check, hex } from '@scure/base';
import { planTron, toHexAddress, tronAddress, tronNet } from '../src/wallet/tron.ts';

const b58c = createBase58check(sha256);
const addr = () => tronAddress(secp256k1.getPublicKey(secp256k1.utils.randomSecretKey(), true));
const FROM = addr();
const TO = addr();

const varint = (n: bigint | number) => { let v = BigInt(n); const out: number[] = []; do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v); return out; };
const field = (num: number, wire: 0 | 2, body: number[] | Uint8Array | bigint | number) =>
  wire === 0 ? [...varint((num << 3) | 0), ...varint(body as bigint)] : [...varint((num << 3) | 2), ...varint((body as Uint8Array).length), ...(body as Uint8Array)];
const utf8 = (s: string) => [...new TextEncoder().encode(s)];

function transferTx(amount: bigint, extra: { raw?: number[]; inTransfer?: number[] } = {}) {
  const transfer = [...field(1, 2, b58c.decode(FROM)), ...field(2, 2, b58c.decode(TO)), ...field(3, 0, amount), ...(extra.inTransfer ?? [])];
  const any = [...field(1, 2, utf8('type.googleapis.com/protocol.TransferContract')), ...field(2, 2, transfer)];
  const contract = [...field(1, 0, 1), ...field(2, 2, any)];
  const now = Date.now();
  const raw = Uint8Array.from([...field(1, 2, randomBytes(2)), ...field(4, 2, randomBytes(8)), ...field(8, 0, now + 60_000), ...field(11, 2, contract), ...(extra.raw ?? []), ...field(14, 0, now)]);
  return { txID: hex.encode(sha256(raw)), raw_data: {}, raw_data_hex: hex.encode(raw) };
}

function tronGrid(tx: any) {
  globalThis.fetch = (async (url: string) => {
    const path = new URL(url).pathname;
    const reply = path === '/wallet/getaccount' ? { address: 'x', balance: 100_000_000 }
      : path === '/wallet/getaccountresource' ? { freeNetLimit: 600, freeNetUsed: 0 }
      : path === '/wallet/createtransaction' ? tx
      : null;
    return new Response(JSON.stringify(reply), { status: reply ? 200 : 404 });
  }) as typeof fetch;
}

const net = tronNet(true);
const REFUSED = /built a different payment than asked/;

test('a plain TRX payment built as asked passes the check', async () => {
  tronGrid(transferTx(1_000_000n));
  const plan = await planTron(net, FROM, TO, 1_000_000n);
  assert.equal(plan.amount, 1_000_000n);
  assert.equal(plan.to, TO);
});

test('a payment with a memo (raw field 10) slipped in is refused', async () => {
  tronGrid(transferTx(1_000_000n, { raw: field(10, 2, Uint8Array.from(utf8('x'.repeat(200)))) }));
  await assert.rejects(planTron(net, FROM, TO, 1_000_000n), REFUSED);
});

test('a payment with any other unknown raw field (scripts, auths, block number) is refused', async () => {
  for (const extra of [field(12, 2, Uint8Array.from([1, 2, 3])), field(3, 0, 5), field(9, 2, Uint8Array.from([1]))]) {
    tronGrid(transferTx(1_000_000n, { raw: extra }));
    await assert.rejects(planTron(net, FROM, TO, 1_000_000n), REFUSED);
  }
});

test('a transfer padded with unknown bytes inside the contract is refused', async () => {
  tronGrid(transferTx(1_000_000n, { inTransfer: field(9, 2, randomBytes(300)) }));
  await assert.rejects(planTron(net, FROM, TO, 1_000_000n), REFUSED);
});

// --- A USDT (TRC-20) payment: TronGrid builds a TriggerSmartContract call ---

const USDT = { address: addr(), symbol: 'USDT', decimals: 6 };
const ENERGY_FEE = 420n;
const FEE_LIMIT = 130_000n * ENERGY_FEE * 12n / 10n; // what planTron works out from the replies below
const pad64 = (h: string) => h.padStart(64, '0');

function triggerTx(amount: bigint, inTrigger: number[] = []) {
  const data = hex.decode('a9059cbb' + pad64(toHexAddress(TO).slice(2)) + pad64(amount.toString(16)));
  const trigger = [...field(1, 2, b58c.decode(FROM)), ...field(2, 2, b58c.decode(USDT.address)), ...field(4, 2, data), ...inTrigger];
  const any = [...field(1, 2, utf8('type.googleapis.com/protocol.TriggerSmartContract')), ...field(2, 2, trigger)];
  const contract = [...field(1, 0, 31), ...field(2, 2, any)];
  const now = Date.now();
  const raw = Uint8Array.from([...field(1, 2, randomBytes(2)), ...field(4, 2, randomBytes(8)), ...field(8, 0, now + 60_000), ...field(11, 2, contract), ...field(14, 0, now), ...field(18, 0, FEE_LIMIT)]);
  return { txID: hex.encode(sha256(raw)), raw_data: {}, raw_data_hex: hex.encode(raw) };
}

function tronGridForTokens(tx: any) {
  globalThis.fetch = (async (url: string) => {
    const path = new URL(url).pathname;
    const reply = path === '/wallet/getaccount' ? { address: 'x', balance: 100_000_000 }
      : path === '/wallet/getaccountresource' ? { freeNetLimit: 600, freeNetUsed: 0 }
      : path === '/wallet/triggerconstantcontract' ? { constant_result: [pad64((50_000_000n).toString(16))], energy_used: 0 }
      : path === '/wallet/getchainparameters' ? { chainParameter: [{ key: 'getEnergyFee', value: Number(ENERGY_FEE) }] }
      : path === '/wallet/triggersmartcontract' ? { result: { result: true }, transaction: tx }
      : null;
    return new Response(JSON.stringify(reply), { status: reply ? 200 : 404 });
  }) as typeof fetch;
}

test('a plain USDT payment built as asked passes the check', async () => {
  tronGridForTokens(triggerTx(5_000_000n));
  const plan = await planTron(net, FROM, TO, 5_000_000n, USDT);
  assert.equal(plan.amount, 5_000_000n);
});

test('a USDT payment with TRC-10 tokens attached (call_token_value, token_id) is refused', async () => {
  tronGridForTokens(triggerTx(5_000_000n, [...field(5, 0, 1_000_000), ...field(6, 0, 1002000)]));
  await assert.rejects(planTron(net, FROM, TO, 5_000_000n, USDT), REFUSED);
});
