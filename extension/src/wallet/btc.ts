// Bitcoin, as a token inside the Monero wallet, from the same 12 words. Native SegWit addresses (bc1q..., BIP84), the kind
// most wallets use, found with the standard gap limit of 20, so a phrase used in another wallet shows the same coins here.
//
// Balances and history come from public Esplora servers: mempool.space, with Blockstream's as the backup. Like most phone
// wallets, those servers see which addresses are asked about. Nothing secret leaves the device: payments are built and
// signed here, and only the finished, signed payment is handed over to be broadcast.
import { HDKey } from '@scure/bip32';
import { Address, NETWORK, OutScript, TEST_NETWORK, Transaction, p2wpkh, selectUTXO } from '@scure/btc-signer';
import { hex } from '@scure/base';
import { isSpAddress, spOutputKeys } from './sp.ts';

// coin: BIP44 coin type. coinName: what the coin is called in messages. maxCoins: every coin that will ever exist.
// times: how long each fee speed takes on this chain (Litecoin's blocks come four times as often as Bitcoin's).
export interface BtcNet { coin: number; network: typeof NETWORK; apis: string[]; explorer: string; name: string; coinName: string; maxCoins: number; times: { slow: string; normal: string; fast: string } }
const BTC_TIMES = { slow: 'About an hour', normal: 'About 30 minutes', fast: 'About 10 minutes' };
const LTC_TIMES = { slow: 'About 15 minutes', normal: 'About 5 minutes', fast: 'About 3 minutes' };
// Litecoin's address formats (ltc1..., L..., M...) for @scure/btc-signer.
const LITECOIN = { bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0 };
const LITECOIN_TEST = { bech32: 'tltc', pubKeyHash: 0x6f, scriptHash: 0x3a, wif: 0xef };
// The test network uses each coin's testnet (Bitcoin's testnet4), whose coins have no value, the way Monero's test network
// uses stagenet.
export function utxoNet(chain: 'btc' | 'ltc', mainnet: boolean): BtcNet {
  if (chain === 'ltc') {
    return mainnet
      ? { coin: 2, network: LITECOIN, apis: ['https://litecoinspace.org/api'], explorer: 'https://litecoinspace.org/tx/', name: 'Litecoin', coinName: 'Litecoin', maxCoins: 84_000_000, times: LTC_TIMES }
      : { coin: 1, network: LITECOIN_TEST, apis: ['https://litecoinspace.org/testnet/api'], explorer: 'https://litecoinspace.org/testnet/tx/', name: 'test Litecoin', coinName: 'Litecoin', maxCoins: 84_000_000, times: LTC_TIMES };
  }
  return mainnet
    ? { coin: 0, network: NETWORK, apis: ['https://blockstream.info/api', 'https://mempool.space/api'], explorer: 'https://mempool.space/tx/', name: 'Bitcoin', coinName: 'Bitcoin', maxCoins: 21_000_000, times: BTC_TIMES }
    : { coin: 1, network: TEST_NETWORK, apis: ['https://mempool.space/testnet4/api'], explorer: 'https://mempool.space/testnet4/tx/', name: 'test Bitcoin', coinName: 'Bitcoin', maxCoins: 21_000_000, times: BTC_TIMES };
}
export const btcNet = (mainnet: boolean): BtcNet => utxoNet('btc', mainnet);

export const accountPath = (net: BtcNet) => `m/84'/${net.coin}'/0'`;
// The account's public key: enough to list addresses and read balances, never to spend.
export const accountKey = (root: HDKey, net: BtcNet) => root.derive(accountPath(net)).publicExtendedKey;

const GAP = 20; // unused addresses in a row before a full scan stops (BIP44's standard)
const LOOK_AHEAD = 3; // past the last used one, on later refreshes
const AT_ONCE = 8;
const MAX_INDEX = 5000;
const MAX_RATE = 2000; // sat/vB, well above any real fee spike; anything higher is a broken or lying fee server
export const DUST = 546; // the smallest payment every Bitcoin node relays
export const SATS = 100_000_000;

// spent: this address has sent at least once, so its public key is on the chain (see exposedCoins).
export interface BtcAddr { chain: 0 | 1; index: number; address: string; txs: number; balance: number; pending: number; spent?: boolean }
// A transaction cut down to what the wallet needs: each input's and output's address and amount, in satoshis.
interface RawTx { txid: string; fee: number; confirmed: boolean; height: number; time: number; vin: [string, number][]; vout: [string, number][] }
export interface BtcTx { txid: string; incoming: boolean; amount: number; fee?: number; confirmed: boolean; confirmations: number; time: number; height?: number; to?: string[]; on?: string; self?: boolean }
export interface BtcState { used: BtcAddr[]; next: [number, number]; balance: number; pending: number; raw: RawTx[]; height: number; updated: number }
export const BLANK_BTC: BtcState = { used: [], next: [0, 0], balance: 0, pending: 0, raw: [], height: 0, updated: 0 };

export class BtcAccount {
  private chains: [HDKey, HDKey];
  private made = new Map<string, string>();
  readonly net: BtcNet;
  constructor(xpub: string, net: BtcNet) {
    this.net = net;
    const key = HDKey.fromExtendedKey(xpub);
    this.chains = [key.deriveChild(0), key.deriveChild(1)];
  }
  publicKey(chain: 0 | 1, index: number) {
    return this.chains[chain].deriveChild(index).publicKey!;
  }
  address(chain: 0 | 1, index: number) {
    const id = `${chain}/${index}`;
    let address = this.made.get(id);
    if (!address) { address = p2wpkh(this.publicKey(chain, index), this.net.network).address!; this.made.set(id, address); }
    return address;
  }
}

// One server request, moving on to the backup server if the first can't answer.
async function api(net: BtcNet, path: string, init?: RequestInit): Promise<Response> {
  let failure: unknown;
  for (const base of net.apis) {
    try {
      const response = await fetch(base + path, { ...init, signal: AbortSignal.timeout(15000) });
      if (response.ok) return response;
      const text = (await response.text()).slice(0, 300);
      failure = new Error(response.status === 429 ? `The ${net.coinName} server is busy. Try again in a moment.` : text || `${net.coinName} server error ${response.status}`);
      if (init?.method === 'POST' && response.status === 400) break; // the payment itself was refused; another server would say the same
    } catch (error) {
      failure = error;
    }
  }
  throw failure instanceof Error && /fetch|network|load failed|abort|time/i.test(failure.message) ? new Error(`Couldn't reach a ${net.coinName} server. Check your connection.`) : failure;
}

const whole = (n: unknown) => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : NaN);
async function stats(net: BtcNet, address: string) {
  const j = await (await api(net, `/address/${address}`)).json();
  const c = j?.chain_stats ?? {}, m = j?.mempool_stats ?? {};
  const [ct, cf, cs, mt, mf, ms] = [c.tx_count, c.funded_txo_sum, c.spent_txo_sum, m.tx_count, m.funded_txo_sum, m.spent_txo_sum].map(whole) as [number, number, number, number, number, number];
  if ([ct, cf, cs, mt, mf, ms].some(Number.isNaN)) throw new Error(`The ${net.coinName} server sent a balance that makes no sense`);
  return { txs: ct + mt, balance: Math.max(0, cf - cs + mf - ms), pending: mf - ms, spent: cs + ms > 0 };
}

async function inBatches<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE) out.push(...await Promise.all(items.slice(i, i + AT_ONCE).map(work)));
  return out;
}

const cut = (t: any): RawTx => ({
  txid: t.txid, fee: t.fee ?? 0, confirmed: Boolean(t.status?.confirmed), height: t.status?.block_height ?? 0, time: t.status?.block_time ?? 0,
  vin: (t.vin ?? []).map((i: any) => [i.prevout?.scriptpubkey_address ?? '', i.prevout?.value ?? 0]),
  vout: (t.vout ?? []).map((o: any) => [o.scriptpubkey_address ?? '', o.value ?? 0]),
});

// Brings the account up to date. The first sync of a session walks both chains to the gap limit; after that it re-reads the
// addresses already used and a few past them, and history only for addresses whose numbers moved.
// fresh: the words were just made on this device, so nothing can be further out than the first few addresses.
export async function syncBtc(acct: BtcAccount, prev: BtcState, full: boolean, fresh = false): Promise<BtcState> {
  const net = acct.net;
  const before = new Map(prev.used.map((a) => [a.address, a]));
  const used: BtcAddr[] = [];
  for (const chain of [0, 1] as const) {
    const known = full ? [] : prev.used.filter((a) => a.chain === chain);
    const found = await inBatches(known, async (a) => ({ ...a, ...(await stats(net, a.address)) }));
    let last = Math.max(-1, ...found.filter((a) => a.txs > 0).map((a) => a.index));
    // Start right after the last used address, not at the counter: the counter has already moved past change addresses
    // handed out by payments (and the address a quantum move went to), and those are the ones that just got coins.
    let index = full ? 0 : last + 1;
    const handedOut = full ? 0 : Math.min(Math.max(0, Number(prev.next?.[chain]) || 0), last + 1 + GAP); // payments hand out a few at most
    const need = full && !fresh ? GAP : LOOK_AHEAD;
    for (;;) {
      // A server claiming every address is used would never let the scan stop.
      if (index > MAX_INDEX) throw new Error(`The ${net.coinName} server gave answers that make no sense. Try again later.`);
      const batch = Array.from({ length: Math.min(10, need) }, (_, k) => index + k);
      const seen = await inBatches(batch, async (i) => ({ chain, index: i, address: acct.address(chain, i), ...(await stats(net, acct.address(chain, i))) }));
      for (const a of seen) if (a.txs > 0) { found.push(a); last = Math.max(last, a.index); }
      index += batch.length;
      if (index - last - 1 >= need && index >= handedOut) break;
    }
    used.push(...found.filter((a) => a.txs > 0));
  }
  used.sort((a, b) => a.chain - b.chain || a.index - b.index);
  const next: [number, number] = [0, 1].map((chain) => Math.max(0, ...used.filter((a) => a.chain === chain).map((a) => a.index + 1))) as [number, number];
  // Change addresses handed out by payments stay handed out even while they're still empty (a payment can take a while to
  // show up), up to the gap limit past the last used one, so any wallet restored from the words still finds them.
  next[1] = Math.max(next[1], Math.min(Math.max(0, Number(prev.next?.[1]) || 0), next[1] - 1 + GAP));

  // History: only addresses that changed, or still have something waiting for a block.
  const raw = new Map(prev.raw.map((t) => [t.txid, t]));
  const stale = used.filter((a) => { const b = before.get(a.address); return full || !b || b.txs !== a.txs || b.pending !== 0 || a.pending !== 0; });
  for (const list of await inBatches(stale, async (a) => (await (await api(net, `/address/${a.address}/txs`)).json()) as any[])) {
    for (const t of list) raw.set(t.txid, cut(t));
  }
  const height = Number(await (await api(net, '/blocks/tip/height')).text().catch(() => '')) || prev.height;
  const kept = [...raw.values()].sort((a, b) => Number(a.confirmed) - Number(b.confirmed) || b.height - a.height).slice(0, 100);
  // Once an address has sent, its public key is on the chain for good. So "has sent" is never unlearned, whatever a server
  // says later, and an address seen paying in the history counts too.
  const payers = new Set(kept.flatMap((t) => t.vin.map(([a]) => String(a).toLowerCase())));
  for (const a of used) a.spent = Boolean(a.spent || before.get(a.address)?.spent || payers.has(a.address.toLowerCase()));
  return {
    used, next, raw: kept, height, updated: Date.now(),
    balance: used.reduce((sum, a) => sum + a.balance, 0),
    pending: used.reduce((sum, a) => sum + Math.max(0, a.pending), 0),
  };
}

// What each transaction meant for this wallet: money in, money out (to whom, and the fee), or a move between its own addresses.
export function btcHistory(acct: BtcAccount, state: BtcState): BtcTx[] {
  const ours = new Set(state.used.map((a) => a.address));
  for (const chain of [0, 1] as const) for (let i = 0; i < state.next[chain] + LOOK_AHEAD; i++) ours.add(acct.address(chain, i));
  return state.raw.map((t) => {
    const spent = t.vin.reduce((sum, [a, v]) => sum + (ours.has(a) ? v : 0), 0);
    const back = t.vout.filter(([a]) => ours.has(a));
    const away = t.vout.filter(([a]) => !ours.has(a));
    const base = { txid: t.txid, confirmed: t.confirmed, confirmations: t.confirmed && state.height ? Math.max(1, state.height - t.height + 1) : 0, time: t.time || Math.floor(state.updated / 1000), ...(t.height && { height: t.height }) };
    if (!spent) return { ...base, incoming: true, amount: back.reduce((sum, [, v]) => sum + v, 0), on: back[0]?.[0] };
    const amount = away.reduce((sum, [, v]) => sum + v, 0);
    return { ...base, incoming: false, amount, fee: t.fee, to: away.map(([a]) => a).filter(Boolean), ...(!amount && { self: true }) };
  });
}

// The first receive address nobody has paid yet. It stays the same until it's used, like most Bitcoin wallets.
export const receiveAddress = (acct: BtcAccount, state: BtcState) => acct.address(0, state.next[0]);

export function checkAddress(net: BtcNet, address: string) {
  try {
    OutScript.encode(Address(net.network).decode(address.trim()));
  } catch {
    throw new Error(`That isn't a valid ${net.name} address`);
  }
}

export interface Fees { slow: number; normal: number; fast: number }
// Rates in satoshis per virtual byte for about an hour, half an hour and the next block. mempool.space's own estimate first,
// Blockstream's backup estimate otherwise. Never under 1, the network's floor.
// A rate a server leaves out or garbles is filled from the others (never quietly dropped to the floor, where a payment
// could sit for days), and with no usable rate at all the payment waits.
export async function btcFees(net: BtcNet): Promise<Fees> {
  const rate = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : NaN);
  let rates = [NaN, NaN, NaN];
  try {
    const j = await (await api({ ...net, apis: net.apis.filter((a) => a.includes('mempool.space') || a.includes('litecoinspace.org')) }, '/v1/fees/recommended')).json();
    rates = [j?.hourFee, j?.halfHourFee, j?.fastestFee].map(rate);
  } catch { /* the backup estimate below */ }
  if (rates.some(Number.isNaN)) {
    try {
      const j = await (await api(net, '/fee-estimates')).json();
      rates = rates.map((r, i) => (Number.isNaN(r) ? rate(j?.[['6', '3', '1'][i]!]) : r));
    } catch { /* fill from what there is */ }
  }
  const known = rates.filter((r) => !Number.isNaN(r));
  if (!known.length) throw new Error(`Couldn't get ${net.coinName} fees right now. Try again in a moment.`);
  rates = rates.map((r) => (Number.isNaN(r) ? Math.max(...known) : r));
  const floor = (n: number) => Math.max(1, Math.ceil(n));
  const slow = floor(rates[0]!);
  const normal = Math.max(floor(rates[1]!), slow);
  const fast = Math.max(floor(rates[2]!), normal);
  if (fast > MAX_RATE) throw new Error(`${net.coinName} fees look wrong right now (${fast} sat/vB). Try again in a few minutes.`);
  return { slow, normal, fast };
}

// Coins that can be spent: confirmed ones, plus this wallet's own change still waiting for a block (it can't be pulled back
// by someone else, so building on it is safe). Unconfirmed coins someone else sent to a change address aren't: the sender
// could still replace that payment and take the new one down with it (Bitcoin Core's rule too).
interface Spendable { txid: Uint8Array; index: number; witnessUtxo: { script: Uint8Array; amount: bigint }; chain: 0 | 1; at: number }
export async function spendable(acct: BtcAccount, state: BtcState): Promise<Spendable[]> {
  const net = acct.net;
  const ours = new Set(state.used.map((a) => a.address));
  const madeHere = new Set(state.raw.filter((t) => t.vin.some(([x]) => ours.has(x))).map((t) => t.txid));
  const list = await inBatches(state.used.filter((a) => a.balance > 0), async (a) => {
    const utxos = (await (await api(net, `/address/${a.address}/utxo`)).json()) as any[];
    const script = p2wpkh(acct.publicKey(a.chain, a.index), net.network).script;
    return utxos
      .filter((u) => typeof u?.txid === 'string' && /^[0-9a-f]{64}$/.test(u.txid) && Number.isSafeInteger(u.vout) && u.vout >= 0 && Number.isSafeInteger(u.value) && u.value > 0)
      .filter((u) => u.status?.confirmed === true || (a.chain === 1 && madeHere.has(u.txid)))
      .map((u) => ({ txid: hex.decode(u.txid), index: u.vout, witnessUtxo: { script, amount: BigInt(u.value) }, chain: a.chain, at: a.index }));
  });
  return list.flat();
}

// A native SegWit input is about 68 vbytes, so a coin is worth spending only if it holds more than that much fee.
const INPUT_VBYTES = 68;
const worthSpending = (c: Spendable, feeRate: number) => c.witnessUtxo.amount > BigInt(INPUT_VBYTES * feeRate);

// change: the change address index used, or null when everything went to the payee.
// sp: a silent payment (sp1...) recipient. The payment is planned with a same-size placeholder Taproot output; the real
// one-time output is worked out from the chosen coins' keys when it's signed (BIP352), before any signature.
export interface BtcPlan { tx: Transaction; fee: number; amount: number; to: string; keys: { chain: 0 | 1; index: number }[]; change: number | null; sp?: string; coins?: { txid: string; vout: number }[] }
// Picks coins and builds the payment, unsigned. 'all' sends everything, less the fee.
// A valid Taproot output key nobody can spend (BIP341's NUMS point), only ever a placeholder until signing.
const SP_PLACEHOLDER = 'tr-placeholder';
const NUMS = hex.decode('50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0');
export function planPayment(acct: BtcAccount, state: BtcState, coins: Spendable[], toText: string, amount: number | 'all', feeRate: number): BtcPlan {
  const net = acct.net;
  const sp = net.coin !== 2 && isSpAddress(toText.trim(), net.coin === 0) ? toText.trim().toLowerCase() : '';
  const to = sp ? Address(net.network).encode({ type: 'tr', pubkey: NUMS }) : toText;
  checkAddress(net, to);
  if (!Number.isSafeInteger(feeRate) || feeRate < 1 || feeRate > MAX_RATE) throw new Error('That fee rate makes no sense');
  if (amount !== 'all' && (!Number.isSafeInteger(amount) || amount <= 0)) throw new Error('Enter an amount above zero');
  const opts = { feePerByte: BigInt(feeRate), network: net.network, createTx: true, bip69: true };
  const asInputs = (list: Spendable[]) => list.map(({ txid, index, witnessUtxo }) => ({ txid, index, witnessUtxo }));
  const coinOf = (input: any) => coins.find((c) => hex.encode(c.txid) === hex.encode(input.txid) && c.index === input.index)!;
  const payTo = amount === 'all' ? [] : [{ address: to.trim(), amount: BigInt(amount) }];
  const changeAddress = amount === 'all' ? to.trim() : acct.address(1, state.next[1]);
  let picked = selectUTXO(asInputs(coins), payTo, amount === 'all' ? 'all' : 'default', { ...opts, changeAddress });
  // Coins at the same address leave together. Spending one puts the address's public key on the chain, and a coin left
  // behind there is one a large enough quantum computer could take (Bitcoin Core's avoid_reuse works the same way).
  if (amount !== 'all' && picked?.tx) {
    const from = new Set(picked.inputs.map((input: any) => { const c = coinOf(input); return `${c.chain}/${c.at}`; }));
    const chosen = new Set(picked.inputs.map((input: any) => coinOf(input)));
    // Coins worth less than their own fee (dust someone sent to the address) stay behind: sweeping them would cost more
    // than they hold, and they aren't worth stealing either.
    const whole = coins.filter((c) => from.has(`${c.chain}/${c.at}`) && (chosen.has(c) || worthSpending(c, feeRate)));
    if (whole.length > picked.inputs.length) {
      const together = selectUTXO(asInputs(whole), payTo, 'all', { ...opts, changeAddress });
      if (together?.tx && together.fee !== undefined) picked = together;
    }
  }
  if (!picked?.tx || picked.fee === undefined) throw new Error(coins.length ? `You don't have enough ${net.coinName} for that and its fee` : `No ${net.coinName} ready to send yet. Coins can be sent once they have a confirmation.`);
  const keys = picked.inputs.map((input: any) => {
    const coin = coinOf(input);
    return { chain: coin.chain, index: coin.at };
  });
  const sent = amount === 'all' ? Number(picked.outputs.reduce((sum: bigint, o: any) => sum + BigInt(o.amount), 0n)) : amount;
  if (sent < DUST) throw new Error(`That amount is too small to send on ${net.coinName}, after the fee.`);
  const plan: BtcPlan = { tx: picked.tx, fee: Number(picked.fee), amount: sent, to: to.trim(), keys, change: amount !== 'all' && picked.change ? state.next[1] : null };
  if (sp) {
    plan.sp = sp;
    plan.to = sp;
    plan.coins = picked.inputs.map((input: any) => ({ txid: hex.encode(input.txid), vout: input.index }));
  }
  return plan;
}

// Quantum safety. A Bitcoin or Litecoin address (bc1q/ltc1q) is a hash of a public key, and the key itself only appears on
// the chain once the address sends. Coins at an address that has only ever received are hidden behind that hash; coins at an
// address that has already sent are next to a public key, which a large enough quantum computer could turn into the private key.
export function exposedCoins(state: BtcState): { amount: number; addresses: number } {
  const list = state.used.filter((a) => a.spent && a.balance > 0);
  return { amount: list.reduce((sum, a) => sum + a.balance, 0), addresses: list.length };
}

// Moves every spendable coin sitting at an address that has already sent to a brand-new address of this wallet, where the
// key is hidden again. It's a payment to itself: nothing leaves the wallet but the network fee.
export function planMove(acct: BtcAccount, state: BtcState, coins: Spendable[], feeRate: number): BtcPlan {
  const out = new Set(state.used.filter((a) => a.spent).map((a) => `${a.chain}/${a.index}`));
  const exposed = coins.filter((c) => out.has(`${c.chain}/${c.at}`));
  const mine = exposed.filter((c) => worthSpending(c, feeRate));
  if (!mine.length && exposed.length) throw new Error(`The ${acct.net.coinName} left there is worth less than the fee to move it, so it's best left where it is.`);
  if (!mine.length) throw new Error(`No ${acct.net.coinName} needs moving right now. Coins still waiting for a confirmation can be moved once they have one.`);
  const index = state.next[1];
  // The new address is the next change address, so afterSend moves past it like any other change.
  return { ...planPayment(acct, state, mine, acct.address(1, index), 'all', feeRate), change: index };
}

// Signs every input with its own key, from the root key, and returns the finished payment.
export function signPayment(plan: BtcPlan, root: HDKey, net: BtcNet): { txid: string; raw: string } {
  let payee = plan.sp ? '' : hex.encode(OutScript.encode(Address(net.network).decode(plan.to)));
  if (plan.sp && plan.coins) {
    // BIP352: the output key comes from the exact coins being spent and the recipient's scan and spend keys.
    const inputs = plan.coins.map((c, i) => {
      const k = plan.keys[i]!;
      const privateKey = root.derive(`${accountPath(net)}/${k.chain}/${k.index}`).privateKey;
      if (!privateKey) throw new Error("Couldn't sign the payment");
      return { txid: c.txid, vout: c.vout, privateKey, taproot: false };
    });
    const [outputKey] = spOutputKeys(inputs, [plan.sp]);
    const placeholder = hex.encode(OutScript.encode({ type: 'tr', pubkey: NUMS }));
    let swapped = 0;
    for (let i = 0; i < plan.tx.outputsLength; i++) {
      if (hex.encode(plan.tx.getOutput(i).script!) === placeholder) { plan.tx.updateOutput(i, { script: OutScript.encode({ type: 'tr', pubkey: hex.decode(outputKey!) }) }); swapped++; }
    }
    if (swapped !== 1) throw new Error("Couldn't build the silent payment");
    payee = hex.encode(OutScript.encode({ type: 'tr', pubkey: hex.decode(outputKey!) }));
  }
  // The last check before any signature: every output pays the reviewed recipient or this wallet's own change address, the
  // recipient gets exactly the reviewed amount, and the fee is the reviewed fee.
  const changePub = plan.change != null ? root.derive(`${accountPath(net)}/1/${plan.change}`).publicKey : null;
  const change = changePub ? hex.encode(p2wpkh(changePub, net.network).script) : null;
  // (Paying this wallet's own next change address puts the payment and the change on one address; then it gets at least
  // the amount.)
  let paid = 0n;
  for (let i = 0; i < plan.tx.outputsLength; i++) {
    const out = plan.tx.getOutput(i);
    const script = hex.encode(out.script!);
    if (payee && script === payee) paid += out.amount!;
    else if (script !== change) throw new Error("This payment doesn't match what you reviewed, so nothing was sent.");
  }
  const amountOk = payee === change ? paid >= BigInt(plan.amount) : paid === BigInt(plan.amount);
  if (!payee || !amountOk || plan.tx.fee !== BigInt(plan.fee)) throw new Error("This payment doesn't match what you reviewed, so nothing was sent.");
  plan.keys.forEach(({ chain, index }, i) => {
    const key = root.derive(`${accountPath(net)}/${chain}/${index}`).privateKey;
    if (!key) throw new Error("Couldn't sign the payment");
    plan.tx.signIdx(key, i);
  });
  plan.tx.finalize();
  return { txid: plan.tx.id, raw: plan.tx.hex };
}

// Whether a server already knows this transaction (in a block or waiting for one).
export async function txSeen(net: BtcNet, txid: string): Promise<boolean> {
  for (const base of net.apis) {
    try { if ((await fetch(`${base}/tx/${txid}/status`, { signal: AbortSignal.timeout(10000) })).ok) return true; } catch { /* next server */ }
  }
  return false;
}

export async function broadcast(net: BtcNet, raw: string): Promise<string> {
  const response = await api(net, '/tx', { method: 'POST', body: raw });
  return (await response.text()).trim();
}

export const toBtc = (sats: number) => (sats / SATS).toFixed(8);
export function fromBtc(text: string, maxCoins = 21_000_000): number {
  const clean = text.trim();
  if (!/^\d*\.?\d{0,8}$/.test(clean) || clean === '' || clean === '.') throw new Error('Enter an amount, like 0.001');
  const [units, fraction = ''] = clean.split('.');
  const sats = BigInt(units || '0') * BigInt(SATS) + BigInt(fraction.padEnd(8, '0'));
  if (sats > BigInt(maxCoins) * BigInt(SATS)) throw new Error("That's more than will ever exist");
  return Number(sats);
}
