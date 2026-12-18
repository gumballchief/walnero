// One scan thread. Fetches feed files and checks them with the Rust scanner. It only ever sees the view key, never the seed.
let x = null;
let chunkPtr = 0;
let chunkCap = 0;
let perBlockPtr = 0;
let perBlockCap = 0;
let out = 0;
const OUT_CAP = 8192;

const put = (bytes) => {
  const p = x.alloc(Math.max(bytes.length, 4));
  new Uint8Array(x.memory.buffer).set(bytes, p);
  return p;
};

onmessage = async ({ data }) => {
  try {
    if (data.type === 'table') {
      x = (await WebAssembly.instantiate(data.module, {})).exports;
      const size = data.majors * data.minors * 32;
      const tablePtr = x.alloc(size);
      const made = x.make_table(put(data.view), put(data.spend), data.majors, data.minors, tablePtr);
      if (!made) throw new Error('Could not read the spend key');
      postMessage({ type: 'table', table: new Uint8Array(x.memory.buffer).slice(tablePtr, tablePtr + made * 32) });
    } else if (data.type === 'init') {
      x = (await WebAssembly.instantiate(data.module, {})).exports;
      const images = new Uint8Array(data.images.buffer, data.images.byteOffset, data.images.byteLength);
      const fast = x.set_keys(put(data.view), put(data.table), data.table.length / 32, put(images), data.images.length);
      out = x.alloc(OUT_CAP * 12);
      postMessage({ type: 'ready', fast });
    } else if (data.type === 'scan') {
      const res = await fetch(data.url).catch((e) => { throw new Error(`Feed file ${data.url}: ${e.message}`); });
      if (!res.ok) throw new Error(`Feed file ${data.url} answered ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length < 16) { postMessage({ type: 'error', bad: true, message: `Feed file ${data.url} is too short` }); return; }
      const view = new DataView(bytes.buffer);
      const blocks = view.getUint32(8, true);
      if (blocks > (bytes.length - 16) / 2) { postMessage({ type: 'error', bad: true, message: `Feed file ${data.url} claims too many blocks` }); return; }
      if (bytes.length > chunkCap) {
        chunkCap = Math.ceil(bytes.length * 1.5);
        chunkPtr = x.alloc(chunkCap);
      }
      if (blocks * 2 + 1 > perBlockCap) {
        perBlockCap = blocks * 2 + 1;
        perBlockPtr = x.alloc(perBlockCap * 4);
      }
      new Uint8Array(x.memory.buffer).set(bytes, chunkPtr);
      const n = x.scan_chunk(chunkPtr, bytes.length, out, OUT_CAP, perBlockPtr);
      if (n < 0) { postMessage({ type: 'error', bad: true, message: `Feed file ${data.url} is damaged (${n})` }); return; }
      if (n >= OUT_CAP) { postMessage({ type: 'error', bad: true, message: 'Too many matches in one feed file' }); return; }
      const hits = new Uint32Array(x.memory.buffer, out, n * 3).slice();
      const perBlock = new Uint32Array(x.memory.buffer, perBlockPtr, blocks * 2 + 1);
      const outs = perBlock.slice(0, blocks);
      const spots = (data.spots ?? []).filter((b) => b < blocks).map((block) => ({
        block,
        txs: view.getUint16(16 + block * 2, true),
        body: bytes.slice(perBlock[blocks + block], perBlock[blocks + block + 1]),
      }));
      postMessage({ type: 'done', index: data.index, hits, start: view.getUint32(4, true), blocks, bytes: bytes.length, txs: view.getUint32(12, true), outs, spots });
    }
  } catch (error) {
    postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
