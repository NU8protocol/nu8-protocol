// Quantum Swap: the route from Solana to native ZEC, answered the way a swap screen reads it.
// Nothing new moves here. The swap is filled by NEAR Intents (lib/bridge.mjs); when the coin lands behind
// Bonsai, the payer's browser writes that NU8 transaction itself. This file only shapes the numbers:
// what leaves, what arrives at least, the rate, what is taken off, and what each destination protects.
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ASSETS, Stop } from "./bridge.mjs";

export const QUOTE_SECONDS = 30;   // a quote is a price at one instant: screens ask again this often
export const SLIPPAGE_BPS = 100;   // what the route is asked to tolerate; below it, the route refunds

export const DESTINATIONS = {
  bonsai: {
    postQuantum: true, private: false, label: "A Bonsai output",
    how: "The route pays native ZEC to a transit address whose key is in the payer's browser. The browser then writes the NU8 transaction that moves the coin to an output only a Bonsai signature can spend.",
    limits: "Amounts and addresses are public. The transit step is an ordinary ECDSA key until the browser has moved the coin.",
  },
  shielded: {
    postQuantum: false, private: true, label: "A shielded address",
    how: "The route pays a shielded-only u1 address in the Orchard pool, in a transaction the route writes itself.",
    limits: "The route publishes the amount and the destination of its payment. The shielded pool is not post-quantum.",
  },
  transparent: {
    postQuantum: false, private: false, label: "A t1 address",
    how: "The route pays native ZEC straight to the t1 address given. Nothing follows.",
    limits: "An ordinary ECDSA key: public amounts, and not post-quantum.",
  },
};

const text = (base, decimals) => { const n = BigInt(base), p = 10n ** BigInt(decimals); const s = (n / p).toString() + "." + (n % p).toString().padStart(decimals, "0"); return s.replace(/0+$/, "").replace(/\.$/, "") || "0"; };
export const zecText = (zat) => text(zat, 8);

export function destinationOf(value) {
  const to = String(value || "bonsai").toLowerCase();
  if (!DESTINATIONS[to]) throw new Stop("bad-destination", "Swap to bonsai, shielded or transparent.");
  return to;
}

// `q` is the route's own answer (bridge.quote). `nu8FeeZat` is the fee of the NU8 transaction the browser
// writes after the route, taken off only when the coin goes on to a Bonsai output.
export function swapView(q, { to, nu8FeeZat = 0n }) {
  const d = DESTINATIONS[to], asset = Object.values(ASSETS).find((a) => a.name === q.pay.asset);
  const fee = to === "bonsai" ? BigInt(nu8FeeZat) : 0n;
  const est = BigInt(q.arrive.zat || 0) - fee, min = BigInt(q.arrive.atLeastZat || 0) - fee, base = BigInt(q.pay.base);
  const pos = (n) => (n > 0n ? n : 0n);
  // zatoshis for one whole unit of what is paid, at this size
  const perOne = base > 0n ? (BigInt(q.arrive.zat || 0) * 10n ** BigInt(asset.decimals)) / base : 0n;
  const symbol = asset === ASSETS.ZEC ? "ZEC" : asset.name;
  return {
    live: true, opened: false,
    from: { asset: symbol, chain: "Solana", amount: q.pay.amount, base: q.pay.base, usd: q.pay.usd },
    to: { asset: "ZEC", chain: "Zcash", native: true, estimated: zecText(pos(est)), estimatedZat: pos(est).toString(), minimum: zecText(pos(min)), minimumZat: pos(min).toString(), usd: q.arrive.usd },
    rate: { one: "1 " + symbol, zec: zecText(perOne), zat: perOne.toString() },
    fees: { protocol: "0", protocolNote: "NU8 Protocol adds no fee to a swap.", route: "in the rate", routeNote: "The route's spread and its Zcash withdrawal are already inside the amounts above.", nu8TransactionZat: fee.toString(), nu8TransactionNote: fee > 0n ? "The ZIP 317 fee of the transaction the browser writes into Bonsai, already taken off." : "No NU8 transaction follows for this destination." },
    slippageBps: SLIPPAGE_BPS, seconds: q.seconds, validForSeconds: QUOTE_SECONDS,
    lands: { kind: to, ...d },
    enough: to === "bonsai" ? min >= 57n : min > 0n,
    filledBy: q.route, bridge: q.bridge,
    next: to === "shielded" ? "POST /v1/route/open { asset, amount, payer, shielded } opens the swap and returns its deposit." : "POST /v1/route/open { asset, amount, payer, transit } opens the swap and returns its deposit. For a Bonsai output, transit is the payer's own t1 address and the browser finishes; for a plain t1 destination, transit is that address.",
  };
}

// What a Solana wallet holds of the three things a swap can spend, read in one call.
export async function balances(conn, address) {
  let owner; try { owner = new PublicKey(String(address || "")); } catch { throw new Stop("bad-address", "Not a Solana address."); }
  const mints = [ASSETS.USDC, ASSETS.ZEC], atas = mints.map((a) => getAssociatedTokenAddressSync(new PublicKey(a.mint), owner, true));
  let infos;
  try { infos = await conn.getMultipleAccountsInfo([owner, ...atas], "confirmed"); }
  catch { throw new Stop("solana-away", "Solana did not answer. Try again in a moment.", 502); }
  return readBalances(infos);
}
// account 0 is the wallet; the next two are its USDC and ZEC token accounts (amount: 8 bytes at offset 64)
export function readBalances(infos) {
  const token = (info) => (info && info.data && info.data.length >= 72 ? Buffer.from(info.data).readBigUInt64LE(64) : 0n);
  const lamports = BigInt((infos[0] && infos[0].lamports) || 0), usdc = token(infos[1]), zec = token(infos[2]);
  return {
    SOL: { base: lamports.toString(), amount: text(lamports, 9) },
    USDC: { base: usdc.toString(), amount: text(usdc, 6) },
    ZEC: { base: zec.toString(), amount: text(zec, 8), note: "ZEC on Solana, the token; not native ZEC." },
  };
}
