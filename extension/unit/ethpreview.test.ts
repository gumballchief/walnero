// What an Ethereum "sign typed data" approval shows (src/dapp/ethpreview.ts). Run: node --test "unit/*.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewTypedData } from '../src/dapp/ethpreview.ts';

const opts = { me: '0x1111111111111111111111111111111111111111', tokens: {} };
const typed = (fields: number) => ({
  domain: { name: 'Some site' },
  primaryType: 'Order',
  types: {},
  message: Object.fromEntries(Array.from({ length: fields }, (_, i) => [`field${i + 1}`, String(i + 1)])),
});

test('a request with more than 8 fields says how many are not shown, and warns', () => {
  const p = previewTypedData(typed(11), opts);
  const all = [...p.lines.map((l) => `${l.label} ${l.value}`), ...p.warnings].join(' | ');
  assert.match(all, /and 3 more fields/, all);
  assert.ok(p.warnings.length > 0, all);
});

test('a request with 8 fields or fewer shows them all with no extra warning', () => {
  const p = previewTypedData(typed(8), opts);
  assert.equal(p.lines.length, 8);
  assert.deepEqual(p.warnings, []);
});

// --- Batch 2: permissions that move tokens must say which, how much, to whom and until when ---

const ME = '0x1111111111111111111111111111111111111111';
const THIEF = '0x2222222222222222222222222222222222222222';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f';
const NFT = '0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const MAX = (2n ** 256n - 1n).toString();
const known = { me: ME, tokens: { [USDC]: { symbol: 'USDC', decimals: 6 }, [DAI]: { symbol: 'DAI', decimals: 18 } } };
const all = (p: { lines: { label: string; value: string }[]; warnings: string[] }) => [...p.lines.map((l) => `${l.label}: ${l.value}`), ...p.warnings].join(' | ');
const permit2 = (primaryType: string, message: any) => ({ domain: { name: 'Permit2', chainId: 1, verifyingContract: PERMIT2 }, primaryType, types: {}, message });

test('Permit2 PermitTransferFrom (an unlimited USDC grab) is a red flag that says what it takes', () => {
  const p = previewTypedData(permit2('PermitTransferFrom', { permitted: { token: USDC, amount: MAX }, spender: THIEF, nonce: '1', deadline: '4102444800' }), known);
  assert.equal(p.danger, true, all(p));
  assert.match(all(p), /Unlimited/, all(p));
  assert.match(all(p), /USDC/, all(p));
  assert.ok(all(p).includes(THIEF), all(p));
  assert.match(all(p), /2100-01-01/, all(p));
  assert.ok(p.warnings.length > 0, all(p));
});

test('Permit2 PermitWitnessTransferFrom shows the amount and is a red flag', () => {
  const p = previewTypedData(permit2('PermitWitnessTransferFrom', { permitted: { token: USDC, amount: '2500000000' }, spender: THIEF, nonce: '1', deadline: '4102444800', witness: { recipient: THIEF } }), known);
  assert.equal(p.danger, true, all(p));
  assert.match(all(p), /2500 USDC/, all(p));
});

test('Permit2 PermitBatchTransferFrom shows every token and amount', () => {
  const p = previewTypedData(permit2('PermitBatchTransferFrom', { permitted: [{ token: USDC, amount: MAX }, { token: DAI, amount: '5000000000000000000' }], spender: THIEF, nonce: '1', deadline: '4102444800' }), known);
  assert.equal(p.danger, true, all(p));
  assert.match(all(p), /Unlimited/, all(p));
  assert.match(all(p), /5 DAI/, all(p));
});

test('any other Permit-like request, or anything for the Permit2 contract, is a red flag', () => {
  const odd = previewTypedData({ domain: { name: 'Shop' }, primaryType: 'PermitForAll', types: {}, message: { owner: ME, operator: THIEF } }, known);
  assert.equal(odd.danger, true, all(odd));
  const forPermit2 = previewTypedData(permit2('SomethingNew', { a: '1' }), known);
  assert.equal(forPermit2.danger, true, all(forPermit2));
});

test('nested values are shown in full, never cut short', () => {
  const long = '0x' + 'ab'.repeat(60);
  const p = previewTypedData({ domain: { name: 'Shop' }, primaryType: 'Order', types: {}, message: { order: { payload: long, amount: '123456789' } } }, known);
  assert.ok(all(p).includes(long), all(p));
  assert.ok(all(p).includes('123456789'), all(p));
});

test('a DAI-style permit says Unlimited and its real end date, never 0 or 1970', () => {
  const dai = (allowed: boolean, expiry: string) => ({ domain: { name: 'Dai Stablecoin', verifyingContract: DAI }, primaryType: 'Permit', types: {}, message: { holder: ME, spender: THIEF, nonce: '0', expiry, allowed } });
  const p = previewTypedData(dai(true, '4102444800'), known);
  assert.equal(p.danger, true, all(p));
  assert.match(all(p), /Unlimited/, all(p));
  assert.match(all(p), /2100-01-01/, all(p));
  assert.doesNotMatch(all(p), /1970|: 0 /, all(p));
  assert.match(all(previewTypedData(dai(true, '0'), known)), /No end date/);
  const off = previewTypedData(dai(false, '0'), known);
  assert.match(off.title, /Remove/, all(off));
});

test('a permit missing its amount or deadline says so instead of 0 or 1970', () => {
  const p = previewTypedData({ domain: { name: 'USD Coin', verifyingContract: USDC }, primaryType: 'Permit', types: {}, message: { owner: ME, spender: THIEF, nonce: '0' } }, known);
  assert.doesNotMatch(all(p), /1970|Amount: 0/, all(p));
  assert.match(all(p), /Unknown/, all(p));
  assert.equal(p.danger, true);
});

test('a Permit2 batch allowance shows every amount and end date', () => {
  const p = previewTypedData(permit2('PermitBatch', { details: [{ token: USDC, amount: (2n ** 160n - 1n).toString(), expiration: '4102444800', nonce: '0' }, { token: DAI, amount: '7000000000000000000', expiration: '1798761600', nonce: '0' }], spender: THIEF, sigDeadline: '4102444800' }), known);
  assert.match(all(p), /Unlimited/, all(p));
  assert.match(all(p), /7 DAI/, all(p));
  assert.match(all(p), /2100-01-01/, all(p));
  assert.match(all(p), /2027-01-01/, all(p));
});

const seaport = (consideration: any[]) => ({
  domain: { name: 'Seaport', version: '1.6', verifyingContract: '0x0000000000000068f116a894984e2db1123eb395' },
  primaryType: 'OrderComponents',
  types: {},
  message: { offerer: ME, zone: '0x0000000000000000000000000000000000000000', offer: [{ itemType: '2', token: NFT, identifierOrCriteria: '1234', startAmount: '1', endAmount: '1' }], consideration, orderType: '0', startTime: '0', endTime: '4102444800', zoneHash: '0x' + '0'.repeat(64), salt: '1', conduitKey: '0x' + '0'.repeat(64), counter: '0' },
});

test('a Seaport order that pays me nothing says I give the NFT away for nothing', () => {
  const p = previewTypedData(seaport([{ itemType: '2', token: NFT, identifierOrCriteria: '1234', startAmount: '1', endAmount: '1', recipient: THIEF }]), known);
  assert.equal(p.danger, true, all(p));
  assert.match(all(p), /#1234/, all(p));
  assert.match(all(p), /[Nn]othing/, all(p));
});

test('a real Seaport listing shows what I give and what I get', () => {
  const p = previewTypedData(seaport([
    { itemType: '0', token: '0x0000000000000000000000000000000000000000', identifierOrCriteria: '0', startAmount: '1000000000000000000', endAmount: '1000000000000000000', recipient: ME },
    { itemType: '0', token: '0x0000000000000000000000000000000000000000', identifierOrCriteria: '0', startAmount: '25000000000000000', endAmount: '25000000000000000', recipient: '0x0000a26b00c1f0df003000390027140000faa719' },
  ]), known);
  assert.match(all(p), /#1234/, all(p));
  assert.match(all(p), /You get: 1 ETH/, all(p));
  assert.doesNotMatch(all(p), /[Nn]othing comes back/, all(p));
});

test('a stray "allowed: false" next to a signed unlimited amount still reads as unlimited, not as removing permission', () => {
  const types = { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] };
  const p = previewTypedData({ domain: { name: 'USD Coin', verifyingContract: USDC }, primaryType: 'Permit', types, message: { owner: ME, spender: THIEF, value: MAX, nonce: '0', deadline: '4102444800', allowed: false } }, known);
  assert.doesNotMatch(p.title, /Remove/, all(p));
  assert.match(all(p), /Unlimited/, all(p));
  assert.equal(p.danger, true);
});

// Found by the attack round on the fixed preview (12/12): only an explicit "no" removes permission.
test('a DAI-style permit whose allowed is 1 (or any other yes) reads as Unlimited, not as removing permission', () => {
  for (const allowed of [1, '1', 'yes', '0x01']) {
    const p = previewTypedData({ domain: { name: 'Dai Stablecoin', verifyingContract: DAI }, primaryType: 'Permit', types: {}, message: { holder: ME, spender: THIEF, nonce: '0', expiry: '0', allowed } }, known);
    assert.equal(p.danger, true, `${JSON.stringify(allowed)}: ${all(p)}`);
    assert.doesNotMatch(p.title, /Remove/, `${JSON.stringify(allowed)}: ${all(p)}`);
  }
  for (const allowed of [false, 'false', 0, '0', '0x0']) {
    const p = previewTypedData({ domain: { name: 'Dai Stablecoin', verifyingContract: DAI }, primaryType: 'Permit', types: {}, message: { holder: ME, spender: THIEF, nonce: '0', expiry: '0', allowed } }, known);
    assert.match(p.title, /Remove/, `${JSON.stringify(allowed)}: ${all(p)}`);
  }
});
