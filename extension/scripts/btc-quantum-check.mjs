// Quantum safety checks for Bitcoin and Litecoin, with made-up coins and no money involved.
//  1. Coins at one address leave together: a payment that needs only one of an address's coins takes all of them, so no coin
//     is left next to a public key the payment just put on the chain.
//  2. An address nobody else's coins share is left alone, and sending everything still works.
//  3. exposedCoins counts only coins at addresses that have already sent.
//  4. planMove takes exactly those coins to the next new change address, and the signed payment verifies.
//  5. With nothing exposed, planMove says so instead of building a payment.
//  6. Dust someone sends to a used address (worth less than its own fee) stays out of whole-address spends and moves.
//  7. Once a sync has seen an address send, a server later saying it never did doesn't make its coins look safe.
//  8. Litecoin gets the same rules as 1 to 5.
// Run with: node --experimental-strip-types scripts/btc-quantum-check.mjs
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import { OutScript, SigHash, Transaction, p2wpkh } from '@scure/btc-signer';
import { rootKey } from '../src/wallet/phrase.ts';
import { BLANK_BTC, BtcAccount, accountKey, btcFees, btcNet, exposedCoins, planMove, planPayment, signPayment, spendable, syncBtc, utxoNet } from '../src/wallet/btc.ts';

let failed = 0;
const check = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); };
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const root = await rootKey(PHRASE);

for (const [label, net] of [['Bitcoin', btcNet(true)], ['Litecoin', utxoNet('ltc', true)]]) {
  const acct = new BtcAccount(accountKey(root, net), net);
  let n = 0;
  const coin = (chain, index, sats) => ({ txid: hex.decode((++n).toString(16).padStart(64, '0')), index: 0, witnessUtxo: { script: p2wpkh(acct.publicKey(chain, index), net.network).script, amount: BigInt(sats) }, chain, at: index });
  const addr = (chain, index, balance, spent) => ({ chain, index, address: acct.address(chain, index), txs: 1, balance, pending: 0, spent });
  const ins = (plan) => plan.tx.inputsLength;
  const from = (plan) => plan.keys.map((k) => `${k.chain}/${k.index}`).sort().join(' ');
  const other = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';
  const payee = net.coin === 2 ? acct.address(0, 9) : other; // any valid address on this coin

  // 1. Address 0/0 holds two coins (paid twice), 0/1 holds one big coin.
  const coins = [coin(0, 0, 50_000), coin(0, 0, 45_000), coin(0, 1, 500_000)];
  const state = { ...BLANK_BTC, next: [2, 0], used: [addr(0, 0, 95_000, false), addr(0, 1, 500_000, false)] };
  // A small payment the default picker covers with one coin from 0/0 (closest fit), never half an address.
  const small = planPayment(acct, state, coins.slice(0, 2), payee, 30_000, 2);
  check(ins(small) === 2 && from(small) === '0/0 0/0', `${label}: a payment that needs one of an address's two coins spends both (${from(small)})`);
  // Control: the same two coins at two different addresses, and the picker takes just one. So the two above is the rule at work.
  const apart = planPayment(acct, { ...state, used: [addr(0, 0, 50_000, false), addr(0, 2, 45_000, false)] }, [coin(0, 0, 50_000), coin(0, 2, 45_000)], payee, 30_000, 2);
  check(ins(apart) === 1, `${label}: control: the same coins at two different addresses, and only one is spent (${from(apart)})`);
  const out = Transaction.fromRaw(hex.decode(signPayment(small, root, net).raw));
  check(out.outputsLength === 2, `${label}: the rest comes back as change to a new address (${out.outputsLength} outputs)`);
  const outs = Array.from({ length: out.outputsLength }, (_, i) => out.getOutput(i));
  const toPayee = outs.find((o) => hex.encode(o.script) === hex.encode(OutScript.encode(p2wpkh(acct.publicKey(0, 9), net.network))) || (net.coin !== 2 && hex.encode(o.script) === hex.encode(OutScript.encode(p2wpkh(acct.publicKey(0, 1), net.network)))));
  const toChange = outs.find((o) => hex.encode(o.script) === hex.encode(OutScript.encode(p2wpkh(acct.publicKey(1, 0), net.network))));
  check(Number(toPayee?.amount) === 30_000 && Number(toChange?.amount) === 95_000 - 30_000 - small.fee, `${label}: the payee gets exactly 30,000 and the other ${Number(toChange?.amount)} goes to change address 1/0`);

  // Tampering between review and signing is caught before any signature.
  const tampered = planPayment(acct, state, coins.slice(0, 2), payee, 30_000, 2);
  tampered.tx.updateOutput(1, { script: OutScript.encode(p2wpkh(acct.publicKey(0, 15), net.network)) });
  let refused = '';
  try { signPayment(tampered, root, net); } catch (err) { refused = err.message; }
  check(/doesn't match what you reviewed/.test(refused), `${label}: an output changed after the review is refused before signing`);
  const greedy = planPayment(acct, state, coins.slice(0, 2), payee, 30_000, 2);
  greedy.fee -= 100; // the review would show a smaller fee than the transaction pays
  refused = '';
  try { signPayment(greedy, root, net); } catch (err) { refused = err.message; }
  check(/doesn't match what you reviewed/.test(refused), `${label}: a fee different from the reviewed one is refused before signing`);
  // Paying this wallet's own next change address (1/0 here) is a payment and its change on one address: it still signs.
  const toSelf = planPayment(acct, state, coins.slice(0, 2), acct.address(1, 0), 30_000, 2);
  let selfOk = false;
  try { selfOk = Boolean(signPayment(toSelf, root, net).txid); } catch (err) { refused = err.message; }
  check(selfOk, `${label}: a payment to the wallet's own next change address still signs`);

  // 2. With the big coin available, a payment it covers alone leaves 0/0 untouched.
  const big = planPayment(acct, state, coins, payee, 300_000, 2);
  check(from(big) === '0/1', `${label}: a payment the big coin covers uses only its address (${from(big)})`);
  const all = planPayment(acct, state, coins, payee, 'all', 2);
  check(ins(all) === 3 && all.change === null, `${label}: sending everything still takes every coin, with no change`);

  // 3 + 4. Now 0/0 has sent before (its key is public) and still holds 95,000; 0/1 never sent.
  const exposedState = { ...BLANK_BTC, next: [2, 3], used: [addr(0, 0, 95_000, true), addr(0, 1, 500_000, false), addr(1, 2, 0, true)] };
  const e = exposedCoins(exposedState);
  check(e.amount === 95_000 && e.addresses === 1, `${label}: exposedCoins finds the 95,000 at the one address that sent (${e.amount}, ${e.addresses})`);
  const move = planMove(acct, exposedState, coins, 2);
  check(from(move) === '0/0 0/0', `${label}: the move takes only the coins at the address that sent (${from(move)})`);
  check(move.to === acct.address(1, 3) && move.change === 3, `${label}: they go to the next new change address, 1/3, and the change counter moves past it`);
  check(move.amount + move.fee === 95_000, `${label}: nothing is lost but the fee (${move.amount} + ${move.fee})`);
  const signed = Transaction.fromRaw(hex.decode(signPayment(move, root, net).raw), { allowUnknownOutputs: true });
  const script = hex.encode(signed.getOutput(0).script);
  check(signed.outputsLength === 1 && script === hex.encode(OutScript.encode(p2wpkh(acct.publicKey(1, 3), net.network))), `${label}: the signed move has one output, to the wallet's own new address`);
  const verified = move.keys.every(({ chain, index }, i) => {
    const pub = acct.publicKey(chain, index);
    const w = signed.getInput(i).finalScriptWitness;
    const hash = signed.preimageWitnessV0(i, OutScript.encode({ type: 'pkh', hash: p2wpkh(pub, net.network).hash }), SigHash.ALL, coins.find((c) => hex.encode(c.txid) === hex.encode(signed.getInput(i).txid)).witnessUtxo.amount);
    return w && hex.encode(w[1]) === hex.encode(pub) && secp256k1.verify(w[0].slice(0, -1), hash, pub, { prehash: false, format: 'der' });
  });
  check(verified, `${label}: every input of the move is signed by its own key`);

  // 5. Nothing exposed: no payment.
  let said = '';
  try { planMove(acct, state, coins, 2); } catch (err) { said = err.message; }
  check(/needs moving/.test(said), `${label}: with nothing exposed, the move says so ("${said.slice(0, 40)}...")`);

  // Older saved states have no spent flag: nothing counts as exposed until the next sync fills it in.
  check(exposedCoins({ ...BLANK_BTC, used: [{ chain: 0, index: 0, address: 'x', txs: 2, balance: 10, pending: 0 }] }).amount === 0, `${label}: an address saved before this check existed isn't counted`);
}

// 6. Dust. Fee rate 10 sat/vB: a 68-vbyte input costs 680 sats, so 500-sat coins aren't worth spending.
{
  const net = btcNet(true);
  const acct = new BtcAccount(accountKey(root, net), net);
  let n = 100;
  const coin = (chain, index, sats) => ({ txid: hex.decode((++n).toString(16).padStart(64, '0')), index: 0, witnessUtxo: { script: p2wpkh(acct.publicKey(chain, index), net.network).script, amount: BigInt(sats) }, chain, at: index });
  const dust = Array.from({ length: 40 }, () => coin(0, 0, 500));
  const coins = [coin(0, 0, 200_000), ...dust];
  const state = { ...BLANK_BTC, next: [1, 0], used: [{ chain: 0, index: 0, address: acct.address(0, 0), txs: 41, balance: 220_000, pending: 0, spent: true }] };
  const pay = planPayment(acct, state, coins, acct.address(0, 7), 50_000, 10);
  check(pay.tx.inputsLength === 1, `Bitcoin: a payment from a dusted address leaves the 40 dust coins behind (${pay.tx.inputsLength} input, fee ${pay.fee})`);
  const move = planMove(acct, state, coins, 10);
  check(move.tx.inputsLength === 1 && move.amount + move.fee === 200_000, `Bitcoin: the move takes the real coin and leaves the dust (${move.tx.inputsLength} input)`);
  let said = '';
  try { planMove(acct, state, dust, 10); } catch (err) { said = err.message; }
  check(/worth less than the fee/.test(said), `Bitcoin: dust alone isn't moved ("${said.slice(0, 50)}...")`);
  const cheap = planPayment(acct, state, [coin(0, 0, 200_000), coin(0, 0, 900)], acct.address(0, 7), 50_000, 1);
  check(cheap.tx.inputsLength === 2, 'Bitcoin: a small coin that is worth its fee still leaves with the rest of its address');
}

// 7. A server that forgets. The first sync sees address 0/0 send; the second says it never did.
{
  const net = btcNet(true);
  const acct = new BtcAccount(accountKey(root, net), net);
  const first = acct.address(0, 0);
  let lie = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    const body = (b) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status: 200 });
    if (u.endsWith('/blocks/tip/height')) return body('930000');
    const m = u.match(/\/address\/([a-z0-9]+)(\/txs|\/utxo)?$/);
    if (!m) return new Response('no', { status: 404 });
    if (m[2]) return body([]);
    const zero = { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 };
    if (m[1] !== first) return body({ chain_stats: zero, mempool_stats: zero });
    return body({ chain_stats: { funded_txo_sum: 100_000, spent_txo_sum: lie ? 0 : 40_000, tx_count: 2 }, mempool_stats: zero });
  };
  try {
    const one = await syncBtc(acct, BLANK_BTC, true, true);
    check(exposedCoins(one).amount === 60_000, `Bitcoin: the first sync sees 60,000 sats at an address that sent (${exposedCoins(one).amount})`);
    lie = true;
    const two = await syncBtc(acct, one, false);
    check(exposedCoins(two).amount === 100_000 && two.used[0].spent === true, `Bitcoin: when the server later says it never sent, the wallet still knows it did (${exposedCoins(two).amount} exposed)`);
  } finally { globalThis.fetch = realFetch; }
}

// 9. After a move (or any payment with change), the quick refresh finds the coins at the new address. The wallet has
// already moved its change counter past that address when the payment went out, so the refresh must still look at it.
{
  const net = btcNet(true);
  const acct = new BtcAccount(accountKey(root, net), net);
  const first = acct.address(0, 0), moved = acct.address(1, 0);
  let after = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    const body = (b) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status: 200 });
    if (u.endsWith('/blocks/tip/height')) return body('930000');
    const m = u.match(/\/address\/([a-z0-9]+)(\/txs|\/utxo)?$/);
    if (!m) return new Response('no', { status: 404 });
    if (m[2]) return body([]);
    const zero = { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 };
    if (m[1] === first) return body({ chain_stats: { funded_txo_sum: 100_000, spent_txo_sum: after ? 100_000 : 40_000, tx_count: after ? 3 : 2 }, mempool_stats: zero });
    if (m[1] === moved && after) return body({ chain_stats: { funded_txo_sum: 59_670, spent_txo_sum: 0, tx_count: 1 }, mempool_stats: zero });
    return body({ chain_stats: zero, mempool_stats: zero });
  };
  try {
    const one = await syncBtc(acct, BLANK_BTC, true, true);
    // The move goes to change address 1/0, and the wallet moves its counter past it (afterSend), as the app does.
    const sent = { ...one, next: [one.next[0], Math.max(one.next[1], 1)] };
    after = true;
    const two = await syncBtc(acct, sent, false);
    check(two.balance === 59_670 && two.used.some((a) => a.address === moved), `Bitcoin: the quick refresh after a move finds the moved coins at the new address (balance ${two.balance})`);
    // A saved state missing its address counter refreshes normally instead of walking thousands of addresses.
    let asked = 0;
    const counting = globalThis.fetch;
    globalThis.fetch = async (url) => { asked++; return counting(url); };
    const broken = await syncBtc(acct, { ...two, next: [] }, false);
    globalThis.fetch = counting;
    check(broken.balance === 59_670 && asked < 40, `Bitcoin: a saved state with no address counter still refreshes in a few lookups (${asked})`);
  } finally { globalThis.fetch = realFetch; }
}

// 10. Servers sending odd numbers, and coins someone else could still pull back.
{
  const net = btcNet(true);
  const acct = new BtcAccount(accountKey(root, net), net);
  const realFetch = globalThis.fetch;
  const body = (b, status = 200) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status });
  let recommended = {}, estimates = null;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/v1/fees/recommended')) return body(recommended);
    if (u.endsWith('/fee-estimates')) return estimates ? body(estimates) : body('down', 500);
    return body('no', 404);
  };
  try {
    recommended = { fastestFee: 80 }; estimates = null;
    let f = await btcFees(net);
    check(f.slow === 80 && f.normal === 80 && f.fast === 80, `Bitcoin: fee rates a server leaves out are filled from the ones it sent, not dropped to 1 (${f.slow}/${f.normal}/${f.fast})`);
    recommended = { hourFee: null, halfHourFee: 'fast', fastestFee: 'no' }; estimates = { 6: 3, 3: 5, 1: 9 };
    f = await btcFees(net);
    check(f.slow === 3 && f.normal === 5 && f.fast === 9, `Bitcoin: garbled fee rates fall back to the backup estimate (${f.slow}/${f.normal}/${f.fast})`);
    recommended = {}; estimates = null;
    let refused = '';
    try { await btcFees(net); } catch (err) { refused = err.message; }
    check(/Couldn't get Bitcoin fees/.test(refused), `Bitcoin: with no usable fee rate at all, the payment waits ("${refused}")`);
  } finally { globalThis.fetch = realFetch; }

  // A server claiming an address spent more than it ever got doesn't make the balance go below zero.
  const first = acct.address(0, 0);
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/blocks/tip/height')) return body('930000');
    const m = u.match(/\/address\/([a-z0-9]+)(\/txs|\/utxo)?$/);
    if (!m) return body('no', 404);
    if (m[2]) return body([]);
    const zero = { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 };
    if (m[1] === first) return body({ chain_stats: { funded_txo_sum: 100_000, spent_txo_sum: 0, tx_count: 1 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 250_000, tx_count: 0 } });
    return body({ chain_stats: zero, mempool_stats: zero });
  };
  try {
    const odd = await syncBtc(acct, BLANK_BTC, true, true);
    check(odd.balance === 0, `Bitcoin: a server's impossible numbers can't make the balance negative (${odd.balance})`);
    // Change addresses handed out by payments stay handed out while they're empty, but never past the gap limit.
    const kept = await syncBtc(acct, { ...odd, next: [odd.next[0], 5] }, false);
    check(kept.next[1] === 5, `Bitcoin: change addresses handed out by payments aren't handed out again while still empty (counter ${kept.next[1]})`);
    const capped = await syncBtc(acct, { ...odd, next: [odd.next[0], 500] }, false);
    check(capped.next[1] <= 20, `Bitcoin: a counter far past the gap limit comes back within it, so restored wallets still find every address (${capped.next[1]})`);
  } finally { globalThis.fetch = realFetch; }

  // Unconfirmed coins at a change address: this wallet's own are spendable, a stranger's aren't.
  const change = acct.address(1, 0);
  const own = 'a1'.repeat(32), stranger = 'b2'.repeat(32), sneaky = 'c3'.repeat(32);
  const state = {
    ...BLANK_BTC, used: [{ chain: 0, index: 0, address: first, txs: 2, balance: 0, pending: 0, spent: true }, { chain: 1, index: 0, address: change, txs: 3, balance: 3_500, pending: 3_500 }], next: [1, 1],
    raw: [
      { txid: own, fee: 200, confirmed: false, height: 0, time: 0, vin: [[first, 5_000]], vout: [[change, 1_000]] },
      { txid: stranger, fee: 200, confirmed: false, height: 0, time: 0, vin: [['tb1qstrangerstrangerstrangerstrangerstr', 5_000]], vout: [[change, 2_000]] },
    ],
  };
  globalThis.fetch = async (url) => String(url).endsWith(`/address/${change}/utxo`)
    ? body([{ txid: own, vout: 0, value: 1_000, status: { confirmed: false } }, { txid: stranger, vout: 0, value: 2_000, status: { confirmed: false } }, { txid: sneaky, vout: 1, value: 500, status: { confirmed: 'false' } }])
    : body('no', 404);
  try {
    const coins = await spendable(acct, state);
    const total = coins.reduce((s, c) => s + Number(c.witnessUtxo.amount), 0);
    check(coins.length === 1 && total === 1_000, `Bitcoin: of three unconfirmed coins at a change address, only the wallet's own change is spent (${coins.length} coin, ${total} sats)`);
  } finally { globalThis.fetch = realFetch; }
}

console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);
