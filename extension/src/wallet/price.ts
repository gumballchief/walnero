// Every coin's price, for its token screen and the values on Home. Two free public sources, no keys, and nothing about this wallet
// is ever sent, only "what does Monero cost":
//   CoinGecko for the price, the day's change and the market facts (market cap, supply, all-time high, rank).
//   Kraken for the chart, because CoinGecko's free tier stops at one year and Kraken's weekly prices go back to 2016.
// Answers are kept for a minute or two, and the last market is kept on this device so Home can show a value the moment it opens.

export interface Market {
  price: number; change: number; changePct: number; cap: number; capChangePct: number; volume: number;
  high: number; low: number; supply: number; ath: number; athDate: string; rank: number; at: number;
}
export type Range = '1D' | '1W' | '1M' | 'YTD' | 'ALL';
// value is the close; open, high and low come along for the candle view.
export interface Point { time: number; value: number; o?: number; h?: number; l?: number }

// A coin's CoinGecko id. Kraken names the same coins its own way.
export type Coin = string;
const KRAKEN_PAIRS: Record<string, string> = { monero: 'XMRUSD', bitcoin: 'XBTUSD', litecoin: 'LTCUSD', ethereum: 'ETHUSD', solana: 'SOLUSD', tron: 'TRXUSD', tether: 'USDTZUSD', 'usd-coin': 'USDCUSD' };
const COINGECKO = (coin: Coin) => `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(coin)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`;
// No pair, no chart: never fall back to another coin's chart.
const KRAKEN = (coin: Coin) => {
  if (!KRAKEN_PAIRS[coin]) throw new Error("The chart didn't load");
  return `https://api.kraken.com/0/public/OHLC?pair=${KRAKEN_PAIRS[coin]}&interval=`;
};
// The currency prices are shown in (Settings, Currency). CoinGecko answers in any of them; Kraken's candles are in US dollars,
// so charts are scaled by the day's exchange rate. Saved copies are kept per currency so one never shows as another.
let VS = 'usd';
let usdRate = 1; // how many of the chosen currency one US dollar buys, from the latest prices
export function setCurrency(code: string) {
  const vs = code.toLowerCase();
  if (vs === VS) return;
  VS = vs;
  usdRate = 1;
  memo.clear();
}
const suffix = () => (VS === 'usd' ? '' : `-${VS}`);
const KEPT = (coin: Coin) => (coin === 'monero' ? 'walnero-market' : `walnero-market-${coin}`) + suffix();
const DAY = 86400;

const memo = new Map<string, { at: number; value: Promise<any> }>();
function cached<T>(key: string, keepMs: number, load: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < keepMs) return hit.value;
  const value = load();
  memo.set(key, { at: Date.now(), value });
  value.catch(() => memo.delete(key));
  return value;
}

async function getJson(url: string) {
  const response = await fetch(url);
  if (response.status === 429) throw new Error('Prices are busy for a moment');
  if (!response.ok) throw new Error("Prices didn't load");
  return response.json();
}

// Price and the day's change for several coins in ONE request, for Home's rows (the free tier turns away bursts, so asking
// coin by coin fails once there are more than a few). The full market facts load only for the coin that's open.
export interface Quote { price: number; changePct: number; change: number }
const QUOTES_KEPT = () => 'walnero-quotes' + suffix();
export function lastQuotes(): Record<string, Quote> {
  try { return JSON.parse(localStorage.getItem(QUOTES_KEPT()) ?? '{}'); } catch { return {}; }
}
export function quotes(ids: string[]): Promise<Record<string, Quote>> {
  const list = [...new Set(ids)].sort();
  return cached(`quotes-${VS}-${list.join(',')}`, 90_000, async () => {
    const vs = VS;
    const data = await getJson(`https://api.coingecko.com/api/v3/simple/price?ids=${list.map(encodeURIComponent).join(',')}&vs_currencies=${vs === 'usd' ? 'usd' : `usd,${vs}`}&include_24hr_change=true`);
    const out: Record<string, Quote> = {};
    for (const id of list) {
      const row = data?.[id];
      if (!row || typeof row[vs] !== 'number') continue;
      if (typeof row.usd === 'number' && row.usd > 0) usdRate = row[vs] / row.usd;
      const changePct = Number(row[`${vs}_24h_change`]) || 0;
      out[id] = { price: row[vs], changePct, change: row[vs] - row[vs] / (1 + changePct / 100) };
    }
    try { localStorage.setItem(QUOTES_KEPT(), JSON.stringify({ ...lastQuotes(), ...out })); } catch { /* private window */ }
    return out;
  });
}

export function lastMarket(coin: Coin = 'monero'): Market | null {
  try { return JSON.parse(localStorage.getItem(KEPT(coin)) ?? 'null'); } catch { return null; }
}

export function market(coin: Coin = 'monero'): Promise<Market> {
  return cached(`market-${VS}-${coin}`, 90_000, async () => {
    const vs = VS;
    const m = (await getJson(COINGECKO(coin))).market_data;
    if (typeof m.current_price?.[vs] !== 'number') throw new Error("Prices didn't load");
    if (m.current_price.usd > 0) usdRate = m.current_price[vs] / m.current_price.usd;
    const out: Market = {
      price: m.current_price[vs], change: m.price_change_24h_in_currency?.[vs] ?? 0,
      changePct: m.price_change_percentage_24h_in_currency?.[vs] ?? m.price_change_percentage_24h ?? 0,
      cap: m.market_cap[vs], capChangePct: m.market_cap_change_percentage_24h ?? 0, volume: m.total_volume[vs],
      high: m.high_24h[vs], low: m.low_24h[vs], supply: m.circulating_supply, ath: m.ath[vs], athDate: m.ath_date[vs],
      rank: m.market_cap_rank ?? 0, at: Date.now(),
    };
    try { localStorage.setItem(KEPT(coin), JSON.stringify(out)); } catch { /* private window: just don't keep it */ }
    return out;
  });
}

// How each range is drawn from Kraken's candles. Kraken returns the latest 720 of a size, so each size covers its range.
const RANGES: Record<Range, { minutes: number; from: () => number }> = {
  '1D': { minutes: 5, from: () => Date.now() / 1000 - DAY },
  '1W': { minutes: 30, from: () => Date.now() / 1000 - 7 * DAY },
  '1M': { minutes: 240, from: () => Date.now() / 1000 - 30 * DAY },
  YTD: { minutes: 1440, from: () => Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000 },
  ALL: { minutes: 10080, from: () => 0 },
};

export function chart(range: Range, coin: Coin = 'monero'): Promise<Point[]> {
  const { minutes, from } = RANGES[range];
  return cached(`chart-${VS}-${coin}-${range}`, range === '1D' ? 60_000 : 300_000, async () => {
    // Another currency: learn today's rate first if no price has come in yet (the open coin's price, one request).
    if (VS !== 'usd' && usdRate === 1) await market(coin).catch(() => {});
    if (VS !== 'usd' && usdRate === 1) throw new Error("The chart didn't load");
    const rate = VS === 'usd' ? 1 : usdRate;
    const data = await getJson(KRAKEN(coin) + minutes);
    if (data.error?.length) throw new Error("The chart didn't load");
    const rows: any[][] = Object.entries(data.result).find(([key]) => key !== 'last')?.[1] as any[][] ?? [];
    const start = from();
    return rows.filter((row) => row[0] >= start).map((row) => ({ time: Number(row[0]), value: Number(row[4]) * rate, o: Number(row[1]) * rate, h: Number(row[2]) * rate, l: Number(row[3]) * rate }));
  });
}
