// The other coins a 12-word wallet holds as tokens, next to its Monero: Bitcoin and Litecoin (btc.ts), Ethereum with USDT
// and USDC (eth.ts), Solana with USDC and USDT (sol.ts), Tron with USDT (tron.ts). This file gives the engine one way to talk to all of them: list
// balances, history, a receive address, fee speeds, build a payment for review, sign it with keys opened only for that
// moment, and broadcast it. Everything here is public information except inside sign(), which gets the words from the vault.
import { MAINNET } from '@/wallet/network';
import { phraseSeed, rootFromSeed } from '@/wallet/phrase';
import { BLANK_BTC, BtcAccount, accountKey, broadcast as broadcastUtxo, btcFees, btcHistory, checkAddress, exposedCoins, fromBtc, planMove, planPayment, receiveAddress, signPayment, spendable, syncBtc, toBtc, txSeen, utxoNet, type BtcNet, type BtcPlan, type BtcState } from '@/wallet/btc';
import { broadcastEth, rpc as ethRpc, ethAccount, ethBalance, ethFees, ethHistory, ethNet, ethPrivateKey, isEthAddress, planEth, signEth, toUnits as ethUnits, fromUnits as ethFromUnits, tokenBalance, type EthPlan, type EthTx } from '@/wallet/eth';
import { ACTIVATION_FEE, call as tronCall, broadcastTron, isTronAddress, planTron, signTron, trc20Balance, tronAccount, tronHistory, tronNet, tronPrivateKey, trxBalance, toUnits as trxUnits, fromUnits as trxFromUnits, type TronPlan, type TronTx } from '@/wallet/tron';
import { ethTokenMeta, solTokenMeta, tronTokenMeta, type TokenMeta } from '@/wallet/tokenmeta';
import { isSpAddress } from '@/wallet/sp';
import { ethNfts, type Nft } from '@/wallet/nfts';
import { broadcastSol, isSolAddress, planSol, signSol, solAccount, solBalance, solExplorer, solHistory, solKey, solNet, tokenBalances, toUnits as solUnits, fromUnits as solFromUnits, SOL_FEE, type SolPlan, type SolTx } from '@/wallet/sol';

export type ChainKey = 'btc' | 'ltc' | 'eth' | 'sol' | 'trx';
// custom: a token someone added by its contract address (Manage tokens, Add a token). listed: it's on a known token list.
export interface AssetDef { id: string; chain: ChainKey; name: string; ticker: string; decimals: number; token?: string; native: boolean; logo: string; custom?: boolean; listed?: boolean }
export interface CustomToken { chain: 'eth' | 'sol' | 'trx'; address: string; name: string; symbol: string; decimals: number; listed: boolean }

// USDT/USDC live on several chains; each copy is its own token here, named by its chain. The test network only lists the
// test tokens that exist (Circle's USDC on Sepolia and Solana devnet).
const BUILT_IN: AssetDef[] = [
  { id: 'btc', chain: 'btc', name: 'Bitcoin', ticker: 'BTC', decimals: 8, native: true, logo: 'btc' },
  { id: 'eth', chain: 'eth', name: 'Ethereum', ticker: 'ETH', decimals: 18, native: true, logo: 'eth' },
  { id: 'sol', chain: 'sol', name: 'Solana', ticker: 'SOL', decimals: 9, native: true, logo: 'sol' },
  { id: 'ltc', chain: 'ltc', name: 'Litecoin', ticker: 'LTC', decimals: 8, native: true, logo: 'ltc' },
  { id: 'trx', chain: 'trx', name: 'Tron', ticker: 'TRX', decimals: 6, native: true, logo: 'trx' },
  ...(MAINNET
    ? [
      { id: 'usdt-eth', chain: 'eth', name: 'Tether', ticker: 'USDT', decimals: 6, token: '0xdAC17F958D2ee523a2206206994597C13D831ec7', native: false, logo: 'usdt' },
      { id: 'usdc-eth', chain: 'eth', name: 'USD Coin', ticker: 'USDC', decimals: 6, token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', native: false, logo: 'usdc' },
      { id: 'usdc-sol', chain: 'sol', name: 'USD Coin', ticker: 'USDC', decimals: 6, token: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', native: false, logo: 'usdc' },
      { id: 'usdt-sol', chain: 'sol', name: 'Tether', ticker: 'USDT', decimals: 6, token: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', native: false, logo: 'usdt' },
      { id: 'usdt-trx', chain: 'trx', name: 'Tether', ticker: 'USDT', decimals: 6, token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', native: false, logo: 'usdt' },
    ] as AssetDef[]
    : [
      { id: 'usdc-eth', chain: 'eth', name: 'USD Coin', ticker: 'USDC', decimals: 6, token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', native: false, logo: 'usdc' },
      { id: 'usdc-sol', chain: 'sol', name: 'USD Coin', ticker: 'USDC', decimals: 6, token: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', native: false, logo: 'usdc' },
    ] as AssetDef[]),
];
// Tokens people added themselves, kept in settings, shown after the built-in ones.
let CUSTOM: AssetDef[] = [];
export const customId = (chain: string, address: string) => `${chain}:${chain === 'eth' ? address.toLowerCase() : address}`;
export function setCustomAssets(list: CustomToken[]) {
  CUSTOM = (list ?? []).filter((t) => t && ['eth', 'sol', 'trx'].includes(t.chain) && t.address && Number.isInteger(t.decimals))
    .map((t) => ({ id: customId(t.chain, t.address), chain: t.chain, name: t.name || t.symbol, ticker: t.symbol, decimals: t.decimals, token: t.address, native: false, logo: '', custom: true, listed: t.listed }));
}
export const allAssets = (): AssetDef[] => [...BUILT_IN, ...CUSTOM.filter((c) => !BUILT_IN.some((b) => b.chain === c.chain && b.token?.toLowerCase() === c.token?.toLowerCase()))];
export const assetById = (id: string) => allAssets().find((a) => a.id === id);
const tokensOf = (chain: ChainKey) => allAssets().filter((a) => a.chain === chain && a.token);

// A token's name, symbol and decimals from its own contract (or Solana mint), for Add a token.
export async function lookupToken(chain: string, address: string): Promise<TokenMeta> {
  if (chain === 'eth') return ethTokenMeta(NETS.eth.rpcs, address);
  if (chain === 'sol') return solTokenMeta(NETS.sol.rpcs, address);
  if (chain === 'trx') return tronTokenMeta(NETS.trx.api, address);
  throw new Error('Tokens can be added on Ethereum, Solana or Tron');
}

// The NFTs the Ethereum address owns (read-only).
export const listNfts = (c: Chain): Promise<Nft[]> => ethNfts(NETS.eth.history, c.live.address);

export const NETS = { btc: utxoNet('btc', MAINNET), ltc: utxoNet('ltc', MAINNET), eth: ethNet(MAINNET), sol: solNet(MAINNET), trx: tronNet(MAINNET) };
export const chainName = (chain: ChainKey) => NETS[chain].name;
export const explorerFor = (chain: ChainKey, hash: string) => (chain === 'sol' ? solExplorer(NETS.sol, hash) : chain === 'eth' ? NETS.eth.explorer + hash : chain === 'trx' ? NETS.trx.explorer + hash : (NETS[chain] as BtcNet).explorer + hash);

// What a chain knows right now. Only public things: addresses, balances, history.
interface Live {
  utxo?: { acct: BtcAccount; state: BtcState };
  address: string;
  balance: string; // native coin, smallest units, as text (bigints don't survive JSON)
  tokens: Record<string, string>;
  txs: any[];
  historyAt: number;
}
export interface Chain { key: ChainKey; live: Live; scanned: boolean; updated: number; error: string; syncing: Promise<void> | null; fresh: boolean }
export type Chains = Partial<Record<ChainKey, Chain>>;

// From the words: each chain's public side. The words aren't kept.
// fresh: the words were made on this device and never used anywhere else.
export async function openChains(phrase: string, saved: Record<string, any> = {}, fresh = false): Promise<Chains> {
  const seed = await phraseSeed(phrase);
  const root = rootFromSeed(seed);
  const out: Chains = {};
  for (const key of ['btc', 'ltc'] as const) {
    const net = NETS[key];
    const state: BtcState = saved[key]?.state ?? { ...BLANK_BTC };
    out[key] = { key, live: { utxo: { acct: new BtcAccount(accountKey(root, net), net), state }, address: '', balance: '0', tokens: {}, txs: [], historyAt: 0 }, scanned: false, updated: saved[key]?.updated ?? 0, error: '', syncing: null, fresh };
  }
  out.eth = { key: 'eth', live: { address: ethAccount(root).address, balance: '0', tokens: {}, txs: [], historyAt: 0, ...saved.eth?.live }, scanned: false, updated: saved.eth?.updated ?? 0, error: '', syncing: null, fresh };
  out.sol = { key: 'sol', live: { address: solAccount(seed).address, balance: '0', tokens: {}, txs: [], historyAt: 0, ...saved.sol?.live }, scanned: false, updated: saved.sol?.updated ?? 0, error: '', syncing: null, fresh };
  out.trx = { key: 'trx', live: { address: tronAccount(root).address, balance: '0', tokens: {}, txs: [], historyAt: 0, ...saved.trx?.live }, scanned: false, updated: saved.trx?.updated ?? 0, error: '', syncing: null, fresh };
  out.trx.live.address = tronAccount(root).address;
  // Saved addresses can't be trusted over the words: always the ones just worked out.
  out.eth.live.address = ethAccount(root).address;
  out.sol.live.address = solAccount(seed).address;
  return out;
}

// What gets saved (sealed) so the next open shows numbers straight away.
export function saveable(chains: Chains) {
  const out: Record<string, any> = {};
  for (const [key, c] of Object.entries(chains) as [ChainKey, Chain][]) {
    out[key] = c.live.utxo ? { state: c.live.utxo.state, updated: c.updated } : { live: { ...c.live, utxo: undefined }, updated: c.updated };
  }
  return out;
}

const HISTORY_EVERY = 5 * 60 * 1000;
// One chain at a time, never twice at once. A failure keeps the last numbers and says why.
export function syncChain(c: Chain): Promise<void> {
  c.syncing ??= (async () => {
    try {
      if (c.live.utxo) {
        c.live.utxo.state = await syncBtc(c.live.utxo.acct, c.live.utxo.state, !c.scanned, c.fresh);
      } else if (c.key === 'eth') {
        const list = tokensOf('eth'); // read once: a token added mid-refresh must not shift the others' balances
        const [bal, ...toks] = await Promise.all([ethBalance(NETS.eth, c.live.address), ...list.map((t) => tokenBalance(NETS.eth, t.token!, c.live.address))]);
        const tokens = Object.fromEntries(list.map((t, i) => [t.token!, String(toks[i])]));
        const moved = String(bal) !== c.live.balance || JSON.stringify(tokens) !== JSON.stringify(c.live.tokens);
        c.live.balance = String(bal);
        c.live.tokens = tokens;
        if (moved || !c.scanned || Date.now() - c.live.historyAt > HISTORY_EVERY) { c.live.txs = await ethHistory(NETS.eth, c.live.address); c.live.historyAt = Date.now(); }
      } else if (c.key === 'sol') {
        const [bal, held] = await Promise.all([solBalance(NETS.sol, c.live.address), tokenBalances(NETS.sol, c.live.address, tokensOf('sol').map((t) => t.token!))]);
        const tokens = Object.fromEntries(tokensOf('sol').map((t) => [t.token!, String(held[t.token!] ?? 0n)]));
        const moved = String(bal) !== c.live.balance || JSON.stringify(tokens) !== JSON.stringify(c.live.tokens);
        c.live.balance = String(bal);
        c.live.tokens = tokens;
        if (moved || !c.scanned || Date.now() - c.live.historyAt > HISTORY_EVERY) {
          c.live.txs = await solHistory(NETS.sol, c.live.address, tokensOf('sol').map((t) => ({ mint: t.token!, symbol: t.ticker, decimals: t.decimals })));
          c.live.historyAt = Date.now();
        }
      } else if (c.key === 'trx') {
        const list = tokensOf('trx');
        const [bal, ...toks] = await Promise.all([trxBalance(NETS.trx, c.live.address), ...list.map((t) => trc20Balance(NETS.trx, t.token!, c.live.address))]);
        const tokens = Object.fromEntries(list.map((t, i) => [t.token!, String(toks[i])]));
        const moved = String(bal) !== c.live.balance || JSON.stringify(tokens) !== JSON.stringify(c.live.tokens);
        c.live.balance = String(bal);
        c.live.tokens = tokens;
        if (moved || !c.scanned || Date.now() - c.live.historyAt > HISTORY_EVERY) { c.live.txs = await tronHistory(NETS.trx, c.live.address, list.map((t) => ({ address: t.token!, symbol: t.ticker, decimals: t.decimals }))); c.live.historyAt = Date.now(); }
      }
      c.scanned = true;
      c.updated = Date.now();
      c.error = '';
    } catch (error: any) {
      c.error = String(error?.message ?? error);
    } finally {
      c.syncing = null;
    }
  })();
  return c.syncing;
}

const big = (text: string | undefined) => { try { return BigInt(text ?? '0'); } catch { return 0n; } };
const amountText = (def: AssetDef, units: bigint) => (def.chain === 'sol' ? solFromUnits(units, def.decimals) : def.chain === 'eth' ? ethFromUnits(units, def.decimals) : def.chain === 'trx' ? trxFromUnits(units, def.decimals) : toBtc(Number(units)));

// The numbers the screens show for one token.
export function view(def: AssetDef, c: Chain | undefined) {
  if (!c) return { balance: '0', pending: '0', txs: [] as any[] };
  if (c.live.utxo) {
    const { acct, state } = c.live.utxo;
    const txs = btcHistory(acct, state).slice(0, 30).map((t) => ({
      hash: t.txid, incoming: t.incoming, amount: toBtc(t.amount), confirmations: t.confirmations, confirmed: t.confirmed, time: t.time,
      ...(t.fee != null && { fee: toBtc(t.fee) }), ...(t.height && { height: t.height }), ...(t.to?.length && { to: t.to }), ...(t.on && { on: t.on }), ...(t.self && { self: true }),
    }));
    return { balance: toBtc(state.balance), pending: toBtc(state.pending), txs };
  }
  const units = def.token ? big(c.live.tokens[def.token]) : big(c.live.balance);
  // Only this token's history. Tokens nobody listed (spam that copies real names) never show.
  const mine = (t: EthTx | SolTx | TronTx) => (def.token ? t.token?.toLowerCase() === def.token.toLowerCase() : t.token === null);
  const txs = (c.live.txs as (EthTx | SolTx | TronTx)[]).filter(mine).slice(0, 30).map((t) => ({
    hash: t.hash, incoming: t.incoming, amount: t.amount, confirmations: t.confirmations, confirmed: t.confirmed, time: t.time,
    ...(t.fee && { fee: t.fee }), ...(t.height && { height: t.height }), ...((t as EthTx).to?.length && { to: (t as EthTx).to }), ...(t.on && { on: t.on }), ...((t as EthTx).self && { self: true }), ...(t.failed && { failed: true }),
  }));
  return { balance: amountText(def, units), pending: '0', txs };
}

export function receive(def: AssetDef, c: Chain): string {
  return c.live.utxo ? receiveAddress(c.live.utxo.acct, c.live.utxo.state) : c.live.address;
}

export function validAddress(def: AssetDef, address: string): boolean {
  if (def.chain === 'eth') return isEthAddress(address);
  if (def.chain === 'sol') return isSolAddress(address);
  if (def.chain === 'trx') return isTronAddress(address);
  if (def.chain === 'btc' && isSpAddress(address, MAINNET)) return true;
  try { checkAddress(NETS[def.chain] as BtcNet, address); return true; } catch { return false; }
}

const ETH_TIMES = { slow: 'About a minute', normal: 'About 30 seconds', fast: 'About 15 seconds' };
export interface SpeedChoice { key: string; label: string; time: string; note: string }
const LABEL = { slow: 'Slow', normal: 'Normal', fast: 'Fast' } as const;

export async function fees(def: AssetDef, c: Chain): Promise<SpeedChoice[]> {
  if (def.chain === 'sol') return [{ key: 'normal', label: 'Normal', time: 'A few seconds', note: `${solFromUnits(SOL_FEE, 9)} SOL` }];
  if (def.chain === 'trx') return [{ key: 'normal', label: 'Normal', time: 'About a minute', note: def.token ? 'Paid in TRX' : 'Often free' }];
  if (def.chain === 'eth') {
    const f = await ethFees(NETS.eth);
    const gas = def.token ? 65000n : 21000n;
    return (['slow', 'normal', 'fast'] as const).map((k) => ({ key: k, label: LABEL[k], time: ETH_TIMES[k], note: `Up to ${feeUp(gas * f[k].maxFeePerGas)} ETH` }));
  }
  const net = NETS[def.chain] as BtcNet;
  const r = await btcFees(net);
  return (['slow', 'normal', 'fast'] as const).map((k) => ({ key: k, label: LABEL[k], time: net.times[k], note: `${r[k]} sat/vB` }));
}
const short = (amount: string) => { const [w, f = ''] = amount.split('.'); return f ? `${w}.${f.slice(0, 6).replace(/0+$/, '') || '0'}` : w!; };
// A fee is shown rounded up to the 6 places on screen, so the review never shows less than the payment can cost.
const STEP = 10n ** 12n;
const feeUp = (wei: bigint) => short(ethFromUnits((wei + STEP - 1n) / STEP * STEP, 18));

export interface Review { amount: string; fee: string; feeTicker: string; time: string; to: string; note?: string }
export type Plan = { def: AssetDef; kind: 'utxo'; plan: BtcPlan } | { def: AssetDef; kind: 'eth'; plan: EthPlan } | { def: AssetDef; kind: 'sol'; plan: SolPlan } | { def: AssetDef; kind: 'trx'; plan: TronPlan };

// Builds the payment, unsigned, so the review shows exactly what will be sent. amount: text, or 'all'.
export async function estimate(def: AssetDef, c: Chain, to: string, amount: string, speed: string): Promise<{ plan: Plan; review: Review }> {
  const level = (Object.hasOwn(LABEL, speed) ? speed : 'normal') as 'slow' | 'normal' | 'fast';
  const all = amount === 'all';
  if (c.live.utxo) {
    const net = NETS[def.chain] as BtcNet;
    const sats = all ? 'all' : fromBtc(amount, net.maxCoins);
    if (sats !== 'all' && sats <= 0) throw new Error('Enter an amount above zero');
    if (!c.scanned) await syncChain(c);
    const rate = (await btcFees(net))[level];
    const plan = planPayment(c.live.utxo.acct, c.live.utxo.state, await spendable(c.live.utxo.acct, c.live.utxo.state), to, sats, rate);
    return { plan: { def, kind: 'utxo', plan }, review: { amount: toBtc(plan.amount), fee: toBtc(plan.fee), feeTicker: def.ticker, time: net.times[level], to: plan.to } };
  }
  if (def.chain === 'eth') {
    const units = all ? 'all' : ethUnits(amount, def.decimals);
    const plan = await planEth(NETS.eth, c.live.address, to, units, level, def.token ? { address: def.token, symbol: def.ticker, decimals: def.decimals } : null);
    return { plan: { def, kind: 'eth', plan }, review: { amount: ethFromUnits(plan.amount, def.decimals), fee: feeUp(plan.fee), feeTicker: 'ETH', time: ETH_TIMES[level], to: plan.to, note: 'The fee shown is the most it can cost. Most payments cost less.' } };
  }
  if (def.chain === 'trx') {
    const units = all ? 'all' : trxUnits(amount, def.decimals);
    const plan = await planTron(NETS.trx, c.live.address, to, units, def.token ? { address: def.token, symbol: def.ticker, decimals: def.decimals } : null);
    const note = def.token ? 'Tron burns TRX for the energy a token payment uses. The fee shown is the most it can cost.' : plan.fee >= ACTIVATION_FEE ? 'Includes 1.1 TRX to open this brand-new Tron address, a one-time cost.' : undefined;
    return { plan: { def, kind: 'trx', plan }, review: { amount: trxFromUnits(plan.amount, def.decimals), fee: trxFromUnits(plan.fee, 6), feeTicker: 'TRX', time: 'About a minute', to: plan.to, ...(note && { note }) } };
  }
  const units = all ? 'all' : solUnits(amount, def.decimals);
  const plan = await planSol(NETS.sol, c.live.address, to, units, def.token ? { mint: def.token, symbol: def.ticker, decimals: def.decimals } : null);
  return {
    plan: { def, kind: 'sol', plan },
    review: { amount: solFromUnits(plan.amount, def.decimals), fee: solFromUnits(plan.fee, 9), feeTicker: 'SOL', time: 'A few seconds', to: plan.to, ...(plan.createsAccount && { note: `Includes ${solFromUnits(plan.fee - SOL_FEE, 9)} SOL to open their ${def.ticker} account, a one-time cost on Solana.` }) },
  };
}

// Quantum safety, per chain. Bitcoin and Litecoin: the coins at addresses that have already sent (their public key is on the
// chain). Ethereum and Tron: one address each, hidden behind a hash until it sends its first payment, so whether it ever has.
// Solana addresses are public keys, so there's nothing a wallet can hide there.
export async function quantumState(c: Chain): Promise<{ checked: boolean; exposed?: string; addresses?: number; sent?: boolean }> {
  if (c.live.utxo) {
    if (!c.scanned) return { checked: false };
    const e = exposedCoins(c.live.utxo.state);
    return { checked: true, exposed: toBtc(e.amount), addresses: e.addresses };
  }
  if (c.key === 'eth') return { checked: true, sent: BigInt(await ethRpc(NETS.eth, 'eth_getTransactionCount', [c.live.address, 'pending'])) > 0n };
  if (c.key === 'trx') {
    // TronGrid's free tier pauses a caller for 5 seconds when the app's other Tron lookups use up the second's credits,
    // so a busy moment gets two more tries before the row says it couldn't check.
    let j: any;
    for (const pause of [0, 2000, 5500]) {
      if (pause) await new Promise((r) => setTimeout(r, pause));
      j = await tronCall(NETS.trx, `/v1/accounts/${c.live.address}/transactions?only_from=true&limit=1`).catch(() => null);
      if (Array.isArray(j?.data)) break;
    }
    if (!Array.isArray(j?.data)) throw new Error("Couldn't reach Tron. Check your connection.");
    return { checked: true, sent: j.data.length > 0 };
  }
  return { checked: true };
}

// The payment that moves Bitcoin or Litecoin off addresses that have already sent, to a new address of this wallet.
export async function estimateMove(def: AssetDef, c: Chain, speed: string): Promise<{ plan: Plan; review: Review }> {
  if (!c.live.utxo || def.token) throw new Error('Only Bitcoin and Litecoin coins can be moved this way');
  const level = (Object.hasOwn(LABEL, speed) ? speed : 'normal') as 'slow' | 'normal' | 'fast';
  const net = NETS[def.chain] as BtcNet;
  if (!c.scanned) await syncChain(c);
  const rate = (await btcFees(net))[level];
  const plan = planMove(c.live.utxo.acct, c.live.utxo.state, await spendable(c.live.utxo.acct, c.live.utxo.state), rate);
  return { plan: { def, kind: 'utxo', plan }, review: { amount: toBtc(plan.amount), fee: toBtc(plan.fee), feeTicker: def.ticker, time: net.times[level], to: plan.to } };
}

// Signs with keys opened from the words for this moment only, then broadcasts. A payment that reached the network counts
// as sent even when the answer got lost on the way back.
export async function sendPlan(p: Plan, phrase: string): Promise<string> {
  const seed = await phraseSeed(phrase);
  if (p.kind === 'utxo') {
    const net = NETS[p.def.chain] as BtcNet;
    const { txid, raw } = signPayment(p.plan, rootFromSeed(seed), net);
    try { return await broadcastUtxo(net, raw); } catch (error) { if (await txSeen(net, txid)) return txid; throw error; }
  }
  if (p.kind === 'eth') {
    const { hash, raw } = signEth(p.plan, ethPrivateKey(rootFromSeed(seed)));
    // The id is the hash of what was signed here; a server answering with another one doesn't change that.
    try { await broadcastEth(NETS.eth, raw); return hash; } catch (error: any) { if (/already known/i.test(String(error?.message))) return hash; throw error; }
  }
  if (p.kind === 'trx') {
    const { signature } = signTron(p.plan, tronPrivateKey(rootFromSeed(seed)));
    return broadcastTron(NETS.trx, p.plan, signature);
  }
  const { hash, raw } = signSol(p.plan, solKey(seed));
  try { await broadcastSol(NETS.sol, raw); return hash; } catch (error: any) { if (/already been processed/i.test(String(error?.message))) return hash; throw error; }
}

// After a send: the UTXO change address moves on so the next payment's change goes somewhere new.
export function afterSend(p: Plan, c: Chain) {
  if (p.kind === 'utxo' && c.live.utxo) {
    const s = c.live.utxo.state;
    // The addresses this payment spent from just put their public keys on the chain. The wallet knows that itself, so it
    // doesn't wait for a server to say so (and a server can't talk it out of it, see syncBtc).
    const from = new Set(p.plan.keys.map((k) => `${k.chain}/${k.index}`));
    const used = s.used.map((a) => (from.has(`${a.chain}/${a.index}`) ? { ...a, spent: true } : a));
    c.live.utxo.state = { ...s, used, next: p.plan.change != null ? [s.next[0], Math.max(s.next[1], p.plan.change + 1)] : s.next };
  }
}
