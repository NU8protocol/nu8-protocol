// The launchpad. A coin launched here gets three things made only for it: a Solana wallet, which launches
// it on Raydium LaunchLab and is written into its pool as the creator; a vault on Zcash, which is a Bonsai
// address; and a transparent Zcash address the route from Solana can pay.
//
//   launch   the launcher funds the coin's wallet (SOL, or native ZEC or BTC that arrive as SOL); the wallet creates the
//            coin with the first buy in the same transaction, and the coins of that buy go to the launcher
//   fees     every trade pays a creator fee to the coin's wallet; the wallet claims it, turns it into
//            native ZEC and this engine moves that ZEC into the coin's vault. A share goes to the
//            launcher's own Zcash address
//   burn     a holder burns coins on Solana with a Zcash address in the memo and is paid
//            vault x burned / circulating out of the vault
//
// This engine holds the keys of those wallets and vaults (see pad-keys.mjs). It is custody, and it is not audited.

import { randomBytes } from "node:crypto";
import { openKeys } from "./pad-keys.mjs";
import { readJson, putJson, update } from "./pad-store.mjs";
import { PadStop, isSolanaAddress, SHAPE, LAMPORTS } from "./pad-solana.mjs";
import { holdings, intoVault, gather, payOut, payoutShape, payoutAddress, VaultStop, MAX_INPUTS } from "./pad-vault.mjs";
import { solToZec, zecToSol, btcToSol, btcFloorLamports, btcPrice, routeState, tellRoute, usdPrices } from "./bridge.mjs";
import { readBitcoinAddress } from "./btc-address.mjs";
import { verbose, explorerLink } from "./chain.mjs";
import { readAddress, transparentAddress } from "../core/address.mjs";

// A refund address for quotes that open nothing: no route is ever opened to it.
const ZEC_PROBE_REFUND = transparentAddress(new Uint8Array(20), "p2pkh", "mainnet");

export const RULES = {
  creatorRate: 10_000, platformRate: 2_500,          // millionths of each trade: 1% to the coin's wallet, 0.25% to the platform
  toVaultBps: 8_000, toCreatorBps: 2_000,            // how the coin's wallet splits what it claims
  claimAtLamports: 20_000_000n,                      // claim once 0.02 SOL of fees wait
  routeAtLamports: 100_000_000n,                     // send to Zcash once the wallet holds 0.1 SOL above its reserve
  walletReserveLamports: 6_000_000n,                 // kept in the wallet for its network fees
  depositWindowMs: 2 * 3600_000, maxFirstBuyLamports: 20_000_000_000n,
  minPayoutZat: 20_000n,
};
const UNIT = 10n ** BigInt(SHAPE.decimals);
const TOKEN_ID = "nu8";
const LIVE = new Set(["live", "pool", "token"]);
const now = () => Date.now();
const iso = (t = now()) => new Date(t).toISOString();
const keep = (list, n) => (list.length > n ? list.slice(list.length - n) : list);
const sol = (lamports) => Number(BigInt(lamports)) / LAMPORTS;
const clip = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const link = (s) => { const v = clip(s, 200); if (!v) return ""; try { const u = new URL(v); return u.protocol === "https:" ? u.toString() : ""; } catch { return ""; } };

// The share of a vault that a burn is owed. Whole zatoshis, rounded down: the vault can never owe more than it holds.
export function shareOf({ availableZat, burned, circulatingBefore }) {
  const v = BigInt(availableZat), b = BigInt(burned), c = BigInt(circulatingBefore);
  if (v <= 0n || b <= 0n || c <= 0n) return 0n;
  return b >= c ? v : (v * b) / c;
}
export function splitFees(lamports, hasCreatorAddress) {
  const n = BigInt(lamports), creator = hasCreatorAddress ? (n * BigInt(RULES.toCreatorBps)) / 10_000n : 0n;
  return { vault: n - creator, creator };
}
// An address the launcher's share can be paid to: the route pays transparent and u1 addresses.
export function creatorZcashAddress(text) {
  const a = readAddress(text);
  if (!a.ok) return { ok: false, reason: a.reason };
  if (a.network !== "mainnet") return { ok: false, reason: "That Zcash address is not a mainnet address." };
  if (a.kind === "transparent" && a.form === "p2pkh") return { ok: true, kind: "transparent" };
  if (a.kind === "unified" && a.form === "u1") return { ok: true, kind: a.shieldedOnly ? "shielded" : "unified" };
  return { ok: false, reason: "Give a t1 address or a u1 unified address. The route from Solana does not pay the NU8 forms (tu1, zu1) yet." };
}

const SETUP_LAMPORTS = 10_000_000n;

export function createPad({ secret = "", store, solana, platformId = "", publicUrl = "", site = "", tokenMint = "", tickSecret = "", log = () => {} }) {
  const keys = secret ? openKeys(secret) : null;
  const sendsForReal = /^https:\/\//.test(publicUrl);
  const treasury = keys ? keys.treasury() : null;
  const platform = platformId || (treasury ? solana.platformOf(treasury.publicKey) : "");
  const recordKey = (id) => "coins/" + id + ".json";
  const stop = (code, message, status = 400, extra) => new PadStop(code, message, status, extra);

  let seenPlatform = null;
  async function mode() {
    if (!keys) return { mode: "closed", why: "Not open yet: the launchpad's engine has no key on this server, so it cannot make a coin's wallet or vault." };
    // once the platform has been seen on Solana it is remembered: a node that fails to answer must not close the launchpad
    let p = await solana.platformInfo(platform).catch(() => null);
    if (p) { if (!seenPlatform) putJson(store, "platform.json", p).catch(() => {}); seenPlatform = p; }
    else p = seenPlatform ||= await readJson(store, "platform.json").then((r) => (r ? r.value : null), () => null);
    if (!p) return { mode: "setup", why: "The launch platform is not created on Solana yet: the engine creates it once its treasury wallet " + treasury.publicKey.toBase58() + " holds " + sol(SETUP_LAMPORTS) + " SOL." };
    return { mode: sendsForReal ? "open" : "local", platform: p, why: sendsForReal ? null : "This server has no public https address: everything is built and simulated on mainnet, nothing is sent." };
  }

  // ---- records ----
  const load = async (id) => { const r = await readJson(store, recordKey(id)); return r ? r.value : null; };
  const change = (id, f) => update(store, recordKey(id), (r) => { const out = f(r); return out === false ? undefined : r; });
  async function find(idOrMint) {
    const s = String(idOrMint || "");
    if (/^[a-z0-9]{3,16}$/.test(s)) return load(s);
    if (isSolanaAddress(s)) { const ix = await index(); const hit = ix.coins.find((c) => c.mint === s); return hit ? load(hit.id) : null; }
    return null;
  }
  async function index() { const r = await readJson(store, "index.json"); return r ? r.value : { coins: [] }; }
  const indexSet = (rec) => update(store, "index.json", (ix) => {
    const row = { id: rec.id, mint: rec.mint, status: rec.status, createdAt: rec.createdAt, kind: rec.kind };
    const at = ix.coins.findIndex((c) => c.id === rec.id);
    if (at >= 0) { if (ix.coins[at].status === row.status) return undefined; ix.coins[at] = row; } else ix.coins.push(row);
    return ix;
  }, { make: () => ({ coins: [] }) });

  function blank(id, kind) {
    const z = keys.zcash(id), w = kind === "token" ? treasury : keys.wallet(id);
    return {
      v: 1, id, kind, createdAt: iso(), status: kind === "token" ? "token" : "awaiting_funds", name: "", symbol: "", description: "", website: "", twitter: "",
      mint: kind === "token" ? tokenMint : keys.mint(id).publicKey.toBase58(), wallet: w.publicKey.toBase58(), pool: null,
      vault: { address: z.bonsai.address, transit: z.transit.address }, dev: { sol: "", zec: "" }, pay: null, buy: null, launch: null,
      fees: { claimedLamports: "0", sentToVaultLamports: "0", sentToCreatorLamports: "0", claims: [] }, routes: [], moves: [],
      book: { owedZat: "0", paidZat: "0", pending: null }, burns: [], lease: null, note: null,
    };
  }
  // The platform's own token is not launched here: it only has a vault, fed by the platform's share of every trade.
  async function tokenRecord() {
    if (!keys || !isSolanaAddress(tokenMint)) return null;
    const had = await load(TOKEN_ID);
    if (had) return had;
    const rec = Object.assign(blank(TOKEN_ID, "token"), { name: "NU8 Protocol", symbol: "NU8" });
    await putJson(store, recordKey(TOKEN_ID), rec, { ifTag: null });
    await indexSet(rec);
    return load(TOKEN_ID);
  }

  // ---- what anyone can read ----
  async function vaultView(rec, { withCoins = false } = {}) {
    const z = keys ? keys.zcash(rec.id) : null;
    const h = z ? await holdings(z).catch(() => null) : null;
    const held = h ? h.vaultZat : null, arriving = h ? h.transitZat : null, owed = BigInt(rec.book.owedZat || 0);
    const available = h ? (held + arriving > owed ? held + arriving - owed : 0n) : null;
    return {
      address: rec.vault.address, kind: "Bonsai (ZIP 273): spent only with a post-quantum signature", transit: rec.vault.transit,
      heldZat: held === null ? null : held.toString(), arrivingZat: arriving === null ? null : arriving.toString(), owedToBurnsZat: owed.toString(),
      availableZat: available === null ? null : available.toString(), paidOutZat: rec.book.paidZat || "0",
      coins: withCoins && h ? h.vault.map((c) => ({ txid: c.txid, index: c.index, zat: String(c.value), height: c.height })) : undefined,
      check: publicUrl + "/v1/coins?address=" + rec.vault.address, _h: h,
    };
  }
  async function view(rec, { deep = true } = {}) {
    const onChain = LIVE.has(rec.status) || rec.status === "launching" ? await solana.coin(rec.mint).catch(() => null) : null;
    const after = onChain && onChain.status === "pool" ? await solana.afterCurve(rec.mint).catch(() => null) : null;
    const v = deep ? await vaultView(rec) : null, usd = await usdPrices();
    const priceSol = after ? after.priceSol : onChain ? onChain.priceSol : null;
    const supply = onChain ? Number(BigInt(onChain.supply) / UNIT) : Number(SHAPE.supply);
    const circulating = onChain ? BigInt(onChain.circulating) : 0n;
    const avail = v && v.availableZat !== null ? BigInt(v.availableZat) : null;
    if (v) delete v._h;
    return {
      id: rec.id, kind: rec.kind, status: rec.status === "live" && onChain && onChain.status !== "curve" ? "pool" : rec.status, createdAt: rec.createdAt,
      name: rec.name, symbol: rec.symbol, description: rec.description, website: rec.website, twitter: rec.twitter,
      image: rec.kind === "token" ? (site ? site + "/assets/icon.png" : null) : publicUrl + "/v1/pad/image?id=" + rec.id,
      mint: rec.mint, wallet: rec.wallet, pool: onChain ? onChain.pool : rec.pool,
      market: onChain && {
        where: onChain.status === "curve" ? "curve" : "raydium pool", platform: onChain.platform, feeRates: onChain.rates, progress: onChain.progress, raisedSol: sol(onChain.raisedLamports),
        priceSol, priceUsd: priceSol !== null && usd.sol ? priceSol * usd.sol : null, marketCapSol: priceSol !== null ? priceSol * supply : null, marketCapUsd: priceSol !== null && usd.sol ? priceSol * supply * usd.sol : null,
        supply: onChain.supply, burned: onChain.burned, circulating: onChain.circulating, feesWaitingSol: sol(after ? after.feesWaitingLamports : onChain.feesWaitingLamports),
        creatorIsCoinWallet: onChain.creator === rec.wallet, tradeOn: onChain.status === "curve" ? null : "https://raydium.io/swap/?inputMint=sol&outputMint=" + rec.mint,
      },
      vault: v && { ...v, zecPerMillionCoins: avail !== null && circulating > 0n ? Number((avail * 1_000_000n * UNIT * 1000n) / circulating) / 1000 / 1e8 : null, heldUsd: v.heldZat !== null && usd.zec ? (Number(v.heldZat) / 1e8) * usd.zec : null },
      fees: { claimedSol: sol(rec.fees.claimedLamports), sentToVaultSol: sol(rec.fees.sentToVaultLamports), sentToCreatorSol: sol(rec.fees.sentToCreatorLamports), lastClaims: rec.fees.claims.slice(-5) },
      routes: rec.routes.slice(-6).map((r) => ({ to: r.to, sol: sol(r.lamports), state: r.state, zat: r.zat || null, solana: r.signature, zcash: r.zcashTx || null, at: r.at })),
      moves: rec.moves.slice(-6),
      burns: rec.burns.slice(-8).map((b) => ({ signature: b.signature, coins: b.amount, state: b.state, grossZat: b.grossZat, paidZat: b.paidZat || null, zcash: b.txid || null, at: b.at })),
      launch: rec.kind === "token" ? null : { signature: rec.launch ? rec.launch.signature : null, firstBuy: rec.buy, dev: rec.dev.sol, pay: rec.status === "awaiting_funds" ? rec.pay : undefined },
      note: rec.note || null,
    };
  }

  async function state() {
    const m = await mode(), ix = await index(), usd = await usdPrices();
    if (m.mode !== "closed") await tokenRecord().catch(() => null);
    const live = ix.coins.filter((c) => LIVE.has(c.status));
    return {
      open: m.mode === "open", mode: m.mode, why: m.why || null,
      platform: { id: platform || null, onSolana: !!m.platform, name: m.platform ? m.platform.name : null, creatorFee: (m.platform ? m.platform.creatorRate : RULES.creatorRate) / 1e6, platformFee: (m.platform ? m.platform.platformRate : RULES.platformRate) / 1e6, raydiumFee: 0.0025, wallet: treasury ? treasury.publicKey.toBase58() : null },
      rules: {
        coin: { supply: Number(SHAPE.supply), decimals: SHAPE.decimals, onCurve: Number(SHAPE.onCurve), curveEndsAtSol: Number(SHAPE.raiseLamports) / LAMPORTS, afterTheCurve: "a Raydium pool, with a creator fee in SOL that the coin's wallet also claims" },
        fees: { toVault: RULES.toVaultBps / 10_000, toLauncher: RULES.toCreatorBps / 10_000, claimAtSol: sol(RULES.claimAtLamports), sentToZcashAtSol: sol(RULES.routeAtLamports) },
        launch: { payWith: ["wallet", "sol", "zec", "btc"], note: "wallet: one signature from a Solana wallet, no deposit. sol, zec, btc: a deposit from anywhere; native ZEC and native BTC arrive as SOL in the coin's wallet through the route. Bitcoin has a floor set by the route: /v1/pad/quote?payWith=btc gives it, and payWith=zec prices a launch in ZEC." },
        burn: "vault x burned / circulating, paid in native ZEC to a t1 or tu1 address; the Zcash network fee comes out of the payout",
        custody: "This server holds the key of every coin's wallet and vault. Not audited.",
      },
      coins: { launched: live.filter((c) => c.kind === "coin").length, waiting: ix.coins.filter((c) => c.status === "awaiting_funds" || c.status === "launching").length },
      token: isSolanaAddress(tokenMint) ? { id: TOKEN_ID, mint: tokenMint, note: "Not launched here. Its vault is fed by the platform's share of every trade on coins launched here." } : null,
      usd, time: iso(),
    };
  }

  async function quote({ sol: solText, percent, payWith }) {
    const m = await mode();
    const pid = m.platform ? platform : null;
    if (!pid) throw stop("not-open", m.why, 503);
    let buy;
    if (percent !== undefined && percent !== "") {
      const p = Number(percent);
      if (!(p >= 0 && p <= 79)) throw stop("bad-buy", "percent is between 0 and 79.");
      buy = p === 0 ? { lamports: 0n, tokens: 0n, percent: 0 } : await solana.firstBuy({ platformId: pid, percent: p });
    } else {
      const n = Number(solText || 0);
      if (!(n >= 0) || n > sol(RULES.maxFirstBuyLamports)) throw stop("bad-buy", "A first buy is between 0 and " + sol(RULES.maxFirstBuyLamports) + " SOL.");
      buy = n === 0 ? { lamports: 0n, tokens: 0n, percent: 0 } : await solana.firstBuy({ platformId: pid, lamports: BigInt(Math.round(n * LAMPORTS)) });
    }
    if (buy.lamports > RULES.maxFirstBuyLamports) throw stop("bad-buy", "A first buy is at most " + sol(RULES.maxFirstBuyLamports) + " SOL.");
    let cost = await solana.launchCost(buy.lamports), required = buy.lamports + cost;
    // The Bitcoin route carries nothing under a floor of its own. A launch that needs less has its first buy
    // raised to reach it: the launcher receives the coins, nothing is kept.
    let bitcoin = null;
    if (payWith === "btc") {
      const probe = treasury ? treasury.publicKey.toBase58() : pid;
      const floor = await btcFloorLamports(probe);
      if (floor === null) throw stop("bridge-away", "The Bitcoin route did not answer. Try again in a moment, or pay in SOL or ZEC.", 502);
      const target = ((floor + floor / 20n) / 1_000_000n + 1n) * 1_000_000n;
      const asked = buy.lamports;
      for (let turn = 0; turn < 3 && required < target; turn++) {
        buy = await solana.firstBuy({ platformId: pid, lamports: buy.lamports + (target - required) });
        cost = await solana.launchCost(buy.lamports); required = buy.lamports + cost;
      }
      bitcoin = { floorSol: sol(target), firstBuyRaised: buy.lamports > asked, askedFirstBuySol: sol(asked) };
    }
    const requiredLamports = (BigInt(Math.ceil(sol(required) * 1000)) * 1_000_000n).toString();
    const out = { firstBuySol: sol(buy.lamports), percent: buy.percent, coins: (buy.tokens / UNIT).toString(), launchCostSol: sol(cost), requiredSol: Math.ceil(sol(required) * 1000) / 1000, requiredLamports, buyLamports: buy.lamports.toString() };
    if (bitcoin) {
      const price = await btcPrice({ lamports: requiredLamports, recipient: treasury ? treasury.publicKey.toBase58() : pid });
      out.bitcoin = { ...bitcoin, sats: price.amountIn, btc: (Number(price.amountIn) / 1e8).toFixed(8), usd: price.usd, routeSeconds: price.seconds,
        note: bitcoin.firstBuyRaised ? "The Bitcoin route carries at least " + bitcoin.floorSol + " SOL, so the first buy is raised to " + sol(buy.lamports) + " SOL. Its coins go to the launcher." : "Native BTC, sent on Bitcoin. It arrives as SOL in the coin's wallet once Bitcoin has confirmed it." };
    }
    if (payWith === "zec") {
      const price = await zecToSol({ lamports: requiredLamports, refundTo: ZEC_PROBE_REFUND, recipient: treasury ? treasury.publicKey.toBase58() : pid, dry: true }).catch(() => null);
      if (!price || !price.amountIn) throw stop("bridge-away", "The Zcash route did not answer. Try again in a moment, or pay in SOL.", 502);
      out.zcash = { zat: price.amountIn, zec: (Number(price.amountIn) / 1e8).toFixed(8), usd: price.usd, routeSeconds: price.seconds, note: "Native ZEC, sent on Zcash from a transparent address. It arrives as SOL in the coin's wallet in a few minutes." };
    }
    return out;
  }

  // ---- a new coin ----
  async function create(body) {
    const m = await mode();
    if (m.mode === "closed" || m.mode === "setup") throw stop("not-open", m.why, 503);
    const name = clip(body.name, 32), symbol = clip(body.symbol, 10).replace(/^\$/, "").toUpperCase();
    if (name.length < 2) throw stop("bad-name", "Give the coin a name (2 to 32 characters).");
    if (!/^[A-Z0-9]{2,10}$/.test(symbol)) throw stop("bad-symbol", "The ticker is 2 to 10 letters or digits.");
    if (!isSolanaAddress(body.devSolAddress)) throw stop("bad-address", "devSolAddress is the Solana address that receives the first buy.");
    const zec = clip(body.devZecAddress, 400);
    if (zec) { const z = creatorZcashAddress(zec); if (!z.ok) throw stop("bad-address", z.reason); }
    const payWith = String(body.payWith || "sol").toLowerCase();
    if (!["sol", "zec", "btc", "wallet"].includes(payWith)) throw stop("bad-pay", "payWith is wallet, sol, zec or btc.");
    const btcRefund = payWith === "btc" ? readBitcoinAddress(body.refundBtcAddress) : null;
    if (btcRefund && !btcRefund.ok) throw stop("bad-address", "To pay in BTC, give your Bitcoin address in refundBtcAddress: the route sends the BTC back there if the launch cannot happen. " + btcRefund.reason);
    const payer = payWith === "wallet" ? String(body.payer || body.devSolAddress) : null;
    if (payer && !isSolanaAddress(payer)) throw stop("bad-address", "payer is the Solana address of the wallet that signs the launch.");
    const picture = /^data:(image\/(png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ""));
    if (!picture) throw stop("bad-image", "Give the image as a data URL (png, jpeg, webp or gif).");
    const bytes = Buffer.from(picture[3], "base64");
    if (bytes.length < 100 || bytes.length > 400_000) throw stop("bad-image", "The image must be under 400 kB.");
    const q = await quote({ sol: body.devBuySol, percent: body.devBuyPercent, payWith });

    const id = randomBytes(6).toString("hex"), rec = blank(id, "coin");
    Object.assign(rec, { name, symbol, description: clip(body.description, 400), website: link(body.website), twitter: link(body.twitter), dev: { sol: body.devSolAddress, zec } });
    rec.buy = { lamports: q.buyLamports, sol: q.firstBuySol, percent: q.percent, coins: q.coins };
    const expiresAt = iso(now() + RULES.depositWindowMs);
    if (payWith === "wallet") rec.pay = { with: "wallet", asset: "SOL", payer, amount: String(q.requiredSol), lamports: q.requiredLamports, expiresAt, about: "one transaction signed by the launcher's own wallet: no deposit" };
    else if (payWith === "sol") rec.pay = { with: "sol", asset: "SOL", address: rec.wallet, amount: String(q.requiredSol), lamports: q.requiredLamports, expiresAt };
    else if (payWith === "btc") {
      const route = await btcToSol({ lamports: q.requiredLamports, refundTo: btcRefund.address, recipient: rec.wallet, dry: !sendsForReal });
      rec.pay = { with: "btc", asset: "BTC", address: route.depositAddress || "(given when the server is online)", amount: (Number(route.amountIn) / 1e8).toFixed(8), sats: route.amountIn, lamports: q.requiredLamports, expiresAt: route.deadline || iso(now() + 6 * 3600_000), refundTo: btcRefund.address, route: route.depositAddress, routeSeconds: route.seconds,
        firstBuyRaised: q.bitcoin.firstBuyRaised, about: "native BTC on Bitcoin, from any wallet; it arrives as SOL in the coin's wallet once Bitcoin has confirmed it" + (q.bitcoin.firstBuyRaised ? ". " + q.bitcoin.note : "") };
    } else {
      const refund = clip(body.refundZecAddress || zec, 400), r = readAddress(refund);
      if (!r.ok || r.kind !== "transparent" || r.network !== "mainnet") throw stop("bad-address", "To pay in ZEC, give a transparent t1 address in refundZecAddress: the route sends the ZEC back there if the launch cannot happen.");
      const route = await zecToSol({ lamports: q.requiredLamports, refundTo: refund, recipient: rec.wallet, dry: !sendsForReal });
      rec.pay = { with: "zec", asset: "ZEC", address: route.depositAddress || "(given when the server is online)", amount: (Number(route.amountIn) / 1e8).toFixed(8), zat: route.amountIn, lamports: q.requiredLamports, expiresAt: route.deadline || expiresAt, refundTo: refund, route: route.depositAddress, about: "native ZEC on Zcash, from any wallet; it arrives as SOL in the coin's wallet in a few minutes" };
    }
    // the picture and the record Solana will point to
    const kind = picture[1];
    await store.put("img/" + id, bytes, { type: kind });
    await putJson(store, "meta/" + id + ".json", { name, symbol, description: rec.description, image: publicUrl + "/v1/pad/image?id=" + id, external_url: rec.website || (site ? site + "/pad#/c/" + id : ""), extensions: { twitter: rec.twitter || undefined, zcash_vault: rec.vault.address, launchpad: site || undefined } });
    await putJson(store, "meta/" + id + ".type", { type: kind });
    // prove now that the launch transaction is accepted, with this very wallet and mint
    const built = await solana.buildLaunch({ wallet: rec.wallet, mint: rec.mint, name, symbol, uri: publicUrl + "/v1/pad/meta?id=" + id, platformId: platform, buyLamports: BigInt(q.buyLamports), sendTo: rec.dev.sol, payer });
    rec.pool = built.pool;
    let direct = null;
    if (payer) {
      // checked on mainnet with the launcher's own balance before anything is asked of their wallet
      const sim = await solana.simulate(built.tx, payer);
      direct = { transaction: sim.ok ? solana.toText(sign(built.tx, keys.mint(id))) : null, ok: sim.ok, why: sim.why || null, costSol: sim.costLamports == null ? null : sol(sim.costLamports) };
    }
    if (!(await putJson(store, recordKey(id), rec, { ifTag: null }))) throw stop("busy", "Try again.", 503);
    await indexSet(rec);
    if (payer) return { coinId: id, mint: rec.mint, wallet: rec.wallet, vault: rec.vault.address, payWith: "wallet", payer, amount: rec.pay.amount, asset: "SOL", expiresAt: rec.pay.expiresAt, firstBuy: rec.buy, launchBytes: built.bytes, sendsForReal,
      launch: direct, next: "Sign launch.transaction with the payer's wallet and send it (POST /v1/solana/send relays it). It expires in about a minute: POST /v1/pad/launch/build gives a fresh one. The coin is live as soon as Solana confirms; follow it at /v1/pad/coin?id=" + id };
    return { coinId: id, mint: rec.mint, wallet: rec.wallet, vault: rec.vault.address, payWith, depositAddress: rec.pay.address, amount: rec.pay.amount, asset: rec.pay.asset, expiresAt: rec.pay.expiresAt, firstBuy: rec.buy, launchBytes: built.bytes,
      ...(payWith === "btc" ? { bitcoin: q.bitcoin, refundTo: rec.pay.refundTo } : {}), ...(payWith === "zec" ? { zcash: q.zcash, refundTo: rec.pay.refundTo } : {}),
      sendsForReal, next: sendsForReal ? "Send exactly that amount to depositAddress. The coin goes live by itself once it lands; follow it at /v1/pad/coin?id=" + id : "Local server: nothing will be sent. The launch transaction was built with the coin's own wallet and mint." };
  }

  // A fresh launch transaction for a coin its launcher pays from their own wallet (a blockhash lives about a minute).
  async function launchBuild(body) {
    const rec = await find(body.id);
    if (!rec || rec.status !== "awaiting_funds" || !rec.pay || rec.pay.with !== "wallet") throw stop("no-coin", "No coin waiting for its launcher's signature with that id.", 404);
    const payer = body.payer ? String(body.payer) : rec.pay.payer;
    if (!isSolanaAddress(payer)) throw stop("bad-address", "payer is a Solana address.");
    const built = await solana.buildLaunch({ wallet: rec.wallet, mint: rec.mint, name: rec.name, symbol: rec.symbol, uri: publicUrl + "/v1/pad/meta?id=" + rec.id, platformId: platform, buyLamports: BigInt(rec.buy.lamports), sendTo: rec.dev.sol, payer });
    const sim = await solana.simulate(built.tx, payer);
    if (!sim.ok) throw stop("would-fail", sim.why || "The launch would fail on Solana.", 409);
    return { transaction: solana.toText(sign(built.tx, keys.mint(rec.id))), payer, costSol: sim.costLamports == null ? null : sol(sim.costLamports), mint: rec.mint, sendsForReal };
  }
  // The launcher says their transaction left: the signature is kept for the record, and the chain is read at once.
  async function launchSent(body) {
    const rec = await find(body.id);
    if (!rec || !rec.pay || rec.pay.with !== "wallet") throw stop("no-coin", "No such coin.", 404);
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(String(body.signature || ""))) throw stop("bad-signature", "signature is the transaction's signature.");
    if (rec.status === "awaiting_funds") await change(rec.id, (r) => { if (r.status !== "awaiting_funds") return false; r.launch = { signature: body.signature, at: iso(), by: "launcher" }; });
    await work(rec.id).catch(() => null);
    return coin(rec.id);
  }

  // ---- the work on one coin, one step at a time, each step written down before the next ----
  function sign(tx, ...who) { tx.sign(who); return tx; }
  async function lease(id) {
    const mine = randomBytes(6).toString("hex");
    const got = await update(store, recordKey(id), (r) => (r.lease && r.lease.until > now() ? undefined : Object.assign(r, { lease: { by: mine, until: now() + 55_000 } })));
    return got && got.lease && got.lease.by === mine ? mine : null;
  }
  const release = (id, mine) => change(id, (r) => { if (!r.lease || r.lease.by !== mine) return false; r.lease = null; });
  const note = (id, text) => change(id, (r) => { r.note = text ? { text: String(text).slice(0, 300), at: iso() } : null; });

  async function stepLaunch(rec) {
    if (rec.status === "awaiting_funds" && rec.pay.with === "wallet") {
      // the launcher's own wallet sends the launch: the coin is live when the chain shows it, created by its wallet
      const c = await solana.coin(rec.mint, { fresh: true }).catch(() => null);
      if (c && c.creator === rec.wallet) { await change(rec.id, (r) => { r.status = "live"; r.liveAt = iso(); r.launch = { ...(r.launch || {}), at: (r.launch && r.launch.at) || iso(), by: "launcher" }; r.note = null; }); await indexSet({ ...rec, status: "live" }); return "live"; }
      if (Date.parse(rec.pay.expiresAt) < now()) { await change(rec.id, (r) => { r.status = "expired"; }); await indexSet({ ...rec, status: "expired" }); return "expired"; }
      return "waiting for the launcher's signature";
    }
    if (rec.status === "awaiting_funds") {
      const have = await solana.balance(rec.wallet), cost = await solana.launchCost(1n);
      if (have < cost) {
        if (Date.parse(rec.pay.expiresAt) + 6 * 3600_000 < now() && have === 0n) { await change(rec.id, (r) => { r.status = "expired"; }); await indexSet({ ...rec, status: "expired" }); }
        return "waiting for the deposit";
      }
      // the first buy is what was asked, or what arrived above the launch cost if less came
      let buy = BigInt(rec.buy.lamports);
      if (have < buy + cost) buy = have - cost > 1_000_000n ? have - cost : 0n;
      const built = await solana.buildLaunch({ wallet: rec.wallet, mint: rec.mint, name: rec.name, symbol: rec.symbol, uri: publicUrl + "/v1/pad/meta?id=" + rec.id, platformId: platform, buyLamports: buy, sendTo: rec.dev.sol });
      const sim = await solana.simulate(built.tx, rec.wallet);
      if (!sim.ok) { await note(rec.id, "The launch would fail on Solana: " + (sim.why || JSON.stringify(sim.error))); return "launch refused in simulation"; }
      if (!sendsForReal) { await note(rec.id, "Local server: the launch was built and simulated on mainnet (" + sim.units + " units). Nothing is sent."); return "simulated"; }
      const signature = await solana.send(sign(built.tx, keys.wallet(rec.id), keys.mint(rec.id)));
      await change(rec.id, (r) => { r.status = "launching"; r.launch = { signature, at: iso(), tries: ((r.launch && r.launch.tries) || 0) + 1, boughtBase: built.boughtBase.toString(), spentLamports: built.spentLamports.toString() }; r.note = null; });
      await indexSet({ ...rec, status: "launching" });
      return "launch sent";
    }
    if (rec.status === "launching") {
      const s = await solana.signatureState(rec.launch.signature), age = now() - Date.parse(rec.launch.at);
      if (s.found && (s.state === "confirmed" || s.state === "finalized")) {
        const c = await solana.coin(rec.mint, { fresh: true });
        if (c && c.creator === rec.wallet) { await change(rec.id, (r) => { r.status = "live"; r.liveAt = iso(); }); await indexSet({ ...rec, status: "live" }); return "live"; }
      }
      if ((s.found && s.state === "failed") || (!s.found && age > 150_000)) {
        const again = rec.launch.tries < 3;
        await change(rec.id, (r) => { r.status = again ? "awaiting_funds" : "failed"; r.note = { text: "The launch transaction did not land" + (again ? "; trying again." : " three times."), at: iso() }; });
        await indexSet({ ...rec, status: again ? "awaiting_funds" : "failed" });
      }
      return "confirming";
    }
    return null;
  }

  // Fees waiting on Solana become SOL in the coin's wallet.
  async function stepClaim(rec) {
    const wallet = rec.kind === "token" ? treasury : keys.wallet(rec.id);
    let tx = null, waiting = 0n, from = "";
    if (rec.kind === "token") {
      const p = await solana.platformInfo(platform);
      if (!p || p.claimWallet !== rec.wallet) return null;
      waiting = await solana.platformFeesWaiting(platform); from = "platform share";
      if (waiting >= RULES.claimAtLamports) tx = await solana.buildPlatformClaim({ wallet: rec.wallet, platformId: platform });
    } else {
      const c = await solana.coin(rec.mint, { fresh: true });
      if (!c || c.creator !== rec.wallet) return null;
      if (c.status === "curve") {
        waiting = BigInt(c.feesWaitingLamports); from = "curve";
        if (waiting >= RULES.claimAtLamports) tx = await solana.buildClaim({ wallet: rec.wallet });
      } else if (c.status === "pool") {
        // what the curve left behind first, then the pool's creator fee
        waiting = BigInt(c.feesWaitingLamports); from = "curve";
        if (waiting > 0n) tx = await solana.buildClaim({ wallet: rec.wallet });
        else {
          const pool = await solana.afterCurve(rec.mint);
          if (pool && pool.creator === rec.wallet && pool.creatorFee) { waiting = BigInt(pool.feesWaitingLamports); from = "raydium pool"; if (waiting >= RULES.claimAtLamports) tx = await solana.buildCollect({ wallet: rec.wallet, pool }); }
        }
        if (rec.status === "live") { await change(rec.id, (r) => { r.status = "pool"; }); await indexSet({ ...rec, status: "pool" }); }
      }
    }
    if (!tx) return null;
    const sim = await solana.simulate(tx, rec.wallet);
    if (!sim.ok) { await note(rec.id, "The fee claim would fail: " + (sim.why || JSON.stringify(sim.error))); return null; }
    if (!sendsForReal) return "claim simulated";
    const signature = await solana.send(sign(tx, wallet));
    await change(rec.id, (r) => { r.fees.claimedLamports = (BigInt(r.fees.claimedLamports) + waiting).toString(); r.fees.claims = keep([...r.fees.claims, { signature, sol: sol(waiting), from, at: iso() }], 20); });
    return "claimed " + sol(waiting) + " SOL";
  }

  // SOL in the wallet above its reserve leaves for Zcash: most to the coin's vault, a share to the launcher.
  async function stepRoute(rec) {
    if (rec.routes.some((r) => r.state === "sent" && now() - Date.parse(r.at) < 90_000)) return null;
    const wallet = rec.kind === "token" ? treasury : keys.wallet(rec.id);
    const have = await solana.balance(rec.wallet), reserve = rec.kind === "token" ? 30_000_000n : RULES.walletReserveLamports;
    const free = have - reserve;
    if (free < RULES.routeAtLamports) return null;
    const part = splitFees(free, rec.kind === "coin" && !!rec.dev.zec), list = [];
    const vaultRoute = await solToZec({ lamports: part.vault, refundTo: rec.wallet, recipient: rec.vault.transit, dry: !sendsForReal });
    if (sendsForReal && !vaultRoute.depositAddress) return null;
    list.push({ to: "vault", lamports: part.vault, deposit: vaultRoute.depositAddress, expectZat: vaultRoute.minAmountOut });
    if (part.creator > 0n) {
      const r = await solToZec({ lamports: part.creator, refundTo: rec.wallet, recipient: rec.dev.zec, dry: !sendsForReal }).catch(() => null);
      if (r && (r.depositAddress || !sendsForReal)) list.push({ to: "launcher", lamports: part.creator, deposit: r.depositAddress, expectZat: r.minAmountOut });
      else list[0].lamports = free;      // the launcher's address cannot be paid now: everything goes to the vault
    }
    if (!sendsForReal) return "routes quoted: " + list.map((l) => l.to + " " + sol(l.lamports) + " SOL").join(", ");
    // one transaction for both deposits: they leave together or not at all
    const tx = await solana.buildTransfers({ from: rec.wallet, list: list.map((l) => ({ to: l.deposit, lamports: l.lamports })) });
    const signature = await solana.send(sign(tx, wallet));
    await change(rec.id, (r) => {
      for (const l of list) {
        r.routes = keep([...r.routes, { deposit: l.deposit, to: l.to, lamports: l.lamports.toString(), signature, at: iso(), state: "sent", expectZat: l.expectZat }], 40);
        if (l.to === "vault") r.fees.sentToVaultLamports = (BigInt(r.fees.sentToVaultLamports) + l.lamports).toString(); else r.fees.sentToCreatorLamports = (BigInt(r.fees.sentToCreatorLamports) + l.lamports).toString();
      }
    });
    for (const l of list) await tellRoute(l.deposit, signature);
    return "sent to Zcash";
  }
  async function stepRoutesArrive(rec) {
    for (const r of rec.routes.filter((x) => x.state === "sent")) {
      const s = await routeState(r.deposit).catch(() => null);
      if (!s || (!s.done && !s.failed)) continue;
      await change(rec.id, (x) => { const mine = x.routes.find((y) => y.deposit === r.deposit); if (!mine) return false; mine.state = s.done ? "arrived" : "refunded"; mine.zat = s.amountOut; mine.zcashTx = s.outTransactions[0] || null; });
    }
  }
  // What landed on the transparent address moves behind Bonsai. Then small vault coins are gathered.
  async function stepVault(rec, h) {
    const z = keys.zcash(rec.id);
    if (h.transit.length && h.transitZat > 12_000n) {
      if (!sendsForReal) return "vault move ready";
      const m = await intoVault(z, h.transit);
      await change(rec.id, (r) => { r.moves = keep([...r.moves, { kind: "into the vault", txid: m.txid, zat: m.zat, feeZat: m.feeZat, at: iso(), link: explorerLink(m.txid) }], 40); });
      return "moved " + m.zat + " zat into the vault";
    }
    if (h.vault.length > MAX_INPUTS + 2 && !rec.book.pending && sendsForReal) {
      const g = await gather(z, h.vault);
      await change(rec.id, (r) => { r.book.pending = { txid: g.txid, at: iso(), kind: "gather" }; r.moves = keep([...r.moves, { kind: "gathered", txid: g.txid, zat: g.zat, feeZat: g.feeZat, at: iso(), link: explorerLink(g.txid) }], 40); });
      return "gathered vault coins";
    }
    return null;
  }
  // Burns are paid one at a time, each only once the transaction before it is in a block.
  async function stepBurns(rec, h) {
    if (rec.book.pending) {
      const t = await verbose(rec.book.pending.txid, "mainnet").catch(() => null), age = now() - Date.parse(rec.book.pending.at);
      if (t && (t.confirmations ?? 0) >= 1) {
        await change(rec.id, (r) => {
          const b = r.burns.find((x) => x.txid === r.book.pending.txid && x.state === "paying");
          if (b) { b.state = "paid"; r.book.owedZat = (BigInt(r.book.owedZat) - BigInt(b.grossZat)).toString(); r.book.paidZat = (BigInt(r.book.paidZat) + BigInt(b.grossZat)).toString(); }
          r.book.pending = null;
        });
      } else if (!t && age > 3600_000) {
        // an hour without a block: the transaction expired (its expiry is 40 blocks). The burn goes back in line.
        await change(rec.id, (r) => { const b = r.burns.find((x) => x.txid === r.book.pending.txid && x.state === "paying"); if (b) { b.state = "queued"; b.txid = null; } r.book.pending = null; });
      }
      return "waiting for a block";
    }
    const next = rec.burns.find((b) => b.state === "queued");
    if (!next) return null;
    const s = await solana.signatureState(next.signature);
    if (!s.found || s.state !== "finalized") return "waiting for the burn to be final";
    if (!sendsForReal) return "payout ready";
    let paid;
    try { paid = await payOut(keys.zcash(rec.id), h.vault, next.to, next.grossZat); }
    catch (e) {
      if (e instanceof VaultStop && e.code === "too-small") { await change(rec.id, (r) => { const b = r.burns.find((x) => x.signature === next.signature); b.state = "too small"; r.book.owedZat = (BigInt(r.book.owedZat) - BigInt(b.grossZat)).toString(); }); return null; }
      if (e instanceof VaultStop && (e.code === "short" || e.code === "scattered")) return "the vault's coins are not all in a block yet";
      throw e;
    }
    await change(rec.id, (r) => { const b = r.burns.find((x) => x.signature === next.signature); Object.assign(b, { state: "paying", txid: paid.txid, paidZat: paid.paidZat, feeZat: paid.feeZat, paidAt: iso(), link: explorerLink(paid.txid) }); r.book.pending = { txid: paid.txid, at: iso(), kind: "payout" }; });
    await putJson(store, "burns/" + next.signature + ".json", { coin: rec.id, state: "paying", txid: paid.txid, paidZat: paid.paidZat });
    return "paid " + paid.paidZat + " zat";
  }

  // Everything due for one coin. Safe to call often: a lease lets one caller in at a time.
  async function work(id) {
    if (!keys) return { did: [], skipped: "closed" };
    const mine = await lease(id);
    if (!mine) return { did: [], skipped: "busy" };
    const did = [];
    const run = async (name, f) => { try { const r = await f(await load(id)); if (r) did.push(r); } catch (e) { log(name + " " + id + ": " + (e.message || e)); did.push(name + " failed: " + String(e.message || e).slice(0, 160)); await note(id, name + ": " + (e.message || e)).catch(() => {}); } };
    try {
      const rec = await load(id);
      if (rec.status === "awaiting_funds" || rec.status === "launching") await run("launch", stepLaunch);
      if (LIVE.has((await load(id)).status)) {
        await run("claim", stepClaim);
        await run("route", stepRoute);
        await run("routes", stepRoutesArrive);
        const h = await holdings(keys.zcash(id)).catch(() => null);
        if (h) { await run("vault", (r) => stepVault(r, h)); await run("burns", (r) => stepBurns(r, h)); }
      }
      await change(id, (r) => { r.workedAt = iso(); });
    } finally { await release(id, mine).catch(() => {}); }
    return { did };
  }
  // Creates the launch platform on LaunchLab, once: creator fee and platform fee are fixed there.
  async function setup() {
    if (!keys || !sendsForReal || platformId) return null;
    if (await solana.platformInfo(platform).catch(() => null)) return null;
    if ((await solana.balance(treasury.publicKey.toBase58())) < SETUP_LAMPORTS) return "the treasury waits for SOL";
    const last = await readJson(store, "setup.json");
    if (last && now() - last.value.at < 180_000) return "platform sent, confirming";
    const built = await solana.buildPlatform({ admin: treasury.publicKey.toBase58(), name: "NU8 Protocol", web: site || publicUrl, img: (site || publicUrl) + "/assets/icon.png", creatorRate: RULES.creatorRate, platformRate: RULES.platformRate });
    const sim = await solana.simulate(built.tx, treasury.publicKey.toBase58());
    if (!sim.ok) { log("platform refused in simulation: " + (sim.why || JSON.stringify(sim.error))); return "platform refused in simulation"; }
    const signature = await solana.send(sign(built.tx, treasury));
    await putJson(store, "setup.json", { at: now(), signature, platform: built.platformId });
    return "platform created: " + signature;
  }
  async function tick({ budgetMs = 40_000 } = {}) {
    const started = now(), made = await setup().catch((e) => "setup failed: " + String(e.message || e));
    if (made) return { setup: made, ms: now() - started };
    const ix = await index(), out = [];
    await tokenRecord().catch(() => null);
    const due = ix.coins.filter((c) => LIVE.has(c.status) || c.status === "awaiting_funds" || c.status === "launching");
    // a different coin goes first each time, so a long list is covered across calls
    const from = due.length ? Math.floor(started / 60_000) % due.length : 0;
    for (let k = 0; k < due.length && now() - started < budgetMs; k++) { const c = due[(from + k) % due.length]; out.push({ id: c.id, ...(await work(c.id).catch((e) => ({ did: [], error: String(e.message || e) }))) }); }
    return { coins: due.length, worked: out.length, results: out, ms: now() - started };
  }

  // ---- burn for a share ----
  const memoFor = (id, to) => "nu8:burn:" + id + ":" + to;
  async function burnQuote(rec, amountBase) {
    const c = await solana.coin(rec.mint, { fresh: true });
    if (!c) throw stop("no-coin", "This coin is not on Solana.", 404);
    const v = await vaultView(rec), available = BigInt(v.availableZat || 0), circulating = BigInt(c.circulating);
    return { c, v, available, circulating, gross: shareOf({ availableZat: available, burned: amountBase, circulatingBefore: circulating }) };
  }
  async function burnBuild(idOrMint, body) {
    const rec = await find(idOrMint);
    if (!rec || !LIVE.has(rec.status)) throw stop("no-coin", "No live coin with that id.", 404);
    if (!isSolanaAddress(body.owner)) throw stop("bad-address", "owner is the Solana address that holds the coins.");
    const to = clip(body.payoutTo, 400), ok = payoutAddress(to);
    if (!ok.ok) throw stop("bad-address", ok.reason);
    if (!/^\d{1,20}$/.test(String(body.amount || ""))) throw stop("bad-amount", "amount is in the coin's base units (6 decimals), as a whole number.");
    const amount = BigInt(body.amount);
    if (amount <= 0n) throw stop("bad-amount", "The amount must be more than zero.");
    const held = await solana.tokenBalance(body.owner, rec.mint);
    if (held < amount) throw stop("no-balance", "This wallet holds " + held / UNIT + " coins, less than that.", 409);
    const q = await burnQuote(rec, amount);
    if (q.gross < RULES.minPayoutZat) throw stop("too-small", "That many coins are worth " + q.gross + " zatoshis of the vault today: under the smallest payout (" + RULES.minPayoutZat + ").", 409);
    let shape;
    try { shape = payoutShape(q.v._h ? q.v._h.vault : [], to, q.gross); }
    catch (e) { if (e instanceof VaultStop) { if (e.code === "too-small") throw stop("too-small", e.message, 409); shape = null; } else throw e; }
    const tx = await solana.buildBurn({ owner: body.owner, mint: rec.mint, amount, memo: memoFor(rec.id, to) });
    const sim = await solana.simulate(tx, body.owner);
    if (!sim.ok) throw stop("would-fail", "The burn would fail on Solana: " + (sim.why || JSON.stringify(sim.error)), 409);
    return {
      transaction: solana.toText(tx), lastValidBlockHeight: tx.lastValidBlockHeight, memo: memoFor(rec.id, to), burn: { coins: (amount / UNIT).toString(), base: amount.toString(), of: rec.mint },
      share: { vaultAvailableZat: q.available.toString(), circulating: q.circulating.toString(), grossZat: q.gross.toString(), networkFeeZat: shape ? shape.feeZat.toString() : null, receiveZat: shape ? shape.receiveZat.toString() : null, paidTo: to,
        note: "Computed now. The payout is computed again when the burn is read from the chain, so trades or burns in between can move it." },
      next: "Sign and send this transaction, then POST its signature to /v1/pad/burn/submit.",
    };
  }
  async function burnSubmit(body) {
    const signature = String(body.signature || "");
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) throw stop("bad-signature", "Give the Solana signature of the burn.");
    const seen = await readJson(store, "burns/" + signature + ".json");
    if (seen) return burnStatus(signature);
    let burn = null;
    for (let k = 0; k < 6 && !burn; k++) { burn = await solana.readBurn(signature).catch(() => null); if (!burn) await new Promise((go) => setTimeout(go, 1500)); }
    if (!burn) throw stop("not-found", "Solana does not show that transaction yet. Send it, wait a few seconds and submit again.", 404);
    if (burn.failed) throw stop("failed", "That transaction failed on Solana: nothing was burned.", 409);
    const memo = burn.memos.map((m) => /^nu8:burn:([a-z0-9]{3,16}):(\S+)$/.exec(m)).find(Boolean);
    if (!memo) throw stop("no-memo", "That transaction has no burn memo of this launchpad.", 409);
    const rec = await load(memo[1]);
    if (!rec || !LIVE.has(rec.status)) throw stop("no-coin", "The memo names a coin this launchpad does not have.", 404);
    const b = burn.burns.find((x) => x.mint === rec.mint);
    if (!b) throw stop("no-burn", "That transaction does not burn this coin.", 409);
    if (!payoutAddress(memo[2]).ok) throw stop("bad-address", "The Zcash address in the memo cannot be paid.", 409);
    const amount = BigInt(b.amount);
    // first come, first written: the file named after the signature is created once
    if (!(await putJson(store, "burns/" + signature + ".json", { coin: rec.id, state: "queued" }, { ifTag: null }))) return burnStatus(signature);
    // the burn already happened, so the circulating count read now is the one after it
    const q = await burnQuote(rec, amount), gross = shareOf({ availableZat: q.available, burned: amount, circulatingBefore: q.circulating + amount });
    const entry = { signature, owner: b.owner, amount: amount.toString(), to: memo[2], grossZat: gross.toString(), state: gross >= RULES.minPayoutZat ? "queued" : "too small", at: iso(), slot: burn.slot };
    await change(rec.id, (r) => { if (r.burns.some((x) => x.signature === signature)) return false; r.burns = keep([...r.burns, entry], 300); if (entry.state === "queued") r.book.owedZat = (BigInt(r.book.owedZat) + gross).toString(); });
    await work(rec.id).catch(() => null);
    return burnStatus(signature);
  }
  async function burnStatus(signature) {
    const seen = await readJson(store, "burns/" + String(signature) + ".json");
    if (!seen) throw stop("not-found", "No burn with that signature was submitted here.", 404);
    const rec = await load(seen.value.coin), b = rec && rec.burns.find((x) => x.signature === signature);
    if (!b) return { signature, coin: seen.value.coin, state: seen.value.state };
    return { signature, coin: rec.id, mint: rec.mint, state: b.state, burned: b.amount, paidTo: b.to, grossZat: b.grossZat, networkFeeZat: b.feeZat || null, paidZat: b.paidZat || null, zcashTransaction: b.txid || null, link: b.txid ? explorerLink(b.txid) : null, verify: b.txid ? publicUrl + "/v1/tx?txid=" + b.txid : null, at: b.at,
      states: "queued (waiting for the burn to be final and for its turn) > paying (Zcash transaction sent) > paid (in a block). too small: the share was under the smallest payout." };
  }

  // ---- reading ----
  async function coin(idOrMint) {
    const rec = await find(idOrMint);
    if (!rec) throw stop("no-coin", "No coin with that id or mint was launched here.", 404);
    return view(rec);
  }
  async function list({ sort = "new" } = {}) {
    const ix = await index(), shown = ix.coins.filter((c) => LIVE.has(c.status)).slice(-60);
    const out = (await Promise.all(shown.map(async (c) => { const rec = await load(c.id); return rec ? view(rec).catch(() => null) : null; }))).filter(Boolean)
      .map((v) => ({ id: v.id, kind: v.kind, status: v.status, name: v.name, symbol: v.symbol, image: v.image, mint: v.mint, createdAt: v.createdAt, marketCapUsd: v.market ? v.market.marketCapUsd : null, marketCapSol: v.market ? v.market.marketCapSol : null, progress: v.market ? v.market.progress : null, vaultZat: v.vault ? v.vault.heldZat : null, vaultUsd: v.vault ? v.vault.heldUsd : null }));
    out.sort((a, b) => (a.kind === "token" ? -1 : b.kind === "token" ? 1 : sort === "mcap" ? (b.marketCapSol || 0) - (a.marketCapSol || 0) : Date.parse(b.createdAt) - Date.parse(a.createdAt)));
    return { coins: out, sort };
  }
  async function vault(idOrMint) {
    const rec = await find(idOrMint);
    if (!rec) throw stop("no-coin", "No coin with that id or mint was launched here.", 404);
    const v = await vaultView(rec, { withCoins: true }), c = LIVE.has(rec.status) ? await solana.coin(rec.mint).catch(() => null) : null;
    delete v._h;
    return { coin: rec.id, mint: rec.mint, ...v, circulating: c ? c.circulating : null, moves: rec.moves.slice(-12), chain: "zcash mainnet" };
  }
  async function picture(id) {
    if (!/^[a-z0-9]{3,16}$/.test(String(id))) return null;
    const [img, type] = await Promise.all([store.get("img/" + id), readJson(store, "meta/" + id + ".type")]);
    return img ? { bytes: img.bytes, type: type ? type.value.type : "image/png" } : null;
  }
  const metadata = async (id) => (/^[a-z0-9]{3,16}$/.test(String(id)) ? ((await readJson(store, "meta/" + id + ".json")) || {}).value || null : null);
  async function stats() {
    const ix = await index(), live = ix.coins.filter((c) => LIVE.has(c.status));
    let zat = 0n;
    for (const c of live.slice(-40)) { const rec = await load(c.id); const h = rec && keys ? await holdings(keys.zcash(c.id)).catch(() => null) : null; if (h) zat += h.vaultZat; }
    const usd = await usdPrices();
    const tok = keys ? await holdings(keys.zcash(TOKEN_ID)).catch(() => null) : null;
    return { coins: live.filter((c) => c.kind === "coin").length, vaults: live.length, zecInVaultsZat: zat.toString(), tokenVaultZat: tok ? tok.vaultZat.toString() : null, zecInVaultsUsd: usd.zec ? (Number(zat) / 1e8) * usd.zec : null, usd };
  }
  async function tradeBuild(body) {
    if (!isSolanaAddress(body.owner) || !isSolanaAddress(body.mint)) throw stop("bad-address", "Give owner and mint as Solana addresses.");
    const side = String(body.side || ""), slippage = Math.max(10, Math.min(2000, Number(body.slippageBps) || 300));
    if (!/^\d{1,20}$/.test(String(body.amount || ""))) throw stop("bad-amount", "amount is a whole number: lamports for a buy, the coin's base units for a sell.");
    const built = await solana.buildTrade({ owner: body.owner, mint: body.mint, side, amount: BigInt(body.amount), slippageBps: slippage });
    const sim = await solana.simulate(built.tx, body.owner);
    return { transaction: solana.toText(built.tx), quote: built.quote, simulation: { ok: sim.ok, why: sim.why, costSol: sim.costLamports === null ? null : sol(sim.costLamports) } };
  }
  // The deposit of a launch as an unsigned transfer, for a launcher who pays from a connected wallet.
  async function payBuild(body) {
    const rec = await find(body.id);
    if (!rec || rec.status !== "awaiting_funds" || !rec.pay || rec.pay.with !== "sol") throw stop("no-coin", "No coin waiting for a SOL deposit with that id.", 404);
    if (!isSolanaAddress(body.payer)) throw stop("bad-address", "payer is a Solana address.");
    const tx = await solana.buildTransfers({ from: body.payer, list: [{ to: rec.wallet, lamports: rec.pay.lamports }] }), sim = await solana.simulate(tx, body.payer);
    if (!sim.ok) throw stop("would-fail", sim.why || "The transfer would fail on Solana.", 409);
    return { transaction: solana.toText(tx), to: rec.wallet, sol: sol(rec.pay.lamports) };
  }
  const tickAllowed = (auth) => !!tickSecret && auth === "Bearer " + tickSecret;

  return { mode, state, quote, create, coin, list, vault, picture, metadata, stats, work, tick, tickAllowed, burnBuild, burnSubmit, burnStatus, tradeBuild, payBuild, launchBuild, launchSent, find, platform, treasury: treasury ? treasury.publicKey.toBase58() : null, sendsForReal };
}
