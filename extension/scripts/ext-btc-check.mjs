// Bitcoin and OpenAlias in the real-Monero Chrome extension build (requests from a chrome-extension:// page): a new empty
// 12-word wallet reads its Bitcoin from mempool.space, shows a bc1q address, gets fee rates, and looks up a name over
// encrypted DNS. Nothing is sent: the wallet is empty.
import path from 'node:path';
import { chromium } from '@playwright/test';

const EXTENSION = path.resolve(import.meta.dirname, '../.output/chrome-mv3-mainnet');
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`] });
let [worker] = context.serviceWorkers();
if (!worker) worker = await context.waitForEvent('serviceworker');
const id = new URL(worker.url()).host;
const page = await context.newPage();
await page.setViewportSize({ width: 380, height: 600 });
const checks = [];
const check = (ok, what) => checks.push(`${ok ? 'PASS' : 'FAIL'} ${what}`);
const text = async (testid) => (await page.getByTestId(testid).innerText().catch(() => '')).trim();
const waitText = async (testid, test, ms = 90000) => { for (let t = 0; t < ms; t += 1000) { const v = await text(testid); if (v && test(v)) return v; await page.waitForTimeout(1000); } return text(testid); };
try {
  await page.goto(`chrome-extension://${id}/popup.html`);
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill('ext-btc-pass-1');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill('ext-btc-pass-1');
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  const words = await page.getByTestId('seed').evaluate((el) => el.children.length);
  check(words === 12, `the extension makes 12-word wallets too (${words})`);
  await page.getByTestId('seed-done').click();
  check(await waitText('btc-balance', (v) => v === '0.00', 150000) === '0.00', 'Bitcoin balance read from mempool.space (0.00)');
  await page.getByTestId('token-btc').click();
  await page.getByTestId('token-receive').click();
  const address = await waitText('btc-address', (v) => v.startsWith('bc1q'), 30000);
  check(/^bc1q[0-9a-z]{38}$/.test(address), `a bc1q receive address (${address})`);
  await page.getByTestId('back').click();
  await page.getByTestId('token-send').click();
  const normal = await waitText('speed-normal', (v) => /sat\/vB/.test(v), 30000);
  check(/\d+ sat\/vB/.test(normal), `fee rates load (${normal.replace(/\s+/g, ' ')})`);
  await page.getByTestId('btc-amount').fill('0.0001');
  await page.getByTestId('btc-to').fill('donate.getmonero.org');
  await page.getByTestId('btc-review-go').click();
  await page.getByTestId('alias-found').waitFor({ timeout: 30000 });
  check((await text('btc-to-full')) === '1KTexdemPdxSBcG55heUuTjDRYqbC5ZL8H' && /Verified by DNSSEC/.test(await text('alias-check')), 'OpenAlias lookup works from the extension, DNSSEC verified');
  await page.screenshot({ path: path.resolve(import.meta.dirname, '../test-shots/ext-btc-send.png') });
} catch (error) {
  console.log('FAILED:', error.message);
} finally {
  console.log(checks.join('\n'));
  await context.close();
}
