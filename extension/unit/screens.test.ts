// The real screens from src/screens/App.tsx, built with Vite and driven in Chromium against a stand-in engine
// (unit/screens/index.html). Covers: comma amounts (Send, Swap), Receive switching coins fast, a token payment's fee label.
// Run: node --test "unit/*.test.ts"   (from extension/; builds into .output/unit-screens first, about 20 s)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error pngjs ships no type definitions
import { PNG } from 'pngjs';
import jsQR from 'jsqr';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0';
const { chromium } = await import('@playwright/test');

const here = import.meta.dirname;
const src = path.resolve(here, '../src');
const out = path.resolve(here, '../.output/unit-screens');
const empty = path.resolve(src, 'shim/empty.ts');

let server: http.Server;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let url = '';

before(async () => {
  await build({
    configFile: false,
    logLevel: 'error',
    mode: 'mainnet',
    root: path.resolve(here, 'screens'),
    base: './',
    plugins: [react()],
    define: { 'import.meta.env.VITE_PHONE': JSON.stringify('') },
    resolve: {
      alias: [
        { find: /^@\//, replacement: `${src}/` },
        { find: /^(fs|http|https|child_process|socks-proxy-agent)$/, replacement: empty },
        { find: /^path$/, replacement: 'path-browserify' },
      ],
    },
    build: { outDir: out, emptyOutDir: true, chunkSizeWarningLimit: 8000 },
  });
  server = http.createServer((req, res) => {
    const file = path.join(out, decodeURIComponent(new URL(req.url!, 'http://x').pathname));
    if (!file.startsWith(out) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end(); return; }
    res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  }).listen(0);
  url = `http://127.0.0.1:${(server.address() as any).port}/index.html`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function open() {
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForFunction(() => (window as any).ready === true);
  return page;
}

// --- Bug 3: "1,5" is 1.5, not 15 ---

test('Send: typing 1,5 means 1.5 XMR', async () => {
  const page = await open();
  await page.evaluate(() => { const w = window as any; w.__engine.sendOpen = () => true; w.__engine.names = () => []; w.show('SendScreen', { home: null, price: 0 }); });
  const field = page.getByTestId('send-amount');
  const cases: [string, string][] = [['1,5', '1.5'], ['0,001', '0.001'], ['1,000.5', '1000.5'], ['2.5', '2.5']];
  for (const [typed, want] of cases) {
    await field.fill(typed);
    assert.equal(await field.inputValue(), want, `typed ${typed}`);
  }
  await page.close();
});

test('Swap: typing 1,5 means 1.5', async () => {
  const page = await open();
  await page.evaluate(() => (window as any).show('SwapScreen', {}));
  const field = page.getByTestId('swap-amount');
  await field.fill('1,5');
  assert.equal(await field.inputValue(), '1.5');
  await page.close();
});

// --- Bug 5: switching coins fast on Receive never shows the old coin's address ---

const ETH = { id: 'eth', chain: 'eth', name: 'Ethereum', ticker: 'ETH', native: true, logo: '', network: 'Ethereum' };
const SOL = { id: 'sol', chain: 'sol', name: 'Solana', ticker: 'SOL', native: true, logo: '', network: 'Solana' };
const ETH_ADDRESS = '0x1111111111111111111111111111111111111111';
const SOL_ADDRESS = 'So1anaAddressThatIsTheRightOne1111111111111';

test('Receive: a slow answer for the coin you just left is ignored', async () => {
  const page = await open();
  await page.evaluate(([eth, sol, ethAddress, solAddress]) => {
    const w = window as any;
    // Ethereum's address comes back late; Solana's straight away.
    w.__engine.assetReceive = async ({ id }: { id: string }) => (id === 'eth' ? (await new Promise((r) => setTimeout(r, 600)), { address: ethAddress }) : { address: solAddress });
    w.show('CoinReceiveScreen', { asset: eth });
    setTimeout(() => w.show('CoinReceiveScreen', { asset: sol }), 50);
  }, [ETH, SOL, ETH_ADDRESS, SOL_ADDRESS] as const);
  await page.waitForTimeout(1200);
  assert.equal(await page.getByTestId('coin-address').textContent(), SOL_ADDRESS);
  // And the QR code says the same address.
  const src = await page.getByTestId('coin-qr').getAttribute('src');
  const png = PNG.sync.read(Buffer.from(src!.split(',')[1]!, 'base64'));
  assert.equal(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data, SOL_ADDRESS);
  await page.close();
});

// --- Bug 6: a token payment's fee is paid in the network's own coin ---

test("Transaction: a USDT payment's fee is labelled ETH, not USDT", async () => {
  const page = await open();
  await page.evaluate(() => {
    const w = window as any;
    w.__engine.names = () => [];
    const coin = { key: 'tether', name: 'Tether', ticker: 'USDT', logo: '', network: 'Ethereum', about: '', maxSupply: '', explorer: () => '', explorerName: 'Etherscan', testNote: '', amount: (n: string) => n, settle: '' };
    const tx = { hash: 'ab'.repeat(32), incoming: false, amount: '5', confirmations: 20, confirmed: true, time: 1765500000, fee: '0.0012', height: 1, asset: 'usdt-eth', chain: 'eth', ticker: 'USDT' };
    w.show('TxScreen', { coin, tx, hidden: false, market: null });
  });
  const fee = page.getByTestId('tx-facts').locator('div', { has: page.locator('span', { hasText: 'Network fee' }) }).locator('b');
  assert.equal(await fee.textContent(), '0.0012 ETH');
  await page.close();
});

// --- Batch 2: a payment link is used once ---
// A shop's monero: link opens Send filled in. Afterwards, Send from Home or from a saved name must start fresh, never
// with the old link's address and amount (paying twice, or paying the shop instead of the name just picked).

const LINK = '4' + 'A'.repeat(94);
const ALICE = '4' + 'B'.repeat(94);
const HOME = { phase: 'live', synced: true, ready: true, viewOnly: false, firstOpen: false, balance: '2', unlocked: '2', onTheWay: '0', height: 3300000, target: 3300000 };

async function openWithLink() {
  const page = await open();
  await page.evaluate(([home, link, alice]) => {
    const w = window as any;
    Object.assign(w.__engine, { home: () => home, activity: () => [], names: () => [{ name: 'alice', address: alice }], sendOpen: () => true });
    w.showApp({ view: 'home', home, txs: [], prefs: {}, pay: { address: link, amount: '0.25', site: 'shop.example', note: 'Order 7' } });
  }, [HOME, LINK, ALICE] as const);
  await page.getByTestId('pay-domain').waitFor({ timeout: 5000 });
  await page.getByTestId('back').click();
  await page.getByTestId('send').waitFor({ timeout: 5000 });
  return page;
}

test('Pay link: Send from Home afterwards starts empty, not with the old link', async () => {
  const page = await openWithLink();
  await page.getByTestId('send').click();
  await page.getByTestId('send-amount').waitFor({ timeout: 3000 }).catch(() => {});
  assert.equal(await page.getByTestId('pay-domain').count(), 0, 'the old link is back on Send');
  assert.equal(await page.getByTestId('send-amount').inputValue(), '');
  await page.close();
});

test('Pay link: Send to a saved name afterwards goes to that name, not the old link', async () => {
  const page = await openWithLink();
  await page.getByTestId('home-names').click();
  await page.getByTestId('name-row-alice').click();
  await page.getByTestId('name-send').click();
  await page.getByTestId('send-amount').waitFor({ timeout: 3000 }).catch(() => {});
  if (await page.getByTestId('send-amount').count()) {
    await page.getByTestId('send-amount').fill('0.1');
    await page.getByTestId('amount-next').click();
  }
  assert.equal(await page.getByTestId('pay-domain').count(), 0, 'the old link is back on Send');
  assert.equal(await page.getByTestId('send-address').inputValue(), '@alice');
  await page.close();
});

// --- Sign-message note: "moves no money" only when that's true ---
// Readable text can't be a payment: Ethereum adds a prefix that no transaction or permit has, and Solana's transactions are
// never readable text. Raw bytes can be anything (a Safe or exchange order hash, even a whole Solana transaction), so the
// screen must not promise they move no money.
async function approveMessage(chain: 'eth' | 'sol', text: string | null, hex: string) {
  const page = await open();
  await page.evaluate(([chain, text, hex]) => {
    const w = window as any;
    w.__engine.dappPending = () => ({ id: 1, origin: 'https://site.example', chain, kind: 'sign-message', details: { text, hex }, waiting: 1 });
    w.show('ApproveScreen', {});
  }, [chain, text, hex] as const);
  await page.getByTestId('approve-message').waitFor({ timeout: 5000 });
  return page;
}
const HASH = '0x' + 'ab'.repeat(32);

for (const chain of ['eth', 'sol'] as const) {
  test(`Sign message (${chain}): readable text says it moves no money`, async () => {
    const page = await approveMessage(chain, 'Sign in to site.example', '0x5369676e');
    const body = await page.locator('body').innerText();
    assert.match(body, /moves no money/);
    assert.equal((await page.getByTestId('approve-yes').innerText()).trim(), 'Sign');
    await page.close();
  });

  test(`Sign message (${chain}): raw bytes never claim to move no money, and warn`, async () => {
    const page = await approveMessage(chain, null, HASH);
    const body = await page.locator('body').innerText();
    assert.doesNotMatch(body, /moves no money/, 'raw bytes could approve a payment');
    assert.match(body, /approve payments/);
    assert.equal((await page.getByTestId('approve-yes').innerText()).trim(), 'Sign anyway');
    await page.close();
  });
}
