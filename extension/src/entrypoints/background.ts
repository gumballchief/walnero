import { ask, call } from '@/wallet/client';
import { parsePayLink } from '@/wallet/pay-link';

// Keeps the gap small while the wallet is closed, so opening it after a long time away has little left to do.
const ALARM = 'catchup';

const wake = () => { call('catchup').catch((error) => console.warn('background catch-up skipped', error)); };

export default defineBackground(() => {
  // Every time this wakes, not just on install: Chrome can drop alarms, and the scan shouldn't quietly stop.
  chrome.alarms.get(ALARM).then((alarm) => { if (!alarm) chrome.alarms.create(ALARM, { periodInMinutes: 30 }); });
  chrome.runtime.onStartup.addListener(wake);
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) wake(); });

  // A payment link was clicked. The site's name comes from Chrome, not from the page, so a page can't claim to be another site.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.target !== 'host' || message.event !== 'pay' || sender.id !== chrome.runtime.id || !sender.tab) return;
    const request = parsePayLink(String(message.uri ?? ''));
    if (!request) return;
    const site = new URL(sender.url ?? sender.tab.url ?? 'about:blank').hostname;
    const params = new URLSearchParams({ pay: request.address, amount: request.amount, label: request.label, note: request.note, site });
    chrome.windows.create({ url: chrome.runtime.getURL(`popup.html?${params}`), type: 'popup', width: 396, height: 640, focused: true });
  });

  // A website's Ethereum or Solana request, from the bridge script in its tab (top frame only). The site's name is what
  // Chrome says the tab is showing, so a page can't pretend to be another site.
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.target !== 'dapp' || sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 || !sender.url) return false;
    let origin: string;
    try { origin = new URL(sender.url).origin; } catch { return false; }
    ask('dappRequest', { origin, chain: message.chain, method: message.method, params: message.params }).then(
      (r) => sendResponse(r.ok ? { ok: true, result: r.result } : { ok: false, error: { code: r.code ?? -32603, message: r.error ?? 'Request failed' } }),
      (error) => sendResponse({ ok: false, error: { code: -32603, message: String(error?.message ?? error) } }),
    );
    return true;
  });

  // The engine has a question for the person: show Walnero's approval window, or bring the open one forward.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.target !== 'host' || message.event !== 'approve' || sender.id !== chrome.runtime.id || sender.tab) return;
    openApproval().catch(() => {});
  });
  // Notifications the engine worked out (money received, a payment confirmed or failed, a new collectible). At most three at
  // once, then one line for the rest. Clicking one opens Walnero.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.target !== 'host' || message.event !== 'notify' || sender.id !== chrome.runtime.id || sender.tab || !Array.isArray(message.notes)) return;
    const iconUrl = chrome.runtime.getURL('icon/128.png');
    for (const n of message.notes.slice(0, 3)) chrome.notifications.create(`walnero-${String(n.id)}`, { type: 'basic', iconUrl, title: String(n.title), message: String(n.body ?? ''), priority: 1 });
    if (message.notes.length > 3) chrome.notifications.create(`walnero-more-${Date.now()}`, { type: 'basic', iconUrl, title: 'Walnero', message: `${message.notes.length - 3} more updates in Walnero` });
  });
  chrome.notifications.onClicked.addListener((id) => {
    if (!id.startsWith('walnero-')) return;
    chrome.notifications.clear(id);
    chrome.windows.create({ url: chrome.runtime.getURL('popup.html'), type: 'popup', width: 396, height: 640, focused: true });
  });

  // Closing the window is a no to everything it was still asking.
  chrome.windows.onRemoved.addListener((id) => {
    if (id !== approvalWindow) return;
    approvalWindow = null;
    ask('dappRejectAll').catch(() => {});
  });
});

let approvalWindow: number | null = null;
let opening: Promise<void> | null = null;
// Two questions arriving at the same moment share one window (the second waits for the first to open it).
function openApproval(): Promise<void> {
  opening ??= (async () => {
    if (approvalWindow !== null) {
      try { await chrome.windows.update(approvalWindow, { focused: true }); return; } catch { approvalWindow = null; }
    }
    const w = await chrome.windows.create({ url: chrome.runtime.getURL('popup.html?approve=1'), type: 'popup', width: 396, height: 640, focused: true });
    approvalWindow = w?.id ?? null;
  })().finally(() => { opening = null; });
  return opening;
}
