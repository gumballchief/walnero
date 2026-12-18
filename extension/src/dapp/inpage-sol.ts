import { base58, base64 } from '@scure/base';

export interface SolTransport {
  request(method: string, params: Record<string, unknown>): Promise<any>;
  onEvent(listener: (event: string, data: any) => void): void;
}

export const SOLANA_CHAINS: readonly string[] = ['solana:mainnet'];
export const SOLANA_FEATURES: readonly string[] = [
  'solana:signAndSendTransaction',
  'solana:signTransaction',
  'solana:signMessage',
];

export function createSolanaWallet(transport: SolTransport, icon: string): any {
  let currentAccounts: readonly any[] = [];
  const accountCache = new Map<string, any>();
  const changeListeners = new Set<(event: any) => void>();

  function getOrCreateAccount(address: string): any {
    let account = accountCache.get(address);
    if (!account) {
      account = Object.freeze({
        address,
        publicKey: base58.decode(address),
        chains: SOLANA_CHAINS,
        features: SOLANA_FEATURES,
      });
      accountCache.set(address, account);
    }
    return account;
  }

  function emitChange(accounts: readonly any[]): void {
    const event = { accounts };
    for (const listener of Array.from(changeListeners)) {
      try {
        listener(event);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  function setAccounts(next: readonly any[]): void {
    const changed =
      next.length !== currentAccounts.length ||
      next.some((account, index) => account !== currentAccounts[index]);
    if (changed) {
      currentAccounts = next;
      emitChange(currentAccounts);
    }
  }

  async function callTransport(method: string, params: Record<string, unknown>): Promise<any> {
    try {
      return await transport.request(method, params);
    } catch (error: any) {
      const err = new Error(error?.message ?? String(error)) as Error & { code?: unknown };
      err.code = error?.code;
      throw err;
    }
  }

  function checkAccount(input: any): string {
    const address = input?.account?.address;
    const connected = currentAccounts.some((account) => account.address === address);
    if (!connected) {
      throw new Error('That account is not connected');
    }
    return address;
  }

  function checkChain(chain: any): void {
    if (chain !== undefined && chain !== null && !SOLANA_CHAINS.includes(chain)) {
      throw new Error('Walnero only supports Solana mainnet');
    }
  }

  const wallet: any = {
    version: '1.0.0',
    name: 'Walnero',
    icon,
    chains: SOLANA_CHAINS,
    get accounts() {
      return currentAccounts;
    },
    features: {
      'standard:connect': {
        version: '1.0.0',
        async connect(input?: any) {
          const result = await callTransport('connect', { silent: Boolean(input?.silent) });
          const account = getOrCreateAccount(result.address);
          setAccounts([account]);
          return { accounts: wallet.accounts };
        },
      },
      'standard:disconnect': {
        version: '1.0.0',
        async disconnect() {
          await callTransport('disconnect', {});
          if (currentAccounts.length > 0) {
            setAccounts([]);
          }
        },
      },
      'standard:events': {
        version: '1.0.0',
        on(event: string, listener: (event: any) => void) {
          if (event !== 'change') {
            throw new Error(`Unsupported event: ${event}`);
          }
          changeListeners.add(listener);
          return () => {
            changeListeners.delete(listener);
          };
        },
      },
      'solana:signMessage': {
        version: '1.0.0',
        async signMessage(...inputs: any[]) {
          const results: any[] = [];
          for (const input of inputs) {
            const address = checkAccount(input);
            const result = await callTransport('signMessage', {
              address,
              message: base64.encode(input.message),
            });
            results.push({
              signedMessage: input.message,
              signature: base64.decode(result.signature),
              signatureType: 'ed25519',
            });
          }
          return results;
        },
      },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        async signTransaction(...inputs: any[]) {
          const results: any[] = [];
          for (const input of inputs) {
            const address = checkAccount(input);
            checkChain(input.chain);
            const result = await callTransport('signTransaction', {
              address,
              transaction: base64.encode(input.transaction),
              chain: input.chain ?? 'solana:mainnet',
            });
            results.push({
              signedTransaction: base64.decode(result.signedTransaction),
            });
          }
          return results;
        },
      },
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        async signAndSendTransaction(...inputs: any[]) {
          const results: any[] = [];
          for (const input of inputs) {
            const address = checkAccount(input);
            checkChain(input.chain);
            const result = await callTransport('signAndSendTransaction', {
              address,
              transaction: base64.encode(input.transaction),
              chain: input.chain,
              options: input.options ?? {},
            });
            results.push({
              signature: base58.decode(result.signature),
            });
          }
          return results;
        },
      },
    },
  };

  transport.onEvent((event: string, data: any) => {
    if (event === 'accountChanged') {
      const address = typeof data?.address === 'string' ? data.address : null;
      if (address) {
        setAccounts([getOrCreateAccount(address)]);
      } else if (data === null || data === undefined || data?.address === null) {
        if (currentAccounts.length > 0) {
          setAccounts([]);
        }
      } else if (!('address' in Object(data))) {
        if (currentAccounts.length > 0) {
          setAccounts([]);
        }
      }
    } else if (event === 'disconnect') {
      if (currentAccounts.length > 0) {
        setAccounts([]);
      }
    }
  });

  return wallet;
}

export function registerSolanaWallet(win: any, wallet: any): void {
  const callback = ({ register }: any) => register(wallet);
  try {
    win.dispatchEvent(new win.CustomEvent('wallet-standard:register-wallet', { detail: callback }));
  } catch {
    // Ignore registration errors.
  }
  try {
    win.addEventListener('wallet-standard:app-ready', (event: any) => callback(event.detail));
  } catch {
    // Ignore registration errors.
  }
}
