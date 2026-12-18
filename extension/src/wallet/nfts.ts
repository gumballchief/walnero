// The NFTs an Ethereum address owns, from Blockscout, with unsafe image links and link-spam NFTs dropped. Written by the
// swarm's Muse Ember workers against a hidden test (swarm/jobs/walnero-tokens).
export interface Nft { chain: 'eth'; contract: string; tokenId: string; name: string; collection: string; image: string | null; standard: string; amount: string; description: string }

export function safeImage(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const s = url.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower.startsWith('ipfs://')) {
    let path = s.slice(7);
    if (path.toLowerCase().startsWith('ipfs/')) path = path.slice(5);
    if (!path) return null;
    return `https://ipfs.io/ipfs/${path}`;
  }
  if (lower.startsWith('ar://')) {
    const id = s.slice(5);
    if (!id) return null;
    return `https://arweave.net/${id}`;
  }
  if (lower.startsWith('https://')) return s;
  if (lower.startsWith('http://')) return null;
  const dataTypes = ['data:image/png', 'data:image/jpeg', 'data:image/gif', 'data:image/webp', 'data:image/svg+xml'];
  for (const prefix of dataTypes) {
    if (lower.startsWith(prefix)) {
      const next = s[prefix.length];
      if (next === ';' || next === ',') {
        if (s.length > 300000) return null;
        return s;
      }
      return null;
    }
  }
  return null;
}

export function looksLikeSpam(name: string, collection: string): boolean {
  const combined = `${name} ${collection}`.toLowerCase();
  const needles = ['http', 'www.', '.com', '.io', '.xyz', '.net', '.org', '.app', 'claim', 'reward', 'airdrop', 'visit', 'voucher', 't.me/'];
  for (const needle of needles) {
    if (combined.includes(needle)) return true;
  }
  if (/\$\d/.test(combined)) return true;
  return false;
}

export async function ethNfts(historyBase: string, address: string): Promise<Nft[]> {
  let data: any;
  try {
    const res = await fetch(`${historyBase}/addresses/${address}/nft?type=ERC-721,ERC-1155`, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) return [];
    data = await res.json();
  } catch {
    return [];
  }
  if (!data || !Array.isArray(data.items)) return [];
  const out: Nft[] = [];
  for (const item of data.items) {
    if (out.length >= 60) break;
    try {
      const contract = item.token?.address_hash ?? '';
      const tokenId = String(item.id ?? '');
      if (!contract || !tokenId) continue;
      const collectionRaw = (item.token?.name ?? '').trim() || 'Unknown collection';
      const collection = collectionRaw.slice(0, 60);
      const metadata = (item.metadata && typeof item.metadata === 'object') ? item.metadata : {};
      const short = tokenId.length <= 8 ? tokenId : `${tokenId.slice(0, 4)}…${tokenId.slice(-4)}`;
      const nameRaw = (typeof metadata.name === 'string' && metadata.name.trim()) || `${collectionRaw} #${short}`;
      const name = nameRaw.slice(0, 60);
      const image = safeImage(item.image_url) ?? safeImage(metadata.image);
      const standard = item.token_type ?? item.token?.type ?? 'ERC-721';
      const amount = String(item.value ?? '1');
      const description = typeof metadata.description === 'string' ? metadata.description.trim().slice(0, 300) : '';
      if (looksLikeSpam(name, collection)) continue;
      out.push({ chain: 'eth', contract, tokenId, name, collection, image, standard, amount, description });
    } catch {
      continue;
    }
  }
  return out;
}
