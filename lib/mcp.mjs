// The agents' door: this API offered as Model Context Protocol tools, over plain HTTP.
// Stateless: one POST carries one JSON-RPC message and gets one JSON answer. No session, no stream, no key.
// Every tool calls a route of this same API, so an agent reads exactly what a browser reads.
// A tool never signs with anyone's wallet: the ones that prepare a move return a transaction for the agent's own wallet.

export const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SERVER_VERSION = "1.0.0";

const text = (description, more = {}) => ({ type: "string", description, ...more });
const NETWORK = text("mainnet (default) or testnet", { enum: ["mainnet", "testnet"] });
const SOLANA = "a Solana address";
const COIN = text("The coin's id on this launchpad (from list_coins), or its mint address. The id of $NU8 is nu8.");

// name, title, what it does, its arguments, the required ones, read-only or not, and the route it calls.
const TOOLS = [
  ["protocol_status", "What runs and what does not",
    "Start here. Says what NU8 Protocol is, whether Zcash NU8 is active, whether the Solana route answers, whether the launchpad is open, and what is not live. Read-only.",
    {}, [], true, () => ["GET", "/v1/health"]],
  ["zcash_network", "Zcash chain tip and Bonsai flows",
    "The Zcash chain tip, the NU8 activation height, how much ZEC moved into Bonsai (post-quantum) outputs, and the latest such moves. Read-only.",
    { network: NETWORK }, [], true, (a) => ["GET", "/v1/network", { network: a.network }]],
  ["verify_transaction", "Verify a Zcash NU8 transaction",
    "Fetches a Zcash transaction by id, decodes it (version 7 included), recomputes its id and auth digest from the bytes, and verifies every transparent signature, ECDSA or Bonsai. Read-only.",
    { txid: text("The transaction id: 64 hexadecimal characters"), network: NETWORK }, ["txid"], true, (a) => ["GET", "/v1/tx", { txid: a.txid, network: a.network }]],
  ["read_address", "Read a Zcash address",
    "Reads any Zcash address, the NU8 forms tu1 (Bonsai) and zu1 included: its kind, its receivers, its unspent coins when it is transparent or Bonsai, and whether this engine or the Solana route can pay it. Read-only.",
    { address: text("A Zcash address: t1…, u1…, tu1… or zu1…") }, ["address"], true, (a) => ["GET", "/v1/address", { address: a.address }]],
  ["quote_route", "Price a move from Solana to Zcash",
    "The live price of the route from Solana to native ZEC for an amount: what would land behind a Bonsai signature, or in the shielded pool. Opens nothing. Read-only.",
    { asset: text("What is paid on Solana", { enum: ["SOL", "USDC", "ZEC"] }), amount: text("How much, in that asset, as a decimal number (0.05)"), to: text("bonsai (default): a post-quantum transparent output. shielded: the Orchard pool, private, not post-quantum.", { enum: ["bonsai", "shielded"] }) },
    ["asset", "amount"], true, (a) => ["GET", "/v1/route/quote", { asset: a.asset, amount: a.amount, to: a.to === "shielded" ? "shielded" : undefined }]],
  ["launchpad_status", "The launchpad: open or not, fees, rules",
    "Whether the launchpad is open, its platform on Raydium LaunchLab, the fee of each trade, how a coin's fees are split between its ZEC vault and its launcher, and the burn rule. The launchpad is custody: this server holds the key of each coin's wallet and vault. Not audited. Read-only.",
    {}, [], true, () => ["GET", "/v1/pad"]],
  ["list_coins", "Coins launched here",
    "Every coin launched on this launchpad, with its market cap, its progress on the curve and what its vault holds on Zcash. Read-only.",
    { sort: text("new (default) or mcap", { enum: ["new", "mcap"] }) }, [], true, (a) => ["GET", "/v1/pad/coins", { sort: a.sort }]],
  ["get_coin", "One coin",
    "One coin: its status, its market, its wallet on Solana, its vault on Zcash, the fees claimed so far and its burns. Read-only.",
    { coin: COIN }, ["coin"], true, (a) => ["GET", "/v1/pad/coin", { id: a.coin }]],
  ["get_vault", "A coin's vault on Zcash",
    "A coin's vault read on Zcash, output by output: a Bonsai (tu1) address whose balance anyone can check. Read-only.",
    { coin: COIN }, ["coin"], true, (a) => ["GET", "/v1/pad/vault", { id: a.coin }]],
  ["quote_launch", "Price a launch",
    "Prices a first buy on the curve (how many coins for how much SOL) and the most a launch can need. The exact cost for a given wallet comes back from prepare_launch, checked on mainnet. Read-only.",
    { firstBuySol: text("The first buy in SOL, as a decimal number. 0 or absent: no first buy."), payWith: text("btc: also price the launch as a deposit of native Bitcoin, with the floor of that route. Absent: SOL.") }, [], true, (a) => ["GET", "/v1/pad/quote", a.payWith ? { sol: a.firstBuySol || "0", payWith: String(a.payWith).toLowerCase() } : { sol: a.firstBuySol || "0" }]],
  ["burn_status", "Where a burn and its payout are",
    "For a burn already submitted: its share of the vault and the Zcash transaction that paid it, once there is one. Read-only.",
    { signature: text("The Solana signature of the burn") }, ["signature"], true, (a) => ["GET", "/v1/pad/burn", { signature: a.signature }]],

  ["prepare_launch", "Prepare a coin launch",
    "Registers a new coin and returns its launch on Raydium LaunchLab as one Solana transaction, already signed by the coin's mint and checked on mainnet against the payer's balance. The payer's wallet signs it once: no deposit. The server makes a wallet and a Zcash vault for the coin and keeps their keys (custody). Nothing reaches Solana until the payer signs and sends. The transaction expires in about a minute: refresh_launch gives a new one.",
    { name: text("The coin's name, 2 to 32 characters"), symbol: text("Its ticker, 2 to 10 letters or digits"), image: text("Its picture as a data URL (data:image/png;base64,…), under 400 kB"),
      payer: text("The wallet that signs and pays the launch, and receives the first buy: " + SOLANA), description: text("Up to 400 characters"), website: text("An https link"), twitter: text("An https link"),
      firstBuySol: text("A first buy in SOL, made in the same transaction. Absent: none."), zcashAddress: text("The launcher's Zcash address (t1 or tu1), paid 20% of the coin's fees in ZEC. Absent: everything goes to the vault.") },
    ["name", "symbol", "image", "payer"], false,
    (a) => ["POST", "/v1/pad/coins", { name: a.name, symbol: a.symbol, image: a.image, description: a.description, website: a.website, twitter: a.twitter, devBuySol: a.firstBuySol || "0", devSolAddress: a.payer, devZecAddress: a.zcashAddress, payWith: "wallet", payer: a.payer }]],
  ["refresh_launch", "A fresh launch transaction",
    "A new launch transaction for a coin made with prepare_launch and not sent yet, checked on mainnet again.",
    { coin: text("The coinId that prepare_launch returned"), payer: text("The paying wallet, if it changed: " + SOLANA) }, ["coin"], false, (a) => ["POST", "/v1/pad/launch/build", { id: a.coin, payer: a.payer }]],
  ["prepare_trade", "Prepare a buy or a sell",
    "An unsigned buy or sell on a coin's LaunchLab curve, with its quote, checked on mainnet against the owner's balance. The owner's wallet signs it.",
    { mint: text("The coin's mint: " + SOLANA), owner: text("The trading wallet: " + SOLANA), side: text("buy or sell", { enum: ["buy", "sell"] }),
      amount: text("A whole number: lamports of SOL to spend for a buy (1 SOL = 1000000000), base units of the coin to sell for a sell (1 coin = 1000000)"), slippageBps: { type: "integer", description: "Accepted slippage in hundredths of a percent, 10 to 2000. Default 300.", minimum: 10, maximum: 2000 } },
    ["mint", "owner", "side", "amount"], false, (a) => ["POST", "/v1/pad/trade/build", { mint: a.mint, owner: a.owner, side: a.side, amount: a.amount, slippageBps: a.slippageBps }]],
  ["prepare_burn", "Prepare a burn for ZEC",
    "An unsigned burn of a coin, with the Zcash payout address in its memo and the share of the vault it would be paid today (vault x burned / circulating). The owner's wallet signs it. Refused when the share is under the smallest payout.",
    { coin: COIN, owner: text("The wallet that holds the coins: " + SOLANA), amount: text("How much to burn, in the coin's base units, as a whole number (1 coin = 1000000)"), payoutTo: text("The Zcash address to pay: t1 or tu1 (payouts are transparent, not shielded)") },
    ["coin", "owner", "amount", "payoutTo"], false, (a) => ["POST", "/v1/pad/burn/build", { id: a.coin, owner: a.owner, amount: a.amount, payoutTo: a.payoutTo }]],
  ["send_signed_transaction", "Send a signed Solana transaction",
    "Relays to Solana a transaction that its wallet has already signed, unchanged. This acts for real and cannot be undone. Say what it was for, so the launchpad follows up: launch (with the coinId) marks the coin as sent, burn registers the burn for its ZEC payout.",
    { transaction: text("The fully signed transaction, in base64"), purpose: text("launch, trade or burn", { enum: ["launch", "trade", "burn"] }), coin: text("For a launch: the coinId that prepare_launch returned") },
    ["transaction"], false, null],
];

export const toolList = () => TOOLS.map(([name, title, description, properties, required, readOnly]) => ({
  name, title, description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { title, readOnlyHint: readOnly, destructiveHint: name === "send_signed_transaction", idempotentHint: readOnly, openWorldHint: true },
}));

const clean = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== ""));

// `call(method, path, input, request)` runs one of the API's own routes and returns { status, data }.
export function createMcp({ call, product, title, site, publicUrl }) {
  const instructions = product + ": " + title + " These tools read Zcash and Solana, verify NU8 transactions, and work the launchpad, where each coin's trading fees become ZEC in a Bonsai vault. "
    + "Call protocol_status first. Reading needs nothing. A tool named prepare_… returns a Solana transaction for your own wallet to sign; send_signed_transaction then relays it, for real. "
    + "The launchpad is custody (the server holds each coin's wallet and vault) and nothing here is audited. Bonsai makes a spending signature post-quantum; it does not make a coin private."
    + (site ? " Site: " + site : "");

  async function run(name, args, req) {
    const tool = TOOLS.find((t) => t[0] === name);
    if (!tool) return null;
    const known = tool[3], a = {};
    for (const [k, v] of Object.entries(args || {})) {
      if (!(k in known)) return fail("bad-argument", "This tool has no argument named " + k + ".");
      if (v === undefined || v === null) continue;
      if (typeof v === "object") return fail("bad-argument", k + " must be a plain value.");
      a[k] = known[k].type === "integer" ? v : String(v);
    }
    for (const k of tool[4]) if (a[k] === undefined || a[k] === "") return fail("missing-argument", "This tool needs " + k + ".");
    if (name === "send_signed_transaction") return send(a, req);
    const [method, path, input] = tool[6](a);
    const out = await call(method, path, method === "GET" ? { query: clean(input) } : { body: clean(input) }, req);
    return answer(out.status < 400, out.data);
  }

  // Relays the signed transaction, then tells the launchpad what it was, so a launch or a burn is followed up.
  async function send(a, req) {
    const sent = await call("POST", "/v1/solana/send", { body: { transaction: a.transaction } }, req);
    if (sent.status >= 400) return answer(false, sent.data);
    const out = { ...sent.data };
    if (a.purpose === "launch" && a.coin) { const f = await call("POST", "/v1/pad/launch/sent", { body: { id: a.coin, signature: sent.data.signature } }, req); out.launch = f.data; }
    else if (a.purpose === "launch") out.note = "Sent. Give the coinId next time, so the launchpad looks for the coin at once; it will find it by itself within a few minutes.";
    if (a.purpose === "burn") { const f = await call("POST", "/v1/pad/burn/submit", { body: { signature: sent.data.signature } }, req); out.burn = f.data; }
    return answer(true, out);
  }

  const answer = (good, data) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data && typeof data === "object" && !Array.isArray(data) ? data : { value: data }, isError: !good });
  const fail = (error, message) => answer(false, { error, message });

  const reply = (id, result) => ({ status: 200, body: { jsonrpc: "2.0", id, result } });
  const refuse = (id, code, message, status = 200) => ({ status, body: { jsonrpc: "2.0", id: id ?? null, error: { code, message } } });

  // One JSON-RPC message in, one answer out. A notification gets 202 and no body.
  async function handle(req) {
    if (req.badBody) return refuse(null, -32700, req.badBody === "too-large" ? "The message is too large." : "Send one JSON-RPC message as a JSON object. Batches are not supported.", 400);
    const m = req.body || {};
    const isCall = Object.prototype.hasOwnProperty.call(m, "id") && (typeof m.id === "string" || typeof m.id === "number");
    if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return refuse(isCall ? m.id : null, -32600, "Not a JSON-RPC 2.0 request.", 400);
    if (!isCall) return { status: 202, body: null };
    const p = m.params && typeof m.params === "object" ? m.params : {};
    switch (m.method) {
      case "initialize":
        return reply(m.id, {
          protocolVersion: PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "nu8-protocol", title: product, version: SERVER_VERSION, ...(site ? { websiteUrl: site } : {}) },
          instructions,
        });
      case "ping": return reply(m.id, {});
      case "tools/list": return reply(m.id, { tools: toolList() });
      case "tools/call": {
        if (typeof p.name !== "string") return refuse(m.id, -32602, "Give the tool's name.");
        if (p.arguments !== undefined && (p.arguments === null || typeof p.arguments !== "object" || Array.isArray(p.arguments))) return refuse(m.id, -32602, "arguments is an object.");
        const out = await run(p.name, p.arguments, req);
        return out ? reply(m.id, out) : refuse(m.id, -32602, "No tool named " + p.name + ". See tools/list.");
      }
      default: return refuse(m.id, -32601, "This server has tools only: initialize, ping, tools/list, tools/call.");
    }
  }

  const about = () => ({
    what: "A Model Context Protocol endpoint. POST one JSON-RPC 2.0 message here; no key, no account.",
    endpoint: (publicUrl || "") + "/mcp", transport: "streamable HTTP, stateless, JSON answers", protocolVersions: PROTOCOLS,
    tools: toolList().map((t) => ({ name: t.name, readOnly: t.annotations.readOnlyHint, does: t.title })),
    add: "claude mcp add --transport http nu8 " + (publicUrl || "") + "/mcp",
  });
  return { handle, about, tools: toolList };
}
