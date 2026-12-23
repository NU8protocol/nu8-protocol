// Routes. One function, `handle(request)`, used by the local server and by the hosted function alike.
// The engine holds no key and no funds: it reads two chains, checks transactions and relays signed ones.

import { readFileSync } from "node:fs";
import { Connection } from "@solana/web3.js";
import { decode, describe, txid as txidOf, authDigest, V7_HEADER } from "../core/v7.mjs";
import { checkSignatures, checkBalance } from "../core/check.mjs";
import { readAddress, bonsaiAddress, transparentAddress, unifiedAddress } from "../core/address.mjs";
import { p2pkhHashOf, p2shHashOf } from "../core/script.mjs";
import { conventionalFee, BONSAI_INPUT_BYTES } from "../core/build.mjs";
import { PUBLIC_KEY_BYTES, SIGNATURE_BYTES, SIGNING_BUDGET } from "../core/bonsai.mjs";
import { hex, unhex } from "../core/bytes.mjs";
import { tip, chainInfo, block, mempoolIds, addressTotals, rawTransaction, verbose, coinAt, unspent, broadcast, quantumStats, recentBonsai, explorerLink, sources, ChainError, NU8_HEIGHT, NU8_BRANCH } from "./chain.mjs";
import { openSolana } from "./pad-solana.mjs";
import { createPad } from "./pad.mjs";
import { padRoutes } from "./pad-routes.mjs";
import { createMcp } from "./mcp.mjs";
import { createRpc } from "./rpc.mjs";
import { quote as bridgeQuote, open as bridgeOpen, status as bridgeStatus, submitDeposit, ASSETS, MAX_USD, ONECLICK, Stop } from "./bridge.mjs";
import { swapView, destinationOf, balances as walletBalances, DESTINATIONS, QUOTE_SECONDS } from "./swap.mjs";

export const PRODUCT = "NU8 Protocol";
export const TITLE = "The first Zcash NU8 transaction protocol on Solana.";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, accept, mcp-protocol-version, mcp-session-id" };
const json = (status, body, headers = {}) => ({ status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS, ...headers }, body: JSON.stringify(body) });
const net = (q) => {
  const n = q && q.network !== undefined ? String(q.network).toLowerCase() : "mainnet";
  if (n === "mainnet" || n === "main" || n === "") return "mainnet";
  if (n === "testnet" || n === "test") return "testnet";
  throw new Stop("bad-network", "The network is mainnet or testnet.");
};
const TXID = /^[0-9a-f]{64}$/;
const PLACEHOLDER = { payer: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", transit: transparentAddress(new Uint8Array(20), "p2pkh", "mainnet"),
  // an Orchard-only address built from the first official ZIP 316 test vector: used to price a quote, never to receive
  shielded: unifiedAddress("u", [{ type: "orchard", data: "d4714ee761d1ae823b6972152e20957fefa3f6e3129ea4dfb0a9e98703a63dab929589d6dc51c970f935b3" }], "mainnet") };

let proof = null;
try { proof = JSON.parse(readFileSync(new URL("../test/fixtures/testnet-proof.json", import.meta.url), "utf8")); } catch { proof = null; }

// A small per-address budget, so the relays cannot be turned into a hose.
const hits = new Map();
function allow(ip, bucket, perMinute) {
  const key = bucket + ":" + (ip || "?"), now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60_000);
  if (list.length >= perMinute) return false;
  list.push(now); hits.set(key, list);
  if (hits.size > 4000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 60_000) hits.delete(k);
  return true;
}

function addressOfScript(scriptHex, network) {
  const s = unhex(scriptHex), a = p2pkhHashOf(s), b = a ? null : p2shHashOf(s);
  return a ? transparentAddress(a, "p2pkh", network) : b ? transparentAddress(b, "p2sh", network) : null;
}

// The coins a transaction spends, read from the chain, in the shape the verifier wants.
async function spentCoins(tx, network) {
  const t = tx.transparent, read = (i) => coinAt(hex(Uint8Array.from(i.hash).reverse()), i.index, network);
  if (t.inputs.length + t.pqInputs.length > 60) throw new ChainError("too-many-inputs", "This transaction has more inputs than this service reads at once.", 413);
  const [legacy, pq] = await Promise.all([Promise.all(t.inputs.map(read)), Promise.all(t.pqInputs.map(read))]);
  if (legacy.some((c) => c.kind !== "legacy") || pq.some((c) => c.kind !== "pq")) throw new ChainError("wrong-coin", "An input does not spend the kind of output it claims.", 409);
  return {
    coins: { legacy, pq },
    spent: {
      legacy: legacy.map((c) => ({ value: BigInt(c.value), script: unhex(c.script) })),
      pq: pq.map((c) => ({ value: BigInt(c.value), format: c.format, scheme: c.scheme, commitment: unhex(c.commitment) })),
    },
  };
}

// Everything this engine can say about one transaction, computed from its bytes.
async function inspect(rawHex, network, known = {}) {
  let raw;
  try { raw = unhex(rawHex); } catch { throw new Stop("bad-transaction", "Not hexadecimal."); }
  const header = raw.length >= 4 ? (raw[0] | (raw[1] << 8) | (raw[2] << 16) | (raw[3] << 24)) >>> 0 : 0;
  if (header !== V7_HEADER) {
    return { nu8: false, version: header & 0x7fffffff, bytes: raw.length, txid: known.txid || null, note: "This transaction uses an older format (version " + (header & 0x7fffffff) + "). NU8 transactions are version 7." };
  }
  let tx;
  try { tx = decode(raw); } catch (e) { throw new Stop("bad-transaction", "This does not parse as a version 7 transaction: " + e.message + "."); }
  const view = describe(tx);
  for (const o of view.legacyOutputs || []) o.address = addressOfScript(o.script, network);
  for (const o of view.bonsaiOutputs || []) o.address = o.scheme === 1 ? bonsaiAddress(unhex(o.commitment), network) : null;
  const out = { nu8: true, network, bytes: raw.length, ...view };
  const mine = { txid: txidOf(tx), authDigest: authDigest(tx) };
  out.recomputed = {
    txid: mine.txid, txidMatches: mine.txid && known.txid ? mine.txid === known.txid : null,
    authDigest: mine.authDigest, authDigestMatches: mine.authDigest && known.authDigest ? mine.authDigest === known.authDigest : null,
    note: mine.txid ? "Both identifiers are recomputed here from the bytes, then compared with what the node reports." : "This transaction carries a shielded or coinbase bundle: this engine reads its transparent part but does not hash the rest.",
  };
  if (tx.transparent && tx.transparent.inputs.length + tx.transparent.pqInputs.length > 0) {
    const { coins, spent } = await spentCoins(tx, network);
    const checks = checkSignatures(tx, spent), balance = checkBalance(tx, spent);
    (view.legacyInputs || []).forEach((i, k) => { i.valueZat = coins.legacy[k].value; i.address = addressOfScript(coins.legacy[k].script, network); });
    (view.bonsaiInputs || []).forEach((i, k) => { i.valueZat = coins.pq[k].value; i.address = bonsaiAddress(unhex(coins.pq[k].commitment), network); });
    out.legacyInputs = view.legacyInputs; out.bonsaiInputs = view.bonsaiInputs;
    out.signatures = { allValid: checks.allValid, why: checks.why, inputs: checks.inputs };
    // the coins spent, so that anyone can run the same check on their side
    out.spent = { legacy: coins.legacy.map((c) => ({ value: c.value, script: c.script })), pq: coins.pq.map((c) => ({ value: c.value, format: c.format, scheme: c.scheme, commitment: c.commitment })) };
    out.balance = balance;
  } else out.signatures = { allValid: null, inputs: [], why: "no transparent input to check" };
  const pqIn = (view.bonsaiInputs || []).length, pqOut = (view.bonsaiOutputs || []).length;
  out.bonsai = { inputs: pqIn, outputs: pqOut, flow: pqIn && pqOut ? "within Bonsai" : pqOut ? "into Bonsai" : pqIn ? "out of Bonsai" : "none" };
  return out;
}

export function createApp(options = {}) {
  const site = (options.site || "").replace(/\/+$/, ""), publicUrl = (options.publicUrl || "").replace(/\/+$/, "");
  const rpcUrl = options.rpcUrl || "https://api.mainnet-beta.solana.com";
  const links = options.links || {};
  let solana;
  const conn = () => (solana ||= new Connection(rpcUrl, "confirmed"));
  // the launchpad: closed (reads only) unless a key and a store are given
  const pad = createPad({ secret: options.padKey || "", store: options.padStore, solana: openSolana({ rpc: options.rpcUrl || "" }), platformId: options.padPlatform || "", publicUrl, site, tokenMint: links.ca || "", tickSecret: options.tickSecret || "", log: (m) => console.error("[pad] " + m) });

  // the agents' door: each tool runs one of the routes below, through the same checks as any request
  const inner = async (method, path, input, from) => {
    const out = await handle({ method, path, query: input.query || {}, body: input.body || null, headers: {}, badBody: false, ip: from.ip });
    let data; try { data = JSON.parse(out.body); } catch { data = { error: "internal", message: "That route did not answer in JSON." }; }
    return { status: out.status, data };
  };
  const mcp = createMcp({ product: PRODUCT, title: TITLE, site, publicUrl, call: inner });
  // the JSON-RPC door: a Zcash node's method names, and this engine's own for NU8
  const rpc = createRpc({ publicUrl, readAddress, call: inner, chain: { chainInfo, tip, block, rawTransaction, verbose, unspent, mempoolIds, addressTotals } });

  const routes = {
    async "GET /v1/health"() {
      const [main, stats, bridge] = await Promise.all([
        tip("mainnet").catch(() => null), quantumStats("mainnet").catch(() => null),
        fetch(ONECLICK + "/v0/tokens", { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false),
      ]);
      const ok = !!(main && main.nu8.active);
      return json(200, {
        summary: ok
          ? "NU8 Protocol writes, signs and verifies Zcash NU8 (version 7) transactions with Bonsai post-quantum outputs. NU8 is active on mainnet at height " + main.height + ". The engine holds no key and no funds."
          : "NU8 Protocol could not read the Zcash chain just now.",
        product: PRODUCT, title: TITLE, ok,
        zcash: main && { network: "mainnet", height: main.height, nu8Active: main.nu8.active, nu8ActivationHeight: main.nu8.activationHeight, branchId: NU8_BRANCH },
        bonsai: stats && { movedIntoBonsaiZat: stats.intoBonsaiZat, fromLegacyTransactions: stats.fromLegacy.transactions, fromShieldedTransactions: stats.fromShielded.transactions, source: stats.source },
        engine: {
          writes: "version 7 transactions with legacy and Bonsai inputs and outputs (transparent bundle only)",
          verifies: "transaction id, auth digest, ECDSA and Bonsai signatures, value balance",
          signsIn: "the browser of the person who owns the coins; this server never sees a key",
          custody: "none", serverKeys: "none", audited: false,
          scope: "the move to Bonsai and the shielded route. The launchpad is separate: see launchpad below.",
        },
        solanaRoute: { open: bridge, via: "NEAR Intents 1Click", payWith: Object.keys(ASSETS), maxUsdPerRoute: MAX_USD,
          destinations: {
            bonsai: "The route pays native ZEC to a transparent address made in the payer's browser; the browser then writes the NU8 transaction into a Bonsai output. Post-quantum signature, public amounts.",
            shielded: "The route pays a shielded-only u1 address in the Orchard pool, in a transaction the route writes itself. Private after arrival; the route publishes the amount and the destination of its payment; not post-quantum.",
          },
          note: "The route pays native ZEC to a transparent address made in the payer's browser; the browser then writes the NU8 transaction into a Bonsai output." },
        swap: { name: "Quantum Swap", from: Object.keys(ASSETS), to: "native ZEC", destinations: Object.fromEntries(Object.entries(DESTINATIONS).map(([k, d]) => [k, { postQuantum: d.postQuantum, private: d.private }])), protocolFee: "0", filledBy: "NEAR Intents 1Click", quoteEverySeconds: QUOTE_SECONDS, custody: "none", more: "/v1/swap/quote" },
        testnetProof: proof && proof.steps.length ? { transactions: proof.steps.map((s) => ({ step: s.step, txid: s.txid, link: s.link })) } : null,
        mainnetProof: options.mainnetProof || null,
        notLive: ["a Bonsai payment straight from the bridge (the bridge refuses NU8 addresses today, hence the transit address)", "shielded bundles", "multisig Bonsai bodies", "an audit"],
        links: { site: site || null, api: publicUrl || null, docs: site ? site + "/#docs" : null, source: site ? site + "/source/" : null, x: links.x || null, github: links.github || null },
        token: { ticker: "$NU8", contract: links.ca || null, launched: !!links.ca },
        rpc: { endpoint: (publicUrl || "") + "/rpc", protocol: "JSON-RPC 2.0", methods: rpc.methods().length, key: "none", runsItsOwnNode: false, more: "/v1/rpc" },
        agents: { mcp: (publicUrl || "") + "/mcp", transport: "streamable HTTP, stateless", tools: mcp.tools().length, readOnlyTools: mcp.tools().filter((t) => t.annotations.readOnlyHint).length, signsForYou: false, more: "/v1/mcp" },
        launchpad: await pad.state().then((s) => ({ open: s.open, mode: s.mode, why: s.why, platform: s.platform, coinsLaunched: s.coins.launched, serverKeys: s.mode === "closed" ? "none set" : "one secret, from which each coin's wallet and vault derive", custody: s.rules.custody, audited: false, more: "/v1/pad" }), () => null),
        time: new Date().toISOString(),
      });
    },

    async "GET /v1/network"(req) {
      const network = net(req.query);
      const [t, stats, moves] = await Promise.all([tip(network), quantumStats(network).catch(() => null), recentBonsai(network, 6).catch(() => [])]);
      return json(200, { ...t, bonsai: stats, recent: moves.map((m) => ({ txid: m.txid, height: m.height, time: m.time, zat: String(m.zat), from: m.source })), sources: sources(network) });
    },

    async "GET /v1/tx"(req) {
      const network = net(req.query), id = String(req.query.txid || "").toLowerCase();
      if (!TXID.test(id)) return json(400, { error: "bad-txid", message: "Give a transaction id: 64 hexadecimal characters." });
      const [raw, node] = await Promise.all([rawTransaction(id, network), verbose(id, network).catch(() => null)]);
      const out = await inspect(raw, network, { txid: id, authDigest: node && node.authdigest });
      if (req.query.raw === "1" && raw.length <= 400_000) out.raw = raw;
      return json(200, { ...out, txid: id, confirmations: node ? node.confirmations ?? 0 : null, height: node ? node.height ?? null : null, explorer: explorerLink(id, network) });
    },

    async "POST /v1/tx/decode"(req) {
      const h = String(req.body?.hex || "").trim().toLowerCase();
      if (!/^[0-9a-f]{20,700000}$/.test(h) || h.length % 2) return json(400, { error: "bad-transaction", message: "Give the transaction as hexadecimal in `hex`." });
      return json(200, await inspect(h, net(req.body)));
    },

    async "GET /v1/address"(req) {
      const a = readAddress(req.query.address);
      if (!a.ok) return json(400, { error: "bad-address", message: a.reason });
      const payable = a.kind === "transparent" || !!a.bonsai;
      let coins = null;
      if (payable && req.query.coins !== "0") {
        const list = await unspent(String(req.query.address).trim(), a.network).catch(() => null);
        coins = list && { count: list.length, totalZat: list.reduce((n, c) => n + BigInt(c.value), 0n).toString(), list: list.slice(0, 20) };
      }
      return json(200, {
        ...a, coins,
        thisEngineCanPay: payable && (!a.bonsai || a.bonsai.known),
        solanaBridgeCanPay: a.kind === "transparent" || (a.kind === "unified" && a.revision === 0),
        note: a.bonsai ? "A post-quantum address: coins sent here sit behind a Bonsai commitment and are spent with a hash-based signature." : a.kind === "transparent" ? "A legacy transparent address: its coins are spent with an ECDSA signature." : "This address has only shielded receivers: a transparent transaction cannot pay it.",
      });
    },

    // The coins of an address, with what a builder needs to spend them.
    async "GET /v1/coins"(req) {
      const a = readAddress(req.query.address);
      if (!a.ok) return json(400, { error: "bad-address", message: a.reason });
      if (a.kind !== "transparent" && !a.bonsai) return json(400, { error: "bad-address", message: "Only transparent and Bonsai addresses have coins this engine can read." });
      const list = (await unspent(String(req.query.address).trim(), a.network)).slice(0, 12);
      const [coins, t] = await Promise.all([Promise.all(list.map((u) => coinAt(u.txid, u.index, a.network))), tip(a.network)]);
      return json(200, { address: String(req.query.address).trim(), network: a.network, height: t.height, coins });
    },

    async "GET /v1/fee"(req) {
      const n = (k) => {
        const v = req.query[k]; if (v === undefined || v === "") return 0;
        if (!/^\d{1,3}$/.test(String(v)) || Number(v) > 200) throw new Stop("bad-count", k + " is a whole number from 0 to 200.");
        return Number(v);
      };
      const shape = { legacyInputs: n("legacyInputs"), bonsaiInputs: n("bonsaiInputs"), legacyOutputBytes: n("legacyOutputs") * 34, bonsaiOutputs: n("bonsaiOutputs") };
      return json(200, { feeZat: conventionalFee(shape).toString(), rule: "ZIP 317 revision 3: 1000 zat x max(2, ceil((5 x legacy input bytes + Bonsai input bytes) / 800), ceil(output bytes / 34))", bonsaiInputBytes: BONSAI_INPUT_BYTES, shape });
    },

    // Hands a signed transaction to Zcash. It must be a version 7 transaction whose every signature this engine has just verified.
    async "POST /v1/broadcast"(req) {
      if (!allow(req.ip, "broadcast", 6)) return json(429, { error: "slow-down", message: "Too many transactions from this address. Wait a minute." });
      const network = net(req.body), h = String(req.body?.hex || "").trim().toLowerCase();
      if (!/^[0-9a-f]{100,700000}$/.test(h) || h.length % 2) return json(400, { error: "bad-transaction", message: "Give the signed transaction as hexadecimal in `hex`." });
      const seen = await inspect(h, network);
      if (!seen.nu8) return json(400, { error: "not-nu8", message: "This relay only carries NU8 (version 7) transactions." });
      if (!seen.signatures.allValid || !seen.balance?.matches) return json(409, { error: "does-not-verify", message: "This transaction does not pass this engine's own verification, so it was not relayed.", signatures: seen.signatures, balance: seen.balance });
      const sent = await broadcast(h, network);
      return json(200, { txid: seen.recomputed.txid, accepted: true, via: sent.via, network, bonsai: seen.bonsai, feeZat: seen.feeZat, explorer: explorerLink(seen.recomputed.txid, network), check: (publicUrl || "") + "/v1/tx?txid=" + seen.recomputed.txid + (network === "testnet" ? "&network=testnet" : "") });
    },

    async "GET /v1/route/quote"(req) {
      if (!allow(req.ip, "quote", 20)) return json(429, { error: "slow-down", message: "Too many quotes. Wait a minute." });
      // a quote is the bridge's live price for this amount. It opens nothing, so it carries no deposit address:
      // the price does not depend on who pays, and the addresses are only bound when the route is opened.
      // to=shielded: the route pays a shielded address itself. No NU8 transaction follows, so no NU8 fee is taken off.
      if (req.query.to === "shielded" || req.query.shielded) {
        const q = await bridgeQuote({ asset: req.query.asset, amount: req.query.amount, payer: req.query.payer || PLACEHOLDER.payer, shielded: req.query.shielded || PLACEHOLDER.shielded, dry: true });
        return json(200, { live: true, opened: false, destination: "shielded", ...q, landing: { landsAtLeastZat: q.arrive.atLeastZat, enough: BigInt(q.arrive.atLeastZat || 0) > 0n, pool: "Orchard", paidBy: "the route, in a transaction it writes itself", postQuantum: false },
          next: "POST /v1/route/open { asset, amount, payer, shielded } opens the route to that shielded address and returns its deposit address." });
      }
      const q = await bridgeQuote({ asset: req.query.asset, amount: req.query.amount, payer: req.query.payer || PLACEHOLDER.payer, transit: req.query.transit || PLACEHOLDER.transit, dry: true });
      const fee = conventionalFee({ legacyInputs: 1, bonsaiOutputs: 1 });
      const lands = BigInt(q.arrive.atLeastZat || 0) - fee;
      return json(200, { live: true, opened: false, destination: "bonsai", ...q, nu8: { feeZat: fee.toString(), landsInBonsaiAtLeastZat: (lands > 0n ? lands : 0n).toString(), enough: lands >= 57n },
        next: "POST /v1/route/open { asset, amount, payer, transit } opens the route and returns its deposit address. Add manual: true to get the address alone, for a transfer from any wallet." });
    },

    // Opens the route: the deposit comes back as an unsigned Solana transaction for the payer's wallet.
    async "POST /v1/route/open"(req) {
      if (!allow(req.ip, "open", 5)) return json(429, { error: "slow-down", message: "Too many routes opened from this address. Wait a minute." });
      const b = req.body || {};
      return json(200, await bridgeOpen({ rpcUrl, asset: b.asset, amount: b.amount, payer: b.payer, transit: b.transit, shielded: b.shielded ? String(b.shielded) : undefined, manual: b.manual === true }));
    },

    async "POST /v1/route/sent"(req) {
      const b = req.body || {};
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(b.depositAddress || "")) || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(String(b.signature || ""))) return json(400, { error: "bad-request", message: "Give depositAddress and the Solana signature." });
      return json(200, { noted: await submitDeposit(b.depositAddress, b.signature) });
    },

    async "GET /v1/route/status"(req) {
      return json(200, await bridgeStatus(String(req.query.deposit || "")));
    },

    // Quantum Swap: the same route, answered as a swap. from = SOL, USDC or ZEC (on Solana); to = bonsai, shielded
    // or transparent. A quote opens nothing: the swap itself is opened with POST /v1/route/open.
    async "GET /v1/swap/quote"(req) {
      if (!allow(req.ip, "swap", 30)) return json(429, { error: "slow-down", message: "Too many quotes. Wait a minute." });
      const to = destinationOf(req.query.to);
      const q = await bridgeQuote({ asset: req.query.from || req.query.asset || "SOL", amount: req.query.amount, payer: PLACEHOLDER.payer, dry: true, ...(to === "shielded" ? { shielded: PLACEHOLDER.shielded } : { transit: PLACEHOLDER.transit }) });
      // the same quote asked again within a few seconds is answered from the network's edge, close to the asker
      return json(200, swapView(q, { to, nu8FeeZat: conventionalFee({ legacyInputs: 1, bonsaiOutputs: 1 }) }), { "cache-control": "public, max-age=0, s-maxage=4, stale-while-revalidate=6" });
    },
    // What a Solana wallet can spend in a swap: SOL, USDC and ZEC on Solana, read on mainnet.
    async "GET /v1/swap/balance"(req) {
      if (!allow(req.ip, "balance", 20)) return json(429, { error: "slow-down", message: "Too many reads. Wait a minute." });
      return json(200, { address: String(req.query.address || ""), balances: await walletBalances(conn(), req.query.address), readOn: "Solana mainnet" });
    },

    // For wallets that sign without sending: relays an already signed Solana transaction, unchanged.
    async "POST /v1/solana/send"(req) {
      if (!allow(req.ip, "solana", 6)) return json(429, { error: "slow-down", message: "Too many sends. Wait a minute." });
      const b64 = String(req.body?.transaction || "");
      if (!/^[A-Za-z0-9+/=]{100,2000}$/.test(b64)) return json(400, { error: "bad-transaction", message: "Give the signed transaction in base64." });
      try {
        const signature = await conn().sendRawTransaction(Buffer.from(b64, "base64"), { skipPreflight: false, maxRetries: 3 });
        return json(200, { signature, explorer: "https://solscan.io/tx/" + signature });
      } catch (e) { return json(409, { error: "solana-refused", message: "Solana refused the transaction: " + String(e.message || e).slice(0, 240) }); }
    },

    async "GET /v1/proof"() {
      return json(200, { testnet: proof, mainnet: options.mainnetProof || null, howToCheck: "Each transaction id can be given to /v1/tx (add network=testnet for the testnet ones): the engine fetches the bytes, recomputes the id and verifies every signature." });
    },

    async "GET /v1/spec"() {
      return json(200, {
        upgrade: { name: "NU8", branchId: NU8_BRANCH, activation: NU8_HEIGHT, transactionVersion: 7, versionGroupId: "8787a320" },
        bonsai: {
          scheme: "ZPQ-B2SB-160 (ZIP 274), a hash-based signature", publicKeyBytes: PUBLIC_KEY_BYTES, signatureBytes: SIGNATURE_BYTES, signaturesPerKey: SIGNING_BUDGET,
          output: "value (8 bytes), format (1), scheme (1), commitment (32) = 42 bytes", commitment: "BLAKE2b-256, personalization ZcashIP273Script, over the body",
          singleKeyBody: "0x28 || public key (40) || 0xba (OP_CHECKPQSIG)", inputBytes: BONSAI_INPUT_BYTES, context: "ZcashT",
          keyDerivation: "ZIP 333: m_pq / 333' / coin_type' / account' / scope' / index', tagged [scheme, mode]",
          address: "tu1…, a ZIP 316 revision 2 unified address with receiver typecode 0x04",
        },
        fee: "ZIP 317 revision 3",
        references: ["https://zips.z.cash/zip-0248", "https://zips.z.cash/zip-0273", "https://zips.z.cash/zip-0274", "https://zips.z.cash/zip-0333", "https://zips.z.cash/zip-0316", "https://zips.z.cash/zip-0317"],
        honesty: "Bonsai protects a coin's spending signature against a quantum computer. It does not hide anything: Bonsai outputs are transparent, amounts and addresses are public. The shielded pool does not use post-quantum signatures yet.",
      });
    },

    ...padRoutes({ pad, json, allow }),

    // Model Context Protocol, for agents: one JSON-RPC message per POST. GET /v1/mcp describes it in plain JSON.
    async "POST /mcp"(req) {
      if (!allow(req.ip, "mcp", 60)) return json(429, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Too many messages. Wait a minute." } });
      const out = await mcp.handle(req);
      return out.body === null ? { status: out.status, headers: CORS, body: "" } : json(out.status, out.body);
    },
    async "GET /mcp"() { return json(405, { error: "post-only", message: "This is a Model Context Protocol endpoint: POST one JSON-RPC message. It opens no stream.", ...mcp.about() }, { allow: "POST, OPTIONS" }); },
    async "GET /v1/mcp"() { return json(200, mcp.about()); },

    // JSON-RPC on Zcash NU8: one message, or a batch, per POST. GET /v1/rpc describes it in plain JSON.
    async "POST /rpc"(req) {
      const network = net(req.query);
      const out = await rpc.handle(req, network, () => allow(req.ip, "rpc", 120));
      return out.body === null ? { status: out.status, headers: CORS, body: "" } : json(out.status, out.body);
    },
    async "GET /rpc"() { return json(405, { error: "post-only", message: "This is a JSON-RPC endpoint: POST a message such as {\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getblockcount\",\"params\":[]}.", ...rpc.about() }, { allow: "POST, OPTIONS" }); },
    async "GET /v1/rpc"() { return json(200, rpc.about()); },

    async "GET /v1/openapi.json"() {
      const p = (summary, params = []) => ({ get: { summary, parameters: params.map((n) => ({ name: n, in: "query", schema: { type: "string" } })), responses: { 200: { description: "JSON" } } } });
      const b = (summary, props) => ({ post: { summary, requestBody: { content: { "application/json": { schema: { type: "object", properties: Object.fromEntries(props.map((n) => [n, { type: "string" }])) } } } }, responses: { 200: { description: "JSON" } } } });
      return json(200, {
        openapi: "3.1.0", info: { title: PRODUCT + " API", version: "1.0.0", description: TITLE + " No key, no account." }, servers: [{ url: publicUrl || "/" }],
        paths: {
          "/v1/health": p("What runs and what does not"), "/v1/network": p("Chain tip, NU8 status, Bonsai flows", ["network"]),
          "/v1/tx": p("Decode a transaction, recompute its id, verify every signature", ["txid", "network"]), "/v1/tx/decode": b("The same from raw bytes", ["hex", "network"]),
          "/v1/address": p("Read any Zcash address, NU8 forms included", ["address"]), "/v1/coins": p("Unspent coins of a transparent or Bonsai address", ["address"]),
          "/v1/fee": p("ZIP 317 fee for a transaction shape", ["legacyInputs", "bonsaiInputs", "legacyOutputs", "bonsaiOutputs"]),
          "/v1/broadcast": b("Relay a signed NU8 transaction after verifying it", ["hex", "network"]),
          "/v1/route/quote": p("From Solana to ZEC: what would arrive (to=shielded for the shielded pool)", ["asset", "amount", "payer", "transit", "to", "shielded"]), "/v1/route/open": b("Open the route: its deposit address, and an unsigned Solana deposit unless manual is true. Give transit (Bonsai) or shielded (a u1 address)", ["asset", "amount", "payer", "transit", "shielded", "manual"]),
          "/v1/swap/quote": p("Quantum Swap: what a swap from Solana to native ZEC gives, its rate and its minimum (to = bonsai, shielded or transparent)", ["from", "amount", "to"]), "/v1/swap/balance": p("What a Solana wallet can spend in a swap", ["address"]),
          "/v1/route/status": p("Where a route is", ["deposit"]), "/v1/route/sent": b("Tell the route the deposit was sent", ["depositAddress", "signature"]),
          "/v1/pad": p("The launchpad: whether it is open, its fees and rules"), "/v1/pad/quote": p("Price a first buy and the deposit a launch needs; payWith=btc prices it in native BTC", ["sol", "percent", "payWith"]),
          "/v1/pad/coins": { ...p("Coins launched here", ["sort"]), ...b("Create a coin: returns where to send the deposit", ["name", "symbol", "description", "website", "twitter", "image", "devBuySol", "devBuyPercent", "devSolAddress", "devZecAddress", "payWith", "refundZecAddress"]) },
          "/v1/pad/coin": p("One coin: status, market, vault, fees, burns", ["id"]), "/v1/pad/vault": p("A coin's vault on Zcash, coin by coin", ["id"]), "/v1/pad/stats": p("Totals"),
          "/v1/pad/trade/build": b("An unsigned buy or sell on a coin's curve", ["mint", "owner", "side", "amount", "slippageBps"]),
          "/v1/pad/burn/build": b("Burn for ZEC, step one: an unsigned burn with the payout address in its memo", ["id", "owner", "amount", "payoutTo"]), "/v1/pad/burn/submit": b("Step two: the signature of the burn", ["signature"]), "/v1/pad/burn": p("Where a burn and its payout are", ["signature"]),
          "/v1/mcp": p("The Model Context Protocol endpoint for agents (POST /mcp) and its tools"),
          "/v1/rpc": p("The JSON-RPC endpoint on Zcash NU8 (POST /rpc) and its methods"),
          "/v1/proof": p("Transactions this engine wrote that a network accepted"), "/v1/spec": p("The NU8 and Bonsai numbers this engine implements"),
        },
      });
    },
  };

  async function handle(req) {
    if (req.method === "OPTIONS") return { status: 204, headers: CORS, body: "" };
    const path = req.path.replace(/\/+$/, "") || "/";
    if (path === "/" || path === "/v1") return json(200, { product: PRODUCT, title: TITLE, routes: Object.keys(routes), docs: site ? site + "/#docs" : null });
    const route = routes[req.method + " " + path];
    if (!route) return json(404, { error: "not-found", message: "No such route. See /v1/openapi.json." });
    // an agent's message answers in JSON-RPC even when its body is broken, so that route reads it itself
    const agent = (path === "/mcp" || path === "/rpc") && req.method === "POST";
    if (!agent && req.badBody === "too-large") return json(413, { error: "too-large", message: "The body is larger than 800,000 bytes." });
    if (!agent && req.badBody) return json(400, { error: "bad-json", message: "The body is not valid JSON." });
    if (req.method === "GET" && !allow(req.ip, "read", 90)) return json(429, { error: "slow-down", message: "Too many requests. Wait a minute." });
    try { return await route(req); }
    catch (e) {
      if (e instanceof Stop || e instanceof ChainError || (e && typeof e.code === "string" && Number.isInteger(e.status))) return json(e.status || 400, { error: e.code, message: e.message });
      console.error(e);
      return json(500, { error: "internal", message: "Something failed on our side." });
    }
  }
  return { handle };
}
