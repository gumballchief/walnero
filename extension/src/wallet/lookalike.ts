export interface KnownAddress {
  address: string;
  label: string;
}

export interface LookAlikeMatch {
  address: string;
  label: string;
  prefix: number;
  suffix: number;
}

export function addressBody(address: string): { family: string; body: string } {
  if (typeof address !== "string") {
    return { family: "other", body: "" };
  }
  const trimmed = address.trim();

  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return { family: "evm", body: trimmed.slice(2).toLowerCase() };
  }

  const lower = trimmed.toLowerCase();
  if (/^(bc|tb|ltc|tltc|sp|tsp)1[a-z0-9]+$/.test(lower)) {
    const lastOne = lower.lastIndexOf("1");
    const hrp = lower.slice(0, lastOne);
    const after = lower.slice(lastOne + 1);
    const body = after.length > 0 ? after.slice(1) : "";
    return { family: "bech32:" + hrp, body: body };
  }

  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(trimmed)) {
    return { family: "tron", body: trimmed.slice(1) };
  }

  if (/^[4578][1-9A-HJ-NP-Za-km-z]{94}([1-9A-HJ-NP-Za-km-z]{11})?$/.test(trimmed)) {
    return { family: "xmr", body: trimmed.slice(2) };
  }

  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed)) {
    return { family: "sol", body: trimmed };
  }

  return { family: "other", body: trimmed };
}

export function lookAlike(candidate: string, known: KnownAddress[]): LookAlikeMatch | null {
  if (typeof candidate !== "string") {
    return null;
  }
  if (!Array.isArray(known)) {
    return null;
  }

  const c = addressBody(candidate);
  if (c.family === "other" || c.body.length === 0) {
    return null;
  }

  let best: LookAlikeMatch | null = null;
  let bestScore = -1;

  for (const k of known) {
    if (!k || typeof (k as KnownAddress).address !== "string") {
      continue;
    }
    const b = addressBody((k as KnownAddress).address);
    if (b.family !== c.family) {
      continue;
    }
    if (b.body === c.body) {
      return null;
    }

    const cBody = c.body;
    const bBody = b.body;
    const minLen = Math.min(cBody.length, bBody.length);

    let prefix = 0;
    while (prefix < minLen && cBody[prefix] === bBody[prefix]) {
      prefix++;
    }

    let suffix = 0;
    const maxSuffix = minLen - prefix;
    while (
      suffix < maxSuffix &&
      cBody[cBody.length - 1 - suffix] === bBody[bBody.length - 1 - suffix]
    ) {
      suffix++;
    }

    const looksAlike =
      (prefix >= 3 && suffix >= 3 && prefix + suffix >= 7) ||
      prefix >= 6 ||
      suffix >= 6;

    if (!looksAlike) {
      continue;
    }

    const score = prefix + suffix;
    if (score > bestScore) {
      bestScore = score;
      best = {
        address: (k as KnownAddress).address,
        label: (k as KnownAddress).label,
        prefix: prefix,
        suffix: suffix,
      };
    }
  }

  return best;
}
