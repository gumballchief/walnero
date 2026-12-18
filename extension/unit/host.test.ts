// A site's request waits in Walnero's approval window. While it waits, the person may disconnect the site or switch wallets.
// Approving afterwards must never sign: not for a site that's no longer connected, and never with a different wallet's key
// than the one the request was shown for (src/dapp/host.ts). Run: node --test "unit/*.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';
import { pathToFileURL } from 'node:url';
import { base64 } from '@scure/base';
import type { SiteGrant } from '../src/dapp/host.ts';

// The source imports '@/...' (the build's shortcut for src/); point Node at the same files.
const SRC = path.resolve(import.meta.dirname, '../src');
// registerHooks is in Node 26 but not yet in the installed type definitions.
type Next = (specifier: string, context: unknown) => unknown;
(nodeModule as unknown as { registerHooks(hooks: { resolve(specifier: string, context: unknown, next: Next): unknown }): void }).registerHooks({
  resolve(specifier: string, context: unknown, next: Next) {
    if (specifier.startsWith('@/')) {
      const base = path.join(SRC, specifier.slice(2));
      const file = [base, base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (file) return next(pathToFileURL(file).href, context);
    }
    return next(specifier, context);
  },
});
const { dappHost } = await import('../src/dapp/host.ts');
const { ethNet } = await import('../src/wallet/eth.ts');
const { solNet } = await import('../src/wallet/sol.ts');

const PHRASES: Record<string, string> = {
  A: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  B: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
};
const SITE = 'https://site.example';

function setup() {
  const state = { wallet: 'A', grants: {} as Record<string, SiteGrant> };
  const host = dappHost({
    state: () => 'ready',
    phrase: async () => PHRASES[state.wallet]!,
    walletId: () => state.wallet,
    grants: () => state.grants,
    saveGrants: async (next) => { state.grants = next; },
    openApproval: () => {},
    waitUnlocked: async () => true,
    nets: { eth: ethNet(true), sol: solNet(true) },
    ethTokens: () => ({}),
    solMints: () => ({}),
  });
  // The approval window: waits for the next question and answers it.
  const nextQuestion = async () => {
    for (let i = 0; i < 200; i++) { const p = await host.dappPending(); if (p) return p; await new Promise((r) => setTimeout(r, 5)); }
    throw new Error('no question came');
  };
  const answer = async (ok: boolean) => { const p = await nextQuestion(); await host.dappAnswer({ id: p.id, ok }); return p; };
  const eth = (method: string, params: unknown) => host.dappRequest({ origin: SITE, chain: 'eth', method, params });
  const sol = (method: string, params: unknown) => host.dappRequest({ origin: SITE, chain: 'sol', method, params });
  const connectEth = async () => { const c = eth('eth_requestAccounts', []); await answer(true); return ((await c) as string[])[0]!; };
  const connectSol = async () => { const c = sol('connect', {}); await answer(true); return ((await c) as any).address as string; };
  return { state, host, nextQuestion, answer, eth, sol, connectEth, connectSol };
}

const HELLO = '0x68656c6c6f';

test('control: approving a waiting request signs it', async () => {
  const w = setup();
  const account = await w.connectEth();
  const signing = w.eth('personal_sign', [HELLO, account]);
  await w.answer(true);
  assert.match(String(await signing), /^0x[0-9a-f]{130}$/);
});

test('disconnecting a site turns down everything it has waiting, and a late approval signs nothing', async () => {
  const w = setup();
  const account = await w.connectEth();
  const signing = w.eth('personal_sign', [HELLO, account]);
  signing.catch(() => {});
  await w.nextQuestion();
  await w.host.dappDisconnect({ origin: SITE });
  const still = await w.host.dappPending();
  if (still) await w.host.dappAnswer({ id: still.id, ok: true });
  assert.equal(still, null, 'the request was still waiting after the site was disconnected');
  await assert.rejects(signing);
});

test('switching to a wallet the site never connected, then approving, signs nothing', async () => {
  const w = setup();
  const account = await w.connectEth();
  const signing = w.eth('personal_sign', [HELLO, account]);
  signing.catch(() => {});
  await w.nextQuestion();
  w.state.wallet = 'B';
  await w.answer(true);
  await assert.rejects(signing);
});

test('switching to another wallet that is also connected, then approving, signs nothing', async () => {
  const w = setup();
  w.state.wallet = 'B';
  await w.connectEth();
  w.state.wallet = 'A';
  const account = await w.connectEth();
  const signing = w.eth('personal_sign', [HELLO, account]);
  signing.catch(() => {});
  await w.nextQuestion();
  w.state.wallet = 'B';
  await w.answer(true);
  await assert.rejects(signing);
});

test('Solana: switching wallets while a message waits, then approving, signs nothing', async () => {
  const w = setup();
  const address = await w.connectSol();
  const signing = w.sol('signMessage', { address, message: base64.encode(new TextEncoder().encode('hello')) });
  signing.catch(() => {});
  await w.nextQuestion();
  w.state.wallet = 'B';
  await w.answer(true);
  await assert.rejects(signing);
});

// --- A site's payment: after Approve, Walnero still asks the network for fees, nonce, gas and balance before signing. ---

const TO = '0x1111111111111111111111111111111111111111';
// A stand-in Ethereum server. `during` runs when the nonce is asked for, i.e. between Approve and signing.
function ethServer(during: () => void = () => {}) {
  const sent: string[] = [];
  globalThis.fetch = (async (_url: string, init: any) => {
    const { method, params } = JSON.parse(init.body);
    if (method === 'eth_getTransactionCount') during();
    if (method === 'eth_sendRawTransaction') sent.push(params[0]);
    const result = method === 'eth_feeHistory' ? { baseFeePerGas: ['0x3b9aca00'], reward: [['0x1', '0x1', '0x1']] }
      : method === 'eth_getTransactionCount' ? '0x0'
      : method === 'eth_estimateGas' ? '0x5208'
      : method === 'eth_getBalance' ? '0xde0b6b3a7640000'
      : method === 'eth_sendRawTransaction' ? '0x' + 'ab'.repeat(32)
      : method === 'eth_chainId' ? '0x1'
      : method === 'eth_call' ? '0x'
      : null;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
  }) as typeof fetch;
  return sent;
}

test('control: an approved site payment is signed and sent', async () => {
  const w = setup();
  const sent = ethServer();
  const account = await w.connectEth();
  const paying = w.eth('eth_sendTransaction', [{ from: account, to: TO, value: '0x1' }]);
  await w.answer(true);
  assert.match(String(await paying), /^0x[0-9a-f]{64}$/);
  assert.equal(sent.length, 1);
});

test('disconnecting the site while Walnero gathers the fee and nonce sends nothing', async () => {
  const w = setup();
  const sent = ethServer(() => { w.host.dappDisconnect({ origin: SITE }); });
  const account = await w.connectEth();
  const paying = w.eth('eth_sendTransaction', [{ from: account, to: TO, value: '0x1' }]);
  paying.catch(() => {});
  await w.answer(true);
  await assert.rejects(paying);
  assert.equal(sent.length, 0, 'the payment was broadcast after the site was disconnected');
});

test('switching wallets while Walnero gathers the fee and nonce sends nothing', async () => {
  const w = setup();
  w.state.wallet = 'B';
  await w.connectEth();
  w.state.wallet = 'A';
  const sent = ethServer(() => { w.state.wallet = 'B'; });
  const account = await w.connectEth();
  const paying = w.eth('eth_sendTransaction', [{ from: account, to: TO, value: '0x1' }]);
  paying.catch(() => {});
  await w.answer(true);
  await assert.rejects(paying);
  assert.equal(sent.length, 0, 'the payment was broadcast after switching wallets');
});

test('switching wallets while a connect request waits, then approving, connects nothing', async () => {
  const w = setup();
  const connecting = w.eth('eth_requestAccounts', []);
  connecting.catch(() => {});
  await w.nextQuestion();
  w.state.wallet = 'B';
  await w.answer(true);
  await assert.rejects(connecting);
  assert.deepEqual(Object.keys(w.state.grants), [], 'a wallet the person never approved was connected');
});
