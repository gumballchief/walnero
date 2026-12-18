// Ethereum and ERC-20 tokens, from the same 12 words (MetaMask's path, so the same address MetaMask shows). Written by the
// swarm's Muse Ember workers against a hidden test (swarm/jobs/walnero-eth), reviewed and tightened by hand. Every key, hash
// and signature goes through micro-eth-signer; nothing here does its own crypto.
import { HDKey } from '@scure/bip32';
import { addr, Transaction } from 'micro-eth-signer';

export interface EthNet { name: string; chainId: bigint; rpcs: string[]; history: string; explorer: string }

export function ethNet(mainnet: boolean): EthNet {
  if (mainnet) {
    return { name: 'Ethereum', chainId: 1n, rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://cloudflare-eth.com'], history: 'https://eth.blockscout.com/api/v2', explorer: 'https://etherscan.io/tx/' };
  }
  return { name: 'Sepolia test Ethereum', chainId: 11155111n, rpcs: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'], history: 'https://eth-sepolia.blockscout.com/api/v2', explorer: 'https://sepolia.etherscan.io/tx/' };
}

export const ETH_PATH = "m/44'/60'/0'/0/0";

export function ethAccount(root: HDKey): { address: string } {
  const derived = root.derive(ETH_PATH);
  return { address: addr.fromPublicKey(derived.publicKey as Uint8Array) };
}

export function ethPrivateKey(root: HDKey): Uint8Array {
  const derived = root.derive(ETH_PATH);
  if (!derived.privateKey) throw new Error('No private key');
  return derived.privateKey;
}

export function isEthAddress(text: string): boolean {
  const t = text.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return false;
  try {
    return addr.isValid(t);
  } catch {
    return false;
  }
}

export function toUnits(text: string, decimals: number): bigint {
  const t = text.trim();
  if (!/^\d*(\.\d*)?$/.test(t) || !/\d/.test(t)) {
    throw new Error('Enter an amount, like 0.01');
  }
  const dot = t.indexOf('.');
  const intPart = dot === -1 ? t : t.slice(0, dot);
  const fracPart = dot === -1 ? '' : t.slice(dot + 1);
  if (fracPart.length > decimals) {
    throw new Error('Too many decimals for this token');
  }
  const intVal = intPart === '' ? 0n : BigInt(intPart);
  const scale = 10n ** BigInt(decimals);
  let fracVal = 0n;
  if (fracPart !== '') {
    fracVal = BigInt(fracPart) * (10n ** BigInt(decimals - fracPart.length));
  }
  return intVal * scale + fracVal;
}

export function fromUnits(value: bigint, decimals: number): string {
  if (value === 0n) return '0';
  const neg = value < 0n;
  const v = neg ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const intPart = v / scale;
  const fracPart = v % scale;
  let result: string;
  if (fracPart === 0n) {
    result = intPart.toString();
  } else {
    let frac = fracPart.toString().padStart(decimals, '0');
    while (frac.endsWith('0')) frac = frac.slice(0, -1);
    result = intPart.toString() + '.' + frac;
  }
  return neg ? '-' + result : result;
}

export async function rpc(net: EthNet, method: string, params: unknown[]): Promise<any> {
  for (const url of net.rpcs) {
    let res: any;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(10000),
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
    if (!json || typeof json !== 'object') continue;
    if ('result' in json) {
      return json.result;
    }
    if (json.error) {
      const err = json.error;
      const code = err.code;
      const msg = typeof err.message === 'string' ? err.message : '';
      const low = msg.toLowerCase();
      const serverTrouble = code === -32005 || code === -32603 || (code === -32000 && (low.includes('rate') || low.includes('limit')));
      if (serverTrouble) continue;
      throw new Error(msg);
    }
    continue;
  }
  throw new Error("Couldn't reach an Ethereum server. Check your connection.");
}

export async function ethBalance(net: EthNet, address: string): Promise<bigint> {
  const result = await rpc(net, 'eth_getBalance', [address, 'latest']);
  return BigInt(result);
}

function pad64(hex: string): string {
  return hex.padStart(64, '0');
}

export async function tokenBalance(net: EthNet, token: string, address: string): Promise<bigint> {
  const addrHex = address.startsWith('0x') || address.startsWith('0X') ? address.slice(2) : address;
  const data = '0x70a08231' + pad64(addrHex.toLowerCase());
  const result = await rpc(net, 'eth_call', [{ to: token, data }, 'latest']);
  if (result === '0x' || result === '0x0' || result === null || result === undefined) return 0n;
  return BigInt(result);
}

export interface Fee { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }
export interface EthFees { slow: Fee; normal: Fee; fast: Fee }

export async function ethFees(net: EthNet): Promise<EthFees> {
  const result = await rpc(net, 'eth_feeHistory', ['0xa', 'latest', [25, 50, 75]]);
  const baseFees = result.baseFeePerGas;
  const base = BigInt(baseFees[baseFees.length - 1]);
  const rewards = result.reward;
  const tips: bigint[] = [];
  for (let k = 0; k < 3; k++) {
    let sum = 0n;
    for (let i = 0; i < rewards.length; i++) {
      sum += BigInt(rewards[i][k]);
    }
    let tip = rewards.length ? sum / BigInt(rewards.length) : 0n;
    if (tip < 10000000n) tip = 10000000n;
    tips.push(tip);
  }
  const [t0, t1, t2] = tips as [bigint, bigint, bigint];
  const slow = t0, normal = t1 < slow ? slow : t1, fast = t2 < normal ? normal : t2;
  const make = (tip: bigint): Fee => ({ maxFeePerGas: base * 2n + tip, maxPriorityFeePerGas: tip });
  return { slow: make(slow), normal: make(normal), fast: make(fast) };
}

export interface EthToken { address: string; symbol: string; decimals: number }
export interface EthPlan { tx: any; from: string; to: string; amount: bigint; fee: bigint; token: EthToken | null }

export async function planEth(net: EthNet, from: string, to: string, amount: bigint | 'all', speed: 'slow' | 'normal' | 'fast', token?: EthToken | null): Promise<EthPlan> {
  const dest = to.trim();
  if (!isEthAddress(dest)) {
    throw new Error(`That isn't a valid ${net.name} address`);
  }
  const fee = (await ethFees(net))[speed];
  const nonce = BigInt(await rpc(net, 'eth_getTransactionCount', [from, 'pending']));
  const ethBal = await ethBalance(net, from);

  let value: bigint;
  let gasLimit: bigint;
  let maxFee: bigint;
  let fields: any;

  if (!token) {
    gasLimit = 21000n;
    const code = await rpc(net, 'eth_getCode', [dest, 'latest']);
    let vForEstimate: bigint;
    if (amount === 'all') {
      // For contract estimate in 'all' case, need provisional gas to compute value.
      // Spec defines v as whole balance for 'all'. Use ethBal.
      vForEstimate = ethBal;
    } else {
      vForEstimate = amount;
    }
    if (code !== '0x') {
      const est = await rpc(net, 'eth_estimateGas', [{ from, to: dest, value: '0x' + vForEstimate.toString(16) }]);
      gasLimit = BigInt(est) * 12n / 10n;
    }
    maxFee = gasLimit * fee.maxFeePerGas;
    if (amount === 'all') {
      value = ethBal - maxFee;
      if (value <= 0n) throw new Error("You don't have enough ETH to cover the network fee");
    } else {
      value = amount;
      if (value <= 0n) throw new Error('Enter an amount above zero');
      if (value + maxFee > ethBal) throw new Error("You don't have enough ETH for that and its network fee");
    }
    fields = { type: 'eip1559', to: dest, value, data: '0x', nonce, chainId: net.chainId, gasLimit, maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas };
  } else {
    const have = await tokenBalance(net, token.address, from);
    value = amount === 'all' ? have : amount;
    if (value <= 0n) {
      if (amount === 'all') throw new Error(`You have no ${token.symbol} to send`);
      throw new Error('Enter an amount above zero');
    }
    if (value > have) throw new Error(`You don't have enough ${token.symbol}`);
    const destHex = dest.startsWith('0x') ? dest.slice(2).toLowerCase() : dest.toLowerCase();
    const data = '0xa9059cbb' + pad64(destHex) + pad64(value.toString(16));
    const est = await rpc(net, 'eth_estimateGas', [{ from, to: token.address, data }]);
    gasLimit = BigInt(est) * 12n / 10n;
    maxFee = gasLimit * fee.maxFeePerGas;
    if (maxFee > ethBal) throw new Error("You need a little ETH to pay this payment's network fee");
    fields = { type: 'eip1559', to: token.address, value: 0n, data, nonce, chainId: net.chainId, gasLimit, maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas };
  }

  return { tx: Transaction.prepare(fields), from, to: dest, amount: value, fee: maxFee, token: token ?? null };
}

export function signEth(plan: EthPlan, privateKey: Uint8Array): { hash: string; raw: string } {
  const signed = plan.tx.signBy(privateKey);
  if (signed.sender.toLowerCase() !== plan.from.toLowerCase()) {
    throw new Error("That key is not this wallet's Ethereum key");
  }
  const hex = signed.toHex();
  const raw = hex.startsWith('0x') ? hex : '0x' + hex;
  return { hash: signed.hash, raw };
}

export async function broadcastEth(net: EthNet, raw: string): Promise<string> {
  return await rpc(net, 'eth_sendRawTransaction', [raw]);
}

export interface EthTx { hash: string; incoming: boolean; amount: string; symbol: string; token: string | null; fee?: string; confirmed: boolean; confirmations: number; time: number; height?: number; to?: string[]; on?: string; self?: boolean; failed?: boolean }

async function fetchHistoryList(url: string): Promise<any[]> {
  try {
    const res = await fetch(url);
    if (!res.ok) return [];
    const json = await res.json();
    if (json && Array.isArray(json.items)) return json.items;
    return [];
  } catch {
    return [];
  }
}

function timeOf(timestamp: any): number {
  if (!timestamp) return 0;
  const t = Math.floor(Date.parse(timestamp) / 1000);
  return Number.isNaN(t) ? 0 : t;
}

export async function ethHistory(net: EthNet, address: string): Promise<EthTx[]> {
  const txs = await fetchHistoryList(`${net.history}/addresses/${address}/transactions`);
  const transfers = await fetchHistoryList(`${net.history}/addresses/${address}/token-transfers?type=ERC-20`);
  const me = address.toLowerCase();
  const out: EthTx[] = [];

  for (const item of txs) {
    try {
    const fromHash = item.from?.hash?.toLowerCase();
    const toHash = item.to?.hash?.toLowerCase();
    const sentByMe = fromHash === me;
    if (!(item.value !== '0' || sentByMe)) continue;
    const entry: EthTx = {
      hash: item.hash,
      incoming: !sentByMe,
      amount: fromUnits(BigInt(item.value), 18),
      symbol: 'ETH',
      token: null,
      confirmed: (item.confirmations ?? 0) > 0,
      confirmations: item.confirmations ?? 0,
      time: timeOf(item.timestamp),
    };
    if (sentByMe && item.fee && item.fee.value !== undefined && item.fee.value !== null) {
      entry.fee = fromUnits(BigInt(item.fee.value), 18);
    }
    if (item.block_number !== undefined && item.block_number !== null) {
      entry.height = item.block_number;
    }
    if (sentByMe && item.to && item.to.hash) {
      entry.to = [item.to.hash];
    }
    if (entry.incoming) {
      entry.on = address;
    }
    if (fromHash === me && toHash === me) {
      entry.self = true;
    }
    const failed = item.status === 'error' || (item.result !== undefined && item.result !== null && item.result !== 'success');
    // Per spec: failed when status is 'error' or result is not 'success' (only when result is present)
    // The above handles result-present case; status error handled regardless.
    // However need to avoid marking failed when result absent and status not error:
    // already not marked in that case.
    if (failed) {
      entry.failed = true;
    }
    out.push(entry);
    } catch { /* an item that doesn't parse is skipped */ }
  }

  for (const item of transfers) {
    try {
    const toHash = item.to?.hash?.toLowerCase();
    const incoming = toHash === me;
    const decimals = Number(item.total?.decimals ?? item.token?.decimals ?? 18);
    const entry: EthTx = {
      hash: item.transaction_hash,
      incoming,
      amount: fromUnits(BigInt(item.total.value), decimals),
      symbol: item.token?.symbol ?? '?',
      token: item.token?.address_hash,
      confirmed: true,
      confirmations: 1,
      time: timeOf(item.timestamp),
      height: item.block_number,
    };
    if (!incoming && item.to && item.to.hash) {
      entry.to = [item.to.hash];
    }
    if (incoming) {
      entry.on = address;
    }
    // A token payment this wallet sent is also an ETH transaction of 0 that only paid the fee: show one entry, with the fee.
    const native = out.findIndex((t) => t.hash === entry.hash && t.token === null && !t.incoming && t.amount === '0');
    if (native >= 0) {
      if (!incoming && out[native]!.fee) entry.fee = out[native]!.fee;
      if (out[native]!.failed) entry.failed = true;
      out.splice(native, 1);
    }
    out.push(entry);
    } catch { /* an item that doesn't parse is skipped */ }
  }

  out.sort((a, b) => b.time - a.time);
  return out.slice(0, 50);
}
