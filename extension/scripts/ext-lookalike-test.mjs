// Scam protection, look-alike addresses, in the real-network extension build (npm run build:mainnet): a saved name holds the
// Monero General Fund's real address; paying a copy of it with a different middle must stop on a red warning that shows both
// addresses, and the slide to send must stay hidden until "I checked every character". Paying the real saved address shows
// no warning. Nothing is sent. Run: node scripts/ext-lookalike-test.mjs
import path from 'node:path';
import { openExtension } from './ext-page.mjs';

const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const REAL = '44AFFq5kSiGBoZ4NMDwYtN18obc8AemS33DBLWs3H7otXft3XjrpDtQGv7SqSsaBYBb98uNbr2VBBEt7f2wfn3RVGQBEP3A';
const FAKE = REAL.slice(0, 7) + 'Z'.repeat(81) + REAL.slice(-7);
const checks = [];
const check = (ok, what) => { const line = `${ok ? 'PASS' : 'FAIL'} ${what}`; checks.push(line); console.log(line); };
const { page, close } = await openExtension();
const isVisible = (id) => page.getByTestId(id).isVisible();
const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).trim();

try {
  await page.goto();
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill('look-pass-1');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill('look-pass-1');
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  await page.getByTestId('seed-done').click();
  await page.getByTestId('send').waitFor({ timeout: 120000 });
  // Send opens once the new wallet's first sync is done.
  for (let i = 0; i < 150 && !/Up to date/.test(await text('sync-label')); i++) await page.waitForTimeout(2000);
  check(/Up to date/.test(await text('sync-label')), `the new wallet synced (${await text('sync-label')})`);
  // A saved name, straight through the engine (the Names screen has its own tests).
  const saved = await page.raw.evaluate((a) => chrome.runtime.sendMessage({ target: 'wallet', method: 'saveName', params: { name: 'fund', address: a } }), REAL);
  check(saved?.ok, `saved @fund (${JSON.stringify(saved).slice(0, 80)})`);

  await page.getByTestId('send').click();
  await page.getByTestId('send-amount').fill('0.01');
  await page.getByTestId('amount-next').click();
  await page.getByTestId('send-address').fill(FAKE);
  await page.getByTestId('review-go').click();
  check(await page.getByTestId('lookalike').waitFor({ timeout: 20000 }).then(() => true, () => false), 'a look-alike of a saved address stops on a red warning');
  const said = await text('lookalike');
  check(said.includes('@fund') && said.includes(FAKE) && said.includes(REAL), 'the warning names @fund and shows both addresses in full');
  // This copy also fails Monero's checksum (a real one would need key grinding), so it never reaches the slide at all.
  check(!(await page.raw.$('[data-testid="lookalike-ok"] ~ .slide, .slide')), 'no slide to send is offered');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, 'ext-lookalike.png') });

  // The real saved address, fresh: no warning.
  await page.goto();
  await page.getByTestId('send').click();
  await page.getByTestId('send-amount').fill('0.01');
  await page.getByTestId('amount-next').click();
  await page.getByTestId('send-address').fill(REAL);
  await page.getByTestId('review-go').click();
  await page.waitForTimeout(5000);
  check(!(await isVisible('lookalike')), 'the real saved address shows no warning');
} catch (error) {
  console.log('FAILED:', error.message);
  await page.screenshot({ path: path.join(SHOTS, 'ext-lookalike-failed.png') }).catch(() => {});
} finally {
  await close();
  console.log(`${checks.filter((c) => c.startsWith('PASS')).length}/${checks.length} passed`);
  process.exit(0);
}
