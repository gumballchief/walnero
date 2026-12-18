export interface EthTransport {
  request(method: string, params: unknown[]): Promise<unknown>;
  onEvent(listener: (event: string, data: unknown) => void): void;
}

export interface ProviderInfo {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
}

export class ProviderRpcError extends Error {
  code: number;
  data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ProviderRpcError';
    this.code = code;
    this.data = data;
  }
}

function isPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function createEthProvider(transport: EthTransport): any {
  const listeners = new Map<string, Array<{ fn: any; once: boolean; wrapper: any }>>();

  const provider: any = {
    isWalnero: true,
    isMetaMask: false,
    chainId: null,
    selectedAddress: null,
  };

  function on(event: string, listener: any): any {
    if (typeof listener === 'function') {
      let arr = listeners.get(event);
      if (!arr) {
        arr = [];
        listeners.set(event, arr);
      }
      arr.push({ fn: listener, once: false, wrapper: listener });
    }
    return provider;
  }

  function once(event: string, listener: any): any {
    if (typeof listener === 'function') {
      let arr = listeners.get(event);
      if (!arr) {
        arr = [];
        listeners.set(event, arr);
      }
      const entry: { fn: any; once: boolean; wrapper: any } = {
        fn: listener,
        once: true,
        wrapper: null,
      };
      entry.wrapper = (...args: any[]) => {
        const current = listeners.get(event);
        if (current) {
          const idx = current.indexOf(entry);
          if (idx !== -1) {
            current.splice(idx, 1);
          }
        }
        listener(...args);
      };
      arr.push(entry);
    }
    return provider;
  }

  function removeListener(event: string, listener: any): any {
    const arr = listeners.get(event);
    if (arr) {
      const idx = arr.findIndex((e) => e.fn === listener || e.wrapper === listener);
      if (idx !== -1) {
        arr.splice(idx, 1);
      }
    }
    return provider;
  }

  function removeAllListeners(event?: string): any {
    if (event === undefined) {
      listeners.clear();
    } else {
      listeners.delete(event);
    }
    return provider;
  }

  function listenerCount(event: string): number {
    const arr = listeners.get(event);
    return arr ? arr.length : 0;
  }

  function emit(event: string, ...args: any[]): boolean {
    const arr = listeners.get(event);
    if (!arr || arr.length === 0) {
      return false;
    }
    const copy = arr.slice();
    for (const entry of copy) {
      try {
        entry.wrapper(...args);
      } catch {
        // Listener errors must not stop others.
      }
    }
    return true;
  }

  async function request(args: any): Promise<unknown> {
    if (
      typeof args !== 'object' ||
      args === null ||
      typeof args.method !== 'string' ||
      args.method.length === 0
    ) {
      throw new ProviderRpcError(-32600, 'Invalid request');
    }

    const method: string = args.method;
    let params: unknown[];

    if (args.params === undefined) {
      params = [];
    } else if (Array.isArray(args.params)) {
      params = args.params;
    } else if (isPlainObject(args.params)) {
      params = [args.params];
    } else {
      throw new ProviderRpcError(-32602, 'Invalid params');
    }

    let result: unknown;
    try {
      result = await transport.request(method, params);
    } catch (e: any) {
      if (e !== null && typeof e === 'object' && typeof e.code === 'number') {
        throw new ProviderRpcError(e.code, e.message || 'Request failed', e.data);
      }
      throw new ProviderRpcError(-32603, 'Internal error');
    }

    if (
      (method === 'eth_requestAccounts' || method === 'eth_accounts') &&
      Array.isArray(result)
    ) {
      provider.selectedAddress = result.length > 0 ? result[0] : null;
    }
    if (method === 'eth_chainId') {
      provider.chainId = result;
    }

    return result;
  }

  provider.request = request;
  provider.enable = () => request({ method: 'eth_requestAccounts' });
  provider.isConnected = () => true;
  provider.sendAsync = (payload: any, callback: any) => {
    const id = payload?.id;
    request({ method: payload?.method, params: payload?.params }).then(
      (result: unknown) => {
        callback(null, { id, jsonrpc: '2.0', result });
      },
      (error: unknown) => {
        callback(error, { id, jsonrpc: '2.0', error });
      }
    );
  };
  provider.on = on;
  provider.once = once;
  provider.removeListener = removeListener;
  provider.off = removeListener;
  provider.removeAllListeners = removeAllListeners;
  provider.listenerCount = listenerCount;
  provider.emit = emit;

  if (transport && typeof transport.onEvent === 'function') {
    transport.onEvent((event: string, data: unknown) => {
      if (event === 'accountsChanged') {
        const accounts: any = data;
        provider.selectedAddress = accounts?.[0] ?? null;
        emit('accountsChanged', accounts);
      } else if (event === 'chainChanged') {
        provider.chainId = data;
        emit('chainChanged', data);
      } else if (event === 'connect') {
        const chainId = (data as any)?.chainId;
        provider.chainId = chainId;
        emit('connect', { chainId });
      } else if (event === 'disconnect') {
        provider.selectedAddress = null;
        const err: any = data;
        emit(
          'disconnect',
          new ProviderRpcError(err?.code ?? 4900, err?.message ?? 'Disconnected')
        );
      } else {
        // Ignore unknown events.
      }
    });
  }

  return provider;
}

export function installEthProvider(win: any, transport: EthTransport, info: ProviderInfo): any {
  const provider = createEthProvider(transport);

  if (win.ethereum === undefined) {
    win.ethereum = provider;
  }

  const announce = () => {
    const detail = Object.freeze({
      info: Object.freeze({
        uuid: info.uuid,
        name: info.name,
        icon: info.icon,
        rdns: info.rdns,
      }),
      provider,
    });
    win.dispatchEvent(new win.CustomEvent('eip6963:announceProvider', { detail }));
  };

  announce();
  win.addEventListener('eip6963:requestProvider', announce);

  return provider;
}
