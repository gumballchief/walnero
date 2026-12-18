// Runs inside web pages, in the page's own world, so sites can find Walnero: an Ethereum provider (EIP-1193, announced
// through EIP-6963 so it sits next to other wallets instead of replacing them) and a Solana wallet (Wallet Standard). It holds
// nothing secret. Every request goes through the bridge script (dappbridge.content.ts) to Walnero, which asks the person.
import { installEthProvider, type EthTransport } from '@/dapp/inpage-eth';
import { createSolanaWallet, registerSolanaWallet, type SolTransport } from '@/dapp/inpage-sol';
import icon from '../../public/icon/128.png?inline';

export default defineContentScript({
  matches: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    const waiting = new Map<string, { resolve: (value: any) => void; reject: (error: unknown) => void }>();
    const listeners: Record<'eth' | 'sol', ((event: string, data: any) => void)[]> = { eth: [], sol: [] };
    let n = 0;
    window.addEventListener('message', (event) => {
      const data = event.data;
      if (event.source !== window || !data || typeof data !== 'object') return;
      if (data.walnero === 'response' && typeof data.id === 'string') {
        const w = waiting.get(data.id);
        if (!w) return;
        waiting.delete(data.id);
        if (data.ok) w.resolve(data.result); else w.reject(data.error);
      }
      if (data.walnero === 'event' && (data.chain === 'eth' || data.chain === 'sol')) for (const l of listeners[data.chain as 'eth' | 'sol']) l(data.event, data.data);
    });
    const transport = (chain: 'eth' | 'sol') => ({
      request: (method: string, params: unknown) => new Promise((resolve, reject) => {
        const id = `walnero-${Date.now().toString(36)}-${++n}`;
        waiting.set(id, { resolve, reject });
        window.postMessage({ walnero: 'request', id, chain, method, params }, location.origin);
      }),
      onEvent: (listener: (event: string, data: any) => void) => { listeners[chain].push(listener); },
    });
    installEthProvider(window, transport('eth') as EthTransport, { uuid: crypto.randomUUID(), name: 'Walnero', icon, rdns: 'org.walnero' });
    registerSolanaWallet(window, createSolanaWallet(transport('sol') as SolTransport, icon));
  },
});
