// A site's "sign this message" request: Walnero shows it as text only when the text can't read differently from the bytes
// being signed. Direction overrides (U+202A-202E, U+2066-2069) and invisible characters (U+200B-200F, U+FEFF and friends)
// can reorder or hide words on screen, so those messages must be shown as hex. Run: node --test "unit/*.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base64 } from '@scure/base';
import { handleSolRequest } from '../src/dapp/dapp-sol.ts';
import { handleEthRequest } from '../src/dapp/dapp-eth.ts';

const SOL_ME = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const ETH_ME = '0x1111111111111111111111111111111111111111';

async function shownBySol(message: string) {
  let shown: any;
  const ctx: any = { origin: 'https://site.example', isConnected: () => true, address: () => SOL_ME, approve: async (_k: string, d: any) => { shown = d; return false; } };
  await handleSolRequest(ctx, 'signMessage', { address: SOL_ME, message: base64.encode(new TextEncoder().encode(message)) }).catch(() => {});
  return shown;
}
async function shownByEth(message: string) {
  let shown: any;
  const ctx: any = { origin: 'https://site.example', isConnected: () => true, account: () => ETH_ME, chainId: () => '0x1', approve: async (_k: string, d: any) => { shown = d; return false; } };
  await handleEthRequest(ctx, 'personal_sign', [message, ETH_ME]).catch(() => {});
  return shown;
}

const tricks = {
  'right-to-left override': 'Approve transfer of 1 SOL to \u202Elivetsaf\u202C',
  'direction isolate': 'Sign in \u2066hidden\u2069',
  'zero-width space': 'Log in to example.com\u200B',
  'zero-width joiner': 'Pay\u200D 5 USDC',
  'byte order mark': '\uFEFFWelcome',
  'left-to-right mark': 'Nonce: 5\u200E',
  // Found by the attack round on the fixed filter (12/12): more characters that draw nothing.
  'combining grapheme joiner': 'Pay 5\u034F USDC',
  'Khmer invisible vowel': 'Sign in\u17B4 now',
  'Mongolian variation selector': 'Nonce\u180B: 5',
  'deprecated format control': 'Nonce\u206A: 5',
  'interlinear annotation': 'Approve\uFFF9 1 SOL\uFFFB',
  'Hangul filler': 'Welcome\u3164back',
};

for (const [name, message] of Object.entries(tricks)) {
  test(`Solana: a message with a ${name} is shown as hex, not as text`, async () => {
    const shown = await shownBySol(message);
    assert.equal(shown.text, null, JSON.stringify(shown));
    assert.ok(shown.hex.length > 0);
  });
  test(`Ethereum: a message with a ${name} is shown as hex, not as text`, async () => {
    const shown = await shownByEth(message);
    assert.equal(shown.text, null, JSON.stringify(shown));
  });
}

test('ordinary sign-in messages are still shown as text', async () => {
  const message = 'Sign in to example.com\nNonce: 42\tIssued: 2026-12-12';
  assert.equal((await shownBySol(message)).text, message);
  assert.equal((await shownByEth(message)).text, message);
  assert.equal((await shownBySol('Bienvenue à Paris, 東京へようこそ')).text, 'Bienvenue à Paris, 東京へようこそ');
  // Emoji with a style marker (U+FE0F) are ordinary text and stay readable.
  assert.equal((await shownBySol('gm \u2764\uFE0F')).text, 'gm \u2764\uFE0F');
  assert.equal((await shownByEth('gm \u2764\uFE0F')).text, 'gm \u2764\uFE0F');
});
