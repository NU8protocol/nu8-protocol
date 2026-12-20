// node --test test/     The JSON-RPC door, without network: its protocol answers and what each method asks for.
import test from "node:test";
import assert from "node:assert/strict";
import { createRpc, methodList, MAX_BATCH } from "../lib/rpc.mjs";
import { readAddress, transparentAddress } from "../core/address.mjs";

const ID = "ab".repeat(32), ADDR = transparentAddress(new Uint8Array(20), "p2pkh", "mainnet");
function door(answers = {}) {
  const calls = [], asked = [];
  const chain = {
    chainInfo: async (n) => ({ chain: n === "testnet" ? "test" : "main", blocks: 100 }),
    tip: async () => ({ height: 100, hash: "00".repeat(32) }),
    block: async (w, n) => { asked.push(["block", w, n]); return { hash: "11".repeat(32), height: Number(w) || 7, size: 500, tx: [ID], time: 1 }; },
    rawTransaction: async (id) => "0500" + id, verbose: async (id) => ({ txid: id, confirmations: 3 }),
    unspent: async (a) => [{ txid: ID, index: 1, value: "5000", height: 9 }],
    mempoolIds: async () => [ID], addressTotals: async () => ({ balance: 5000, received: 9000 }),
  };
  const rpc = createRpc({ chain, readAddress, publicUrl: "https://site.test/api",
    call: async (method, path, input, from) => { calls.push({ method, path, ...input, ip: from.ip }); return answers[method + " " + path] || { status: 200, data: { ok: true, txid: ID } }; } });
  let budget = Infinity;
  const send = (body, more = {}) => rpc.handle({ body, badBody: false, batch: null, ip: "9.9.9.9", ...more }, more.network || "mainnet", () => budget-- > 0);
  const ask = async (method, params) => (await send({ jsonrpc: "2.0", id: 1, method, params })).body;
  return { rpc, calls, asked, send, ask, limit: (n) => { budget = n; } };
}

test("the methods: each named once, with a summary", () => {
  const list = methodList();
  assert.equal(new Set(list.map((m) => m.name)).size, list.length);
  for (const m of list) assert.ok(m.summary.length > 10 && ["chain", "relay", "nu8", "meta"].includes(m.group), m.name);
  assert.ok(list.some((m) => m.name === "sendrawtransaction") && list.some((m) => m.name === "nu8_verifytransaction"));
});

test("a node's methods answer in a node's shapes", async () => {
  const d = door();
  assert.equal((await d.ask("getblockcount", [])).result, 100);
  assert.equal((await d.ask("getbestblockhash")).result, "00".repeat(32));
  assert.equal((await d.ask("getblockchaininfo")).result.chain, "main");
  assert.equal((await d.ask("getblockhash", [42])).result, "11".repeat(32));
  assert.deepEqual((await d.ask("getblock", ["42"])).result.tx, [ID]);
  assert.equal((await d.ask("getblock", [42, 1])).result.height, 42);
  const header = (await d.ask("getblockheader", ["AA".repeat(32)])).result;
  assert.ok(!("tx" in header) && header.hash);
  assert.equal(d.asked.at(-1)[1], "aa".repeat(32));
  assert.equal((await d.ask("getrawtransaction", [ID])).result, "0500" + ID);
  assert.equal((await d.ask("getrawtransaction", [ID, 1])).result.confirmations, 3);
  assert.equal((await d.ask("getrawtransaction", { txid: ID, verbose: true })).result.txid, ID);
  assert.deepEqual((await d.ask("getrawmempool")).result, [ID]);
  assert.deepEqual((await d.ask("getaddressbalance", [{ addresses: [ADDR] }])).result, { balance: 5000, received: 9000 });
  assert.deepEqual((await d.ask("getaddressutxos", [{ addresses: [ADDR] }])).result, [{ address: ADDR, txid: ID, outputIndex: 1, satoshis: 5000, height: 9 }]);
});

test("bad parameters are refused before anything is read", async () => {
  const d = door();
  assert.equal((await d.ask("getblockhash", ["x"])).error.code, -8);
  assert.equal((await d.ask("getblock", ["nope"])).error.code, -8);
  assert.equal((await d.ask("getblock", [42, 0])).error.code, -8);
  assert.equal((await d.ask("getrawtransaction", ["zz"])).error.code, -8);
  assert.equal((await d.ask("getaddressutxos", [{ addresses: ["t1nope"] }])).error.code, -5);
  assert.equal((await d.ask("getaddressutxos", [{ addresses: [ADDR, ADDR] }])).error.code, -8);
  assert.equal((await d.ask("getaddressbalance", [ADDR], )).result.balance, 5000);
  assert.equal((await d.ask("getblockcount", "text")).error.code, -32602);
  assert.equal((await d.ask("stop")).error.code, -32601);
  assert.equal((await d.ask("constructor")).error.code, -32601);
  assert.equal(d.asked.length, 0);
  // an address of the other network
  assert.equal((await d.send({ jsonrpc: "2.0", id: 1, method: "getaddressutxos", params: [ADDR] }, { network: "testnet" })).body.error.code, -5);
});

test("the relay goes through the API's own verification", async () => {
  const d = door();
  assert.equal((await d.ask("sendrawtransaction", ["05" + "00".repeat(60)])).result, ID);
  assert.deepEqual(d.calls[0], { method: "POST", path: "/v1/broadcast", body: { hex: "05" + "00".repeat(60), network: "mainnet" }, ip: "9.9.9.9" });
  assert.equal((await d.ask("sendrawtransaction", ["not hex"])).error.code, -22);
  const refused = door({ "POST /v1/broadcast": { status: 409, data: { error: "does-not-verify", message: "No." } } });
  const e = (await refused.ask("sendrawtransaction", ["05" + "00".repeat(60)])).error;
  assert.equal(e.code, -26); assert.equal(e.data.error, "does-not-verify");
});

test("the NU8 methods map to the API's routes", async () => {
  const d = door();
  await d.ask("nu8_verifytransaction", [ID]);
  await d.ask("nu8_verifytransaction", { hex: "05" + "00".repeat(40) });
  await d.ask("nu8_decodeaddress", [ADDR]);
  await d.ask("nu8_getcoins", { address: ADDR });
  await d.ask("nu8_estimatefee", [{ legacyInputs: 1, bonsaiOutputs: 1 }]);
  await d.ask("nu8_getnetwork"); await d.ask("nu8_getspec");
  assert.deepEqual(d.calls.map((c) => c.method + " " + c.path), ["GET /v1/tx", "POST /v1/tx/decode", "GET /v1/address", "GET /v1/coins", "GET /v1/fee", "GET /v1/network", "GET /v1/spec"]);
  assert.deepEqual(d.calls[4].query, { legacyInputs: "1", bonsaiOutputs: "1" });
  assert.equal((await d.ask("nu8_verifytransaction", ["nope"])).error.code, -8);
  const gone = door({ "GET /v1/tx": { status: 404, data: { error: "source-refused", message: "Not found." } } });
  assert.equal((await gone.ask("nu8_verifytransaction", [ID])).error.code, -5);
  assert.equal((await d.ask("rpc.discover")).result.methods.length, methodList().length);
  assert.match((await d.ask("help")).result, /getblockcount/);
});

test("the protocol: ids, notifications, batches, old style calls, limits", async () => {
  const d = door();
  assert.equal((await d.send({ jsonrpc: "2.0", id: "a", method: "getblockcount" })).body.id, "a");
  assert.equal((await d.send({ jsonrpc: "2.0", method: "getblockcount" })).status, 204);
  assert.equal((await d.send({})).body.error.code, -32600);
  assert.equal((await d.send({}, { badBody: true })).body.error.code, -32700);
  assert.equal((await d.send({}, { badBody: "too-large" })).body.error.code, -32700);
  // 1.0 style, as older node clients send it
  assert.deepEqual((await d.send({ jsonrpc: "1.0", id: "curl", method: "getblockcount", params: [] })).body, { result: 100, error: null, id: "curl" });
  assert.equal((await d.send({ id: 2, method: "nope" })).body.result, null);
  const batch = (await d.send({}, { badBody: true, batch: [{ jsonrpc: "2.0", id: 1, method: "getblockcount" }, { jsonrpc: "2.0", method: "getblockcount" }, 5, { jsonrpc: "2.0", id: 2, method: "nope" }] })).body;
  assert.equal(batch.length, 3); assert.equal(batch[0].result, 100); assert.equal(batch[1].error.code, -32600); assert.equal(batch[2].error.code, -32601);
  assert.equal((await d.send({}, { badBody: true, batch: [] })).body.error.code, -32600);
  assert.equal((await d.send({}, { badBody: true, batch: Array(MAX_BATCH + 1).fill({ jsonrpc: "2.0", id: 1, method: "getblockcount" }) })).body.error.code, -32600);
  d.limit(1);
  assert.equal((await d.ask("getblockcount")).result, 100);
  const over = await d.send({ jsonrpc: "2.0", id: 1, method: "getblockcount" });
  assert.equal(over.status, 429); assert.equal(over.body.error.code, -32005);
  const about = d.rpc.about();
  assert.equal(about.endpoint, "https://site.test/api/rpc"); assert.equal(about.signsForYou, false); assert.match(about.reads, /does not run a node/);
});
