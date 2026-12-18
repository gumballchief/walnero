// Quantum safety in the real-network extension build (npm run build:mainnet), with a brand-new wallet (nothing is sent):
//  1. This Chrome's own network stack uses the post-quantum key exchange (Cloudflare's trace page reports kex=).
//  2. Settings has the Quantum safety row, and the page shows the saved wallet and connections as safe.
//  3. Every coin in use gets a row with a real status: a brand-new wallet's Bitcoin is safe, its Ethereum and Tron addresses are
//     still hidden (they never sent), Solana and Monero wait on their networks.
// Run: node scripts/ext-quantum-test.mjs
import path from 'node:path';
import { openExtension } from './ext-page.mjs';

const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
let failed = 0;
const check = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); };
const { page, browser, close } = await openExtension({ height: 760 });
const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).trim();
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `ext-quantum-${n}.png`) });

try {
  // 1. The browser itself.
  const tab = await browser.newPage();
  await tab.goto('https://www.cloudflare.com/cdn-cgi/trace');
  const kex = (await tab.evaluate(() => document.body.innerText)).match(/kex=(\S+)/)?.[1];
  const version = await browser.version();
  check(kex === 'X25519MLKEM768', `this Chrome (${version}) connects with ML-KEM (kex=${kex})`);
  await tab.close();

  // 2. A new wallet, then Settings > Quantum safety.
  await page.goto();
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill('quantum-pass-1');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill('quantum-pass-1');
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  await page.getByTestId('seed-done').click();
  await page.getByTestId('send').waitFor({ timeout: 120000 });
  await page.getByTestId('tab-settings').click();
  await page.getByTestId('set-quantum').waitFor({ timeout: 10000 });
  check((await text('set-quantum')).includes('Quantum safety'), 'Settings has a Quantum safety row');
  await page.getByTestId('set-quantum').click();
  await page.getByTestId('q-vault').waitFor({ timeout: 10000 });
  check(/Safe$/.test(await text('q-vault')) && (await text('q-vault')).includes('AES-256'), `saved wallet: ${(await text('q-vault')).replace(/\s+/g, ' ')}`);
  check(/Safe$/.test(await text('q-conn')) && (await text('q-conn')).includes('ML-KEM'), `connections: ${(await text('q-conn')).replace(/\s+/g, ' ')}`);

  // 3. The coins. Bitcoin needs a first scan, so give it time.
  for (let i = 0; i < 60 && !(await page.getByTestId('q-btc').count()); i++) await page.waitForTimeout(1000);
  for (let i = 0; i < 60 && /Checking/.test(await text('q-btc')); i++) await page.waitForTimeout(1000);
  const btc = await text('q-btc');
  check(/Safe$/.test(btc) && btc.includes('hashed addresses'), `Bitcoin: ${btc.replace(/\s+/g, ' ')}`);
  const eth = await text('q-eth');
  check(!eth || (/Hidden$/.test(eth) && eth.includes('never sent')), `Ethereum: ${eth.replace(/\s+/g, ' ') || '(not in use)'}`);
  const trx = await text('q-trx');
  check(!trx || /Hidden$/.test(trx), `Tron: ${trx.replace(/\s+/g, ' ') || '(not in use)'}`);
  const sol = await text('q-sol');
  check(!sol || /Waiting$/.test(sol), `Solana: ${sol.replace(/\s+/g, ' ') || '(not in use)'}`);
  check(/Waiting$/.test(await text('q-xmr')), `Monero: ${(await text('q-xmr')).replace(/\s+/g, ' ')}`);
  check(!(await page.getByTestId('q-error').count()), 'no error on the page');
  await shot('1-page');
  await page.raw.evaluate(() => document.querySelector('.scroll')?.scrollTo(0, 9999));
  await page.waitForTimeout(400);
  await shot('2-page-bottom');
} catch (error) {
  failed++;
  console.log('FAILED:', error.message);
  await shot('failed').catch(() => {});
} finally {
  await close();
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);
