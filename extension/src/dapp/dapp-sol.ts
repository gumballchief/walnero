import { base58, base64 } from '@scure/base';

export interface SolDappContext {
  origin: string;
  isConnected(): boolean;
  connect(): Promise<boolean>;
  disconnect(): Promise<void>;
  address(): string;
  preview(txBase64: string): any;
  approve(kind: 'sign-message' | 'sign-tx' | 'send-tx', details: any): Promise<boolean>;
  signMessage(message: Uint8Array): Promise<Uint8Array>;
  signTransaction(txBase64: string): Promise<string>;
  sendTransaction(signedBase64: string): Promise<string>;
}

export class SolRpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
    this.name = 'SolRpcError';
  }
}

// Characters that make text read differently on screen than the bytes being signed: control codes, direction overrides and
// isolates (which reorder words), and invisible ones (zero-width, byte order mark, tag characters). Such messages show as hex.
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/;

function isPlainObject(v: any): boolean {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function decodeBase64(s: string): Uint8Array | null {
  try {
    // Reject strings with characters outside base64 alphabet / bad padding via decoder,
    // and ensure canonical re-encoding matches for strictness where applicable.
    // Scure's decoder throws on invalid input.
    const bytes = base64.decode(s);
    // Empty string decodes to empty; caller decides whether that is allowed.
    // For non-empty input, scure may accept some non-canonical forms; validate round-trip
    // only if encoding differs in a way that indicates invalid chars were ignored.
    // We rely on decode throwing for invalid chars.
    return bytes;
  } catch {
    return null;
  }
}

function isValidBase64String(s: string): boolean {
  if (typeof s !== 'string') return false;
  // base64 must only contain valid chars and correct padding, no whitespace
  // Reject whitespace and invalid characters before decode in case decoder is lenient.
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return false;
  if (s.length % 4 !== 0) return false;
  return decodeBase64(s) !== null;
}

export function handleSolRequest(ctx: SolDappContext, method: string, params: any): Promise<unknown> {
  return (async (): Promise<unknown> => {
    if (params === undefined) {
      params = {};
    }
    if (!isPlainObject(params)) {
      throw new SolRpcError(-32602, 'Invalid params');
    }

    if (method === 'connect') {
      if (ctx.isConnected()) {
        return { address: ctx.address() };
      }
      if (params.silent) {
        throw new SolRpcError(4001, 'User rejected the request.');
      }
      const ok = await ctx.connect();
      if (!ok) {
        throw new SolRpcError(4001, 'User rejected the request.');
      }
      return { address: ctx.address() };
    }

    if (method === 'disconnect') {
      await ctx.disconnect();
      return null;
    }

    if (method !== 'signMessage' && method !== 'signTransaction' && method !== 'signAndSendTransaction') {
      throw new SolRpcError(4200, `Walnero doesn't support ${method}.`);
    }

    // The rest need a connected site
    if (!ctx.isConnected()) {
      throw new SolRpcError(4100, 'Connect this site to Walnero first.');
    }
    if (params.address !== ctx.address()) {
      throw new SolRpcError(-32602, 'That account is not this wallet');
    }

    if (method === 'signMessage') {
      const message = params.message;
      if (typeof message !== 'string' || !isValidBase64String(message)) {
        throw new SolRpcError(-32602, 'Invalid message');
      }
      const bytes = base64.decode(message);
      let text: string | null = null;
      try {
        // ignoreBOM keeps a leading byte order mark in the text, so it's caught below instead of silently dropped.
        const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        text = HIDDEN.test(decoded) ? null : decoded;
      } catch {
        text = null;
      }
      let hex = '';
      for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, '0');
      }
      const approved = await ctx.approve('sign-message', { text, hex });
      if (!approved) {
        throw new SolRpcError(4001, 'User rejected the request.');
      }
      const sig = await ctx.signMessage(bytes);
      return { signature: base64.encode(sig) };
    }

    if (method === 'signTransaction') {
      const transaction = params.transaction;
      if (typeof transaction !== 'string' || transaction.length === 0 || !isValidBase64String(transaction)) {
        throw new SolRpcError(-32602, 'Invalid transaction');
      }
      let preview: any;
      try {
        preview = ctx.preview(transaction);
      } catch {
        throw new SolRpcError(-32602, "Walnero couldn't read that transaction.");
      }
      const approved = await ctx.approve('sign-tx', { preview });
      if (!approved) {
        throw new SolRpcError(4001, 'User rejected the request.');
      }
      const signedTransaction = await ctx.signTransaction(transaction);
      return { signedTransaction };
    }

    // signAndSendTransaction
    const transaction = params.transaction;
    if (typeof transaction !== 'string' || transaction.length === 0 || !isValidBase64String(transaction)) {
      throw new SolRpcError(-32602, 'Invalid transaction');
    }
    let preview: any;
    try {
      preview = ctx.preview(transaction);
    } catch {
      throw new SolRpcError(-32602, "Walnero couldn't read that transaction.");
    }
    const approved = await ctx.approve('send-tx', { preview });
    if (!approved) {
      throw new SolRpcError(4001, 'User rejected the request.');
    }
    const signed = await ctx.signTransaction(transaction);
    const signature = await ctx.sendTransaction(signed);
    return { signature };
  })();
}
