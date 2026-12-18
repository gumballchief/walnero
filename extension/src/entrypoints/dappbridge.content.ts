// The go-between for the page-side wallet (inpage.content.ts): carries a site's requests to Walnero and the answers back.
// It reads nothing on the page and only acts on messages the page's own window posted to itself.
export default defineContentScript({
  matches: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
  runAt: 'document_start',
  main() {
    const reply = (id: string, answer: { ok: boolean; result?: unknown; error?: unknown }) => window.postMessage({ walnero: 'response', id, ...answer }, location.origin);
    window.addEventListener('message', (event) => {
      const data = event.data;
      if (event.source !== window || !data || data.walnero !== 'request') return;
      const { id, chain, method, params } = data;
      if (typeof id !== 'string' || (chain !== 'eth' && chain !== 'sol') || typeof method !== 'string') return;
      chrome.runtime.sendMessage({ target: 'dapp', chain, method, params }).then(
        (r) => reply(id, r?.ok ? { ok: true, result: r.result } : { ok: false, error: r?.error ?? { code: -32603, message: 'Walnero did not answer' } }),
        () => reply(id, { ok: false, error: { code: -32603, message: 'Walnero did not answer' } }),
      );
    });
  },
});
