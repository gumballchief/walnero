// The 16-word decoder against the official vectors: tevador/polyseed's tests (the reference library) and Cake Wallet's
// polyseed_dart tests (the same phrase Cake shows its users, with its key, birthday and old-style 25 words).
import { test, expect } from '@playwright/test';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import moneroTs from 'monero-ts';
import { decodePolyseed, polyseedBirthday, polyseedFullPhrase, polyseedKdfInput, polyseedSpendKey } from '../src/wallet/polyseed';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const CAKE = 'unaware yard donate shallow slot sing oil oxygen loyal bench near hill surround forum execute lamp';
const CAKE_KEY = 'cbbd142d38347773d44aa830f5f01442aa6d0d3bb48571884479531248e6fa1c';
const CAKE_BIRTHDAY = 1693622412;
const CAKE_LEGACY = 'avidly chlorine gave yeti ramped certain hybrid comb governing amply hinder pamphlet offend geometry narrate unopened robot epoxy annoyed glide ingested ascend were austere unopened';

const EN1 = 'raven tail swear infant grief assist regular lamp duck valid someone little harsh puppy airport language';

test('Cake Wallet vector: birthday, key and the same wallet as its 25 words', async () => {
  const seed = decodePolyseed(CAKE);
  expect(polyseedBirthday(seed)).toBe(CAKE_BIRTHDAY);
  const { password, salt } = polyseedKdfInput(seed);
  expect(hex(pbkdf2(sha256, password, salt, { c: 10000, dkLen: 32 }))).toBe(CAKE_KEY);
  // Cake writes the key out as 25 words before reducing it; Monero reduces it on restore, so both open one wallet.
  const keys = await moneroTs.createWalletKeys({ networkType: moneroTs.MoneroNetworkType.MAINNET, privateSpendKey: polyseedSpendKey(seed) });
  const legacy = await moneroTs.createWalletKeys({ networkType: moneroTs.MoneroNetworkType.MAINNET, seed: CAKE_LEGACY });
  expect(await keys.getPrivateSpendKey()).toBe(await legacy.getPrivateSpendKey());
  expect(await keys.getPrimaryAddress()).toBe(await legacy.getPrimaryAddress());
  expect(await keys.getPrimaryAddress()).toMatch(/^4/);
});

test('reference vector: secret, birthday and key salt', () => {
  const seed = decodePolyseed(EN1);
  expect(hex(seed.secret)).toBe('dd76e7359a0ded37cd0ff0f3c829a5ae01673300000000000000000000000000');
  expect(seed.birthday).toBe(1);
  expect(seed.features).toBe(0);
  expect(hex(polyseedKdfInput(seed).salt)).toBe('504f4c5953454544206b657900ffffff00000000010000000000000000000000');
});

test('first four letters, extra spaces and capitals all work', () => {
  const short = 'rave tail swea infan grie assi regul lamp duck vali some litt hars pupp airp langua';
  expect(polyseedSpendKey(decodePolyseed(short))).toBe(polyseedSpendKey(decodePolyseed(EN1)));
  expect(polyseedFullPhrase(short)).toBe(EN1);
  expect(polyseedSpendKey(decodePolyseed(`  ${EN1.toUpperCase().replace(/ /g, '   ')} \n`))).toBe(polyseedSpendKey(decodePolyseed(EN1)));
});

test('wrong words are refused with a plain reason', () => {
  expect(() => decodePolyseed(EN1.replace('raven', 'ravexxx'))).toThrow(/Word 1, "ravexxx"/);
  expect(() => decodePolyseed(EN1.replace('infant', 'infantile'))).toThrow(/Word 4/);
  expect(() => decodePolyseed(EN1.split(' ').slice(0, 15).join(' '))).toThrow(/15 words/);
  const swapped = EN1.split(' '); [swapped[2], swapped[3]] = [swapped[3]!, swapped[2]!];
  expect(() => decodePolyseed(swapped.join(' '))).toThrow(/don't check out/);
  expect(() => decodePolyseed(EN1.replace('language', 'lamp'))).toThrow(/don't check out/);
});
