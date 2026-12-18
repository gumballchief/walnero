export interface EthDappContext {
  origin: string;
  isConnected(): boolean;
  connect(): Promise<boolean>;
  disconnect(): Promise<void>;
  account(): string;
  chainId(): string;
  approve(kind: 'sign-message' | 'sign-typed' | 'send-tx', details: any): Promise<boolean>;
  signPersonal(message: Uint8Array): Promise<string>;
  signTyped(typed: any): Promise<string>;
  sendTransaction(tx: { to: string; value: bigint; data: string; gas?: bigint }): Promise<string>;
  rpc(method: string, params: unknown[]): Promise<unknown>;
}

export class EthRpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
    this.name = 'EthRpcError';
  }
}

export const READ_ONLY_METHODS: readonly string[] = [
  'eth_blockNumber',
  'eth_call',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_getLogs',
  'eth_getStorageAt',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_maxPriorityFeePerGas',
  'eth_sendRawTransaction',
  'eth_syncing',
  'web3_clientVersion',
];

function equalsAddress(a: unknown, b: string): boolean {
  return typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
}

// Characters that make text read differently on screen than the bytes being signed: control codes, direction overrides and
// isolates (which reorder words), and invisible ones (zero-width, byte order mark, tag characters). Such messages show as hex.
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/;

function hasControlChars(s: string): boolean {
  return HIDDEN.test(s);
}

export async function handleEthRequest(ctx: EthDappContext, method: string, params?: unknown): Promise<unknown> {
  const normalizedParams: unknown[] = params === undefined ? [] : (params as unknown[]);
  if (params !== undefined && !Array.isArray(params)) {
    throw new EthRpcError(-32602, 'Invalid params');
  }
  const p: unknown[] = normalizedParams;

  switch (method) {
    case 'eth_chainId':
      return ctx.chainId();
    case 'net_version': {
      return BigInt(ctx.chainId()).toString(10);
    }
    case 'eth_accounts':
      return ctx.isConnected() ? [ctx.account().toLowerCase()] : [];
    case 'eth_requestAccounts': {
      if (ctx.isConnected()) {
        return [ctx.account().toLowerCase()];
      }
      const ok = await ctx.connect();
      if (!ok) {
        throw new EthRpcError(4001, 'User rejected the request.');
      }
      return [ctx.account().toLowerCase()];
    }
    case 'wallet_requestPermissions': {
      if (!ctx.isConnected()) {
        const ok = await ctx.connect();
        if (!ok) {
          throw new EthRpcError(4001, 'User rejected the request.');
        }
      }
      return [{ parentCapability: 'eth_accounts' }];
    }
    case 'wallet_getPermissions':
      return ctx.isConnected() ? [{ parentCapability: 'eth_accounts' }] : [];
    case 'wallet_revokePermissions':
      await ctx.disconnect();
      return null;
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain': {
      const first = p[0] as any;
      const chainId = first && typeof first === 'object' ? first.chainId : undefined;
      if (typeof chainId === 'string' && chainId.toLowerCase() === ctx.chainId().toLowerCase()) {
        return null;
      }
      throw new EthRpcError(4902, 'Walnero only supports Ethereum mainnet.');
    }
    case 'personal_sign': {
      if (!ctx.isConnected()) {
        throw new EthRpcError(4100, 'Connect this site to Walnero first.');
      }
      let data: unknown = p[0];
      let address: unknown = p[1];
      if (equalsAddress(p[0], ctx.account()) && !equalsAddress(p[1], ctx.account())) {
        data = p[1];
        address = p[0];
      }
      if (!equalsAddress(address, ctx.account())) {
        throw new EthRpcError(-32602, 'That address is not this wallet');
      }
      if (typeof data !== 'string') {
        throw new EthRpcError(-32602, 'Invalid params');
      }
      let bytes: Uint8Array;
      if (/^0x([0-9a-fA-F]{2})*$/.test(data)) {
        const hexPart = data.slice(2);
        bytes = new Uint8Array(hexPart.length / 2);
        for (let i = 0; i < bytes.length; i++) {
          bytes[i] = parseInt(hexPart.slice(i * 2, i * 2 + 2), 16);
        }
      } else {
        bytes = new TextEncoder().encode(data);
      }
      let hex = '0x';
      for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, '0');
      }
      let text: string | null;
      try {
        // ignoreBOM keeps a leading byte order mark in the text, so it's caught above instead of silently dropped.
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        if (hasControlChars(text)) {
          text = null;
        }
      } catch {
        text = null;
      }
      const details = { text, hex };
      const ok = await ctx.approve('sign-message', details);
      if (!ok) {
        throw new EthRpcError(4001, 'User rejected the request.');
      }
      return ctx.signPersonal(bytes);
    }
    case 'eth_signTypedData_v4':
    case 'eth_signTypedData_v3': {
      if (!ctx.isConnected()) {
        throw new EthRpcError(4100, 'Connect this site to Walnero first.');
      }
      const address = p[0];
      let typedRaw: unknown = p[1];
      let typed: any;
      if (typeof typedRaw === 'string') {
        try {
          typed = JSON.parse(typedRaw);
        } catch {
          throw new EthRpcError(-32602, 'That signature request is malformed.');
        }
      } else {
        typed = typedRaw;
      }
      if (
        !typed ||
        typeof typed !== 'object' ||
        !('types' in typed) ||
        !('primaryType' in typed) ||
        !('domain' in typed) ||
        !('message' in typed)
      ) {
        throw new EthRpcError(-32602, 'That signature request is malformed.');
      }
      if (!equalsAddress(address, ctx.account())) {
        throw new EthRpcError(-32602, 'That address is not this wallet');
      }
      if (typed.domain && typeof typed.domain === 'object' && 'chainId' in typed.domain && typed.domain.chainId !== undefined && typed.domain.chainId !== null) {
        let domainChain: number;
        try {
          domainChain = Number(BigInt(typed.domain.chainId as any));
        } catch {
          throw new EthRpcError(-32602, 'That signature is for another network.');
        }
        let walletChain: number;
        try {
          walletChain = Number(BigInt(ctx.chainId()));
        } catch {
          walletChain = NaN;
        }
        if (domainChain !== walletChain) {
          throw new EthRpcError(-32602, 'That signature is for another network.');
        }
      }
      const ok = await ctx.approve('sign-typed', { typed });
      if (!ok) {
        throw new EthRpcError(4001, 'User rejected the request.');
      }
      return ctx.signTyped(typed);
    }
    case 'eth_sendTransaction': {
      if (!ctx.isConnected()) {
        throw new EthRpcError(4100, 'Connect this site to Walnero first.');
      }
      const tx = p[0] as any;
      if (!tx || typeof tx !== 'object') {
        throw new EthRpcError(-32602, 'Invalid params');
      }
      if (tx.from !== undefined && tx.from !== null && !equalsAddress(tx.from, ctx.account())) {
        throw new EthRpcError(-32602, 'That address is not this wallet');
      }
      if (!tx.to) {
        throw new EthRpcError(-32602, "Walnero can't deploy contracts.");
      }
      // Reviewed by the lead: the recipient must be a real address, not just present.
      if (typeof tx.to !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(tx.to)) {
        throw new EthRpcError(-32602, "That isn't a valid Ethereum address");
      }
      const to: string = tx.to;
      let value: bigint;
      if (tx.value === undefined || tx.value === null) {
        value = 0n;
      } else if (typeof tx.value === 'string' && /^0x[0-9a-fA-F]+$/.test(tx.value)) {
        value = BigInt(tx.value);
      } else {
        throw new EthRpcError(-32602, 'Invalid params');
      }
      const dataRaw = tx.data !== undefined && tx.data !== null ? tx.data : tx.input;
      let data: string;
      if (dataRaw === undefined || dataRaw === null) {
        data = '0x';
      } else if (typeof dataRaw === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(dataRaw)) {
        data = dataRaw;
      } else {
        throw new EthRpcError(-32602, 'Invalid params');
      }
      const gasRaw = tx.gas !== undefined && tx.gas !== null ? tx.gas : tx.gasLimit;
      let gas: bigint | undefined = undefined;
      if (gasRaw !== undefined && gasRaw !== null) {
        if (typeof gasRaw === 'string' && /^0x[0-9a-fA-F]+$/.test(gasRaw)) {
          gas = BigInt(gasRaw);
        } else {
          throw new EthRpcError(-32602, 'Invalid params');
        }
      }
      const details: any = { to, value, data };
      const sendArg: any = { to, value, data };
      if (gas !== undefined) {
        details.gas = gas;
        sendArg.gas = gas;
      }
      const ok = await ctx.approve('send-tx', details);
      if (!ok) {
        throw new EthRpcError(4001, 'User rejected the request.');
      }
      return ctx.sendTransaction(sendArg);
    }
    case 'eth_sign':
    case 'eth_signTransaction':
    case 'eth_signTypedData':
      throw new EthRpcError(4200, `Walnero doesn't support ${method}.`);
    default:
      if (READ_ONLY_METHODS.includes(method)) {
        return ctx.rpc(method, p);
      }
      throw new EthRpcError(4200, `Walnero doesn't support ${method}.`);
  }
}
