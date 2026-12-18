// A small independent SLIP-10 (ed25519) reference, used only to check the Solana module. Checked against SLIP-0010's own
// test vector 1, then prints the Solana address of the public "abandon ... about" test phrase at Phantom's path.
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { base58, hex } from '@scure/base';
import { mnemonicToSeed } from '@scure/bip39';

export function slip10Ref(seed, path) {
  let I = hmac(sha512, new TextEncoder().encode('ed25519 seed'), seed);
  let key = I.slice(0, 32), chain = I.slice(32);
  for (const part of path.split('/').slice(1)) {
    const index = (parseInt(part, 10) + 0x80000000) >>> 0;
    const data = new Uint8Array(37);
    data.set(key, 1);
    new DataView(data.buffer).setUint32(33, index, false);
    I = hmac(sha512, chain, data);
    key = I.slice(0, 32); chain = I.slice(32);
  }
  return { key, chain };
}

if (import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const seed = hex.decode('000102030405060708090a0b0c0d0e0f');
  const m = slip10Ref(seed, 'm');
  const m0 = slip10Ref(seed, "m/0'");
  const deep = slip10Ref(seed, "m/0'/1'/2'/2'/1000000000'");
  const ok = hex.encode(m.key) === '2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7'
    && hex.encode(m.chain) === '90046a93de5380a72b5e45010748567d5ea02bbf6522f979e05c0d8d8ca9fffb'
    && hex.encode(m0.key) === '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3'
    && hex.encode(deep.key) === '8f94d394a8e8fd6b1bc2f3f49f5c47e385281d5c17e65324b0f62483e37e8793'
    && hex.encode(ed25519.getPublicKey(deep.key)) === '3c24da049451555d51a7014a37337aa4e12d41e485abccfa46b47dfb2af54b7a';
  console.log(ok ? 'PASS SLIP-10 vector 1 (m, m/0H, deepest, public key)' : 'FAIL SLIP-10 vector 1');
  const phraseSeed = await mnemonicToSeed('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
  const sol = slip10Ref(phraseSeed, "m/44'/501'/0'/0'");
  console.log('abandon...about Solana address:', base58.encode(ed25519.getPublicKey(sol.key)));
}
