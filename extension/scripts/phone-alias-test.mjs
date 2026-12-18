// OpenAlias on the iPhone build, in WebKit at iPhone size, with a brand-new empty real-Monero wallet (nothing is sent).
// donate.getmonero.org publishes a Monero and a Bitcoin address with DNSSEC. Monero Send and Bitcoin Send must both look the
// name up, show who it is and that DNSSEC verified it, and use exactly the published address. A name that doesn't exist is
// refused. The empty wallet then stops the payment, as it should.
// Run with: node --experimental-strip-types scripts/phone-alias-test.mjs [buildDir]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { webkit } from '@playwright/test';
import { looksLikeAlias } from '../src/wallet/openalias.ts';

const ROOT = path.resolve(import.meta.dirname, '..', process.argv[2] ?? '.output/phone-web');
const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
}).listen(4597);

const XMR_DONATE = '888tNkZrPN6JsEgekjMnABU4TBzc2Dt29EPAvkRxbANsAnjyPbb3iQ1YBRk1UXcdRsiKc9dhwMVgN5S9cQUiyoogDavup3H';
const BTC_DONATE = '1KTexdemPdxSBcG55heUuTjDRYqbC5ZL8H';
const PASS = 'alias-pass-1';
const checks = [];
const check = (ok, what) => checks.push(`${ok ? 'PASS' : 'FAIL'} ${what}`);

// Which text counts as a name.
for (const [text, want] of [['donate.getmonero.org', true], ['you@example.com', true], ['@kestrel', false], [XMR_DONATE, false], ['bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', false], ['kestrel', false], ['a@b@c.com', false]]) {
  check(looksLikeAlias(text) === want, `"${text.slice(0, 24)}" ${want ? 'is' : 'is not'} treated as a name`);
}

const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
await ctx.addInitScript(`window.__walneroNet = 'mainnet';`);
const page = await ctx.newPage();
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `alias-${n}.png`) });
const isVisible = (testid) => page.getByTestId(testid).isVisible().catch(() => false);
const text = async (testid) => (await page.getByTestId(testid).innerText().catch(() => '')).trim();
const waitText = async (testid, test, ms = 60000) => { for (let t = 0; t < ms; t += 1000) { const v = await text(testid); if (v && test(v)) return v; await page.waitForTimeout(1000); } return text(testid); };
const waitSynced = async () => {
  for (let i = 0; i < 90; i++) {
    if ((await isVisible('sync-label')) && (await text('sync-label')) === 'Up to date') return true;
    await page.waitForTimeout(2000);
  }
  return false;
};

try {
  await page.goto('http://localhost:4597/index.html');
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill(PASS);
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill(PASS);
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  await page.getByTestId('seed-done').click();
  check(await waitSynced(), 'new wallet reaches Up to date');
  await page.waitForTimeout(3000);

  // Monero Send to donate.getmonero.org
  await page.getByTestId('send').click();
  await page.getByTestId('send-amount').fill('0.001');
  await page.getByTestId('amount-next').click();
  await page.getByTestId('send-address').fill('donate.getmonero.org');
  await page.getByTestId('review-go').click();
  await page.getByTestId('alias-found').waitFor({ timeout: 30000 });
  check((await text('alias-title')) === 'Monero Development', `Monero: the name says who it is ("${await text('alias-title')}")`);
  check(/Verified by DNSSEC/.test(await text('alias-check')), `Monero: DNSSEC verified ("${await text('alias-check')}")`);
  check((await text('send-to-full')) === XMR_DONATE, 'Monero: the address is exactly the published one');
  const said = await waitText('send-error', (v) => v.length > 0);
  check(/enough|catching up/i.test(said), `Monero: the empty wallet stops the payment ("${said}")`);
  await shot('1-monero');
  await page.getByTestId('send-address').fill('walnero-no-such-name-4821.getmonero.org');
  await page.getByTestId('review-go').click();
  const none = await waitText('send-error', (v) => /no name|no OpenAlias|no Monero/i.test(v), 30000);
  check(/no name|no OpenAlias|no Monero/i.test(none), `a name that doesn't exist is refused ("${none}")`);
  check(!(await isVisible('alias-found')), 'and nothing is shown as found');

  // Bitcoin Send to the same name gets its Bitcoin address.
  // Send has two steps: Back goes to the amount step first, then Home.
  await page.getByTestId('back').click();
  await page.getByTestId('send-amount').waitFor({ timeout: 10000 });
  await page.getByTestId('back').click();
  await page.getByTestId('token-btc').waitFor({ timeout: 30000 });
  await waitText('btc-balance', (v) => v === '0.00', 120000);
  await page.getByTestId('token-btc').click();
  await page.getByTestId('token-send').click();
  await page.getByTestId('coin-amount').fill('0.0001');
  await page.getByTestId('coin-to').fill('donate.getmonero.org');
  await page.getByTestId('coin-review-go').click();
  await page.getByTestId('alias-found').waitFor({ timeout: 30000 });
  check((await text('coin-to-full')) === BTC_DONATE, 'Bitcoin: the same name gives its Bitcoin address');
  check(/Verified by DNSSEC/.test(await text('alias-check')), 'Bitcoin: DNSSEC verified');
  const btcSaid = await waitText('coin-send-error', (v) => v.length > 0);
  check(/No Bitcoin ready|enough/i.test(btcSaid), `Bitcoin: the empty wallet stops the payment ("${btcSaid}")`);
  await shot('2-bitcoin');
} catch (error) {
  console.log('FAILED:', error.message);
  await shot('failed').catch(() => {});
} finally {
  console.log(checks.join('\n'));
  await browser.close();
  server.close();
  process.exit(0);
}
