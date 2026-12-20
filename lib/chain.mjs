// What this engine reads from the Zcash chain, and how it hands a signed transaction to it.
// Two public sources without a key, each used as the other's fallback: the ZecBlock REST API and
// Tatum's public JSON-RPC gateway (a Zcash node). Nothing here ever holds a key.

const SOURCES = {
  mainnet: { rest: "https://api.zecblock.com", rpc: "https://zcash-mainnet.gateway.tatum.io", explorer: "https://mainnet.zcashexplorer.app/transactions/" },
  testnet: { rest: "https://api.testnet.zecblock.com", rpc: "https://zcash-testnet.gateway.tatum.io", explorer: "https://testnet.zcashexplorer.app/transactions/" },
};
export const NU8_HEIGHT = { mainnet: 3_685_000, testnet: 4_726_000 };
export const NU8_BRANCH = "42e13092";

export class ChainError extends Error {
  constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}

const cache = new Map();
async function cached(key, ms, make) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = make();
  cache.set(key, { until: Date.now() + ms, value });
  try { return await value; } catch (e) { cache.delete(key); throw e; }
  finally { if (cache.size > 600) for (const [k, v] of cache) if (v.until < Date.now()) cache.delete(k); }
}

async function rest(network, path, init) {
  const r = await fetch(SOURCES[network].rest + path, { ...init, headers: { accept: "application/json", ...(init?.headers || {}) }, signal: AbortSignal.timeout(20_000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) { const e = new ChainError("source-refused", (j && (j.detail || j.title || j.message)) || "HTTP " + r.status, r.status === 404 ? 404 : 502); e.upstream = r.status; e.body = j; throw e; }
  return j.data ?? j;
}

async function rpc(network, method, params) {
  const r = await fetch(SOURCES[network].rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
  const j = await r.json().catch(() => null);
  if (!j || j.error || !("result" in j)) { const e = new ChainError("node-refused", (j && j.error && (j.error.message || JSON.stringify(j.error))) || "HTTP " + r.status); e.upstream = r.status; throw e; }
  return j.result;
}

const either = async (first, second) => { try { return await first(); } catch (a) { try { return await second(); } catch (b) { throw a.status === 404 ? a : b.status === 404 ? b : a; } } };

// The node's own getblockchaininfo, as it gives it.
export function chainInfo(network = "mainnet") {
  return cached("info:" + network, 15_000, () => either(() => rest(network, "/v1/network/blockchain-info"), () => rpc(network, "getblockchaininfo", [])));
}

// Height, best block and whether NU8 is the active upgrade.
export function tip(network = "mainnet") {
  return cached("tip:" + network, 15_000, async () => {
    const info = await chainInfo(network);
    const nu8 = info.upgrades?.[NU8_BRANCH];
    return {
      network, height: info.blocks, hash: info.bestblockhash,
      nu8: { active: nu8?.status === "active", activationHeight: nu8?.activationheight ?? NU8_HEIGHT[network], blocksSince: info.blocks - (nu8?.activationheight ?? NU8_HEIGHT[network]) },
      branchId: info.consensus?.nextblock ?? info.consensus?.chaintip ?? null,
      pools: Object.fromEntries((info.valuePools || []).map((p) => [p.id, String(p.chainValueZat)])),
      removedFromCirculationZat: info.nsmValueBalance ? String(info.nsmValueBalance.chainValueZat) : null,
    };
  });
}

export function rawTransaction(txid, network = "mainnet") {
  if (!/^[0-9a-f]{64}$/.test(txid)) throw new ChainError("bad-txid", "A transaction id is 64 hexadecimal characters.", 400);
  return cached("raw:" + network + txid, 3600_000, async () =>
    either(async () => (await rest(network, "/v1/transactions/" + txid + "/raw")).hex, () => rpc(network, "getrawtransaction", [txid, 0])));
}

// The node's own decoding of a transaction: used for the outputs of the transactions being spent,
// and as the second opinion next to this engine's own decoder.
export function verbose(txid, network = "mainnet") {
  if (!/^[0-9a-f]{64}$/.test(txid)) throw new ChainError("bad-txid", "A transaction id is 64 hexadecimal characters.", 400);
  return cached("verbose:" + network + txid, 30_000, async () =>
    either(async () => (await rest(network, "/v1/transactions/" + txid + "/verbose")).decoded, () => rpc(network, "getrawtransaction", [txid, 1])));
}

// One output of a transaction, as a coin: legacy (value and script) or Bonsai (value, format, scheme, commitment).
export async function coinAt(txid, index, network = "mainnet") {
  const d = await verbose(txid, network);
  const v = (d.vout || []).find((o) => o.n === index);
  if (v) return { kind: "legacy", txid, index, value: String(v.valueZat), script: v.scriptPubKey.hex, height: d.height ?? null, confirmations: d.confirmations ?? 0 };
  const p = (d.pqvout || []).find((o) => o.n === index);
  if (p) return { kind: "pq", txid, index, value: String(p.valueZat), format: p.format, scheme: p.scheme, commitment: p.commitment, height: d.height ?? null, confirmations: d.confirmations ?? 0 };
  throw new ChainError("no-output", "That transaction has no output " + index + ".", 404);
}

// Unspent coins of a transparent (t…) or post-quantum (tu1…) address.
export function unspent(address, network = "mainnet") {
  return cached("utxo:" + network + address, 12_000, async () => {
    const list = await either(
      () => rpc(network, "getaddressutxos", [{ addresses: [address] }]).then((r) => r.map((u) => ({ txid: u.txid, index: u.outputIndex, value: String(u.satoshis), height: u.height }))),
      async () => {
        const a = await rest(network, "/v1/addresses/" + address + "?limit=25");
        const ids = [...new Set((a.transactions || a.history || []).map((t) => t.txid || t.tx_id).filter(Boolean))].slice(0, 25);
        const out = [];
        for (const id of ids) {
          const t = await rest(network, "/v1/transactions/" + id);
          for (const o of t.outputs || []) if (o.address === address && o.spent === false) out.push({ txid: id, index: o.vout_index, value: String(o.value), height: t.blockHeight ? Number(t.blockHeight) : null });
        }
        return out;
      },
    );
    return list.sort((a, b) => (a.height ?? 1e12) - (b.height ?? 1e12));
  });
}

// One block by height or hash, in the field names a Zcash node uses. A block near the tip is kept a few seconds, a deep one an hour.
export function block(which, network = "mainnet") {
  const key = String(which).toLowerCase();
  if (!/^(\d{1,9}|[0-9a-f]{64})$/.test(key)) throw new ChainError("bad-block", "Give a block height or a block hash (64 hexadecimal characters).", 400);
  const read = async () => {
    const b = await either(
      async () => {
        const d = await rest(network, "/v1/blocks/" + key);
        if (d.isOrphaned) throw new ChainError("no-block", "That block is not on the main chain.", 404);
        return {
          hash: d.hash, confirmations: Number(d.confirmations ?? 0), size: Number(d.size), height: Number(d.height), version: d.version,
          merkleroot: d.merkle_root, finalsaplingroot: d.final_sapling_root, finalorchardroot: d.final_orchard_root,
          tx: (d.transactions || []).map((t) => (typeof t === "string" ? t : t.txid || t.tx_id || t.hash)).filter(Boolean),
          time: Number(d.timestamp), nonce: d.nonce, solution: d.solution, bits: d.bits, difficulty: Number(d.difficulty),
          previousblockhash: d.previous_block_hash || undefined, nextblockhash: d.next_block_hash || undefined,
        };
      },
      () => rpc(network, "getblock", [key, 1]),
    );
    return b;
  };
  return cached("block:" + network + key, 20_000, read);
}

// The ids of the transactions waiting in the mempool.
export function mempoolIds(network = "mainnet") {
  return cached("mempool:" + network, 8_000, () => either(
    async () => ((await rest(network, "/v1/mempool")).transactions || []).map((t) => t.txid || t.tx_id).filter(Boolean),
    () => rpc(network, "getrawmempool", []),
  ));
}

// What a transparent address holds and has received, in zatoshis.
export function addressTotals(address, network = "mainnet") {
  return cached("totals:" + network + address, 12_000, () => either(
    async () => { const a = await rest(network, "/v1/addresses/" + address + "?limit=1"); return { balance: Number(a.balanceZat ?? a.balance), received: Number(a.totalReceivedZat ?? a.totalReceived) }; },
    async () => { const r = await rpc(network, "getaddressbalance", [{ addresses: [address] }]); return { balance: Number(r.balance), received: Number(r.received) }; },
  ));
}

// Hands a signed transaction to the network. No key is involved: anyone can relay a signed transaction.
export async function broadcast(hexTx, network = "mainnet") {
  if (!/^[0-9a-f]+$/i.test(hexTx) || hexTx.length > 700_000) throw new ChainError("bad-transaction", "Not a serialized transaction.", 400);
  const errors = [];
  try {
    const r = await rest(network, "/v1/transactions/broadcast", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rawTx: hexTx }) });
    return { txid: r.txid || r.result || r, via: "zecblock" };
  } catch (e) { errors.push("zecblock: " + e.message + (e.body ? " " + JSON.stringify(e.body).slice(0, 300) : "")); }
  try { return { txid: await rpc(network, "sendrawtransaction", [hexTx]), via: "node" }; } catch (e) { errors.push("node: " + e.message); }
  throw new ChainError("not-accepted", "The network did not take the transaction. " + errors.join(" | "), 409);
}

// How much has moved into Bonsai outputs so far, as the public indexer counts it.
export function quantumStats(network = "mainnet") {
  return cached("pq:" + network, 60_000, async () => {
    const s = await rest(network, "/v1/quantum/stats");
    const t = s.flows?.totals || {};
    return {
      intoBonsaiZat: (BigInt(t.fromLegacy?.zat || 0) + BigInt(t.fromShielded?.zat || 0) + BigInt(t.fromMining?.zat || 0)).toString(),
      fromLegacy: { zat: String(t.fromLegacy?.zat || 0), transactions: t.fromLegacy?.transactions || 0 },
      fromShielded: { zat: String(t.fromShielded?.zat || 0), transactions: t.fromShielded?.transactions || 0 },
      outOfBonsai: { zat: (BigInt(t.toLegacy?.zat || 0) + BigInt(t.toShielded?.zat || 0)).toString(), transactions: (t.toLegacy?.transactions || 0) + (t.toShielded?.transactions || 0) },
      source: SOURCES[network].rest + "/v1/quantum/stats",
    };
  });
}

export function recentBonsai(network = "mainnet", limit = 8) {
  return cached("moves:" + network + limit, 30_000, async () => {
    const list = await rest(network, "/v1/quantum/moves?limit=" + limit);
    return (Array.isArray(list) ? list : list.moves || list.items || []).slice(0, limit);
  });
}

export const explorerLink = (txid, network = "mainnet") => SOURCES[network].explorer + txid;
export const sources = (network = "mainnet") => ({ ...SOURCES[network] });
