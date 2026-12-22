// node --test test/     The agents' door, without network: the protocol's answers and what each tool asks of the API.
import test from "node:test";
import assert from "node:assert/strict";
import { createMcp, toolList, PROTOCOLS } from "../lib/mcp.mjs";

const PAYER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
function door(answers = {}) {
  const calls = [];
  const mcp = createMcp({ product: "NU8 Protocol", title: "A title.", site: "https://site.test", publicUrl: "https://site.test/api",
    call: async (method, path, input, from) => { calls.push({ method, path, ...input, ip: from.ip }); return answers[method + " " + path] || { status: 200, data: { ok: true, path } }; } });
  const send = (body, more = {}) => mcp.handle({ body, badBody: false, ip: "9.9.9.9", ...more });
  const tool = async (name, args) => (await send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).body;
  return { mcp, calls, send, tool };
}

test("the tools: nineteen, each with a name, a description and a closed schema", () => {
  const tools = toolList();
  assert.equal(tools.length, 19);
  assert.equal(new Set(tools.map((t) => t.name)).size, 19);
  for (const t of tools) {
    assert.match(t.name, /^[a-z_]{4,40}$/);
    assert.ok(t.description.length > 40, t.name);
    assert.equal(t.inputSchema.type, "object");
    assert.equal(t.inputSchema.additionalProperties, false);
    for (const r of t.inputSchema.required) assert.ok(r in t.inputSchema.properties, t.name + " requires " + r);
  }
  assert.equal(tools.filter((t) => t.annotations.readOnlyHint).length, 12);
  // the only tool that acts on a chain says so
  assert.deepEqual(tools.filter((t) => t.annotations.destructiveHint).map((t) => t.name), ["send_signed_transaction"]);
});

test("initialize: the client's version when it is known, the newest otherwise", async () => {
  const { send } = door();
  const known = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  assert.equal(known.status, 200);
  assert.equal(known.body.result.protocolVersion, "2025-03-26");
  assert.deepEqual(known.body.result.capabilities, { tools: { listChanged: false } });
  assert.equal(known.body.result.serverInfo.name, "nu8-protocol");
  assert.match(known.body.result.instructions, /custody/);
  const other = await send({ jsonrpc: "2.0", id: "a", method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(other.body.result.protocolVersion, PROTOCOLS[0]);
  assert.equal(other.body.id, "a");
});

test("the protocol's edges: notifications, pings, unknown methods, broken messages", async () => {
  const { send, calls } = door();
  assert.deepEqual(await send({ jsonrpc: "2.0", method: "notifications/initialized" }), { status: 202, body: null });
  assert.deepEqual((await send({ jsonrpc: "2.0", id: 2, method: "ping" })).body.result, {});
  assert.equal((await send({ jsonrpc: "2.0", id: 3, method: "resources/list" })).body.error.code, -32601);
  assert.equal((await send({ id: 4, method: "ping" })).body.error.code, -32600);
  const broken = await send({}, { badBody: true });
  assert.equal(broken.status, 400); assert.equal(broken.body.error.code, -32700);
  assert.equal((await send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "no_such_tool" } })).body.error.code, -32602);
  assert.equal((await send({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "get_coin", arguments: [] } })).body.error.code, -32602);
  assert.equal(calls.length, 0);
});

test("a tool reads one route, and an API refusal comes back as a tool error", async () => {
  const { tool, calls } = door({ "GET /v1/tx": { status: 400, data: { error: "bad-txid", message: "no" } } });
  const coin = await tool("get_coin", { coin: "nu8" });
  assert.equal(coin.result.isError, false);
  assert.deepEqual(coin.result.structuredContent, { ok: true, path: "/v1/pad/coin" });
  assert.equal(JSON.parse(coin.result.content[0].text).path, "/v1/pad/coin");
  assert.deepEqual(calls[0], { method: "GET", path: "/v1/pad/coin", query: { id: "nu8" }, ip: "9.9.9.9" });
  const bad = await tool("verify_transaction", { txid: "zz" });
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.structuredContent.error, "bad-txid");
  // empty and absent arguments never reach the route
  await tool("quote_route", { asset: "SOL", amount: "0.05" });
  assert.deepEqual(calls[2].query, { asset: "SOL", amount: "0.05" });
  await tool("quote_route", { asset: "SOL", amount: "0.05", to: "shielded" });
  assert.equal(calls[3].query.to, "shielded");
});

test("arguments are checked before anything is asked of the API", async () => {
  const { tool, calls } = door();
  assert.equal((await tool("get_coin", {})).result.structuredContent.error, "missing-argument");
  assert.equal((await tool("get_coin", { coin: "nu8", extra: 1 })).result.structuredContent.error, "bad-argument");
  assert.equal((await tool("get_coin", { coin: { $ne: 1 } })).result.structuredContent.error, "bad-argument");
  assert.equal(calls.length, 0);
});

test("prepare_launch asks for a launch the payer signs alone: no deposit", async () => {
  const { tool, calls } = door();
  await tool("prepare_launch", { name: "Coin", symbol: "COIN", image: "data:image/png;base64,AAAA", payer: PAYER, firstBuySol: "0.1" });
  assert.equal(calls[0].method + " " + calls[0].path, "POST /v1/pad/coins");
  assert.deepEqual(calls[0].body, { name: "Coin", symbol: "COIN", image: "data:image/png;base64,AAAA", devBuySol: "0.1", devSolAddress: PAYER, payWith: "wallet", payer: PAYER });
  await tool("prepare_trade", { mint: PAYER, owner: PAYER, side: "buy", amount: 1000000, slippageBps: 500 });
  assert.deepEqual(calls[1].body, { mint: PAYER, owner: PAYER, side: "buy", amount: "1000000", slippageBps: 500 });
});

test("send_signed_transaction relays, then tells the launchpad what it was", async () => {
  const sent = { "POST /v1/solana/send": { status: 200, data: { signature: "S".repeat(88) } } };
  const a = door(sent);
  const launch = await a.tool("send_signed_transaction", { transaction: "AAAA", purpose: "launch", coin: "abc123" });
  assert.deepEqual(a.calls.map((c) => c.path), ["/v1/solana/send", "/v1/pad/launch/sent"]);
  assert.deepEqual(a.calls[1].body, { id: "abc123", signature: "S".repeat(88) });
  assert.equal(launch.result.structuredContent.signature, "S".repeat(88));
  const b = door(sent);
  await b.tool("send_signed_transaction", { transaction: "AAAA", purpose: "burn" });
  assert.deepEqual(b.calls.map((c) => c.path), ["/v1/solana/send", "/v1/pad/burn/submit"]);
  const c = door(sent);
  await c.tool("send_signed_transaction", { transaction: "AAAA", purpose: "trade" });
  assert.deepEqual(c.calls.map((x) => x.path), ["/v1/solana/send"]);
  // refused by Solana: nothing is told to the launchpad
  const d = door({ "POST /v1/solana/send": { status: 409, data: { error: "solana-refused", message: "no" } } });
  const out = await d.tool("send_signed_transaction", { transaction: "AAAA", purpose: "launch", coin: "abc123" });
  assert.equal(out.result.isError, true); assert.equal(d.calls.length, 1);
});

test("launch_with_deposit asks for a deposit in BTC, ZEC or SOL, and never names a payer", async () => {
  const { tool, calls } = door();
  const coin = { name: "Coin", symbol: "COIN", image: "data:image/png;base64,AAAA", receiver: PAYER };
  await tool("launch_with_deposit", { ...coin, payWith: "btc", refundBitcoinAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" });
  assert.equal(calls[0].method + " " + calls[0].path, "POST /v1/pad/coins");
  assert.deepEqual(calls[0].body, { name: "Coin", symbol: "COIN", image: "data:image/png;base64,AAAA", devBuySol: "0", devSolAddress: PAYER, payWith: "btc", refundBtcAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" });
  await tool("launch_with_deposit", { ...coin, payWith: "ZEC", refundZcashAddress: "t1abc", firstBuySol: "0.2" });
  assert.deepEqual(calls[1].body, { name: "Coin", symbol: "COIN", image: "data:image/png;base64,AAAA", devBuySol: "0.2", devSolAddress: PAYER, payWith: "zec", refundZecAddress: "t1abc" });
  // without the way to pay, nothing is asked of the API
  assert.equal((await tool("launch_with_deposit", coin)).result.structuredContent.error, "missing-argument");
  assert.equal(calls.length, 2);
});

test("quote_launch prices in SOL, BTC or ZEC", async () => {
  const { tool, calls } = door();
  await tool("quote_launch", {});
  await tool("quote_launch", { payWith: "sol", firstBuySol: "0.1" });
  await tool("quote_launch", { payWith: "btc" });
  await tool("quote_launch", { payWith: "zec", firstBuySol: "0.1" });
  assert.deepEqual(calls.map((c) => c.query), [{ sol: "0" }, { sol: "0.1" }, { sol: "0", payWith: "btc" }, { sol: "0.1", payWith: "zec" }]);
});

test("a route for an agent: opened, sent, followed", async () => {
  const sent = { "POST /v1/solana/send": { status: 200, data: { signature: "S".repeat(88) } }, "POST /v1/route/sent": { status: 200, data: { noted: true } } };
  const { tool, calls } = door(sent);
  await tool("prepare_route", { asset: "SOL", amount: "0.05", payer: PAYER, shielded: "u1abc", transit: "t1ignored" });
  assert.deepEqual(calls[0], { method: "POST", path: "/v1/route/open", body: { asset: "SOL", amount: "0.05", payer: PAYER, shielded: "u1abc" }, ip: "9.9.9.9" });
  await tool("prepare_route", { asset: "USDC", amount: "5", payer: PAYER, transit: "t1abc", deposit: "address" });
  assert.deepEqual(calls[1].body, { asset: "USDC", amount: "5", payer: PAYER, transit: "t1abc", manual: true });
  const out = await tool("send_signed_transaction", { transaction: "AAAA", purpose: "route", deposit: "Dep1" });
  assert.deepEqual(calls.slice(2).map((c) => c.path), ["/v1/solana/send", "/v1/route/sent"]);
  assert.deepEqual(calls[3].body, { depositAddress: "Dep1", signature: "S".repeat(88) });
  assert.deepEqual(out.result.structuredContent.route, { noted: true });
  await tool("route_status", { deposit: "Dep1" });
  assert.deepEqual(calls[4].query, { deposit: "Dep1" });
  // a route with no destination is refused before the API is asked
  assert.equal((await tool("prepare_route", { asset: "SOL", amount: "0.05", payer: PAYER })).result.structuredContent.error, "missing-argument");
  assert.equal(calls.length, 5);
});
