// NU8 Protocol · the API page. The console sends real requests to the same API this site runs on.
const LINKS = window.NU8_LINKS || { x: "", github: "", ca: "" };
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const API = local ? "http://localhost:8807" : location.origin + "/api";
const SAMPLE = "0e98e9025f72ea3e5503837a4b811ddcb5baa0f7a17b44a642739895300791a8";   // a mainnet transaction with five Bonsai signatures
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (s, n = 6) => (s && s.length > n * 2 + 2 ? s.slice(0, n) + "…" + s.slice(-n) : s || "");
const say = (box, html, fresh) => { if (fresh) box.innerHTML = ""; const d = document.createElement("div"); d.innerHTML = html; box.appendChild(d); return d; };
const copies = (b, text, label) => { b.textContent = label || text; b.onclick = () => navigator.clipboard.writeText(text).then(() => { b.textContent = "copied"; setTimeout(() => { b.textContent = label || text; }, 1200); }); };

// ---- the routes, by what they are for ----------------------------------------------------------
const GROUPS = [
  ["Zcash NU8", "Read the chain, verify transactions, relay signed ones. The engine holds no key here.", [
    ["GET", "/v1/health", "What runs and what does not, read live. Start here."],
    ["GET", "/v1/network", "Chain tip, NU8 status, ZEC moved into Bonsai. network=testnet for testnet."],
    ["GET", "/v1/tx", "Decode a transaction, recompute its id, verify each signature. txid, network, raw=1 for the bytes."],
    ["POST", "/v1/tx/decode", "The same from raw bytes. hex, network."],
    ["GET", "/v1/address", "Read any Zcash address, tu1 and zu1 included. address."],
    ["GET", "/v1/coins", "Unspent coins of a transparent or Bonsai address, ready to spend. address."],
    ["GET", "/v1/fee", "The ZIP 317 fee of a transaction shape. legacyInputs, bonsaiInputs, legacyOutputs, bonsaiOutputs."],
    ["POST", "/v1/broadcast", "Relay a signed version 7 transaction. Refused unless every signature verifies. hex, network."],
    ["GET", "/v1/proof", "Transactions this engine wrote that a Zcash network accepted."],
    ["GET", "/v1/spec", "The NU8 and Bonsai numbers the engine implements."],
  ]],
  ["From Solana to Zcash", "Quantum Swap: price and open the swap that turns SOL, USDC or ZEC on Solana into native ZEC.", [
    ["GET", "/v1/swap/quote", "A swap's numbers: estimate, minimum received, rate, fees, what the destination protects. from, amount, to=bonsai, shielded or transparent."],
    ["GET", "/v1/swap/balance", "What a Solana wallet can spend in a swap: SOL, USDC, ZEC on Solana. address."],
    ["GET", "/v1/route/quote", "What would land, behind Bonsai or shielded. asset, amount, to=shielded."],
    ["POST", "/v1/route/open", "Open the route: its deposit address and an unsigned Solana deposit. asset, amount, payer, transit or shielded, manual."],
    ["POST", "/v1/route/sent", "Tell the route its deposit left. depositAddress, signature."],
    ["GET", "/v1/route/status", "Where a route is. deposit."],
    ["POST", "/v1/solana/send", "Relay a Solana transaction its wallet already signed, unchanged. transaction."],
  ]],
  ["Launchpad", "Coins on Raydium LaunchLab whose trading fees are routed to a ZEC vault on Zcash. This part is custody.", [
    ["GET", "/v1/pad", "Open or not, the fee of each trade, the split, the burn rule."],
    ["GET", "/v1/pad/stats", "Totals: coins, vaults, ZEC in vaults."],
    ["GET", "/v1/pad/coins", "Coins launched here. sort=new or mcap."],
    ["GET", "/v1/pad/coin", "One coin: status, market, wallet, vault, fees claimed, burns. id."],
    ["GET", "/v1/pad/vault", "A coin's vault read on Zcash, output by output. id."],
    ["GET", "/v1/pad/quote", "Price a first buy and what a launch needs. percent or sol."],
    ["POST", "/v1/pad/coins", "Create a coin. payWith wallet returns one transaction to sign; sol, zec or btc return a deposit address."],
    ["POST", "/v1/pad/launch/build", "A fresh launch transaction for a coin its launcher signs. id, payer."],
    ["POST", "/v1/pad/launch/sent", "Say the launch left. id, signature."],
    ["POST", "/v1/pad/trade/build", "An unsigned buy or sell on a coin's curve, checked on mainnet. mint, owner, side, amount, slippageBps."],
    ["POST", "/v1/pad/burn/build", "An unsigned burn carrying the Zcash payout address. id, owner, amount, payoutTo."],
    ["POST", "/v1/pad/burn/submit", "The burn's signature; the payout follows on Zcash. signature."],
    ["GET", "/v1/pad/burn", "Where a burn and its payout are. signature."],
  ]],
  ["RPC", "The same chain through JSON-RPC: a Zcash node's method names, and this engine's NU8 methods.", [
    ["POST", "/rpc", "JSON-RPC 2.0, one message or a batch of ten. getblock, getrawtransaction, sendrawtransaction, nu8_verifytransaction and more. network=testnet."],
    ["GET", "/v1/rpc", "That endpoint and each of its methods, described in plain JSON."],
  ]],
  ["Agents and machines", "The same engine for an AI agent, and the list of routes for a program.", [
    ["POST", "/mcp", "Model Context Protocol: one JSON-RPC message per call, nineteen tools, none signs for the agent. A launch can be paid in native BTC, native ZEC or SOL."],
    ["GET", "/v1/mcp", "That endpoint and its tools, described in plain JSON."],
    ["GET", "/v1/openapi.json", "Every route, machine-readable."],
  ]],
];

// ---- what the console can send -------------------------------------------------------------------
const TRY = [
  ["What runs right now", "GET", "/v1/health"],
  ["Zcash tip and Bonsai flows", "GET", "/v1/network"],
  ["Verify a mainnet transaction with five Bonsai signatures", "GET", "/v1/tx?txid=" + SAMPLE],
  ["Quantum Swap: 1 SOL into native ZEC behind Bonsai", "GET", "/v1/swap/quote?from=SOL&amount=1"],
  ["Price 0.05 SOL into Bonsai", "GET", "/v1/route/quote?asset=SOL&amount=0.05"],
  ["Price 0.05 SOL into the shielded pool", "GET", "/v1/route/quote?asset=SOL&amount=0.05&to=shielded"],
  ["The fee of one move into Bonsai", "GET", "/v1/fee?legacyInputs=1&bonsaiOutputs=1"],
  ["The launchpad: open or not, fees, rules", "GET", "/v1/pad"],
  ["Coins launched on the launchpad", "GET", "/v1/pad/coins"],
  ["The $NU8 vault on Zcash", "GET", "/v1/pad/vault?id=nu8"],
  ["Price a launch with a 1% first buy", "GET", "/v1/pad/quote?percent=1"],
  ["Transactions this engine wrote", "GET", "/v1/proof"],
  ["An agent asks for its tools (MCP)", "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }],
  ["RPC: the Zcash block height", "POST", "/rpc", { jsonrpc: "2.0", id: 1, method: "getblockcount", params: [] }],
  ["RPC: the block where NU8 activated", "POST", "/rpc", { jsonrpc: "2.0", id: 1, method: "getblock", params: [3685000] }],
  ["RPC: verify five Bonsai signatures", "POST", "/rpc", { jsonrpc: "2.0", id: 1, method: "nu8_verifytransaction", params: [SAMPLE] }],
  ["RPC: a batch of three calls", "POST", "/rpc", [{ jsonrpc: "2.0", id: 1, method: "getblockcount" }, { jsonrpc: "2.0", id: 2, method: "getbestblockhash" }, { jsonrpc: "2.0", id: 3, method: "nu8_estimatefee", params: [{ legacyInputs: 1, bonsaiOutputs: 1 }] }]],
  ["A refusal: a transaction id that is not one", "GET", "/v1/tx?txid=not-a-transaction"],
];

function curlOf([, method, path, body]) {
  return method === "GET" ? 'curl "' + API + path + '"' : "curl -X POST \"" + API + path + "\" \\\n  -H \"content-type: application/json\" \\\n  -d '" + JSON.stringify(body) + "'";
}

async function send(e) {
  e.preventDefault();
  const t = TRY[Number($("t-pick").value)], log = $("t-log"), b = $("t-run"), pill = $("t-pill");
  b.disabled = true; pill.textContent = "sending…"; pill.className = "pill";
  log.innerHTML = "";
  const cmd = document.createElement("pre"); cmd.className = "cmd"; cmd.textContent = curlOf(t); log.appendChild(cmd);
  try {
    const t0 = performance.now();
    const r = await fetch(API + t[2], t[1] === "GET" ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(t[3]) });
    const text = await r.text(), ms = Math.round(performance.now() - t0);
    let shown = text; try { shown = JSON.stringify(JSON.parse(text), null, 1); } catch { /* shown as it came */ }
    say(log, '<span class="' + (r.ok ? "ok" : "bad") + '">' + r.status + "</span> in " + ms + " ms · " + (text.length > 2048 ? (text.length / 1024).toFixed(1) + " kB" : text.length + " bytes") + " of JSON" + (r.ok ? "" : " · a refusal, as documented below"));
    const pre = document.createElement("pre"); pre.textContent = shown.length > 6000 ? shown.slice(0, 6000) + "\n… (" + (shown.length - 6000) + " more characters)" : shown; log.appendChild(pre);
    pill.textContent = r.status + " · " + ms + " ms"; pill.className = "pill " + (r.ok ? "live" : "sim");
  } catch { say(log, '<span class="bad">The API did not answer.</span>'); pill.textContent = "no answer"; pill.className = "pill sim"; }
  finally { b.disabled = false; }
}

function paint() {
  const count = GROUPS.reduce((n, g) => n + g[2].length, 0);
  copies($("a-base"), API);
  $("a-count").textContent = count + " documented here";
  $("a-open").href = API + "/v1/openapi.json"; $("f-health").href = API + "/v1/health";
  $("groups").innerHTML = GROUPS.map(([name, what, rows]) => '<div class="grp"><div class="gh"><h3>' + esc(name) + "</h3><p>" + esc(what) + '</p></div><div class="routes one">' + rows.map((r) => "<div><i>" + r[0] + "</i><b>" + esc(r[1]) + "</b><span>" + esc(r[2]) + "</span></div>").join("") + "</div></div>").join("");
  $("t-pick").innerHTML = TRY.map((t, i) => '<option value="' + i + '">' + esc(t[0]) + "</option>").join("");
  $("tf").onsubmit = send;
  $("c-verify").textContent = 'const r = await fetch(\n  "' + API + '/v1/tx?txid=" + txid);\nconst tx = await r.json();\n\ntx.nu8                       // true: a version 7 transaction\ntx.recomputed.txidMatches    // the id, recomputed from the bytes\ntx.signatures.allValid       // every ECDSA and Bonsai signature\ntx.bonsai                    // { inputs, outputs, flow }';
  $("c-launch").textContent = 'const r = await fetch("' + API + '/v1/pad/coins", {\n  method: "POST",\n  headers: { "content-type": "application/json" },\n  body: JSON.stringify({\n    name: "Nightjar", symbol: "NJAR",\n    image: "data:image/png;base64,…",\n    payWith: "wallet",\n    payer: wallet, devSolAddress: wallet,\n    devZecAddress: "t1… or tu1…"   // 20% of the fees, in ZEC\n  })\n});\nconst { coinId, mint, vault, launch } = await r.json();\n// launch.transaction: sign it with the wallet, send it.\n// The coin\'s fees then go to `vault`, a tu1 address on Zcash.';
  $("c-error").textContent = 'HTTP 400\n{\n  "error": "bad-txid",\n  "message": "Give a transaction id: 64 hexadecimal characters."\n}\n\n400 bad input · 404 not found · 409 would fail on chain\n413 body over 800,000 bytes · 429 slow-down · 503 not open';
  const L = [["reads (every GET)", "90"], ["route quotes", "20"], ["swap quotes", "30"], ["routes opened", "5"], ["Zcash transactions relayed", "6"], ["Solana transactions relayed", "6"], ["coins created", "4"], ["trades and launches built", "20"], ["burns built or submitted", "12"], ["MCP messages", "60"], ["RPC calls", "120"]];
  $("limits").innerHTML = L.map(([k, v]) => '<div class="kv"><span>' + esc(k) + "</span><b>" + v + " per minute</b></div>").join("");
  $("notthere").innerHTML = ["No stream and no webhook: ask again to see a change.", "No shielded transaction is written by this engine. The shielded route is paid by the bridge.", "No trading through the API once a coin has left its curve.", "No Zcash node of our own behind the RPC: chain reads come from public Zcash sources and are kept a few seconds.", "No signing for you. Every route that moves funds returns a transaction for your own wallet.", "The launchpad is custody: the server holds each coin's wallet and vault. Not audited."].map((t) => "<li>" + esc(t) + "</li>").join("");
  copies($("a-rpc"), API + "/rpc");
  $("c-rpc").textContent = 'curl -X POST "' + API + '/rpc" \\\n  -H "content-type: application/json" \\\n  -d \'{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}\'';
  fetch(API + "/v1/rpc").then((r) => r.json()).then((d) => {
    $("rpcm").innerHTML = d.methods.filter((m) => m.group !== "meta").map((m) => "<div><i>" + esc(m.group) + "</i><b>" + esc(m.name) + (m.params ? ' <span class="pa">' + esc(m.params) + "</span>" : "") + "</b><span>" + esc(m.summary) + "</span></div>").join("");
  }).catch(() => { $("rpcm").textContent = "The method list could not be read just now."; });
  if (LINKS.x) { $("x").href = LINKS.x; $("x").target = "_blank"; $("x").rel = "noopener"; }
  if (LINKS.github) { $("gh").href = LINKS.github; $("gh").target = "_blank"; $("gh").rel = "noopener"; }
  if (LINKS.ca) { const b = $("ca"); b.hidden = false; b.querySelector("span").textContent = short(LINKS.ca, 4); b.onclick = () => navigator.clipboard.writeText(LINKS.ca).then(() => { b.querySelector("span").textContent = "copied"; setTimeout(() => { b.querySelector("span").textContent = short(LINKS.ca, 4); }, 1200); }); }
  fetch(API + "/v1/health").then((r) => r.json()).then((h) => { $("a-state").innerHTML = h.ok ? '<span class="ok">live</span> · Zcash block ' + Number(h.zcash.height).toLocaleString("en") : "Zcash not readable just now"; })
    .catch(() => { $("a-state").textContent = "not reachable"; });
}
paint();
