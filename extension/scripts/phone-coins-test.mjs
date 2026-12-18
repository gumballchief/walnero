// Ethereum, Solana, Litecoin and the stablecoins on the iPhone build, in WebKit at iPhone size, with a brand-new empty
// real-network wallet (nothing is sent). Each coin's receive address must be the one other wallets make from the same 12
// words (MetaMask's for Ethereum, Phantom's for Solana, BIP84 for Litecoin); each empty wallet's payment must be refused
// with a plain reason; stablecoins hide until switched on in Manage tokens.
// Run with: node --experimental-strip-types scripts/phone-coins-test.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { webkit } from '@playwright/test';
import { openExtension } from './ext-page.mjs';
import { phraseSeed, rootFromSeed } from '../src/wallet/phrase.ts';
import { ethAccount } from '../src/wallet/eth.ts';
import { solAccount } from '../src/wallet/sol.ts';
import { BtcAccount, accountKey, utxoNet } from '../src/wallet/btc.ts';
import { tronAccount } from '../src/wallet/tron.ts';

const ROOT = path.resolve(import.meta.dirname, '..', (process.argv[2]?.startsWith('--') ? undefined : process.argv[2]) ?? '.output/phone-web');
const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
}).listen(4598);

const PASS = 'coins-pass-1';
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
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `${EXT ? 'ext-' : ''}coins-${n}.png`) });
const isVisible = (testid) => page.getByTestId(testid).isVisible().catch(() => false);
const text = async (testid) => (await page.getByTestId(testid).innerText().catch(() => '')).trim();
const waitText = async (testid, test, ms = 90000) => { for (let t = 0; t < ms; t += 1000) { const v = await text(testid); if (v && test(v)) return v; await page.waitForTimeout(1000); } return text(testid); };
const goHome = async () => {
  for (let i = 0; i < 6; i++) {
    if (await isVisible('tab-home')) { await page.getByTestId('tab-home').click(); break; }
    if (await isVisible('back')) { await page.getByTestId('back').click(); await page.waitForTimeout(600); } else break;
  }
  await page.waitForTimeout(600);
};
// Opens a coin from Home, then its Receive (returns the address shown) or its Send.
const receiveOf = async (id) => {
  await goHome();
  await page.getByTestId(`token-${id}`).click();
  await page.getByTestId('token-receive').click();
  return waitText('coin-address', (v) => v.length > 20, 30000);
};
const refusal = async (id, amount, to) => {
  await goHome();
  await page.getByTestId(`token-${id}`).click();
  await page.getByTestId('token-send').click();
  await page.getByTestId('coin-amount').fill(amount);
  await page.getByTestId('coin-to').fill(to);
  await page.getByTestId('coin-review-go').click();
  return waitText('coin-send-error', (v) => v.length > 0, 45000);
};

try {
  await page.goto('http://localhost:4598/index.html');
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill(PASS);
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill(PASS);
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  const phrase = await page.getByTestId('seed').evaluate((el) => [...el.children].map((c) => c.textContent.replace(/[0-9]/g, '').trim()).join(' '));
  const seed = await phraseSeed(phrase);
  const root = rootFromSeed(seed);
  const want = {
    eth: ethAccount(root).address,
    sol: solAccount(seed).address,
    ltc: new BtcAccount(accountKey(root, utxoNet('ltc', true)), utxoNet('ltc', true)).address(0, 0),
    trx: tronAccount(root).address,
  };
  await page.getByTestId('seed-done').click();
  for (const id of ['btc', 'eth', 'sol', 'ltc', 'trx']) {
    const v = await waitText(`${id}-balance`, (x) => /^0\.00$/.test(x), 150000);
    check(v === '0.00', `Home shows ${id.toUpperCase()} read from its network (${v})`);
  }
  check(!(await isVisible('token-usdt-eth')) && !(await isVisible('token-usdc-sol')), 'empty stablecoins stay hidden');
  await shot('1-home');

  check((await receiveOf('eth')) === want.eth, `Ethereum address is MetaMask's for these words (${want.eth.slice(0, 10)}...)`);
  await shot('2-eth-receive');
  check((await receiveOf('sol')) === want.sol, `Solana address is Phantom's for these words (${want.sol.slice(0, 8)}...)`);
  check((await receiveOf('ltc')) === want.ltc, `Litecoin address is the standard BIP84 one (${want.ltc.slice(0, 10)}...)`);
  check((await receiveOf('trx')) === want.trx, `Tron address is TronLink's for these words (${want.trx.slice(0, 8)}...)`);

  let said = await refusal('eth', '0.001', '0x3AD99Ec3D04aF6e2001d2c070D986Ba4b9b8f745');
  check(/enough ETH/i.test(said), `empty Ethereum wallet refuses to send ("${said}")`);
  const speeds = await text('coin-speeds');
  check(/Up to .* ETH/.test(speeds), `Ethereum speeds show a fee in ETH (${speeds.replace(/\s+/g, ' ').slice(0, 60)})`);
  await shot('3-eth-send');
  said = await refusal('sol', '0.01', 'FDwkzWGxx6LfCfzcmVVLEk3QUMxNhuFuKEMRwzR4Dtys');
  check(/enough SOL/i.test(said), `empty Solana wallet refuses to send ("${said}")`);
  check(!(await isVisible('coin-speeds')), 'Solana has one fee, so no speed picker');
  said = await refusal('ltc', '0.01', 'ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh');
  check(/No Litecoin ready|enough Litecoin/i.test(said), `empty Litecoin wallet refuses to send ("${said}")`);
  said = await refusal('trx', '5', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
  check(/enough TRX/i.test(said), `empty Tron wallet refuses to send ("${said}")`);
  said = await refusal('eth', '0.001', 'FDwkzWGxx6LfCfzcmVVLEk3QUMxNhuFuKEMRwzR4Dtys');
  check(/isn't a valid Ethereum address/i.test(said), `a Solana address is refused on Ethereum ("${said}")`);

  // Manage tokens, like Phantom's: every listed token is on; USDT/USDC show on Home once they hold something.
  await goHome();
  await page.getByTestId('manage-tokens').click();
  const sw = (id) => page.locator(`[data-testid="manage-${id}"] [role="switch"]`);
  check((await sw('usdt-eth').getAttribute('aria-checked')) === 'true' && (await sw('usdc-sol').getAttribute('aria-checked')) === 'true', 'stablecoins are switched on by default');
  check(/Shows when you hold some/.test(await text('manage-usdt-eth')), 'and say they show once you hold some');
  check(await page.locator('[data-testid="manage-usdt-eth"] .cbadge').count() === 1 && await page.locator('[data-testid="manage-eth"] .cbadge').count() === 0, 'tokens carry their chain as a badge, coins do not');
  await page.getByTestId('manage-search').fill('usdc');
  check(!(await isVisible('manage-btc')) && await isVisible('manage-usdc-eth') && await isVisible('manage-usdc-sol'), 'search finds USDC on both chains and hides the rest');
  await shot('4-manage');
  await page.getByTestId('manage-search').fill('');
  await sw('ltc').click();
  await page.waitForTimeout(600);
  await goHome();
  check(!(await isVisible('token-ltc')), 'Litecoin switched off leaves Home');
  check(!(await isVisible('token-usdt-eth')) && !(await isVisible('token-usdc-sol')), 'empty stablecoins stay off Home');
  await shot('5-home');

  await goHome();
  await page.getByTestId('tab-activity').click();
  await page.waitForTimeout(3000);
  check(errors.length === 0, `no page errors (${errors.slice(0, 2).join(' | ')})`);
} catch (error) {
  console.log('FAILED:', error.message);
  await shot('failed').catch(() => {});
} finally {
  await browser.close();
  server.close();
  process.exit(0);
}
