// A JSON-RPC door on Zcash NU8: the method names of a Zcash node for reading the chain and relaying a
// signed transaction, and this engine's own methods for what NU8 added (Bonsai signatures, tu1 addresses).
// No key, no session. Chain reads are answered from public Zcash sources and kept a few seconds:
// this service does not run a node of its own. Nothing here signs anything.

export const RPC_VERSION = "1.0.0";
export const MAX_BATCH = 10;

const TXID = /^[0-9a-f]{64}$/, HEXTX = /^[0-9a-f]{20,700000}$/;

// [name, group, params as text, what it answers]
const METHODS = [
  ["getblockchaininfo", "chain", "", "The node's view of the chain: height, best block, value pools, upgrades (NU8 is 42e13092)."],
  ["getblockcount", "chain", "", "The height of the best block."],
  ["getbestblockhash", "chain", "", "The hash of the best block."],
  ["getblockhash", "chain", "height", "The hash of the block at a height."],
  ["getblock", "chain", "hash|height [verbosity=1]", "One block with the ids of its transactions. Verbosity 1 only."],
  ["getblockheader", "chain", "hash|height", "One block's header fields."],
  ["getrawtransaction", "chain", "txid [verbose=0]", "A transaction as hexadecimal, or decoded by the node when verbose is 1."],
  ["getrawmempool", "chain", "", "The ids of the transactions waiting to be mined."],
  ["getaddressbalance", "chain", "{addresses:[address]}", "What one transparent address holds and has received, in zatoshis."],
  ["getaddressutxos", "chain", "{addresses:[address]}", "The unspent coins of one transparent or Bonsai (tu1) address."],
  ["sendrawtransaction", "relay", "hex", "Relay a signed version 7 transaction. Refused unless every signature verifies here first."],
  ["nu8_verifytransaction", "nu8", "txid|hex", "Decode a transaction, recompute its id and check each signature, ECDSA and Bonsai."],
  ["nu8_decodeaddress", "nu8", "address", "Read any Zcash address, the NU8 forms tu1 and zu1 included."],
  ["nu8_getcoins", "nu8", "address", "The coins of a transparent or Bonsai address, with what a builder needs to spend them."],
  ["nu8_estimatefee", "nu8", "{legacyInputs, bonsaiInputs, legacyOutputs, bonsaiOutputs}", "The ZIP 317 fee of a transaction shape, Bonsai inputs included."],
  ["nu8_getnetwork", "nu8", "", "Chain tip, NU8 status and how much ZEC has moved behind Bonsai."],
  ["nu8_getspec", "nu8", "", "The NU8 and Bonsai numbers this engine implements."],
  ["rpc.discover", "meta", "", "The list of these methods."],
  ["help", "meta", "", "The list of these methods, as text."],
];
export const methodList = () => METHODS.map(([name, group, params, summary]) => ({ name, group, params, summary }));

class RpcError extends Error { constructor(code, message, data) { super(message); this.code = code; this.data = data; } }
const bad = (message) => new RpcError(-8, message);

// chain: { chainInfo, tip, block, rawTransaction, verbose, unspent, mempoolIds, addressTotals } — each (…, network)
// call:  (method, path, { query | body }, from) => { status, data } — one of the API's own routes, through its checks
// readAddress: the engine's address reader
export function createRpc({ chain, call, readAddress, publicUrl }) {
  const one = (params, i, name) => (Array.isArray(params) ? params[i] : params && typeof params === "object" ? params[name] : undefined);

  function addressOf(params, network) {
    let a = one(params, 0, "addresses");
    if (a && typeof a === "object" && !Array.isArray(a)) a = a.addresses;
    if (Array.isArray(a)) { if (a.length !== 1) throw bad("Give one address at a time."); a = a[0]; }
    if (typeof a !== "string") throw bad("Give an address.");
    const r = readAddress(a.trim());
    if (!r.ok) throw new RpcError(-5, "Invalid address: " + r.reason);
    if (r.network !== network) throw new RpcError(-5, "That address belongs to " + r.network + ".");
    return { address: a.trim(), read: r };
  }
  const blockArg = (params) => {
    const w = one(params, 0, "blockhash") ?? one(params, 0, "height");
    if (typeof w === "number" && Number.isInteger(w) && w >= 0) return String(w);
    if (typeof w === "string" && /^(\d{1,9}|[0-9a-fA-F]{64})$/.test(w)) return w.toLowerCase();
    throw bad("Give a block height or a block hash.");
  };
  // one of the API's own routes; a refusal becomes a JSON-RPC error that carries the route's own words
  async function route(method, path, input, from, codes = {}) {
    const out = await call(method, path, input, from);
    if (out.status < 400) return out.data;
    const d = out.data || {};
    throw new RpcError(codes[out.status] ?? (out.status === 404 ? -5 : out.status === 429 ? -32005 : out.status < 500 ? -8 : -32000), d.message || "The request was refused.", d);
  }

  const run = {
    getblockchaininfo: (p, n) => chain.chainInfo(n),
    getblockcount: async (p, n) => (await chain.tip(n)).height,
    getbestblockhash: async (p, n) => (await chain.tip(n)).hash,
    async getblockhash(p, n) {
      const h = one(p, 0, "height");
      if (!Number.isInteger(h) || h < 0) throw bad("Give a block height as a whole number.");
      return (await chain.block(String(h), n)).hash;
    },
    async getblock(p, n) {
      const v = one(p, 1, "verbosity");
      if (v !== undefined && v !== 1 && v !== true) throw bad("Only verbosity 1 is served here: the block with the ids of its transactions.");
      return chain.block(blockArg(p), n);
    },
    async getblockheader(p, n) { const { tx, size, ...header } = await chain.block(blockArg(p), n); return header; },
    async getrawtransaction(p, n) {
      const id = String(one(p, 0, "txid") ?? "").toLowerCase(), v = one(p, 1, "verbose");
      if (!TXID.test(id)) throw bad("Give a transaction id: 64 hexadecimal characters.");
      return v === 1 || v === true ? chain.verbose(id, n) : chain.rawTransaction(id, n);
    },
    getrawmempool: (p, n) => chain.mempoolIds(n),
    async getaddressbalance(p, n) {
      const { address, read } = addressOf(p, n);
      if (read.kind !== "transparent") throw bad("Only a transparent address has a balance this method can read. For a Bonsai address use getaddressutxos.");
      return chain.addressTotals(address, n);
    },
    async getaddressutxos(p, n) {
      const { address, read } = addressOf(p, n);
      if (read.kind !== "transparent" && !read.bonsai) throw bad("Only transparent and Bonsai addresses have coins that can be listed.");
      return (await chain.unspent(address, n)).map((u) => ({ address, txid: u.txid, outputIndex: u.index, satoshis: Number(u.value), height: u.height }));
    },
    async sendrawtransaction(p, n, from) {
      const h = String(one(p, 0, "hexstring") ?? one(p, 0, "hex") ?? "").trim().toLowerCase();
      if (!HEXTX.test(h) || h.length % 2) throw new RpcError(-22, "TX decode failed: give the signed transaction as hexadecimal.");
      return (await route("POST", "/v1/broadcast", { body: { hex: h, network: n } }, from, { 400: -22, 409: -26 })).txid;
    },
    nu8_verifytransaction(p, n, from) {
      const v = String(one(p, 0, "txid") ?? one(p, 0, "hex") ?? "").trim().toLowerCase();
      if (TXID.test(v)) return route("GET", "/v1/tx", { query: { txid: v, network: n } }, from);
      if (HEXTX.test(v) && v.length % 2 === 0) return route("POST", "/v1/tx/decode", { body: { hex: v, network: n } }, from);
      throw bad("Give a transaction id, or the transaction as hexadecimal.");
    },
    nu8_decodeaddress(p, n, from) {
      const a = one(p, 0, "address");
      if (typeof a !== "string") throw bad("Give an address.");
      return route("GET", "/v1/address", { query: { address: a.trim(), coins: "0" } }, from);
    },
    nu8_getcoins(p, n, from) {
      const a = one(p, 0, "address");
      if (typeof a !== "string") throw bad("Give an address.");
      return route("GET", "/v1/coins", { query: { address: a.trim() } }, from);
    },
    nu8_estimatefee(p, n, from) {
      const s = Array.isArray(p) ? p[0] : p;
      if (!s || typeof s !== "object" || Array.isArray(s)) throw bad("Give the shape as an object: legacyInputs, bonsaiInputs, legacyOutputs, bonsaiOutputs.");
      const query = {};
      for (const k of ["legacyInputs", "bonsaiInputs", "legacyOutputs", "bonsaiOutputs"]) if (s[k] !== undefined) query[k] = String(s[k]);
      return route("GET", "/v1/fee", { query }, from);
    },
    nu8_getnetwork: (p, n, from) => route("GET", "/v1/network", { query: { network: n } }, from),
    nu8_getspec: (p, n, from) => route("GET", "/v1/spec", { query: {} }, from),
    "rpc.discover": async () => ({ name: "NU8 Protocol RPC", version: RPC_VERSION, methods: methodList() }),
    help: async () => METHODS.map(([name, , params, summary]) => name + (params ? " " + params : "") + "\n    " + summary).join("\n"),
  };

  // One message in, one answer out (or none, for a JSON-RPC 2.0 notification).
  async function answer(m, network, from, allowOne) {
    const two = m && m.jsonrpc === "2.0";
    const shape = (id, result, error) => (two || !m || typeof m !== "object" ? { jsonrpc: "2.0", id, ...(error ? { error } : { result }) } : { result: error ? null : result, error: error || null, id });
    if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.method !== "string") return shape(null, null, { code: -32600, message: "Not a JSON-RPC request: send an object with a method." });
    const hasId = Object.prototype.hasOwnProperty.call(m, "id");
    const id = hasId && (typeof m.id === "string" || typeof m.id === "number") ? m.id : null;
    const quiet = two && !hasId;
    const fn = Object.prototype.hasOwnProperty.call(run, m.method) ? run[m.method] : null;
    let out;
    if (!allowOne()) out = shape(id, null, { code: -32005, message: "Too many calls from this address. Wait a minute." });
    else if (!fn) out = shape(id, null, { code: -32601, message: "Method not found: " + m.method.slice(0, 60) + ". Call rpc.discover for the list." });
    else if (m.params !== undefined && (m.params === null || typeof m.params !== "object")) out = shape(id, null, { code: -32602, message: "params is an array or an object." });
    else {
      try { out = shape(id, await fn(m.params ?? [], network, from)); }
      catch (e) {
        if (e instanceof RpcError) out = shape(id, null, { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) });
        else if (e && typeof e.code === "string" && Number.isInteger(e.status)) out = shape(id, null, { code: e.status === 404 ? -5 : e.status === 400 ? -8 : e.status === 409 ? -26 : -32000, message: e.message, data: { error: e.code } });
        else { console.error(e); out = shape(id, null, { code: -32603, message: "Something failed on our side." }); }
      }
    }
    return quiet ? null : out;
  }

  // req: { body, batch, badBody, query, ip }. allowOne() spends one call of the caller's budget.
  async function handle(req, network, allowOne) {
    const parseError = (message) => ({ status: 200, body: { jsonrpc: "2.0", id: null, error: { code: -32700, message } } });
    if (req.badBody === "too-large") return parseError("The message is too large.");
    if (Array.isArray(req.batch)) {
      if (!req.batch.length || req.batch.length > MAX_BATCH) return { status: 200, body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "A batch holds 1 to " + MAX_BATCH + " messages." } } };
      const out = [];
      for (const m of req.batch) { const a = await answer(m, network, req, allowOne); if (a) out.push(a); }
      return out.length ? { status: 200, body: out } : { status: 204, body: null };
    }
    if (req.badBody) return parseError("The body is not JSON. Send one JSON-RPC message, or an array of up to " + MAX_BATCH + ".");
    const a = await answer(req.body, network, req, allowOne);
    return a ? { status: a.error && a.error.code === -32005 ? 429 : 200, body: a } : { status: 204, body: null };
  }

  const about = () => ({
    endpoint: (publicUrl || "") + "/rpc", testnet: (publicUrl || "") + "/rpc?network=testnet",
    protocol: "JSON-RPC 2.0 over HTTP POST (1.0 style calls are answered in their own style)", batch: "up to " + MAX_BATCH + " messages", key: "none", version: RPC_VERSION,
    methods: methodList(),
    reads: "Chain reads are answered from public Zcash sources (the ZecBlock index first, a public Zebra node second) and kept a few seconds. This service does not run a node of its own.",
    relay: "sendrawtransaction carries version 7 transactions only, and only after this engine has verified every signature of the transaction itself.",
    signsForYou: false,
    example: { jsonrpc: "2.0", id: 1, method: "getblockcount", params: [] },
  });

  return { handle, about, methods: methodList };
}
