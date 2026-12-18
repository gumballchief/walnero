// Duress password: a second password opens a decoy wallet, and while it's open nothing leads to the real wallets. The real
// wallet's words, saved names and storage come through untouched, and all three kinds of password take the same time.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, SHOTS } from './harness';

const PASSWORD = 'test-network-password';
const DURESS = 'duress-password-one';
const DURESS2 = 'duress-password-two';
const call = (page: Page, method: string, params?: unknown) => page.evaluate(([m, p]) => (window as any).walnero.call(m, p), [method, params] as const);
const fails = (page: Page, method: string, params?: unknown) => call(page, method, params).then(() => 'no error', (e: Error) => e.message);
const shot = (page: Page, name: string) => { fs.mkdirSync(SHOTS, { recursive: true }); return page.screenshot({ path: path.join(SHOTS, name) }); };
const STORE = (page: Page) => page.evaluate(async () => {
  const db: IDBDatabase = await new Promise((res, rej) => { const r = indexedDB.open('walnero'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const store = db.transaction('kv').objectStore('kv');
  const keys: string[] = await new Promise((res) => { const r = store.getAllKeys(); r.onsuccess = () => res(r.result as string[]); });
  const wallets = await new Promise((res) => { const r = store.get('wallets'); r.onsuccess = () => res(r.result ?? null); });
  const values: any[] = await new Promise((res) => { const r = store.getAll(); r.onsuccess = () => res(r.result); });
  const text = (v: any): string => (v instanceof Uint8Array ? new TextDecoder('latin1').decode(v) : v && typeof v === 'object' ? Object.values(v).map(text).join(' ') : String(v));
  return { keys: keys.filter((_, i) => values[i] != null), wallets: JSON.stringify(wallets), text: values.map(text).join(' ') };
});
const timed = async (page: Page, password: string) => { const t = Date.now(); const r = await call(page, 'unlock', { password }).then((x) => x, (e: Error) => e.message); const ms = Date.now() - t; await call(page, 'lock').catch(() => {}); return { r, ms }; };

test('duress password opens only the decoy wallet', async ({ popup }) => {
  test.setTimeout(420_000);
  await popup.waitForFunction(() => (window as any).walnero);

  // A real wallet, with a saved name.
  const { seed: realWords } = await call(popup, 'create', { password: PASSWORD });
  const realAddress = (await call(popup, 'primaryAddress')).address;
  await call(popup, 'saveName', { name: 'kestrel', address: realAddress });
  expect(await call(popup, 'duress')).toEqual({ available: true, on: false, address: '' });

  // Setting it up: the real password first, and the duress one has to differ.
  expect(await fails(popup, 'setDuress', { password: 'wrong-password', duress: DURESS })).toBe('Wrong password');
  expect(await fails(popup, 'setDuress', { password: PASSWORD, duress: PASSWORD })).toContain('different from your real one');
  expect(await fails(popup, 'setDuress', { password: PASSWORD, duress: 'short' })).toContain('8 characters');

  // Through the screens: Settings, Security & Privacy, Duress password.
  await popup.reload();
  await expect(popup.getByTestId('balance')).toBeVisible({ timeout: 60_000 });
  await popup.getByTestId('tab-settings').click();
  await popup.getByTestId('set-security').click();
  await expect(popup.getByTestId('set-duress')).toBeVisible();
  await popup.getByTestId('set-duress').click();
  await popup.waitForTimeout(400);
  await shot(popup, '14-duress-setup.png');
  await popup.getByTestId('duress-password').fill(PASSWORD);
  await popup.getByTestId('duress-new').fill(DURESS);
  await popup.getByTestId('duress-again').fill(DURESS);
  await popup.getByTestId('duress-go').click();
  const grid = popup.getByTestId('duress-words');
  await expect(grid).toBeVisible({ timeout: 90_000 });
  await popup.waitForTimeout(400);
  await shot(popup, '14-duress-words.png');
  const decoyWords = (await grid.locator('div').allInnerTexts()).map((w) => w.replace(/^\d+\s*/, '').trim()).join(' ');
  expect(decoyWords.split(' ')).toHaveLength(12);
  expect(decoyWords).not.toBe(realWords);
  const decoyAddress = (await popup.getByTestId('duress-new-address').innerText()).trim();
  expect(decoyAddress).not.toBe(realAddress);
  await popup.getByTestId('duress-words-done').click();
  await expect(popup.getByTestId('duress-address')).toHaveText(decoyAddress);
  await shot(popup, '14-duress-on.png');
  expect(await fails(popup, 'setDuress', { password: PASSWORD, duress: DURESS2 })).toContain('already set');

  const before = await STORE(popup);
  expect(before.text).not.toContain(decoyWords);
  expect(before.text).not.toContain(DURESS);

  // Locked, the duress password typed on the lock screen opens the decoy.
  await call(popup, 'lock');
  await popup.reload();
  await popup.getByTestId('unlock-password').fill(DURESS);
  await popup.getByTestId('unlock-go').click();
  await expect(popup.getByTestId('balance')).toBeVisible({ timeout: 90_000 });
  await popup.waitForTimeout(600);
  await shot(popup, '14-decoy-home.png');

  // Inside the decoy: only the decoy, everywhere.
  expect((await call(popup, 'primaryAddress')).address).toBe(decoyAddress);
  const list = await call(popup, 'wallets');
  expect(list.list.map((w: any) => w.address)).toEqual([decoyAddress]);
  expect(list.canAdd).toBe(false);
  expect(JSON.stringify(list)).not.toContain(realAddress);
  expect(await call(popup, 'duress')).toEqual({ available: false });
  expect((await call(popup, 'revealSeed', { password: DURESS })).seed).toBe(decoyWords);
  expect(await fails(popup, 'revealSeed', { password: PASSWORD })).toBe('Wrong password');
  expect(await fails(popup, 'revealSeed', { password: DURESS, id: 'main' })).toContain('no longer on this device');
  expect((await call(popup, 'walletKeys', { password: DURESS })).address).toBe(decoyAddress);
  expect(await fails(popup, 'walletKeys', { password: DURESS, id: 'main' })).toContain('no longer on this device');
  expect(await fails(popup, 'switchWallet', { id: 'main' })).toContain('no longer on this device');
  expect(await fails(popup, 'addWallet', { mode: 'create' })).toContain("Couldn't add a wallet");
  expect(await fails(popup, 'removeWallet', { id: 'decoy', password: DURESS })).toContain('only wallet');
  expect(await call(popup, 'checkPassword', { password: DURESS })).toEqual({ ok: true });
  expect(await fails(popup, 'checkPassword', { password: PASSWORD })).toBe('Wrong password');
  expect(await call(popup, 'names')).toEqual([]);
  expect((await call(popup, 'notes')).list).toEqual([]);
  await call(popup, 'saveName', { name: 'robber', address: decoyAddress });
  expect((await call(popup, 'names')).map((n: any) => n.name)).toEqual(['robber']);
  await call(popup, 'renameWallet', { id: 'decoy', label: 'Savings' });
  expect((await call(popup, 'wallets')).list[0].label).toBe('Savings');

  // The screens show no way out: no duress row, no Add a wallet.
  await popup.getByTestId('tab-settings').click();
  await popup.getByTestId('set-security').click();
  await expect(popup.getByTestId('set-password')).toBeVisible();
  await expect(popup.getByTestId('set-duress')).toHaveCount(0);
  await shot(popup, '14-decoy-security.png');

  // Changing "the password" inside the decoy changes only the duress password.
  await call(popup, 'changePassword', { current: DURESS, next: DURESS2 });
  await call(popup, 'lock');
  expect(await fails(popup, 'unlock', { password: DURESS })).toBe('Wrong password');
  expect((await call(popup, 'unlock', { password: DURESS2 })).bio).toBe(false);
  expect((await call(popup, 'primaryAddress')).address).toBe(decoyAddress);
  await call(popup, 'lock');

  // The real wallet is exactly as it was.
  const after = await STORE(popup);
  expect(after.wallets).toBe(before.wallets);
  expect(after.keys.filter((k) => !k.startsWith('w:decoy:') && k !== 'duress' && k !== 'prefs' && k !== 'notes').sort()).toEqual(before.keys.filter((k) => !k.startsWith('w:decoy:') && k !== 'duress' && k !== 'prefs' && k !== 'notes').sort());
  const real = await call(popup, 'unlock', { password: PASSWORD });
  expect(real.bio).toBeUndefined();
  expect((await call(popup, 'primaryAddress')).address).toBe(realAddress);
  expect((await call(popup, 'wallets')).list.map((w: any) => w.address)).toEqual([realAddress]);
  expect((await call(popup, 'names')).map((n: any) => n.name)).toEqual(['kestrel']);
  expect((await call(popup, 'revealSeed', { password: PASSWORD })).seed).toBe(realWords);
  expect(await fails(popup, 'revealSeed', { password: DURESS2 })).toBe('Wrong password');
  expect(await call(popup, 'duress')).toEqual({ available: true, on: true, address: decoyAddress });
  expect(await fails(popup, 'changePassword', { current: PASSWORD, next: DURESS2 })).toContain('duress password');
  await call(popup, 'lock');

  // The same wait for the real password, the duress one and a wrong one.
  const runs: Record<string, number[]> = { real: [], duress: [], wrong: [] };
  for (let i = 0; i < 3; i++) {
    runs.real.push((await timed(popup, PASSWORD)).ms);
    runs.duress.push((await timed(popup, DURESS2)).ms);
    runs.wrong.push((await timed(popup, 'not-a-password')).ms);
  }
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[1]!;
  console.log('unlock ms (real / duress / wrong):', runs.real.join(','), '/', runs.duress.join(','), '/', runs.wrong.join(','));
  const m = { real: median(runs.real), duress: median(runs.duress), wrong: median(runs.wrong) };
  expect(Math.abs(m.duress - m.real) / m.real).toBeLessThan(0.35);
  expect(Math.abs(m.wrong - m.real) / m.real).toBeLessThan(0.35);

  // Turning it off deletes the decoy from the device, and its password stops working.
  await call(popup, 'unlock', { password: PASSWORD });
  expect(await fails(popup, 'removeDuress', { password: DURESS2 })).toBe('Wrong password');
  await call(popup, 'removeDuress', { password: PASSWORD });
  expect(await call(popup, 'duress')).toEqual({ available: true, on: false, address: '' });
  await call(popup, 'lock');
  expect(await fails(popup, 'unlock', { password: DURESS2 })).toBe('Wrong password');
  const gone = await STORE(popup);
  expect(gone.keys.filter((k) => k === 'duress' || k.startsWith('w:decoy:'))).toEqual([]);
  expect(await call(popup, 'unlock', { password: PASSWORD })).toEqual({ ok: true });
});
