import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import QRCode from 'qrcode';
import { CandlestickSeries, ColorType, createChart, CrosshairMode, LineSeries, LineStyle, LineType, type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp, TrackingModeExitMode } from 'lightweight-charts';
import { call, type FirstView } from '@/wallet/client';
import { chooseLanguage, language, LANGUAGES, t } from '@/i18n';
import { CURRENCIES, formatMoney, isCurrency } from '@/wallet/fiat';
import { parsePayment } from '@/wallet/payuri';
import { formatUnits } from '@/dapp/ethpreview';
import { MAINNET, NETWORK, NETWORK_NAME, NETWORK_WORDS } from '@/wallet/network';
import { looksLikeAlias, type Alias } from '@/wallet/openalias';
import { chart as loadChart, lastMarket, lastQuotes, market as loadMarket, quotes as loadQuotes, setCurrency as setPriceCurrency, type Market, type Point, type Quote, type Range } from '@/wallet/price';

type View = 'addresses' | 'notes' | 'approve' | 'loading' | 'welcome' | 'create' | 'seed' | 'restore' | 'locked' | 'faceid' | 'home' | 'activity' | 'names' | 'settings' | 'receive' | 'send' | 'sent' | 'swap' | 'token' | 'tx' | 'manage' | 'coin' | 'coinreceive' | 'coinsend' | 'addtoken' | 'nfts' | 'nft';
interface SavedName { name: string; address: string }
interface SentInfo { hash: string; amount: string; fee: string; to: string; ticker?: string; feeTicker?: string; time?: string; explorer?: string; explorerName?: string }
interface Tx { hash: string; incoming: boolean; amount: string; confirmations: number; confirmed: boolean; time: number; fee?: string; height?: number; to?: string[]; on?: string; self?: boolean; failed?: boolean; asset?: string; chain?: string; ticker?: string; explorer?: string }
interface WalletInfo { id: string; label: string; address: string; created: number; viewOnly?: boolean }
interface WalletList { active: string; list: WalletInfo[]; canAdd?: boolean }
interface KeyInfo { label: string; address: string; viewKey: string; spendKey: string; restoreHeight: number; viewOnly?: boolean }
// XMRScan only covers real Monero, so the test network uses xmrchain's stagenet explorer. Opening either tells that site
// which transaction you looked up, which the transaction screen says next to the link.
const explorerUrl = (hash: string) => (MAINNET ? `https://xmrscan.org/tx/${hash}` : `https://stagenet.xmrchain.net/tx/${hash}`);
const icon = (name: string) => <i className="ic" style={{ ['--u' as string]: `url(/icons/${name}.svg)` }} />;
// Money in the currency picked in Settings (US dollars until then). Tiny amounts keep three digits so they don't read as 0.
let CURRENCY = 'USD';
const usd = (n: number) => (n !== 0 && Math.abs(n) < 0.01 ? formatMoney(n, CURRENCY) : new Intl.NumberFormat('en-US', { style: 'currency', currency: CURRENCY }).format(Number.isFinite(n) ? n : 0));
const signedUsd = (n: number) => `${n < 0 ? '-' : '+'}${usd(Math.abs(n))}`;
const pct = (n: number) => `${n < 0 ? '' : '+'}${n.toFixed(2)}%`;
const compactUsd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: CURRENCY, notation: 'compact', maximumFractionDigits: 2 }).format(n);
const when = (seconds: number) => new Date(seconds * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
// The whole amount on the transaction screen: every digit that isn't a trailing zero, at least four.
const exact = (xmr: string) => { const [w, f = ''] = xmr.split('.'); return `${w}.${f.replace(/0+$/, '').padEnd(4, '0')}`; };
// How many blocks settle a payment: Monero 10, Bitcoin 3, Litecoin 6, Ethereum 12; Solana is final at "finalized".
const CONFIRMS: Record<string, number> = { btc: 3, ltc: 6, eth: 12, sol: 32, trx: 19 };
const needed = (t: Tx) => (t.chain ? CONFIRMS[t.chain] ?? 1 : 10);
const txStatus = (tx: Tx) => (!tx.confirmed ? t('Waiting for a block') : tx.confirmations >= needed(tx) ? t('Confirmed') : t('{0} of {1} checks', [tx.confirmations, needed(tx)]));
// Each network's fee is paid in its own coin, even when the payment moves a token (sending USDT on Ethereum costs ETH).
const FEE_COIN: Record<string, string> = { btc: 'BTC', ltc: 'LTC', eth: 'ETH', sol: 'SOL', trx: 'TRX' };

const trim4 = (xmr: string) => { const [w, f = ''] = xmr.split('.'); return `${w}.${f.padEnd(4, '0').slice(0, 4)}`; };
const isZero = (xmr: string) => /^0(\.0*)?$/.test(xmr);
const shownLabel = (l?: string) => (l === 'Main wallet' ? t('Main wallet') : l === 'Test wallet' ? t('Test wallet') : l ?? '');
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// The tokens. Monero is the wallet's own coin. Bitcoin comes from the same 12 words (wallet/btc.ts), so only 12-word wallets
// have it. Amounts: Monero shows four decimals, Bitcoin every digit that matters (a few cents can be 0.00000100 BTC).
interface CoinInfo { key: string; name: string; ticker: string; logo: string; network: string; about: string; maxSupply: string; explorer: (hash: string) => string; explorerName: string; testNote: string; amount: (n: string) => string; settle: string }
const XMR_COIN: CoinInfo = {
  key: 'monero', name: 'Monero', ticker: 'XMR', logo: '/coins/xmr.png', network: MAINNET ? 'Monero' : 'Monero test network', maxSupply: t("No hard cap"),
  about: t("Monero is private digital cash. Who paid whom, and how much, stays hidden on its blockchain, so every coin is worth the same as any other."),
  explorer: (hash) => explorerUrl(hash), explorerName: MAINNET ? t("XMRScan") : t("the test explorer"), testNote: t("Real Monero's price. Test coins have no value."), amount: (n) => trim4(n), settle: t("about 2 minutes"),
};
// What the engine lists for each other coin (wallet/assets.ts), and the facts only the screens need.
interface AssetInfo { id: string; chain: string; name: string; ticker: string; decimals: number; token?: string; native: boolean; logo: string; custom?: boolean; listed?: boolean; available: boolean; why: string; shown: boolean; enabled: boolean; set: boolean | null; ready: boolean; balance: string; pending: string; syncing: boolean; error: string; network: string }
const ASSET_FACTS: Record<string, { gecko: string; about: string; maxSupply: string }> = {
  btc: { gecko: 'bitcoin', maxSupply: t("21M BTC"), about: t("Bitcoin is the first cryptocurrency and the biggest. Unlike Monero, its payments and balances are public: anyone who knows an address can follow the money.") },
  ltc: { gecko: 'litecoin', maxSupply: t("84M LTC"), about: t("Litecoin is one of the oldest cryptocurrencies, a lighter and faster cousin of Bitcoin. Like Bitcoin's, its payments are public.") },
  eth: { gecko: 'ethereum', maxSupply: t("No hard cap"), about: t("Ethereum runs apps and tokens like USDT and USDC. Its payments are public, and each one pays a network fee in ETH.") },
  sol: { gecko: 'solana', maxSupply: t("No hard cap"), about: t("Solana is a fast network with tiny fees and its own tokens. Its payments are public.") },
  'usdt-eth': { gecko: 'tether', maxSupply: t("No hard cap"), about: t("Tether (USDT) is a dollar stablecoin, here on Ethereum. Sending it costs a network fee in ETH, so keep a little ETH too.") },
  'usdc-eth': { gecko: 'usd-coin', maxSupply: t("No hard cap"), about: t("USD Coin (USDC) is Circle's dollar stablecoin, here on Ethereum. Sending it costs a network fee in ETH, so keep a little ETH too.") },
  'usdc-sol': { gecko: 'usd-coin', maxSupply: t("No hard cap"), about: t("USD Coin (USDC) is Circle's dollar stablecoin, here on Solana. Fees are paid in SOL, a tiny amount.") },
  'usdt-sol': { gecko: 'tether', maxSupply: t("No hard cap"), about: t("Tether (USDT) is a dollar stablecoin, here on Solana. Fees are paid in SOL, a tiny amount.") },
  trx: { gecko: 'tron', maxSupply: t("No hard cap"), about: t("Tron is a fast network best known for carrying most of the USDT people send each other. Its payments are public.") },
  'usdt-trx': { gecko: 'tether', maxSupply: t("No hard cap"), about: t("Tether (USDT) on Tron, the most used way to send USDT. Sending it burns some TRX for the network, so keep a few TRX too.") },
};
const EXPLORER_NAMES: Record<string, string> = { btc: 'mempool.space', ltc: t("Litecoin Space"), eth: t("Etherscan"), sol: t("Solscan"), trx: t("Tronscan") };
// Every digit that matters, at least two and at most eight after the point (ETH has 18, which nobody reads).
const coinAmount = (n: string) => { const [w, f = ''] = String(n).split('.'); const kept = f.slice(0, 8).replace(/0+$/, ''); return `${w}.${kept.padEnd(2, '0')}`; };
const btcAmount = coinAmount;
const assetCoin = (a: AssetInfo): CoinInfo => {
  const facts = ASSET_FACTS[a.id] ?? { gecko: '', about: '', maxSupply: '' };
  return {
    key: facts.gecko, name: a.name, ticker: a.ticker, logo: a.logo ? `/coins/${a.logo}.png` : '', network: a.network, about: facts.about, maxSupply: facts.maxSupply,
    explorer: () => '', explorerName: EXPLORER_NAMES[a.chain] ?? t("the explorer"), testNote: t("Real {0}'s price. Test coins have no value.", [a.name]), amount: coinAmount, settle: '',
  };
};
// A coin's picture: its real logo, or for a token someone added (no logo of our own), a plain coins glyph.
const CoinPic = ({ src }: { src: string }) => (src ? <img src={src} alt="" /> : <span className="coinph">{icon('coins')}</span>);
interface NftInfo { chain: string; contract: string; tokenId: string; name: string; collection: string; image: string | null; standard: string; amount: string; description: string }
// Whether a coin shows on Home: the switch in Manage tokens wins straight away, before the engine's next answer.
const visible = (a: AssetInfo, prefs: Prefs) => { const set = prefs.tokens?.[a.id]; return set === false ? false : set === true ? true : a.shown; };
// The Manage tokens switch: on unless switched off.
const switchedOn = (a: AssetInfo, prefs: Prefs) => { const set = prefs.tokens?.[a.id]; return typeof set === 'boolean' ? set : a.enabled; };
// A token's chain, as a small badge on its icon (like Phantom), so USDC on Ethereum and on Solana can't be mixed up.
const CHAIN_LOGO: Record<string, string> = { eth: 'eth', sol: 'sol', trx: 'trx', btc: 'btc', ltc: 'ltc' };
const TokenPic = ({ a }: { a: AssetInfo }) => (
  <span className="tpic"><CoinPic src={a.logo ? `/coins/${a.logo}.png` : ''} />{!a.native && CHAIN_LOGO[a.chain] && <img className="cbadge" src={`/coins/${CHAIN_LOGO[a.chain]}.png`} alt={a.network} />}</span>
);
// Much of the world writes 1,5 for 1.5: one comma and no dot is the decimal point. With a dot there, commas are thousands.
// Every amount box goes through this, so "1,5" can never become 15.
const commaAsPoint = (v: string) => (v.includes('.') ? v.replace(/,/g, '') : v.match(/,/g)?.length === 1 ? v.replace(',', '.') : v.replace(/,/g, ''));
const typedAmount = (raw: string, decimals: number) => {
  let v = commaAsPoint(raw.trim());
  v = v.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
  return v.replace(new RegExp(`^(\\d*\\.\\d{0,${decimals}}).*$`), '$1');
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// The iPhone app build (vite.app.config.ts). There the keypad replaces the system keyboard, and pasting gets its own button.
const PHONE = Boolean(import.meta.env.VITE_PHONE);

// Face ID, in the iPhone app only. The password sits in the iOS Keychain behind Face ID (ios/Walnero/Secure.swift). iOS gives
// Face ID two tries, then its sheet offers "Use Password" and the lock screen falls back to typing.
interface Bio { available: boolean; kind: string; enabled: boolean; asked: boolean }
const secure: { postMessage(body: unknown): Promise<any> } | undefined = PHONE ? (globalThis as any).webkit?.messageHandlers?.secure : undefined;
// Each network's wallet has its own password, so each has its own saved copy (the slot).
const bio = {
  status: async (): Promise<Bio | null> => (secure ? secure.postMessage({ op: 'status', slot: NETWORK_NAME }) : null),
  enable: async (password: string): Promise<{ ok: boolean; error?: string }> => secure!.postMessage({ op: 'enable', password, slot: NETWORK_NAME }),
  unlock: async (): Promise<{ password?: string; error?: string }> => secure!.postMessage({ op: 'unlock', slot: NETWORK_NAME }),
  disable: async () => { await secure?.postMessage({ op: 'disable', slot: NETWORK_NAME }); },
  asked: async () => { await secure?.postMessage({ op: 'asked', slot: NETWORK_NAME }); },
};

// The iPhone app's own side (ios/Walnero/AppBridge.swift): switching networks, and free test coins.
const appBridge: { postMessage(body: unknown): Promise<any> } | undefined = PHONE ? (globalThis as any).webkit?.messageHandlers?.app : undefined;
// The Android app runs the same phone screens (its bridge script sets this before anything else runs).
const ANDROID = PHONE && (globalThis as any).__walneroPlatform === 'android';

// A notification's words in the chosen language (the engine writes them in English, src/wallet/notify.ts).
function noteText(n: { kind: string; title: string; body: string }) {
  const rest = (prefix: string) => (n.title.startsWith(prefix) ? n.title.slice(prefix.length) : n.title);
  if (n.kind === 'received') return { title: t('Received {0}', [rest('Received ')]), body: t(n.body) };
  if (n.kind === 'sent') return { title: t('Sent {0}', [rest('Sent ')]), body: t(n.body) };
  if (n.kind === 'failed') return { title: t('Payment failed'), body: t("{0} didn't go through. Nothing left your wallet except the network fee.", [n.body.split(" didn't go through")[0] ?? '']) };
  if (n.kind === 'nft') return { title: t('New collectible'), body: n.body };
  return { title: n.title, body: n.body };
}
// On iPhone the engine runs in this same page: its notifications go to iOS from here, in the chosen language.
if (PHONE && appBridge) (globalThis as any).chrome?.runtime?.onMessage?.addListener((m: any) => {
  if (m?.target !== 'host' || m.event !== 'notify' || !Array.isArray(m.notes)) return;
  for (const n of m.notes) { const x = noteText(n); appBridge.postMessage({ op: 'notify', id: String(n.id), title: x.title, body: x.body }).catch(() => {}); }
});
const CHAIN_WORDS: Record<string, string> = { xmr: 'Monero', btc: 'Bitcoin', ltc: 'Litecoin', eth: 'Ethereum', sol: 'Solana', trx: 'Tron' };
/** The camera, on iPhone: the text of the first QR code it sees, or '' if closed. */
const scanQR = async (): Promise<string> => { const r = await appBridge?.postMessage({ op: 'scanQR' }); return r?.ok && typeof r.text === 'string' ? r.text : ''; };
const switchNet = (net: 'mainnet' | 'stagenet') => appBridge?.postMessage({ op: 'setNet', net });
const APP_VERSION = (import.meta.env.VITE_VERSION as string) || '0.19.2';
interface NotifyPrefs { received: boolean; sent: boolean; failed: boolean; nfts: boolean; system: boolean }
interface Prefs { autoLock: number; fastOpen: boolean; hidden: boolean; timings: boolean; prices: boolean; btc: boolean; tokens: Record<string, boolean | null>; currency: string; notify: NotifyPrefs }
const DEFAULT_PREFS: Prefs = { autoLock: 15, fastOpen: true, hidden: false, timings: false, prices: true, btc: true, tokens: {}, currency: 'USD', notify: { received: true, sent: true, failed: true, nfts: true, system: true } };
const STARS = '*****';
// "balance 1.3 s, up to date 3.5 s". A brand-new wallet has nothing to catch up, so it only has the second number.
const speedText = (sp: any) => [sp.balance != null && `balance ${sp.balance} s`, sp.live != null ? `up to date ${sp.live} s` : 'still opening', sp.fast === false && sp.balance != null && 'normal sync'].filter(Boolean).join(', ');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const TONES = ['#181F2D', '#151A27', '#111622', '#0E131D', '#0C101A', '#0A0D16'];
// Where the lock screen's W was when you unlocked, so it can travel up into Home's header.
let flyFrom: DOMRect | null = null;

// The art plate behind each screen (round 18): the light plates for moments, the soft ones behind lists and forms.
const ART: Partial<Record<View, string>> = {
  loading: 'bloom', welcome: 'bands-twin', create: 'chrome-lock-twin-soft', seed: 'chrome-twin-soft', restore: 'swoop-twin-soft', locked: 'chrome-lock-twin',
  faceid: 'beam-twin', home: 'pleats-twin-soft', activity: 'swoop-twin-soft', names: 'chrome-twin-soft', settings: 'swoop-twin-soft', receive: 'beam-twin',
  coinreceive: 'beam-twin', addresses: 'beam-twin', send: 'pleats-twin-flip', coinsend: 'pleats-twin-flip', sent: 'bloom', swap: 'swoop-twin-soft', token: 'chrome-twin-soft',
  coin: 'chrome-twin-soft', tx: 'bloom', manage: 'pleats-twin-soft', addtoken: 'pleats-twin-soft', nfts: 'chrome-twin-soft', nft: 'chrome-twin-soft', approve: 'swoop-twin-soft',
  notes: 'swoop-twin-soft', scan: 'swoop-twin-soft',
};

// Digits sit on reels. On the first Home of each open they start at zero and roll into place, one column after another.
function Reels({ value, rollIn = false }: { value: string; rollIn?: boolean }) {
  const [ready, setReady] = useState(!rollIn);
  useEffect(() => {
    if (ready) return;
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setReady(true)); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [ready]);
  const [whole, cents = ''] = value.split('.');
  let n = 0;
  const col = (c: string, key: string) => {
    if (!/\d/.test(c)) return <span key={key} className={/[,.\s'’]/.test(c) ? undefined : 'cur'}>{c}</span>;
    const at = n++;
    return <span className="d" key={key}><i>{c}</i><span className="reel" style={{ transform: `translateY(calc(var(--rh, 66px) * ${-(ready ? Number(c) : 0)}))`, transitionDelay: rollIn ? `${at * 40}ms` : undefined }}>{'0123456789'.split('').map((d) => <span key={d}>{d}</span>)}</span></span>;
  };
  return <>{whole.split('').map((c, i) => col(c, `w${whole.length - i}`))}{cents && <span className="cents"><span>.</span>{cents.split('').map((c, i) => col(c, `c${i}`))}</span>}</>;
}

function Slide({ onDone, label }: { onDone: () => void; label: string }) {
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(86);
  const drag = useRef<number | null>(null);
  const move = (e: ReactPointerEvent) => {
    if (drag.current === null || !track.current) return;
    const max = track.current.clientWidth;
    const next = Math.min(max, Math.max(86, 86 + e.clientX - drag.current));
    setWidth(next);
    if (next >= max * 0.94) { drag.current = null; setWidth(max); onDone(); }
  };
  return (
    <div className="slide" ref={track} data-testid="slide" onPointerMove={move} onPointerUp={() => { if (drag.current !== null) { drag.current = null; setWidth(86); } }}>
      <div className="tip" style={{ opacity: 1 - (width - 86) / 200 }}>{label}</div>
      <div className="fill" style={{ transform: `translateX(calc(${width}px - 100%))`, transition: drag.current === null ? 'transform .3s' : 'none' }} onPointerDown={(e) => { drag.current = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); }}>{icon('arrow-right')}</div>
    </div>
  );
}

const Fold = ({ items, cols }: { items: { label: string; onClick?: () => void; hit?: boolean; disabled?: boolean; id?: string; ic?: string }[]; cols: string }) => (
  <div className="fold" style={{ gridTemplateColumns: cols }}>
    {items.map((b, k) => <button key={b.label} data-testid={b.id} className={`sk ${b.hit ? 'hit' : ''}`} style={{ ['--k' as string]: k }} disabled={b.disabled} onClick={b.onClick}><span>{b.ic && icon(b.ic)}{b.label}</span></button>)}
  </div>
);

// The header and the tab bar live outside App so they aren't rebuilt on every refresh, which would restart their motion. The
// back button is type="button" so Return in a form's field never counts as tapping Back.
const GoContext = createContext<(v: View, tone?: 'mid' | 'black') => void>(() => {});
function Head({ title = MAINNET ? t('Main wallet') : t('Test wallet'), back, onBack }: { title?: ReactNode; back?: View; onBack?: () => void }) {
  const go = useContext(GoContext);
  return (
    <div className="head">
      {back || onBack
        ? <button type="button" data-testid="back" className="back" aria-label={t("Back")} onClick={() => (onBack ? onBack() : go(back!))}>{icon('caret-left')}</button>
        : <img src="/brand/w-white.png" alt="" />}
      <span>{title}</span>
    </div>
  );
}
const TABS = [['home', 'wallet', t('Wallet')], ['activity', 'clock-counter-clockwise', t('Activity')], ['names', 'at', t('Names')], ['settings', 'gear-six', t('Settings')]] as const;
function Nav({ view, onPick, dot }: { view: View; onPick: (v: View) => void; dot: boolean }) {
  return (
    <nav>
      {TABS.map(([v, i, l]) => (
        <button key={v} data-testid={`tab-${v}`} className={view === v ? 'on' : ''} onClick={() => onPick(v)}>
          {icon(i)}{l}{v === 'activity' && dot && <i className="dot" data-testid="activity-dot" />}
        </button>
      ))}
    </nav>
  );
}

// Plain words for where the wallet is. The saved balance is on screen for all of these.
function syncLabel(home: any): string {
  if (!home) return t('Opening');
  if (home.full?.running) return home.percent > 0 ? t('Full check {0}%', [Math.floor(home.percent * 100)]) : t('Full check starting');
  if (home.synced) return t('Up to date');
  switch (home.phase) {
    case 'checking': {
      const days = Math.max(1, Math.round((home.checked?.blocks ?? 0) / 720));
      return home.checked?.total ? (days === 1 ? t('Checking for new payments') : t('Checking {0} days', [days])) : t('Checking');
    }
    case 'applying': case 'finishing': return home.firstOpen ? t('Setting up') : t('Almost there');
    case 'slow': return t('Catching up {0}%', [Math.floor(home.percent * 100)]);
    case 'offline': return t('Offline');
    case 'failed': return t("Couldn't open");
    default: return t('Checking');
  }
}
function syncShare(home: any): number {
  if (home.synced) return 1;
  if (home.phase === 'slow') return home.percent;
  if (home.phase === 'checking' && home.checked?.total) return (home.checked.done / home.checked.total) * 0.9;
  return home.phase === 'applying' || home.phase === 'finishing' ? 0.95 : 0;
}

export default function App({ first }: { first: FirstView }) {
  // A shop's payment link (monero: on a checkout page) fills Send once. It's dropped after paying and whenever Send is opened
  // another way, so it can never come back with its old address and amount.
  const [pay, setPay] = useState(first.pay);
  const approving = new URLSearchParams(location.search).has('approve');
  const [view, setView] = useState<View>(first.view === 'home' && approving ? 'approve' : first.view === 'home' && pay ? 'send' : first.view);
  const [wiping, setWiping] = useState<{ n: number; tone: 'mid' | 'black' } | null>(null);
  const [scanned, setScanned] = useState<{ address: string; amount?: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [seed, setSeed] = useState('');
  const [sent, setSent] = useState<SentInfo | null>(null);
  const [sendTo, setSendTo] = useState('');
  const [pulse, setPulse] = useState(false);
  const [enterHome, setEnterHome] = useState(true);
  // The name of the wallet that's open, for Home's header.
  const [walletLabel, setWalletLabel] = useState('');
  const loadLabel = useCallback(() => call<WalletList>('wallets').then((r) => setWalletLabel(r.list.find((w) => w.id === r.active)?.label ?? '')).catch(() => {}), []);
  useEffect(() => { if (view === 'home' || view === 'settings') loadLabel(); }, [view, loadLabel]);
  // A wallet was switched or added: the engine has already changed wallets, so drop the old wallet's data and start Home again.
  const onSwitched = () => { setHome(null); setTxs(null); setAssets(null); setCoinTxs(null); setMoreActivity([]); setNfts(null); setEnterHome(true); loadLabel(); go('home'); };
  const [home, setHome] = useState<any>(first.home);
  const [txs, setTxs] = useState<any[] | null>(first.txs);
  const seen = useRef<Set<string> | null>(null);
  // Whether the last unlock was the duress password (the decoy wallet).
  const openedDecoy = useRef(false);
  const [bioState, setBio] = useState<Bio | null>(null);
  const [bioReady, setBioReady] = useState(!secure);
  const [prefs, setPrefsState] = useState<Prefs>({ ...DEFAULT_PREFS, ...(first.prefs ?? {}) });
  CURRENCY = isCurrency(prefs.currency) ? prefs.currency : 'USD';
  setPriceCurrency(CURRENCY);
  const updatePrefs = (change: Partial<Prefs>) => { setPrefsState((was) => ({ ...was, ...change })); call('setPrefs', change).catch(() => {}); };
  const [speed, setSpeed] = useState<any>(null);
  const [faucet, setFaucet] = useState({ busy: false, message: '' });
  // The transaction open on its own screen, and where Back goes. The copy kept here covers it dropping off the list.
  const [txOpen, setTxOpen] = useState<{ tx: Tx; from: View } | null>(null);
  const openTx = (tx: Tx, from: View) => { setTxOpen({ tx, from }); setView('tx'); };
  // The other coins (Bitcoin, Litecoin, Ethereum, Solana and their tokens), the one open on its screen, its payments, and
  // every coin's payments for Activity. Null until the engine answers; available is false on 25-word and view-only wallets.
  const [assets, setAssets] = useState<AssetInfo[] | null>(null);
  const [coinId, setCoinId] = useState('btc');
  const [coinTxs, setCoinTxs] = useState<Tx[] | null>(null);
  const [moreActivity, setMoreActivity] = useState<Tx[]>([]);
  const coin = assets?.find((a) => a.id === coinId) ?? null;
  const tagged = (list: any[]): Tx[] => list.map((t) => { const a = assets?.find((x) => x.id === (t.asset ?? coinId)); return { ...t, asset: a?.id ?? t.asset, chain: a?.chain, ticker: a?.ticker }; });
  const openCoin = (id: string) => { setCoinId(id); setCoinTxs(null); setView('coin'); };
  // Receive's coin row: Monero, then the 12-word coins that are ready. Back from another coin's page returns where you came from.
  const [recvBack, setRecvBack] = useState<View>('coin');
  const [actFilter, setActFilter] = useState<'all' | 'in' | 'out'>('all');
  // What a payment is worth at today's price (Phantom does the same); nothing when prices are off.
  const txValue = (x: Tx): number | null => {
    if (!MAINNET || !prefs.prices) return null;
    const m = x.asset ? marketOf(assets?.find((a) => a.id === x.asset) ?? null) : mkt;
    return m ? Number(x.amount) * m.price : null;
  };
  const payCoins = [{ id: 'xmr', name: t("Monero"), logo: '/coins/xmr.png' }, ...(assets ?? []).filter((a) => a.native && a.ready && a.available).map((a) => ({ id: a.id, name: a.name, logo: `/coins/${a.logo}.png` }))];
  // NFTs on the Ethereum address (12-word wallets), and the one open on its own screen.
  const [nfts, setNfts] = useState<{ available: boolean; list: NftInfo[] } | null>(null);
  const [nftOpen, setNftOpen] = useState<NftInfo | null>(null);
  useEffect(() => {
    if (view !== 'home' && view !== 'nfts') return;
    let live = true;
    call<{ available: boolean; list: NftInfo[] }>('nfts').then((r) => { if (live) setNfts(r); }).catch(() => {});
    return () => { live = false; };
  }, [view]);
  // Monero's price. Starts from the last one this device saw, so Home shows a value straight away.
  const [mkt, setMkt] = useState<Market | null>(() => lastMarket());
  const [mktFailed, setMktFailed] = useState(false);
  useEffect(() => {
    if (!prefs.prices || !(view === 'token' || (MAINNET && ['home', 'tx'].includes(view)))) return;
    let live = true;
    let timer = 0;
    // Every 90 seconds, or 15 after a miss (the free price service turns away bursts for a moment).
    const load = () => loadMarket()
      .then((m) => { if (!live) return; setMkt(m); setMktFailed(false); timer = window.setTimeout(load, 90_000); })
      .catch(() => { if (!live) return; setMktFailed(true); timer = window.setTimeout(load, 15_000); });
    load();
    return () => { live = false; clearTimeout(timer); };
  }, [view, prefs.prices, prefs.currency]);
  const showValue = MAINNET && prefs.prices && mkt != null;
  // Other coins' prices: one request for every coin on Home (price and the day's change), and the full market facts only
  // for the coin that's open. Both start from what this device last saw.
  const [quoteMap, setQuoteMap] = useState<Record<string, Quote>>(() => lastQuotes());
  const [markets, setMarkets] = useState<Record<string, Market>>(() => Object.fromEntries(Object.values(ASSET_FACTS).map((f) => [f.gecko, lastMarket(f.gecko)]).filter(([, m]) => m)));
  const [marketsFailed, setMarketsFailed] = useState(false);
  const quoted = assets ? [...new Set(assets.filter((a) => a.available && (visible(a, prefs) || a.id === coinId)).map((a) => ASSET_FACTS[a.id]?.gecko).filter(Boolean))].sort().join(',') : '';
  useEffect(() => {
    if (!MAINNET || !prefs.prices || !quoted || !['home', 'tx', 'coinsend', 'coin'].includes(view)) return;
    let live = true;
    let timer = 0;
    const load = () => loadQuotes(quoted.split(','))
      .then((q) => { if (!live) return; setQuoteMap((was) => ({ ...was, ...q })); timer = window.setTimeout(load, 90_000); })
      .catch(() => { if (live) timer = window.setTimeout(load, 30_000); });
    load();
    return () => { live = false; clearTimeout(timer); };
  }, [view, prefs.prices, quoted, prefs.currency]);
  const openGecko = coin ? ASSET_FACTS[coin.id]?.gecko ?? '' : '';
  useEffect(() => {
    if (!prefs.prices || view !== 'coin' || !openGecko) return;
    let live = true;
    let timer = 0;
    const load = () => loadMarket(openGecko)
      .then((m) => { if (!live) return; setMarkets((was) => ({ ...was, [openGecko]: m })); setMarketsFailed(false); timer = window.setTimeout(load, 90_000); })
      .catch(() => { if (!live) return; setMarketsFailed(true); timer = window.setTimeout(load, 20_000); });
    load();
    return () => { live = false; clearTimeout(timer); };
  }, [view, prefs.prices, openGecko, prefs.currency]);
  // Price for rows, Send and transactions: the full market when it's loaded, otherwise the quick quote.
  const marketOf = (a: AssetInfo | null): Market | null => {
    if (!a || !MAINNET || !prefs.prices) return null;
    const id = ASSET_FACTS[a.id]?.gecko ?? '';
    return markets[id] ?? (quoteMap[id] ? ({ ...quoteMap[id] } as unknown as Market) : null);
  };
  // Home's big number: everything on Home in the chosen currency, and today's move, from the same prices the rows show.
  const worth = (() => {
    if (!showValue || !home) return null;
    const parts = [{ v: Number(home.balance ?? 0) * mkt!.price, c: mkt!.changePct }];
    for (const a of assets ?? []) {
      if (!a.available || !a.ready || !visible(a, prefs)) continue;
      const m = marketOf(a);
      if (m) parts.push({ v: Number(a.balance) * m.price, c: m.changePct });
    }
    const total = parts.reduce((sum, p) => sum + p.v, 0);
    const day = parts.reduce((sum, p) => sum + (Number.isFinite(p.c) ? p.v - p.v / (1 + p.c / 100) : 0), 0);
    return { total, day, pct: total - day > 0 ? (day / (total - day)) * 100 : 0 };
  })();
  const fullMarketOf = (a: AssetInfo | null) => (a && prefs.prices ? markets[ASSET_FACTS[a.id]?.gecko ?? ''] ?? null : null);
  useEffect(() => {
    if (!['home', 'activity', 'coin', 'tx', 'coinreceive', 'coinsend', 'manage'].includes(view)) return;
    let live = true;
    const tick = async () => {
      try {
        setAssets(await call<AssetInfo[]>('assets'));
        if (view === 'coin') { const list = await call<any[]>('assetTxs', { id: coinId }); if (live) setCoinTxs(list); }
        if (view === 'activity') { const list = await call<any[]>('assetActivity'); if (live) setMoreActivity(list); }
      } catch { /* locked or switching: the Monero poll handles it */ }
    };
    tick();
    const timer = setInterval(tick, 4000);
    return () => { live = false; clearInterval(timer); };
  }, [view, coinId]);
  useEffect(() => { document.body.classList.toggle('testmode', PHONE && !MAINNET); }, []);
  // Free test coins straight into a fresh address of this wallet (test network only).
  const claimFaucet = async () => {
    setFaucet({ busy: true, message: '' });
    try {
      const { address } = await call('receive');
      const r = await appBridge!.postMessage({ op: 'faucet', address });
      setFaucet({ busy: false, message: r?.ok ? t("On its way: {0} test XMR. It shows up in a minute or two.", [Number(r.amount ?? 0.01)]) : r?.message ?? t("The faucet didn't answer.") });
    } catch (e: any) {
      setFaucet({ busy: false, message: String(e?.message ?? e) });
    }
  };
  // The password just typed, held only until the Face ID offer is answered.
  const typedPassword = useRef('');
  useEffect(() => { bio.status().then(setBio).catch(() => {}).finally(() => setBioReady(true)); }, []);
  const offerBio = () => Boolean(bioState?.available && !bioState.enabled && !bioState.asked);

  const go = useCallback((next: View, tone: 'mid' | 'black' = 'mid') => {
    setError('');
    if (reduced()) { setView(next); return; }
    setWiping((w) => ({ n: (w?.n ?? 0) + 1, tone }));
    setTimeout(() => setView(next), 340);
  }, []);

  // The first Home of each open plays the opening, then stays still for tab switches.
  useEffect(() => {
    if (view !== 'home' || !enterHome) return;
    const t = setTimeout(() => setEnterHome(false), 1700);
    return () => clearTimeout(t);
  }, [view, enterHome]);

  // After unlocking, the lock screen's W travels up into the header.
  useLayoutEffect(() => {
    if (view !== 'home') return;
    const w = document.querySelector<HTMLImageElement>('.screen > .head img');
    if (flyFrom && w && !reduced()) {
      const to = w.getBoundingClientRect();
      w.animate([{ transform: `translate(${flyFrom.left - to.left}px, ${flyFrom.top - to.top}px) scale(${flyFrom.width / to.width})` }, { transform: 'none' }], { duration: 640, easing: 'cubic-bezier(.65, 0, .35, 1)' });
    }
    flyFrom = null;
  }, [view]);

  // Activity gets a dot when a payment shows up that you haven't looked at since this popup opened.
  useEffect(() => {
    if (!txs) return;
    if (!seen.current) seen.current = new Set(txs.map((t) => t.hash));
    if (view === 'activity') txs.forEach((t) => seen.current!.add(t.hash));
  }, [txs, view]);
  const dot = Boolean(txs && seen.current && view !== 'activity' && txs.some((t) => !seen.current!.has(t.hash)));

  useEffect(() => {
    if (!pulse || view !== 'home') return;
    const t = setTimeout(() => setPulse(false), 2200);
    return () => clearTimeout(t);
  }, [pulse, view]);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e: any) { setError(String(e?.message ?? e)); } finally { setBusy(false); }
  };

  useEffect(() => {
    if (!['home', 'activity', 'names', 'settings', 'token', 'tx', 'manage', 'coin'].includes(view)) return;
    let live = true;
    const tick = async () => {
      try {
        const [h, a] = await Promise.all([call('home'), call('activity')]);
        if (live) { setHome(h); setTxs(a); }
        if (live && prefs.timings && view === 'home') setSpeed(await call('speed'));
      } catch (e: any) { if (live && /locked/i.test(e.message)) setView('locked'); }
    };
    tick();
    const timer = setInterval(tick, 2500);
    return () => { live = false; clearInterval(timer); };
  }, [view, prefs.timings]);

  // Unread notifications, for the dot on Home's bell.
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (view !== 'home') return;
    const load = () => call<{ unread: number }>('notes').then((r) => setUnread(r.unread)).catch(() => {});
    load();
    const id = setInterval(load, 20000);
    return () => clearInterval(id);
  }, [view]);

  const nav = <Nav view={view} dot={dot} onPick={(v) => { setError(''); setView(v); }} />;

  const finishUnlock = async (password: string, typed: boolean) => {
    const r = await call<{ ok: boolean; bio?: boolean }>('unlock', { password });
    // The duress password opened the decoy wallet: Face ID goes off, so nobody can make you open the real wallet with your
    // face next. It comes back on in Settings, with the real password.
    const duress = r?.bio === false;
    if (duress && PHONE) { await bio.disable().catch(() => {}); setBio(await bio.status().catch(() => null)); }
    // Into or out of the decoy, nothing the other wallet showed (its other coins, collectibles, payments) may stay on screen.
    if (duress !== openedDecoy.current) { setAssets(null); setCoinTxs(null); setMoreActivity([]); setNfts(null); setUnread(0); seen.current = null; }
    openedDecoy.current = duress;
    const [h, a] = await Promise.all([call('home'), call('activity')]);
    setHome(h); setTxs(a); setError('');
    if (typed && !duress && !pay && !approving && offerBio()) { typedPassword.current = password; go('faceid'); return; }
    flyFrom = pay || approving ? null : document.querySelector('.lock-w')?.getBoundingClientRect() ?? null;
    setView(approving ? 'approve' : pay ? 'send' : 'home');
  };
  const unlockWithBio = async (): Promise<boolean> => {
    const kind = bioState?.kind ?? 'Face ID';
    const r = await bio.unlock().catch(() => ({ error: 'failed' }) as { password?: string; error?: string });
    if (r.password) {
      setBusy(true);
      try { await finishUnlock(r.password, false); return true; } catch (e: any) { setError(String(e?.message ?? e)); return false; } finally { setBusy(false); }
    }
    if (r.error === 'changed') { setError(t("{0} changed on this phone. Use your password, then turn it back on in Settings.", [kind])); setBio(await bio.status()); }
    else if (r.error === 'lockout') setError(t("{0} is locked for now. Use your password.", [kind]));
    else if (r.error === 'failed') setError(t("{0} didn't recognize you. Use your password.", [kind]));
    return false;
  };

  return (
    <GoContext.Provider value={go}>
      <div className="artbg" key={ART[view] ?? 'pleats-twin-soft'} style={{ backgroundImage: `url(/art/${ART[view] ?? 'pleats-twin-soft'}.webp)` }} />
      {!MAINNET && !PHONE && <div className="testnet">{t("Test network")}</div>}
      {PHONE && !MAINNET && <div className="netbanner" data-testid="test-banner"><span>{t("Test network. These coins have no value.")}</span><button onClick={() => switchNet('mainnet')}>{t("Switch back")}</button></div>}
      {view === 'loading' && <div className="screen"><div className="center" style={{ alignItems: 'center' }}><img className="big-w" src="/brand/w-sky.png" alt={t("Walnero")} /></div></div>}

      {view === 'welcome' && (
        <div className="screen fr">
          <div className="f-name">Walnero</div>
          <img className="w-big" src="/brand/w-white.png" alt="" />
          <div className="grow" />
          <div className="f-head X">{t("Private by default.")}</div>
          <div className="f-sub">{t("A Monero wallet that keeps your balance, your payments and your keys to yourself.")}</div>
          {error && <div className="error">{error}</div>}
          <div className="two">
            <button className="sk dark" data-testid="create" onClick={() => go('create')}><span>{t("Create a wallet")}</span></button>
            <button className="sk hit" data-testid="restore" onClick={() => go('restore')}><span>{t("I have one")}</span></button>
          </div>
        </div>
      )}

      {view === 'create' && <PasswordScreen busy={busy} error={error} Head={Head} onSubmit={(password) => attempt(async () => { const r = await call('create', { password }); typedPassword.current = password; setSeed(r.seed); go('seed'); })} />}

      {view === 'seed' && (
        <div className="screen">
          <div className="title" style={{ marginTop: 26 }}>{t("Write these down.")}</div>
          <div className="lede">{t("Anyone with these {0} words can take your coins. If you lose them, nobody can get your wallet back, including us.", [wordCount(seed)])}</div>
          <WordGrid words={seed} testid="seed" />
          <div className="grow" />
          <div style={{ paddingBottom: 20 }}><Fold cols="1fr" items={[{ label: t("I wrote them down"), hit: true, id: 'seed-done', onClick: () => { setSeed(''); if (!offerBio()) typedPassword.current = ''; go(offerBio() ? 'faceid' : 'home'); } }]} /></div>
        </div>
      )}

      {view === 'restore' && <RestoreScreen busy={busy} error={error} Head={Head} onSubmit={(source: object, password: string, height?: number) => attempt(async () => { await call('restore', { ...source, password, restoreHeight: height }); if (offerBio()) typedPassword.current = password; go(offerBio() ? 'faceid' : 'home'); })} />}

      {view === 'locked' && bioReady && (
        <LockedScreen busy={busy} error={error} bio={bioState} onBio={unlockWithBio} onSubmit={(password: string) => attempt(() => finishUnlock(password, true))} />
      )}

      {view === 'faceid' && bioState && (
        <div className="screen ready">
          <div className="center">
            <img className="rd-w" src="/brand/w-white.png" alt="" />
            <div className="title X">{t("All set.")}</div>
            <div className="rd-q">{t("Unlock with {0}?", [bioState.kind])}</div>
            <div className="lede">{t("Open Walnero with a glance instead of typing your password. If {0} doesn't recognize you after two tries, you type your password as usual.", [bioState.kind])}</div>
            {error && <div className="error">{error}</div>}
          </div>
          <div style={{ display: 'grid', gap: 9, paddingBottom: 26 }}>
            <Fold cols="1fr" items={[{ label: busy ? t("Turning on") : t("Turn on {0}", [bioState.kind]), hit: true, id: 'faceid-on', disabled: busy, onClick: () => attempt(async () => {
              const r = await bio.enable(typedPassword.current);
              if (!r.ok && r.error === 'cancel') return;
              if (!r.ok) throw new Error(`${bioState.kind} couldn't be turned on. You can try again in Settings.`);
              typedPassword.current = ''; setBio(await bio.status()); go('home');
            }) }]} />
            <Fold cols="1fr" items={[{ label: t("Not now"), id: 'faceid-skip', onClick: () => { typedPassword.current = ''; bio.asked(); setBio({ ...bioState, asked: true }); go('home'); } }]} />
          </div>
        </div>
      )}

      {view === 'home' && (() => {
        const sendOff = !home || home.viewOnly || home.phase === 'slow' || home.phase === 'offline' || home.phase === 'failed' || (home.firstOpen && !home.synced);
        const move = (p: number) => <span className={`mv ${p < 0 ? 'down' : ''}`}>{icon('arrow-up-right')}{Math.abs(p).toFixed(2)}%</span>;
        const acts = [
          { id: 'send', ic: 'arrow-up-right', l: t("Send"), main: true, off: sendOff, on: () => { setSendTo(''); setScanned(null); setPay(null); go('send'); } },
          { id: 'receive', ic: 'arrow-down-left', l: t("Receive"), on: () => go('receive') },
          ...(SWAPS_ON ? [{ id: 'swap', ic: 'arrows-clockwise', l: t("Swap"), on: () => go('swap') }] : []),
          // Scan reads a payment QR with the phone's camera and opens Send with it filled in. The extension has no camera.
          ...(PHONE ? [{ id: 'scan', ic: 'scan', l: t("Scan"), off: sendOff, on: async () => {
            setError('');
            let text = '';
            try { text = await scanQR(); } catch { setError(t("The camera didn't open.")); return; }
            if (!text) return;
            try {
              const req = parsePayment(text);
              if (req.chain !== 'xmr') { setError(t("That QR code is for {0}. Open {0} on Home and scan it there.", [CHAIN_WORDS[req.chain] ?? req.chain])); return; }
              setScanned({ address: req.address, amount: req.amount }); setSendTo(''); setPay(null); go('send');
            } catch (e: any) { setError(t(e.message)); }
          } }] : []),
          ...(SWAPS_ON ? [] : [{ id: 'home-names', ic: 'at', l: t("Names"), on: () => setView('names') }]),
        ];
        return (
        <div className={`screen home ${enterHome ? 'enter' : ''}`}>
          <div className="topbar">
            <button type="button" className="wbtn" data-testid="open-wallets" aria-label={t("Wallets")} onClick={() => setView('settings')}><img src="/brand/w-white.png" alt="" /></button>
            <div className="syncs">{home?.synced ? icon('check') : home?.phase === 'offline' || home?.phase === 'failed' ? null : <i className="spin" />}<span className="sync" data-testid="sync-label">{syncLabel(home)}</span></div>
            <button type="button" className="bellb" data-testid="open-notes" aria-label={t("Notifications")} onClick={() => setView('notes')}>{icon('bell')}{unread > 0 && <i className="bdot" data-testid="notes-dot" />}</button>
          </div>
          {/* Home scrolls like every other screen, so the last coins and Collectibles are never stuck under the tab bar. */}
          <div className="scroll" data-testid="home-scroll">
          <button type="button" className="bl" aria-label={prefs.hidden ? t("Show balance") : t("Hide balance")} onClick={() => updatePrefs({ hidden: !prefs.hidden })}>{showValue ? t("Total balance") : t("Balance")}{icon(prefs.hidden ? 'eye-slash' : 'eye')}</button>
          <button className="bal" data-testid="balance" aria-label={prefs.hidden ? t("Show balance") : t("Hide balance")} onClick={() => updatePrefs({ hidden: !prefs.hidden })}>
            {prefs.hidden ? <span className="stars">{STARS}</span> : worth ? <Reels value={usd(worth.total)} rollIn={enterHome} /> : <><Reels value={trim4(home?.balance ?? '0.0000')} rollIn={enterHome} /><small>{t("XMR")}</small></>}
          </button>
          {worth && !prefs.hidden && (
            <div className={`pnl ${worth.day < 0 ? 'down' : 'up'}`} data-testid="hero-sub">
              <b data-testid="hero-change">{worth.day < 0 ? '-' : '+'}{usd(Math.abs(worth.day))}</b>
              <span className="pp">{icon('arrow-up-right')}{Math.abs(worth.pct).toFixed(2)}%</span>
              <i>{t("today")}</i>
            </div>
          )}
          {(home?.viewOnly || (home && !isZero(home.onTheWay))) && (
            <div className="xmrline">
              {home?.viewOnly && <span data-testid="view-only">{t("View only")}</span>}
              {home?.viewOnly && home && !isZero(home.onTheWay) && ' · '}
              {home && !isZero(home.onTheWay) && <span data-testid="on-the-way">{prefs.hidden ? t("Some on the way") : t("{0} on the way", [trim4(home.onTheWay)])}</span>}
            </div>
          )}
          {prefs.timings && <div className="speedline" data-testid="speedline">{speed ? speedText(speed) : t("Measuring this open")}</div>}
          <div className="acts">
            {acts.map((a, k) => <button type="button" key={a.id} className={`act ${a.main ? 'main' : ''}`} data-testid={a.id} style={{ ['--k' as string]: k }} disabled={a.off} onClick={a.on}><span>{icon(a.ic)}</span>{a.l}</button>)}
          </div>
          {error && <div className="error" data-testid="home-error">{error}</div>}
          <div className="sec">
            <h3>{t("Coins")}</h3>
            <button type="button" data-testid="manage-tokens" aria-label={t("Manage tokens")} onClick={() => setView('manage')}>{t("Manage")}{icon('caret-right')}</button>
          </div>
          <div className="clist">
            <button type="button" className={`tile row-button ${pulse ? 'pulse' : ''}`} data-testid="token-xmr" aria-label={t("Monero")} style={{ ['--i' as string]: 0 }} onClick={() => setView('token')}>
              <img src="/coins/xmr.png" alt="" />
              <div className="m">
                <div className="n">{t("Monero")}</div>
                <div className="s">{showValue ? <><span data-testid="xmr-balance">{prefs.hidden ? STARS : trim4(home?.balance ?? '0.0000')}</span> XMR</> : !MAINNET ? t("Test network") : 'XMR'}</div>
              </div>
              <div className="e">
                {showValue
                  ? <><b data-testid="token-value">{prefs.hidden ? STARS : usd(Number(home?.balance ?? 0) * mkt!.price)}</b><span data-testid="token-price-line" data-price={mkt!.price}>{move(mkt!.changePct)}</span></>
                  : <><b data-testid="xmr-balance">{prefs.hidden ? STARS : trim4(home?.balance ?? '0.0000')}</b><span className="q" data-testid="token-value">{t("XMR")}</span></>}
              </div>
            </button>
            {assets && !assets[0]?.available ? (
              <button type="button" className="tile row-button" data-testid="token-btc" aria-label={t("Bitcoin and more")} style={{ ['--i' as string]: 1 }} onClick={() => openCoin('btc')}>
                <img src="/coins/btc.png" alt="" />
                <div className="m"><div className="n">{t("Bitcoin, Ethereum, Solana")}</div><div className="s">{t("Needs a 12-word wallet")}</div></div>
                <div className="e">{icon('caret-right')}</div>
              </button>
            ) : (assets ?? []).filter((a) => visible(a, prefs)).map((a, i) => {
              const m = marketOf(a);
              const priced = MAINNET && a.ready && m;
              return (
                <button type="button" key={a.id} className="tile row-button" data-testid={`token-${a.id}`} aria-label={a.native ? a.name : t("{0} on {1}", [a.name, a.network])} style={{ ['--i' as string]: Math.min(i + 1, 8) }} onClick={() => openCoin(a.id)}>
                  <TokenPic a={a} />
                  <div className="m">
                    <div className="n">{a.native ? a.name : a.ticker}{!a.native && <span className="chain-tag">{a.network}</span>}</div>
                    <div className="s">{!a.ready && a.error ? <span data-testid={`${a.id}-error`}>{t("Couldn't load. Trying again.")}</span> : priced ? <><span data-testid={`${a.id}-balance`}>{prefs.hidden ? STARS : coinAmount(a.balance)}</span> {a.ticker}</> : a.native ? a.ticker : a.name}</div>
                  </div>
                  <div className="e">
                    {priced
                      ? <><b data-testid={`${a.id}-value`}>{prefs.hidden ? STARS : usd(Number(a.balance) * m!.price)}</b><span data-testid={`${a.id}-price-line`} data-price={m!.price}>{move(m!.changePct)}</span></>
                      : <><b data-testid={`${a.id}-balance`}>{prefs.hidden ? STARS : a.ready ? coinAmount(a.balance) : a.error ? '' : '...'}</b><span className="q" data-testid={`${a.id}-value`}>{a.ready ? a.ticker : ''}</span></>}
                  </div>
                </button>
              );
            })}
          </div>
          {nfts?.available && (
            <>
              <div className="label">
                <h3>{t("Collectibles")}</h3>
                <button type="button" className="lines" data-testid="open-nfts" aria-label={t("Collectibles")} onClick={() => setView('nfts')}>{icon('squares-four')}</button>
              </div>
              <button type="button" className="nftstrip" data-testid="nft-strip" onClick={() => setView('nfts')}>
                {nfts.list.length
                  ? <>{nfts.list.slice(0, 4).map((n) => <span key={n.contract + n.tokenId} className="nthumb">{n.image ? <img src={n.image} alt="" loading="lazy" /> : icon('image-square')}</span>)}<b>{nfts.list.length}</b></>
                  : <span className="nnone">{t("NFTs on your Ethereum address show up here.")}</span>}
              </button>
            </>
          )}
          {PHONE && !MAINNET && <Faucet state={faucet} onClaim={claimFaucet} />}
          {home?.phase === 'slow' && !home.feedRejected && !home.full?.running && <div className="note" style={{ marginTop: 12, textAlign: 'center' }}>{t("Catching up the long way, which can take a few minutes. You can receive right away.")}</div>}
          {home?.phase === 'slow' && home.full?.running && <div className="note" style={{ marginTop: 12, textAlign: 'center' }} data-testid="full-running">{t("Full check running. Send is back when it finishes.")}</div>}
          {home?.feedRejected && <div className="note" style={{ marginTop: 12, textAlign: 'center' }} data-testid="feed-rejected">{t("The quick check didn't match the chain, so Walnero is reading it block by block. Your coins are safe. Run a full check in Settings when it's done.")}</div>}
          {home?.firstOpen && !home.synced && home.phase !== 'slow' && <div className="note" style={{ marginTop: 12, textAlign: 'center' }}>{t("A wallet's very first open takes a minute or two. You can receive right away.")}</div>}
          {home?.phase === 'offline' && <div className="note" style={{ marginTop: 12, textAlign: 'center' }} data-testid="offline-note">{t("No connection right now. This is your last known balance. It updates by itself when you're back online.")}</div>}
          {home?.phase === 'failed' && <div className="note" style={{ marginTop: 12, textAlign: 'center' }} data-testid="failed-note">{t("The wallet engine didn't start, so this is your last known balance. Your coins are safe. Lock Walnero and open it again.")}</div>}
          </div>
          {nav}
        </div>
        );
      })()}

      {view === 'activity' && (
        <div className="screen">
          <div className="title">{t("Activity")}</div>
          {(() => {
            const all = allActivity(txs, tagged(moreActivity));
            const shown = all.filter((x) => actFilter === 'all' || (actFilter === 'in' ? x.incoming && !x.self : !x.incoming || x.self));
            return (
              <>
                {all.length > 0 && <div className="filters" data-testid="activity-filters">{(['all', 'in', 'out'] as const).map((f) => <button type="button" key={f} className={actFilter === f ? 'on' : ''} data-testid={`filter-${f}`} aria-pressed={actFilter === f} onClick={() => setActFilter(f)}>{f === 'all' ? t("All") : f === 'in' ? t("Received") : t("Sent")}</button>)}</div>}
                <div className="scroll txlist" data-testid="activity">
                  {shown.length ? <TxList list={shown} hidden={prefs.hidden} value={txValue} onOpen={(x) => openTx(x, 'activity')} />
                    : <div className="empty">{!txs ? t("Loading") : all.length ? t("Nothing in this list yet.") : t("Nothing here yet. Receive some {0} and it shows up here.", [MAINNET ? 'XMR' : 'test XMR'])}</div>}
                </div>
              </>
            );
          })()}
          {nav}
        </div>
      )}

      {SWAPS_ON && view === 'swap' && <SwapScreen Head={Head} />}

      {view === 'token' && (
        <TokenScreen home={home} txs={txs} prefs={prefs} market={mkt} marketFailed={mktFailed} onBack={() => setView('home')} onPrices={() => updatePrefs({ prices: true })}
          sendOff={!home || home.viewOnly || home.phase === 'slow' || home.phase === 'offline' || home.phase === 'failed' || (home.firstOpen && !home.synced)}
          onSend={() => { setSendTo(''); setScanned(null); setPay(null); go('send'); }} onReceive={() => go('receive')} onSwap={SWAPS_ON ? () => go('swap') : undefined}
          onTx={(t: Tx) => openTx(t, 'token')} onAll={() => setView('activity')} />
      )}

      {view === 'coin' && (
        <TokenScreen coin={coin ? assetCoin(coin) : XMR_COIN} home={coin} txs={coin && coinTxs ? tagged(coinTxs) : null} prefs={prefs} market={fullMarketOf(coin)} marketFailed={marketsFailed} onBack={() => setView('home')} onPrices={() => updatePrefs({ prices: true })}
          sendOff={!coin?.available || !coin?.ready} blocked={assets && !assets[0]?.available ? assets[0]!.why || 'words25' : ''}
          onSend={() => go('coinsend')} onReceive={() => { setRecvBack('coin'); go('coinreceive'); }}
          onTx={(t: Tx) => openTx(t, 'coin')} onAll={() => setView('activity')} />
      )}
      {view === 'coinreceive' && coin && <CoinReceiveScreen Head={Head} asset={coin} coins={payCoins} back={recvBack} onCoin={(id) => (id === 'xmr' ? go('receive') : setCoinId(id))} />}
      {view === 'coinsend' && coin && <CoinSendScreen Head={Head} asset={coin} hidden={prefs.hidden} market={marketOf(coin)} onSent={(info: SentInfo) => { setSent(info); go('sent'); }} />}

      {view === 'tx' && txOpen && (txOpen.tx.asset
        ? (() => { const a = assets?.find((x) => x.id === txOpen.tx.asset); const fresh = (txOpen.from === 'coin' ? coinTxs : moreActivity)?.find((t: any) => t.hash === txOpen.tx.hash); return <TxScreen coin={a ? assetCoin(a) : XMR_COIN} tx={{ ...txOpen.tx, ...(fresh ?? {}) }} hidden={prefs.hidden} market={marketOf(a ?? null)} onBack={() => setView(txOpen.from)} />; })()
        : <TxScreen tx={txs?.find((t) => t.hash === txOpen.tx.hash) ?? txOpen.tx} hidden={prefs.hidden} market={showValue ? mkt : null} onBack={() => setView(txOpen.from)} />
      )}

      {view === 'manage' && <ManageScreen prefs={prefs} updatePrefs={updatePrefs} assets={assets} onBack={() => setView('home')} onAdd={() => setView('addtoken')} onRemoved={() => call<AssetInfo[]>('assets').then(setAssets).catch(() => {})} />}
      {view === 'addtoken' && <AddTokenScreen onBack={() => setView('manage')} onAdded={() => { call<AssetInfo[]>('assets').then(setAssets).catch(() => {}); setView('manage'); }} />}
      {view === 'nfts' && <NftsScreen nfts={nfts} onBack={() => setView('home')} onOpen={(n) => { setNftOpen(n); setView('nft'); }} />}
      {view === 'nft' && nftOpen && <NftScreen nft={nftOpen} onBack={() => setView('nfts')} />}

      {view === 'settings' && (
        <SettingsScreen home={home} nav={nav} prefs={prefs} updatePrefs={updatePrefs} bioState={bioState} setBio={setBio} faucet={faucet} onClaim={claimFaucet}
          onNames={() => setView('names')} onSwitched={onSwitched} onLock={() => attempt(async () => { await call('lock'); go('locked'); })} />
      )}

      {view === 'names' && <NamesScreen nav={nav} onSend={(name: string) => { setSendTo(name); setScanned(null); setPay(null); go('send'); }} />}

      {view === 'receive' && <ReceiveScreen Head={Head} onNamed={() => setView('addresses')} coins={payCoins} onCoin={(id: string) => { setCoinId(id); setRecvBack('home'); go('coinreceive'); }} />}
      {view === 'addresses' && <AddressesScreen Head={Head} hidden={prefs.hidden} />}
      {view === 'approve' && <ApproveScreen />}
      {view === 'notes' && <NotesScreen Head={Head} />}
      {view === 'send' && <SendScreen Head={Head} pay={scanned ?? pay} home={home} hidden={prefs.hidden} to={sendTo} price={MAINNET && prefs.prices ? mkt?.price : undefined} onSent={(info: SentInfo) => { setSent(info); setPay(null); setScanned(null); go('sent'); }} />}

      {view === 'sent' && sent && (
        <div className="screen sent">
          <div className="grow" />
          <div className="ok">{icon('check')}</div>
          <div className="sent-word X">{t("Sent.")}</div>
          {sent.ticker ? (
            <>
              <div className="sent-d" data-testid="sent-line">{t("{0} to {1}", [prefs.hidden ? sent.ticker : `${coinAmount(sent.amount)} ${sent.ticker}`, sent.to])}</div>
              <div className="sent-n">{t("{0} in {1}.", [prefs.hidden ? 'It lands' : `Fee ${sent.fee} ${sent.feeTicker ?? sent.ticker}. It lands`, sent.time ? sent.time.toLowerCase() : 'a few minutes'])}</div>
              <div className="hash" data-testid="tx-hash">{sent.hash}</div>
              {sent.explorer && <a className="sent-n" style={{ marginTop: 6 }} data-testid="sent-explorer" href={sent.explorer} target="_blank" rel="noreferrer">{t("View on {0}", [sent.explorerName ?? 'the explorer'])}</a>}
            </>
          ) : (
            <>
              <div className="sent-d" data-testid="sent-line">{t("{0} to {1}", [prefs.hidden ? 'Monero' : `${trim4(sent.amount)} XMR`, sent.to])}</div>
              <div className="sent-n">{t("{0} in the next block, about 2 minutes.", [prefs.hidden ? 'It lands' : `Fee ${Number(sent.fee).toFixed(6)} XMR. It lands`])}</div>
              <div className="hash" data-testid="tx-hash">{sent.hash}</div>
              {!MAINNET && <a className="sent-n" style={{ marginTop: 6 }} href={explorerUrl(sent.hash)} target="_blank" rel="noreferrer">{t("View on the test network explorer")}</a>}
            </>
          )}
          <div className="grow" />
          <div className="sent-done">
            <button type="button" className="alt" data-testid="sent-activity" onClick={() => { setSent(null); go('activity'); }}>{t("View in Activity")}</button>
            <div className="two one"><button className="sk hit" data-testid="done" onClick={() => { setSent(null); setPulse(true); go('home', 'black'); }}><span>{t("Done")}</span></button></div>
          </div>
        </div>
      )}

      {wiping && <div className={`wipe ${wiping.tone === 'black' ? 'black' : ''}`} key={wiping.n} onAnimationEnd={() => setWiping(null)} />}
    </GoContext.Provider>
  );
}

// --- Monero, its transactions, and the token list ------------------------------------------------------------------------

const whenShort = (seconds: number) => new Date(seconds * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// One payment: its coin, who or what it was, when, the amount and what that's worth today.
function TxRow({ t: tx, i, hidden, onOpen, value, grouped = false }: { t: Tx; i: number; hidden: boolean; onOpen: () => void; value?: (tx: Tx) => number | null; grouped?: boolean }) {
  const c = tx.asset ? { ...XMR_COIN, ticker: tx.ticker ?? '', amount: coinAmount } : XMR_COIN;
  const coinName = tx.asset ? (COIN_NAMES[tx.asset] ?? tx.ticker ?? '') : t("Monero");
  const logo = tx.asset ? `/coins/${tx.asset.split('-')[0]}.png` : '/coins/xmr.png';
  const what = tx.failed ? t("Failed") : tx.self ? t("Moved") : tx.incoming ? t("Received") : t("Sent");
  const title = tx.self ? t("Moved within your wallet") : tx.incoming ? t("{0} received", [coinName]) : tx.to?.[0] ? shortAddr(tx.to[0]) : t("{0} sent", [coinName]);
  const v = hidden ? null : value?.(tx) ?? null;
  return (
    <button type="button" className={`txr row-button ${tx.failed ? 'failed' : ''}`} data-testid={`tx-row-${i}`} style={{ ['--i' as string]: Math.min(i, 8) }} onClick={onOpen}>
      <span className="av"><img src={logo} alt="" /><i className={tx.incoming ? 'in' : ''}>{icon(tx.self ? 'arrows-clockwise' : tx.incoming ? 'arrow-down-left' : 'arrow-up-right')}</i></span>
      <span className="m"><b>{title}</b><small>{what} · {tx.confirmed && tx.confirmations >= needed(tx) && tx.time ? (grouped ? new Date(tx.time * 1000).toLocaleTimeString(language(), { hour: 'numeric', minute: '2-digit' }) : whenShort(tx.time)) : txStatus(tx)}</small></span>
      <span className="e"><b className={tx.incoming ? 'in' : ''}>{hidden ? STARS : `${tx.incoming ? '+' : tx.self ? '' : '−'}${c.amount(tx.amount)} ${c.ticker}`}</b>{v != null && <small>{usd(v)}</small>}</span>
    </button>
  );
}
const COIN_NAMES: Record<string, string> = { btc: 'Bitcoin', eth: 'Ethereum', sol: 'Solana', ltc: 'Litecoin', trx: 'Tron', 'usdt-eth': 'USDT', 'usdc-eth': 'USDC', 'usdc-sol': 'USDC', 'usdt-sol': 'USDT', 'usdt-trx': 'USDT' };
// Payments under day headings, newest first; ones still waiting for blocks sit on top with how far along they are.
function TxList({ list, hidden, onOpen, value }: { list: Tx[]; hidden: boolean; onOpen: (tx: Tx) => void; value?: (tx: Tx) => number | null }) {
  const waiting = list.filter((x) => !x.failed && (!x.confirmed || x.confirmations < needed(x)));
  const done = list.filter((x) => !waiting.includes(x));
  const day = (s: number) => { const d = new Date(s * 1000); const today = new Date(); const y = new Date(); y.setDate(today.getDate() - 1);
    return d.toDateString() === today.toDateString() ? t("Today") : d.toDateString() === y.toDateString() ? t("Yesterday") : d.toLocaleDateString(language(), { month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' }); };
  let k = 0; let last = '';
  return (
    <>
      {waiting.map((tx) => {
        const c = tx.asset ? { ticker: tx.ticker ?? '', amount: coinAmount } : XMR_COIN;
        const n = needed(tx); const got = tx.confirmed ? Math.min(tx.confirmations, n) : 0;
        const v = hidden ? null : value?.(tx) ?? null;
        return (
          <button type="button" key={`w-${tx.asset ?? 'xmr'}-${tx.hash}`} className="pend row-button" data-testid={`tx-row-${k++}`} onClick={() => onOpen(tx)}>
            <span className="ring"><svg viewBox="0 0 58 58" aria-hidden="true"><circle cx="29" cy="29" r="25" /><circle className="on" cx="29" cy="29" r="25" pathLength={1} style={{ strokeDasharray: `${got / n} 1` }} /></svg><b>{got}/{n}</b></span>
            <span className="m"><b className="X">{hidden ? (tx.incoming ? t("Receiving") : t("Sending")) : tx.incoming ? t("Receiving {0}", [`${c.amount(tx.amount)} ${c.ticker}`]) : t("Sending {0}", [`${c.amount(tx.amount)} ${c.ticker}`])}</b><small>{txStatus(tx)}</small></span>
            {v != null && <span className="e">{usd(v)}</span>}
          </button>
        );
      })}
      {done.map((tx) => {
        const label = tx.time ? day(tx.time) : '';
        const head = label !== last ? ((last = label), <div className="dayh" key={`d-${label}-${tx.hash}`}>{label}</div>) : null;
        return [head, <TxRow key={`${tx.asset ?? 'xmr'}-${tx.hash}`} t={tx} i={k++} hidden={hidden} value={value} grouped onOpen={() => onOpen(tx)} />];
      })}
    </>
  );
}

// Activity shows both coins: anything waiting for a block first, then newest first.
const allActivity = (xmr: Tx[] | null, more: Tx[]): Tx[] => [...(xmr ?? []), ...more]
  .sort((a, b) => (a.confirmed === b.confirmed ? b.time - a.time : a.confirmed ? 1 : -1));

// The chart library works in UTC. Its documented fix for local time is to move every point by the local offset, so the
// axis reads in this phone's own time; the time under your finger is then shown back in UTC, which is the local wall time.
const localTime = (t: number) => t - new Date(t * 1000).getTimezoneOffset() * 60;
const RANGE_LIST: Range[] = ['1D', '1W', '1M', 'YTD', 'ALL'];
const RANGE_WORDS: Record<Range, string> = { '1D': 'Past day', '1W': 'Past week', '1M': 'Past month', YTD: 'This year', ALL: 'All time' };
const pointWhen = (t: number, range: Range) => new Date(t * 1000).toLocaleString('en-US', range === 'YTD' || range === 'ALL'
  ? { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }
  : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

// The approved chart (round 18): one clean white line, no axes or grid, where the range started as a dashed line, the high
// and the low tagged, a dot on the latest price. Candles on the toggle. Still TradingView-handled: drag sideways to move
// through time, pinch or wheel to zoom, and touching the line shows that moment's price in the header.
function PriceChart({ points, range, candles = false, onPoint }: { points: Point[]; range: Range; candles?: boolean; onPoint: (p: Point | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const hiTag = useRef<HTMLDivElement>(null); const loTag = useRef<HTMLDivElement>(null); const dot = useRef<HTMLDivElement>(null);
  const parts = useRef<{ chart: IChartApi; line: ISeriesApi<'Line'>; bars: ISeriesApi<'Candlestick'>; start: IPriceLine | null; data: { time: UTCTimestamp; value: number }[] } | null>(null);
  const report = useRef(onPoint);
  report.current = onPoint;
  // The tags sit on the chart's own coordinates, so they move with every drag and zoom.
  const place = () => {
    const p = parts.current;
    if (!p || !p.data.length) return;
    const s = candles ? (p.bars as unknown as ISeriesApi<'Line'>) : p.line;
    const ts = p.chart.timeScale();
    const vis = ts.getVisibleRange();
    // The chart's coordinates start at its own left edge, which sits inside the frame the tags are placed in.
    const off = box.current?.offsetLeft ?? 0; const wide = box.current?.parentElement?.clientWidth ?? 300;
    const shown = vis ? p.data.filter((d) => d.time >= (vis.from as number) && d.time <= (vis.to as number)) : p.data;
    const set = (el: HTMLDivElement | null, pt: { time: UTCTimestamp; value: number } | undefined, label?: string) => {
      if (!el) return;
      const x = pt ? ts.timeToCoordinate(pt.time) : null; const y = pt ? s.priceToCoordinate(pt.value) : null;
      if (x == null || y == null) { el.style.opacity = '0'; return; }
      if (label != null) el.lastChild!.textContent = label;
      // A tag near either side stops 8 px short of the edge instead of running off it.
      const half = el.offsetWidth / 2 + 8;
      el.style.opacity = '1'; el.style.left = `${Math.min(Math.max(off + x, half), wide - half)}px`; el.style.top = `${y}px`;
    };
    const hi = shown.reduce<typeof shown[number] | undefined>((m, d) => (!m || d.value > m.value ? d : m), undefined);
    const lo = shown.reduce<typeof shown[number] | undefined>((m, d) => (!m || d.value < m.value ? d : m), undefined);
    set(hiTag.current, hi, hi && usd(hi.value)); set(loTag.current, lo, lo && usd(lo.value));
    const last = p.data[p.data.length - 1];
    if (dot.current) { const x = ts.timeToCoordinate(last!.time); const y = s.priceToCoordinate(last!.value); dot.current.style.opacity = x == null || y == null || candles ? '0' : '1'; if (x != null && y != null) { dot.current.style.left = `${off + x}px`; dot.current.style.top = `${y}px`; } }
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  useEffect(() => {
    const chart = createChart(box.current!, {
      autoSize: true,
      // The library's credit is a line at the bottom of the coin screen and in About instead of a logo on top of the line.
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#A9D8FF', fontFamily: 'Switzer, system-ui, sans-serif', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      rightPriceScale: { visible: false, scaleMargins: { top: 0.2, bottom: 0.2 } },
      leftPriceScale: { visible: false },
      timeScale: { visible: false, borderVisible: false, fixLeftEdge: true, fixRightEdge: true },
      crosshair: {
        mode: CrosshairMode.Magnet,
        vertLine: { color: 'rgba(255, 255, 255, .55)', width: 1, style: LineStyle.Solid, labelVisible: false },
        horzLine: { visible: false, labelVisible: false },
      },
      // Up and down swipes over the chart scroll the screen instead.
      handleScroll: { vertTouchDrag: false },
      // A held finger reads prices and letting go ends it (the default waits for another tap, leaving the line behind).
      trackingMode: { exitMode: TrackingModeExitMode.OnTouchEnd },
      localization: { priceFormatter: (p: number) => usd(p) },
    });
    const line = chart.addSeries(LineSeries, {
      color: '#FFFFFF', lineWidth: 3, lineType: LineType.Curved, priceLineVisible: false, lastValueVisible: false,
      crosshairMarkerRadius: 6, crosshairMarkerBorderColor: '#072B66', crosshairMarkerBorderWidth: 3, crosshairMarkerBackgroundColor: '#FFFFFF',
    });
    const bars = chart.addSeries(CandlestickSeries, {
      upColor: '#6BEAA9', downColor: '#FF9198', borderVisible: false, wickUpColor: '#6BEAA9', wickDownColor: '#FF9198', priceLineVisible: false, lastValueVisible: false, visible: false,
    });
    chart.subscribeCrosshairMove((param) => {
      const hit = param.time != null ? (param.seriesData.get(line) ?? param.seriesData.get(bars)) as { value?: number; close?: number } | undefined : undefined;
      const v = hit?.value ?? hit?.close;
      report.current(v != null ? { time: Number(param.time), value: v } : null);
    });
    const again = () => placeRef.current();
    chart.timeScale().subscribeVisibleLogicalRangeChange(again);
    chart.timeScale().subscribeSizeChange(again);
    // On a phone the price follows the finger and goes back to now when the finger lifts. The chart itself would leave its
    // line standing where the finger was, even across a change of range.
    const release = () => setTimeout(() => { parts.current?.chart.clearCrosshairPosition(); report.current(null); }, 0);
    const el = box.current!;
    el.addEventListener('touchend', release); el.addEventListener('touchcancel', release);
    parts.current = { chart, line, bars, start: null, data: [] };
    return () => { el.removeEventListener('touchend', release); el.removeEventListener('touchcancel', release); parts.current = null; chart.remove(); };
  }, []);
  useEffect(() => {
    const p = parts.current;
    if (!p) return;
    let last = -Infinity;
    // Clocks going back an hour would repeat times, which the chart refuses, so only strictly later points are kept.
    const all = points.map((pt) => ({ ...pt, time: localTime(pt.time) as UTCTimestamp })).filter((pt) => (pt.time > last ? ((last = pt.time), true) : false));
    // The line keeps about ninety points so it reads as one stroke; the candles keep them all.
    const step = Math.max(1, Math.ceil(all.length / 90));
    const thin = all.filter((_, k) => k % step === 0 || k === all.length - 1);
    p.data = thin.map((pt) => ({ time: pt.time, value: pt.value }));
    p.line.setData(p.data);
    // Hidden candles still add their times to the chart, and the touch line would stop between the line's points with no
    // dot on it, so they only get their data while they're showing.
    p.bars.setData(candles ? all.map((pt) => ({ time: pt.time, open: pt.o ?? pt.value, high: pt.h ?? pt.value, low: pt.l ?? pt.value, close: pt.value })) : []);
    p.line.applyOptions({ visible: !candles }); p.bars.applyOptions({ visible: candles });
    if (p.start) p.line.removePriceLine(p.start);
    p.start = p.data.length ? p.line.createPriceLine({ price: p.data[0]!.value, color: 'rgba(169, 216, 255, .55)', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false }) : null;
    p.chart.timeScale().fitContent();
    requestAnimationFrame(() => placeRef.current());
  }, [points, range, candles]);
  // A new range or the candles start without a touched price (a price refresh mid-touch keeps it).
  useEffect(() => { parts.current?.chart.clearCrosshairPosition(); report.current(null); }, [range, candles]);
  return (
    <div className="tk-chart" data-testid="token-chart">
      <div className="tk-canvas" ref={box} />
      <div className="hl" ref={hiTag}><small>{t("High")}</small><span /></div>
      <div className="hl lo" ref={loTag}><small>{t("Low")}</small><span /></div>
      <div className="nowd" ref={dot} />
    </div>
  );
}

const skel = (width: number, height = 14) => <span className="skel" style={{ width, height }} />;

function TokenScreen({ coin = XMR_COIN, blocked = '', home, txs, prefs, market: m, marketFailed, sendOff, onBack, onPrices, onSend, onReceive, onSwap, onTx, onAll }: any) {
  const c = coin as CoinInfo;
  const [range, setRange] = useState<Range>('1D');
  const [data, setData] = useState<{ range: Range; points: Point[] } | null>(null);
  const [failed, setFailed] = useState('');
  const [tries, setTries] = useState(0);
  const [scrub, setScrub] = useState<Point | null>(null);
  const [candles, setCandles] = useState(false);
  useEffect(() => {
    if (!prefs.prices || !c.key) return;
    let live = true;
    setFailed('');
    loadChart(range, c.key).then((points) => { if (live) setData({ range, points }); }).catch((e) => { if (live) setFailed(String(e?.message ?? e)); });
    return () => { live = false; };
  }, [range, prefs.prices, tries, c.key]);

  const balance = Number(home?.balance ?? 0);
  const ready = data != null && data.range === range && data.points.length > 1;
  const first = ready ? data.points[0]!.value : 0;
  const now: number | null = m?.price ?? (ready ? data.points[data.points.length - 1]!.value : null);
  let price = now; let change: number | null = null; let label = RANGE_WORDS[range];
  if (scrub && ready) { price = scrub.value; change = scrub.value - first; label = pointWhen(scrub.time, range); }
  else if (range === '1D' && m) change = m.change;
  else if (ready && now != null) change = now - first;
  const changePct = change == null ? null : range === '1D' && !scrub && m ? m.changePct : (change / first) * 100;
  const fact = (value: ReactNode) => (m ? value : marketFailed ? <span className="quiet">{t("Not available")}</span> : skel(64));
  const recent: Tx[] = (txs ?? []).slice(0, 5);

  return (
    <div className="screen push tk"><div className="scroll">
      <Head title={<span className="tk-name">{c.logo && <img src={c.logo} alt="" />}{c.name}</span>} onBack={onBack} />
      {!c.key ? (
        <div className="empty" style={{ marginTop: 14 }} data-testid="token-noprice">{t("Prices and charts cover the coins Walnero lists. A token you add shows its balance and activity.")}</div>
      ) : prefs.prices ? (
        <>
          <div className="tk-price X" data-testid="token-price">{price != null ? usd(price) : skel(170, 46)}</div>
          <div className={`pnl ${change != null && change < 0 ? 'down' : 'up'}`} data-testid="token-change">
            {change != null ? <><b>{signedUsd(change)}</b><span className="pp">{icon('arrow-up-right')}{Math.abs(changePct!).toFixed(2)}%</span></> : skel(120, 18)}
            <i>{label}</i>
          </div>
          {!MAINNET && <div className="tk-test">{c.testNote}</div>}
          <div className={`tk-chart-wrap ${data && data.range !== range ? 'loading' : ''}`}>
            {data?.points.length ? <PriceChart points={data.points} range={data.range} candles={candles} onPoint={setScrub} /> : !failed && <div className="skel tk-chart-skel" />}
            {failed && <div className="tk-failed" data-testid="chart-failed">{failed}. <button type="button" onClick={() => setTries((n) => n + 1)}>{t("Try again")}</button></div>}
          </div>
          <div className="ranges">
            {RANGE_LIST.map((r) => <button type="button" key={r} data-testid={`range-${r}`} className={r === range ? 'on' : ''} onClick={() => { setScrub(null); setRange(r); }}><span>{r === 'ALL' ? t("All") : r}</span></button>)}
            <button type="button" className={`ty ${candles ? 'on' : ''}`} data-testid="chart-type" aria-label={candles ? t("Show the line") : t("Show candles")} aria-pressed={candles} onClick={() => setCandles((v) => !v)}>{icon(candles ? 'chart-line-up' : 'chart-bar')}</button>
          </div>
        </>
      ) : (
        <div className="empty" style={{ marginTop: 14 }} data-testid="prices-off">{t("Prices are off, so there's no chart.")}{' '}<button type="button" className="link" onClick={onPrices}>{t("Turn them on")}</button></div>
      )}

      {home?.custom && !home.listed && <div className="snote warnline" data-testid="coin-unverified">{t("This token is unverified. Anyone can make a token with any name, so only use it if you trust where it came from.")}</div>}
      {blocked ? <NeedsPhrase why={blocked} /> : (
        <>
          <div className="hold" data-testid="token-balance">
            <div className="m">
              <small>{t("You hold")}</small>
              {MAINNET && prefs.prices && m
                ? <><b className="X">{prefs.hidden ? STARS : usd(balance * m.price)}</b><span>{prefs.hidden ? STARS : c.amount(home?.balance ?? '0')} {c.ticker}</span></>
                : <><b className="X">{prefs.hidden ? STARS : c.amount(home?.balance ?? '0')}</b><span>{MAINNET ? c.ticker : `test ${c.ticker}`}</span></>}
            </div>
            {MAINNET && prefs.prices && m && !prefs.hidden && (
              <div className={`r ${m.change < 0 ? 'down' : 'up'}`}>
                <small>{t("Today")}</small><b className="X">{signedUsd(balance * m.change)}</b><span className="pp">{icon('arrow-up-right')}{Math.abs(m.changePct).toFixed(2)}%</span>
              </div>
            )}
          </div>
          <div className="tk-acts">          <Fold cols={onSwap ? '1.2fr 1fr 1fr' : '1fr 1fr'} items={[{ label: t("Send"), ic: 'arrow-up-right', hit: true, id: 'token-send', disabled: sendOff, onClick: onSend }, { label: t("Receive"), ic: 'arrow-down-left', id: 'token-receive', onClick: onReceive }, ...(onSwap ? [{ label: t("Swap"), ic: 'arrows-clockwise', id: 'token-swap', onClick: onSwap }] : [])]} /></div>
          {c.key !== 'monero' && home?.error && <div className="snote" data-testid="coin-error">{home.error}{' '}{t("Showing what Walnero last saw.")}</div>}
        </>
      )}

      {c.about && <><div className="sec"><h3>{t("About")}</h3></div><p className="about">{c.about}</p></>}

      {/* A token someone added has no market data here, so only what's known for sure (no forever-loading rows). */}
      {!c.key ? (
        <>
          <div className="sec"><h3>{t("Info")}</h3></div>
          <div className="card" data-testid="token-info">
            <div><span>{t("Symbol")}</span><b>{c.ticker}</b></div>
            <div><span>{t("Network")}</span><b>{c.network}</b></div>
          </div>
        </>
      ) : prefs.prices && (
        <>
          <div className="sec"><h3>{t("Info")}</h3></div>
          <div className="card" data-testid="token-info">
            <div><span>{t("Symbol")}</span><b>{c.ticker}</b></div>
            <div><span>{t("Network")}</span><b>{c.network}</b></div>
            <div><span>{t("Market cap")}</span><b>{fact(m && compactUsd(m.cap))}</b></div>
            <div><span>{t("Circulating supply")}</span><b>{fact(m && `${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(m.supply)} ${c.ticker}`)}</b></div>
            <div><span>{t("Max supply")}</span><b>{c.maxSupply}</b></div>
            <div><span>{t("All-time high")}</span><b>{fact(m && usd(m.ath))}</b></div>
            <div><span>{t("Rank")}</span><b>{fact(m && `#${m.rank}`)}</b></div>
          </div>
          <div className="sec"><h3>{t("24h performance")}</h3></div>
          <div className="card" data-testid="token-24h">
            <div><span>{t("Volume")}</span><b>{fact(m && compactUsd(m.volume))}</b></div>
            <div><span>{t("High")}</span><b>{fact(m && usd(m.high))}</b></div>
            <div><span>{t("Low")}</span><b>{fact(m && usd(m.low))}</b></div>
            <div><span>{t("Market cap")}</span><b className={m && m.capChangePct < 0 ? 'down' : 'up'}>{fact(m && pct(m.capChangePct))}</b></div>
          </div>
        </>
      )}

      {!blocked && (
        <>
          <div className="sec"><h3>{t("Activity")}</h3>{(txs?.length ?? 0) > recent.length && <button type="button" className="link" data-testid="token-all" onClick={onAll}>{t("See all")}</button>}</div>
          <div className="stack" data-testid="token-activity">
            {recent.length ? <TxList list={recent} hidden={prefs.hidden} onOpen={onTx} />
              : <div className="empty">{txs ? t("No {0} activity yet.", [MAINNET ? c.name : `test ${c.name}`]) : t("Loading")}</div>}
          </div>
        </>
      )}
      {prefs.prices && !!c.key && <div className="snote credit">{t("Prices from CoinGecko. Chart from Kraken, drawn with")}{' '}<a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">{t("TradingView")}</a>{' '}{t("Lightweight Charts.")}</div>}
    </div></div>
  );
}

// Phantom-style: the amount up top, then every fact the wallet knows. Monero hides senders, so "From" says so plainly.
export function TxScreen({ coin: c = XMR_COIN, tx, hidden, market: m, onBack }: { coin?: CoinInfo; tx: Tx; hidden: boolean; market: Market | null; onBack: () => void }) {
  const [names, setNames] = useState<SavedName[]>([]);
  const [copied, setCopied] = useState(false);
  useEffect(() => { call<SavedName[]>('names').then(setNames).catch(() => {}); }, []);
  const named = (address: string) => { const hit = names.find((n) => n.address === address); return hit ? `@${hit.name}` : shortAddr(address); };
  const copy = async () => { await navigator.clipboard.writeText(tx.hash); setCopied(true); setTimeout(() => setCopied(false), 1400); };
  const done = tx.confirmed && tx.confirmations >= needed(tx);
  const amt = (n: string) => (c.key === 'monero' ? exact(n) : coinAmount(n));
  const rows: [string, ReactNode][] = [
    ['Date', tx.time ? when(tx.time) : 'Not in a block yet'],
    ['Status', <span className={done ? 'up' : 'wait'}>{txStatus(tx)}</span>],
    ['From', tx.incoming ? (c.key === 'monero' ? 'Hidden by Monero' : 'Another wallet') : 'This wallet'],
    ['To', tx.incoming ? (tx.on ? `This wallet, ${shortAddr(tx.on)}` : 'This wallet') : tx.to?.length ? tx.to.map(named).join(', ') : 'Not known on this device'],
    ['Network', c.network],
    ...(tx.incoming ? [] : [['Network fee', tx.fee ? (hidden ? STARS : `${amt(tx.fee)} ${(tx.chain && FEE_COIN[tx.chain]) || c.ticker}`) : 'Not known on this device'] as [string, ReactNode]]),
    ['Block', tx.height ? tx.height.toLocaleString('en-US') : 'Waiting'],
  ];
  return (
    <div className="screen push"><div className="scroll">
      <Head title={tx.self ? t("Moved") : tx.incoming ? t("Received") : t("Sent")} onBack={onBack} />
      <div className="tx-top">
        <div className={`tx-glyph ${tx.incoming ? 'in' : ''}`}>{icon(tx.incoming ? 'arrow-down-left' : 'arrow-up-right')}</div>
        <div className="tx-amt" data-testid="tx-amount">{hidden ? STARS : `${tx.incoming ? '+' : tx.self ? '' : '-'}${amt(tx.amount)}`}<small>{c.ticker}</small></div>
        {!hidden && <div className="tx-value">{!MAINNET ? t("Test coins have no value") : m ? t("About {0} at today's price", [usd(Number(tx.amount) * m.price)]) : ''}</div>}
      </div>
      <div className="card" data-testid="tx-facts">
        {rows.map(([k, v]) => <div key={k}><span>{k}</span><b>{v}</b></div>)}
        <div>
          <span>{t("Transaction ID")}</span>
          <button type="button" className="copy-id" data-testid="tx-copy" onClick={copy}>{copied ? t("Copied") : `${tx.hash.slice(0, 6)}…${tx.hash.slice(-6)}`}{icon(copied ? 'check' : 'copy')}</button>
        </div>
      </div>
      <div className="fold" style={{ marginTop: 16 }}>
        <a className="sk" data-testid="tx-explorer" href={tx.explorer || c.explorer(tx.hash)} target="_blank" rel="noreferrer"><span>{t("View on {0}", [c.explorerName])}{' '}{icon('arrow-square-out')}</span></a>
      </div>
      <div className="snote">{c.key !== 'monero'
        ? t("{0} will see this transaction ID and your connection. {1} payments are public, so anyone can look this one up and see its amounts and addresses.", [c.explorerName, c.name])
        : t("{0} will see this transaction ID and your connection, so it could guess the payment is yours. It can't see amounts or addresses: Monero hides those from everyone.", [MAINNET ? 'XMRScan' : 'The test explorer'])}</div>
    </div></div>
  );
}

// Behind the three lines next to Tokens on Home.
function ManageScreen({ prefs, updatePrefs, onBack, assets, onAdd, onRemoved }: { prefs: Prefs; updatePrefs: (change: Partial<Prefs>) => void; onBack: () => void; assets: AssetInfo[] | null; onAdd: () => void; onRemoved: () => void }) {
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const remove = (a: AssetInfo) => call('removeToken', { id: a.id }).then(onRemoved).catch((e) => setError(e.message));
  const q = query.trim().toLowerCase();
  const matches = (a: AssetInfo) => !q || [a.name, a.ticker, a.network].some((t) => t.toLowerCase().includes(q));
  // Switching a listed stablecoin back on returns it to "shows when you hold some" rather than forcing it onto Home at 0.
  const flip = (a: AssetInfo, on: boolean) => updatePrefs({ tokens: { ...prefs.tokens, [a.id]: on ? (a.native || a.custom ? true : null) : false } });
  return (
    <div className="screen push"><div className="scroll">
      <Head title={t("Wallet")} onBack={onBack} />
      <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{t("Manage tokens")}</div>
      <div className="inline"><input data-testid="manage-search" placeholder={t("Search tokens")} autoCapitalize="off" autoCorrect="off" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} /></div>
      <div className="sgroup">
        {(!q || 'monero xmr'.includes(q)) && <Row icon="/coins/xmr.png" title={t("Monero")} sub={MAINNET ? t("XMR, always shown") : t("Test XMR, always shown")} testid="manage-xmr" end={<Toggle on label={t("Monero")} disabled onChange={() => {}} />} />}
        {(assets ?? []).filter(matches).map((a) => (
          <div key={a.id} className="srow" data-testid={`manage-${a.id}`}>
            <TokenPic a={a} />
            <div className="txt"><div className="t">{a.native ? a.name : t("{0} on {1}", [a.ticker, a.network])}</div><div className="s">{!a.available ? t("Needs a 12-word wallet") : a.custom ? (a.listed ? t("{0}, added by you", [a.name]) : t("{0}, added by you. Unverified", [a.name])) : a.native ? t("{0}, from your 12 words", [a.ticker]) : t("Verified. Shows when you hold some")}</div></div>
            <div className="end">{a.custom && <button type="button" className="rmtok" data-testid={`remove-${a.id}`} aria-label={t("Remove {0}", [a.ticker])} onClick={() => remove(a)}>{icon('trash')}</button>}<Toggle on={a.available && switchedOn(a, prefs)} label={a.native ? a.name : t("{0} on {1}", [a.ticker, a.network])} disabled={!a.available} onChange={(on) => flip(a, on)} /></div>
          </div>
        ))}
      </div>
      {error && <div className="error">{error}</div>}
      {assets?.[0]?.available && <div style={{ marginTop: 12 }}><Fold cols="1fr" items={[{ label: t("Add a token"), id: 'add-token', onClick: onAdd }]} /></div>}
      <div className="snote">{t("Monero is the wallet's own coin. The others come from the same 12 recovery words. USDT and USDC are verified and show on Home by themselves once you hold some. Switch anything off to hide it.")}</div>
      <div className="sgroup">
        <Row icon="chart-line-up" title={t("Show prices")} sub={t("Price, chart and dollar value")} testid="manage-prices" end={<Toggle on={prefs.prices} label={t("Show prices")} onChange={(on) => updatePrefs({ prices: on })} />} />
      </div>
      <div className="snote">{t("Prices come from CoinGecko and the chart from Kraken. Walnero only asks them what each coin costs, never anything about your wallet.")}</div>
    </div></div>
  );
}

// --- Settings ----------------------------------------------------------------------------------------------------------
// Rows are the same stacked slips as Tokens and Activity; switches are cut at the W's 20 degrees like every button.

function Toggle({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`tog ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)}><i /></button>;
}

function Row({ icon: glyph, title, sub, end, onClick, testid }: { icon: string; title: string; sub?: ReactNode; end?: ReactNode; onClick?: () => void; testid?: string }) {
  const body = <><span className="g">{glyph.startsWith('/') ? <img src={glyph} alt="" /> : icon(glyph)}</span><div className="txt"><div className="t">{title}</div>{sub && <div className="s">{sub}</div>}</div><div className="end">{end}</div></>;
  return onClick ? <button type="button" className="srow" data-testid={testid} onClick={onClick}>{body}</button> : <div className="srow" data-testid={testid}>{body}</div>;
}
const more = (value?: string) => <>{value && <span>{value}</span>}{icon('caret-right')}</>;

function Faucet({ state, onClaim }: { state: { busy: boolean; message: string }; onClaim: () => void }) {
  return (
    <button type="button" className="faucet" data-testid="faucet" disabled={state.busy} onClick={onClaim}>
      <span className="g">{icon('drop')}</span>
      <div className="txt"><div className="t">{state.busy ? t("Asking the faucet") : t("Need test coins?")}</div><div className="s">{state.message || t("0.01 test XMR from the faucet, once an hour")}</div></div>
      <span className="go">{t("Get")}</span>
    </button>
  );
}

const HELP = [
  ['Why does it open so fast?', "Instead of downloading every block, Walnero reads a small feed of what's new and checks it against independent Monero servers. If anything doesn't match, it reads the chain the normal way."],
  ['What is the test network?', 'A copy of Monero where the coins have no value, for trying things out. Turn it on in Developer settings. Your real wallet stays exactly as it is.'],
  ['What if I lose this device?', 'Your recovery words bring the wallet back on any device, in Walnero or in Cake Wallet. Nobody else can recover it for you, including us, so keep them somewhere safe.'],
  ['Can Walnero see my money?', "No. Your keys never leave this device. Walnero's servers only send public blockchain data, the same for everyone."],
];

type SettingsPage = 'notifications' | 'language' | 'currency' | 'sites' | 'quantum' | 'main' | 'security' | 'network' | 'developer' | 'help' | 'words' | 'password' | 'node' | 'addnode'
  | 'wallets' | 'wallet' | 'addwallet' | 'newwords' | 'restorewallet' | 'importkeys' | 'keys' | 'removewallet' | 'duress' | 'duresswords';
const KEY_MASK = '•'.repeat(48);
const wordCount = (words: string) => words.trim().split(/\s+/).filter(Boolean).length;
// Recovery words, numbered. Twelve get two roomy columns, like Phantom; a 25-word Monero seed packs into three.
// Cake Wallet and Feather's 16 words carry the month the wallet was made, so they need no start block.
const isSixteen = (text: string) => text.trim().split(/\s+/).filter(Boolean).length === 16;
const SixteenNote = () => <div className="lede" data-testid="sixteen-note" style={{ fontSize: 13, marginTop: 10 }}>{t("These 16 words carry the month your wallet was made, so it starts from there.")}</div>;

function WordGrid({ words, testid }: { words: string; testid: string }) {
  const list = words.trim().split(/\s+/).filter(Boolean);
  return <div className={`seed ${list.length <= 12 ? 'twelve' : ''}`} data-testid={testid}>{list.map((w, i) => <div key={i}><em>{i + 1}</em>{w}</div>)}</div>;
}

// Names for the built-in nodes, the way Cake Wallet labels its list. A node someone adds shows the name they gave it.
const NODE_NAMES: Record<string, string> = {
  'xmr-node.cakewallet.com': 'Cake Wallet', 'monero.definitelynotafed.com': 'Definitely Not A Fed', 'xmr.support': 'xmr.support',
  'xmr-01.tari.com': 'Tari', 'xmr.unshakled.net': 'Unshakled', 'chad.fiatfaucet.com': 'Fiat Faucet', 'xmr.marritt.ca': 'Marritt',
  'xmr1.doggett.tech': 'Doggett', 'monero.openinternet.io': 'Open Internet', 'node.sethforprivacy.com': 'Seth For Privacy',
  'node.monerodevs.org': 'MoneroDevs', 'node2.monerodevs.org': 'MoneroDevs #2', 'node3.monerodevs.org': 'MoneroDevs #3',
  'stagenet.xmr.kernal.eu': 'Kernal',
};
interface NodeCheck { url: string; ok: boolean; ms?: number; height?: number; error?: string }
interface CustomNode { url: string; label: string; trusted: boolean }
const nodeHost = (url: string) => { try { return new URL(url).host; } catch { return url; } };
const nodeName = (url: string, custom?: CustomNode) => { if (custom?.label) return custom.label; try { return NODE_NAMES[new URL(url).hostname] ?? nodeHost(url); } catch { return url; } };
// Signal bars like Cake's: three for a quick answer, two for a slow one, one for a very slow one.
const nodeBars = (c?: NodeCheck) => (!c?.ok || c.ms == null ? 0 : c.ms < 400 ? 3 : c.ms < 1200 ? 2 : 1);

function SettingsScreen({ home, nav, prefs, updatePrefs, bioState, setBio, faucet, onClaim, onNames, onLock, onSwitched }: any) {
  const [page, setPage] = useState<SettingsPage>('main');
  const [wallets, setWallets] = useState<WalletList | null>(null);
  const [wid, setWid] = useState('');
  const [wlabel, setWlabel] = useState('');
  const [wseed, setWseed] = useState('');
  const [wheight, setWheight] = useState('');
  const [ik, setIk] = useState({ address: '', view: '', spend: '' });
  const [newSeed, setNewSeed] = useState('');
  const [keys, setKeys] = useState<KeyInfo | null>(null);
  const [showView, setShowView] = useState(false);
  const [showSpend, setShowSpend] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const loadWallets = useCallback(() => call<WalletList>('wallets').then(setWallets).catch(() => {}), []);
  useEffect(() => { loadWallets(); }, [page, loadWallets]);
  const activeWallet = wallets?.list.find((w) => w.id === wallets?.active);
  const selected = wallets?.list.find((w) => w.id === wid);
  const [address, setAddress] = useState('');
  const [copied, setCopied] = useState(false);
  const [names, setNames] = useState<number | null>(null);
  const [speed, setSpeed] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [pass, setPass] = useState(''); const [pass2, setPass2] = useState(''); const [pass3, setPass3] = useState('');
  const [words, setWords] = useState('');
  const [moneroWords, setMoneroWords] = useState(''); const [showMonero, setShowMonero] = useState(false);
  const [bioPass, setBioPass] = useState<string | null>(null);
  // Duress password: whether it's on and the decoy's address. Not offered (available: false) while the decoy is open.
  const [duress, setDuress] = useState<{ available: boolean; on?: boolean; address?: string } | null>(null);
  const [duressSeed, setDuressSeed] = useState({ words: '', address: '' });
  const loadDuress = useCallback(() => call<{ available: boolean; on?: boolean; address?: string }>('duress').then(setDuress).catch(() => {}), []);
  useEffect(() => { if (page === 'security' || page === 'duress') loadDuress(); }, [page, loadDuress]);
  // Built-in Tor (iPhone app): on or off, and how far along it is while it connects.
  const [tor, setTor] = useState<{ wanted: boolean; state: string; progress: number; supported: boolean } | null>(null);
  const [torCheck, setTorCheck] = useState('');
  // Asks a public IP echo which address this page comes from, then whether that's one of Tor's exits.
  const checkTor = async () => {
    setTorCheck(t("Checking"));
    try {
      const { ip } = await (await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(30000) })).json();
      const r = await appBridge!.postMessage({ op: 'torCheck', ip });
      setTorCheck(r?.isTor ? t("Through Tor. Servers see {0}, a Tor exit.", [ip]) : t("Not through Tor. Servers see {0}.", [ip]));
    } catch {
      setTorCheck(t("Couldn't check right now. Try again in a moment."));
    }
  };
  useEffect(() => {
    if (!PHONE || ANDROID || !appBridge || (page !== 'security' && page !== 'main')) return;
    let live = true;
    const tick = () => appBridge!.postMessage({ op: 'torStatus' }).then((r: any) => { if (live && r) setTor(r); }).catch(() => {});
    tick();
    const timer = setInterval(tick, 1500);
    return () => { live = false; clearInterval(timer); };
  }, [page]);
  const [nodes, setNodes] = useState<{ mode: string; current: string | null; builtin: string[]; custom: CustomNode[] } | null>(null);
  const [checks, setChecks] = useState<Record<string, NodeCheck> | null>(null);
  const [form, setForm] = useState({ label: '', address: '', port: '', ssl: true, trusted: false });
  const loadNodes = useCallback(() => call('nodeList').then(setNodes).catch(() => {}), []);
  const testNodes = useCallback(() => { setChecks(null); return call<NodeCheck[]>('checkNodes').then((list) => setChecks(Object.fromEntries(list.map((c) => [c.url, c])))).catch(() => setChecks({})); }, []);
  useEffect(() => {
    if (page === 'network' || page === 'node') loadNodes();
    if (page === 'node') testNodes();
  }, [page, loadNodes, testNodes]);
  useEffect(() => {
    call('primaryAddress').then((r) => setAddress(r.address)).catch(() => {});
    call<SavedName[]>('names').then((list) => setNames(list.length)).catch(() => {});
    call('speed').then(setSpeed).catch(() => {});
  }, []);
  const open = (next: SettingsPage) => {
    setError(''); setDone(''); setPass(''); setPass2(''); setPass3(''); setWords(''); setMoneroWords(''); setShowMonero(false); setBioPass(null);
    if (next === 'addwallet' && page === 'wallets') setWlabel('');
    if (next !== 'restorewallet') setWseed('');
    if (next !== 'importkeys') setIk({ address: '', view: '', spend: '' });
    if (next !== 'restorewallet' && next !== 'importkeys') setWheight('');
    if (next !== 'newwords') setNewSeed('');
    if (next !== 'duresswords') setDuressSeed({ words: '', address: '' });
    if (next !== 'keys') { setKeys(null); setShowView(false); setShowSpend(false); setCopiedKey(''); }
    setPage(next);
  };
  const openWallet = (id: string) => { setWid(id); setWlabel(wallets?.list.find((w) => w.id === id)?.label ?? ''); open('wallet'); };
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(''); try { await work(); } catch (e: any) { setError(String(e?.message ?? e)); } finally { setBusy(false); } };
  // Secrets go through the iPhone app's clipboard (it clears itself after a minute); the address is an ordinary copy.
  const copyKey = (name: string, text: string, secret: boolean) => {
    const write = secret && PHONE && appBridge ? appBridge.postMessage({ op: 'copySecret', text }) : navigator.clipboard.writeText(text);
    write.then(() => { setCopiedKey(name); setTimeout(() => setCopiedKey((c) => (c === name ? '' : c)), 1400); }).catch(() => {});
  };
  const newName = () => wlabel.trim() || `Wallet ${(wallets?.list.length ?? 0) + 1}`;
  const switchTo = (id: string) => { if (id !== wallets?.active) run(async () => { await call('switchWallet', { id }); onSwitched(); }); };
  const kind = bioState?.kind ?? 'Face ID';
  const back = <Head title={t("Settings")} onBack={() => open('main')} />;
  const heading = (text: string) => <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{text}</div>;
  const status = !home ? 'Opening' : home.phase === 'offline' ? 'Offline' : home.synced ? 'Connected' : 'Catching up';

  if (page === 'wallets') {
    const list = wallets?.list ?? [];
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Wallets"))}
        <div className="lede">{t("Each wallet has its own recovery words. One password opens them all.")}</div>
        <div className="sgroup" data-testid="wallet-list">
          {list.map((w) => {
            const cur = w.id === wallets?.active;
            return (
              <div key={w.id} className={`srow ${cur ? 'cur' : ''}`}>
                <button type="button" className="wmain" data-testid={`wallet-row-${w.id}`} disabled={busy} onClick={() => switchTo(w.id)}>
                  <span className="g">{cur ? icon('check') : icon('wallet')}</span>
                  <span className="txt"><span className="t">{w.label}</span><span className="s">{w.viewOnly && <span className="vo" data-testid={`wallet-vo-${w.id}`}>{t("View only")}</span>}{w.address ? shortAddr(w.address) : t("Not opened yet")}</span></span>
                </button>
                <button type="button" className="wmore" aria-label={t("Details for {0}", [w.label])} data-testid={`wallet-more-${w.id}`} onClick={() => openWallet(w.id)}>{icon('caret-right')}</button>
              </div>
            );
          })}
        </div>
        {error && <div className="error">{error}</div>}
        {wallets?.canAdd !== false && <div className="sgroup" style={{ marginTop: 12 }}><Row icon="plus" title={t("Add a wallet")} sub={t("New, restore or view-only")} onClick={() => open('addwallet')} testid="wallet-add" /></div>}
      </div>{nav}</div>
    );
  }

  if (page === 'addwallet') {
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Wallets")} onBack={() => open('wallets')} />
        {heading(t("Add a wallet"))}
        <div className="inline">
          <input data-testid="aw-label" placeholder={t("Name, like Savings")} value={wlabel} onChange={(e) => setWlabel(e.target.value.slice(0, 30))} />
        </div>
        <div style={{ display: 'grid', gap: 9, marginTop: 16 }}>
          <Fold cols="1fr" items={[{ label: busy ? t("Creating") : t("Create a new wallet"), hit: true, id: 'aw-create', disabled: busy, onClick: () => run(async () => {
            const r = await call('addWallet', { label: newName(), mode: 'create' });
            open('newwords');
            setNewSeed(r.seed ?? '');
          }) }]} />
          <Fold cols="1fr" items={[{ label: t("Restore from recovery words"), id: 'aw-restore', onClick: () => open('restorewallet') }]} />
          <Fold cols="1fr" items={[{ label: t("Import from keys"), id: 'aw-keys', onClick: () => open('importkeys') }]} />
        </div>
        {error && <div className="error" data-testid="aw-error">{error}</div>}
      </div>{nav}</div>
    );
  }

  if (page === 'newwords') {
    return (
      <div className="screen"><div className="scroll">
        {heading(t("Write these down."))}
        <div className="lede">{t("These {0} words are this wallet's backup. Anyone with them can take its coins.", [wordCount(newSeed)])}</div>
        <WordGrid words={newSeed} testid="aw-words" />
        <div className="snote">{t("Write them on paper. Never type them into a website.")}</div>
        <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: t("I wrote them down"), hit: true, id: 'aw-words-done', onClick: () => onSwitched() }]} /></div>
      </div></div>
    );
  }

  if (page === 'restorewallet') {
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Add a wallet")} onBack={() => open('addwallet')} />
        {heading(t("Restore a wallet"))}
        <div className="inline">
          <textarea className="addr" data-testid="aw-seed" placeholder={t("Your 12, 16 or 25 words, separated by spaces")} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={wseed} onChange={(e) => setWseed(e.target.value)} />
          {isSixteen(wseed) ? <SixteenNote /> : <input data-testid="aw-height" inputMode="numeric" placeholder={t("Start from block (optional, faster)")} value={wheight} onChange={(e) => setWheight(e.target.value.replace(/\D/g, '').slice(0, 9))} />}
        </div>
        <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: busy ? t("Restoring") : t("Restore wallet"), hit: true, id: 'aw-go', disabled: busy || !wseed.trim(), onClick: () => run(async () => {
          const count = wseed.trim().split(/\s+/).length;
          if (![12, 16, 24, 25].includes(count)) throw new Error(`That's ${count} words. Recovery words are 12, 16 or 25 words.`);
          await call('addWallet', { label: newName(), mode: 'restore', seed: wseed.trim(), restoreHeight: wheight && !isSixteen(wseed) ? Number(wheight) : undefined });
          onSwitched();
        }) }]} /></div>
        {error && <div className="error" data-testid="aw-error">{error}</div>}
      </div>{nav}</div>
    );
  }

  if (page === 'importkeys') {
    const setKey = (name: 'address' | 'view' | 'spend', value: string) => setIk({ ...ik, [name]: value });
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Add a wallet")} onBack={() => open('addwallet')} />
        {heading(t("Import from keys"))}
        <div className="lede">{t("With the address and view key you get a view-only wallet: it sees payments come in but can't send. Add the spend key to send too.")}</div>
        <div className="inline">
          <textarea className="addr" data-testid="ik-address" placeholder={t("Main address (starts with {0})", [MAINNET ? '4' : '5'])} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={ik.address} onChange={(e) => setKey('address', e.target.value)} />
          <input data-testid="ik-view" placeholder={t("Private view key")} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={ik.view} onChange={(e) => setKey('view', e.target.value.trim())} />
          <input data-testid="ik-spend" placeholder={t("Private spend key (leave empty for view-only)")} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={ik.spend} onChange={(e) => setKey('spend', e.target.value.trim())} />
          <input data-testid="ik-height" inputMode="numeric" placeholder={t("Start from block (optional, faster)")} value={wheight} onChange={(e) => setWheight(e.target.value.replace(/\D/g, '').slice(0, 9))} />
        </div>
        <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: busy ? t("Importing") : ik.spend ? t("Import wallet") : t("Import view-only wallet"), hit: true, id: 'ik-go', disabled: busy || !ik.address.trim() || !ik.view, onClick: () => run(async () => {
          await call('addWallet', { label: newName(), mode: 'keys', address: ik.address, viewKey: ik.view, spendKey: ik.spend, restoreHeight: wheight ? Number(wheight) : undefined });
          onSwitched();
        }) }]} /></div>
        {error && <div className="error" data-testid="ik-error">{error}</div>}
      </div>{nav}</div>
    );
  }

  if (page === 'wallet') {
    const isActive = wid === wallets?.active;
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Wallets")} onBack={() => open('wallets')} />
        {heading(selected?.label ?? t("Wallet"))}
        <div className="inline">
          <input data-testid="wd-label" placeholder={t("Name")} value={wlabel} onChange={(e) => setWlabel(e.target.value.slice(0, 30))} />
          <Fold cols="1fr" items={[{ label: busy ? t("Saving") : t("Rename"), id: 'wd-rename', disabled: busy || !wlabel.trim(), onClick: () => run(async () => {
            await call('renameWallet', { id: wid, label: wlabel.trim() });
            await loadWallets();
            setDone(t("Renamed."));
          }) }]} />
        </div>
        {done && <div className="snote" style={{ color: 'var(--up)' }} data-testid="wd-done">{done}</div>}
        {selected?.viewOnly && <div className="snote" data-testid="wd-viewonly">{t("View only. It sees payments coming in and can't send. Payments this wallet sends from another device don't show here, so its balance can read higher than it is.")}</div>}
        {!isActive && <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: busy ? t("Switching") : t("Switch to this wallet"), hit: true, id: 'wd-switch', disabled: busy, onClick: () => switchTo(wid) }]} /></div>}
        {error && <div className="error">{error}</div>}
        <div className="sgroup" style={{ marginTop: 16 }}>
          <Row icon="key" title={t("Show private keys")} sub={t("Behind your password")} end={more()} onClick={() => open('keys')} testid="wd-keys" />
          <Row icon="lock-simple" title={t("Remove this wallet")} end={more()} onClick={() => open('removewallet')} testid="wd-remove" />
        </div>
      </div>{nav}</div>
    );
  }

  if (page === 'keys') {
    if (!keys) {
      return (
        <div className="screen"><div className="scroll">
          <Head title={t("Wallet")} onBack={() => open('wallet')} />
          {heading(t("Private keys"))}
          <div className="lede">{t("Make sure nobody can see your screen, then type your password.")}</div>
          <div className="inline">
            <input type="password" data-testid="keys-password" placeholder={t("Your Walnero password")} autoFocus value={pass} onChange={(e) => setPass(e.target.value)} />
            <Fold cols="1fr" items={[{ label: busy ? t("Checking") : t("Show keys"), hit: true, id: 'keys-show', disabled: busy || !pass, onClick: () => run(async () => {
              const r = await call<KeyInfo>('walletKeys', { id: wid, password: pass });
              setPass('');
              setKeys(r);
            }) }]} />
          </div>
          {error && <div className="error" data-testid="keys-error">{error}</div>}
        </div>{nav}</div>
      );
    }
    return (
      <div className="screen"><div className="scroll">
        <Head title={keys.label} onBack={() => open('wallet')} />
        {heading(t("Private keys"))}
        <div style={{ display: 'flex', marginTop: 10 }}><span className="netchip" style={{ marginLeft: 0 }}>{MAINNET ? t("Monero") : t("Test network")}</span></div>
        <div className="keycard">
          <div className="k">{t("Address")}</div>
          <div className="v" data-testid="keys-address">{keys.address}</div>
          <div className="acts"><button type="button" className="keyact" data-testid="keys-copy-address" onClick={() => copyKey('address', keys.address, false)}>{copiedKey === 'address' ? t("Copied") : t("Copy")}</button></div>
        </div>
        <div className="keycard">
          <div className="k">{t("Private view key")}</div>
          <div className="v" data-testid="keys-view">{showView ? keys.viewKey : KEY_MASK}</div>
          <div className="acts">
            <button type="button" className="keyact" data-testid="keys-reveal-view" onClick={() => setShowView(!showView)}>{showView ? t("Hide") : t("Show")}</button>
            <button type="button" className="keyact" data-testid="keys-copy-view" onClick={() => copyKey('view', keys.viewKey, true)}>{copiedKey === 'view' ? t("Copied") : t("Copy")}</button>
          </div>
          <div className="kn">{t("Sees money coming in, never spends. Safe for an accountant or a view-only wallet.")}</div>
        </div>
        {keys.viewOnly ? (
          <div className="keycard">
            <div className="k">{t("Private spend key")}</div>
            <div className="kn" data-testid="keys-spend-none">{t("Not on this device. This wallet is view-only.")}</div>
          </div>
        ) : (
          <div className="keycard">
            <div className="k">{t("Private spend key")}</div>
            <div className="v" data-testid="keys-spend">{showSpend ? keys.spendKey : KEY_MASK}</div>
            <div className="acts">
              <button type="button" className="keyact" data-testid="keys-reveal-spend" onClick={() => setShowSpend(!showSpend)}>{showSpend ? t("Hide") : t("Show")}</button>
              <button type="button" className="keyact" data-testid="keys-copy-spend" onClick={() => copyKey('spend', keys.spendKey, true)}>{copiedKey === 'spend' ? t("Copied") : t("Copy")}</button>
            </div>
            <div className="kn warn">{t("Anyone with this key can take everything in this wallet. Never paste it into a website.")}</div>
          </div>
        )}
        <div className="keycard">
          <div className="k">{t("Start block")}</div>
          <div className="v" data-testid="keys-height">{keys.restoreHeight}</div>
        </div>
        <div className="snote">{PHONE ? t("Copied keys leave your clipboard after a minute and don't sync to your other devices.") : t("Clear your clipboard after you paste a key.")}</div>
      </div>{nav}</div>
    );
  }

  if (page === 'removewallet') {
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Wallet")} onBack={() => open('wallet')} />
        {heading(t("Remove wallet"))}
        <div className="lede">{t("This deletes the wallet from this device. Its coins stay on the blockchain, and only its recovery words or keys can bring it back. Make sure you have them.")}</div>
        <div className="inline">
          <input type="password" data-testid="rm-password" placeholder={t("Your Walnero password")} autoFocus value={pass} onChange={(e) => setPass(e.target.value)} />
          <Fold cols="1fr" items={[{ label: busy ? t("Removing") : t("Remove wallet"), id: 'rm-go', disabled: busy || !pass, onClick: () => run(async () => {
            const wasActive = wid === wallets?.active;
            await call('removeWallet', { id: wid, password: pass });
            if (wasActive) { onSwitched(); return; }
            await loadWallets();
            open('wallets');
          }) }]} />
        </div>
        {error && <div className="error" data-testid="rm-error">{error}</div>}
      </div>{nav}</div>
    );
  }

  if (page === 'security') {
    const torSub = !tor ? 'Checking' : !tor.supported ? 'Needs iOS 17 or later' : tor.wanted && tor.state === 'ready' ? 'On. Every connection goes through Tor' : tor.wanted ? `Connecting to Tor, ${tor.progress}%` : 'Hides your IP from nodes and price servers';
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Security & Privacy"))}
        {PHONE && bioState?.available && (
          <div className="sgroup">
            <Row icon="scan-smiley" title={kind} sub={t("Two tries, then your password")} testid="set-faceid"
              end={<Toggle on={bioState.enabled || bioPass !== null} label={kind} disabled={busy} onChange={(on) => (on ? setBioPass('') : run(async () => { setBioPass(null); await bio.disable(); setBio(await bio.status()); }))} />} />
          </div>
        )}
        {bioPass !== null && !bioState?.enabled && (
          <div className="inline">
            <input type="password" data-testid="faceid-password" placeholder={t("Your Walnero password")} autoFocus value={bioPass} onChange={(e) => setBioPass(e.target.value)} />
            <Fold cols="1fr" items={[{ label: busy ? t("Turning on") : t("Turn on {0}", [kind]), hit: true, id: 'faceid-confirm', disabled: busy || !bioPass, onClick: () => run(async () => {
              await call('checkPassword', { password: bioPass });
              const r = await bio.enable(bioPass);
              if (!r.ok && r.error !== 'cancel') throw new Error(`${kind} couldn't be turned on.`);
              setBioPass(null); setBio(await bio.status());
            }) }]} />
          </div>
        )}
        {PHONE && !ANDROID && appBridge && (
          <>
            <div className="sgroup">
              <Row icon="globe-hemisphere-west" title={t("Connect through Tor")} sub={torSub} testid="set-tor"
                end={<Toggle on={Boolean(tor?.wanted)} label={t("Connect through Tor")} disabled={busy || !tor?.supported} onChange={(on) => run(async () => {
                  const r = await appBridge!.postMessage({ op: 'tor', on });
                  if (r && r.ok === false) throw new Error(r.message);
                }) } />} />
            </div>
            <div className="snote">{t("Like Tor Browser: Monero nodes, the other coins' servers and price services see a Tor address instead of yours. Slower to open while Tor connects. Turning it off takes effect right away; Tor itself stops the next time the app opens.")}</div>
            {tor?.wanted && tor.state === 'ready' && <button type="button" className="linkish" data-testid="tor-check" onClick={checkTor}>{t("Check my connection")}</button>}
            {torCheck && <div className="snote" data-testid="tor-check-result">{torCheck}</div>}
          </>
        )}
        <div className="sgroup">
          <Row icon="timer" title="Auto-lock" sub={t("Locks after no taps for this long")} end={<span className="v">{prefs.autoLock < 60 ? t("{0} min", [prefs.autoLock]) : t("1 hour")}</span>} />
        </div>
        <div className="seg four">
          {[1, 5, 15, 60].map((m) => <button type="button" key={m} data-testid={`lock-${m}`} className={prefs.autoLock === m ? 'on' : ''} onClick={() => updatePrefs({ autoLock: m })}><span>{m < 60 ? t("{0} min", [m]) : t("1 hour")}</span></button>)}
        </div>
        <div className="sgroup">
          <Row icon="key" title={t("Recovery words")} sub={t("Shown after your password")} end={more()} onClick={() => open('words')} testid="set-words" />
          <Row icon="lock-simple" title={t("Change password")} end={more()} onClick={() => open('password')} testid="set-password" />
          {duress?.available && <Row icon="user-switch" title={t("Duress password")} sub={duress.on ? t("Opens a decoy wallet") : t("If you are ever forced to unlock")} end={more(duress.on ? t("On") : t("Off"))} onClick={() => open('duress')} testid="set-duress" />}
        </div>
        {error && <div className="error">{error}</div>}
        <div className="snote">{t("Your words and keys never leave this {0}. Walnero's servers only send public blockchain data.", [PHONE ? 'phone' : 'computer'])}</div>
      </div>{nav}</div>
    );
  }

  if (page === 'words') {
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Security & Privacy")} onBack={() => open('security')} />
        {heading(t("Recovery words"))}
        {words ? (
          <>
            {showMonero ? (
              <>
                <div className="lede" style={{ fontSize: 13 }}>{t("The same Monero wallet written as 25 words, for Monero-only apps. Your {0} words stay the backup for everything.", [wordCount(words)])}</div>
                <WordGrid words={moneroWords} testid="reveal-monero" />
              </>
            ) : (
              <>
                <div className="lede" style={{ fontSize: 13 }}>{t("Anyone with these {0} words can take your coins. Write them down somewhere safe and never type them into a website.", [wordCount(words)])}</div>
                <WordGrid words={words} testid="reveal-seed" />
              </>
            )}
            {moneroWords && <button type="button" className="linkish" data-testid="toggle-monero-words" onClick={() => setShowMonero(!showMonero)}>{showMonero ? t("Show my {0} words", [wordCount(words)]) : t("Show the 25 Monero words")}</button>}
            <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: t("Hide them"), hit: true, id: 'hide-words', onClick: () => open('security') }]} /></div>
          </>
        ) : (
          <>
            <div className="lede">{t("Make sure nobody can see your screen, then type your password.")}</div>
            <div className="inline">
              <input type="password" data-testid="words-password" placeholder={t("Your Walnero password")} autoFocus value={pass} onChange={(e) => setPass(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && pass) (e.currentTarget.nextElementSibling?.querySelector('button') as HTMLButtonElement)?.click(); }} />
              <Fold cols="1fr" items={[{ label: busy ? t("Checking") : t("Show my words"), hit: true, id: 'show-words', disabled: busy || !pass, onClick: () => run(async () => { const r = await call('revealSeed', { password: pass }); setPass(''); setWords(r.seed); setMoneroWords(r.monero ?? ''); }) }]} />
            </div>
            {error && <div className="error" data-testid="words-error">{error}</div>}
          </>
        )}
      </div>{nav}</div>
    );
  }

  if (page === 'duress') {
    const on = Boolean(duress?.on);
    const where = PHONE ? 'phone' : 'computer';
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Security & Privacy")} onBack={() => open('security')} />
        {heading(t("Duress password"))}
        {on ? (
          <>
            <div className="lede">{t("It's on. Type your duress password instead of your real one and Walnero opens the decoy wallet, with nothing in it that leads to your real wallets.")}</div>
            <div className="keycard">
              <div className="k">{t("Decoy wallet address")}</div>
              <div className="v" data-testid="duress-address">{duress?.address}</div>
              <div className="acts"><button type="button" className="keyact" data-testid="duress-copy" onClick={() => copyKey('decoy', duress?.address ?? '', false)}>{copiedKey === 'decoy' ? t("Copied") : t("Copy")}</button></div>
            </div>
            <div className="snote">{t("Send it a small amount from your real wallet, so it looks like a wallet you use.")}</div>
            {PHONE && bioState?.available && <div className="snote">{t("{0} keeps opening your real wallet. Using the duress password turns {0} off, so nobody can make you open the real wallet with your face. Turn it back on here with your real password.", [kind])}</div>}
            <div className="lede" style={{ marginTop: 22 }}>{t("Turning it off deletes the decoy wallet from this {0}. Its coins stay on the blockchain, and its 12 words bring it back.", [where])}</div>
            <div className="inline">
              <input type="password" data-testid="duress-off-password" placeholder={t("Your Walnero password")} value={pass} onChange={(e) => setPass(e.target.value)} />
              <Fold cols="1fr" items={[{ label: busy ? t("Turning off") : t("Turn off duress password"), id: 'duress-off', disabled: busy || !pass, onClick: () => run(async () => {
                await call('removeDuress', { password: pass });
                setPass('');
                await loadDuress();
              }) }]} />
            </div>
          </>
        ) : (
          <>
            <div className="lede">{t("A second password for when someone forces you to unlock Walnero. It opens a decoy wallet with its own 12 words and its own small balance. Your real wallets stay hidden.")}</div>
            {PHONE && bioState?.available && <div className="snote">{t("{0} keeps opening your real wallet. Using the duress password turns {0} off, so nobody can make you open the real wallet with your face.", [kind])}</div>}
            <div className="inline">
              <input type="password" data-testid="duress-password" placeholder={t("Your Walnero password")} value={pass} onChange={(e) => setPass(e.target.value)} />
              <input type="password" data-testid="duress-new" placeholder={t("Duress password")} value={pass2} onChange={(e) => setPass2(e.target.value)} />
              <input type="password" data-testid="duress-again" placeholder={t("Duress password again")} value={pass3} onChange={(e) => setPass3(e.target.value)} />
              <Fold cols="1fr" items={[{ label: busy ? t("Making the decoy wallet") : t("Set up duress password"), hit: true, id: 'duress-go', disabled: busy || !pass || !pass2 || !pass3, onClick: () => run(async () => {
                if (pass2.length < 8) throw new Error('Use at least 8 characters');
                if (pass2 !== pass3) throw new Error("The duress passwords don't match");
                const r = await call<{ seed: string; address: string }>('setDuress', { password: pass, duress: pass2 });
                setPass(''); setPass2(''); setPass3('');
                setDuressSeed({ words: r.seed, address: r.address });
                setPage('duresswords');
              }) }]} />
            </div>
          </>
        )}
        {error && <div className="error" data-testid="duress-error">{error}</div>}
      </div>{nav}</div>
    );
  }

  if (page === 'duresswords') {
    return (
      <div className="screen"><div className="scroll">
        {heading(t("Write these down."))}
        <div className="lede">{t("These 12 words are the decoy wallet's backup. It's a real wallet, so anyone with them can take its coins.")}</div>
        <WordGrid words={duressSeed.words} testid="duress-words" />
        <div className="keycard">
          <div className="k">{t("Decoy wallet address")}</div>
          <div className="v" data-testid="duress-new-address">{duressSeed.address}</div>
          <div className="acts"><button type="button" className="keyact" onClick={() => copyKey('decoy', duressSeed.address, false)}>{copiedKey === 'decoy' ? t("Copied") : t("Copy")}</button></div>
        </div>
        <div className="snote">{t("Send it a small amount from your real wallet, so it looks like a wallet you use.")}</div>
        <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: t("I wrote them down"), hit: true, id: 'duress-words-done', onClick: () => open('duress') }]} /></div>
      </div></div>
    );
  }

  if (page === 'password') {
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Security & Privacy")} onBack={() => open('security')} />
        {heading(t("Change password"))}
        <div className="lede">{t("It locks Walnero on this {0}. Your recovery words stay the same.", [PHONE ? 'phone' : 'computer'])}</div>
        <div className="inline">
          <input type="password" data-testid="pw-current" placeholder={t("Current password")} value={pass} onChange={(e) => setPass(e.target.value)} />
          <input type="password" data-testid="pw-new" placeholder={t("New password")} value={pass2} onChange={(e) => setPass2(e.target.value)} />
          <input type="password" data-testid="pw-again" placeholder={t("New password again")} value={pass3} onChange={(e) => setPass3(e.target.value)} />
          <Fold cols="1fr" items={[{ label: busy ? t("Changing") : t("Change password"), hit: true, id: 'pw-go', disabled: busy || !pass || !pass2 || !pass3, onClick: () => run(async () => {
            if (pass2.length < 8) throw new Error('Use at least 8 characters');
            if (pass2 !== pass3) throw new Error("The new passwords don't match");
            await call('changePassword', { current: pass, next: pass2 });
            if (bioState?.enabled) {
              const r = await bio.enable(pass2);
              if (!r.ok) await bio.disable();
              setBio(await bio.status());
            }
            setPass(''); setPass2(''); setPass3('');
            setDone(t("Password changed. Use the new one from now on."));
          }) }]} />
        </div>
        {error && <div className="error" data-testid="pw-error">{error}</div>}
        {done && <div className="snote" style={{ color: 'var(--up)' }} data-testid="pw-done">{done}</div>}
      </div>{nav}</div>
    );
  }

  if (page === 'network') {
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Network"))}
        <div className="sgroup">
          <Row icon="globe-hemisphere-west" title={MAINNET ? t("Monero") : t("Test network")} sub={MAINNET ? t("Real network") : t("Stagenet, coins with no value")} end={<span className="v" data-testid="net-status">{status}</span>} />
          <Row icon="hard-drives" title={t("Node")} sub={home?.node ? `${nodeName(home.node, nodes?.custom.find((c) => c.url === home.node))}, ${nodeHost(home.node)}` : t("Picking the fastest")} end={more(nodes && nodes.mode !== 'auto' ? 'Chosen' : 'Auto')} onClick={() => open('node')} testid="set-node" />
          <Row icon="lightning" title={t("Fast open")} sub={t("Walnero feed, checked against {0} server{1}", [NETWORK.nodes.length, NETWORK.nodes.length === 1 ? '' : 's'])} end={<Toggle on={prefs.fastOpen} label={t("Fast open")} onChange={(on) => updatePrefs({ fastOpen: on })} />} />
          <Row icon="cube" title={t("Block")} sub={<span data-testid="height">{home?.target ? t("{0} of {1}", [home.height.toLocaleString('en-US'), home.target.toLocaleString('en-US')]) : t("Checking")}</span>} />
        </div>
        {!prefs.fastOpen && <div className="snote">{t("Fast open is off. Next time Walnero opens, it reads the chain the normal way.")}</div>}
        <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: home?.full?.running ? t("Checking") : t("Run a full check"), id: 'full-check', disabled: busy || !home?.ready || home?.phase === 'slow' || Boolean(home?.full?.running), onClick: () => run(async () => { await call('fullCheck'); }) }]} /></div>
        {home?.full && !home.full.running && <div className="snote" data-testid="full-result">{home.full.error ? t("That didn't finish: {0}", [home.full.error]) : home.full.before === home.full.after ? t("Full check finished. Everything matched.") : prefs.hidden ? t("Full check finished. Your balance changed.") : t("Full check finished. Your balance went from {0} to {1} XMR.", [trim4(home.full.before), trim4(home.full.after)])}</div>}
        {error && <div className="error">{error}</div>}
        <div className="snote">{t("A full check reads every block since your wallet began, without the fast feed. Slow, and nothing can hide from it. Send pauses until it's done.")}</div>
      </div>{nav}</div>
    );
  }

  if (page === 'node') {
    const auto = !nodes || nodes.mode === 'auto';
    const current: string | null = home?.node || nodes?.current || null;
    const custom = nodes?.custom ?? [];
    const list = nodes ? [...nodes.builtin, ...custom.map((c) => c.url)] : [];
    list.sort((a, b) => (a === current ? -1 : b === current ? 1 : 0));
    const choose = (url: string) => run(async () => { await call('useNode', { url }); await loadNodes(); });
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Network")} onBack={() => open('network')} />
        <div className="node-top">
          {heading(t("Node"))}
          <div className="node-acts">
            <button type="button" className="mini" aria-label={t("Test the nodes again")} data-testid="node-retest" onClick={() => { testNodes(); }}>{icon('arrows-clockwise')}</button>
            <button type="button" className="mini" aria-label={t("Add a node")} data-testid="node-add" onClick={() => open('addnode')}>{icon('plus')}</button>
          </div>
        </div>
        <div className="lede" style={{ fontSize: 13.5 }}>{t("Walnero reads the blockchain and sends payments through a Monero node. A node never gets your keys or sees your balance. It can see your IP address and when you send, so use one you trust, or run your own.")}</div>
        <div className="sgroup">
          <Row icon="lightning" title={t("Automatic")} testid="node-auto" sub={auto ? (current ? t("Using {0}, the fastest that answered", [nodeName(current)]) : t("Finding the fastest")) : t("Use the fastest healthy node")}
            end={<Toggle on={auto} label={t("Automatic")} disabled={busy || !nodes} onChange={(on) => choose(on ? 'auto' : (current ?? list[0] ?? 'auto'))} />} />
        </div>
        <div className="nodes" data-testid="node-list">
          {list.map((url) => {
            const c = checks?.[url]; const mine = custom.find((x) => x.url === url); const bars = nodeBars(c); const isCurrent = url === current;
            return (
              <div key={url} className={`nrow ${isCurrent ? 'cur' : ''}`}>
                <button type="button" className="nmain" data-testid={`node-${nodeHost(url)}`} disabled={busy} onClick={() => { if (!isCurrent || auto) choose(url); }}>
                  <span className="ncheck">{isCurrent ? icon('check') : null}</span>
                  <span className="ntxt">
                    <span className="nn">{nodeName(url, mine)}{!mine && <i className="vb" aria-label={t("Built in")}>{icon('seal-check')}</i>}{mine?.trusted && <em className="ntag">{t("Trusted")}</em>}</span>
                    <span className="na">{nodeHost(url)}</span>
                  </span>
                  <span className="nstat">
                    {!checks ? <span className="ms">{t("Testing")}</span> : c?.ok
                      ? <><span className={`sig s${bars}`}><i /><i /><i /></span><span className="ms">{c.ms}{' '}{t("ms")}</span></>
                      : <span className="ndown">{c?.error ?? t("Not answering")}</span>}
                  </span>
                </button>
                {mine && <button type="button" className="nrm" data-testid={`node-remove-${nodeHost(url)}`} disabled={busy} onClick={() => run(async () => { await call('removeNode', { url }); await loadNodes(); testNodes(); })}>{t("Remove")}</button>}
              </div>
            );
          })}
        </div>
        {error && <div className="error" data-testid="node-error">{error}</div>}
        <div className="snote">{prefs.fastOpen ? t("Fast open also checks its quick feed against a few other public nodes. Turn Fast open off in Network to sync only through the node you pick.") : t("Fast open is off, so your wallet syncs only through the node you pick.")}</div>
      </div>{nav}</div>
    );
  }

  if (page === 'addnode') {
    const add = () => run(async () => {
      const raw = form.address.trim();
      if (!raw) throw new Error('Type the node address');
      let u: URL;
      try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `${form.ssl ? 'https' : 'http'}://${raw}`); } catch { throw new Error("That address doesn't look right. Try node.example.com"); }
      if (form.port.trim()) u.port = form.port.replace(/\D/g, '');
      if (PHONE && u.protocol !== 'https:') throw new Error('On iPhone a node has to use SSL. Turn on Use SSL, or use an https address.');
      // Chrome asks the person once before Walnero may talk to a site it doesn't know.
      const permissions = (globalThis as any).chrome?.permissions;
      if (!PHONE && permissions?.request && !(await permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] }))) throw new Error('Walnero needs your OK in Chrome to talk to that node.');
      await call('addNode', { url: `${u.protocol}//${u.host}`, label: form.label, trusted: form.trusted }).catch((e: any) => {
        const text = String(e?.message ?? e);
        throw new Error(PHONE && /Couldn't reach|didn't answer/.test(text) ? `${text} On iPhone the node also has to allow apps to connect to it.` : text);
      });
      setForm({ label: '', address: '', port: '', ssl: true, trusted: false });
      open('node');
    });
    return (
      <div className="screen"><div className="scroll">
        <Head title={t("Node")} onBack={() => open('node')} />
        {heading(t("Add a node"))}
        <div className="inline">
          <input data-testid="an-label" placeholder={t("Name, like My node (optional)")} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          <input data-testid="an-address" placeholder={t("Address, like node.example.com")} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          <input data-testid="an-port" inputMode="numeric" placeholder={t("Port, like 18089 (optional)")} value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value.replace(/\D/g, '').slice(0, 5) })} />
        </div>
        <div className="sgroup">
          <Row icon="lock-simple" title={t("Use SSL")} sub={t("On for https nodes, which is most public ones")} end={<Toggle on={form.ssl} label={t("Use SSL")} onChange={(on) => setForm({ ...form, ssl: on })} />} testid="an-ssl" />
          <Row icon="shield-check" title={t("Trusted")} sub={t("Only for a node you run yourself. It skips some safety checks to sync faster.")} end={<Toggle on={form.trusted} label={t("Trusted")} onChange={(on) => setForm({ ...form, trusted: on })} />} testid="an-trusted" />
        </div>
        <div style={{ marginTop: 16 }}><Fold cols="1fr" items={[{ label: busy ? t("Testing it") : t("Test and use"), hit: true, id: 'an-go', disabled: busy || !form.address.trim(), onClick: add }]} /></div>
        {error && <div className="error" data-testid="an-error">{error}</div>}
        <div className="snote">{ANDROID ? t("On this phone, a node has to use SSL and allow apps to connect to it. Many home nodes need that switched on first.") : PHONE ? t("On iPhone, a node has to use SSL and allow apps to connect to it. Many home nodes need that switched on first. Tor nodes aren't supported yet.") : t("Chrome asks once for permission to talk to the node. Tor nodes aren't supported yet.")}</div>
      </div>{nav}</div>
    );
  }

  if (page === 'developer') {
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Developer settings"))}
        <div className="lede">{t("For trying things out. Nothing here touches your real Monero.")}</div>
        {PHONE && (
          <>
            <div className="sgroup">
              <Row icon="code" title={t("Test network")} sub={t("Balances and sends use free test coins")} testid="set-testnet"
                end={<Toggle on={!MAINNET} label={t("Test network")} onChange={(on) => switchNet(on ? 'stagenet' : 'mainnet')} />} />
            </div>
            <div className="seg">
              <button type="button" className={MAINNET ? '' : 'on'} disabled={MAINNET}><span>{t("Stagenet")}</span></button>
              <button type="button" disabled><span>{t("Testnet, later")}</span></button>
            </div>
            {!MAINNET && <Faucet state={faucet} onClaim={onClaim} />}
          </>
        )}
        <div className="sgroup">
          <Row icon="lightning" title={t("Open speed")} sub={<span className="speed" data-testid="open-speed">{speed ? speedText(speed) : t("Measuring this open")}</span>} end={<span>{speed && !speed.fast ? t("Normal sync") : ''}</span>} />
          <Row icon="timer" title={t("Show timings on Home")} sub={t("For checking instant open")} end={<Toggle on={prefs.timings} label={t("Show timings on Home")} onChange={(on) => updatePrefs({ timings: on })} />} />
        </div>
        <div className="snote">{t("Test coins have no value and can't be sent to real Monero. Your real wallet stays as it is while this is on.")}</div>
      </div>{nav}</div>
    );
  }

  if (page === 'notifications') {
    const n = { ...DEFAULT_PREFS.notify, ...prefs.notify };
    const flip = async (key: keyof NotifyPrefs, on: boolean) => {
      if (key === 'system' && on && PHONE && appBridge) await appBridge.postMessage({ op: 'notifyAsk' }).catch(() => {});
      updatePrefs({ notify: { ...n, [key]: on } });
    };
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Notifications"))}
        <p className="lede">{t("Worked out on this device, so no server ever sees your wallet. They come while Walnero is unlocked.")}</p>
        <div className="sgroup">
          <Row icon="bell" title={ANDROID ? t("Show on this phone") : PHONE ? t("Show on this iPhone") : t("Show on this computer")} end={<Toggle on={n.system} label={t("Show notifications")} onChange={(on) => flip('system', on)} />} testid="notify-system" />
        </div>
        <div className="sgroup">
          <Row icon="arrow-down-left" title={t("Money received")} end={<Toggle on={n.received} label={t("Money received")} onChange={(on) => flip('received', on)} />} testid="notify-received" />
          <Row icon="arrow-up-right" title={t("Payment confirmed")} end={<Toggle on={n.sent} label={t("Payment confirmed")} onChange={(on) => flip('sent', on)} />} testid="notify-sent" />
          <Row icon="warning" title={t("Payment failed")} end={<Toggle on={n.failed} label={t("Payment failed")} onChange={(on) => flip('failed', on)} />} testid="notify-failed" />
          <Row icon="image-square" title={t("New collectible")} end={<Toggle on={n.nfts} label={t("New collectible")} onChange={(on) => flip('nfts', on)} />} testid="notify-nfts" />
        </div>
      </div>{nav}</div>
    );
  }

  if (page === 'language') {
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Language"))}
        <div className="nodes" data-testid="language-list">
          {LANGUAGES.map((l) => (
            <div key={l.code} className={`nrow ${l.code === language() ? 'cur' : ''}`}>
              <button type="button" className="nmain" data-testid={`lang-${l.code}`} onClick={() => { if (l.code === language()) return; chooseLanguage(l.code); location.reload(); }}>
                <span className="ncheck">{l.code === language() ? icon('check') : null}</span>
                <span className="ntxt"><span className="nn">{l.name}</span></span>
              </button>
            </div>
          ))}
        </div>
      </div>{nav}</div>
    );
  }

  if (page === 'currency') {
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Currency"))}
        <div className="nodes" data-testid="currency-list">
          {CURRENCIES.map((c) => (
            <div key={c.code} className={`nrow ${c.code === (prefs.currency || 'USD') ? 'cur' : ''}`}>
              <button type="button" className="nmain" data-testid={`cur-${c.code}`} onClick={() => updatePrefs({ currency: c.code })}>
                <span className="ncheck">{c.code === (prefs.currency || 'USD') ? icon('check') : null}</span>
                <span className="ntxt"><span className="nn">{c.code}</span><span className="na">{t(c.name)}</span></span>
              </button>
            </div>
          ))}
        </div>
      </div>{nav}</div>
    );
  }

  if (page === 'sites') return <SitesPage back={back} nav={nav} />;
  if (page === 'quantum') return <QuantumPage back={back} nav={nav} />;

  if (page === 'help') {
    return (
      <div className="screen"><div className="scroll">
        {back}
        {heading(t("Help"))}
        <div className="qa">{HELP.map(([q, a]) => <div key={q}><h4>{t(q!)}</h4><p>{t(a!)}</p></div>)}</div>
      </div>{nav}</div>
    );
  }

  return (
    <div className="screen"><div className="scroll">
      <div className="title" style={{ fontSize: 36, marginTop: 8 }}>{t("Settings")}</div>
      <div className="who">
        <div style={{ minWidth: 0 }}>
          <div className="n">{shownLabel(activeWallet?.label) || (MAINNET ? t("Main wallet") : t("Test wallet"))}</div>
          <button type="button" className="a" data-testid="copy-main" onClick={async () => { if (!address) return; await navigator.clipboard.writeText(address); setCopied(true); setTimeout(() => setCopied(false), 1400); }}>
            {copied ? t("Copied") : address ? shortAddr(address) : t("Getting your address")} {icon(copied ? 'check' : 'copy')}
          </button>
        </div>
        <span className="netchip" data-testid="network">{MAINNET ? t("Monero") : t("Test network")}</span>
      </div>
      <div className="sgroup">
        <Row icon="wallet" title={t("Wallets")} sub={t("Switch, add or remove wallets")} end={more(wallets ? String(wallets.list.length) : '')} onClick={() => open('wallets')} testid="set-wallets" />
        <Row icon="shield-check" title={t("Security & Privacy")} sub={t("{0}recovery words, auto-lock", [PHONE && bioState?.available ? `${kind}, ` : ''])} end={more()} onClick={() => open('security')} testid="set-security" />
        <Row icon="atom" title={t("Quantum safety")} sub={t("Post-quantum encryption, and where each coin stands")} end={more()} onClick={() => open('quantum')} testid="set-quantum" />
        <Row icon="at" title={t("Names")} sub={t("Addresses you saved, like @kestrel")} end={more(names == null ? '' : String(names))} onClick={onNames} testid="set-names" />
      </div>
      <div className="sgroup">
        <Row icon="bell" title={t("Notifications")} sub={t("Money received, payments, collectibles")} end={more()} onClick={() => open('notifications')} testid="set-notifications" />
        <Row icon="translate" title={t("Language")} end={more(LANGUAGES.find((l) => l.code === language())?.name ?? 'English')} onClick={() => open('language')} testid="set-language" />
        <Row icon="currency-circle-dollar" title={t("Currency")} end={more(prefs.currency || 'USD')} onClick={() => open('currency')} testid="set-currency" />
        {!PHONE && <Row icon="plugs-connected" title={t("Connected sites")} sub={t("Sites that can ask your Ethereum and Solana accounts")} end={more()} onClick={() => open('sites')} testid="set-sites" />}
      </div>
      <div className="sgroup">
        <Row icon="globe-hemisphere-west" title={t("Network")} sub={t("Servers, fast open, full check")} end={more(MAINNET ? 'Monero' : 'Test')} onClick={() => open('network')} testid="set-network" />
        <Row icon="code" title={t("Developer settings")} sub={PHONE ? t("Test network, open speed") : t("Open speed, timings")} end={more(PHONE ? (MAINNET ? 'Off' : 'On') : '')} onClick={() => open('developer')} testid="set-developer" />
      </div>
      <div className="sgroup">
        <Row icon="question" title={t("Help")} end={more()} onClick={() => open('help')} testid="set-help" />
        <Row icon="info" title={t("About Walnero")} end={<span>{APP_VERSION}</span>} />
      </div>
      <div style={{ marginTop: 18 }}><Fold cols="1fr" items={[{ label: t("Lock Walnero"), id: 'lock', onClick: onLock }]} /></div>
    </div>{nav}</div>
  );
}

// Addresses saved under a name. Sentence style like Send: "Save <address> as @name".
function NamesScreen({ nav, onSend }: { nav: ReactNode; onSend: (name: string) => void }) {
  const [list, setList] = useState<SavedName[] | null>(null);
  const [mode, setMode] = useState<'list' | 'add' | SavedName>('list');
  const [name, setName] = useState(''); const [addr, setAddr] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const load = useCallback(() => call<SavedName[]>('names').then(setList).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setBusy(true); setError('');
    try { await call('saveName', { name, address: addr }); await load(); setMode('list'); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  if (mode === 'add') {
    return (
      <div className="screen">
        <Head title={t("New name")} onBack={() => { setError(''); setMode('list'); }} />
        <div className="word in" style={{ marginTop: 8 }}>{t("Save")}</div>
        <textarea className="addr in" style={{ ['--d' as string]: 1 }} data-testid="name-address" placeholder={t("Paste a {0} address", [NETWORK_WORDS])} autoFocus spellCheck={false} value={addr} onChange={(e) => { setAddr(e.target.value.trim()); setError(''); }} />
        <div className="word in" style={{ ['--d' as string]: 2 }}>{t("as")}</div>
        <label className={`chip pop-in ${name ? 'hit' : ''}`}><span>@</span><input data-testid="name-input" placeholder="name" spellCheck={false} autoComplete="off" value={name} onChange={(e) => { setName(e.target.value.replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase().slice(0, 20)); setError(''); }} onKeyDown={(e) => { if (e.key === 'Enter' && name && addr) save(); }} /></label>
        {error && <div className="error" data-testid="name-error">{error}</div>}
        <div className="grow" />
        <div style={{ paddingBottom: 22 }}><Fold cols="1fr" items={[{ label: busy ? t("Saving") : t("Save name"), hit: true, id: 'name-save', disabled: busy || !name || !addr, onClick: save }]} /></div>
      </div>
    );
  }

  if (typeof mode === 'object') {
    return (
      <div className="screen">
        <Head title={t("Names")} onBack={() => setMode('list')} />
        <div className="name-big in" data-testid="name-title">@{mode.name}</div>
        <div className="full in" style={{ ['--d' as string]: 1 }}>{mode.address}</div>
        <div className="note in" style={{ ['--d' as string]: 2, marginTop: 10 }}>{t("Saved on this device only. Nobody else can look this name up.")}</div>
        <div className="grow" />
        <div style={{ display: 'grid', gap: 9, paddingBottom: 22 }}>
          <Fold cols="1fr" items={[{ label: t("Send to @{0}", [mode.name]), hit: true, id: 'name-send', onClick: () => onSend(mode.name) }]} />
          <Fold cols="1fr" items={[{ label: t("Remove"), id: 'name-remove', onClick: async () => { await call('removeName', { name: mode.name }); setMode('list'); load(); } }]} />
        </div>
      </div>
    );
  }

  return (
    <div className="screen">
      <div className="title" style={{ fontSize: 36, marginTop: 8 }}>{t("Names")}</div>
      <div className="note" style={{ marginTop: 6 }}>{t("Addresses you've saved under a name, so you can send without pasting.")}</div>
      <div className="stack" data-testid="names">
        {list?.length ? list.map((n, i) => (
          <button className="slip row-button" key={n.name} data-testid={`name-row-${n.name}`} style={{ ['--i' as string]: Math.min(i, 5), ['--tone' as string]: TONES[Math.min(i, 5)], zIndex: 10 - Math.min(i, 9) }} onClick={() => setMode(n)}>
            <div className="glyph at">{n.name.slice(0, 1).toUpperCase()}</div><div><div className="name">@{n.name}</div><div className="note">{shortAddr(n.address)}</div></div><div className="end note">{icon('arrow-right')}</div>
          </button>
        )) : <div className="empty" data-testid="names-empty">{list ? t("No names yet. Save an address as @kestrel and it shows up when you send.") : t("Loading")}</div>}
      </div>
      {error && <div className="error">{error}</div>}
      <div className="grow" />
      <div style={{ paddingBottom: 100 }}><Fold cols="1fr" items={[{ label: t("Add a name"), hit: true, id: 'name-add', onClick: () => { setName(''); setAddr(''); setError(''); setMode('add'); } }]} /></div>
      {nav}
    </div>
  );
}

// Two pages, the way Phantom does it: pick the password, then type it again on a page of its own. The eye shows what's typed.
// Making a wallet and restoring one ask for the password the same way: pick it on one page, type it again on the next.
const Pips = ({ step, of }: { step: number; of: number }) => (
  <div className="pips" aria-label={t("Step {0} of {1}", [step, of])}>{Array.from({ length: of }, (_, i) => <i key={i} className={i < step ? 'on' : ''} />)}</div>
);

function PasswordPages({ again, a, setA, b, setB, show, setShow, onType, pickLede, againLede }: any) {
  const field = (testid: string, value: string, set: (v: string) => void, placeholder: string) => (
    <div className="pwf">
      <input data-testid={testid} type={show ? 'text' : 'password'} placeholder={placeholder} autoFocus autoCapitalize="off" autoCorrect="off" spellCheck={false} value={value} onChange={(e) => { set(e.target.value); onType(); }} />
      <button type="button" className="eye" data-testid={`${testid}-eye`} aria-label={show ? t("Hide password") : t("Show password")} onClick={() => setShow(!show)}>{icon(show ? 'eye-slash' : 'eye')}</button>
    </div>
  );
  return again ? (
    <>
      <div className="title" style={{ marginTop: 18 }}>{t("Type it again.")}</div>
      <div className="lede">{againLede}</div>
      {field('password2', b, setB, t("Same password again"))}
      <div className="chk"><span className={b.length > 0 && a === b ? 'met' : ''}>{icon('check')}{t("Both match")}</span></div>
    </>
  ) : (
    <>
      <div className="title" style={{ marginTop: 18 }}>{t("Pick a password.")}</div>
      <div className="lede">{pickLede}</div>
      {field('password', a, setA, t("Password"))}
      <div className="chk"><span className={a.length >= 8 ? 'met' : ''}>{icon('check')}{t("At least 8 characters")}</span></div>
    </>
  );
}

// The first password page checks the length, the second checks it matches. Returns the note to show, or '' to move on.
const passwordNote = (again: boolean, a: string, b: string) =>
  !again ? (a.length < 8 ? t("Use at least 8 characters") : '') : a !== b ? t("That's not the same password. Try again, or go back to change it.") : '';

function PasswordScreen({ onSubmit, busy, error, Head }: any) {
  const [again, setAgain] = useState(false);
  const [a, setA] = useState(''); const [b, setB] = useState(''); const [note, setNote] = useState(''); const [show, setShow] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const problem = passwordNote(again, a, b);
    if (problem) return setNote(problem);
    setNote('');
    if (!again) { setB(''); setAgain(true); return; }
    onSubmit(a);
  };
  return (
    <form className="screen" key={again ? 'again' : 'pick'} onSubmit={submit}>
      {again ? <Head title={t("New wallet")} onBack={() => { setAgain(false); setNote(''); }} /> : <Head title={t("New wallet")} back="welcome" />}
      <Pips step={again ? 2 : 1} of={2} />
      <PasswordPages again={again} a={a} setA={setA} b={b} setB={setB} show={show} setShow={setShow} onType={() => setNote('')}
        pickLede={t("It locks Walnero on this device. It can't be reset, so keep it safe.")}
        againLede={t("Just to be sure it's the one you meant. It can't be reset, so a typo now would lock you out.")} />
      {(note || error) && <div className="error" data-testid="password-error">{note || error}</div>}
      <div className="grow" />
      <div className="two one"><button className="sk hit" data-testid={again ? 'password-go' : 'password-next'} disabled={busy}><span>{busy ? t("Making your wallet") : again ? t("Make my wallet") : t("Continue")}</span></button></div>
      {busy && (
        <div className="making" aria-live="polite">
          <img className="mk-w" src="/brand/w-white.png" alt="" />
          <div className="mk-h X">{t("Making your wallet")}</div>
          <div className="mk-s">{t("Right here on this device. Nothing goes to a server.")}</div>
          <div className="mk-list">
            <span>{t("Making your 12 recovery words")}</span>
            <span>{t("Locking them behind your password")}</span>
            <span>{t("Adding Monero, Bitcoin and more")}</span>
          </div>
          <i className="spin" />
        </div>
      )}
    </form>
  );
}

// Restoring is three pages: the words (or keys), then the password on its own, then the password again. The words are
// checked before the password is asked for, so a typo shows up next to them.
function RestoreScreen({ onSubmit, busy, error, Head }: any) {
  const [step, setStep] = useState<'words' | 'pick' | 'again'>('words');
  const [seed, setSeed] = useState(''); const [height, setHeight] = useState(''); const [note, setNote] = useState('');
  const [a, setA] = useState(''); const [b, setB] = useState(''); const [show, setShow] = useState(false); const [checking, setChecking] = useState(false);
  // Like Cake Wallet's restore: from the recovery words, or from keys (address and view key, spend key optional).
  const [useKeys, setUseKeys] = useState(false);
  const [ik, setIk] = useState({ address: '', viewKey: '', spendKey: '' });
  const source = () => (useKeys ? ik : { seed });
  // If the restore itself fails, its reason shows on the words page, where it can be fixed and tried again.
  useEffect(() => { if (error && !busy) setStep('words'); }, [error, busy]);
  const keyInput = (name: 'viewKey' | 'spendKey', placeholder: string) => <input style={{ marginTop: 8 }} data-testid={`restore-${name === 'viewKey' ? 'view' : 'spend'}`} placeholder={placeholder} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={ik[name]} onChange={(e) => { setIk({ ...ik, [name]: e.target.value.trim() }); setNote(''); }} />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (step === 'words') {
      if (useKeys && (!ik.address.trim() || !ik.viewKey)) return setNote(t("Paste the address and the private view key"));
      if (!useKeys && !seed.trim()) return setNote(t("Type or paste your recovery words"));
      setNote(''); setChecking(true);
      try { await call('checkSource', source()); setStep('pick'); } catch (err: any) { setNote(String(err?.message ?? err)); } finally { setChecking(false); }
      return;
    }
    const problem = passwordNote(step === 'again', a, b);
    if (problem) return setNote(problem);
    setNote('');
    if (step === 'pick') { setB(''); setStep('again'); return; }
    onSubmit(source(), a, height && (useKeys || !isSixteen(seed)) ? Number(height) : undefined);
  };
  const back = () => { setNote(''); setStep(step === 'again' ? 'pick' : 'words'); };
  return (
    <form className="screen" key={step} onSubmit={submit}>
      {step === 'words' ? <Head title={t("Restore")} back="welcome" /> : <Head title={t("Restore")} onBack={back} />}
      <Pips step={step === 'words' ? 1 : step === 'pick' ? 2 : 3} of={3} />
      {step === 'words' ? (
        <>
          <div className="title" style={{ fontSize: 36, marginTop: 16 }}>{useKeys ? t("Enter your keys.") : t("Enter your recovery words.")}</div>
          {useKeys ? (
            <>
              <textarea style={{ marginTop: 14, height: 84 }} data-testid="restore-address" placeholder={t("Main address (starts with {0})", [MAINNET ? '4' : '5'])} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoFocus value={ik.address} onChange={(e) => { setIk({ ...ik, address: e.target.value }); setNote(''); }} />
              {keyInput('viewKey', t("Private view key"))}
              {keyInput('spendKey', t("Private spend key (empty for view-only)"))}
            </>
          ) : (
            <textarea style={{ marginTop: 14, height: 112 }} data-testid="restore-seed" placeholder={t("Your 12, 16 or 25 words, separated by spaces")} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoFocus value={seed} onChange={(e) => { setSeed(e.target.value); setNote(''); }} />
          )}
          <button type="button" className="linkish" data-testid="restore-switch" onClick={() => { setUseKeys(!useKeys); setNote(''); }}>{useKeys ? t("Use recovery words instead") : t("Use keys instead")}</button>
          {!useKeys && isSixteen(seed) ? <SixteenNote /> : <input style={{ marginTop: 8 }} data-testid="restore-height" inputMode="numeric" placeholder={t("Start from block (optional, faster)")} value={height} onChange={(e) => setHeight(e.target.value.replace(/\D/g, ''))} />}
        </>
      ) : (
        <PasswordPages again={step === 'again'} a={a} setA={setA} b={b} setB={setB} show={show} setShow={setShow} onType={() => setNote('')}
          pickLede={t("It locks Walnero on this device. If you ever forget it, restore again from your words.")}
          againLede={t("Just to be sure it's the one you meant.")} />
      )}
      {(note || (step === 'words' && error)) && <div className="error" data-testid="restore-error">{note || error}</div>}
      <div className="grow" />
      <div style={{ paddingBottom: 22 }}><div className="fold">
        {step === 'words' && <button className="sk hit" data-testid="restore-next" disabled={checking}><span>{checking ? t("Checking") : t("Continue")}</span></button>}
        {step === 'pick' && <button className="sk hit" data-testid="password-next"><span>{t("Continue")}</span></button>}
        {step === 'again' && <button className="sk hit" data-testid="restore-go" disabled={busy}><span>{busy ? t("Restoring") : t("Restore wallet")}</span></button>}
      </div></div>
    </form>
  );
}

// With Face ID on, the lock screen asks for a face as soon as it shows. Two misses (iOS's own rule) or "Use Password" bring
// the password field back.
function LockedScreen({ onSubmit, busy, error, bio: b, onBio }: any) {
  const [password, setPassword] = useState('');
  const [typing, setTyping] = useState(!b?.enabled);
  const started = useRef(false);
  const tryBio = () => onBio().then((ok: boolean) => { if (!ok) setTyping(true); });
  useEffect(() => { if (b?.enabled && !started.current) { started.current = true; tryBio(); } }, [b?.enabled]);
  return (
    <form className="screen lk" onSubmit={(e) => { e.preventDefault(); if (typing) onSubmit(password); else tryBio(); }}>
      <div className="lk-top"><img src="/brand/w-white.png" alt="" />Walnero</div>
      <div className="title X lk-t">{t("Welcome back.")}</div>
      <div className="lede">{b?.enabled ? t("Your keys never leave this device. Only your {0} or your password opens them.", [b.kind]) : t("Your keys never leave this device. Only your password opens them.")}</div>
      {typing && <input style={{ marginTop: 22 }} data-testid="unlock-password" type="password" placeholder={t("Password")} autoFocus={!b?.enabled} value={password} onChange={(e) => setPassword(e.target.value)} />}
      {error && <div className="error" data-testid="unlock-error">{error}</div>}
      <div className="grow" />
      {!typing && b?.enabled && <button className="bio-b" data-testid="unlock-go" disabled={busy}><span>{icon(b.kind === 'Face ID' ? 'scan-smiley' : 'fingerprint')}</span>{busy ? t("Unlocking") : t("Tap to unlock with {0}", [b.kind])}</button>}
      <div className="grow" />
      <div className="two one">
        {typing && <button className="sk hit" data-testid="unlock-go" disabled={busy}><span>{busy ? t("Unlocking") : t("Unlock")}</span></button>}
        {b?.enabled && <button type="button" className="sk" data-testid={typing ? 'use-faceid' : 'use-password'} onClick={() => (typing ? tryBio() : setTyping(true))}><span>{icon(typing ? (b.kind === 'Face ID' ? 'scan-smiley' : 'fingerprint') : 'key')}{typing ? t("Use {0}", [b.kind]) : t("Use password")}</span></button>}
      </div>
    </form>
  );
}

// OpenAlias: the name typed, who it says it is, whether DNSSEC vouched for the answer, and the address it gave.
function AliasCard({ alias }: { alias: Alias }) {
  return (
    <div className="alias fade-in" data-testid="alias-found">
      <div className="who"><b data-testid="alias-title">{alias.title || alias.name}</b><span className={alias.secure ? 'dnssec' : 'dnssec no'} data-testid="alias-check">{alias.secure ? <>{icon('seal-check')}{' '}{t("Verified by DNSSEC")}</> : t("Not DNSSEC verified")}</span></div>
      {!alias.secure && <div className="warnline">{t("Anyone between you and")}{' '}{alias.name.split('@').pop()}{' '}{t("could have changed this answer. Check the address with them before sending.")}</div>}
    </div>
  );
}

// Add a token by its contract (Ethereum, Tron) or mint (Solana) address. It's looked up on its own chain first, so what
// shows is what the contract says about itself, and a token missing from verified lists says so.
const ADD_CHAINS = [['eth', 'Ethereum'], ['sol', 'Solana'], ['trx', 'Tron']] as const;
function AddTokenScreen({ onBack, onAdded }: { onBack: () => void; onAdded: () => void }) {
  const [chain, setChain] = useState<'eth' | 'sol' | 'trx'>('eth');
  const [address, setAddress] = useState('');
  const [meta, setMeta] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(''); try { await work(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  const edit = () => { setMeta(null); setError(''); };
  return (
    <div className="screen push"><div className="scroll">
      <Head title={t("Manage tokens")} onBack={onBack} />
      <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{t("Add a token")}</div>
      <div className="lede">{t("Paste the token's contract address. Only add tokens you trust: anyone can make one with any name.")}</div>
      <div className="chainseg" role="tablist" data-testid="add-chain">
        {ADD_CHAINS.map(([key, label]) => <button type="button" key={key} role="tab" aria-selected={chain === key} className={chain === key ? 'on' : ''} data-testid={`add-chain-${key}`} onClick={() => { setChain(key); edit(); }}>{label}</button>)}
      </div>
      <div className="inline">
        <textarea className="addr" data-testid="add-address" placeholder={chain === 'eth' ? t("Contract address (0x...)") : chain === 'sol' ? t("Mint address") : t("Contract address (T...)")} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={address} onChange={(e) => { setAddress(e.target.value.replace(/\s+/g, '')); edit(); }} />
      </div>
      {meta && (
        <div className="facts" data-testid="add-found">
          <div className="in"><span>{t("Name")}</span><b data-testid="add-name">{meta.name}</b></div>
          <div className="in" style={{ ['--d' as string]: 1 }}><span>{t("Symbol")}</span><b data-testid="add-symbol">{meta.symbol}</b></div>
          <div className="in" style={{ ['--d' as string]: 2 }}><span>{t("Decimals")}</span><b>{meta.decimals}</b></div>
        </div>
      )}
      {meta && !meta.listed && <div className="snote warnline" data-testid="add-unlisted">{t("Not on a verified token list. Check this address with the token's maker before you trust it.")}</div>}
      {meta?.already && <div className="snote" data-testid="add-already">{meta.already}{' '}{t("is already in your list.")}</div>}
      {error && <div className="error" data-testid="add-error">{error}</div>}
      <div style={{ marginTop: 16, paddingBottom: 22 }}>
        {meta && !meta.already
          ? <Fold cols="1fr" items={[{ label: busy ? t("Adding") : t("Add {0}", [meta.symbol]), hit: true, id: 'add-go', disabled: busy, onClick: () => run(async () => { await call('addToken', { chain, address }); onAdded(); }) }]} />
          : <Fold cols="1fr" items={[{ label: busy ? t("Looking it up") : t("Look it up"), hit: Boolean(address), id: 'add-lookup', disabled: busy || address.length < 30, onClick: () => run(async () => setMeta(await call('lookupToken', { chain, address }))) }]} />}
      </div>
    </div></div>
  );
}

// Collectibles: NFTs on the Ethereum address, like Phantom's grid. Their pictures load from wherever each NFT keeps them.
function NftsScreen({ nfts, onBack, onOpen }: { nfts: { available: boolean; list: NftInfo[] } | null; onBack: () => void; onOpen: (n: NftInfo) => void }) {
  return (
    <div className="screen push"><div className="scroll">
      <Head title={t("Wallet")} onBack={onBack} />
      <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{t("Collectibles")}</div>
      {!nfts ? <div className="empty">{t("Loading")}</div> : !nfts.list.length ? <div className="empty" data-testid="nfts-empty">{t("No NFTs on your Ethereum address yet. Ones you receive show up here.")}</div> : (
        <div className="nftgrid" data-testid="nft-grid">
          {nfts.list.map((n, i) => (
            <button type="button" key={n.contract + n.tokenId} className="nftcard" data-testid={`nft-${i}`} onClick={() => onOpen(n)}>
              <span className="nimg">{n.image ? <img src={n.image} alt="" loading="lazy" /> : icon('image-square')}</span>
              <span className="nname">{n.name}</span>
              <span className="ncoll">{n.collection}</span>
            </button>
          ))}
        </div>
      )}
      <div className="snote">{t("Pictures load from where each NFT keeps them, which can see your connection. Spam NFTs that advertise links are hidden.")}</div>
    </div></div>
  );
}

function NftScreen({ nft: n, onBack }: { nft: NftInfo; onBack: () => void }) {
  const id = n.tokenId.length > 14 ? `${n.tokenId.slice(0, 6)}…${n.tokenId.slice(-6)}` : n.tokenId;
  return (
    <div className="screen push"><div className="scroll">
      <Head title={t("Collectibles")} onBack={onBack} />
      <div className="nfthero">{n.image ? <img src={n.image} alt={n.name} /> : icon('image-square')}</div>
      <div className="title" style={{ fontSize: 30, marginTop: 14 }} data-testid="nft-name">{n.name}</div>
      <div className="lede" style={{ marginTop: 4 }}>{n.collection}</div>
      {n.description && <p className="about">{n.description}</p>}
      <div className="card" data-testid="nft-facts">
        <div><span>{t("Network")}</span><b>{t("Ethereum")}</b></div>
        <div><span>{t("Standard")}</span><b>{n.standard}</b></div>
        <div><span>{t("Token ID")}</span><b>{id}</b></div>
        {n.amount !== '1' && <div><span>{t("You hold")}</span><b>{n.amount}</b></div>}
        <div><span>{t("Contract")}</span><b>{shortAddr(n.contract)}</b></div>
      </div>
      <div className="fold" style={{ marginTop: 16 }}>
        <a className="sk" data-testid="nft-explorer" href={`https://etherscan.io/nft/${n.contract}/${n.tokenId}`} target="_blank" rel="noreferrer"><span>{t("View on Etherscan")}{' '}{icon('arrow-square-out')}</span></a>
      </div>
    </div></div>
  );
}

// A 25-word or view-only wallet has no Bitcoin. Says why, and how to get it.
function NeedsPhrase({ why }: { why: string }) {
  return (
    <div className="empty needs" data-testid="btc-blocked">
      {why === 'viewonly'
        ? t("View-only wallets show Monero only.")
        : <>{t("This wallet's 25 Monero words hold only Monero. Bitcoin comes with wallets made with 12 words.")}<br /><br />{t("To get it, add a new wallet in Settings, Wallets. It gets 12 words that hold both, and you can send your Monero over.")}</>}
    </div>
  );
}

// Where each chain's addresses start, for the address box.
const ADDRESS_HINT: Record<string, string> = { btc: MAINNET ? t("bc1... or sp1...") : 'tb1...', ltc: MAINNET ? 'ltc1...' : 'tltc1...', eth: '0x...', sol: t("a Solana address"), trx: 'T...' };
const FAUCETS: Record<string, string> = { btc: 'https://mempool.space/testnet4/faucet', sol: 'https://faucet.solana.com', eth: 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia' };

export function CoinReceiveScreen({ Head, asset, coins, onCoin, back = 'coin' }: { Head: any; asset: AssetInfo; coins?: { id: string; name: string; logo: string }[]; onCoin?: (id: string) => void; back?: View }) {
  const [address, setAddress] = useState(''); const [qr, setQr] = useState(''); const [copied, setCopied] = useState(false); const [error, setError] = useState('');
  useEffect(() => {
    // Switching coins fast: a late answer for the coin you just left is dropped, so its address never shows under this coin.
    // The address and its QR code go up together, so they always match.
    let current = true;
    setAddress(''); setQr(''); setError('');
    call('assetReceive', { id: asset.id }).then(async (r) => {
      if (!current) return;
      const code = await QRCode.toDataURL(r.address, { margin: 0, width: 600, errorCorrectionLevel: 'H', color: { dark: '#05080E', light: '#FFFFFF' } });
      if (!current) return;
      setAddress(r.address); setQr(code);
    }).catch((e) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [asset.id]);
  const where = asset.native ? asset.name : `${asset.ticker} on ${asset.network}`;
  return (
    <div className="screen rv">
      <Head title={t("Receive")} back={back} />
      <CoinChips coins={coins} on={asset.id} onPick={onCoin} />
      <div className="qwrap">{qr && <><img className="code" data-testid="coin-qr" src={qr} alt={t("QR code of your {0} address", [asset.name])} />{asset.logo && <img className="l" src={`/coins/${asset.logo}.png`} alt="" />}</>}</div>
      <div className="r-h X">{t("Your {0} address", [asset.native ? asset.name : asset.ticker])}</div>
      <div className="r-a" data-testid="coin-address">{address && <><b>{address.slice(0, 6)}</b>{address.slice(6, -6)}<b>{address.slice(-6)}</b></>}</div>
      {error && <div className="error" data-testid="coin-receive-error">{error}</div>}
      <div className="r-n" data-testid="coin-receive-note">{t("Only send {0} to this address{1}. {2} is public, so anyone with this address can see what it receives.{3}", [where, asset.native ? '' : `. The same ${asset.ticker} sent on another network can be lost`, asset.name, asset.chain === 'btc' || asset.chain === 'ltc' ? " You get a fresh one after it's paid." : ''])}</div>
      {address && !MAINNET && FAUCETS[asset.chain] && asset.native && <a data-testid="coin-faucet" className="r-link" href={FAUCETS[asset.chain]} target="_blank" rel="noreferrer">{t("Get free test {0}", [asset.ticker])}</a>}
      <div className="grow" />
      <CopyShare id="coin-copy" text={address} copied={copied} onCopied={() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }} />
    </div>
  );
}

// Speeds, like most Bitcoin wallets: the network fee decides how soon a block picks the payment up.
type Speed = 'slow' | 'normal' | 'fast';
const SPEED_WORDS: Record<Speed, string> = { slow: t("Slow"), normal: t("Normal"), fast: t("Fast") };
interface SpeedChoice { key: string; label: string; time: string; note: string }
function Speeds({ list, value, onPick, disabled, testid }: { list: SpeedChoice[]; value: string; onPick: (key: string) => void; disabled?: boolean; testid: string }) {
  return (
    <div className="speeds" data-testid={testid}>
      {list.map((f) => (
        <button type="button" key={f.key} className={`spd ${value === f.key ? 'on' : ''}`} data-testid={`speed-${f.key}`} aria-pressed={value === f.key} disabled={disabled} onClick={() => onPick(f.key)}>
          <b>{f.label}</b><span>{f.time}</span><em>{f.note}</em>
        </button>
      ))}
    </div>
  );
}
// Monero's fee levels, as Cake Wallet offers them. Blocks are rarely full, so Auto almost always makes the next block.
const XMR_SPEEDS: SpeedChoice[] = [
  { key: 'auto', label: t("Auto"), time: t("Next block"), note: t("Lowest fee") },
  { key: 'medium', label: t("Medium"), time: t("When busy"), note: t("About 4x fee") },
  { key: 'fast', label: t("Fast"), time: t("First in line"), note: t("About 10x fee") },
];

function CoinSendScreen({ Head, asset, hidden, market: m, onSent }: { Head: any; asset: AssetInfo; hidden: boolean; market: Market | null; onSent: (info: SentInfo) => void }) {
  const [amount, setAmount] = useState('');
  const [all, setAll] = useState(false);
  const [to, setTo] = useState('');
  const [speed, setSpeed] = useState('normal');
  const [fees, setFees] = useState<SpeedChoice[] | null>(null);
  const [alias, setAlias] = useState<Alias | null>(null);
  const [review, setReview] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [look, setLook] = useState<{ address: string; label: string } | null>(null);
  const [checkedLook, setCheckedLook] = useState(false);
  useEffect(() => { call<SpeedChoice[]>('assetFees', { id: asset.id }).then((list) => { setFees(list); if (!list.some((f) => f.key === 'normal')) setSpeed(list[0]?.key ?? 'normal'); }).catch((e) => setError(e.message)); }, [asset.id]);
  const edit = () => { setReview(null); setError(''); setLook(null); setCheckedLook(false); };
  // A scanned QR code or a pasted payment link: fills the address (and amount), if it's for this coin.
  const usePayText = (text: string) => {
    try {
      const req = parsePayment(text);
      if (req.chain !== asset.chain) { setError(t("That QR code is for {0}. Open {0} on Home and scan it there.", [CHAIN_WORDS[req.chain] ?? req.chain])); return; }
      if ((req.token ?? '').toLowerCase() !== (asset.token ?? '').toLowerCase()) { setError(t("That QR code asks for a different token.")); return; }
      setTo(req.address); setAlias(null); setAll(false);
      if (req.amount) setAmount(asset.chain === 'eth' && req.token ? formatUnits(BigInt(req.amount), asset.decimals) : req.amount);
      setReview(null); setLook(null); setCheckedLook(false); setError('');
    } catch (e: any) { setError(t(e.message)); }
  };
  const plain = amount.replace(/\.$/, '');
  const isAlias = looksLikeAlias(to);
  const ready = (to.trim().length >= 26 || isAlias) && (all || Number(plain) > 0);
  const check = async () => {
    setBusy(true); setError('');
    try {
      let address = alias?.address ?? to.trim();
      if (isAlias && !alias) { const found = await call<Alias>('resolveAlias', { name: to.trim(), asset: asset.id }); setAlias(found); address = found.address; }
      // The look-alike check is about the address, so it shows even if the payment itself can't be made.
      setLook(await call<{ address: string; label: string } | null>('checkRecipient', { address }).catch(() => null));
      setCheckedLook(false);
      setReview(await call('assetEstimate', { id: asset.id, address, amount: all ? 'all' : plain, speed }));
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const send = async () => {
    setSending(true); setError('');
    try {
      const [r] = await Promise.all([call('assetSend', { id: asset.id, review: review?.review }), wait(900)]);
      onSent({ hash: r.hash, amount: review.amount, fee: review.fee, feeTicker: review.feeTicker, ticker: asset.ticker, to: alias ? alias.name : shortAddr(r.to), time: review.time, explorer: r.explorer, explorerName: EXPLORER_NAMES[asset.chain] });
    } catch (e: any) {
      setError(e.message); setReview(null); setSending(false);
    }
  };
  const list: SpeedChoice[] = fees ?? (['slow', 'normal', 'fast'] as Speed[]).map((k) => ({ key: k, label: SPEED_WORDS[k], time: '', note: '...' }));
  const title = asset.native ? asset.name : asset.ticker;
  return (
    <div className="screen"><div className="scroll">
      <Head title={title} back="coin" />
      <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{t("Send {0}", [title])}</div>
      {!asset.native && <div className="snote" style={{ marginTop: 4 }}>{t("On {0}. Sending it to an address on another network can lose it.", [asset.network])}</div>}
      <div className="inline">
        <div className="amtfield">
          <CoinPic src={asset.logo ? `/coins/${asset.logo}.png` : ''} />
          <input data-testid="coin-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={all ? 'Everything' : amount} readOnly={all || sending || busy}
            onFocus={() => { if (all) { setAll(false); edit(); } }} onChange={(e) => { setAmount(typedAmount(e.target.value, Math.min(asset.decimals, 18))); edit(); }} />
          <span className="unit">{asset.ticker}</span>
          <button type="button" className={`maxb ${all ? 'on' : ''}`} data-testid="coin-max" disabled={sending || busy} onClick={() => { setAll(!all); edit(); }}>{t("Max")}</button>
        </div>
        <div className="amt-facts"><span data-testid="coin-available">{t("{0} {1} available", [hidden ? STARS : coinAmount(asset.balance), asset.ticker])}</span>{m && !all && Number(plain) > 0 && <span>{usd(Number(plain) * m.price)}</span>}</div>
        <textarea className="addr" data-testid="coin-to" placeholder={t("{0} address ({1}) or a name like donate.getmonero.org", [asset.native ? asset.name : asset.network, ADDRESS_HINT[asset.chain] ?? '...'])} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={to} readOnly={sending || busy} onChange={(e) => { const v = e.target.value.trim(); if (/^[a-z]+:/i.test(v)) { usePayText(v); return; } setTo(v.replace(/\s+/g, '')); setAlias(null); edit(); }} />
        {alias && <><AliasCard alias={alias} /><div className="addr-line" data-testid="coin-to-full">{alias.address}</div></>}
        {PHONE && !to && <div className="chips"><button className="paste" data-testid="coin-paste" onClick={async () => { try { setTo((await navigator.clipboard.readText()).replace(/\s+/g, '')); setAlias(null); edit(); } catch { setError(t("Copy the address first, then tap Paste.")); } }}>{t("Paste address")}</button><button className="paste" data-testid="coin-scan" onClick={async () => { try { const text = await scanQR(); if (text) usePayText(text); } catch { setError(t("The camera didn't open.")); } }}>{t("Scan QR")}</button></div>}
      </div>
      {list.length > 1 && <><div className="sec"><h3>{t("Speed")}</h3></div><Speeds list={list} value={speed} disabled={sending || busy} onPick={(k) => { setSpeed(k); edit(); }} testid="coin-speeds" /></>}
      {review && !sending && (
        <div className="facts" data-testid="coin-review">
          <div className="in"><span>{t("To")}</span><b>{shortAddr(review.to)}</b></div>
          <div className="in" style={{ ['--d' as string]: 1 }}><span>{t("Amount")}</span><b data-testid="coin-review-amount">{coinAmount(review.amount)} {asset.ticker}</b></div>
          <div className="in" style={{ ['--d' as string]: 2 }}><span>{t("Network fee")}</span><b data-testid="coin-fee">{review.fee} {review.feeTicker}</b></div>
          <div className="in" style={{ ['--d' as string]: 3 }}><span>{t("Arrives in")}</span><b>{review.time}</b></div>
        </div>
      )}
      {review?.note && !sending && <div className="snote" data-testid="coin-review-note">{review.note}</div>}
      {look && !sending && <LookAlike match={look} paying={review?.to ?? alias?.address ?? to.trim()} />}
      {sending && <div className="sending fade-in" data-testid="coin-sending"><div className="lbl">{t("Sending")}</div><div className="sbars">{Array.from({ length: 30 }, (_, i) => <i key={i} style={{ ['--i' as string]: i }} />)}</div></div>}
      {error && <div className="error" data-testid="coin-send-error">{error}</div>}
      {!sending && (
        <div style={{ marginTop: 18, paddingBottom: 22 }}>
          {review
            ? look && !checkedLook
              ? <div className="fold"><button className="sk" data-testid="lookalike-ok" onClick={() => setCheckedLook(true)}><span>{t("I checked every character")}</span></button></div>
              : <div className="in"><Slide label={t("Slide to send")} onDone={send} /></div>
            : <div className="fold"><button className={`sk ${ready ? 'hit' : ''}`} data-testid="coin-review-go" disabled={busy || !ready} onClick={check}><span>{busy ? (isAlias && !alias ? t("Looking it up") : t("Checking")) : t("Review")}</span></button></div>}
        </div>
      )}
    </div></div>
  );
}

function ReceiveScreen({ Head, onNamed, coins, onCoin }: any) {
  const [address, setAddress] = useState(''); const [qr, setQr] = useState(''); const [copied, setCopied] = useState(false); const [error, setError] = useState('');
  useEffect(() => {
    call('receive').then(async (r) => { setAddress(r.address); setQr(await QRCode.toDataURL(r.address, { margin: 0, width: 600, errorCorrectionLevel: 'H', color: { dark: '#05080E', light: '#FFFFFF' } })); }).catch((e) => setError(e.message));
  }, []);
  return (
    <div className="screen rv">
      <Head title={t("Receive")} back="home" />
      <CoinChips coins={coins} on="xmr" onPick={onCoin} />
      <div className="qwrap">{qr && <><img className="code" data-testid="qr" src={qr} alt={t("QR code of your address")} /><img className="l" src="/coins/xmr.png" alt="" /></>}</div>
      <div className="r-h X">{t("Your Monero address")}</div>
      <div className="r-a" data-testid="address">{address && <><b>{address.slice(0, 6)}</b>{address.slice(6, -6)}<b>{address.slice(-6)}</b></>}</div>
      {error && <div className="error">{error}</div>}
      <div className="r-n">{t("A new one each time. All of them land in this wallet.")}</div>
      <button type="button" className="r-link" data-testid="open-addresses" onClick={onNamed}>{t("Named addresses")}{icon('caret-right')}</button>
      {address && !MAINNET && <a data-testid="faucet" className="r-link" href={`https://cypherfaucet.com/xmr-stagenet?address=${address}`} target="_blank" rel="noreferrer">{t("Get free test coins")}</a>}
      <div className="grow" />
      <CopyShare id="copy" text={address} copied={copied} onCopied={() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }} />
    </div>
  );
}

// The coins you can be paid in, one tap apart: Monero first, then every coin from the same 12 words that's ready.
function CoinChips({ coins, on, onPick }: { coins?: { id: string; name: string; logo: string }[]; on: string; onPick?: (id: string) => void }) {
  if (!coins || coins.length < 2) return null;
  return (
    <div className="coinpick" data-testid="receive-coins">
      {coins.map((c) => <button type="button" key={c.id} className={c.id === on ? 'on' : ''} data-testid={`receive-coin-${c.id}`} aria-label={c.name} aria-pressed={c.id === on} onClick={() => c.id !== on && onPick?.(c.id)}><img src={c.logo} alt="" />{c.id === on && c.name}</button>)}
    </div>
  );
}

// Copy, and Share where the phone offers it (the share sheet); never a button that can't do anything.
function CopyShare({ id, text, copied, onCopied }: { id: string; text: string; copied: boolean; onCopied: () => void }) {
  const canShare = typeof navigator !== 'undefined' && typeof (navigator as any).share === 'function';
  return (
    <div className={`two ${canShare ? '' : 'one'}`}>
      <button className="sk hit" data-testid={id} disabled={!text} onClick={async () => { await navigator.clipboard.writeText(text); onCopied(); }}><span>{icon(copied ? 'check' : 'copy')}{copied ? t("Copied") : t("Copy")}</span></button>
      {canShare && <button className="sk dark" data-testid={`${id}-share`} disabled={!text} onClick={() => { (navigator as any).share({ text }).catch(() => {}); }}><span>{icon('export')}{t("Share")}</span></button>}
    </div>
  );
}

const API = 'http://127.0.0.1:8790';
// Swap stays out of the app until a swap partner account is set up and the price server runs on Walnero's own server:
// the stores turn down apps with buttons that can't do anything yet. The screen below is ready for that day.
const SWAPS_ON = false;
const COINS: Record<string, { name: string; ticker: string; network: string; logo: string }> = {
  'usdt-trx': { name: 'Tether', ticker: 'USDT', network: 'Tron', logo: 'usdt' },
  'usdt-eth': { name: 'Tether', ticker: 'USDT', network: 'Ethereum', logo: 'usdt' },
  'usdc-eth': { name: 'USD Coin', ticker: 'USDC', network: 'Ethereum', logo: 'usdc' },
  btc: { name: 'Bitcoin', ticker: 'BTC', network: 'Bitcoin', logo: 'btc' },
  eth: { name: 'Ethereum', ticker: 'ETH', network: 'Ethereum', logo: 'eth' },
  sol: { name: 'Solana', ticker: 'SOL', network: 'Solana', logo: 'sol' },
  ltc: { name: 'Litecoin', ticker: 'LTC', network: 'Litecoin', logo: 'ltc' },
};
const XMR = { name: 'Monero', ticker: 'XMR', network: 'Monero', logo: 'xmr' };
const short = (n: string | number, places = 6) => { const v = Number(n); return v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Number(v.toPrecision(places))); };

// Live prices from the swap server. It can't start a swap yet: that needs real Monero, and this wallet is on the test network.
export function SwapScreen({ Head }: any) {
  const [other, setOther] = useState('usdt-trx');
  const [buying, setBuying] = useState(true);
  const [amount, setAmount] = useState('');
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState<{ state: 'idle' | 'loading' | 'ok' | 'low' | 'none' | 'down'; best?: any; min?: string }>({ state: 'idle' });
  const turn = useRef(0);

  useEffect(() => {
    const mine = ++turn.current;
    if (!Number(amount)) { setQ({ state: 'idle' }); return; }
    setQ((was) => ({ ...was, state: 'loading' }));
    const wait = setTimeout(async () => {
      try {
        const [from, to] = buying ? [other, 'xmr'] : ['xmr', other];
        const res = await fetch(`${API}/api/quote?from=${from}&to=${to}&amount=${encodeURIComponent(amount)}`, { signal: AbortSignal.timeout(10000) });
        const body = await res.json();
        if (mine !== turn.current) return;
        if (res.ok && body.best) setQ({ state: 'ok', best: body.best });
        else if (res.ok && body.belowMin) setQ({ state: 'low', min: body.belowMin });
        else if (res.ok) setQ({ state: 'none' });
        else setQ({ state: 'down' });
      } catch {
        if (mine === turn.current) setQ({ state: 'down' });
      }
    }, 300);
    return () => clearTimeout(wait);
  }, [amount, other, buying]);

  const pay = buying ? COINS[other] : XMR;
  const get = buying ? XMR : COINS[other];
  const Coin = ({ coin }: { coin: typeof XMR }) => (coin === XMR
    ? <span className="coin-tag"><img src="/coins/xmr.png" alt="" /><b>{t("XMR")}</b></span>
    : <button className="coin-tag pick" data-testid="pick-coin" onClick={() => setPicking(true)}><img src={`/coins/${coin.logo}.png`} alt="" /><b>{coin.ticker}</b>{icon('caret-left')}</button>);

  if (picking) {
    return (
      <div className="screen">
        <div className="title" style={{ fontSize: 36, marginTop: 8 }}>{t("Choose a coin")}</div>
        <div className="flip-row" style={{ justifyContent: 'flex-start', marginTop: 2 }}><button className="flip" data-testid="pick-back" onClick={() => setPicking(false)}>{t("Back")}</button></div>
        <div className="stack" data-testid="coin-list" style={{ overflow: 'auto', paddingBottom: 12 }}>
          {Object.entries(COINS).map(([id, c], i) => (
            <button className="slip row-button" key={id} data-testid={`coin-${id}`} style={{ ['--i' as string]: i, ['--tone' as string]: ['#181F2D', '#151B28', '#131824', '#111521', '#0E131D', '#0C101A', '#0A0D16'][i], zIndex: 10 - i }} onClick={() => { setOther(id); setPicking(false); }}>
              <img src={`/coins/${c.logo}.png`} alt="" /><div><div className="name">{c.name}</div><div className="note">{t("On {0}", [c.network])}</div></div><div className="end"><b>{c.ticker}</b></div>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="screen">
      <Head title={t("Swap")} back="home" />
      <div className="word" style={{ marginTop: 8 }}>{t("You pay")}</div>
      <div className="chip swap-chip">
        <input data-testid="swap-amount" inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(cleanAmount(e.target.value))} autoFocus />
        <Coin coin={pay} />
      </div>
      <div className="flip-row"><button className="flip" data-testid="swap-flip" onClick={() => { setBuying(!buying); setAmount(''); }}>{t("Flip")}</button></div>
      <div className="word">{t("You get")}</div>
      <div className="chip swap-chip" data-testid="swap-result">
        <div className={`swap-out ${q.state === 'loading' ? 'thinking' : ''}`}>{q.best && q.state !== 'idle' ? short(q.best.amount) : '0'}</div>
        <Coin coin={get} />
      </div>
      {q.best && (q.state === 'ok' || q.state === 'loading') && (
        <div className="facts fade-in" data-testid="swap-facts">
          <div><span>{t("Price")}</span><b>1 {pay.ticker} = {short(q.best.rate)} {get.ticker}</b></div>
          <div><span>{t("Best price from")}</span><b data-testid="swap-partner">{q.best.partner}</b></div>
          <div><span>{buying ? t("Pay on") : t("Receive on")}</span><b>{(buying ? pay : get).network}</b></div>
        </div>
      )}
      {q.state === 'low' && <div className="error" data-testid="swap-low">{t("The smallest swap here is {0} {1}.", [short(q.min!), pay.ticker])}</div>}
      {q.state === 'none' && <div className="error" data-testid="swap-none">{t("Nobody is offering this swap right now. Try another coin.")}</div>}
      {q.state === 'down' && <div className="error" data-testid="swap-down">{t("Prices aren't available right now. Check your connection and try again.")}</div>}
      <div className="grow" />
      <div className="note" style={{ textAlign: 'center', marginBottom: 10 }} data-testid="swap-note">{MAINNET ? t("These prices are live. Starting a swap isn't switched on yet.") : t("These prices are live. Swapping opens when Walnero moves from the test network to real Monero.")}</div>
      <div style={{ paddingBottom: 22 }}><Fold cols="1fr" items={[{ label: MAINNET ? t("Not switched on yet") : t("Opens on real Monero"), id: 'swap-go', disabled: true }]} /></div>
    </div>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'];
const cleanAmount = (v: string) => {
  let s = commaAsPoint(v).replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '').slice(0, 12);
  return s.replace(/^0+(?=\d)/, '').slice(0, 16);
};

// Send writes itself as a sentence, one step at a time: "Send <amount> to <name>", then a slide.
export function SendScreen({ Head, onSent, pay, home, hidden, to: preset, price }: any) {
  const [step, setStep] = useState<'amount' | 'to'>(pay?.amount ? 'to' : 'amount');
  const [amount, setAmount] = useState<string>(pay?.amount ?? '');
  const [to, setTo] = useState<string>(pay?.address ?? (preset ? `@${preset}` : ''));
  const [names, setNames] = useState<SavedName[]>([]);
  const [review, setReview] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [speed, setSpeed] = useState('auto');
  // A name like donate.getmonero.org, once looked up.
  const [alias, setAlias] = useState<Alias | null>(null);
  const amountChip = useRef<HTMLLabelElement>(null);
  const toChip = useRef<HTMLLabelElement>(null);
  useEffect(() => { call('sendOpen').catch(() => {}); call<SavedName[]>('names').then(setNames).catch(() => {}); }, []);

  const typed = to.trim();
  const named = pay ? undefined : names.find((n) => n.name === typed.toLowerCase().replace(/^@/, ''));
  const isAlias = !pay && !named && looksLikeAlias(typed);
  const address = named ? named.address : alias?.address ?? typed;
  const filled = Boolean(named) || Boolean(alias) || typed.length >= 90;
  const validAmount = Number(amount) > 0;
  const plain = amount.replace(/\.$/, '');

  const [look, setLook] = useState<{ address: string; label: string } | null>(null);
  const [checkedLook, setCheckedLook] = useState(false);
  // A scanned QR code or a pasted monero: link: fills the address (and the amount when it has one).
  const usePayText = (text: string) => {
    try {
      const req = parsePayment(text);
      if (req.chain !== 'xmr') { setError(t("That QR code is for {0}. Open {0} on Home and scan it there.", [CHAIN_WORDS[req.chain] ?? req.chain])); return; }
      setTo(req.address); if (req.amount) setAmount(req.amount);
      setReview(null); setAlias(null); setLook(null); setCheckedLook(false); setError('');
    } catch (e: any) { setError(t(e.message)); }
  };
  const check = async (given?: string, level = speed) => {
    setBusy(true); setError('');
    try {
      let addr = given ?? address;
      if (given === undefined && isAlias && !alias) { const found = await call<Alias>('resolveAlias', { name: typed, coin: 'xmr' }); setAlias(found); addr = found.address; }
      // The look-alike check is about the address, so it shows even if the payment itself can't be made.
      if (level === speed) { setLook(await call<{ address: string; label: string } | null>('checkRecipient', { address: addr }).catch(() => null)); setCheckedLook(false); }
      setReview(await call('estimate', { address: addr, amount: plain, speed: level }));
    } catch (e: any) { setError(e.message); setReview(null); } finally { setBusy(false); }
  };
  const next = () => {
    if (!validAmount) return;
    setStep('to');
    if (named) check(named.address);
  };
  const key = (k: string) => setAmount((a) => (k === 'back' ? a.slice(0, -1) : k === '.' ? (a.includes('.') ? a : `${a || '0'}.`) : cleanAmount(a + k)));

  // The coin leaves the amount and lands in the name while the block bars fill.
  const fly = () => {
    const coin = amountChip.current?.querySelector('img');
    const target = toChip.current;
    if (reduced() || !coin || !target) return;
    const from = coin.getBoundingClientRect(); const box = target.getBoundingClientRect();
    const outer = document.createElement('div'); outer.className = 'fly'; outer.style.left = `${from.left}px`; outer.style.top = `${from.top}px`;
    const img = document.createElement('img'); img.src = '/coins/xmr.png'; img.style.width = `${from.width}px`; img.style.height = `${from.height}px`;
    outer.append(img); document.body.append(outer);
    coin.animate([{ opacity: 1 }, { opacity: 0.2 }], { duration: 200, fill: 'forwards' });
    outer.animate([{ transform: 'none' }, { transform: `translateX(${box.left + 34 - from.left}px)` }], { duration: 780, easing: 'cubic-bezier(.65, 0, .35, 1)', fill: 'forwards' });
    img.animate([{ transform: 'none' }, { transform: `translateY(${box.top + box.height / 2 - from.height / 2 - from.top}px) scale(.5)` }], { duration: 780, easing: 'cubic-bezier(.36, 0, .66, -.56)', fill: 'forwards' })
      .finished.then(() => { outer.remove(); target.animate([{ scale: 1 }, { scale: 1.06, offset: 0.25 }, { scale: 1 }], { duration: 540, easing: 'cubic-bezier(.34, 1.56, .64, 1)' }); });
  };
  const send = async () => {
    setSending(true); setError('');
    requestAnimationFrame(fly);
    try {
      const [r] = await Promise.all([call('send', { review: review?.review }), wait(1250)]);
      if (named) call('usedName', { name: named.name }).catch(() => {});
      onSent({ hash: r.hash, amount: review.amount, fee: review.fee, to: named ? `@${named.name}` : alias ? alias.name : pay?.site || shortAddr(address) });
    } catch (e: any) {
      amountChip.current?.querySelector('img')?.getAnimations().forEach((a) => a.cancel());
      setError(e.message); setReview(null); setSending(false);
    }
  };

  const toLabel = named ? <><span>@</span><span className="grow-in">{named.name}</span></>
    : alias ? <span className="grow-in">{alias.name.length > 18 ? `${alias.name.slice(0, 17)}…` : alias.name}</span>
    : typed.length >= 90 ? <span>{shortAddr(typed)}</span>
    : typed ? <span>{typed.length > 13 ? `…${typed.slice(-12)}` : typed}</span>
    : <span className="ph">@</span>;

  const worth = (n: string) => (price && Number(n) > 0 ? usd(Number(n) * price) : '');
  const sheet = step === 'to' && (review || sending);
  return (
    <div className={`screen pay ${step}`}>
      <Head title={step === 'amount' ? (pay ? t("Pay") : t("Send")) : validAmount ? t("Send {0} XMR", [plain]) : t("Send")} back="home" onBack={step === 'to' && !pay?.amount && !sending ? () => { setStep('amount'); setReview(null); setError(''); } : undefined} />

      {step === 'amount' && (
        <>
          <div className="coinsel"><img src="/coins/xmr.png" alt="" />{t("XMR")}</div>
          <label ref={amountChip} className="bigamt">
            <span className="amt-text X">{amount ? amount.split('').map((c, i) => <i className="dg" key={i}>{c}</i>) : <span className="ph">0</span>}<i className="caret" /></span>
            <span className="unit X">{t("XMR")}</span>
            <input className="ghost" data-testid="send-amount" inputMode={PHONE ? 'none' : 'decimal'} autoComplete="off" value={amount} autoFocus onChange={(e) => { setAmount(cleanAmount(e.target.value)); setError(''); }} onKeyDown={(e) => { if (e.key === 'Enter') next(); }} />
          </label>
          <div className="amt-facts">
            {price ? <b>{worth(plain) || usd(0)}</b> : null}
            <span>{home ? t("{0} XMR ready to send", [hidden ? STARS : trim4(home.unlocked)]) : ''}</span>
            {home && !isZero(home.onTheWay) && <span className="way">{t("{0} on the way", [hidden ? 'Some' : trim4(home.onTheWay)])}</span>}
          </div>
          <div className="grow" />
          <div className="pad">
            {KEYS.map((k, i) => <button key={k} style={{ ['--i' as string]: i }} data-testid={`key-${k}`} aria-label={k === 'back' ? t("Delete") : k} onMouseDown={(e) => e.preventDefault()} onClick={() => { key(k); setError(''); }}>{k === 'back' ? icon('backspace') : k}</button>)}
          </div>
          {error && <div className="error" data-testid="send-error">{error}</div>}
          <div className="two one"><button className={`sk ${validAmount ? 'hit' : ''}`} data-testid="amount-next" disabled={!validAmount} onClick={next}><span>{t("Next")}</span></button></div>
        </>
      )}

      {step === 'to' && (
        <>
          <label ref={toChip} className={`tofield ${filled ? 'hit' : ''}`}>
            <span className="tl">{t("To")}</span>
            <span className="tv">{typed ? toLabel : <span className="ph">{t("Name, @name or address")}</span>}{!filled && !pay && <i className="caret" />}</span>
            <input className="ghost" data-testid="send-address" spellCheck={false} autoComplete="off" value={to} autoFocus={!pay} disabled={Boolean(pay)}
              readOnly={Boolean(review) || sending || busy} onChange={(e) => { const v = e.target.value.trim(); if (/^[a-z]+:/i.test(v)) { usePayText(v); return; } setTo(v); setReview(null); setAlias(null); setError(''); setLook(null); setCheckedLook(false); }} onKeyDown={(e) => { if (e.key === 'Enter' && typed) check(); }} />
          </label>
          {alias && <AliasCard alias={alias} />}
          {filled && <div className="addr-line" data-testid="send-to-full">{address}</div>}
          {pay && (
            <div className="card" data-testid="pay-site">
              <div><span>{t("Asked by")}</span><b data-testid="pay-domain">{pay.site || t("Unknown site")}</b></div>
              {pay.note && <div><span>{t("For")}</span><b data-testid="pay-note" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 230 }}>{pay.note}</b></div>}
            </div>
          )}
          {!filled && !pay && PHONE && (
            <div className="chips">
              <button className="paste on" data-testid="paste" onClick={async () => {
                try { const text = (await navigator.clipboard.readText()).trim(); setTo(text); setError(''); if (text.length >= 90) check(text); } catch { setError(t("Copy the address first, then tap Paste.")); }
              }}>{icon('copy')}{t("Paste address")}</button>
              {!typed && !review && <button className="paste" data-testid="send-scan" onClick={async () => { try { const text = await scanQR(); if (text) usePayText(text); } catch { setError(t("The camera didn't open.")); } }}>{icon('scan')}{t("Scan a code")}</button>}
            </div>
          )}
          {!filled && !pay && names.length > 0 && (
            <>
              <div className="glabel">{t("Saved names")}</div>
              <div className="people">
                {names.slice(0, 5).map((n, i) => <button type="button" key={n.name} style={{ ['--i' as string]: i }} data-testid={`pick-${n.name}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { setTo(`@${n.name}`); check(n.address); }}><span className="ini">{n.name.slice(0, 1).toUpperCase()}</span><span className="m"><b>@{n.name}</b><small>{shortAddr(n.address)}</small></span></button>)}
              </div>
            </>
          )}
          {!filled && !pay && <div className="safe-note">{icon('shield-check')}<span>{PHONE ? t("An address, or a name like donate.getmonero.org. Names you save show up here too.") : t("Paste an address, or type a name like donate.getmonero.org. Names you save show up here too.")}</span></div>}
          {look && !sending && <LookAlike match={look} paying={address} />}
          {!sheet && error && <div className="error" data-testid="send-error">{error}</div>}
          <div className="grow" />
          {!review && !sending && typed && <div className="two one"><button className={`sk ${filled || isAlias ? 'hit' : ''}`} data-testid="review-go" disabled={busy} onClick={() => check()}><span>{busy ? (isAlias && !alias ? t("Looking it up") : t("Checking")) : t("Review")}</span></button></div>}
        </>
      )}

      {sheet && (
        <div className="rsheet-wrap">
          <div className="rsheet" data-testid="review-sheet">
            <i className="grab" />
            <span className="ini big">{(named ? named.name : alias ? alias.name : pay?.site || 'M').slice(0, 1).toUpperCase()}</span>
            <div className="to-line">{t("To {0}", [named ? `@${named.name}` : alias ? alias.name : pay?.site || shortAddr(address)])}</div>
            <div className="sum X">{hidden ? STARS : `${plain} XMR`}</div>
            {price && !hidden ? <div className="sum-v">{worth(plain)}</div> : null}
            {review && !sending && <Speeds list={XMR_SPEEDS} value={speed} disabled={busy} onPick={(k) => { if (k === speed) return; setSpeed(k); check(address, k); }} testid="xmr-speeds" />}
            {review && (
              <div className="card" data-testid="review">
                <div><span>{t("Network")}</span><b>{MAINNET ? t("Monero") : t("Test network")}</b></div>
                <div><span>{t("Network fee")}</span><b data-testid="fee">{busy ? t("Working it out") : t("{0} XMR", [Number(review.fee).toFixed(6)])}</b></div>
                <div><span>{t("Arrives in")}</span><b>{t("About 2 minutes")}</b></div>
              </div>
            )}
            <div className="priv">{t("Private by default. Only you and the person you pay can see the amount.")}</div>
            {error && <div className="error" data-testid="send-error">{error}</div>}
            {sending
              ? <div className="sending" data-testid="sending"><i className="spin" />{t("Sending")}</div>
              : look && !checkedLook
                ? <div className="two one"><button className="sk" data-testid="lookalike-ok" onClick={() => setCheckedLook(true)}><span>{t("I checked every character")}</span></button></div>
                : <div style={busy ? { opacity: 0.4, pointerEvents: 'none' } : undefined}><Slide label={t("Slide to send")} onDone={send} /></div>}
          </div>
        </div>
      )}
    </div>
  );
}

// Walnero's own window for a website's request (opened by the background page as popup.html?approve=1). One question at a
// time: connect, sign or send, in plain words with any red flags first. Nothing happens unless Approve is tapped, and the
// window closes itself once nothing is left to answer. The previews come from src/dapp/ethpreview.ts and solpreview.ts.
export function ApproveScreen() {
  const [q, setQ] = useState<any>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // After an answer, sites often ask the next thing straight away, so the window waits a moment before closing.
  const load = useCallback(async () => {
    try {
      for (let i = 0; i < 5; i++) {
        const next = await call('dappPending');
        if (next) { setQ(next); return; }
        await new Promise((r) => setTimeout(r, 300));
      }
      window.close();
    } catch (e: any) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const answer = async (ok: boolean) => {
    if (!q) return;
    setBusy(true); setError('');
    try { await call('dappAnswer', { id: q.id, ok }); setQ(undefined); await load(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  if (q === undefined) return <div className="screen"><div className="skel" style={{ width: 180, height: 24, marginTop: 28 }} /><div className="skel" style={{ width: 260, height: 40, marginTop: 20 }} /></div>;
  const site = (() => { try { return new URL(q.origin).host; } catch { return String(q.origin); } })();
  const d = q.details ?? {};
  const p = d.preview;
  let danger = Boolean(p?.danger);
  const warnings: string[] = [...(p?.warnings ?? [])];
  let title = '';
  let confirm = t('Approve');
  let body: ReactNode = null;
  if (q.kind === 'connect') {
    title = t('Connect to {0}?', [site]);
    confirm = t('Connect');
    body = <p className="lede" data-testid="approve-connect">{t('{0} will see your Ethereum and Solana addresses and can ask you to approve payments and signatures. Money only moves when you approve it here.', [site])}</p>;
  } else if (q.kind === 'sign-message') {
    title = t('Sign a message');
    confirm = t('Sign');
    // Readable text can't be a payment (Ethereum prefixes it, and a Solana transaction is never readable text). Raw bytes can
    // be anything, such as an order hash or a whole Solana transaction, so they get a red warning instead of that promise.
    if (d.text == null) {
      danger = true;
      warnings.push(t("This message isn't readable text, so Walnero can't tell what it agrees to. Some sites use signatures like this to approve payments. Only sign it on a site you trust."));
    }
    body = <>
      <div className={`msgbox ${d.text == null ? 'hex' : ''}`} data-testid="approve-message">{d.text ?? d.hex}</div>
      {d.text != null && <p className="snote">{t('Signing proves this address is yours. It costs nothing and moves no money.')}</p>}
    </>;
  } else if (q.chain === 'eth') {
    title = t(p?.title ?? 'Review');
    confirm = q.kind === 'send-tx' ? t('Confirm') : t('Sign');
    body = (
      <div className="card" data-testid="approve-lines">
        {(p?.lines ?? []).map((l: any, i: number) => <div key={i}><span>{t(l.label)}</span><b className="aval">{l.value}</b></div>)}
        {q.kind === 'send-tx' && <div><span>{t('Network fee')}</span><b>{d.fee ? `${d.fee} ETH` : t('Worked out when sent')}</b></div>}
      </div>
    );
    if (q.kind === 'send-tx' && d.wouldFail) warnings.unshift(t("The network says this would fail if you sent it now, so it would cost a fee and do nothing."));
  } else {
    title = q.kind === 'send-tx' ? t('Approve this transaction') : t('Sign this transaction');
    confirm = q.kind === 'send-tx' ? t('Approve') : t('Sign');
    body = <div className="card" data-testid="approve-lines">{(p?.lines ?? []).map((l: string, i: number) => <div key={i}><span className="aline">{l}</span></div>)}</div>;
  }
  if (danger) confirm = q.kind === 'sign-message' ? t('Sign anyway') : t('Approve anyway');
  return (
    <div className="screen approve" data-qid={q.id}>
      <div className="scroll">
        <div className="asite" data-testid="approve-site"><span>{site}</span><em>{q.chain === 'eth' ? 'Ethereum' : 'Solana'}</em></div>
        <div className="title" style={{ fontSize: 30, marginTop: 14 }} data-testid="approve-title">{title}</div>
        {warnings.length > 0 && <div className={`awarn ${danger ? 'danger' : ''}`} data-testid="approve-warnings">{icon(danger ? 'warning-octagon' : 'warning')}<div>{warnings.map((w, i) => <p key={i}>{t(w)}</p>)}</div></div>}
        {body}
        {q.waiting > 1 && <div className="snote">{t('{0} more requests waiting', [q.waiting - 1])}</div>}
        {error && <div className="error">{error}</div>}
      </div>
      <div className="abuttons"><Fold cols="1fr 1fr" items={[{ label: t('Cancel'), id: 'approve-no', onClick: () => answer(false), disabled: busy }, { label: confirm, id: 'approve-yes', hit: !danger, onClick: () => answer(true), disabled: busy }]} /></div>
    </div>
  );
}

// Settings, Connected sites: who can ask this wallet for things, and a way to take that back.
function SitesPage({ back, nav }: { back: ReactNode; nav: ReactNode }) {
  const [sites, setSites] = useState<{ origin: string; at: number }[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => call<{ origin: string; at: number }[]>('dappSites').then(setSites).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const host = (o: string) => { try { return new URL(o).host; } catch { return o; } };
  return (
    <div className="screen"><div className="scroll">
      {back}
      <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{t('Connected sites')}</div>
      <p className="lede">{t('These sites can see your Ethereum and Solana addresses and ask you to approve things. A site you disconnect has to ask again.')}</p>
      {sites === null ? <div className="skel" style={{ width: '100%', height: 46, marginTop: 12 }} />
        : sites.length === 0 ? <div className="empty" data-testid="sites-empty">{t('Sites you connect show up here, and you can disconnect them any time.')}</div>
        : <div className="card" data-testid="sites-list">{sites.map((s) => (
          <div key={s.origin}><span className="aval">{host(s.origin)}</span><button type="button" className="flip" data-testid={`disconnect-${host(s.origin)}`} onClick={async () => { await call('dappDisconnect', { origin: s.origin }).catch((e) => setError(e.message)); load(); }}>{t('Disconnect')}</button></div>
        ))}</div>}
      {error && <div className="error">{error}</div>}
    </div>{nav}</div>
  );
}

// Post-quantum connections (ML-KEM, the X25519MLKEM768 key exchange) come with the browser engine: Chrome and Android's
// WebView from version 131, iPhones from iOS 26 (the app tells the page its iOS version, since iOS 26 no longer puts it in the
// user agent). Walnero's own servers accept them, checked with scripts/pq-tls-check.mjs.
function pqConnection(): { ok: boolean; update?: string } {
  if (PHONE && !ANDROID) return Number((globalThis as any).__walneroOS ?? 0) >= 26 ? { ok: true } : { ok: false, update: 'iOS 26' };
  const v = Number(navigator.userAgent.match(/Chrome\/(\d+)/)?.[1] ?? 0);
  return v >= 131 ? { ok: true } : { ok: false, update: ANDROID ? 'Android System WebView 131' : 'Chrome 131' };
}

type QCoin = { chain: string; checked: boolean; exposed?: string; addresses?: number; sent?: boolean; error?: string };
const Q_NAMES: Record<string, { name: string; ticker: string }> = { btc: { name: 'Bitcoin', ticker: 'BTC' }, ltc: { name: 'Litecoin', ticker: 'LTC' }, eth: { name: 'Ethereum', ticker: 'ETH' }, trx: { name: 'Tron', ticker: 'TRX' }, sol: { name: 'Solana', ticker: 'SOL' } };

// Settings > Quantum safety: what Walnero protects (its saved wallet and its connections), and where each coin stands. Bitcoin
// and Litecoin coins left next to a public key can be moved to a new address from here (engine: quantumCheck, quantumMove).
function QuantumPage({ back, nav }: { back: ReactNode; nav: ReactNode }) {
  const [data, setData] = useState<{ coins: QCoin[] } | null>(null);
  const [error, setError] = useState('');
  const [moving, setMoving] = useState('');
  const [review, setReview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [moved, setMoved] = useState<{ amount: string; ticker: string; explorer: string } | null>(null);
  const load = useCallback(() => call<{ coins: QCoin[] }>('quantumCheck').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  // The review sits below the coin list, so bring it into view once it's ready.
  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (review) reviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [review]);
  const conn = pqConnection();
  const chip = (kind: 'safe' | 'wait' | 'act', text: string) => <span className={`qs ${kind}`}>{text}</span>;
  const startMove = async (chain: string) => {
    setMoving(chain); setReview(null); setMoved(null); setError(''); setBusy(true);
    try { setReview(await call('quantumMove', { id: chain })); } catch (e: any) { setError(e.message); setMoving(''); } finally { setBusy(false); }
  };
  const send = async () => {
    setSending(true); setError('');
    try {
      const [r] = await Promise.all([call('assetSend', { id: moving, review: review?.review }), wait(900)]);
      setMoved({ amount: review.amount, ticker: Q_NAMES[moving]!.ticker, explorer: r.explorer });
      setReview(null); setMoving('');
      setTimeout(load, 5000);
    } catch (e: any) { setError(e.message); setReview(null); setMoving(''); } finally { setSending(false); }
  };
  const coinRow = (c: QCoin) => {
    const n = Q_NAMES[c.chain]!;
    const pic = `/coins/${c.chain}.png`;
    if (!c.checked) return <Row key={c.chain} icon={pic} title={t(n.name)} sub={c.error ? t(c.error) : t("Checking")} end={c.error ? chip('wait', t("Try again")) : null} onClick={c.error ? load : undefined} testid={`q-${c.chain}`} />;
    if (c.chain === 'btc' || c.chain === 'ltc') {
      return Number(c.exposed) > 0
        ? <Row key={c.chain} icon={pic} title={t(n.name)} sub={t("{0} {1} sits at an address that has already sent, so its key is public. Move it to a new address to hide the key again.", [coinAmount(c.exposed!), n.ticker])} end={chip('act', t("Move"))} onClick={busy || sending ? undefined : () => startMove(c.chain)} testid={`q-${c.chain}`} />
        : <Row key={c.chain} icon={pic} title={t(n.name)} sub={t("Kept behind hashed addresses. Every payment uses new ones, and coins at one address leave together.")} end={chip('safe', t("Safe"))} testid={`q-${c.chain}`} />;
    }
    if (c.chain === 'sol') return <Row key={c.chain} icon={pic} title={t(n.name)} sub={t("Solana addresses are public keys, so no wallet can hide them. Walnero will switch when Solana adds quantum-safe accounts.")} end={chip('wait', t("Waiting"))} testid={`q-${c.chain}`} />;
    return c.sent
      ? <Row key={c.chain} icon={pic} title={t(n.name)} sub={t("Your address has sent before, so its key is public. Walnero will switch when {0} adds quantum-safe accounts.", [t(n.name)])} end={chip('wait', t("Waiting"))} testid={`q-${c.chain}`} />
      : <Row key={c.chain} icon={pic} title={t(n.name)} sub={t("Your address has never sent, so its key is still hidden behind it.")} end={chip('safe', t("Hidden"))} testid={`q-${c.chain}`} />;
  };
  return (
    <div className="screen"><div className="scroll">
      {back}
      <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{t('Quantum safety')}</div>
      <p className="lede">{t('Walnero protects everything it controls with encryption quantum computers can\'t break. Each coin also depends on its own network.')}</p>
      <div className="sgroup">
        <Row icon="lock-simple" title={t("Saved wallet")} sub={t("Locked with AES-256 behind your password. Quantum computers can't break it.")} end={chip('safe', t("Safe"))} testid="q-vault" />
        <Row icon="globe-hemisphere-west" title={t("Connections")} sub={conn.ok ? t("Your wallet's lookups use ML-KEM post-quantum encryption with Walnero's servers and most coin servers.") : t("Update to {0} or later to turn on post-quantum encryption.", [conn.update!])} end={chip(conn.ok ? 'safe' : 'wait', conn.ok ? t("Safe") : t("Update"))} testid="q-conn" />
      </div>
      <div className="sec"><h3>{t("Your coins")}</h3></div>
      <div className="sgroup" data-testid="q-coins">
        {data === null && !error ? <div className="skel" style={{ width: '100%', height: 58 }} /> : (data?.coins ?? []).map(coinRow)}
        <Row icon="/coins/xmr.png" title={t("Monero")} sub={t("Every Monero payment puts a one-time key on the chain. Walnero will switch when Monero upgrades to quantum-safe keys.")} end={chip('wait', t("Waiting"))} testid="q-xmr" />
      </div>
      {busy && <div className="snote">{t("Checking")}</div>}
      {review && !sending && (
        <div ref={reviewRef}>
          <div className="sec"><h3>{t("Move {0}", [t(Q_NAMES[moving]!.name)])}</h3></div>
          <div className="facts" data-testid="q-review">
            <div className="in"><span>{t("To")}</span><b>{t("Your new address")} {shortAddr(review.to)}</b></div>
            <div className="in" style={{ ['--d' as string]: 1 }}><span>{t("Amount")}</span><b data-testid="q-review-amount">{coinAmount(review.amount)} {Q_NAMES[moving]!.ticker}</b></div>
            <div className="in" style={{ ['--d' as string]: 2 }}><span>{t("Network fee")}</span><b>{review.fee} {review.feeTicker}</b></div>
            <div className="in" style={{ ['--d' as string]: 3 }}><span>{t("Arrives in")}</span><b>{review.time}</b></div>
          </div>
          <div className="snote">{t("A payment to yourself. Only the network fee leaves your wallet.")}</div>
          <div style={{ marginTop: 14 }}><div className="in"><Slide label={t("Slide to move")} onDone={send} /></div></div>
        </div>
      )}
      {sending && <div className="sending fade-in" data-testid="q-sending"><div className="lbl">{t("Moving")}</div><div className="sbars">{Array.from({ length: 30 }, (_, i) => <i key={i} style={{ ['--i' as string]: i }} />)}</div></div>}
      {moved && <div className="snote" data-testid="q-moved">{t("Moved {0} {1} to a new address.", [coinAmount(moved.amount), moved.ticker])} <a href={moved.explorer} target="_blank" rel="noreferrer">{t("See it on the explorer")}</a></div>}
      {error && <div className="error" data-testid="q-error">{error}</div>}
      <div className="snote" style={{ paddingBottom: 22 }}>{t("No quantum computer can break today's keys yet. This page checks again each time you open it, and Walnero moves to new keys as each network adds them.")}</div>
    </div>{nav}</div>
  );
}

// Shown before a payment when the address only looks like one this wallet knows (address poisoning): both in full, and the
// slide to send stays hidden until the person says they checked. The match comes from the engine's checkRecipient.
function LookAlike({ match, paying }: { match: { address: string; label: string }; paying: string }) {
  return (
    <div className="awarn danger" data-testid="lookalike">
      {icon('warning-octagon')}
      <div>
        <p><b>{t('This address only looks like one you know.')}</b></p>
        <p>{match.label
          ? t('It starts and ends like {0}, but the middle is different. Scammers make look-alike addresses to catch people who check only the ends.', [match.label])
          : t('It starts and ends like an address you paid before, but the middle is different. Scammers make look-alike addresses to catch people who check only the ends.')}</p>
        <div className="lkpair"><span>{t('Paying')}</span><code data-testid="lookalike-paying">{paying}</code><span>{t('You used')}</span><code>{match.address}</code></div>
      </div>
    </div>
  );
}

// The notification inbox: what Walnero noticed while it was open (src/wallet/notify.ts), newest first.
function NotesScreen({ Head }: any) {
  const [notes, setNotes] = useState<any[] | null>(null);
  useEffect(() => { call<{ list: any[] }>('notes').then((r) => { setNotes(r.list); call('notesRead').catch(() => {}); }).catch(() => setNotes([])); }, []);
  const glyph = (kind: string) => (kind === 'received' ? 'arrow-down-left' : kind === 'sent' ? 'arrow-up-right' : kind === 'failed' ? 'warning' : 'image-square');
  return (
    <div className="screen"><div className="scroll">
      <Head title={t('Notifications')} back="home" />
      <div className="title" style={{ fontSize: 34, marginTop: 10 }}>{t('Notifications')}</div>
      {notes === null ? <div className="skel" style={{ width: '100%', height: 64, marginTop: 14 }} />
        : notes.length === 0 ? <div className="empty" data-testid="notes-empty">{t('Money arriving, payments confirming and new collectibles show up here.')}</div>
        : <div className="nlist" data-testid="notes-list">{notes.map((n) => { const x = noteText(n); return (
          <div key={n.id} className={`nitem ${n.read ? '' : 'new'} ${n.kind}`}><span className="nk">{icon(glyph(n.kind))}</span><div><b>{x.title}</b><p>{x.body}</p><em>{whenShort(n.at)}</em></div></div>
        ); })}</div>}
    </div></div>
  );
}

// Named addresses (Monero subaddresses with a label), like Cake's: give one to each person or shop that pays you and see what
// each one holds. They're part of this wallet, so Home's balance and Send count them already.
function AddressesScreen({ Head, hidden }: any) {
  const [list, setList] = useState<{ index: number; address: string; label: string; holds: string; used: boolean }[] | null>(null);
  const [label, setLabel] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [rename, setRename] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<number | null>(null);
  const load = useCallback(() => call('xmrAddresses').then((l) => setList([...l].reverse())).catch((e) => { setError(e.message); setList([]); }), []);
  useEffect(() => { load(); }, [load]);
  const make = async () => {
    setBusy(true); setError('');
    try { const a = await call('xmrNewAddress', { label }); setLabel(''); await load(); setOpen(a.index); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const save = async (index: number) => {
    setBusy(true); setError('');
    try { await call('xmrLabel', { index, label: rename }); setRename(''); await load(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const copy = async (a: { index: number; address: string }) => { await navigator.clipboard.writeText(a.address); setCopied(a.index); setTimeout(() => setCopied(null), 1400); };
  return (
    <div className="screen"><div className="scroll">
      <Head title={t('Receive')} back="receive" />
      <div className="title" style={{ marginTop: 10 }}>{t('Named addresses')}</div>
      <p className="lede">{t('Give each person or shop that pays you its own address, and see what each one holds.')}</p>
      {error && <div className="error">{error}</div>}
      {list === null ? <div className="skel" style={{ width: '100%', height: 60, marginTop: 14 }} />
        : list.length === 0 ? <div className="empty" data-testid="addresses-empty">{t('Named addresses you make show up here, with what each one holds.')}</div>
        : <div className="nlist" data-testid="addresses-list">{list.map((a) => (
          <div key={a.index} className="nitem addr-item" data-testid={`named-${a.index}`}>
            <button type="button" className="addr-head" onClick={() => { setOpen(open === a.index ? null : a.index); setRename(''); }}>
              <span className="nk">{icon('wallet')}</span><div><b>{a.label}</b><p>{t('Address {0}', [String(a.index)])} · {shortAddr(a.address)}</p></div>
              <span className="holds">{hidden ? STARS : `${trim4(a.holds)} XMR`}</span>
            </button>
            {open === a.index && (
              <div className="addr-more">
                <div className="full" data-testid="named-address">{a.address}</div>
                <div className="addr-actions">
                  <button type="button" className="flip" data-testid="named-copy" onClick={() => copy(a)}>{copied === a.index ? t('Copied') : t('Copy address')}</button>
                </div>
                <div className="inline" style={{ marginTop: 8 }}><input placeholder={t('New name')} value={rename} maxLength={40} disabled={busy} onChange={(e) => setRename(e.target.value)} /></div>
                {rename.trim() && <div className="fold" style={{ marginTop: 8 }}><button className="sk hit" data-testid="named-rename" disabled={busy} onClick={() => save(a.index)}><span>{t('Rename')}</span></button></div>}
              </div>
            )}
          </div>
        ))}</div>}
      <div className="addr-new">
        <label className="fieldl"><span>{t('Name a new address')}</span>
          <input data-testid="address-label" placeholder={t('Like "Rent from Alex"')} value={label} maxLength={40} disabled={busy} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && label.trim()) make(); }} />
        </label>
      </div>
      <div className="two one" style={{ marginTop: 14 }}><button className="sk hit" data-testid="address-new" disabled={busy || !label.trim()} onClick={make}><span>{icon('plus')}{t('Make an address')}</span></button></div>
    </div></div>
  );
}
