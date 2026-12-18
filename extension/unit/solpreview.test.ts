// What a Solana approval shows (src/dapp/solpreview.ts), checked against transactions built the way an attacker would.
// Run: node --test "unit/*.test.ts"   (from extension/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as sol from 'micro-sol-signer';
import { previewSolTx } from '../src/dapp/solpreview.ts';

const me = sol.getAddress(randomBytes(32));
const site = sol.getAddress(randomBytes(32));
const other = sol.getAddress(randomBytes(32));
const mint = sol.getAddress(randomBytes(32));
const short = (a: string) => a.slice(0, 4) + '...' + a.slice(-4);
const sys = sol.PROGRAMS.system.program.instructions.encoders;
const cb = sol.PROGRAMS.computeBudget.program.instructions.encoders;
const BLOCKHASH = sol.getAddress(randomBytes(32));
const preview = (instructions: any[], payer = me) => previewSolTx(sol.createTx(payer, instructions, BLOCKHASH), { me, mints: {} });
const text = (p: { lines: string[]; warnings: string[] }) => [...p.lines, ...p.warnings].join(' | ');

// --- Bug 1: system steps that move SOL must say how much and to whom ---

test('createAccount paid by me shows the SOL and where it goes', () => {
  const p = preview([sys.createAccount({ payer: me, newAccount: site, lamports: 5_000_000_000n, space: 0n, programAddress: sol.SYS_PROGRAM })]);
  assert.match(text(p), /5 SOL/, text(p));
  assert.ok(text(p).includes(short(site)), text(p));
});

test('createAccountWithSeed paid by me shows the SOL and where it goes', () => {
  const p = preview([sys.createAccountWithSeed({ payer: me, newAccount: site, baseAccount: me, base: me, seed: 'x', amount: 3_000_000_000n, space: 0n, programAddress: sol.SYS_PROGRAM })]);
  assert.match(text(p), /3 SOL/, text(p));
  assert.ok(text(p).includes(short(site)), text(p));
});

test('transferSolWithSeed from my seed account shows the SOL and where it goes', () => {
  const p = preview([sys.transferSolWithSeed({ source: other, baseAccount: me, destination: site, amount: 2_000_000_000n, fromSeed: 'x', fromOwner: sol.SYS_PROGRAM })]);
  assert.match(text(p), /2 SOL/, text(p));
  assert.ok(text(p).includes(short(site)), text(p));
});

test('withdrawing from a nonce account I control shows the SOL and where it goes', () => {
  const p = preview([sys.withdrawNonceAccount({ nonceAccount: other, recipientAccount: site, nonceAuthority: me, withdrawAmount: 1_500_000_000n })]);
  assert.match(text(p), /1\.5 SOL/, text(p));
  assert.ok(text(p).includes(short(site)), text(p));
});

test('handing my nonce account to someone else is a red flag', () => {
  const p = preview([sys.authorizeNonceAccount({ nonceAccount: other, nonceAuthority: me, newNonceAuthority: site })]);
  assert.equal(p.danger, true, text(p));
  assert.ok(text(p).includes(short(site)), text(p));
});

test('system steps Walnero does not explain are a red flag', () => {
  const p = preview([sys.allocate({ newAccount: me, space: 100n })]);
  assert.equal(p.danger, true, text(p));
  assert.ok(p.warnings.length > 0);
});

test('token steps Walnero does not explain (burn, mintTo, freeze) are a red flag', () => {
  for (const ins of [
    sol.token.burn({ account: other, mint, authority: me, amount: 5n }),
    sol.token.mintTo({ mint, token: other, mintAuthority: me, amount: 5n }),
    sol.token.freezeAccount({ account: other, mint, owner: me }),
    sol.token2022.burn({ account: other, mint, authority: me, amount: 5n }),
  ]) {
    const p = preview([ins]);
    assert.equal(p.danger, true, text(p));
    assert.ok(p.warnings.length > 0, text(p));
  }
});

test('a system transfer with junk bytes on the end (still valid on Solana) is a red flag, not just "a program"', () => {
  const ins = sys.transferSol({ source: me, destination: site, amount: 5_000_000_000n });
  const p = preview([{ ...ins, data: Uint8Array.from([...ins.data, 0]) }]);
  assert.equal(p.danger, true, text(p));
  assert.match(text(p), /Send 5 SOL to/, text(p));
});

test('a normal swap-shaped transaction (wrap SOL, token account, close back to me) stays calm', () => {
  const p = preview([
    cb.setComputeUnitLimit({ units: 200_000 }),
    cb.setComputeUnitPrice({ microLamports: 1_000n }),
    sol.associatedToken.createAssociatedTokenIdempotent({ payer: me, ata: other, owner: me, mint }),
    sys.transferSol({ source: me, destination: other, amount: 10_000_000n }),
    sol.token.syncNative({ account: other }),
    sol.token.closeAccount({ account: other, destination: me, owner: me }),
  ]);
  assert.equal(p.danger, false, text(p));
  assert.match(text(p), /Send 0\.01 SOL/, text(p));
});

// --- Bug 2: the network fee ---

test('a 10 SOL priority fee is shown and is a red flag', () => {
  const p = preview([
    cb.setComputeUnitLimit({ units: 1_400_000 }),
    cb.setComputeUnitPrice({ microLamports: 7_142_857_142n }),
    sys.transferSol({ source: me, destination: site, amount: 1n }),
  ]);
  // 7,142,857,142 x 1,400,000 / 1,000,000 = 9,999,999,998.8, rounded up, plus 5,000 for the one signature.
  assert.ok(p.lines.includes('Network fee 10.000004999 SOL'), text(p));
  assert.equal(p.danger, true, text(p));
});

test('a plain transfer shows its 0.000005 SOL fee and stays calm', () => {
  const p = preview([sys.transferSol({ source: me, destination: site, amount: 1_000_000n })]);
  assert.ok(p.lines.includes('Network fee 0.000005 SOL'), text(p));
  assert.equal(p.danger, false, text(p));
});

test('a price with no limit uses the default limit of 200,000 per step', () => {
  // 2 steps that aren't compute settings: 400,000 units x 50,000,000 micro-lamports = 20,000,000 lamports, + 5,000.
  const p = preview([cb.setComputeUnitPrice({ microLamports: 50_000_000n }), sys.transferSol({ source: me, destination: site, amount: 1n }), sys.transferSol({ source: me, destination: other, amount: 1n })]);
  assert.ok(p.lines.includes('Network fee up to 0.020005 SOL'), text(p));
  assert.equal(p.danger, true, text(p));
});

test('a priority fee with junk bytes on the end (the network still reads it) still counts', () => {
  const price = cb.setComputeUnitPrice({ microLamports: 7_142_857_142n });
  const p = preview([cb.setComputeUnitLimit({ units: 1_400_000 }), { ...price, data: Uint8Array.from([...price.data, 9, 9]) }, sys.transferSol({ source: me, destination: site, amount: 1n })]);
  assert.ok(p.lines.includes('Network fee 10.000004999 SOL'), text(p));
  assert.equal(p.danger, true, text(p));
});

test('when someone else pays the fee, no fee line', () => {
  const p = preview([sys.transferSol({ source: me, destination: site, amount: 1n })], site);
  assert.ok(!p.lines.some((l) => l.startsWith('Network fee')), text(p));
});

// --- Batch 2 ---

test('an unchecked token transfer (no token named, no decimals) is a red flag', () => {
  const p = preview([sol.token.transfer({ source: other, destination: site, authority: me, amount: 1_000_000n })]);
  assert.equal(p.danger, true, text(p));
  assert.ok(text(p).includes(short(site)), text(p));
});

test('closing a token account into someone else\'s pocket is a red flag', () => {
  const p = preview([sol.token.closeAccount({ account: other, destination: site, owner: me })]);
  assert.equal(p.danger, true, text(p));
  const mine = preview([sol.token.closeAccount({ account: other, destination: me, owner: me })]);
  assert.equal(mine.danger, false, text(mine));
});
