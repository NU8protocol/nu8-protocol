// Checks the live site and API:  node scripts/check-live.mjs https://…      Reads only; sends nothing that can be mined.
import { decode, txid } from "../core/v7.mjs";
import { checkSignatures } from "../core/check.mjs";
import { unhex } from "../core/bytes.mjs";

const site = (process.argv[2] || "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(site)) { console.error("usage: node scripts/check-live.mjs https://the-site"); process.exit(1); }
const api = site + "/api", SAMPLE = "0e98e9025f72ea3e5503837a4b811ddcb5baa0f7a17b44a642739895300791a8";
let pass = 0, fail = 0;
const ok = (name, good, note = "") => { console.log((good ? "  ok   " : "  FAIL ") + name + (note ? "  · " + note : "")); good ? pass++ : fail++; };
const get = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(60_000) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ } return { status: r.status, text: t, json: j }; };
const post = async (u, body) => { const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) }); return { status: r.status, json: await r.json().catch(() => null) }; };
const step = async (name, fn) => { try { await fn(); } catch (e) { ok(name, false, e.message); } };

await step("page", async () => {
  const p = await get(site + "/");
  ok("the page answers", p.status === 200 && p.text.includes("The first Zcash NU8 transaction protocol on Solana."));
  ok("the page names no leftover placeholder", !p.text.includes("%%"));
  for (const f of ["app.js", "tree.js", "style.css", "assets/engine.js", "assets/tree.png", "assets/tree-2x.png", "assets/icon.png", "assets/banner.png", "llms.txt", "source/", "source/v7.mjs", "source/bonsai.mjs"]) { const r = await get(site + "/" + f); ok("/" + f, r.status === 200 && r.text.length > 200); }
});
let health = null;
await step("health", async () => {
  const h = (await get(api + "/v1/health")).json; health = h;
  ok("/v1/health says NU8 is active on mainnet", h && h.ok && h.zcash.nu8Active, h && "height " + h.zcash.height);
  ok("the move holds no server key and no custody", h.engine.serverKeys === "none" && h.engine.custody === "none");
  ok("public addresses are the site's own", h.links.site === site && h.links.api === api, h.links.api);
  ok("the Solana route answers", h.solanaRoute.open === true);
});
await step("network", async () => {
  const n = (await get(api + "/v1/network")).json;
  ok("/v1/network", n.height > 3_685_000 && n.nu8.active && BigInt(n.bonsai.intoBonsaiZat) > 0n, (Number(n.bonsai.intoBonsaiZat) / 1e8).toFixed(2) + " ZEC moved into Bonsai");
  const t = (await get(api + "/v1/network?network=testnet")).json;
  ok("/v1/network on testnet", t.network === "testnet" && t.nu8.active);
});
let sample = null;
await step("verify", async () => {
  const t = (await get(api + "/v1/tx?txid=" + SAMPLE + "&raw=1")).json; sample = t;
  ok("a mainnet transaction with five Bonsai signatures verifies", t.nu8 && t.recomputed.txidMatches && t.recomputed.authDigestMatches && t.signatures.allValid && t.signatures.inputs.length === 5 && t.balance.matches);
  const tx = decode(t.raw), spent = { legacy: [], pq: t.spent.pq.map((c) => ({ value: BigInt(c.value), format: c.format, scheme: c.scheme, commitment: unhex(c.commitment) })) };
  ok("the same check, run here from the returned bytes", txid(tx) === SAMPLE && checkSignatures(tx, spent).allValid);
  const old = (await get(api + "/v1/tx?txid=a426c29e147da152c44aa05d339d35bdbb3be468dcc7966f3dafb0ac6f85806b")).json;
  ok("an older transaction is reported as not NU8", old.nu8 === false && old.version === 6);
  ok("a bad id is refused", (await get(api + "/v1/tx?txid=xyz")).status === 400);
});
await step("proof", async () => {
  const p = (await get(api + "/v1/proof")).json;
  ok("/v1/proof lists testnet transactions", p.testnet && p.testnet.steps.length >= 2);
  for (const s of p.testnet.steps) { const t = (await get(api + "/v1/tx?txid=" + s.txid + "&network=testnet")).json; ok("written by this engine: " + s.step, t.nu8 && t.recomputed.txidMatches && t.signatures.allValid && t.height > 0, "block " + t.height); }
});
await step("addresses", async () => {
  const a = (await get(api + "/v1/address?address=tu18nrpg939z2raypgs7lgu4larvlqyj6lrpk479aq6uzyajrhqa804ylwuqt8ral7q5w8els0yz2m295meysdsejvv")).json;
  ok("a Bonsai address is read", a.ok && a.postQuantum && a.bonsai.commitment.startsWith("8dea75fd") && a.solanaBridgeCanPay === false);
  ok("a bad address is refused", (await get(api + "/v1/address?address=tu1nope")).status === 400);
  const c = (await get(api + "/v1/coins?address=t1M8C57wC5hKGxz8SSgWbJaai2Nk97Fu3nK")).json;
  ok("/v1/coins", Array.isArray(c.coins) && c.height > 0);
  ok("/v1/fee", (await get(api + "/v1/fee?legacyInputs=1&bonsaiOutputs=1")).json.feeZat === "2000");
  ok("/v1/spec", (await get(api + "/v1/spec")).json.bonsai.signatureBytes === 7812);
  ok("/v1/openapi.json", !!(await get(api + "/v1/openapi.json")).json.paths["/v1/broadcast"]);
});
await step("swap", async () => {
  const page = await get(site + "/");
  ok("the page carries Quantum Swap", page.text.includes('id="swap"') && page.text.includes("Quantum Swap"));
  const s = (await get(api + "/v1/swap/quote?from=SOL&amount=1")).json;
  ok("a swap is priced by the route", s.live === true && s.opened === false && s.enough === true && BigInt(s.to.minimumZat) > 1000000n && BigInt(s.to.estimatedZat) >= BigInt(s.to.minimumZat) && /^ed25519:/.test(s.bridge.signature || ""), "1 SOL = " + s.rate.zec + " ZEC, at least " + s.to.minimum);
  ok("a swap into Bonsai is the only one called post-quantum, and carries no protocol fee", s.lands.postQuantum === true && s.lands.private === false && s.fees.protocol === "0" && s.fees.nu8TransactionZat === "2000" && !JSON.stringify(s).includes("depositAddress"));
  const sh = (await get(api + "/v1/swap/quote?from=USDC&amount=25&to=shielded")).json;
  ok("a shielded swap says what it is", sh.lands.kind === "shielded" && sh.lands.private === true && sh.lands.postQuantum === false && sh.fees.nu8TransactionZat === "0" && sh.rate.one === "1 USDC", sh.to.minimum + " ZEC for 25 USDC");
  const t = (await get(api + "/v1/swap/quote?from=SOL&amount=1&to=transparent")).json;
  ok("a plain swap is called neither", t.lands.postQuantum === false && t.lands.private === false);
  ok("an unknown destination is refused", (await get(api + "/v1/swap/quote?from=SOL&amount=1&to=moon")).json.error === "bad-destination");
  ok("an amount that is not one is refused", (await get(api + "/v1/swap/quote?from=SOL&amount=abc")).status === 400);
  const b = (await get(api + "/v1/swap/balance?address=9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM")).json;
  ok("a wallet's balances are read on Solana", b.balances && BigInt(b.balances.SOL.base) > 0n && "USDC" in b.balances && "ZEC" in b.balances, b.balances && b.balances.SOL.amount + " SOL");
  ok("a balance for no address is refused", (await get(api + "/v1/swap/balance?address=nope")).status === 400);
  ok("health describes the swap", (await get(api + "/v1/health")).json.swap.custody === "none");
});
await step("route", async () => {
  const q = (await get(api + "/v1/route/quote?asset=SOL&amount=0.05")).json;
  ok("a quote from Solana", q.nu8 && q.nu8.enough && BigInt(q.nu8.landsInBonsaiAtLeastZat) > 100000n, "0.05 SOL lands as " + Number(q.nu8.landsInBonsaiAtLeastZat) / 1e8 + " ZEC");
  ok("an unknown asset is refused", (await get(api + "/v1/route/quote?asset=DOGE&amount=1")).status === 400);
  ok("a quote is the bridge's own signed answer, with no empty deposit field", q.live === true && q.opened === false && !("depositAddress" in q) && /^ed25519:/.test(q.bridge.signature || ""), q.bridge.quotedAt);
  ok("opening a route with no address is refused", (await post(api + "/v1/route/open", { asset: "SOL", amount: "0.05" })).status === 400);
  // opens a real route for a transfer by hand: the bridge gives a deposit address, and nothing is sent to it here
  const o = (await post(api + "/v1/route/open", { asset: "SOL", amount: "0.05", payer: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", transit: "t1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs", manual: true })).json;
  ok("a route opens with a real deposit address", o.opened === true && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(o.depositAddress || "") && o.send.to === o.depositAddress, o.depositAddress);
  const st = (await get(api + "/v1/route/status?deposit=" + o.depositAddress)).json;
  ok("the bridge knows that route and waits for the deposit", st.status === "PENDING_DEPOSIT", st.status);
  // the same route to the shielded pool: priced, then opened for real to an address built from an official test vector
  const sq = (await get(api + "/v1/route/quote?asset=SOL&amount=0.05&to=shielded")).json;
  ok("a shielded quote is signed by the bridge too", sq.destination === "shielded" && /^ed25519:/.test(sq.bridge.signature) && BigInt(sq.landing.landsAtLeastZat) > 0n, sq.landing.landsAtLeastZat + " zat");
  const vector = "u18a5uxx3zvkr4xv8ncx562gppvr2z4ymxw8hu5qv7dxnmuwnh729756fwaxh7ay0zstlc6t0v3t92ya3n63jp4tktngnlk5gnfutgk5q6";
  const so = (await post(api + "/v1/route/open", { asset: "SOL", amount: "0.05", payer: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", shielded: vector, manual: true })).json;
  ok("a route opens to a shielded address", so.opened === true && so.destination === "shielded" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(so.depositAddress || ""), so.depositAddress);
  ok("the bridge waits for that deposit", (await get(api + "/v1/route/status?deposit=" + so.depositAddress)).json.status === "PENDING_DEPOSIT");
  const mixed = "u1pg2aaph7jp8rpf6yhsza25722sg5fcn3vaca6ze27hqjw7jvvhhuxkpcg0ge9xh6drsgdkda8qjq5chpehkcpxf87rnjryjqwymdheptpvnljqqrjqzjwkc2ma6hcq666kgwfytxwac8eyex6ndgr6ezte66706e3vaqrd25dzvzkc69kw0jgywtd0cmq52q5lkw6uh7hyvzjse8ksx";
  ok("a shielded route refuses an address that could land in the open", (await post(api + "/v1/route/open", { asset: "SOL", amount: "0.05", payer: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", shielded: mixed, manual: true })).status === 400);
});
await step("launchpad", async () => {
  const page = await get(site + "/pad");
  ok("the launchpad page answers", page.status === 200 && page.text.includes("The launchpad where fees become ZEC behind Bonsai."));
  ok("its script is served", (await get(site + "/pad.js")).status === 200);
  const p = (await get(api + "/v1/pad")).json;
  ok("/v1/pad says what the launchpad is", p && ["open", "setup", "closed"].includes(p.mode) && p.rules.fees.toVault === 0.8, p && p.mode);
  ok("health tells the launchpad's custody apart", health.launchpad && health.launchpad.mode === p.mode && /holds the key/.test(health.launchpad.custody));
  const list = (await get(api + "/v1/pad/coins")).json;
  ok("the coins list answers", Array.isArray(list.coins), list.coins.length + " listed");
  ok("the scheduler's route refuses a stranger", (await get(api + "/v1/pad/tick")).status === 401);
  ok("an unknown coin is 404", (await get(api + "/v1/pad/coin?id=zzzzzzzzzzzz")).status === 404);
  if (p.mode !== "open") { ok("a launch is refused while it is not open", (await post(api + "/v1/pad/coins", { name: "Check", symbol: "CHK" })).status === 503, p.why); return; }
  const q = (await get(api + "/v1/pad/quote?percent=1")).json;
  ok("a first buy is priced on mainnet", Number(q.requiredSol) > 0.03 && q.coins > 9_000_000, q.requiredSol + " SOL for 1%");
  ok("a launch with no image is refused", (await post(api + "/v1/pad/coins", { name: "Check", symbol: "CHK", devSolAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" })).status === 400);
  // a launch paid in native Bitcoin: priced for real at the route, nothing opened
  const qb = (await get(api + "/v1/pad/quote?sol=0&payWith=btc")).json;
  ok("a launch is priced in native BTC", qb.bitcoin && Number(qb.bitcoin.sats) > 500 && Number(qb.requiredSol) >= qb.bitcoin.floorSol && qb.bitcoin.firstBuyRaised === true, qb.bitcoin && qb.bitcoin.btc + " BTC for " + qb.requiredSol + " SOL, floor " + qb.bitcoin.floorSol);
  ok("the rules list Bitcoin among the ways to pay", p.rules.launch && p.rules.launch.payWith.includes("btc"));
  const noBtc = await post(api + "/v1/pad/coins", { name: "Check", symbol: "CHK", devSolAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", payWith: "btc", refundBtcAddress: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdx" });
  ok("a BTC launch with a mistyped Bitcoin address is refused", noBtc.status === 400 && noBtc.json.error === "bad-address");
  ok("a launch from a wallet with no address is refused", (await post(api + "/v1/pad/launch/build", { id: "zzzzzzzzzzzz" })).status === 404);
  const tok = (await get(api + "/v1/pad/coin?id=nu8")).json;
  ok("the $NU8 vault is a Bonsai address read on Zcash", tok.vault && /^tu1/.test(tok.vault.address) && tok.vault.heldZat !== undefined, tok.vault && tok.vault.address.slice(0, 14));
});
await step("api page", async () => {
  const p = await get(site + "/docs");
  ok("the API page answers", p.status === 200 && p.text.includes("One API for Zcash NU8") && !p.text.includes("%%"));
  const js = await get(site + "/docs.js");
  ok("its console script is there", js.status === 200 && js.text.includes("/v1/pad/vault?id=nu8"));
  // every route the page documents exists on the API
  const listed = [...js.text.matchAll(/\["(GET|POST)", "(\/[a-z0-9/.]+)", "/g)].map((m) => m[1] + " " + m[2]);
  const real = new Set((await get(api + "/")).json.routes);
  const missing = listed.filter((r) => !real.has(r));
  ok("every documented route exists", listed.length > 25 && !missing.length, listed.length + " routes" + (missing.length ? ", missing " + missing.join(", ") : ""));
});
await step("agents", async () => {
  const rpc = async (method, params, id = 1) => (await post(api + "/mcp", { jsonrpc: "2.0", id, method, params }));
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check-live", version: "1" } });
  ok("the MCP endpoint answers initialize", init.status === 200 && init.json.result.protocolVersion === "2025-06-18" && init.json.result.serverInfo.name === "nu8-protocol");
  const tools = (await rpc("tools/list")).json.result.tools;
  ok("it lists its tools", tools.length === 19 && tools.filter((t) => t.annotations.readOnlyHint).length === 12, tools.length + " tools");
  const inBtc = (await rpc("tools/call", { name: "quote_launch", arguments: { payWith: "btc" } })).json.result;
  ok("a tool prices a launch in native BTC", inBtc.isError === false && Number(inBtc.structuredContent.bitcoin.sats) > 1000, inBtc.structuredContent.bitcoin && inBtc.structuredContent.bitcoin.btc + " BTC");
  const inZec = (await rpc("tools/call", { name: "quote_launch", arguments: { payWith: "zec" } })).json.result;
  ok("a tool prices a launch in native ZEC", inZec.isError === false && Number(inZec.structuredContent.zcash.zat) > 1000, inZec.structuredContent.zcash && inZec.structuredContent.zcash.zec + " ZEC");
  const noRefund = (await rpc("tools/call", { name: "launch_with_deposit", arguments: { name: "Check", symbol: "CHK", image: "data:image/png;base64,AAAA", payWith: "btc", receiver: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", refundBitcoinAddress: "bc1qnotanaddress" } })).json.result;
  ok("a deposit launch with a mistyped Bitcoin address opens nothing", noRefund.isError === true && noRefund.structuredContent.error === "bad-address");
  const noRoute = (await rpc("tools/call", { name: "prepare_route", arguments: { asset: "SOL", amount: "0.05", payer: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", shielded: "u1notanaddress" } })).json.result;
  ok("a route to a mistyped shielded address opens nothing", noRoute.isError === true && noRoute.structuredContent.error === "bad-address");
  ok("health says the same", health.agents && health.agents.mcp === api + "/mcp" && health.agents.tools === tools.length && health.agents.signsForYou === false);
  const v = (await rpc("tools/call", { name: "verify_transaction", arguments: { txid: SAMPLE } })).json.result;
  ok("a tool verifies the mainnet sample", v.isError === false && v.structuredContent.signatures.allValid === true && v.structuredContent.bonsai.inputs === 5);
  const coins = (await rpc("tools/call", { name: "list_coins", arguments: {} })).json.result;
  ok("a tool reads the launchpad's coins", coins.isError === false && Array.isArray(coins.structuredContent.coins), coins.structuredContent.coins.length + " listed");
  const refused = (await rpc("tools/call", { name: "prepare_trade", arguments: { mint: "x", owner: "y", side: "buy", amount: "1" } })).json.result;
  ok("a tool refuses a bad address without building anything", refused.isError === true && refused.structuredContent.error === "bad-address");
  ok("an unknown tool is a JSON-RPC error", (await rpc("tools/call", { name: "no_such_tool" })).json.error.code === -32602);
  const g = await get(api + "/mcp");
  ok("GET on the endpoint is 405 and says how to use it", g.status === 405 && /POST/.test(g.json.message));
});
await step("rpc", async () => {
  const call = async (method, params, q = "") => (await post(api + "/rpc" + q, { jsonrpc: "2.0", id: 7, method, params }));
  const count = await call("getblockcount", []);
  ok("the RPC answers getblockcount", count.status === 200 && count.json.id === 7 && count.json.result > 3_685_000, "height " + count.json.result);
  const act = (await call("getblock", [3685000])).json.result;
  ok("getblock reads the block where NU8 activated", act && act.height === 3685000 && /^[0-9a-f]{64}$/.test(act.hash) && act.tx.length > 0, act && act.tx.length + " transactions");
  const raw = (await call("getrawtransaction", [SAMPLE])).json.result;
  ok("getrawtransaction returns the mainnet sample's bytes", typeof raw === "string" && raw.startsWith("07000080"), raw && raw.length / 2 + " bytes");
  const v = (await call("nu8_verifytransaction", [SAMPLE])).json.result;
  ok("nu8_verifytransaction checks its five Bonsai signatures", v && v.signatures.allValid === true && v.bonsai.inputs === 5);
  const batch = (await post(api + "/rpc", [{ jsonrpc: "2.0", id: 1, method: "getbestblockhash" }, { jsonrpc: "2.0", id: 2, method: "nu8_estimatefee", params: [{ legacyInputs: 1, bonsaiOutputs: 1 }] }])).json;
  ok("a batch gets one answer per call", Array.isArray(batch) && batch.length === 2 && /^[0-9a-f]{64}$/.test(batch[0].result) && batch[1].result.feeZat === "2000");
  ok("testnet answers on the same address", (await call("getblockcount", [], "?network=testnet")).json.result > 4_726_000);
  ok("the relay refuses bytes that are not a NU8 transaction", (await call("sendrawtransaction", ["00".repeat(80)])).json.error.code === -22);
  ok("an unknown method is a JSON-RPC error", (await call("stop")).json.error.code === -32601);
  const about = (await get(api + "/v1/rpc")).json;
  ok("health and /v1/rpc say the same", about.endpoint === api + "/rpc" && health.rpc && health.rpc.endpoint === about.endpoint && health.rpc.methods === about.methods.length && health.rpc.runsItsOwnNode === false, about.methods.length + " methods");
});
await step("relay", async () => {
  ok("the relay refuses bytes that are not a transaction", (await post(api + "/v1/broadcast", { hex: "00".repeat(80) })).status === 400);
  // a real transaction with one bit of a signature flipped must never be relayed
  const raw = unhex(sample.raw); raw[raw.length - 300] ^= 1;
  const r = await post(api + "/v1/broadcast", { hex: Buffer.from(raw).toString("hex") });
  ok("the relay refuses a transaction whose signature does not verify", r.status === 409 && r.json.error === "does-not-verify");
});
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
