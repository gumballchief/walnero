// The Monero chart on a phone-size screen: the now-dot sits on the end of the line in every range, and a tap leaves no line
// or old price behind. Pass a built web folder to test another build (default .output/phone-web).
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
import { webkit } from '@playwright/test';
const ROOT = process.argv[2] ?? path.resolve(import.meta.dirname, '..', '.output/phone-web');
const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const server = http.createServer((req, res) => {
  let f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }[path.extname(f)] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type }); fs.createReadStream(f).pipe(res);
}).listen(4597);
let fails = 0; const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) fails++; };
const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true });
const page = await ctx.newPage();
await page.goto('http://localhost:4597/index.html');
await page.getByTestId('create').click();
await page.getByTestId('password').fill('chart-pass-1'); await page.getByTestId('password-next').click();
await page.getByTestId('password2').fill('chart-pass-1'); await page.getByTestId('password-go').click();
await page.getByTestId('seed').waitFor({ timeout: 120000 }); await page.getByTestId('seed-done').click();
await page.getByTestId('token-xmr').waitFor({ timeout: 120000 }); await page.getByTestId('token-xmr').click();
await page.getByTestId('token-chart').waitFor({ timeout: 30000 });
await page.waitForTimeout(2500);
// Where the white line ends on the chart's own canvas, against where the dot is drawn.
const gap = () => page.evaluate(() => {
  const dot = document.querySelector('.tk-chart .nowd'); const d = dot.getBoundingClientRect();
  let end = null;
  for (const c of document.querySelectorAll('[data-testid=token-chart] canvas')) {
    const r = c.getBoundingClientRect(); if (!r.width) continue;
    let px; try { px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; } catch { continue; }
    const sx = c.width / r.width;
    for (let x = c.width - 1; x >= 0 && !end; x--) for (let y = 0; y < c.height; y++) { const i = (y * c.width + x) * 4; if (px[i] > 240 && px[i + 1] > 240 && px[i + 2] > 240 && px[i + 3] > 240) { end = { x: r.left + x / sx, y: r.top + y / sx }; break; } }
  }
  return end && { dx: Math.round((d.left + d.width / 2) - end.x), dy: Math.round((d.top + d.height / 2) - end.y), shown: getComputedStyle(dot).opacity };
});
for (const r of ['1D', '1W', '1M', 'ALL']) {
  await page.getByTestId(`range-${r}`).click();
  for (let i = 0; i < 20 && (await page.locator('.tk-chart-wrap.loading').count()); i++) await page.waitForTimeout(500);
  await page.waitForTimeout(800);
  const g = await gap();
  check(g && g.shown === '1' && Math.abs(g.dx) <= 6 && Math.abs(g.dy) <= 8, `${r}: the now-dot sits on the end of the line (${JSON.stringify(g)})`);
  const inside = await page.evaluate(() => [...document.querySelectorAll('.tk-chart .hl')].every((el) => { const b = el.getBoundingClientRect(); return getComputedStyle(el).opacity === '0' || (b.left >= 0 && b.right <= innerWidth); }));
  check(inside, `${r}: the High and Low tags stay on the screen`);
}
await page.getByTestId('range-1D').click(); await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(SHOTS, 'chart-1-before.png') });
const box = await page.getByTestId('token-chart').boundingBox();
const at = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.5 };
// Mouse hover still reads a moment's price (the desktop and the scrub both use it).
await page.mouse.move(at.x, at.y); await page.waitForTimeout(400);
const during = (await page.getByTestId('token-change').innerText()).replace(/\s+/g, ' ');
check(/[A-Z][a-z]{2} \d/.test(during), `pointing at the chart shows that moment (${during})`);
await page.mouse.move(at.x, box.y - 120); await page.waitForTimeout(400);
await page.touchscreen.tap(at.x, at.y); await page.waitForTimeout(600);
const tapped = (await page.getByTestId('token-change').innerText()).replace(/\s+/g, ' ');
check(/Past day/.test(tapped), `a quick tap leaves no line or old price behind (${tapped})`);
await page.getByTestId('range-1W').click(); await page.waitForTimeout(1500);
check(/Past week/.test((await page.getByTestId('token-change').innerText())), 'a new range starts on now');
await page.screenshot({ path: path.join(SHOTS, 'chart-4-week.png') });
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
await browser.close(); server.close();
