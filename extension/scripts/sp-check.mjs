// A Bitcoin payment to a silent payment address, built and signed from made-up coins (nothing is broadcast): the placeholder
// output is replaced by exactly the BIP352 output for those coins, every input signature verifies, and the fee is unchanged.
import { hex } from '@scure/base';
import { OutScript, SigHash, p2wpkh } from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { rootKey } from '../src/wallet/phrase.ts';
import { BLANK_BTC, BtcAccount, accountKey, accountPath, btcNet, planPayment, signPayment } from '../src/wallet/btc.ts';
import { spOutputKeys } from '../src/wallet/sp.ts';
const net = btcNet(true);
const root = await rootKey('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
const acct = new BtcAccount(accountKey(root, net), net);
const SP = 'sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv';
const coin = (chain, index, sats, id) => ({ txid: hex.decode(id.repeat(64)), index: 1, witnessUtxo: { script: p2wpkh(acct.publicKey(chain, index), net.network).script, amount: BigInt(sats) }, chain, at: index });
const coins = [coin(0, 0, 30000, 'c'), coin(1, 0, 40000, '3')];
const results = [];
const check = (ok, what) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); };
const plan = planPayment(acct, { ...BLANK_BTC, next: [1, 1] }, coins, SP, 50000, 3);
check(plan.sp === SP && plan.to === SP, 'the plan keeps the silent payment address');
const feeBefore = plan.fee;
const { txid } = signPayment(plan, root, net);
const keys = plan.coins.map((c, i) => ({ txid: c.txid, vout: c.vout, privateKey: root.derive(`${accountPath(net)}/${plan.keys[i].chain}/${plan.keys[i].index}`).privateKey, taproot: false }));
const [want] = spOutputKeys(keys, [SP]);
const outs = Array.from({ length: plan.tx.outputsLength }, (_, i) => plan.tx.getOutput(i));
const paid = outs.find((o) => o.amount === 50000n);
check(Boolean(paid) && hex.encode(paid.script) === hex.encode(OutScript.encode({ type: 'tr', pubkey: hex.decode(want) })), `the payment output is the BIP352 key for these coins (${want.slice(0, 12)}...)`);
check(!outs.some((o) => hex.encode(o.script).includes('50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0')), 'no placeholder left in the payment');
let sigsOk = true;
for (let i = 0; i < plan.tx.inputsLength; i++) {
  const input = plan.tx.getInput(i);
  const [sig, pub] = input.finalScriptWitness;
  const digest = plan.tx.preimageWitnessV0(i, OutScript.encode({ type: 'pkh', hash: p2wpkh(pub).hash }), SigHash.ALL, input.witnessUtxo.amount);
  sigsOk &&= hex.encode(p2wpkh(pub).script) === hex.encode(input.witnessUtxo.script) && secp256k1.verify(sig.slice(0, -1), digest, pub, { prehash: false, format: 'der' });
}
check(sigsOk, `every input is signed by its own key, over the final outputs (${plan.tx.inputsLength} inputs)`);
check(plan.fee === feeBefore && /^[0-9a-f]{64}$/.test(txid), 'the fee is what the review showed');
process.exit(results.every(Boolean) ? 0 : 1);
