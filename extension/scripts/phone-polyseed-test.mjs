// Cake Wallet and Feather's 16 words, and the two-page new-wallet password, on the iPhone build in WebKit at iPhone size, on
// real Monero mainnet (nothing is sent). Only throwaway test phrases are used: two made here with this month's date in them
// (like a wallet someone just made in Cake), plus Cake's own published test phrase. Checks: the password takes two pages
// (too short and mismatch refused, Back keeps the first one); 16 words restore from the first screen and from Add a wallet,
// the start block box gives way to a note, the start block lands before the wallet's month on the real chain, the words page
// shows the 16 words and the 25-word form, a mistyped phrase is refused, and Cake's 2023 test wallet opens too.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { webkit } from '@playwright/test';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { decodePolyseed, polyseedBirthday, polyseedSpendKey } from '../src/wallet/polyseed.ts';
const require = createRequire(import.meta.url);
const lib = require('monero-ts');

const ROOT = path.resolve(import.meta.dirname, '../.output/phone-web');
const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
}).listen(4596);

const CAKE = 'unaware yard donate shallow slot sing oil oxygen loyal bench near hill surround forum execute lamp';
// A fresh 16-word phrase dated this month, the way Cake makes one: 15 words of random secret, each carrying one bit of the
// month, and a checksum word in front (the polynomial over GF(2^11) has to come out zero at x = 2).
const mul2 = (x) => (x < 1024 ? 2 * x : ((2 * x) & 2047) ^ 5);
const freshPhrase = () => {
  const month = Math.floor((Date.now() / 1000 - 1635768000) / 2629746) & 1023;
  const coeff = [0];
  for (let i = 0; i < 15; i++) coeff.push(((crypto.getRandomValues(new Uint16Array(1))[0] & 1023) << 1) | ((month >> (14 - i)) & 1));
  let r = coeff[15];
  for (let i = 14; i >= 0; i--) r = mul2(r) ^ coeff[i];
  coeff[0] = r;
  return coeff.map((c) => wordlist[c]).join(' ');
};
const FIRST = freshPhrase();
const SECOND = freshPhrase();
const SECOND_SHORT = SECOND.split(' ').map((w) => w.slice(0, 4)).join(' ');
const expected = async (phrase) => {
  const keys = await lib.createWalletKeys({ networkType: lib.MoneroNetworkType.MAINNET, privateSpendKey: polyseedSpendKey(decodePolyseed(phrase)) });
  return { address: await keys.getPrimaryAddress(), seed: await keys.getSeed() };
};
const NODES = ['https://xmr.support:18089', 'https://xmr-node.cakewallet.com:18081', 'https://xmr-01.tari.com'];
// When a block was mined, from a public node.
const blockTime = (height) => Promise.any(NODES.map(async (n) => {
  const r = await (await fetch(`${n}/json_rpc`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'get_block_header_by_height', params: { height } }), signal: AbortSignal.timeout(10000) })).json();
  return r.result.block_header.timestamp;
}));
const DAY = 86400;

const PASS = 'sixteen-pass-1';
const browser = await webkit.launch();
const checks = [];
const check = (ok, what) => checks.push(`${ok ? 'PASS' : 'FAIL'} ${what}`);
let page;
const newPage = async () => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(`window.__walneroNet = 'mainnet';`);
  page = await ctx.newPage();
  await page.goto('http://localhost:4596/index.html');
};
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `sixteen-${n}.png`) });
const isVisible = (testid) => page.getByTestId(testid).isVisible().catch(() => false);
const errorOf = async (testid) => { await page.getByTestId(testid).waitFor({ timeout: 60000 }).catch(() => {}); return (await page.getByTestId(testid).innerText().catch(() => '')).trim(); };
const readWords = (testid) => page.getByTestId(testid).evaluate((el) => [...el.children].map((c) => c.textContent.replace(/[0-9]/g, '').trim()).join(' '));
const goHome = async () => {
  for (let i = 0; i < 5; i++) {
    if (await isVisible('tab-home')) { await page.getByTestId('tab-home').click(); break; }
    if (await isVisible('back')) { await page.getByTestId('back').click(); await page.waitForTimeout(500); } else break;
  }
  await page.waitForTimeout(500);
};
const openSettings = async () => { await goHome(); await page.getByTestId('tab-settings').click(); await page.getByTestId('set-wallets').waitFor({ timeout: 30000 }); await page.waitForTimeout(400); };
// The active wallet's address and start block, from its keys page.
const activeKeys = async () => {
  await openSettings();
  await page.getByTestId('set-wallets').click();
  await page.getByTestId('wallet-list').waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  const cur = await page.locator('.srow.cur [data-testid^="wallet-more-"]').first().getAttribute('data-testid');
  await page.getByTestId(cur).click();
  await page.getByTestId('wd-keys').click();
  await page.getByTestId('keys-password').fill(PASS);
  await page.getByTestId('keys-show').click();
  const asked = Date.now();
  await page.getByTestId('keys-address').waitFor({ timeout: 600000 });
  console.log(`keys page took ${((Date.now() - asked) / 1000).toFixed(1)} s`);
  return { address: (await page.getByTestId('keys-address').innerText()).trim(), height: Number((await page.getByTestId('keys-height').innerText()).replace(/\D/g, '')) };
};
const revealWords = async () => {
  await openSettings();
  await page.getByTestId('set-security').click();
  await page.getByTestId('set-words').click();
  await page.getByTestId('words-password').fill(PASS);
  await page.getByTestId('show-words').click();
  await page.getByTestId('reveal-seed').waitFor({ timeout: 60000 });
};
// The start block should come before the wallet's month began, and not much more than six weeks before.
const startIsRight = async (height, phrase, name) => {
  const month = polyseedBirthday(decodePolyseed(phrase));
  const mined = await blockTime(height);
  const early = (month - mined) / DAY;
  check(early > 0 && early < 75, `${name}: starts at block ${height}, mined ${early.toFixed(1)} days before the wallet's month began`);
};

try {
  // 1. The new-wallet password is two pages.
  await newPage();
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill('short');
  await page.getByTestId('password-next').click();
  check(/at least 8/i.test(await errorOf('password-error')), 'a too-short password is stopped on the first page');
  check(!(await isVisible('password2')), 'the first page has one field only');
  await page.getByTestId('password').fill(PASS);
  await page.getByTestId('password-eye').click();
  check((await page.getByTestId('password').getAttribute('type')) === 'text', 'the eye shows the password');
  await page.getByTestId('password-eye').click();
  await shot('1-pick');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').waitFor({ timeout: 10000 });
  check(!(await isVisible('password')), 'the second page asks for it again on its own');
  await page.getByTestId('password2').fill(PASS + 'x');
  await page.getByTestId('password-go').click();
  check(/not the same password/i.test(await errorOf('password-error')), 'a different second password is refused');
  await shot('2-again-mismatch');
  await page.getByTestId('back').click();
  check((await page.getByTestId('password').inputValue()) === PASS, 'Back returns to the first page with the password still there');
  // Return on the keyboard moves on, the way the phone's Go key does (and never counts as tapping Back).
  await page.getByTestId('password').press('Enter');
  check(await page.getByTestId('password2').waitFor({ timeout: 10000 }).then(() => true, () => false), 'Return on the first page opens the second page');
  await page.getByTestId('password2').fill(PASS);
  await page.waitForTimeout(400);
  await shot('3-again');
  await page.getByTestId('password2').press('Enter');
  await page.getByText('I wrote them down').waitFor({ timeout: 180000 });
  check(true, 'matching passwords make the wallet and show its words');
  await page.context().close();

  // 2. A 16-word phrase made this month, from the first screen.
  await newPage();
  await page.getByTestId('restore').click();
  await page.getByTestId('restore-seed').fill(FIRST);
  check(await isVisible('sixteen-note'), '16 words swap the start block box for a note');
  check(!(await isVisible('restore-height')), 'the start block box is gone for 16 words');
  await shot('4-restore');
  check(!(await isVisible('restore-password')) && !(await isVisible('password')), 'the words page has no password box');
  // A typo is caught on the words page, before any password is asked for.
  const good = await page.getByTestId('restore-seed').inputValue();
  const bad = good.split(' '); [bad[3], bad[4]] = [bad[4], bad[3]];
  await page.getByTestId('restore-seed').fill(bad.join(' '));
  await page.getByTestId('restore-next').click();
  await page.getByTestId('restore-error').waitFor({ timeout: 30000 }).catch(() => {});
  check((await isVisible('restore-error')) && !(await isVisible('password')), `a typo is caught on the words page ("${await page.getByTestId('restore-error').innerText().catch(() => '')}")`);
  await page.getByTestId('restore-seed').fill(good);
  await page.getByTestId('restore-next').click();
  await page.getByTestId('password').waitFor({ timeout: 30000 });
  check(!(await isVisible('restore-seed')) && !(await isVisible('password2')), 'the password gets its own page after the words');
  await page.getByTestId('password').fill(PASS);
  await page.waitForTimeout(500);
  await shot('4b-restore-pick');
  await page.getByTestId('password').press('Enter');
  await page.getByTestId('password2').waitFor({ timeout: 10000 });
  check(!(await isVisible('password')), 'then typing it again gets its own page');
  await page.getByTestId('password2').fill(PASS + 'x');
  await page.getByTestId('restore-go').click();
  check(await isVisible('restore-error') && await isVisible('password2'), 'a different second password is refused on restore too');
  await page.getByTestId('back').click();
  check((await page.getByTestId('password').inputValue()) === PASS, 'Back from typing it again keeps the password');
  await page.getByTestId('back').click();
  check((await page.getByTestId('restore-seed').inputValue()) === good, 'Back again returns to the words, still filled in');
  await page.getByTestId('restore-next').click();
  await page.getByTestId('password').waitFor({ timeout: 30000 });
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill(PASS);
  await page.waitForTimeout(300);
  await shot('4c-restore-again');
  await page.getByTestId('restore-go').click();
  await page.getByTestId('tab-home').waitFor({ timeout: 180000 });
  const first = await expected(FIRST);
  const got = await activeKeys();
  check(got.address === first.address, `the restored address is the wallet those words make (${got.address.slice(0, 12)}...)`);
  await startIsRight(got.height, FIRST, 'this month\'s words');
  await revealWords();
  check((await readWords('reveal-seed')) === FIRST, 'the words page shows the same 16 words');
  await shot('5-words-16');
  check(/Show the 25 Monero words/.test(await page.getByTestId('toggle-monero-words').innerText()), 'it offers the 25-word form');
  await page.getByTestId('toggle-monero-words').click();
  check((await readWords('reveal-monero')) === first.seed, 'the 25 words are the same wallet');
  check(/Show my 16 words/.test(await page.getByTestId('toggle-monero-words').innerText()), 'and the way back says 16 words');

  // 3. A typo in 16 words is refused, from Add a wallet.
  await openSettings();
  await page.getByTestId('set-wallets').click();
  await page.getByTestId('wallet-add').click();
  await page.getByTestId('aw-restore').click();
  const swapped = SECOND.split(' '); [swapped[2], swapped[3]] = [swapped[3], swapped[2]];
  await page.getByTestId('aw-seed').fill(swapped[2] === swapped[3] ? SECOND.replace(/\S+$/, 'zoo') : swapped.join(' '));
  check(await isVisible('sixteen-note') && !(await isVisible('aw-height')), 'Add a wallet also swaps the start block box for the note');
  await page.getByTestId('aw-go').click();
  const said = await errorOf('aw-error');
  check(/don't check out/i.test(said), `a mistyped phrase is refused ("${said}")`);

  // 4. A second phrase, typed as first four letters only, adds a second wallet.
  await page.getByTestId('aw-seed').fill(SECOND_SHORT);
  await page.getByTestId('aw-go').click();
  await page.getByTestId('tab-home').waitFor({ timeout: 180000 });
  await page.waitForTimeout(3000);
  const second = await expected(SECOND);
  const got2 = await activeKeys();
  check(got2.address === second.address, 'first four letters of each word restore the right wallet from Add a wallet');
  await startIsRight(got2.height, SECOND, 'the second words');
  await page.context().close();

  // 5. Cake's own 2023 test phrase opens too. It's older than the fast scan reaches, so it takes the normal sync.
  await newPage();
  await page.getByTestId('restore').click();
  await page.getByTestId('restore-seed').fill(CAKE);
  await page.getByTestId('restore-next').click();
  await page.getByTestId('password').fill(PASS);
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill(PASS);
  await page.getByTestId('restore-go').click();
  await page.getByTestId('tab-home').waitFor({ timeout: 180000 });
  let label = '';
  for (let i = 0; i < 30 && !/Catching up|Up to date/.test(label); i++) { await page.waitForTimeout(2000); label = await page.getByTestId('sync-label').innerText().catch(() => ''); }
  check(/Catching up|Up to date/.test(label), `Cake's 2023 test wallet opens and starts syncing ("${label}")`);
} catch (error) {
  console.log('FAILED:', error.message);
  await shot('failed').catch(() => {});
} finally {
  console.log(checks.join('\n'));
  await browser.close();
  server.close();
  process.exit(0);
}
