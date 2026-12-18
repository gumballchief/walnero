// Solana and SPL tokens (USDC, USDT), from the same 12 words at Phantom's path, so it's the same address Phantom shows.
// Written by the swarm's Muse Ember / Spark workers against a hidden test (swarm/jobs/walnero-sol), reviewed by hand.
// Keys come from SLIP-10 (checked against its official vectors); every signature and transaction is micro-sol-signer's.
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { base58 } from '@scure/base';
import * as sol from 'micro-sol-signer';

export interface SolNet { name: string; rpcs: string[]; cluster: 'mainnet' | 'devnet' }

export function solNet(mainnet: boolean): SolNet {
  if (mainnet) {
    return { name: 'Solana', rpcs: ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'], cluster: 'mainnet' };
  }
  return { name: 'Solana devnet', rpcs: ['https://api.devnet.solana.com'], cluster: 'devnet' };
}

export function solExplorer(net: SolNet, signature: string): string {
  const base = `https://solscan.io/tx/${signature}`;
  return net.cluster === 'devnet' ? `${base}?cluster=devnet` : base;
}

export const SOL_PATH = "m/44'/501'/0'/0'";

export function slip10(seed: Uint8Array, path: string): { key: Uint8Array; chainCode: Uint8Array } {
  const I = hmac(sha512, new TextEncoder().encode('ed25519 seed'), seed);
  let key: Uint8Array = I.slice(0, 32);
  let chainCode: Uint8Array = I.slice(32, 64);
  if (path === 'm') return { key, chainCode };
  const segments = path.split('/').slice(1);
  for (const seg of segments) {
    if (!seg.endsWith("'")) throw new Error('Only hardened paths');
    const num = Number(seg.slice(0, -1));
    const index = num + 0x80000000;
    const data = new Uint8Array(37);
    data[0] = 0;
    data.set(key, 1);
    data[33] = (index >>> 24) & 0xff;
    data[34] = (index >>> 16) & 0xff;
    data[35] = (index >>> 8) & 0xff;
    data[36] = index & 0xff;
    const next = hmac(sha512, chainCode, data);
    key = next.slice(0, 32);
    chainCode = next.slice(32, 64);
  }
  return { key, chainCode };
}

export function solKey(seed: Uint8Array): Uint8Array {
  return slip10(seed, SOL_PATH).key;
}

export function solAccount(seed: Uint8Array): { address: string } {
  return { address: sol.getAddress(solKey(seed)) };
}

export function isSolAddress(text: string): boolean {
  try {
    if (typeof text !== 'string') return false;
    const t = text.trim();
    if (t.length < 32 || t.length > 44) return false;
    if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(t)) return false;
    const decoded = base58.decode(t);
    return decoded.length === 32;
  } catch {
    return false;
  }
}

export function toUnits(text: string, decimals: number): bigint {
  const t = text.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(t)) {
    throw new Error('Enter an amount, like 0.01');
  }
  const dot = t.indexOf('.');
  const intPart = dot === -1 ? t : t.slice(0, dot);
  const fracPart = dot === -1 ? '' : t.slice(dot + 1);
  if (fracPart.length > decimals) {
    throw new Error('Too many decimals for this token');
  }
  const scale = 10n ** BigInt(decimals);
  const whole = intPart === '' ? 0n : BigInt(intPart);
  const fracPadded = decimals === 0 ? '' : fracPart.padEnd(decimals, '0');
  const frac = fracPadded === '' ? 0n : BigInt(fracPadded);
  return whole * scale + frac;
}

export function fromUnits(value: bigint, decimals: number): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const sign = neg ? '-' : '';
  if (decimals === 0) return sign + abs.toString();
  const digits = abs.toString().padStart(decimals + 1, '0');
  const intPart = digits.slice(0, digits.length - decimals);
  const fracPart = digits.slice(digits.length - decimals).replace(/0+$/, '');
  if (fracPart === '') return sign + intPart;
  return `${sign}${intPart}.${fracPart}`;
}

export async function rpc(net: SolNet, method: string, params: unknown[]): Promise<any> {
  for (const url of net.rpcs) {
    let res: any;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      continue;
    }
    if (!res.ok) continue;
    let json: any;
    try {
      json = await res.json();
    } catch {
      continue;
    }
    if (json === null || typeof json !== 'object') continue;
    if ('result' in json) return json.result;
    if (json.error) {
      const code = json.error.code;
      if (code === -32005 || code === -32603) continue;
      throw new Error(json.error.message);
    }
    continue;
  }
  throw new Error("Couldn't reach a Solana server. Check your connection.");
}

export async function solBalance(net: SolNet, address: string): Promise<bigint> {
  const result = await rpc(net, 'getBalance', [address, { commitment: 'confirmed' }]);
  return BigInt(result.value);
}

export interface SplToken { mint: string; symbol: string; decimals: number }

// The owner's balance of each listed token, read from their token accounts in one request. (Free public servers refuse
// the heavier "every token account of this owner" request, and asking only for listed tokens keeps spam out anyway.)
export async function tokenBalances(net: SolNet, address: string, mints: string[]): Promise<Record<string, bigint>> {
  const out: Record<string, bigint> = {};
  if (!mints.length) return out;
  const accounts = mints.map((mint) => sol.tokenAddress({ mint, owner: address, tokenProgram: sol.TOKEN_PROGRAM }));
  const result = await rpc(net, 'getMultipleAccounts', [accounts, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const values: any[] = Array.isArray(result?.value) ? result.value : [];
  mints.forEach((mint, i) => {
    const info = values[i]?.data?.parsed?.info;
    out[mint] = info && info.mint === mint && info.owner === address && info.tokenAmount?.amount !== undefined ? BigInt(info.tokenAmount.amount) : 0n;
  });
  return out;
}

export const SOL_FEE = 5000n;
export const RENT_EXEMPT = 890880n;
export const TOKEN_ACCOUNT_RENT = 2039280n;

export interface SolPlan { tx: string; from: string; to: string; amount: bigint; fee: bigint; token: SplToken | null; createsAccount: boolean }

export async function planSol(net: SolNet, from: string, to: string, amount: bigint | 'all', token?: SplToken | null): Promise<SolPlan> {
  const dest = to.trim();
  if (!isSolAddress(dest)) throw new Error(`That isn't a valid ${net.name} address`);
  if (dest === from) throw new Error("That's this wallet's own address");
  const blockhashResult = await rpc(net, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const blockhash = blockhashResult.value.blockhash;
  const bal = await solBalance(net, from);

  if (!token) {
    let value: bigint;
    if (amount === 'all') {
      value = bal - SOL_FEE;
      if (value <= 0n) throw new Error("You don't have enough SOL to cover the network fee");
    } else {
      value = amount;
      if (value <= 0n) throw new Error('Enter an amount above zero');
      if (value + SOL_FEE > bal) throw new Error("You don't have enough SOL for that and its network fee");
    }
    const left = bal - value - SOL_FEE;
    if (left > 0n && left < RENT_EXEMPT) throw new Error('Leave at least 0.00089088 SOL in the wallet, or send everything');
    const toBal = await solBalance(net, dest);
    if (toBal === 0n && value < RENT_EXEMPT) throw new Error('A new Solana address needs at least 0.00089088 SOL');
    const tx = sol.createTransferSol(from, dest, value, blockhash);
    return { tx, from, to: dest, amount: value, fee: SOL_FEE, token: null, createsAccount: false };
  }

  // Tokens go to the person's wallet address; their token account is worked out from it. A token account pasted in its
  // place isn't on the curve, and tokens sent "to" it would land in an account nobody controls.
  if (!sol.isOnCurve(dest)) throw new Error("Paste the person's Solana wallet address, not a token account");
  const have = (await tokenBalances(net, from, [token.mint]))[token.mint] ?? 0n;
  const value = amount === 'all' ? have : amount;
  if (value <= 0n) {
    throw new Error(amount === 'all' ? `You have no ${token.symbol} to send` : 'Enter an amount above zero');
  }
  if (value > have) throw new Error(`You don't have enough ${token.symbol}`);
  const source = sol.tokenAddress({ mint: token.mint, owner: from, tokenProgram: sol.TOKEN_PROGRAM });
  const destAta = sol.tokenAddress({ mint: token.mint, owner: dest, tokenProgram: sol.TOKEN_PROGRAM });
  const info = await rpc(net, 'getAccountInfo', [destAta, { encoding: 'base64', commitment: 'confirmed' }]);
  const exists = info?.value != null;
  const instructions: any[] = [];
  if (!exists) {
    instructions.push(sol.associatedToken.createAssociatedTokenIdempotent({ payer: from, ata: destAta, owner: dest, mint: token.mint, tokenProgram: sol.TOKEN_PROGRAM } as any));
  }
  instructions.push(sol.token.transferChecked({ source, mint: token.mint, destination: destAta, authority: from, amount: value, decimals: token.decimals }));
  const fee = SOL_FEE + (exists ? 0n : TOKEN_ACCOUNT_RENT);
  if (bal < fee) throw new Error("You need a little SOL to pay this payment's network fee");
  const tx = sol.createTx(from, instructions, blockhash);
  return { tx, from, to: dest, amount: value, fee, token, createsAccount: !exists };
}

export function signSol(plan: SolPlan, privateKey: Uint8Array): { hash: string; raw: string } {
  if (sol.getAddress(privateKey) !== plan.from) throw new Error("That key is not this wallet's Solana key");
  const [hash, raw] = sol.signTx(privateKey, plan.tx);
  return { hash, raw };
}

export async function broadcastSol(net: SolNet, raw: string): Promise<string> {
  return await rpc(net, 'sendTransaction', [raw, { encoding: 'base64', preflightCommitment: 'confirmed' }]);
}

export interface SolTx { hash: string; incoming: boolean; amount: string; symbol: string; token: string | null; fee?: string; confirmed: boolean; confirmations: number; time: number; height?: number; on?: string; failed?: boolean }

export async function solHistory(net: SolNet, address: string, tokens: SplToken[]): Promise<SolTx[]> {
  const out: SolTx[] = [];
  try {
    let sigs: any;
    try {
      sigs = await rpc(net, 'getSignaturesForAddress', [address, { limit: 20 }]);
    } catch {
      return [];
    }
    if (!Array.isArray(sigs)) return [];
    for (let start = 0; start < sigs.length; start += 5) {
      const chunk = sigs.slice(start, start + 5);
      await Promise.all(chunk.map(async (sig: any) => {
        try {
          let t: any;
          try {
            t = await rpc(net, 'getTransaction', [sig.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
          } catch {
            return;
          }
          if (!t) return;
          const keys = t.transaction.message.accountKeys.map((k: any) => typeof k === 'string' ? k : k.pubkey);
          const i = keys.indexOf(address);
          if (i < 0) return;
          const paidFee = keys[0] === address;
          const fee = BigInt(t.meta.fee ?? 0);
          const delta = BigInt(t.meta.postBalances[i]) - BigInt(t.meta.preBalances[i]) + (paidFee ? fee : 0n);

          let tokenEntry: { symbol: string; mint: string; amt: string; incoming: boolean } | null = null;
          for (const tok of tokens) {
            const sum = (list: any) => {
              let s = 0n;
              for (const b of list ?? []) {
                if (b.owner === address && b.mint === tok.mint && b.uiTokenAmount && b.uiTokenAmount.amount !== undefined) {
                  s += BigInt(b.uiTokenAmount.amount);
                }
              }
              return s;
            };
            const change = sum(t.meta.postTokenBalances) - sum(t.meta.preTokenBalances);
            if (change !== 0n) {
              tokenEntry = { symbol: tok.symbol, mint: tok.mint, amt: fromUnits(change < 0n ? -change : change, tok.decimals), incoming: change > 0n };
              break;
            }
          }

          let symbol: string;
          let tokenMint: string | null;
          let amt: string;
          let incoming: boolean;
          if (tokenEntry) {
            symbol = tokenEntry.symbol;
            tokenMint = tokenEntry.mint;
            amt = tokenEntry.amt;
            incoming = tokenEntry.incoming;
          } else if (delta !== 0n) {
            symbol = 'SOL';
            tokenMint = null;
            amt = fromUnits(delta < 0n ? -delta : delta, 9);
            incoming = delta > 0n;
          } else {
            return;
          }

          const entry: SolTx = {
            hash: sig.signature,
            incoming,
            amount: amt,
            symbol,
            token: tokenMint,
            confirmed: sig.confirmationStatus === 'confirmed' || sig.confirmationStatus === 'finalized',
            confirmations: sig.confirmationStatus === 'finalized' ? 32 : sig.confirmationStatus === 'confirmed' ? 1 : 0,
            time: sig.blockTime ?? t.blockTime ?? 0,
          };
          if (paidFee) entry.fee = fromUnits(fee, 9);
          if (typeof t.slot === 'number') entry.height = t.slot;
          if (incoming) entry.on = address;
          if (t.meta.err !== null && t.meta.err !== undefined) entry.failed = true;
          out.push(entry);
        } catch {
          return;
        }
      }));
    }
  } catch {
    return out.sort((a, b) => b.time - a.time).slice(0, 20);
  }
  out.sort((a, b) => b.time - a.time);
  return out.slice(0, 20);
}
