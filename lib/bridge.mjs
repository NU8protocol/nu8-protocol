// From Solana to native ZEC. The route is NEAR Intents (1Click): the payer deposits SOL, USDC or ZEC on
// Solana, and the route pays native ZEC to a transparent Zcash address the payer controls (the transit
// address made in the payer's browser). This engine never holds the funds: the payer's wallet signs the
// deposit, and the route pays the payer's own address.

import { PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, ComputeBudgetProgram, Connection } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import { readAddress } from "../core/address.mjs";

export const ONECLICK = "https://1click.chaindefuser.com";
const ZEC_NATIVE = "nep141:zec.omft.near";
const BTC_NATIVE = "nep141:btc.omft.near";
export const ASSETS = {
  SOL: { id: "nep141:sol.omft.near", decimals: 9, mint: null, name: "SOL" },
  USDC: { id: "nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near", decimals: 6, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", name: "USDC" },
  ZEC: { id: "1cs_v1:sol:spl:A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", decimals: 8, mint: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", name: "ZEC on Solana" },
};
export const MAX_USD = 500;   // per route, while nothing here is audited

export class Stop extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

async function oneClick(path, body) {
  let r;
  try { r = await fetch(ONECLICK + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", accept: "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25_000) }); }
  catch { throw new Stop("bridge-away", "The bridge did not answer. Try again in a moment.", 502); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new Stop("bridge-refused", "The bridge refused: " + ((j && (j.message || j.error)) || "HTTP " + r.status) + ".", 409);
  return j;
}

export function units(asset, amount) {
  const a = ASSETS[String(asset || "").toUpperCase()];
  if (!a) throw new Stop("bad-asset", "Pay with SOL, USDC or ZEC (on Solana).");
  const s = String(amount ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Stop("bad-amount", "Give the amount as a number, for example 0.05.");
  const [whole, frac = ""] = s.split(".");
  if (frac.length > a.decimals) throw new Stop("bad-amount", a.name + " has " + a.decimals + " decimals.");
  const n = BigInt(whole) * 10n ** BigInt(a.decimals) + BigInt(frac.padEnd(a.decimals, "0") || 0);
  if (n <= 0n) throw new Stop("bad-amount", "The amount must be more than zero.");
  return { asset: a, base: n };
}

// A shielded destination: a unified address the bridge can pay into the Orchard pool, with no transparent
// receiver it could pay instead. (Since NU8, Sapling takes no new deposits, so Orchard is required.)
export function shieldedDestination(address) {
  const s = readAddress(address);
  if (!s.ok || s.kind !== "unified") return { ok: false, reason: "Give a Zcash unified address (it starts with u1)." };
  if (s.network !== "mainnet") return { ok: false, reason: "That address is not a mainnet address." };
  if (s.form !== "u1") return { ok: false, reason: "The route does not pay " + s.form + " addresses yet. Give a u1 address." };
  if (!s.shieldedOnly) return { ok: false, reason: "That address also has a transparent receiver. Give a shielded-only address, so the payment cannot land in the open." };
  if (!s.receivers.includes("orchard")) return { ok: false, reason: "That address has no Orchard receiver. Since NU8 the shielded pool that takes deposits is Orchard." };
  return { ok: true, receivers: s.receivers };
}

function checkParties({ payer, transit, shielded }) {
  try { new PublicKey(payer); } catch { throw new Stop("bad-address", "Not a Solana address: payer."); }
  if (shielded) { const s = shieldedDestination(shielded); if (!s.ok) throw new Stop("bad-address", s.reason); return; }
  const t = readAddress(transit);
  if (!t.ok || t.kind !== "transparent" || t.form !== "p2pkh" || t.network !== "mainnet") throw new Stop("bad-address", "The transit address must be a mainnet t1 address.");
}

// A short memory: the same question asked again within a few seconds gets the same answer, and callers
// that ask at the same instant share one request to the route. Nothing that opens a route goes through it.
const recent = new Map();
function shared(key, ms, make) {
  const now = Date.now(), hit = recent.get(key);
  if (hit && now - hit.at < ms) return hit.value;
  if (recent.size > 400) for (const [k, v] of recent) if (now - v.at > 10_000) recent.delete(k);
  const value = make();
  recent.set(key, { at: now, value });
  value.catch(() => { if (recent.get(key)?.value === value) recent.delete(key); });
  return value;
}
export const QUOTE_SHARED_MS = 3000, STATUS_SHARED_MS = 1500;

// What would arrive on the Zcash side, and when. `dry` asks without opening a deposit.
// With `shielded`, the route pays that shielded address itself, and no transit address is involved.
export function quote(o) {
  if (o.dry === false) return askQuote(o);
  return shared(["q", String(o.asset).toUpperCase(), String(o.amount).trim(), o.payer, o.transit || "", o.shielded || ""].join("|"), QUOTE_SHARED_MS, () => askQuote({ ...o, dry: true }));
}
async function askQuote({ asset, amount, payer, transit, shielded, dry = true }) {
  const { asset: a, base } = units(asset, amount);
  checkParties({ payer, transit, shielded });
  const j = await oneClick("/v0/quote", {
    dry, depositMode: "SIMPLE", swapType: "EXACT_INPUT", slippageTolerance: 100,
    originAsset: a.id, depositType: "ORIGIN_CHAIN", destinationAsset: ZEC_NATIVE, amount: base.toString(),
    refundTo: payer, refundType: "ORIGIN_CHAIN", recipient: shielded || transit, recipientType: "DESTINATION_CHAIN",
    deadline: new Date(Date.now() + 3600_000).toISOString(), quoteWaitingTimeMs: 0,
  });
  const q = j.quote || {};
  if (Number(q.amountInUsd) > MAX_USD) throw new Stop("too-large", "This engine is not audited: it routes at most " + MAX_USD + " USD at a time.", 409);
  // the bridge signs every answer: its timestamp, signature and id are passed on so the quote can be traced to it
  const out = {
    pay: { asset: a.name, amount: String(amount), base: base.toString(), usd: q.amountInUsd ?? null },
    arrive: { zat: String(q.amountOut || ""), atLeastZat: String(q.minAmountOut || ""), usd: q.amountOutUsd ?? null },
    seconds: q.timeEstimate ?? null, route: "NEAR Intents 1Click", source: ONECLICK,
    bridge: { quotedAt: j.timestamp || new Date().toISOString(), signature: j.signature || null, id: j.correlationId || null, withdrawFeeZat: q.withdrawFee ?? null },
  };
  // a deposit address exists only once a route is opened, never for a plain quote
  if (q.depositAddress) Object.assign(out, { depositAddress: q.depositAddress, deadline: q.deadline || null, refundTo: payer }, shielded ? { destination: "shielded", shielded } : { destination: "bonsai", transit });
  return out;
}

// Opens the route and returns the deposit as an unsigned Solana transaction. The payer signs alone and pays its fee.
// With `manual`, nothing is built: the deposit address comes back for a plain transfer from any wallet,
// and `payer` is only the Solana address the route refunds to.
export async function open({ rpcUrl, asset, amount, payer, transit, shielded, manual = false }) {
  const { asset: a, base } = units(asset, amount);
  checkParties({ payer, transit, shielded });
  // what Solana has to say (the payer's balance, a recent blockhash) does not depend on the route's answer,
  // so it is read while the route opens instead of after it
  const conn = manual ? null : new Connection(rpcUrl, "confirmed"), owner = new PublicKey(payer);
  const mint = a.mint ? new PublicKey(a.mint) : null, source = mint ? getAssociatedTokenAddressSync(mint, owner, true) : null;
  const reads = manual ? null : Promise.all([
    mint ? conn.getTokenAccountBalance(source).then((b) => BigInt(b.value.amount)).catch(() => 0n) : conn.getBalance(owner).then((b) => BigInt(b)).catch(() => 0n),
    conn.getLatestBlockhash("confirmed"),
  ]);
  if (reads) reads.catch(() => {});
  const q = await askQuote({ asset, amount, payer, transit, shielded, dry: false });
  if (!q.depositAddress) throw new Stop("bridge-refused", "The bridge gave no deposit address.", 409);
  if (manual) return { ...q, opened: true, manual: true, send: { asset: q.pay.asset, amount: q.pay.amount, base: q.pay.base, to: q.depositAddress, before: q.deadline }, status: "/v1/route/status?deposit=" + q.depositAddress };
  const deposit = new PublicKey(q.depositAddress);
  const [balance, { blockhash, lastValidBlockHeight }] = await reads;
  if (balance < base + (mint ? 0n : 10_000n)) throw new Stop("no-balance", mint ? "This wallet holds less " + a.name + " than that." : "This wallet holds less SOL than the amount and the network fee.", 409);
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: mint ? 60_000 : 2_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 })];
  if (!mint) instructions.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: deposit, lamports: base }));
  else instructions.push(createAssociatedTokenAccountIdempotentInstruction(owner, getAssociatedTokenAddressSync(mint, deposit, true), deposit, mint), createTransferCheckedInstruction(source, mint, getAssociatedTokenAddressSync(mint, deposit, true), owner, base, a.decimals));
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions }).compileToV0Message());
  const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true }).catch(() => null);
  if (sim?.value?.err) throw new Stop("would-fail", "The deposit would fail on Solana: " + JSON.stringify(sim.value.err) + ".", 409);
  return { ...q, opened: true, transaction: Buffer.from(tx.serialize()).toString("base64"), lastValidBlockHeight, simulated: !!sim };
}

export function status(depositAddress) {
  try { new PublicKey(depositAddress); } catch { return Promise.reject(new Stop("bad-address", "Not a deposit address.")); }
  return shared("s|" + depositAddress, STATUS_SHARED_MS, () => askStatus(depositAddress));
}
async function askStatus(depositAddress) {
  const j = await oneClick("/v0/status?depositAddress=" + depositAddress);
  const d = j.swapDetails || {};
  return {
    status: j.status || "UNKNOWN",
    done: j.status === "SUCCESS", failed: ["FAILED", "REFUNDED"].includes(j.status),
    arrivedZat: d.amountOut ? String(d.amountOut) : null,
    zcashTransactions: (d.destinationChainTxHashes || []).map((x) => x.hash),
    solanaTransactions: (d.originChainTxHashes || []).map((x) => x.hash),
    updatedAt: j.updatedAt || null,
  };
}

// After the payer's wallet has sent the deposit: tell the route, so it does not wait to notice it.
export async function submitDeposit(depositAddress, txHash) {
  return oneClick("/v0/deposit/submit", { depositAddress, txHash }).then(() => true, () => false);
}

// ---- used by the launchpad ----

// The launchpad's own routes: a coin's wallet turns SOL into native ZEC for an address it names (the coin's
// transit address, or the creator's own Zcash address), and a launch can be paid in native ZEC or
// in native BTC, which arrive as SOL.
async function routed(body) {
  const j = await oneClick("/v0/quote", { depositMode: "SIMPLE", slippageTolerance: 100, depositType: "ORIGIN_CHAIN", refundType: "ORIGIN_CHAIN", recipientType: "DESTINATION_CHAIN", deadline: new Date(Date.now() + 3 * 3600_000).toISOString(), quoteWaitingTimeMs: 0, ...body });
  const q = j.quote || {};
  return { depositAddress: q.depositAddress || null, amountIn: String(q.amountIn || ""), amountOut: String(q.amountOut || ""), minAmountOut: String(q.minAmountOut || ""), usd: q.amountInUsd ?? null, seconds: q.timeEstimate ?? null, deadline: q.deadline || null, bridge: { quotedAt: j.timestamp || null, signature: j.signature || null, id: j.correlationId || null } };
}
export const solToZec = ({ lamports, refundTo, recipient, dry = false }) =>
  routed({ dry, swapType: "EXACT_INPUT", originAsset: ASSETS.SOL.id, destinationAsset: ZEC_NATIVE, amount: String(lamports), refundTo, recipient });
// Pays an exact amount of SOL to `recipient`; the deposit is native ZEC sent to the address that comes back.
export const zecToSol = ({ lamports, refundTo, recipient, dry = false }) =>
  routed({ dry, swapType: "EXACT_OUTPUT", originAsset: ZEC_NATIVE, destinationAsset: ASSETS.SOL.id, amount: String(lamports), refundTo, recipient });
// The same for Bitcoin: the deposit is native BTC, sent on Bitcoin to the address that comes back. Bitcoin
// blocks are slow, so the route stays open longer.
export const btcToSol = ({ lamports, refundTo, recipient, dry = false }) =>
  routed({ dry, swapType: "EXACT_OUTPUT", originAsset: BTC_NATIVE, destinationAsset: ASSETS.SOL.id, amount: String(lamports), refundTo, recipient, deadline: new Date(Date.now() + 6 * 3600_000).toISOString() });

// The least SOL the Bitcoin route agrees to deliver. The route does not publish it: it names it when asked
// for less, so this asks for very little and reads the answer. It moves with Bitcoin's fees; kept five minutes.
const BTC_PROBE_REFUND = "1BitcoinEaterAddressDontSendf59kuE";   // only ever used in quotes that open nothing
let btcFloor = null;
export async function btcFloorLamports(recipient) {
  if (btcFloor && Date.now() - btcFloor.at < 300_000) return btcFloor.value;
  let value = null;
  try {
    await routed({ dry: true, swapType: "EXACT_OUTPUT", originAsset: BTC_NATIVE, destinationAsset: ASSETS.SOL.id, amount: "1000000", refundTo: BTC_PROBE_REFUND, recipient });
    value = 0n;
  } catch (e) {
    const m = /at least (\d+)/.exec(String(e.message || ""));
    if (m) value = BigInt(m[1]);
  }
  if (value === null) return btcFloor ? btcFloor.value : null;
  btcFloor = { at: Date.now(), value };
  return value;
}
// What a launch of that many lamports costs in BTC right now. Opens nothing.
export const btcPrice = ({ lamports, recipient }) => btcToSol({ lamports, refundTo: BTC_PROBE_REFUND, recipient, dry: true });

export async function routeState(depositAddress) {
  const j = await oneClick("/v0/status?depositAddress=" + encodeURIComponent(depositAddress));
  const d = j.swapDetails || {};
  return { status: j.status || "UNKNOWN", done: j.status === "SUCCESS", failed: ["FAILED", "REFUNDED"].includes(j.status), amountOut: d.amountOut ? String(d.amountOut) : null, outTransactions: (d.destinationChainTxHashes || []).map((x) => x.hash), inTransactions: (d.originChainTxHashes || []).map((x) => x.hash) };
}
export const tellRoute = submitDeposit;
// Dollar prices as the route publishes them, for display only.
let prices = null;
export async function usdPrices() {
  if (prices && Date.now() - prices.at < 60_000) return prices.value;
  try {
    const list = await oneClick("/v0/tokens"), of = (id) => Number((list.find((t) => t.assetId === id) || {}).price) || null;
    prices = { at: Date.now(), value: { sol: of(ASSETS.SOL.id), zec: of(ZEC_NATIVE), btc: of(BTC_NATIVE) } };
  } catch { prices = { at: Date.now() - 50_000, value: prices ? prices.value : { sol: null, zec: null, btc: null } }; }
  return prices.value;
}
