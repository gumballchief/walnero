import { hex } from '@scure/base';
import { OutScript, SigHash, p2wpkh } from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { rootKey } from '../src/wallet/phrase.ts';
import { BLANK_BTC, BtcAccount, accountKey, btcNet, planPayment, signPayment } from '../src/wallet/btc.ts';
const net = btcNet(true);
const root = await rootKey('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
const acct = new BtcAccount(accountKey(root, net), net);
const coin = (chain, index, sats, id) => ({ txid: hex.decode(id.repeat(64)), index: 0, witnessUtxo: { script: p2wpkh(acct.publicKey(chain, index), net.network).script, amount: BigInt(sats) }, chain, at: index });
// txids deliberately out of order: f..., 1..., 8...
const coins = [coin(0, 0, 30000, 'f'), coin(0, 1, 30000, '1'), coin(1, 0, 30000, '8')];
const plan = planPayment(acct, { ...BLANK_BTC, next: [2, 1] }, coins, 'bc1q34aq5drpuwy3wgl9lhup9892qp6svr8ldzyy7c', 'all', 2);
let ok = true;
try { signPayment(plan, root, net); } catch (e) { console.log('sign threw:', e.message); ok = false; }
if (ok) for (let i = 0; i < plan.tx.inputsLength; i++) {
  const input = plan.tx.getInput(i);
  const [sig, pub] = input.finalScriptWitness;
  const scriptOk = hex.encode(p2wpkh(pub).script) === hex.encode(input.witnessUtxo.script);
  const digest = plan.tx.preimageWitnessV0(i, OutScript.encode({ type: 'pkh', hash: p2wpkh(pub).hash }), SigHash.ALL, input.witnessUtxo.amount);
  const sigOk = secp256k1.verify(sig.slice(0, -1), digest, pub, { prehash: false, format: 'der' });
  console.log(`input ${i} txid ${hex.encode(input.txid).slice(0, 4)} key matches coin: ${scriptOk}, signature valid: ${sigOk}`);
  ok &&= scriptOk && sigOk;
}
console.log(ok ? 'PASS shuffled inputs all signed with the right keys' : 'FAIL wrong key on some input');
