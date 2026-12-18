// Runs in the wallet engine and answers websites' Ethereum and Solana requests (the "connect to sites" feature). Nothing is
// signed or sent until the person approves it in Walnero's own window, and a site's name comes from Chrome (the background
// page reads it off the tab), never from the page itself. Keys are opened from the 12 words only for the moment of signing.
// The request checks are the swarm's (dapp-eth.ts, dapp-sol.ts) and so are the plain-English previews (ethpreview.ts,
// solpreview.ts); signing is micro-eth-signer's and micro-sol-signer's, with deterministic signatures like MetaMask's.
import { eip191Signer, signTyped, Transaction } from 'micro-eth-signer';
import * as sol from 'micro-sol-signer';
import { base58 } from '@scure/base';
import { handleEthRequest, type EthDappContext } from '@/dapp/dapp-eth';
import { handleSolRequest, type SolDappContext } from '@/dapp/dapp-sol';
import { previewEthTx, previewTypedData, formatUnits } from '@/dapp/ethpreview';
import { previewSolTx } from '@/dapp/solpreview';
import { phraseSeed, rootFromSeed } from '@/wallet/phrase';
import { broadcastEth, ethAccount, ethBalance, ethFees, ethPrivateKey, isEthAddress, rpc as ethRpc, type EthNet } from '@/wallet/eth';
import { broadcastSol, solAccount, solKey, type SolNet } from '@/wallet/sol';

/** A site this wallet connected to, with the addresses it was given. Keyed `${walletId}|${origin}`. */
export interface SiteGrant { eth: string; sol: string; at: number }
type Kind = 'connect' | 'sign-message' | 'sign-typed' | 'send-tx' | 'sign-tx';
interface Pending { id: string; origin: string; chain: 'eth' | 'sol'; kind: Kind; details: any; created: number; resolve: (ok: boolean) => void }

export interface HostDeps {
  state(): 'locked' | 'no-phrase' | 'ready';
  phrase(): Promise<string | null>;
  walletId(): string | null;
  grants(): Record<string, SiteGrant>;
  saveGrants(next: Record<string, SiteGrant>): Promise<void>;
  openApproval(): void;
  waitUnlocked(): Promise<boolean>;
  nets: { eth: EthNet; sol: SolNet };
  ethTokens(): Record<string, { symbol: string; decimals: number }>;
  solMints(): Record<string, { symbol: string; decimals: number }>;
}

const WAIT_MS = 10 * 60 * 1000;
const hex = (n: bigint) => '0x' + n.toString(16);
// A node's number answer, checked: never let an empty or odd answer turn into 0.
const quantity = (v: unknown) => { if (typeof v !== 'string' || !/^0x[0-9a-fA-F]+$/.test(v)) throw new Error("An Ethereum server gave an answer Walnero can't use. Try again."); return BigInt(v); };

export function dappHost(deps: HostDeps) {
  const pending: Pending[] = [];
  let seq = 0;

  const grantKey = (origin: string) => `${deps.walletId()}|${origin}`;
  const grant = (origin: string) => (deps.walletId() ? deps.grants()[grantKey(origin)] : undefined);

  // Queues a question for the approval window and waits for the answer (or ten minutes, which counts as no).
  const ask = (origin: string, chain: 'eth' | 'sol', kind: Kind, details: any) => new Promise<boolean>((resolve) => {
    const p: Pending = { id: `${Date.now().toString(36)}-${++seq}`, origin, chain, kind, details, created: Date.now(), resolve };
    pending.push(p);
    const timer = setTimeout(() => answer(p.id, false), WAIT_MS);
    p.resolve = (ok) => { clearTimeout(timer); resolve(ok); };
    deps.openApproval();
  });
  const answer = (id: string, ok: boolean) => {
    const i = pending.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const [p] = pending.splice(i, 1);
    p!.resolve(ok);
    return true;
  };

  // The keys, opened from the words for one signature and then dropped.
  const keys = async () => {
    if (!(await deps.waitUnlocked())) throw new Error('Unlock Walnero to continue.');
    const phrase = await deps.phrase();
    if (!phrase) throw new Error('This wallet has no Ethereum or Solana account. Make a 12-word wallet to use sites.');
    const seed = await phraseSeed(phrase);
    return { root: rootFromSeed(seed), seed };
  };

  async function connect(origin: string, chain: 'eth' | 'sol'): Promise<boolean> {
    if (deps.state() === 'no-phrase') throw new Error('This wallet has no Ethereum or Solana account. Make a 12-word wallet to use sites.');
    // The wallet that's open when the site asks is the one the person agrees to connect; a switch before saving connects nothing.
    const asked = deps.walletId();
    if (!(await ask(origin, chain, 'connect', {}))) return false;
    const { root, seed } = await keys();
    if (deps.walletId() !== asked) throw Object.assign(new Error('Walnero switched wallets while this was waiting, so nothing was connected. Try again.'), { code: 4001 });
    const next = { ...deps.grants(), [grantKey(origin)]: { eth: ethAccount(root).address, sol: solAccount(seed).address, at: Date.now() } };
    await deps.saveGrants(next);
    return true;
  }
  async function disconnect(origin: string) {
    const next = { ...deps.grants() };
    delete next[grantKey(origin)];
    await deps.saveGrants(next);
    // Anything the site still has waiting is answered no, so it can't be approved (and signed) afterwards.
    for (const p of [...pending]) if (p.origin === origin) answer(p.id, false);
  }

  // The keys for a signature the person just approved, but only if nothing changed while the request waited: the site is
  // still connected to the wallet that's open now, and the account signing is the one the request was shown for. Switching
  // wallets, or disconnecting the site, in the meantime means nothing is signed.
  const approvedKeys = async (origin: string, chain: 'eth' | 'sol', shownFor: string | undefined) => {
    const k = await keys();
    const g = grant(origin);
    if (!g) throw Object.assign(new Error('This site was disconnected, so nothing was signed.'), { code: 4100 });
    const mine = chain === 'eth' ? ethAccount(k.root).address : solAccount(k.seed).address;
    const same = (a: string | undefined) => (chain === 'eth' ? a?.toLowerCase() === mine.toLowerCase() : a === mine);
    if (!same(g[chain]) || !same(shownFor)) throw Object.assign(new Error('Walnero switched wallets while this was waiting, so nothing was signed. Try again.'), { code: 4100 });
    return k;
  };
  // The same check again at the last moment, for steps that wait on the network after the keys came out (a payment asks for
  // the fee, nonce, gas and balance first): the site must still be connected to this account, or nothing goes out.
  const stillApproved = (origin: string, chain: 'eth' | 'sol', account: string) => {
    const g = grant(origin);
    if (!g) throw Object.assign(new Error('This site was disconnected, so nothing was sent.'), { code: 4100 });
    const same = chain === 'eth' ? g.eth?.toLowerCase() === account.toLowerCase() : g.sol === account;
    if (!same) throw Object.assign(new Error('Walnero switched wallets while this was waiting, so nothing was sent. Try again.'), { code: 4100 });
  };

  function ethContext(origin: string): EthDappContext {
    const net = deps.nets.eth;
    // The account this request was shown for (set when it's put to the person); signing must use exactly that one.
    let shownFor: string | undefined;
    return {
      origin,
      isConnected: () => Boolean(grant(origin)),
      connect: () => connect(origin, 'eth'),
      disconnect: () => disconnect(origin),
      account: () => grant(origin)!.eth,
      chainId: () => hex(net.chainId),
      approve: async (kind, details) => {
        const me = grant(origin)!.eth;
        shownFor = me;
        const tokens = deps.ethTokens();
        // Coins Walnero lists (or you added) show by name; anything else shows its full address.
        const opts = { me, tokens, names: Object.fromEntries(Object.entries(tokens).map(([a, tk]) => [a, tk.symbol])) };
        let shown: any = details;
        if (kind === 'sign-typed') shown = { ...details, preview: previewTypedData(details.typed, opts) };
        if (kind === 'send-tx') {
          shown = { preview: previewEthTx(details, opts), to: details.to, value: formatUnits(details.value, 18) };
          // The network fee it will most likely cost, worked out before asking.
          try {
            const fee = (await ethFees(net)).normal;
            const gas = details.gas ?? BigInt(await ethRpc(net, 'eth_estimateGas', [{ from: me, to: details.to, value: hex(details.value), data: details.data }])) * 12n / 10n;
            shown.fee = formatUnits(gas * fee.maxFeePerGas, 18);
          } catch (error: any) {
            // The network refusing to estimate means this would fail if sent now (not enough funds, or the contract says no).
            shown.wouldFail = /revert|insufficient|exceeds|underflow|fail/i.test(String(error?.message ?? error));
          }
        }
        return ask(origin, 'eth', kind, shown);
      },
      signPersonal: async (message) => eip191Signer.sign(message, ethPrivateKey((await approvedKeys(origin, 'eth', shownFor)).root), false),
      signTyped: async (typed) => signTyped(typed, ethPrivateKey((await approvedKeys(origin, 'eth', shownFor)).root), false),
      sendTransaction: async ({ to, value, data, gas }) => {
        if (!isEthAddress(to)) throw new Error("That isn't a valid Ethereum address");
        const { root } = await approvedKeys(origin, 'eth', shownFor);
        const from = ethAccount(root).address;
        const fee = (await ethFees(net)).normal;
        const nonce = quantity(await ethRpc(net, 'eth_getTransactionCount', [from, 'pending']));
        const gasLimit = gas ?? quantity(await ethRpc(net, 'eth_estimateGas', [{ from, to, value: hex(value), data }])) * 12n / 10n;
        if (value + gasLimit * fee.maxFeePerGas > (await ethBalance(net, from))) throw new Error("You don't have enough ETH for that and its network fee");
        stillApproved(origin, 'eth', from);
        const tx = Transaction.prepare({ type: 'eip1559', to, value, data, nonce, chainId: net.chainId, gasLimit, maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas });
        const signed = tx.signBy(ethPrivateKey(root));
        if (signed.sender.toLowerCase() !== from.toLowerCase()) throw new Error("That key is not this wallet's Ethereum key");
        const raw = signed.toHex();
        try { return (await broadcastEth(net, raw.startsWith('0x') ? raw : '0x' + raw)) || signed.hash; } catch (error: any) { if (/already known/i.test(String(error?.message))) return signed.hash; throw error; }
      },
      rpc: (method, params) => ethRpc(net, method, params),
    };
  }

  function solContext(origin: string): SolDappContext {
    const preview = (tx: string) => previewSolTx(tx, { me: grant(origin)!.sol, mints: deps.solMints() });
    // The account this request was shown for (set when it's put to the person); signing must use exactly that one.
    let shownFor: string | undefined;
    return {
      origin,
      isConnected: () => Boolean(grant(origin)),
      connect: () => connect(origin, 'sol'),
      disconnect: () => disconnect(origin),
      address: () => grant(origin)!.sol,
      preview,
      approve: (kind, details) => { shownFor = grant(origin)?.sol; return ask(origin, 'sol', kind, details); },
      signMessage: async (message) => base58.decode(sol.signBytes(solKey((await approvedKeys(origin, 'sol', shownFor)).seed), message)),
      signTransaction: async (tx) => sol.signTx(solKey((await approvedKeys(origin, 'sol', shownFor)).seed), tx)[1],
      sendTransaction: async (signed) => { stillApproved(origin, 'sol', shownFor ?? ''); return broadcastSol(deps.nets.sol, signed); },
    };
  }

  return {
    /** A website's request, from the background page. `origin` is Chrome's, never the page's own claim. */
    async dappRequest({ origin, chain, method, params }: { origin: string; chain: string; method: string; params: unknown }) {
      if (!/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(String(origin))) throw Object.assign(new Error('Walnero only works with secure (https) sites.'), { code: 4100 });
      if (chain === 'eth') return handleEthRequest(ethContext(origin), String(method), params);
      if (chain === 'sol') return handleSolRequest(solContext(origin), String(method), params);
      throw new Error('Unknown chain');
    },
    /** The oldest question waiting for the approval window, without its callback. */
    async dappPending() {
      const p = pending[0];
      return p ? { id: p.id, origin: p.origin, chain: p.chain, kind: p.kind, details: p.details, waiting: pending.length, connected: Boolean(grant(p.origin)) } : null;
    },
    async dappAnswer({ id, ok }: { id: string; ok: boolean }) { return answer(String(id), ok === true); },
    /** Closing the approval window says no to everything still waiting. */
    async dappRejectAll() { for (const p of [...pending]) answer(p.id, false); return true; },
    async dappSites() {
      const prefix = `${deps.walletId()}|`;
      return Object.entries(deps.grants()).filter(([k]) => k.startsWith(prefix)).map(([k, g]) => ({ origin: k.slice(prefix.length), at: g.at })).sort((a, b) => b.at - a.at);
    },
    async dappDisconnect({ origin }: { origin: string }) { await disconnect(String(origin)); return true; },
  };
}
