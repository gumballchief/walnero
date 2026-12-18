// Connect to sites, end to end, in real Chrome with the real-network extension build (npm run build:mainnet): a page on
// localhost finds Walnero (EIP-6963 for Ethereum, the Wallet Standard for Solana), asks to connect, to sign a message, to
// sign typed data and a Solana transaction, and every request is answered in Walnero's own approval window. Signatures are
// checked with the libraries' own verifiers against the addresses the 12 words make. Sending is always REFUSED here: no
// transaction ever leaves this test. Run: node scripts/ext-dapp-test.mjs
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { eip191Signer, recoverAddressTyped } from 'micro-eth-signer';
import * as sol from 'micro-sol-signer';
import { base58, base64 } from '@scure/base';
import { openExtension } from './ext-page.mjs';
import { phraseSeed, rootFromSeed } from '../src/wallet/phrase.ts';
import { ethAccount } from '../src/wallet/eth.ts';
import { solAccount } from '../src/wallet/sol.ts';

const SHOTS = path.resolve(import.meta.dirname, '../test-shots');
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Test site</title><h1>Test site</h1>'); }).listen(0);
const PORT = server.address().port;
const checks = [];
const check = (ok, what) => { const line = `${ok ? 'PASS' : 'FAIL'} ${what}`; checks.push(line); console.log(line); };
const { page, browser, close } = await openExtension();
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const answered = new Set();

// Starts a request in the site, answers the approval window (yes/no), returns what the site got back.
async function ask(site, code, decide, shot) {
  // Started, not awaited here: the answer only comes after the approval window is clicked.
  await site.evaluate(`void (window.__r = (async () => { ${code} })().then((v) => ({ ok: v }), (e) => ({ code: e?.code, message: e?.message })))`);
  // The approval window may be a new one or the same one showing its next question: find the unanswered question.
  let ap = null;
  for (let i = 0; i < 60 && !ap; i++) {
    for (const target of browser.targets().filter((t) => t.url().includes('approve=1'))) {
      const p = await target.page().catch(() => null);
      const qid = p && (await p.evaluate(() => document.querySelector('.screen.approve')?.getAttribute('data-qid')).catch(() => null));
      if (qid && !answered.has(qid)) { ap = p; answered.add(qid); break; }
    }
    if (!ap) await new Promise((r) => setTimeout(r, 500));
  }
  if (!ap) {
    const got = await Promise.race([site.evaluate('window.__r'), new Promise((r) => setTimeout(() => r('(still waiting)'), 2000))]);
    const pages = await Promise.all(browser.targets().filter((t) => t.url().startsWith('chrome-extension')).map(async (t) => `${t.type()} ${t.url().split('/').pop()} ${await (await t.page().catch(() => null))?.evaluate(() => document.body.innerText.slice(0, 60).replace(/\s+/g, ' ')).catch(() => '') ?? ''}`));
    throw new Error(`no approval window showed the question. Site got: ${JSON.stringify(got)}. Extension targets: ${pages.join(' || ')}`);
  }
  await ap.setViewport({ width: 380, height: 600, deviceScaleFactor: 2 });
  await new Promise((r) => setTimeout(r, 600));
  const seen = await ap.evaluate(() => ({
    title: document.querySelector('[data-testid="approve-title"]')?.textContent ?? '',
    site: document.querySelector('[data-testid="approve-site"]')?.textContent ?? '',
    body: document.querySelector('.screen.approve')?.textContent ?? '',
    danger: Boolean(document.querySelector('.awarn.danger')),
    yes: document.querySelector('[data-testid="approve-yes"]')?.textContent ?? '',
  }));
  if (shot) await ap.screenshot({ path: path.join(SHOTS, `ext-dapp-${shot}.png`) });
  await ap.click(`[data-testid="approve-${decide ? 'yes' : 'no'}"]`);
  const result = await site.evaluate('window.__r');
  return { seen, result };
}

try {
  await page.goto();
  await page.getByTestId('create').click();
  await page.getByTestId('password').fill('dapp-pass-1');
  await page.getByTestId('password-next').click();
  await page.getByTestId('password2').fill('dapp-pass-1');
  await page.getByTestId('password-go').click();
  await page.getByTestId('seed').waitFor({ timeout: 120000 });
  const phrase = await page.getByTestId('seed').evaluate((el) => [...el.children].map((c) => c.textContent.replace(/[0-9]/g, '').trim()).join(' '));
  const seed = await phraseSeed(phrase);
  const want = { eth: ethAccount(rootFromSeed(seed)).address, sol: solAccount(seed).address };
  await page.getByTestId('seed-done').click();
  await page.getByTestId('token-eth').waitFor({ timeout: 120000 });

  const site = await browser.newPage();
  await site.goto(`http://localhost:${PORT}/`);
  const found = await site.evaluate(() => new Promise((resolve) => {
    const got = [];
    window.addEventListener('eip6963:announceProvider', (e) => got.push(e.detail.info));
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    setTimeout(() => resolve({ got, isWalnero: window.ethereum?.isWalnero === true }), 300);
  }));
  check(found.isWalnero && found.got.some((i) => i.rdns === 'org.walnero' && i.name === 'Walnero' && i.icon.startsWith('data:image/png')), `the site finds Walnero (window.ethereum and EIP-6963: ${JSON.stringify(found.got.map((i) => i.name))})`);
  check((await site.evaluate(() => window.ethereum.request({ method: 'eth_chainId' }))) === '0x1', 'Ethereum mainnet chain id, no prompt');
  check(JSON.stringify(await site.evaluate(() => window.ethereum.request({ method: 'eth_accounts' }))) === '[]', 'no accounts before connecting');

  // Connect: refused first, then allowed.
  let r = await ask(site, "return window.ethereum.request({ method: 'eth_requestAccounts' })", false);
  check(r.result.code === 4001, `saying no to connect gives the site 4001 (${JSON.stringify(r.result)})`);
  r = await ask(site, "return window.ethereum.request({ method: 'eth_requestAccounts' })", true, '1-connect');
  check(r.seen.title === `Connect to localhost:${PORT}?` && r.seen.site.includes(`localhost:${PORT}`), `the window names the site from Chrome (${r.seen.title})`);
  check(r.result.ok?.[0] === want.eth.toLowerCase(), `connecting gives the site this wallet's MetaMask address (${r.result.ok?.[0]?.slice(0, 10)})`);

  // personal_sign.
  r = await ask(site, "const [a] = await window.ethereum.request({ method: 'eth_accounts' }); return window.ethereum.request({ method: 'personal_sign', params: ['0x' + [...new TextEncoder().encode('Sign in to Test site')].map((b) => b.toString(16).padStart(2, '0')).join(''), a] })", true, '2-message');
  check(r.seen.body.includes('Sign in to Test site'), 'the message is shown as text');
  check(typeof r.result.ok === 'string' && eip191Signer.verify(r.result.ok, 'Sign in to Test site', want.eth), 'the signature verifies for this address');

  // Typed data: an unlimited USDC permit is flagged red.
  const permit = { types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, primaryType: 'Permit', domain: { name: 'USD Coin', version: '2', chainId: 1, verifyingContract: USDC }, message: { owner: want.eth, spender: '0x1111111111111111111111111111111111111111', value: (2n ** 256n - 1n).toString(), nonce: 0, deadline: 1893456000 } };
  r = await ask(site, `const [a] = await window.ethereum.request({ method: 'eth_accounts' }); return window.ethereum.request({ method: 'eth_signTypedData_v4', params: [a, ${JSON.stringify(JSON.stringify(permit))}] })`, true, '3-permit');
  check(r.seen.danger && r.seen.title === 'Allow spending of USDC' && r.seen.yes === 'Approve anyway', `an unlimited permit shows a red warning (${r.seen.title} / ${r.seen.yes})`);
  check(typeof r.result.ok === 'string' && recoverAddressTyped(r.result.ok, permit).toLowerCase() === want.eth.toLowerCase(), 'the typed signature recovers to this address');

  // Sending: shown with its preview and fee, and refused (nothing is ever sent from this test).
  r = await ask(site, `const [a] = await window.ethereum.request({ method: 'eth_accounts' }); return window.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: a, to: '${USDC}', data: '0xa9059cbb' + '1111111111111111111111111111111111111111'.padStart(64, '0') + (1500000).toString(16).padStart(64, '0') }] })`, false, '4-send');
  check(r.seen.title === 'Send 1.5 USDC', `a token payment is previewed in plain words (${r.seen.title})`);
  check(r.result.code === 4001, 'refusing the payment gives 4001');

  // Solana through the Wallet Standard.
  const sw = await site.evaluate(() => new Promise((resolve) => {
    window.addEventListener('wallet-standard:register-wallet', (e) => e.detail({ register: (w) => { window.__sol = w; } }));
    window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register: (w) => { window.__sol = w; } } }));
    setTimeout(() => resolve({ name: window.__sol?.name, chains: window.__sol?.chains }), 300);
  }));
  check(sw.name === 'Walnero' && sw.chains?.includes('solana:mainnet'), `a Solana app finds Walnero (${JSON.stringify(sw)})`);
  // One connection covers both chains (the connect prompt says so), so Solana connects without asking again.
  const solAddr = await site.evaluate(async () => (await window.__sol.features['standard:connect'].connect()).accounts[0].address);
  check(solAddr === want.sol, `Solana connects with this wallet's Phantom address, no second prompt (${solAddr?.slice(0, 8)})`);
  r = await ask(site, "const [acct] = window.__sol.accounts; const [out] = await window.__sol.features['solana:signMessage'].signMessage({ account: acct, message: new TextEncoder().encode('Hello from the test site') }); return Array.from(out.signature)", true, '5-sol-message');
  check(Array.isArray(r.result.ok) && sol.verifyBytes(base58.encode(Uint8Array.from(r.result.ok)), base58.decode(want.sol), new TextEncoder().encode('Hello from the test site')), 'the Solana message signature verifies');
  const tx = sol.createTransferSol(want.sol, '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', 1000000n, base58.encode(new Uint8Array(32).fill(3)));
  r = await ask(site, `const [acct] = window.__sol.accounts; const bytes = Uint8Array.from(atob('${tx}'), (c) => c.charCodeAt(0)); const [out] = await window.__sol.features['solana:signTransaction'].signTransaction({ account: acct, transaction: bytes }); return btoa(String.fromCharCode(...out.signedTransaction))`, true, '6-sol-tx');
  check(r.seen.body.includes('Send 0.001 SOL to 9WzD...AWWM'), `the Solana transaction is previewed (${r.seen.body.slice(0, 80)})`);
  const signed = typeof r.result.ok === 'string' ? sol.Transaction.decode(base64.decode(r.result.ok)) : null;
  check(Boolean(signed) && (() => { try { sol.verifyTx(r.result.ok); return true; } catch { return false; } })(), 'the signed Solana transaction verifies (signed, never sent)');
  r = await ask(site, `const [acct] = window.__sol.accounts; const bytes = Uint8Array.from(atob('${tx}'), (c) => c.charCodeAt(0)); return window.__sol.features['solana:signAndSendTransaction'].signAndSendTransaction({ account: acct, transaction: bytes, chain: 'solana:mainnet' })`, false);
  check(r.result.code === 4001, 'refusing sign-and-send gives 4001');

  // Settings lists the site; disconnecting takes access back.
  await page.raw.bringToFront();
  await page.getByTestId('tab-settings').click();
  await page.getByTestId('set-sites').click();
  check(await page.getByTestId('sites-list').waitFor({ timeout: 10000 }).then(() => true, () => false), 'Settings, Connected sites lists the site');
  await page.screenshot({ path: path.join(SHOTS, 'ext-dapp-7-sites.png') });
  await page.getByTestId(`disconnect-localhost:${PORT}`).click();
  await page.waitForTimeout(800);
  check(JSON.stringify(await site.evaluate(() => window.ethereum.request({ method: 'eth_accounts' }))) === '[]', 'after disconnecting, the site sees no accounts');
} catch (error) {
  console.log('FAILED:', error.message);
  await page.screenshot({ path: path.join(SHOTS, 'ext-dapp-failed.png') }).catch(() => {});
} finally {
  await close();
  server.close();
  console.log(`${checks.filter((c) => c.startsWith('PASS')).length}/${checks.length} passed`);
  process.exit(0);
}
