// Phone-size checks for two things: no screen can be dragged sideways, and swiping in from the left edge goes back with the
// screen following the finger. The finger is played as touch events the app listens to (the real iPhone touch is checked
// by the simulator test in ios/WalneroUITests). Pass a built web folder to test another build (default .output/phone-web).
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import { webkit } from '@playwright/test';
const ROOT = process.argv[2] ?? path.resolve(import.meta.dirname, '..', '.output/phone-web');
const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const server = http.createServer((req, res) => {
  let f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }[path.extname(f)] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type }); fs.createReadStream(f).pipe(res);
}).listen(4599);
let fails = 0; const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) fails++; };
const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true });
const page = await ctx.newPage();
const W = 393;

// One finger: touchstart lands on whatever is under it, then moves and lets go.
const touch = (type, x, y) => page.evaluate(({ type, x, y }) => {
  if (type === 'touchstart') window.__finger = document.elementFromPoint(x, y);
  const target = window.__finger;
  const t = { identifier: 7, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y, target, force: 1, radiusX: 1, radiusY: 1 };
  const ev = new Event(type, { bubbles: true, cancelable: true, composed: true });
  const down = type === 'touchstart' || type === 'touchmove';
  Object.defineProperty(ev, 'touches', { value: down ? [t] : [] });
  Object.defineProperty(ev, 'targetTouches', { value: down ? [t] : [] });
  Object.defineProperty(ev, 'changedTouches', { value: [t] });
  target.dispatchEvent(ev);
  return ev.defaultPrevented;
}, { type, x, y });
const move = async (x0, y0, x1, y1, steps = 10, gap = 25) => {
  await touch('touchstart', x0, y0);
  for (let i = 1; i <= steps; i++) { await page.waitForTimeout(gap); await touch('touchmove', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps); }
};
const lift = (x, y) => touch('touchend', x, y);
const front = () => page.evaluate(() => { const s = [...document.querySelectorAll('.screen')].pop(); return { transform: s?.style.transform ?? '', left: Math.round(s?.getBoundingClientRect().left ?? -1), screens: document.querySelectorAll('.screen').length, back: Math.round(document.querySelector('.screen [data-testid="back"]')?.getBoundingClientRect().left ?? -1) }; });
const pulled = (t) => Number(/translate3d\((-?[\d.]+)px/.exec(t)?.[1] ?? 0);
const sideways = async (where) => {
  const box = (await page.locator('.scroll').count()) ? await page.locator('.scroll').first().boundingBox() : { x: 0, y: 0, width: W };
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.wheel(300, 0); await page.waitForTimeout(400);
  const moved = await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => e.scrollLeft > 0).map((e) => `${e.className} ${e.scrollLeft}`).concat(scrollX ? [`window ${scrollX}`] : []));
  const scrollable = await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)).map((e) => e.className));
  check(!moved.length && !scrollable.length, `${where}: the page can't be dragged sideways (${JSON.stringify({ moved, scrollable })})`);
};

await page.goto('http://localhost:4599/index.html');
await page.getByTestId('create').click();
await page.getByTestId('password').fill('swipe-pass-1'); await page.getByTestId('password-next').click();
await page.getByTestId('password2').fill('swipe-pass-1'); await page.getByTestId('password-go').click();
await page.getByTestId('seed').waitFor({ timeout: 120000 }); await page.getByTestId('seed-done').click();
await page.getByTestId('token-xmr').waitFor({ timeout: 120000 });
await page.waitForTimeout(1500);

// Home has no Back arrow, so an edge swipe does nothing there.
await move(6, 400, 300, 400); await lift(300, 400); await page.waitForTimeout(500);
check((await front()).transform === '' && (await page.getByTestId('token-xmr').isVisible()), 'Home: an edge swipe does nothing (there is nowhere to go back to)');

await page.getByTestId('token-xmr').click();
await page.getByTestId('token-chart').waitFor({ timeout: 30000 }); await page.waitForTimeout(2500);
await sideways('Monero');

// A sideways drag that starts away from the edge doesn't move the screen.
await move(150, 450, 360, 450); await lift(360, 450); await page.waitForTimeout(400);
check((await front()).transform === '' && (await page.getByTestId('token-chart').isVisible()), 'a drag that starts mid-screen leaves the screen where it is');
// Up and down from the edge stays a scroll.
await move(6, 600, 10, 300); await lift(10, 300); await page.waitForTimeout(400);
check((await front()).transform === '' && (await page.getByTestId('token-chart').isVisible()), 'an up-and-down drag at the edge stays a scroll');

// Pull a little, slowly, and let go: the screen follows, then slides back into place.
await move(6, 330, 100, 330, 8, 70);
const little = await front();
check(Math.abs(pulled(little.transform) - 94) <= 2, `the screen follows the finger (${little.transform})`);
await lift(100, 330); await page.waitForTimeout(500);
check((await front()).transform === '' && (await page.getByTestId('token-chart').isVisible()), 'letting go early slides it back and stays on Monero');

// Pull past the middle (over the chart): the screen follows, and letting go goes back to Home.
await move(6, 330, 210, 330, 10, 30);
const half = await front();
check(Math.abs(pulled(half.transform) - 204) <= 2, `halfway across, the screen is halfway across too (${JSON.stringify(half)})`);
await page.screenshot({ path: path.join(SHOTS, 'swipe-1-halfway.png') });
await move(210, 330, 330, 330, 4, 30); await lift(330, 330);
await page.waitForTimeout(800);
check(await page.getByTestId('token-xmr').isVisible(), 'letting go past the middle goes back to Home');
const home = await front();
check(home.transform === '' && home.left === 0, `Home sits where it should after the swipe (${JSON.stringify(home)})`);
await page.screenshot({ path: path.join(SHOTS, 'swipe-2-home.png') });

// A quick flick goes back too, even a short one.
await page.getByTestId('token-xmr').click(); await page.getByTestId('token-chart').waitFor({ timeout: 30000 }); await page.waitForTimeout(1500);
await move(6, 500, 130, 500, 4, 15); await lift(130, 500); await page.waitForTimeout(800);
check(await page.getByTestId('token-xmr').isVisible(), 'a quick flick from the edge goes back');

// Bitcoin's page: same two things.
const btc = page.getByTestId('token-btc');
await btc.waitFor({ timeout: 30000 }).catch(() => {});
if (await btc.count()) {
  await btc.click(); await page.getByTestId('token-chart').waitFor({ timeout: 30000 }); await page.waitForTimeout(2500);
  await sideways('Bitcoin');
  await move(6, 400, 320, 400); await lift(320, 400); await page.waitForTimeout(800);
  check(await page.getByTestId('token-xmr').isVisible(), 'Bitcoin: an edge swipe goes back to Home');
} else console.log('(no Bitcoin row on this wallet, skipped)');

// Settings pages reuse the same screen, so the swipe must leave nothing behind on the page it lands on.
await page.getByTestId('tab-settings').click(); await page.getByTestId('set-security').waitFor(); await page.waitForTimeout(800);
await page.getByTestId('set-security').click(); await page.getByTestId('back').waitFor(); await page.waitForTimeout(800);
await sideways('Security & Privacy');
await move(6, 400, 320, 400); await lift(320, 400); await page.waitForTimeout(800);
const settings = await front();
check(await page.getByTestId('set-security').isVisible() && settings.transform === '' && settings.left === 0, `Settings: an edge swipe goes back to the Settings list (${JSON.stringify(settings)})`);
await page.screenshot({ path: path.join(SHOTS, 'swipe-3-settings.png') });

console.log(fails ? `${fails} FAILED` : 'ALL PASS');
await browser.close(); server.close();
process.exit(fails ? 1 : 0);
