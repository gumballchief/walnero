import * as sol from 'micro-sol-signer';
import { base64 } from '@scure/base';

export interface SolPreviewOptions { me: string; mints: Record<string, { symbol: string; decimals: number }> }
export interface SolPreview { lines: string[]; warnings: string[]; danger: boolean; feePayerIsMe: boolean; signers: string[] }

export function formatAmount(amount: bigint, decimals: number): string {
  const amt = amount as bigint;
  if (decimals <= 0) return amt.toString();
  const negative = amt < 0n;
  const abs = negative ? -amt : amt;
  const s = abs.toString().padStart(decimals + 1, '0');
  const intPart = s.slice(0, s.length - decimals);
  let fracPart = s.slice(s.length - decimals);
  fracPart = fracPart.replace(/0+$/, '');
  const result = fracPart ? intPart + '.' + fracPart : intPart;
  return negative ? '-' + result : result;
}

function shortAddr(a: string, me: string): string {
  if (a === me) return 'you';
  return a.slice(0, 4) + '...' + a.slice(-4);
}

// The programs that hold SOL and tokens. Every step on them is either explained here or flagged: a step left as "Run X" could
// be hiding money leaving the wallet.
const COMPUTE_BUDGET: string = sol.PROGRAMS.computeBudget.program.contract;
const MONEY_PROGRAMS = new Set<string>([sol.SYS_PROGRAM, sol.TOKEN_PROGRAM, sol.TOKEN_PROGRAM2022]);
// Solana's fee rules: 5,000 lamports per signature, plus the priority fee, which is the price (in millionths of a lamport)
// times the compute limit. Without a limit the network allows 200,000 per step, at most 1,400,000.
const LAMPORTS_PER_SIGNATURE = 5_000n;
const DEFAULT_UNITS_PER_STEP = 200_000n;
const MAX_UNITS = 1_400_000n;
// More than this is far beyond any normal fee (a plain transfer costs 0.000005 SOL).
const FEE_RED_FLAG = 10_000_000n;

// The System and Token programs ignore extra bytes after a step's data, so a transfer with junk on the end still runs on
// Solana. Read it the way they do, and say it was padded.
function parseLikeSolana(ins: any): { parsed: any; padded: boolean } | null {
  try { return { parsed: sol.parseInstruction(ins), padded: false }; } catch { /* try shorter */ }
  if (!MONEY_PROGRAMS.has(ins.program)) return null;
  const data: Uint8Array = ins.data;
  for (let len = data.length - 1; len > 0; len--) {
    try { return { parsed: sol.parseInstruction({ ...ins, data: data.slice(0, len) }), padded: true }; } catch { /* shorter */ }
  }
  return null;
}

// The compute budget program reads only the start of its data too, so its settings are read straight from the bytes.
function computeSetting(data: Uint8Array): { limit?: bigint; price?: bigint } | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === 2 && data.length >= 5) return { limit: BigInt(view.getUint32(1, true)) };
  if (data[0] === 3 && data.length >= 9) return { price: view.getBigUint64(1, true) };
  return null;
}

export function previewSolTx(txBase64: string, opts: SolPreviewOptions): SolPreview {
  let msg: any;
  try {
    const decoded: any = sol.Transaction.decode(base64.decode(txBase64));
    msg = decoded.msg;
  } catch {
    throw new Error("Walnero couldn't read that transaction.");
  }

  const me = opts.me;
  const short = (a: string): string => shortAddr(a, me);
  const feePayerIsMe: boolean = msg.feePayer === me;

  const signers: string[] = [];
  if (msg.feePayer) signers.push(msg.feePayer);
  for (const ins of msg.instructions) {
    for (const k of ins.keys) {
      if (k.sign && !signers.includes(k.address)) signers.push(k.address);
    }
  }

  const lines: string[] = [];
  const warnings: string[] = [];
  let danger = false;
  let unknownWarned = false;
  let moneyWarned = false;
  let paddedWarned = false;
  let unitLimit: bigint | null = null;
  let unitPrice = 0n;
  let steps = 0n;
  const sol9 = (lamports: unknown) => formatAmount(BigInt(lamports as any), 9);
  const tokenName = (mint: string) => opts.mints[mint]?.symbol ?? short(mint);
  const unknownStep = () => {
    if (!unknownWarned) {
      warnings.push("Some steps use programs Walnero can't read. Only continue on a site you trust.");
      unknownWarned = true;
    }
  };
  // A step on the System or Token program that isn't explained above could move SOL or tokens without saying so.
  const unexplainedMoneyStep = () => {
    if (!moneyWarned) {
      warnings.push("Some steps on Solana's system or token program aren't ones Walnero can explain. They could move your SOL or tokens. Only continue if you know why.");
      moneyWarned = true;
    }
    danger = true;
  };

  for (const ins of msg.instructions) {
    if (ins.program === COMPUTE_BUDGET) {
      const setting = computeSetting(ins.data);
      if (setting?.limit !== undefined) {
        unitLimit = unitLimit === null || setting.limit > unitLimit ? setting.limit : unitLimit;
        lines.push('Set a compute limit');
        continue;
      }
      if (setting?.price !== undefined) {
        if (setting.price > unitPrice) unitPrice = setting.price;
        lines.push('Set a priority fee');
        continue;
      }
    } else {
      steps++;
    }

    const read = parseLikeSolana(ins);
    if (!read) {
      lines.push('Run the program ' + short(ins.program));
      if (MONEY_PROGRAMS.has(ins.program)) unexplainedMoneyStep();
      else unknownStep();
      continue;
    }
    if (read.padded) {
      if (!paddedWarned) {
        warnings.push('A step carries extra hidden data, a trick drainers use to slip past wallet checks.');
        paddedWarned = true;
      }
      danger = true;
    }

    const tag: string = read.parsed.TAG;
    const data: any = read.parsed.data;

    switch (tag) {
      case 'transferSol': {
        if (data.source !== me) {
          lines.push('Move ' + formatAmount(data.amount, 9) + ' SOL from ' + short(data.source) + ' to ' + short(data.destination));
        } else {
          lines.push('Send ' + formatAmount(data.amount, 9) + ' SOL to ' + short(data.destination));
        }
        break;
      }
      case 'createAccount':
      case 'createAccountWithSeed': {
        // The new account's key holder controls the SOL put into it, so this is a payment to them.
        const amount = sol9(tag === 'createAccount' ? data.lamports : data.amount);
        if (data.payer === me) lines.push('Send ' + amount + ' SOL to a new account, ' + short(data.newAccount));
        else lines.push('Move ' + amount + ' SOL from ' + short(data.payer) + ' to a new account, ' + short(data.newAccount));
        break;
      }
      case 'transferSolWithSeed': {
        // The source belongs to whoever owns baseAccount.
        if (data.baseAccount === me) lines.push('Send ' + sol9(data.amount) + ' SOL from your account ' + short(data.source) + ' to ' + short(data.destination));
        else lines.push('Move ' + sol9(data.amount) + ' SOL from ' + short(data.source) + ' to ' + short(data.destination));
        break;
      }
      case 'withdrawNonceAccount': {
        if (data.nonceAuthority === me) lines.push('Send ' + sol9(data.withdrawAmount) + ' SOL from your nonce account ' + short(data.nonceAccount) + ' to ' + short(data.recipientAccount));
        else lines.push('Move ' + sol9(data.withdrawAmount) + ' SOL from ' + short(data.nonceAccount) + ' to ' + short(data.recipientAccount));
        break;
      }
      case 'authorizeNonceAccount': {
        lines.push('Hand control of the nonce account ' + short(data.nonceAccount) + ' to ' + short(data.newNonceAuthority));
        if (data.nonceAuthority === me && data.newNonceAuthority !== me) {
          warnings.push('This gives ' + short(data.newNonceAuthority) + ' an account you control, and any SOL in it. Drainer scams do this.');
          danger = true;
        }
        break;
      }
      case 'advanceNonceAccount': {
        lines.push('Use a saved nonce, so this transaction stays valid later');
        warnings.push('This transaction never expires: it can be sent later, not only now.');
        break;
      }
      case 'burn':
      case 'burnChecked': {
        const amount = tag === 'burnChecked' ? formatAmount(data.amount, data.decimals) + ' ' + tokenName(data.mint) : String(data.amount) + ' units of ' + tokenName(data.mint);
        lines.push('Destroy ' + amount);
        warnings.push('This destroys tokens for good.');
        danger = true;
        break;
      }
      case 'syncNative': {
        lines.push('Update a wrapped SOL balance');
        break;
      }
      case 'initializeAccount':
      case 'initializeAccount2':
      case 'initializeAccount3': {
        lines.push('Set up a token account for ' + tokenName(data.mint) + (data.owner && data.owner !== me ? ', owned by ' + short(data.owner) : ''));
        break;
      }
      case 'transferChecked':
      case 'transferCheckedWithFee': {
        const mintInfo = opts.mints[data.mint];
        // Reviewed by the lead: the token program enforces the instruction's own decimals, so show those.
        const decimals = data.decimals;
        const symbol = mintInfo ? mintInfo.symbol : short(data.mint);
        lines.push('Send ' + formatAmount(data.amount, decimals) + ' ' + symbol + ' to ' + short(data.destination));
        break;
      }
      case 'transfer': {
        // The old unchecked transfer names neither the token nor its decimals, so the real amount can't be shown.
        lines.push('Send ' + String(data.amount) + ' units of a token to ' + short(data.destination));
        warnings.push("This moves tokens without saying which token or how many, so Walnero can't show the real amount.");
        danger = true;
        break;
      }
      case 'approve': {
        lines.push('Let ' + short(data.delegate) + ' spend your tokens');
        warnings.push(short(data.delegate) + ' could take these tokens from you without asking again.');
        danger = true;
        break;
      }
      case 'approveChecked': {
        const mintInfo = opts.mints[data.mint];
        if (mintInfo) {
          lines.push('Let ' + short(data.delegate) + ' spend your tokens (up to ' + formatAmount(data.amount, mintInfo.decimals) + ' ' + mintInfo.symbol + ')');
        } else {
          lines.push('Let ' + short(data.delegate) + ' spend your tokens');
        }
        warnings.push(short(data.delegate) + ' could take these tokens from you without asking again.');
        danger = true;
        break;
      }
      case 'revoke': {
        lines.push('Remove spending permission');
        break;
      }
      case 'setAuthority': {
        if (data.newAuthority === undefined) {
          lines.push('Remove control of a token account');
        } else {
          lines.push('Hand control of a token account to ' + short(data.newAuthority));
        }
        warnings.push('This gives away one of your token accounts. Drainer scams do this.');
        danger = true;
        break;
      }
      case 'closeAccount': {
        lines.push('Close a token account and send its rent to ' + short(data.destination));
        if (data.destination !== me) {
          // For a wrapped-SOL account that leftover is all the SOL in it.
          warnings.push('The leftover SOL from this account goes to someone else.');
          danger = true;
        }
        break;
      }
      case 'createAssociatedToken':
      case 'createAssociatedTokenIdempotent': {
        const mintInfo = opts.mints[data.mint];
        lines.push('Create a token account for ' + (mintInfo ? mintInfo.symbol : short(data.mint)));
        break;
      }
      case 'assign': {
        lines.push('Give your account to the program ' + short(data.programAddress));
        if (data.account === me) {
          warnings.push('This hands your whole account to another program. Drainer scams do this.');
          danger = true;
        }
        break;
      }
      case 'addMemo': {
        lines.push('Note: ' + String(data.memo).slice(0, 80));
        break;
      }
      default: {
        lines.push('Run ' + tag + ' on ' + short(ins.program));
        if (MONEY_PROGRAMS.has(ins.program)) unexplainedMoneyStep();
        else if (ins.program !== COMPUTE_BUDGET) unknownStep();
        break;
      }
    }
  }

  if (feePayerIsMe) {
    // With a price but no limit, the network's default limit applies, so this is the most it can cost.
    const units = unitLimit ?? DEFAULT_UNITS_PER_STEP * steps;
    const capped = units > MAX_UNITS ? MAX_UNITS : units;
    const priority = (unitPrice * capped + 999_999n) / 1_000_000n;
    const fee = LAMPORTS_PER_SIGNATURE * BigInt(signers.length) + priority;
    const upTo = unitLimit === null && unitPrice > 0n ? 'up to ' : '';
    lines.push('Network fee ' + upTo + formatAmount(fee, 9) + ' SOL');
    if (fee > FEE_RED_FLAG) {
      warnings.push('The network fee is ' + upTo + formatAmount(fee, 9) + ' SOL, paid by you. A normal Solana fee is about 0.000005 SOL.');
      danger = true;
    }
  } else {
    warnings.push('Someone else pays the fee for this transaction.');
  }
  if (!signers.includes(me)) {
    warnings.push("This transaction doesn't need your signature.");
  }

  return { lines, warnings, danger, feePayerIsMe, signers };
}
