// Add a token and Collectibles on the iPhone build, in WebKit at iPhone size, with a brand-new empty real-network wallet
// (nothing is sent). Real tokens are looked up on their own chains (DAI on Ethereum, Bonk on Solana, USDC on Tron), added,
// shown on Home, and removed; a token already in the list and an address that isn't a token are refused.
// Run with: node scripts/phone-tokens-test.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { webkit } from '@playwright/test';
import { openExtension } from './ext-page.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', (process.argv[2]?.startsWith('--') ? undefined : process.argv[2]) ?? '.output/phone-web');
const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
}).listen(4599);

const DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const TRON_USDC = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8';
const checks = [];
const check = (ok, what) => { const line = `${ok ? 'PASS' : 'FAIL'} ${what}`; checks.push(line); console.log(line); };
// --ext runs the same checks on the Chrome extension (real Chrome, popup size) instead of the iPhone build.
const EXT = process.argv.includes('--ext');
const ext = EXT ? await openExtension() : null;
const browser = EXT ? { close: ext.close } : await webkit.launch();
const ctx = EXT ? null : await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
if (!EXT) await ctx.addInitScript(`window.__walneroNet = 'mainnet';`);
const page = EXT ? ext.page : await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => { if (!/access control checks/.test(e.message)) errors.push(e.message); });
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `${EXT ? 'ext-' : ''}tokens-${n}.png`) });
const isVisible = (testid) => page.getByTestId(testid).isVisible().catch(() => false);
const text = async (testid) => (await page.getByTestId(testid).innerText().catch(() => '')).trim();
const waitFor = async (testid, ms = 40000) => { for (let t = 0; t < ms; t += 500) { if (await isVisible(testid)) return true; await page.waitForTimeout(500); } return false; };
const goHome = async () => {
  for (let i = 0; i < 6; i++) {
    if (await isVisible('tab-home')) { await page.getByTestId('tab-home').click(); break; }
    if (await isVisible('back')) { await page.getByTestId('back').click(); await page.waitForTimeout(600); } else break;
  }
  await page.waitForTimeout(600);
};
const addToken = async (chain, address) => {
  await page.getByTestId('add-token').click();
  await page.getByTestId(`add-chain-${chain}`).click();
  await page.getByTestId('add-address').fill(address);
  await page.getByTestId('add-lookup').click();
};

try {
  await page.goto('http://localhost:4599/index.html');
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill('tokens-pass-1');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill('tokens-pass-1');
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  await page.getByTestId('seed-done').click();
  await page.getByTestId('token-eth').waitFor({ timeout: 120000 });

  check(await waitFor('nft-strip', 60000), 'Home shows Collectibles');
  check(/show up here/.test(await text('nft-strip')), 'a new wallet has no NFTs, and says where they show up');
  await page.getByTestId('open-nfts').click();
  check(await waitFor('nfts-empty'), 'the Collectibles screen has an empty state');
  await goHome();

  await page.getByTestId('manage-tokens').click();
  await addToken('eth', DAI);
  check(await waitFor('add-found'), 'DAI is looked up on Ethereum');
  check((await text('add-symbol')) === 'DAI' && /Dai/.test(await text('add-name')), `it reads its own name and symbol (${await text('add-name')}, ${await text('add-symbol')})`);
  await shot('1-dai-found');
  await page.getByTestId('add-go').click();
  check(await waitFor(`manage-eth:${DAI.toLowerCase()}`), 'DAI is in Manage tokens');

  await addToken('sol', BONK);
  check(await waitFor('add-found') && /bonk/i.test(await text('add-symbol')), `Bonk is looked up on Solana (${await text('add-symbol')})`);
  check(!(await isVisible('add-unlisted')), 'Bonk is on the verified list, so no warning');
  await page.getByTestId('add-go').click();
  check(await waitFor(`manage-sol:${BONK}`), 'Bonk is in Manage tokens');

  await addToken('trx', TRON_USDC);
  check(await waitFor('add-found') && (await text('add-symbol')) === 'USDC', `USDC is looked up on Tron (${await text('add-symbol')})`);
  await page.getByTestId('add-go').click();
  check(await waitFor(`manage-trx:${TRON_USDC}`), 'USDC on Tron is in Manage tokens');

  await addToken('eth', '0xdAC17F958D2ee523a2206206994597C13D831ec7');
  check(await waitFor('add-already') && !(await isVisible('add-go')), 'USDT on Ethereum (built in) is recognised as already listed');
  await page.getByTestId('add-address').fill('0x3AD99Ec3D04aF6e2001d2c070D986Ba4b9b8f745');
  await page.getByTestId('add-lookup').click();
  check(/isn't a token on Ethereum/.test(await (async () => { await waitFor('add-error'); return text('add-error'); })()), 'a wallet address is refused as a token');
  await page.getByTestId('back').click();
  await page.waitForTimeout(800);
  await shot('2-manage');

  await goHome();
  check(await waitFor(`token-eth:${DAI.toLowerCase()}`, 60000), 'DAI shows on Home');
  await shot('3-home');
  await page.getByTestId(`token-eth:${DAI.toLowerCase()}`).click();
  check(await waitFor('token-noprice', 10000) && !(await isVisible('token-chart')), "an added token's page has no chart (it used to show Monero's)");
  check(await isVisible('token-info') && !(await isVisible('token-24h')) && !/Market cap/.test(await text('token-info')), "an added token's page has no market rows that never load");
  await page.waitForTimeout(800);
  await shot('4-added-token');
  await page.getByTestId('token-receive').click();
  const addr = await (async () => { for (let i = 0; i < 40; i++) { const v = await text('coin-address'); if (v.startsWith('0x')) return v; await page.waitForTimeout(500); } return ''; })();
  check(/^0x[0-9a-fA-F]{40}$/.test(addr), 'an added token is received at the Ethereum address');
  await goHome();

  await page.getByTestId('manage-tokens').click();
  await page.getByTestId(`remove-eth:${DAI.toLowerCase()}`).click();
  await page.waitForTimeout(1500);
  check(!(await isVisible(`manage-eth:${DAI.toLowerCase()}`)), 'DAI can be removed');
  check(errors.length === 0, `no page errors (${errors.slice(0, 2).join(' | ')})`);
} catch (error) {
  console.log('FAILED:', error.message);
  await shot('failed').catch(() => {});
} finally {
  await browser.close();
  server.close();
  process.exit(0);
}
