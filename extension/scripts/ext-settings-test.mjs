// The new everyday pieces in the real-network extension build (npm run build:mainnet), with a brand-new wallet (nothing is
// sent): named Monero addresses (make one, see it, rename it), the notification inbox and its switches, prices in euros, and
// the whole app in German. Run: node scripts/ext-settings-test.mjs
import path from 'node:path';
import { openExtension } from './ext-page.mjs';

const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const checks = [];
const check = (ok, what) => { const line = `${ok ? 'PASS' : 'FAIL'} ${what}`; checks.push(line); console.log(line); };
const { page, close } = await openExtension();
const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).trim();
const shot = (n) => page.screenshot({ path: path.join(SHOTS, `ext-settings-${n}.png`) });
const goSettings = async () => { await page.getByTestId('tab-settings').click(); await page.waitForTimeout(500); };

try {
  await page.goto();
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill('settings-pass-1');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill('settings-pass-1');
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  await page.getByTestId('seed-done').click();
  await page.getByTestId('send').waitFor({ timeout: 120000 });
  for (let i = 0; i < 150 && !/Up to date/.test(await text('sync-label')); i++) await page.waitForTimeout(2000);
  check(/Up to date/.test(await text('sync-label')), 'the new wallet synced');

  // Named addresses.
  await page.getByTestId('receive').click();
  await page.getByTestId('open-addresses').click();
  check(await page.getByTestId('addresses-empty').waitFor({ timeout: 20000 }).then(() => true, () => false), 'Named addresses starts with an empty state');
  await page.getByTestId('address-label').fill('Alice');
  await page.getByTestId('address-new').click();
  await page.getByTestId('addresses-list').waitFor({ timeout: 30000 });
  const listed = await text('addresses-list');
  const full = await text('named-address');
  check(listed.includes('Alice') && /^8[1-9A-HJ-NP-Za-km-z]{94}$/.test(full), `a named Monero address is made (${listed.split('\n')[0]}, ${full.slice(0, 8)}...)`);
  await page.raw.type('[data-testid="addresses-list"] input', 'Alice shop');
  await page.getByTestId('named-rename').click();
  await page.waitForTimeout(1500);
  check((await text('addresses-list')).includes('Alice shop'), 'it can be renamed');
  await shot('1-named');
  await page.getByTestId('back').click();
  await page.waitForTimeout(700);
  await page.getByTestId('back').click();
  await page.waitForTimeout(700);

  // The notification inbox and switches.
  await page.getByTestId('open-notes').click();
  check(await page.getByTestId('notes-empty').waitFor({ timeout: 10000 }).then(() => true, () => false), 'the bell opens the inbox (empty state for a new wallet)');
  await page.getByTestId('back').click();
  await goSettings();
  await page.getByTestId('set-notifications').click();
  check(await page.getByTestId('notify-received').waitFor({ timeout: 10000 }).then(() => true, () => false), 'Settings has notification switches');
  await shot('2-notifications');
  await page.getByTestId('back').click();

  // Euros.
  await page.getByTestId('set-currency').click();
  await page.getByTestId('cur-EUR').click();
  await page.waitForTimeout(400);
  await page.getByTestId('tab-home').click();
  let euro = '';
  for (let i = 0; i < 30 && !euro.includes('€'); i++) { euro = await text('token-price-line'); await page.waitForTimeout(1000); }
  check(euro.includes('€'), `prices show in euros (${euro})`);
  await shot('3-euros');

  // German.
  await goSettings();
  await page.getByTestId('set-language').click();
  await page.getByTestId('lang-de').click();
  await page.waitForTimeout(3000);
  await page.getByTestId('send').waitFor({ timeout: 60000 }).catch(() => {});
  const sendWord = await text('send');
  check(sendWord === 'Senden', `the app is in German after choosing Deutsch (Send button: "${sendWord}")`);
  await shot('4-german-home');
  await goSettings();
  await shot('5-german-settings');
} catch (error) {
  console.log('FAILED:', error.message);
  await shot('failed').catch(() => {});
} finally {
  await close();
  console.log(`${checks.filter((c) => c.startsWith('PASS')).length}/${checks.length} passed`);
  process.exit(0);
}
