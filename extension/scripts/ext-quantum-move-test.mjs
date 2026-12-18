// The Quantum safety "Move" flow in the real-network extension build, with a stand-in Bitcoin server so nothing real is
// involved: the public BIP84 test phrase ("abandon ... about") is restored, and every Bitcoin address lookup is answered by
// this script. Its first address (bc1qcr8t...) is said to have sent before and to still hold 60,000 sats in one coin, so its
// key is public. The page must offer to move exactly that coin to a new address of the same wallet, and show the review.
// The test stops at the review: it never slides, and any attempt to broadcast is blocked here.
// Ethereum and Tron answers are real: that phrase's addresses have sent before on both, so those rows say so.
// Run: node scripts/ext-quantum-move-test.mjs
import path from 'node:path';
import { openExtension } from './ext-page.mjs';

const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FIRST = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'; // m/84'/0'/0'/0/0 of that phrase (BIP84 test vector)
const NEXT_CHANGE = 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el'; // m/84'/0'/0'/1/0: where the move must go
let failed = 0, blocked = 0;
const check = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); };

const { page, browser, close } = await openExtension({ height: 760 });
const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).trim();
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `ext-quantum-move-${n}.png`) });

// The stand-in Bitcoin server, on every extension page that makes requests (the engine runs in an offscreen document).
const BTC = /^https:\/\/(blockstream\.info|mempool\.space)\/api\//;
const zero = { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 };
const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
async function standIn(target) {
  const p = await target.asPage().catch(() => null);
  if (!p) return;
  await p.setRequestInterception(true);
  p.on('request', (raw) => {
    // Puppeteer can throw on requests that belong to no frame (the engine's worker); those just carry on.
    const req = { url: () => raw.url(), method: () => raw.method(), continue: () => raw.continue().catch(() => {}), respond: (r) => raw.respond(r).catch(() => {}) };
    const url = req.url();
    if (!BTC.test(url)) return req.continue();
    const rest = url.replace(BTC, '/');
    if (req.method() === 'POST') { blocked++; return req.respond({ status: 400, body: 'blocked by test' }); }
    if (rest.startsWith('/v1/fees/recommended')) return req.respond(json({ fastestFee: 4, halfHourFee: 3, hourFee: 2, economyFee: 1, minimumFee: 1 }));
    if (rest.startsWith('/blocks/tip/height')) return req.respond({ status: 200, body: '930000' });
    const m = rest.match(/^\/address\/([a-z0-9]+)(\/utxo|\/txs)?$/);
    if (!m) return req.respond({ status: 404, body: 'not in the stand-in' });
    const mine = m[1] === FIRST;
    if (m[2] === '/utxo') return req.respond(json(mine ? [{ txid: 'ab'.repeat(32), vout: 0, value: 60000, status: { confirmed: true, block_height: 929000 } }] : []));
    if (m[2] === '/txs') return req.respond(json([]));
    return req.respond(json({ address: m[1], chain_stats: mine ? { funded_txo_sum: 100000, spent_txo_sum: 40000, tx_count: 2 } : zero, mempool_stats: zero }));
  });
}
// The engine's offscreen document shows up as a background page, at first with no address yet.
const hooked = new Set();
const hook = (t) => { if (t.type() === 'background_page' && !hooked.has(t)) { hooked.add(t); standIn(t); } };
browser.on('targetcreated', hook);
browser.on('targetchanged', hook);
for (const t of browser.targets()) hook(t);

try {
  await page.goto();
  await page.getByTestId('restore').click();
  await page.getByTestId('restore-seed').fill(PHRASE);
  await page.getByTestId('restore-height').fill('3500000');
  await page.getByTestId('restore-next').click();
  await page.getByTestId('password').fill('quantum-move-1');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill('quantum-move-1');
  await page.getByTestId('restore-go').click();
  await page.getByTestId('send').waitFor({ timeout: 180000 });
  check(hooked.size > 0, `the stand-in Bitcoin server is attached to the engine (${hooked.size})`);
  await page.getByTestId('tab-settings').click();
  await page.getByTestId('set-quantum').click();
  for (let i = 0; i < 90 && !/Move$/.test(await text('q-btc')); i++) await page.waitForTimeout(1000);
  const btc = await text('q-btc');
  check(/Move$/.test(btc) && btc.includes('0.0006') && btc.includes('already sent'), `Bitcoin row: ${btc.replace(/\s+/g, ' ')}`);
  for (let i = 0; i < 30 && !(await text('q-eth')); i++) await page.waitForTimeout(1000);
  const eth = await text('q-eth');
  check(/Waiting$/.test(eth) && eth.includes('sent before'), `Ethereum row (real answer): ${eth.replace(/\s+/g, ' ')}`);
  await shot('1-exposed');

  await page.getByTestId('q-btc').click();
  await page.getByTestId('q-review').waitFor({ timeout: 60000 });
  const review = (await text('q-review')).replace(/\s+/g, ' ');
  const amount = Number((await text('q-review-amount')).split(' ')[0]);
  check(review.includes(`${NEXT_CHANGE.slice(0, 6)}…${NEXT_CHANGE.slice(-4)}`), `the move goes to the wallet's next new change address (${review})`);
  check(amount > 0.0005 && amount < 0.0006, `the amount is the 60,000 sats less a small fee (${amount} BTC)`);
  check(await page.raw.$('.slide, [data-testid="slide"]') !== null || (await page.raw.content()).includes('Slide to move'), 'the slide to move is shown');
  await page.raw.evaluate(() => document.querySelector('[data-testid="q-review"]')?.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(500);
  await shot('2-review');
  check(blocked === 0, 'nothing tried to broadcast');
} catch (error) {
  failed++;
  console.log('FAILED:', error.message);
  await shot('failed').catch(() => {});
} finally {
  await close();
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);
