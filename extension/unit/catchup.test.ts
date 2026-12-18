// The closed wallet's background scan (src/wallet/catchup.ts): two catch-ups asked for at once must never scan side by
// side, or both save their own scan progress and one overwrites the other. Run: node --test "unit/*.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backgroundCatchup } from '../src/wallet/catchup.ts';

const tick = () => new Promise((r) => setTimeout(r, 5));

// A stand-in scanner: loading it and reading the feed each take a moment, like the real ones; the scan counts how many run
// at the same time and which thread counts they ran with.
function rig() {
  let active = 0;
  const seen = { most: 0, runs: [] as number[] };
  const background = backgroundCatchup({
    isOpen: () => false,
    allThreads: () => 8,
    quietThreads: 2,
    loadScanner: async () => { await tick(); return { state: { cursor: 10, hits: [] } }; },
    readManifest: async () => { await tick(); return { from: 0 }; },
    advance: async (_scanner, _manifest, threads, signal) => {
      active++; seen.most = Math.max(seen.most, active); seen.runs.push(threads);
      for (let i = 0; i < 10 && !signal.aborted; i++) await tick();
      active--;
      return { txs: 0 };
    },
    isRejection: (e): e is Error => false,
  });
  return { background, seen };
}

test('two quiet catch-ups at once: only one scans', async () => {
  const { background, seen } = rig();
  const [a, b] = await Promise.all([background.catchup(), background.catchup()]);
  assert.equal(seen.most, 1, `scans at once: ${seen.most}`);
  assert.equal(seen.runs.length, 1, `scans run: ${seen.runs.length}`);
  assert.ok([a, b].some((r: any) => r.skipped === 'already running'), JSON.stringify([a, b]));
});

test('the timer and the popup at once: never side by side, and the popup gets all threads', async () => {
  const { background, seen } = rig();
  await Promise.all([background.catchup(), background.catchup({ eager: true })]);
  assert.equal(seen.most, 1, `scans at once: ${seen.most}`);
  assert.equal(seen.runs.at(-1), 8, `threads of the last scan: ${seen.runs}`);
});

test('two eager catch-ups at once: only one scans', async () => {
  const { background, seen } = rig();
  await Promise.all([background.catchup({ eager: true }), background.catchup({ eager: true })]);
  assert.equal(seen.most, 1, `scans at once: ${seen.most}`);
  assert.equal(seen.runs.length, 1, `scans run: ${seen.runs.length}`);
});

test('unlocking waits for a catch-up that is still starting, so the two never overlap', async () => {
  const { background, seen } = rig();
  const quiet = background.catchup();
  await background.outOfTheWay();
  // The unlock's own scan would start here: nothing else may be scanning now or later.
  assert.equal(seen.most <= 1 && (await Promise.race([quiet.then(() => 'finished'), tick().then(() => 'still going')])), 'finished');
});

test('a catch-up after another finished runs normally', async () => {
  const { background, seen } = rig();
  const first: any = await background.catchup();
  const second: any = await background.catchup();
  assert.equal(first.cursor, 10);
  assert.equal(second.cursor, 10);
  assert.equal(seen.runs.length, 2);
});
