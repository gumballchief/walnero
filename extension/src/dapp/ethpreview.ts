export interface TokenInfo { symbol: string; decimals: number }
export interface PreviewLine { label: string; value: string }
export interface Preview { title: string; lines: PreviewLine[]; warnings: string[]; danger: boolean }
export interface PreviewOptions { me: string; tokens: Record<string, TokenInfo>; names?: Record<string, string> }
export const MAX_UINT256: bigint = 2n ** 256n - 1n;

export function formatUnits(amount: bigint, decimals: number): string {
  try {
    let amt: bigint = typeof amount === 'bigint' ? amount : BigInt(amount as any);
    let dec: number = typeof decimals === 'number' && isFinite(decimals) ? Math.trunc(decimals) : 0;
    if (dec < 0) dec = 0;
    const neg = amt < 0n;
    if (neg) amt = -amt;
    if (dec === 0) return (neg ? '-' : '') + amt.toString();
    let s = amt.toString();
    if (s.length <= dec) s = '0'.repeat(dec - s.length + 1) + s;
    const intPart = s.slice(0, s.length - dec);
    let fracPart = s.slice(s.length - dec);
    fracPart = fracPart.replace(/0+$/, '');
    const result = fracPart === '' ? intPart : intPart + '.' + fracPart;
    return (neg ? '-' : '') + result;
  } catch {
    try { return String(amount); } catch { return '0'; }
  }
}

function showAddress(addr: any, opts: PreviewOptions): string {
  try {
    if (typeof addr !== 'string') {
      if (addr === null || addr === undefined) return String(addr ?? '');
      return String(addr);
    }
    const lower = addr.toLowerCase();
    const names = opts && (opts as any).names ? (opts as any).names : undefined;
    if (names) {
      const n = names[lower];
      if (typeof n === 'string' && n !== '') return n;
    }
    return lower;
  } catch {
    try { return String(addr); } catch { return ''; }
  }
}

function getToken(addr: any, opts: PreviewOptions): TokenInfo | undefined {
  try {
    if (typeof addr !== 'string') return undefined;
    const tokens = opts && (opts as any).tokens ? (opts as any).tokens : {};
    return tokens[addr.toLowerCase()];
  } catch { return undefined; }
}

function symbolOf(token: TokenInfo | undefined): string {
  if (token && typeof token.symbol === 'string' && token.symbol !== '') return token.symbol;
  return 'tokens';
}

function amountStr(amount: bigint, token: TokenInfo | undefined, threshold?: bigint): string {
  try {
    const th = threshold !== undefined ? threshold : 2n ** 255n;
    if (amount >= th) return 'Unlimited';
    if (token) {
      const dec = typeof token.decimals === 'number' ? token.decimals : 0;
      return formatUnits(amount, dec) + ' ' + symbolOf(token);
    }
    return amount.toString() + ' (unknown token)';
  } catch {
    try { return String(amount) + ' (unknown token)'; } catch { return '0 (unknown token)'; }
  }
}

function safeBigInt(v: any): bigint {
  try {
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number') return BigInt(Math.trunc(v));
    if (typeof v === 'string') {
      const t = v.trim();
      if (t === '') return 0n;
      return BigInt(t);
    }
    if (v === null || v === undefined) return 0n;
    return BigInt(v);
  } catch { return 0n; }
}

// A number the request may leave out: null when it's missing, so it's never shown as 0 (or a missing date as 1970).
function optBigInt(v: any): bigint | null {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  try {
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? BigInt(Math.trunc(v)) : null;
    return BigInt(v);
  } catch { return null; }
}

function amountOrUnknown(v: any, token: TokenInfo | undefined, threshold?: bigint): string {
  const a = optBigInt(v);
  return a === null ? 'Unknown amount' : amountStr(a, token, threshold);
}

function wordAt(hex: string, index: number): string | null {
  try {
    const start = index * 64;
    if (hex.length < start + 64) return null;
    return hex.slice(start, start + 64);
  } catch { return null; }
}

function addrFromWord(word: string): string {
  return '0x' + word.slice(-40).toLowerCase();
}

function uintFromWord(word: string): bigint {
  return BigInt('0x' + word);
}

function unknownPreview(contractShow: string, selector: string, alsoSends: PreviewLine | null): Preview {
  const lines: PreviewLine[] = [
    { label: 'Contract', value: contractShow },
    { label: 'Method', value: selector },
  ];
  if (alsoSends) lines.push(alsoSends);
  return {
    title: 'Interact with a contract',
    lines,
    warnings: ["Walnero can't read what this does. Only continue on a site you trust."],
    danger: false,
  };
}

export function previewEthTx(tx: { to: string; value: bigint; data: string }, opts: PreviewOptions): Preview {
  try {
    const safeOpts: PreviewOptions = opts && typeof opts === 'object' ? opts : ({ me: '', tokens: {} } as PreviewOptions);
    const toRaw = tx && typeof (tx as any).to === 'string' ? (tx as any).to : '';
    const value: bigint = tx && typeof (tx as any).value === 'bigint' ? (tx as any).value : safeBigInt(tx ? (tx as any).value : 0n);
    const dataRaw = tx && typeof (tx as any).data === 'string' ? (tx as any).data : '';
    const contractShow = showAddress(toRaw, safeOpts);
    const hasData = typeof dataRaw === 'string' && dataRaw.length > 2;
    let alsoSends: PreviewLine | null = null;
    if (value > 0n && hasData) {
      alsoSends = { label: 'Also sends', value: formatUnits(value, 18) + ' ETH' };
    }
    if (!hasData) {
      return {
        title: 'Send ' + formatUnits(value, 18) + ' ETH',
        lines: [{ label: 'To', value: contractShow }],
        warnings: [],
        danger: false,
      };
    }
    // normalize hex
    let hexBody = dataRaw.startsWith('0x') || dataRaw.startsWith('0X') ? dataRaw.slice(2) : dataRaw;
    hexBody = hexBody.toLowerCase();
    const isHex = /^[0-9a-f]*$/.test(hexBody);
    if (!isHex) {
      return unknownPreview(contractShow, '0x', alsoSends);
    }
    if (hexBody.length < 8) {
      return unknownPreview(contractShow, '0x', alsoSends);
    }
    const selector = hexBody.slice(0, 8);
    const wordsHex = hexBody.slice(8);
    const token = getToken(toRaw, safeOpts);
    const symbol = symbolOf(token);

    if (selector === 'a9059cbb') {
      const w0 = wordAt(wordsHex, 0);
      const w1 = wordAt(wordsHex, 1);
      if (!w0 || !w1) return unknownPreview(contractShow, '0x' + selector, alsoSends);
      const recipient = addrFromWord(w0);
      const amount = uintFromWord(w1);
      const lines: PreviewLine[] = [
        { label: 'To', value: showAddress(recipient, safeOpts) },
        { label: 'Token', value: contractShow },
      ];
      if (alsoSends) lines.push(alsoSends);
      return { title: 'Send ' + amountStr(amount, token), lines, warnings: [], danger: false };
    }

    if (selector === '095ea7b3' || selector === '39509351') {
      const w0 = wordAt(wordsHex, 0);
      const w1 = wordAt(wordsHex, 1);
      if (!w0 || !w1) return unknownPreview(contractShow, '0x' + selector, alsoSends);
      const spender = addrFromWord(w0);
      const amount = uintFromWord(w1);
      const spenderShow = showAddress(spender, safeOpts);
      if (selector === '095ea7b3' && amount === 0n) {
        const lines: PreviewLine[] = [
          { label: 'Token', value: contractShow },
          { label: 'Spender', value: spenderShow },
        ];
        if (alsoSends) lines.push(alsoSends);
        return { title: 'Remove spending permission', lines, warnings: [], danger: false };
      }
      const amtDisplay = amountStr(amount, token);
      const lines: PreviewLine[] = [
        { label: 'Token', value: contractShow },
        { label: 'Spender', value: spenderShow },
        { label: 'Amount', value: amtDisplay },
      ];
      if (alsoSends) lines.push(alsoSends);
      if (amtDisplay === 'Unlimited') {
        return {
          title: 'Allow spending of ' + symbol,
          lines,
          warnings: ['This lets ' + spenderShow + ' spend all your ' + symbol + ', now and later. Only allow sites you trust.'],
          danger: true,
        };
      }
      return { title: 'Allow spending of ' + symbol, lines, warnings: [], danger: false };
    }

    if (selector === 'a22cb465') {
      const w0 = wordAt(wordsHex, 0);
      const w1 = wordAt(wordsHex, 1);
      if (!w0 || !w1) return unknownPreview(contractShow, '0x' + selector, alsoSends);
      const operator = addrFromWord(w0);
      const approved = uintFromWord(w1);
      const operatorShow = showAddress(operator, safeOpts);
      const lines: PreviewLine[] = [
        { label: 'Collection', value: contractShow },
        { label: 'Operator', value: operatorShow },
      ];
      if (alsoSends) lines.push(alsoSends);
      if (approved !== 0n) {
        return {
          title: 'Allow access to all your NFTs in this collection',
          lines,
          warnings: ['This lets ' + operatorShow + ' move every NFT you own from this collection. Scam sites ask for this.'],
          danger: true,
        };
      }
      return { title: 'Remove NFT access', lines, warnings: [], danger: false };
    }

    if (selector === '23b872dd' || selector === '42842e0e') {
      const w0 = wordAt(wordsHex, 0);
      const w1 = wordAt(wordsHex, 1);
      const w2 = wordAt(wordsHex, 2);
      if (!w0 || !w1 || !w2) return unknownPreview(contractShow, '0x' + selector, alsoSends);
      const from = addrFromWord(w0);
      const to = addrFromWord(w1);
      const third = uintFromWord(w2);
      const warnings: string[] = [];
      const meLower = typeof (safeOpts as any).me === 'string' ? (safeOpts as any).me.toLowerCase() : '';
      if (from.toLowerCase() !== meLower) warnings.push('This moves tokens out of another address.');
      const isToken = !!token;
      let title: string;
      const lines: PreviewLine[] = [
        { label: 'From', value: showAddress(from, safeOpts) },
        { label: 'To', value: showAddress(to, safeOpts) },
      ];
      if (isToken) {
        title = 'Send ' + amountStr(third, token);
      } else {
        title = 'Send an NFT';
        lines.push({ label: 'Item', value: '#' + third.toString() });
      }
      if (alsoSends) lines.push(alsoSends);
      return { title, lines, warnings, danger: false };
    }

    return unknownPreview(contractShow, '0x' + selector, alsoSends);
  } catch {
    try {
      const toRaw = tx && typeof (tx as any).to === 'string' ? (tx as any).to : '';
      const show = opts ? showAddress(toRaw, opts) : toRaw.toLowerCase();
      return unknownPreview(show, '0x', null);
    } catch {
      return {
        title: 'Interact with a contract',
        lines: [{ label: 'Contract', value: '' }, { label: 'Method', value: '0x' }],
        warnings: ["Walnero can't read what this does. Only continue on a site you trust."],
        danger: false,
      };
    }
  }
}

// zeroMeansForever: DAI's permit uses an expiry of 0 for "never ends".
function untilValue(deadlineRaw: any, zeroMeansForever = false): string {
  try {
    const d = optBigInt(deadlineRaw);
    if (d === null) return 'Unknown';
    if (zeroMeansForever && d === 0n) return 'No end date';
    if (d >= 10n ** 11n) return 'No end date';
    const dt = new Date(Number(d) * 1000);
    const iso = dt.toISOString().slice(0, 10);
    return iso;
  } catch { return 'Unknown'; }
}

// Permit2 (Uniswap's), the contract most token-draining signatures go through. Anything addressed to it is a red flag.
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';

// Every value in the request, nested ones included, one line each and never cut short: a drainer hides the amount deep.
function flatLines(value: any, label: string, out: PreviewLine[], depth = 0): void {
  if (value !== null && typeof value === 'object' && depth < 8) {
    const entries = Array.isArray(value) ? value.map((v, i) => [`${label}[${i}]`, v] as const) : Object.keys(value).map((k) => [label ? `${label}.${k}` : k, value[k]] as const);
    if (!entries.length) out.push({ label, value: Array.isArray(value) ? '[]' : '{}' });
    for (const [l, v] of entries) flatLines(v, l, out, depth + 1);
    return;
  }
  let s: string;
  if (typeof value === 'string') s = value;
  else if (value === undefined) s = 'undefined';
  else if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') s = String(value);
  else { try { const j = JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)); s = typeof j === 'string' ? j : String(value); } catch { s = String(value); } }
  out.push({ label, value: s });
}

// One Seaport offer or consideration item in words: ETH, a token amount, or which NFT.
function seaportItem(item: any, opts: PreviewOptions): string {
  const it = item && typeof item === 'object' ? item : {};
  const type = Number(optBigInt(it.itemType) ?? -1);
  const start = optBigInt(it.startAmount);
  const end = optBigInt(it.endAmount);
  const id = optBigInt(it.identifierOrCriteria);
  const collection = showAddress(it.token, opts);
  const range = (show: (a: bigint) => string) => (start === null ? 'Unknown amount' : end === null || end === start ? show(start) : `${show(start)} to ${show(end)}`);
  if (type === 0) return range((a) => formatUnits(a, 18)) + ' ETH';
  if (type === 1) {
    const token = getToken(it.token, opts);
    return range((a) => amountStr(a, token)) + (token ? '' : ' of token ' + collection);
  }
  if (type === 2) return 'NFT #' + (id === null ? '?' : id.toString()) + ' from ' + collection;
  if (type === 4) return 'Any NFT from ' + collection + ' that the site picks';
  if (type === 3) return range((a) => a.toString()) + ' of item #' + (id === null ? '?' : id.toString()) + ' from ' + collection;
  if (type === 5) return range((a) => a.toString()) + ' of any item from ' + collection + ' that the site picks';
  return "An item Walnero can't read";
}

export function previewTypedData(typed: any, opts: PreviewOptions): Preview {
  try {
    const safeOpts: PreviewOptions = opts && typeof opts === 'object' ? opts : ({ me: '', tokens: {} } as PreviewOptions);
    if (!typed || typeof typed !== 'object' || !typed.message || typeof typed.message !== 'object') {
      return {
        title: 'Sign a message',
        lines: [],
        warnings: ["Walnero can't read this signature request."],
        danger: false,
      };
    }
    const message = typed.message;
    const domain = typed.domain && typeof typed.domain === 'object' ? typed.domain : {};
    const primaryType = typed.primaryType;

    if (primaryType === 'Permit') {
      const tokenAddr = domain.verifyingContract;
      const token = getToken(tokenAddr, safeOpts);
      const symbol = symbolOf(token);
      const spenderShow = showAddress(message.spender, safeOpts);
      // DAI's older permit is all or nothing (`allowed`) with an `expiry`. Only the fields the request declares get signed,
      // so go by its declared type when there is one: a stray `allowed` beside a signed `value` must not read as harmless.
      const declared = Array.isArray(typed.types?.Permit) ? typed.types.Permit.map((f: any) => f?.name) : null;
      const daiStyle = declared ? declared.includes('allowed') && !declared.includes('value') : 'allowed' in message && !('value' in message);
      if (daiStyle) {
        // Only an explicit no (false, 0) removes permission; anything else, such as 1 for a number field, grants it.
        const no = message.allowed === false || /^(false|0|0x0*)$/i.test(String(message.allowed ?? '').trim());
        const allowed = !no;
        const lines: PreviewLine[] = [
          { label: 'Token', value: showAddress(tokenAddr, safeOpts) },
          { label: 'Spender', value: spenderShow },
        ];
        if (!allowed) return { title: 'Remove spending permission', lines, warnings: [], danger: false };
        lines.push({ label: 'Amount', value: 'Unlimited' }, { label: 'Until', value: untilValue(message.expiry, true) });
        return {
          title: 'Allow spending of ' + symbol,
          lines,
          warnings: ['Signing this lets ' + spenderShow + ' spend all your ' + symbol + ', now and later, without asking again.'],
          danger: true,
        };
      }
      const amtDisplay = amountOrUnknown(message.value, token);
      const lines: PreviewLine[] = [
        { label: 'Token', value: showAddress(tokenAddr, safeOpts) },
        { label: 'Spender', value: spenderShow },
        { label: 'Amount', value: amtDisplay },
        { label: 'Until', value: untilValue(message.deadline) },
      ];
      return {
        title: 'Allow spending of ' + symbol,
        lines,
        warnings: ['Signing this lets ' + spenderShow + ' spend your ' + symbol + ' without asking again.'],
        danger: true,
      };
    }

    if (primaryType === 'PermitSingle') {
      const details = message.details && typeof message.details === 'object' ? message.details : {};
      const tokenAddr = details.token;
      const token = getToken(tokenAddr, safeOpts);
      const symbol = symbolOf(token);
      const spenderShow = showAddress(message.spender, safeOpts);
      const amtDisplay = amountOrUnknown(details.amount, token, 2n ** 159n);
      const lines: PreviewLine[] = [
        { label: 'Token', value: showAddress(tokenAddr, safeOpts) },
        { label: 'Spender', value: spenderShow },
        { label: 'Amount', value: amtDisplay },
        { label: 'Until', value: untilValue(details.expiration) },
      ];
      return {
        title: 'Allow spending of ' + symbol,
        lines,
        warnings: ['Signing this lets ' + spenderShow + ' spend your ' + symbol + ' without asking again.'],
        danger: true,
      };
    }

    if (primaryType === 'PermitBatch') {
      const spenderShow = showAddress(message.spender, safeOpts);
      const detailsArr = Array.isArray(message.details) ? message.details : [];
      const lines: PreviewLine[] = [];
      for (const d of detailsArr) {
        const detail = d && typeof d === 'object' ? (d as any) : {};
        lines.push(
          { label: 'Token', value: showAddress(detail.token, safeOpts) },
          { label: 'Amount', value: amountOrUnknown(detail.amount, getToken(detail.token, safeOpts), 2n ** 159n) },
          { label: 'Until', value: untilValue(detail.expiration) },
        );
      }
      lines.push({ label: 'Spender', value: spenderShow });
      return {
        title: 'Allow spending of several tokens',
        lines,
        warnings: ['Signing this lets ' + spenderShow + ' spend several of your tokens without asking again.'],
        danger: true,
      };
    }

    // A Seaport order (OpenSea and others): what leaves my wallet, and what comes back to me. The marketplace name is the
    // site's own words, so the items decide; an order that pays me nothing gives the items away.
    if (primaryType === 'OrderComponents') {
      const name = typeof domain.name === 'string' && domain.name !== '' ? domain.name : 'Unknown';
      const me = typeof safeOpts.me === 'string' ? safeOpts.me.toLowerCase() : '';
      const offer = Array.isArray(message.offer) ? message.offer : [];
      const consideration = Array.isArray(message.consideration) ? message.consideration : [];
      const lines: PreviewLine[] = [{ label: 'Marketplace', value: name }];
      for (const item of offer) lines.push({ label: 'You give', value: seaportItem(item, safeOpts) });
      const toMe = consideration.filter((c: any) => typeof c?.recipient === 'string' && c.recipient.toLowerCase() === me);
      for (const item of toMe) lines.push({ label: 'You get', value: seaportItem(item, safeOpts) });
      for (const item of consideration) {
        if (toMe.includes(item)) continue;
        lines.push({ label: 'Also goes to ' + showAddress(item?.recipient, safeOpts), value: seaportItem(item, safeOpts) });
      }
      if (!toMe.length) {
        lines.push({ label: 'You get', value: 'Nothing' });
        return {
          title: 'Give away your items',
          lines,
          warnings: ['Nothing comes back to you: signing this lets anyone take these items for free. Scam sites ask for this.'],
          danger: true,
        };
      }
      return {
        title: offer.some((o: any) => Number(optBigInt(o?.itemType) ?? -1) >= 2) ? 'List NFTs for sale' : 'Make an offer',
        lines,
        warnings: ['This signature can sell your items at the price above. Check it on a site you trust.'],
        danger: true,
      };
    }

    // Permit2 signature transfers: one signature, and the spender takes the tokens (the most common drainer signature).
    if (primaryType === 'PermitTransferFrom' || primaryType === 'PermitWitnessTransferFrom' || primaryType === 'PermitBatchTransferFrom') {
      const permitted: any[] = Array.isArray(message.permitted) ? message.permitted : [message.permitted];
      const spenderShow = showAddress(message.spender, safeOpts);
      const lines: PreviewLine[] = [];
      const taken: string[] = [];
      for (const p of permitted) {
        const item = p && typeof p === 'object' ? p : {};
        const token = getToken(item.token, safeOpts);
        const amount = amountOrUnknown(item.amount, token, 2n ** 128n);
        lines.push({ label: 'Token', value: showAddress(item.token, safeOpts) }, { label: 'Amount', value: amount });
        taken.push(amount === 'Unlimited' ? 'all your ' + symbolOf(token) : amount);
      }
      lines.push({ label: 'Spender', value: spenderShow }, { label: 'Until', value: untilValue(message.deadline) });
      if (primaryType === 'PermitWitnessTransferFrom' && message.witness !== undefined) flatLines(message.witness, 'witness', lines);
      return {
        title: permitted.length === 1 ? 'Let a site take ' + taken[0] : 'Let a site take several tokens',
        lines,
        warnings: ['Signing this lets ' + spenderShow + ' take ' + taken.join(' and ') + ' from you, without asking again.'],
        danger: true,
      };
    }

    const siteName = domain.name || 'a site';
    // Anything else that looks like a spending permission, or is for the Permit2 contract, is read out but flagged.
    const permitLike = (typeof primaryType === 'string' && /permit/i.test(primaryType))
      || (typeof domain.verifyingContract === 'string' && domain.verifyingContract.toLowerCase() === PERMIT2);
    const SHOWN = 8;
    const allLines: PreviewLine[] = [];
    flatLines(message, '', allLines);
    const lines = allLines.slice(0, SHOWN);
    const hidden = allLines.length - lines.length;
    const warnings: string[] = [];
    if (permitLike) warnings.push("This looks like permission to spend your tokens, and Walnero can't read it fully. Only sign it on a site you trust.");
    if (hidden > 0) {
      lines.push({ label: 'More', value: 'and ' + hidden + ' more field' + (hidden === 1 ? '' : 's') });
      warnings.push('This request has ' + (SHOWN + hidden) + ' fields and only the first ' + SHOWN + ' are shown here. Only sign it on a site you trust.');
    }
    return {
      title: (permitLike ? 'Sign a spending permission from ' : 'Sign a message from ') + siteName,
      lines,
      warnings,
      danger: permitLike,
    };
  } catch {
    return {
      title: 'Sign a message',
      lines: [],
      warnings: ["Walnero can't read this signature request."],
      danger: false,
    };
  }
}
