// Litecoin through the Bitcoin engine: the public test phrase gives Litecoin's standard first address (ltc1...), and a
// real read-only scan works against litecoinspace.org.
import { rootKey } from '../src/wallet/phrase.ts';
import { BLANK_BTC, BtcAccount, accountKey, btcFees, syncBtc, utxoNet } from '../src/wallet/btc.ts';
const net = utxoNet('ltc', true);
const acct = new BtcAccount(accountKey(await rootKey('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'), net), net);
console.log('first ltc address', acct.address(0, 0));
const live = await syncBtc(acct, BLANK_BTC, true);
console.log(`${live.used.length > 0 ? 'PASS' : 'FAIL'} live scan: ${live.used.length} used addresses, height ${live.height}, ${live.raw.length} txs`);
console.log('fees', JSON.stringify(await btcFees(net)));
