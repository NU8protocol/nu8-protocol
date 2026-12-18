// A coin's vault on Zcash. The ZEC bought with the coin's fees first lands on the coin's transparent
// address (the only kind the route from Solana can pay), then this engine writes the NU8 transaction
// that moves it into the vault: a Bonsai output, spendable only with a post-quantum signature.
// A burn is paid out of that vault by another NU8 transaction, signed with the same Bonsai key.

import { unspent, tip, broadcast } from "./chain.mjs";
import { plan, signAll, outputFor, conventionalFee, DUST_BONSAI, DUST_LEGACY } from "../core/build.mjs";
import { readAddress } from "../core/address.mjs";

export const MAX_INPUTS = 6;       // a Bonsai input is 7.9 kB: six of them stay well inside one transaction
const NET = "mainnet";
const total = (list) => list.reduce((n, c) => n + BigInt(c.value), 0n);
const biggestFirst = (list) => [...list].sort((a, b) => (BigInt(b.value) > BigInt(a.value) ? 1 : BigInt(b.value) < BigInt(a.value) ? -1 : 0));

export class VaultStop extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// An address a burn can be paid to: this engine writes transparent and Bonsai outputs, not shielded ones.
export function payoutAddress(text) {
  const a = readAddress(text);
  if (!a.ok) return { ok: false, reason: a.reason };
  if (a.network !== NET) return { ok: false, reason: "That address is not a mainnet address." };
  if (a.bonsai) return a.bonsai.known ? { ok: true, kind: "bonsai" } : { ok: false, reason: "That address uses a post-quantum scheme this engine does not know." };
  if (a.kind === "transparent") return { ok: true, kind: "transparent" };
  return { ok: false, reason: "A burn is paid to a transparent (t1) or Bonsai (tu1) address. This engine does not write shielded outputs: shield the coin from your own wallet afterwards." };
}

// What the vault and the transit address hold, as the chain reports it.
export async function holdings(keys) {
  const [vault, transit] = await Promise.all([unspent(keys.bonsai.address, NET), unspent(keys.transit.address, NET)]);
  return { vault, transit, vaultZat: total(vault), transitZat: total(transit) };
}

const asLegacy = (keys) => { const script = outputFor(keys.transit.address, 0n, NET).script; return (u) => ({ kind: "legacy", txid: u.txid, index: u.index, value: String(u.value), script }); };
const asBonsai = (keys) => (u) => ({ kind: "pq", txid: u.txid, index: u.index, value: String(u.value), format: 0, scheme: 1, commitment: keys.bonsai.commitment });

// Moves what arrived on the transit address into the vault.
export async function intoVault(keys, coins, { send = true, height = null } = {}) {
  const t = height ? { height } : await tip(NET), picked = coins.slice(0, 20).map(asLegacy(keys));
  const p = plan({ coins: picked, pay: [{ address: keys.bonsai.address }], sweep: true, height: t.height, network: NET });
  const signed = signAll(p, keys);
  if (send) await broadcast(signed.hex, NET);
  return { txid: signed.txid, zat: (p.total - p.fee).toString(), feeZat: p.fee.toString(), bytes: signed.bytes, hex: send ? undefined : signed.hex };
}

// Many small vault coins become one, so a later payout needs few inputs.
export async function gather(keys, coins, { send = true, height = null } = {}) {
  const t = height ? { height } : await tip(NET), picked = biggestFirst(coins).slice(0, MAX_INPUTS).map(asBonsai(keys));
  const p = plan({ coins: picked, pay: [{ address: keys.bonsai.address }], sweep: true, height: t.height, network: NET });
  const signed = signAll(p, keys);
  if (send) await broadcast(signed.hex, NET);
  return { txid: signed.txid, zat: (p.total - p.fee).toString(), feeZat: p.fee.toString(), bytes: signed.bytes };
}

// The shape of a payout before anything is signed: which coins, what the network fee is, what arrives.
// The vault gives up exactly `grossZat`; the network fee comes out of the payout, not out of the other holders.
export function payoutShape(vaultCoins, to, grossZat) {
  const gross = BigInt(grossZat), kind = payoutAddress(to);
  if (!kind.ok) throw new VaultStop("bad-address", kind.reason);
  const sorted = biggestFirst(vaultCoins), picked = [];
  let have = 0n;
  for (const c of sorted) { if (have >= gross || picked.length >= MAX_INPUTS) break; picked.push(c); have += BigInt(c.value); }
  if (have < gross) throw new VaultStop(total(vaultCoins) >= gross ? "scattered" : "short", total(vaultCoins) >= gross ? "The vault holds enough but in too many small coins. They are being gathered." : "The vault holds less than this payout.");
  const change = have - gross >= DUST_BONSAI;
  const fee = conventionalFee({ bonsaiInputs: picked.length, legacyOutputBytes: kind.kind === "transparent" ? 34 : 0, bonsaiOutputs: (kind.kind === "bonsai" ? 1 : 0) + (change ? 1 : 0) });
  // without a change output, the few zatoshis left over go to the holder rather than to the fee
  const receive = (change ? gross : have) - fee;
  if (receive < (kind.kind === "bonsai" ? DUST_BONSAI : DUST_LEGACY)) throw new VaultStop("too-small", "This share is smaller than the Zcash network fee of its payout (" + fee + " zatoshis).");
  return { picked, change, feeZat: fee, receiveZat: receive, grossZat: gross };
}

// Pays a burn out of the vault.
export async function payOut(keys, vaultCoins, to, grossZat, { send = true, height = null } = {}) {
  const shape = payoutShape(vaultCoins, to, grossZat), t = height ? { height } : await tip(NET);
  const p = plan({ coins: shape.picked.map(asBonsai(keys)), pay: [{ address: to, value: shape.receiveZat }], change: shape.change ? keys.bonsai.address : null, height: t.height, network: NET });
  const signed = signAll(p, keys);
  if (send) await broadcast(signed.hex, NET);
  return { txid: signed.txid, paidZat: shape.receiveZat.toString(), feeZat: p.fee.toString(), grossZat: shape.grossZat.toString(), inputs: shape.picked.length, bytes: signed.bytes, spent: shape.picked.map((c) => c.txid + ":" + c.index), hex: send ? undefined : signed.hex };
}
