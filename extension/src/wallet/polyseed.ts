// Polyseed: Monero's 16-word recovery phrase, the kind Cake Wallet and Feather make. A port of the reference decoder
// (github.com/tevador/polyseed, Apache-2.0, by tevador) for English phrases, Monero, and no passphrase.
//
// The 16 words are 16 numbers from the BIP39 English list (11 bits each). Word 1 is a checksum; words 2 to 16 each carry
// 10 bits of the 150-bit secret plus one bit of the wallet's birthday (10 bits, in months since November 2021) or its
// feature flags (5 bits). The private spend key is PBKDF2-SHA256 of the secret, reduced to a Monero scalar. The view key
// and address follow from the spend key the usual way, so the same 16 words open the same wallet here as in Cake.
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const POLYSEED_WORDS = 16;
const SECRET_BITS = 150;
const SECRET_SIZE = 19; // bytes that hold the 150 bits; the last one holds 6
const SECRET_BUFFER_SIZE = 32; // the KDF reads the secret padded with zeros to 32 bytes
const DATE_BITS = 10;
const FEATURE_BITS = 5;
const ENCRYPTED_MASK = 16;
const RESERVED_FEATURES = ((1 << FEATURE_BITS) - 1) ^ ENCRYPTED_MASK; // no optional features are switched on
const EPOCH = 1635768000; // 1 November 2021 12:00 UTC
const TIME_STEP = 2629746; // 1/12 of a Gregorian year, in seconds
const KDF_ITERATIONS = 10000;
const COIN_MONERO = 0;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;

export interface Polyseed { secret: Uint8Array; birthday: number; features: number }

// Multiplying by 2 in GF(2^11) with x^11 + x^2 + 1.
const mul2 = (x: number) => (x < 1024 ? 2 * x : ((2 * x) & 2047) ^ 5);

// The checksum holds when the polynomial of all 16 words is zero at x = 2 (Horner's method).
function checks(coeff: number[]): boolean {
  let result = coeff[coeff.length - 1]!;
  for (let i = coeff.length - 2; i >= 0; i--) result = mul2(result) ^ coeff[i]!;
  return result === 0;
}

// A word, or its first four letters or more (words under four letters must be whole), to its place in the list.
function wordIndex(word: string): number {
  if (word.length < 4) return wordlist.indexOf(word);
  const exact = wordlist.indexOf(word);
  if (exact >= 0) return exact;
  return wordlist.findIndex((w) => w.startsWith(word));
}

export const polyseedWords = (phrase: string) => phrase.normalize('NFKD').trim().toLowerCase().split(/\s+/).filter(Boolean);

// The 16 words into the secret, birthday and features, with a plain reason when they don't work.
export function decodePolyseed(phrase: string): Polyseed {
  const words = polyseedWords(phrase);
  if (words.length !== POLYSEED_WORDS) throw new Error(`That's ${words.length} words. A 16-word phrase has 16.`);
  const coeff = words.map((word, i) => {
    const index = wordIndex(word);
    if (index < 0) throw new Error(`Word ${i + 1}, "${word}", isn't one of the recovery words. Look for a typo.`);
    return index;
  });
  coeff[1]! ^= COIN_MONERO;
  if (!checks(coeff)) throw new Error("Those 16 words don't check out. Look for a typo or a word in the wrong place.");

  const secret = new Uint8Array(SECRET_BUFFER_SIZE);
  let extra = 0;
  let index = 0;
  let filled = 0; // bits in secret[index]
  let total = 0;
  for (let i = 1; i < POLYSEED_WORDS; i++) {
    let value = coeff[i]!;
    extra = (extra << 1) | (value & 1);
    value >>= 1;
    let bits = 10;
    while (bits > 0) {
      if (filled === 8) { index++; total += 8; filled = 0; }
      const chunk = Math.min(bits, 8 - filled);
      bits -= chunk;
      secret[index] = ((secret[index]! << chunk) | ((value >> bits) & ((1 << chunk) - 1))) & 0xff;
      filled += chunk;
    }
  }
  total += filled;
  if (total !== SECRET_BITS || index !== SECRET_SIZE - 1) throw new Error("Those 16 words couldn't be read. Check them against your backup.");
  const features = extra >> DATE_BITS;
  const birthday = extra & ((1 << DATE_BITS) - 1);
  if (features & ENCRYPTED_MASK) throw new Error('These 16 words were made with a passphrase. Walnero can\'t open those yet.');
  if (features & RESERVED_FEATURES) throw new Error('These 16 words use a newer format Walnero doesn\'t know yet.');
  return { secret, birthday, features };
}

// When the wallet was made, as a Unix time (the start of its month, so never later than the real day).
export const polyseedBirthday = (seed: Polyseed) => EPOCH + seed.birthday * TIME_STEP;

// The 32 bytes the KDF reads for the key: the secret, then "POLYSEED key" salted with the coin, birthday and features.
export function polyseedKdfInput(seed: Polyseed): { password: Uint8Array; salt: Uint8Array } {
  const salt = new Uint8Array(32);
  salt.set(new TextEncoder().encode('POLYSEED key'));
  salt[13] = 0xff; salt[14] = 0xff; salt[15] = 0xff;
  const view = new DataView(salt.buffer);
  view.setUint32(16, COIN_MONERO, true);
  view.setUint32(20, seed.birthday, true);
  view.setUint32(24, seed.features, true);
  return { password: seed.secret, salt };
}

// The private spend key, as hex.
export function polyseedSpendKey(seed: Polyseed): string {
  const { password, salt } = polyseedKdfInput(seed);
  const key = pbkdf2(sha256, password, salt, { c: KDF_ITERATIONS, dkLen: 32 });
  let n = 0n;
  for (let i = key.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(key[i]!);
  n %= L;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) { out[i] = Number(n & 0xffn); n >>= 8n; }
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
}

// The phrase with every word written out in full (people may type only the first four letters).
export const polyseedFullPhrase = (phrase: string) => polyseedWords(phrase).map((w) => wordlist[wordIndex(w)]).join(' ');
