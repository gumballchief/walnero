export interface PayRequest {
  chain: 'xmr' | 'btc' | 'ltc' | 'eth' | 'sol' | 'trx';
  address: string;
  amount?: string;
  token?: string;
  label?: string;
  message?: string;
}

const ERR_UNKNOWN = "That QR code isn't a payment address Walnero knows";
const ERR_AMOUNT = "That payment request has an amount Walnero can't read";
const ERR_NEEDS = "That payment request needs something Walnero can't do";
const ERR_NETWORK = "That payment is for another network";

export function guessChain(address: string): PayRequest['chain'] | null {
  const a = address.trim();
  if (/^[48][1-9A-HJ-NP-Za-km-z]{94}$/.test(a) || /^4[1-9A-HJ-NP-Za-km-z]{105}$/.test(a)) return 'xmr';
  if (/^bc1[02-9ac-hj-np-z]{11,87}$/.test(a) || /^sp1[02-9ac-hj-np-z]{100,}$/.test(a) || /^BC1[02-9AC-HJ-NP-Z]{11,87}$/.test(a) || /^SP1[02-9AC-HJ-NP-Z]{100,}$/.test(a) || /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) return 'btc';
  if (/^ltc1[02-9ac-hj-np-z]{11,87}$/.test(a) || /^LTC1[02-9AC-HJ-NP-Z]{11,87}$/.test(a) || /^[LM][1-9A-HJ-NP-Za-km-z]{26,33}$/.test(a)) return 'ltc';
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return 'eth';
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return 'trx';
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return 'sol';
  return null;
}

function parseParams(query: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!query) return map;
  for (const part of query.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawVal = eq === -1 ? '' : part.slice(eq + 1);
    let key: string;
    let val: string;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch {
      continue;
    }
    map.set(key.toLowerCase(), val);
  }
  return map;
}

function normalizeAmount(v: string): string {
  if (!/^\d+(\.\d+)?$/.test(v)) throw new Error(ERR_AMOUNT);
  if (v.indexOf('.') === -1) return v;
  let s = v.replace(/0+$/, '');
  if (s.endsWith('.')) s = s.slice(0, -1);
  if (s === '') s = '0';
  return s;
}

function amountParam(params: Map<string, string>, key: string): string | undefined {
  const v = params.get(key);
  if (v === undefined || v === '') return undefined;
  return normalizeAmount(v);
}

function parseScientificToInteger(v: string): string {
  const m = /^(\d+)(?:\.(\d+))?(?:e(\d+))?$/.exec(v);
  if (!m) throw new Error(ERR_AMOUNT);
  const intPart = m[1];
  const fracPart = m[2] || '';
  const expPart = m[3];
  if (fracPart && expPart === undefined) {
    throw new Error(ERR_AMOUNT);
  }
  const digits = intPart + fracPart;
  const exp = expPart !== undefined ? parseInt(expPart, 10) : 0;
  // Reviewed by the lead: no real amount needs more than 80 digits; a hostile code could ask for billions.
  if (exp > 80 || digits.length > 120) throw new Error(ERR_AMOUNT);
  const shift = exp - fracPart.length;
  let result: string;
  if (shift >= 0) {
    result = digits + '0'.repeat(shift);
  } else {
    const need = -shift;
    if (need >= digits.length) {
      if (/^0+$/.test(digits)) return '0';
      throw new Error(ERR_AMOUNT);
    }
    const tail = digits.slice(digits.length - need);
    if (!/^0+$/.test(tail)) throw new Error(ERR_AMOUNT);
    result = digits.slice(0, digits.length - need);
  }
  result = result.replace(/^0+(?=\d)/, '');
  if (result === '') result = '0';
  return result;
}

function weiToEth(wei: string): string {
  let w = wei.replace(/^0+(?=\d)/, '');
  if (w === '') w = '0';
  if (w.length <= 18) {
    const frac = w.padStart(18, '0').replace(/0+$/, '');
    const intPart = '0';
    return frac ? intPart + '.' + frac : intPart;
  }
  const intPart = w.slice(0, w.length - 18);
  const frac = w.slice(w.length - 18).replace(/0+$/, '');
  return frac ? intPart + '.' + frac : intPart;
}

export function parsePayment(text: string): PayRequest {
  const t = text.trim();
  const colonIdx = t.indexOf(':');
  const qIdx = t.indexOf('?');
  const hasScheme = colonIdx !== -1 && (qIdx === -1 || colonIdx < qIdx);

  if (!hasScheme) {
    const chain = guessChain(t);
    if (!chain) throw new Error(ERR_UNKNOWN);
    return { chain, address: t };
  }

  const scheme = t.slice(0, colonIdx).toLowerCase();
  const rest = t.slice(colonIdx + 1);
  const restQ = rest.indexOf('?');
  const path = restQ === -1 ? rest : rest.slice(0, restQ);
  const query = restQ === -1 ? undefined : rest.slice(restQ + 1);
  const params = parseParams(query);

  if (scheme === 'monero') {
    const address = path;
    if (guessChain(address) !== 'xmr') throw new Error(ERR_UNKNOWN);
    const req: PayRequest = { chain: 'xmr', address };
    const amt = amountParam(params, 'tx_amount');
    if (amt !== undefined) req.amount = amt;
    const label = params.get('recipient_name');
    if (label) req.label = label;
    const msg = params.get('tx_description');
    if (msg) req.message = msg;
    return req;
  }

  if (scheme === 'bitcoin' || scheme === 'litecoin') {
    const chain: PayRequest['chain'] = scheme === 'bitcoin' ? 'btc' : 'ltc';
    let address = path;
    if (chain === 'btc' && (address.startsWith('BC1') || address.startsWith('SP1'))) address = address.toLowerCase();
    if (chain === 'ltc' && address.startsWith('LTC1')) address = address.toLowerCase();
    if (guessChain(address) !== chain) throw new Error(ERR_UNKNOWN);
    for (const k of params.keys()) {
      if (k.startsWith('req-')) throw new Error(ERR_NEEDS);
    }
    const req: PayRequest = { chain, address };
    const amt = amountParam(params, 'amount');
    if (amt !== undefined) req.amount = amt;
    const label = params.get('label');
    if (label) req.label = label;
    const msg = params.get('message');
    if (msg) req.message = msg;
    return req;
  }

  if (scheme === 'ethereum') {
    const slashIdx = path.indexOf('/');
    const addrAndChain = slashIdx === -1 ? path : path.slice(0, slashIdx);
    const func = slashIdx === -1 ? undefined : path.slice(slashIdx + 1);
    const atIdx = addrAndChain.indexOf('@');
    const target = atIdx === -1 ? addrAndChain : addrAndChain.slice(0, atIdx);
    const chainId = atIdx === -1 ? undefined : addrAndChain.slice(atIdx + 1);
    if (chainId !== undefined && chainId !== '' && chainId !== '1') throw new Error(ERR_NETWORK);
    if (func === undefined || func === '') {
      if (guessChain(target) !== 'eth') throw new Error(ERR_UNKNOWN);
      const req: PayRequest = { chain: 'eth', address: target };
      const v = params.get('value');
      if (v !== undefined && v !== '') {
        const wei = parseScientificToInteger(v);
        req.amount = weiToEth(wei);
      }
      return req;
    } else if (func.toLowerCase() === 'transfer') {
      if (guessChain(target) !== 'eth') throw new Error(ERR_UNKNOWN);
      const dest = params.get('address');
      if (dest === undefined || guessChain(dest) !== 'eth') throw new Error(ERR_UNKNOWN);
      const req: PayRequest = { chain: 'eth', address: dest, token: target };
      const u = params.get('uint256');
      if (u !== undefined && u !== '') {
        req.amount = parseScientificToInteger(u);
      }
      return req;
    } else {
      throw new Error(ERR_NEEDS);
    }
  }

  if (scheme === 'solana') {
    if (path.toLowerCase().startsWith('http')) throw new Error(ERR_NEEDS);
    const address = path;
    if (guessChain(address) !== 'sol') throw new Error(ERR_UNKNOWN);
    const req: PayRequest = { chain: 'sol', address };
    const amt = amountParam(params, 'amount');
    if (amt !== undefined) req.amount = amt;
    const token = params.get('spl-token');
    if (token) req.token = token;
    const label = params.get('label');
    if (label) req.label = label;
    const msg = params.get('message');
    if (msg) req.message = msg;
    else {
      const memo = params.get('memo');
      if (memo) req.message = memo;
    }
    return req;
  }

  if (scheme === 'tron') {
    const address = path;
    if (guessChain(address) !== 'trx') throw new Error(ERR_UNKNOWN);
    const req: PayRequest = { chain: 'trx', address };
    const amt = amountParam(params, 'amount');
    if (amt !== undefined) req.amount = amt;
    return req;
  }

  throw new Error(ERR_UNKNOWN);
}
