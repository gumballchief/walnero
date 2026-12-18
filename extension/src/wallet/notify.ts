export interface SnapTx { asset: string; hash: string; incoming: boolean; amount: string; confirmed: boolean; failed?: boolean; time: number }
export interface SnapAsset { id: string; ticker: string; name: string; balance: string; price?: number }
export interface SnapNft { key: string; name: string; collection: string }
export interface Snapshot { at: number; assets: SnapAsset[]; txs: SnapTx[]; nfts: SnapNft[] }
export interface NotifyPrefs { received: boolean; sent: boolean; failed: boolean; nfts: boolean; prices: boolean; hideAmounts: boolean; priceMovePct: number }
export interface Note { id: string; kind: 'received' | 'sent' | 'failed' | 'nft' | 'price'; asset?: string; title: string; body: string; at: number }
export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = { received: true, sent: true, failed: true, nfts: true, prices: true, hideAmounts: false, priceMovePct: 10 };

function formatUsd(price: number): string {
  if (price < 1) {
    return '$' + price.toPrecision(3);
  }
  const fixed = price.toFixed(2);
  const parts = fixed.split('.');
  const intPart = parts[0] ?? '';
  const fracPart = parts[1] || '00';
  let grouped = '';
  let rest = intPart;
  while (rest.length > 3) {
    grouped = ',' + rest.slice(-3) + grouped;
    rest = rest.slice(0, -3);
  }
  grouped = rest + grouped;
  return '$' + grouped + '.' + fracPart;
}

export function diffNotes(prev: Snapshot | null, next: Snapshot, prefs: NotifyPrefs, seen: Set<string>): Note[] {
  if (prev === null || prev === undefined) return [];
  if (!next || typeof next !== 'object') return [];

  const notes: Note[] = [];
  const at: number = typeof next.at === 'number' ? next.at : 0;

  const nextAssets: SnapAsset[] = Array.isArray(next.assets) ? next.assets : [];
  const nextTxs: SnapTx[] = Array.isArray(next.txs) ? next.txs : [];
  const nextNfts: SnapNft[] = Array.isArray(next.nfts) ? next.nfts : [];
  const prevAssets: SnapAsset[] = Array.isArray(prev.assets) ? prev.assets : [];
  const prevTxs: SnapTx[] = Array.isArray(prev.txs) ? prev.txs : [];
  const prevNfts: SnapNft[] = Array.isArray(prev.nfts) ? prev.nfts : [];

  const p: NotifyPrefs = prefs || DEFAULT_NOTIFY_PREFS;

  function tickerFor(assetId: string): string {
    for (const a of nextAssets) {
      if (a && a.id === assetId && a.ticker) return a.ticker;
    }
    return typeof assetId === 'string' ? assetId.toUpperCase() : String(assetId ?? '').toUpperCase();
  }

  function amountText(tx: SnapTx): string {
    const ticker = tickerFor(tx.asset);
    if (p.hideAmounts) return 'some ' + ticker;
    return (tx.amount ?? '') + ' ' + ticker;
  }

  function push(note: Note): void {
    if (seen) {
      if (seen.has(note.id)) return;
      seen.add(note.id);
    }
    notes.push(note);
  }

  function prevTxFor(tx: SnapTx): SnapTx | undefined {
    for (const t of prevTxs) {
      if (t && t.asset === tx.asset && t.hash === tx.hash) return t;
    }
    return undefined;
  }

  // received
  if (p.received) {
    for (const tx of nextTxs) {
      if (!tx) continue;
      if (tx.incoming !== true) continue;
      if (tx.failed === true) continue;
      const prevTx = prevTxFor(tx);
      if (prevTx) continue;
      const id = 'recv:' + tx.asset + ':' + tx.hash;
      if (seen && seen.has(id)) continue;
      push({
        id,
        kind: 'received',
        asset: tx.asset,
        title: 'Received ' + amountText(tx),
        body: tx.confirmed ? 'It is in your wallet.' : 'On the way. It will be ready to spend in a few minutes.',
        at,
      });
    }
  }

  // sent
  if (p.sent) {
    for (const tx of nextTxs) {
      if (!tx) continue;
      if (tx.incoming !== false) continue;
      if (tx.failed === true) continue;
      if (tx.confirmed !== true) continue;
      const prevTx = prevTxFor(tx);
      if (prevTx && prevTx.confirmed === true) continue;
      if (prevTx && prevTx.confirmed !== false) {
        // Spec: in prev either missing or confirmed false.
        // If confirmed is something other than false/true, treat as not confirmed only if falsy?
        // To stay literal, only allow missing or explicitly false.
        // However undefined should be considered not confirmed.
        if (prevTx.confirmed !== undefined) continue;
      }
      const id = 'sent:' + tx.asset + ':' + tx.hash;
      if (seen && seen.has(id)) continue;
      push({
        id,
        kind: 'sent',
        asset: tx.asset,
        title: 'Sent ' + amountText(tx),
        body: 'Your payment is confirmed.',
        at,
      });
    }
  }

  // failed
  if (p.failed) {
    for (const tx of nextTxs) {
      if (!tx) continue;
      if (tx.incoming !== false) continue;
      if (tx.failed !== true) continue;
      const prevTx = prevTxFor(tx);
      if (prevTx && prevTx.failed === true) continue;
      const id = 'fail:' + tx.asset + ':' + tx.hash;
      if (seen && seen.has(id)) continue;
      push({
        id,
        kind: 'failed',
        asset: tx.asset,
        title: 'Payment failed',
        body: amountText(tx) + " didn't go through. Nothing left your wallet except the network fee.",
        at,
      });
    }
  }

  // nft
  if (p.nfts) {
    for (const nft of nextNfts) {
      if (!nft) continue;
      let exists = false;
      for (const pn of prevNfts) {
        if (pn && pn.key === nft.key) { exists = true; break; }
      }
      if (exists) continue;
      const id = 'nft:' + nft.key;
      if (seen && seen.has(id)) continue;
      push({
        id,
        kind: 'nft',
        title: 'New collectible',
        body: (nft.name ?? '') + ' from ' + (nft.collection ?? ''),
        at,
      });
    }
  }

  // price
  if (p.prices) {
    const threshold = typeof p.priceMovePct === 'number' ? p.priceMovePct : 10;
    for (const asset of nextAssets) {
      if (!asset) continue;
      const nextPrice = asset.price;
      if (typeof nextPrice !== 'number' || !(nextPrice > 0)) continue;
      let prevAsset: SnapAsset | undefined;
      for (const pa of prevAssets) {
        if (pa && pa.id === asset.id) { prevAsset = pa; break; }
      }
      if (!prevAsset) continue;
      const prevPrice = prevAsset.price;
      if (typeof prevPrice !== 'number' || !(prevPrice > 0)) continue;
      const pct = ((nextPrice - prevPrice) / prevPrice) * 100;
      if (!(Math.abs(pct) >= threshold)) continue;
      const day = Math.floor(at / 86400);
      const id = 'price:' + asset.id + ':' + day + ':' + (pct > 0 ? 'up' : 'down');
      if (seen && seen.has(id)) continue;
      const ticker = asset.ticker ? asset.ticker : (typeof asset.id === 'string' ? asset.id.toUpperCase() : String(asset.id ?? '').toUpperCase());
      push({
        id,
        kind: 'price',
        asset: asset.id,
        title: ticker + (pct > 0 ? ' is up ' : ' is down ') + Math.abs(pct).toFixed(1) + '%',
        body: 'Now ' + formatUsd(nextPrice),
        at,
      });
    }
  }

  return notes;
}
