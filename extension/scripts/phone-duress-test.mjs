// Duress password on the iPhone build, in WebKit at iPhone size, with brand-new empty real-Monero wallets (nothing is sent).
// Face ID is played by a stand-in for the iOS side (ios/Walnero/Secure.swift) that keeps the saved password in localStorage.
// Checks: setting it up in Settings; the duress password typed on the lock screen opens only the decoy (wallets, words, keys,
// saved names, notifications) and turns Face ID off; nothing in the decoy reaches the real wallets or changes their storage;
// changing the password inside the decoy changes only the duress one; the real password still opens everything as before;
// the three kinds of password take the same time; turning it off deletes the decoy.
// Build first: npx vite build --config vite.app.config.ts --mode test --outDir <abs>/.output/phone-web-duress
// Run with: node scripts/phone-duress-test.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { webkit } from '@playwright/test';

const ROOT = path.resolve(import.meta.dirname, '../.output/phone-web-duress');
const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; res.end(); return; }
  res.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
}).listen(4598);

const PASSWORD = 'real-password-1';
const DURESS = 'duress-password-one';
const DURESS2 = 'duress-password-two';
const checks = [];
const check = (ok, what) => { checks.push(`${ok ? 'PASS' : 'FAIL'} ${what}`); console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); };

// The iOS Face ID side, as far as the page can tell: status, enable, unlock, disable. "away" makes the face scan fail.
const FACE = `
  const read = () => JSON.parse(localStorage.getItem('__bio') || '{"enabled":false,"password":"","away":false,"calls":[]}');
  const write = (s) => localStorage.setItem('__bio', JSON.stringify(s));
  window.webkit = { messageHandlers: { secure: { postMessage: async (b) => {
    const s = read(); s.calls.push(b.op); write(s);
    if (b.op === 'status') return { available: true, kind: 'Face ID', enabled: s.enabled, asked: true };
    if (b.op === 'enable') { s.enabled = true; s.password = b.password; write(s); return { ok: true }; }
    if (b.op === 'unlock') return s.enabled && !s.away ? { password: s.password } : { error: 'cancel' };
    if (b.op === 'disable') { s.enabled = false; s.password = ''; write(s); return null; }
    return null;
  } } } };
  window.__walneroNet = 'mainnet';
`;

const browser = await webkit.launch();
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
await ctx.addInitScript(FACE);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `duress-${n}.png`) });
const call = (method, params) => page.evaluate(([m, p]) => window.walnero.call(m, p), [method, params]);
const fails = (method, params) => call(method, params).then(() => 'no error', (e) => String(e.message ?? e).replace(/^page\.evaluate: Error: /, ''));
const bioNow = () => page.evaluate(() => JSON.parse(localStorage.getItem('__bio') || '{}'));
const setBio = (patch) => page.evaluate((p) => { const s = JSON.parse(localStorage.getItem('__bio') || '{"calls":[]}'); localStorage.setItem('__bio', JSON.stringify({ ...s, ...p })); }, patch);
const store = () => page.evaluate(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('walnero'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const os = db.transaction(db.objectStoreNames[0]).objectStore(db.objectStoreNames[0]);
  const keys = await new Promise((res) => { const r = os.getAllKeys(); r.onsuccess = () => res(r.result); });
  const values = await new Promise((res) => { const r = os.getAll(); r.onsuccess = () => res(r.result); });
  const text = (v) => (v instanceof Uint8Array ? new TextDecoder('latin1').decode(v) : v && typeof v === 'object' ? Object.values(v).map(text).join(' ') : String(v));
  const live = keys.filter((_, i) => values[i] != null);
  return { keys: live.map(String), wallets: JSON.stringify(values[keys.indexOf('wallets')] ?? null), text: values.map(text).join(' ') };
});
const visible = (id) => page.getByTestId(id).isVisible().catch(() => false);
const words = async (id) => (await page.getByTestId(id).locator('div').allInnerTexts()).map((w) => w.replace(/^\d+\s*/, '').trim()).join(' ');

try {
  await page.goto('http://localhost:4598/index.html');
  await page.waitForFunction(() => window.walnero);

  // A real wallet, with a saved name and Face ID on.
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill(PASSWORD);
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  const realWords = await words('seed');
  await page.getByTestId('seed-done').click();
  await page.getByTestId('balance').waitFor({ timeout: 60000 });
  const realAddress = (await call('primaryAddress')).address;
  await call('saveName', { name: 'kestrel', address: realAddress });
  await setBio({ enabled: true, password: PASSWORD });
  check(realWords.split(' ').length === 12 && realAddress.length === 95, 'real wallet made');

  // Setting it up: refused without the real password, or with the real password as the duress one.
  const wrongSetup = await fails('setDuress', { password: 'wrong-password', duress: DURESS });
  check(wrongSetup === 'Wrong password', `set-up refuses a wrong real password (${wrongSetup})`);
  check((await fails('setDuress', { password: PASSWORD, duress: PASSWORD })).includes('different from your real one'), 'set-up refuses the real password as the duress one');

  // Through the screens.
  await page.reload();
  await page.getByTestId('balance').waitFor({ timeout: 60000 });
  await page.getByTestId('tab-settings').click();
  await page.getByTestId('set-security').click();
  await page.getByTestId('set-duress').waitFor();
  await page.waitForTimeout(300);
  await shot('1-security');
  await page.getByTestId('set-duress').click();
  await page.getByTestId('duress-go').waitFor();
  await page.waitForTimeout(300);
  await shot('2-setup');
  await page.getByTestId('duress-password').fill(PASSWORD);
  await page.getByTestId('duress-new').fill(DURESS);
  await page.getByTestId('duress-again').fill(DURESS + 'x');
  await page.getByTestId('duress-go').click();
  check((await page.getByTestId('duress-error').innerText()).includes("don't match"), 'mismatched duress passwords are caught');
  await page.getByTestId('duress-again').fill(DURESS);
  await page.getByTestId('duress-go').click();
  await page.getByTestId('duress-words').waitFor({ timeout: 120000 });
  await page.waitForTimeout(400);
  await shot('3-words');
  const decoyWords = await words('duress-words');
  const decoyAddress = (await page.getByTestId('duress-new-address').innerText()).trim();
  check(decoyWords.split(' ').length === 12 && decoyWords !== realWords, 'decoy has its own 12 words');
  check(decoyAddress.length === 95 && decoyAddress !== realAddress, 'decoy has its own address');
  await page.getByTestId('duress-words-done').click();
  await page.getByTestId('duress-address').waitFor();
  check((await page.getByTestId('duress-address').innerText()).trim() === decoyAddress, 'Settings shows it on, with the decoy address');
  await page.waitForTimeout(300);
  await shot('4-on');
  const before = await store();
  check(!before.text.includes(decoyWords) && !before.text.includes(DURESS) && !before.text.includes(realWords), 'no words or passwords readable on disk');

  // Forced to unlock: the face scan is skipped and the duress password typed instead.
  await call('lock');
  await setBio({ away: true });
  await page.reload();
  await page.getByTestId('unlock-password').or(page.getByTestId('use-password')).first().waitFor({ timeout: 30000 });
  if (await visible('use-password')) await page.getByTestId('use-password').click();
  check(await visible('use-faceid'), 'lock screen offered Face ID before (it was on)');
  await page.getByTestId('unlock-password').fill(DURESS);
  await page.getByTestId('unlock-go').click();
  await page.getByTestId('balance').waitFor({ timeout: 90000 });
  await page.waitForTimeout(800);
  await shot('5-decoy-home');
  const bio = await bioNow();
  check(bio.enabled === false && bio.password === '' && bio.calls.includes('disable'), 'the duress password turned Face ID off');

  // Inside the decoy, only the decoy.
  check((await call('primaryAddress')).address === decoyAddress, 'receive address is the decoy');
  const list = await call('wallets');
  check(list.list.length === 1 && list.list[0].address === decoyAddress && list.canAdd === false && !JSON.stringify(list).includes(realAddress), 'wallet list holds only the decoy');
  check(JSON.stringify(await call('duress')) === '{"available":false}', 'duress setting not offered in the decoy');
  check((await call('revealSeed', { password: DURESS })).seed === decoyWords, 'recovery words show the decoy words');
  check((await fails('revealSeed', { password: PASSWORD })) === 'Wrong password', 'the real password opens nothing in the decoy');
  check((await fails('revealSeed', { password: DURESS, id: 'main' })).includes('no longer on this device'), 'the real wallet words can not be asked for by id');
  check((await call('walletKeys', { password: DURESS })).address === decoyAddress, 'private keys are the decoy keys');
  check((await fails('walletKeys', { password: DURESS, id: 'main' })).includes('no longer on this device'), 'real keys can not be asked for by id');
  check((await fails('switchWallet', { id: 'main' })).includes('no longer on this device'), 'can not switch to the real wallet');
  check((await fails('addWallet', { mode: 'create' })).includes("Couldn't add a wallet"), 'can not add wallets in the decoy');
  check((await fails('removeWallet', { id: 'decoy', password: DURESS })).includes('only wallet'), 'the decoy can not be removed from inside');
  check(JSON.stringify(await call('names')) === '[]', 'saved names are empty (the real ones stay hidden)');
  check((await call('notes')).list.length === 0, 'notifications are empty');
  await call('saveName', { name: 'robber', address: decoyAddress });
  await call('renameWallet', { id: 'decoy', label: 'Savings' });
  check((await call('wallets')).list[0].label === 'Savings', 'the decoy can be renamed');

  // The screens: no duress row, Face ID shows off, no Add a wallet.
  await page.getByTestId('tab-settings').click();
  await page.getByTestId('set-security').click();
  await page.getByTestId('set-password').waitFor();
  await page.waitForTimeout(300);
  check(!(await visible('set-duress')), 'Security shows no duress row in the decoy');
  await shot('6-decoy-security');
  await page.getByTestId('tab-settings').click();
  await page.waitForTimeout(300);
  await shot('7-decoy-settings');

  // "Change password" inside the decoy changes only the duress password.
  await call('changePassword', { current: DURESS, next: DURESS2 });
  await call('lock');
  check((await fails('unlock', { password: DURESS })) === 'Wrong password', 'old duress password stops working');
  const again = await call('unlock', { password: DURESS2 });
  check(again.bio === false && (await call('primaryAddress')).address === decoyAddress, 'new duress password opens the decoy');
  await call('lock');

  // Back with the real password: everything as it was.
  const after = await store();
  const realKeys = (s) => s.keys.filter((k) => !k.startsWith('w:decoy:') && !['duress', 'prefs', 'notes'].includes(k)).sort().join(',');
  check(after.wallets === before.wallets, 'real wallet list untouched by the decoy');
  const diff = [...new Set([...realKeys(after).split(','), ...realKeys(before).split(',')])].filter((k) => realKeys(after).split(',').includes(k) !== realKeys(before).split(',').includes(k));
  check(diff.length === 0, `no real-wallet storage added or removed by the decoy ${diff.join(' ')}`);
  await page.reload();
  await page.getByTestId('unlock-password').waitFor({ timeout: 30000 });
  check(!(await visible('use-password')) && !(await visible('use-faceid')), 'after duress, the lock screen asks for a password only');
  await shot('8-locked-after');
  await page.getByTestId('unlock-password').fill(PASSWORD);
  await page.getByTestId('unlock-go').click();
  await page.getByTestId('balance').waitFor({ timeout: 90000 });
  check((await call('primaryAddress')).address === realAddress, 'real password opens the real wallet');
  check((await call('wallets')).list.map((w) => w.address).join() === realAddress, 'real wallet list is back');
  check((await call('names')).map((n) => n.name).join() === 'kestrel', 'real saved names intact, decoy name not in them');
  check((await call('revealSeed', { password: PASSWORD })).seed === realWords, 'real words intact');
  check((await fails('revealSeed', { password: DURESS2 })) === 'Wrong password', 'duress password opens nothing in the real wallet');
  check(JSON.stringify(await call('duress')) === JSON.stringify({ available: true, on: true, address: decoyAddress }), 'Settings shows it on again in the real wallet');
  check((await fails('changePassword', { current: PASSWORD, next: DURESS2 })).includes('duress password'), 'real password can not be changed to the duress one');

  // Several real wallets work as before with a duress password set, and none of them shows in the decoy.
  const second = await call('addWallet', { mode: 'create', label: 'Second' });
  const two = await call('wallets');
  check(two.list.length === 2 && two.active === second.id && two.canAdd === true, 'a second real wallet can be added and opens');
  const secondAddress = (await call('primaryAddress')).address;
  await call('switchWallet', { id: 'main' });
  check((await call('primaryAddress')).address === realAddress, 'switching back to the first wallet works');
  check((await call('walletKeys', { id: second.id, password: PASSWORD })).address === secondAddress, 'keys of the second wallet show with the real password');
  await call('renameWallet', { id: second.id, label: 'Spending' });
  check((await call('wallets')).list.find((w) => w.id === second.id)?.label === 'Spending', 'renaming a real wallet works');
  await call('lock');
  await call('unlock', { password: DURESS2 });
  const seen = JSON.stringify(await call('wallets'));
  check(!seen.includes(secondAddress) && !seen.includes(realAddress) && !seen.includes('Spending'), 'the decoy shows neither real wallet');
  await call('lock');
  await call('unlock', { password: PASSWORD });
  check((await fails('removeWallet', { id: second.id, password: DURESS2 })) === 'Wrong password', 'the duress password can not remove a real wallet');
  await call('removeWallet', { id: second.id, password: PASSWORD });
  check((await call('wallets')).list.length === 1 && (await call('primaryAddress')).address === realAddress, 'removing the second wallet works');
  await call('lock');
  await page.reload();
  await page.getByTestId('unlock-password').waitFor({ timeout: 30000 });
  await page.getByTestId('unlock-password').fill(PASSWORD);
  await page.getByTestId('unlock-go').click();
  await page.getByTestId('balance').waitFor({ timeout: 90000 });
  // Locked from Settings without leaving the app, then the duress password: the decoy opens cleanly in the same page.
  await page.getByTestId('tab-settings').click();
  await page.getByTestId('lock').click();
  await page.getByTestId('unlock-password').waitFor({ timeout: 30000 });
  await page.getByTestId('unlock-password').fill(DURESS2);
  await page.getByTestId('unlock-go').click();
  await page.getByTestId('balance').waitFor({ timeout: 90000 });
  await page.waitForTimeout(1500);
  const btc = await page.evaluate(() => [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')).filter((id) => /asset|coin/.test(id)).length);
  check((await call('primaryAddress')).address === decoyAddress && errors.filter((e) => !/access control|Load failed|NetworkError/i.test(e)).length === 0, `in-app lock then duress opens the decoy cleanly (${btc} coin rows)`);
  await shot('9-decoy-after-inapp-lock');
  await call('lock');

  // Same wait for real, duress and wrong.
  const runs = { real: [], duress: [], wrong: [] };
  for (let i = 0; i < 5; i++) {
    for (const [k, p] of [['real', PASSWORD], ['duress', DURESS2], ['wrong', 'not-a-password']]) {
      const t = Date.now(); await call('unlock', { password: p }).catch(() => {}); runs[k].push(Date.now() - t); await call('lock').catch(() => {});
    }
  }
  const med = (a) => [...a].sort((x, y) => x - y)[2];
  console.log('unlock ms real', runs.real.join(','), '| duress', runs.duress.join(','), '| wrong', runs.wrong.join(','));
  const m = { real: med(runs.real), duress: med(runs.duress), wrong: med(runs.wrong) };
  check(Math.abs(m.duress - m.real) / m.real < 0.35 && Math.abs(m.wrong - m.real) / m.real < 0.35, `unlock takes the same time (median real ${m.real} ms, duress ${m.duress} ms, wrong ${m.wrong} ms)`);

  // Turning it off.
  await call('unlock', { password: PASSWORD });
  check((await fails('removeDuress', { password: DURESS2 })) === 'Wrong password', 'turning it off needs the real password');
  await call('removeDuress', { password: PASSWORD });
  check(JSON.stringify(await call('duress')) === JSON.stringify({ available: true, on: false, address: '' }), 'Settings shows it off');
  await call('lock');
  check((await fails('unlock', { password: DURESS2 })) === 'Wrong password', 'duress password stops working once off');
  const gone = await store();
  check(gone.keys.filter((k) => k === 'duress' || k.startsWith('w:decoy:')).length === 0, 'decoy deleted from the device');
  check(JSON.stringify(await call('unlock', { password: PASSWORD })) === '{"ok":true}', 'real wallet still opens');
} catch (e) {
  check(false, `crashed: ${e.message}`);
  await shot('crash').catch(() => {});
} finally {
  if (errors.length) console.log('page errors:', errors.slice(0, 5).join(' | '));
  const failed = checks.filter((c) => c.startsWith('FAIL')).length;
  console.log(`\n${checks.length - failed} passed, ${failed} failed`);
  await browser.close();
  server.close();
}
