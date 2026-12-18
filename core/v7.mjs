// Zcash v7 transactions (ZIP 248), transparent bundle with post-quantum inputs and outputs (ZIP 273).
// Decode, encode, transaction id, authorizing digest and the variant 0 signature digest.
// Other bundles (Sapling, Orchard, Ironwood, coinbase) are carried as opaque bytes: a transaction
// that has one can be decoded, but its id cannot be recomputed here.

import { blake2b } from "@noble/hashes/blake2b";
import { Reader, concat, compactSize, u8, u16le, u32le, i64le, hex, bytes, reversed, ascii } from "./bytes.mjs";

export const V7_HEADER = 0x80000007;
export const V7_GROUP = 0x8787a320;
export const BRANCH_NU8 = 0x42e13092;
export const BUNDLE = { transparent: 0, coinbase: 1, sapling: 2, orchard: 3, ironwood: 4, fee: 5, nsm: 6 };
export const BUNDLE_NAME = ["transparent", "coinbase", "sapling", "orchard", "ironwood", "fee", "zip233"];
export const PQ_OUTPUT_BYTES = 42;
export const SIGHASH_INFO_V0 = Uint8Array.of(1, 0);   // sizeSighashInfo = 1, sighashVariant = 0

const H = (person, data) => blake2b(data, { dkLen: 32, personalization: typeof person === "string" ? ascii(person) : person });

// ---------------------------------------------------------------- decode

function readInputs(r) {
  const n = r.compact(), out = [];
  for (let i = 0; i < n; i++) out.push({ hash: r.take(32).slice(), index: r.u32(), sequence: r.u32() });
  return out;
}

function decodeTransparentEffects(data) {
  const r = new Reader(data);
  const inputs = readInputs(r);
  const outputs = [];
  for (let n = r.compact(), i = 0; i < n; i++) outputs.push({ value: r.i64(), script: r.bytes().slice() });
  const pqInputs = readInputs(r);
  const pqOutputs = [];
  for (let n = r.compact(), i = 0; i < n; i++) pqOutputs.push({ value: r.i64(), format: r.u8(), scheme: r.u8(), commitment: r.take(32).slice() });
  if (pqInputs.some((x) => x.index === 0xffffffff && x.hash.every((b) => b === 0))) throw new Error("PQ input spends the null outpoint");
  if (!inputs.length && !outputs.length && !pqInputs.length && !pqOutputs.length) throw new Error("empty transparent bundle");
  const lockTime = inputs.length + pqInputs.length > 0 ? r.u32() : null;
  r.end();
  return { inputs, outputs, pqInputs, pqOutputs, lockTime };
}

function decodeTransparentAuth(data, effects) {
  const r = new Reader(data);
  const one = () => {
    const info = r.bytes().slice();
    if (!info.length) throw new Error("empty sighashInfo");
    if (info[0] === 0 && info.length !== 1) throw new Error("sighash variant 0 with associated data");
    return { sighashInfo: info, script: r.bytes().slice() };
  };
  const inputs = effects.inputs.map(one), pqInputs = effects.pqInputs.map(one);
  r.end();
  return { inputs, pqInputs };
}

export function decode(raw) {
  const r = new Reader(bytes(raw));
  const header = r.u32(), group = r.u32();
  if (header !== V7_HEADER || group !== V7_GROUP) throw new Error("not a v7 transaction");
  const tx = { header, group, branchId: r.u32(), expiryHeight: r.u32(), deltas: [], effects: [], auths: [] };
  const ordered = (list, type) => { if (list.length && list[list.length - 1].type >= type) throw new Error("bundles out of order"); };
  for (let n = r.compact(), i = 0; i < n; i++) {
    const type = r.compact(), variant = r.compact(), value = r.i64();
    if (value === 0n) throw new Error("zero value pool delta");
    ordered(tx.deltas, type);
    tx.deltas.push({ type, variant, value });
  }
  for (const list of [tx.effects, tx.auths]) {
    for (let n = r.compact(), i = 0; i < n; i++) {
      const type = r.compact(), variant = r.compact(), data = r.bytes().slice();
      ordered(list, type);
      list.push({ type, variant, data });
    }
  }
  r.end();
  const variants = new Map();
  for (const e of [...tx.deltas, ...tx.effects, ...tx.auths]) {
    if (variants.has(e.type) && variants.get(e.type) !== e.variant) throw new Error("bundle variants disagree");
    variants.set(e.type, e.variant);
  }
  for (const a of tx.auths) if (!tx.effects.some((e) => e.type === a.type)) throw new Error("authorizing data without effecting data");
  const te = tx.effects.find((e) => e.type === BUNDLE.transparent && e.variant === 0);
  if (te) {
    tx.transparent = decodeTransparentEffects(te.data);
    const ta = tx.auths.find((e) => e.type === BUNDLE.transparent);
    const needsAuth = tx.transparent.inputs.length + tx.transparent.pqInputs.length > 0;
    if (needsAuth !== !!ta) throw new Error("transparent authorizing data does not match the inputs");
    if (ta) tx.transparentAuth = decodeTransparentAuth(ta.data, tx.transparent);
  }
  return tx;
}

// ---------------------------------------------------------------- encode

const encInputs = (list) => concat(compactSize(list.length), list.map((x) => concat(x.hash, u32le(x.index), u32le(x.sequence))));
const encPqOutput = (o) => concat(i64le(o.value), u8(o.format), u8(o.scheme), o.commitment);
const encOutput = (o) => concat(i64le(o.value), compactSize(o.script.length), o.script);
const encAuth = (a) => concat(compactSize(a.sighashInfo.length), a.sighashInfo, compactSize(a.script.length), a.script);

export function encodeTransparentEffects(t) {
  return concat(
    encInputs(t.inputs),
    compactSize(t.outputs.length), t.outputs.map(encOutput),
    encInputs(t.pqInputs),
    compactSize(t.pqOutputs.length), t.pqOutputs.map(encPqOutput),
    t.inputs.length + t.pqInputs.length > 0 ? u32le(t.lockTime ?? 0) : new Uint8Array(0),
  );
}

export const encodeTransparentAuth = (a) => concat(a.inputs.map(encAuth), a.pqInputs.map(encAuth));

// Writes the transparent bundles back into their opaque slots, then serializes the whole transaction.
export function encode(tx) {
  const effects = tx.effects.filter((e) => e.type !== BUNDLE.transparent);
  const auths = tx.auths.filter((e) => e.type !== BUNDLE.transparent);
  if (tx.transparent) effects.push({ type: 0, variant: 0, data: encodeTransparentEffects(tx.transparent) });
  if (tx.transparentAuth && tx.transparent.inputs.length + tx.transparent.pqInputs.length > 0) auths.push({ type: 0, variant: 0, data: encodeTransparentAuth(tx.transparentAuth) });
  const byType = (a, b) => a.type - b.type;
  const bundle = (e) => concat(compactSize(e.type), compactSize(e.variant), compactSize(e.data.length), e.data);
  return concat(
    u32le(tx.header ?? V7_HEADER), u32le(tx.group ?? V7_GROUP), u32le(tx.branchId), u32le(tx.expiryHeight),
    compactSize(tx.deltas.length), [...tx.deltas].sort(byType).map((d) => concat(compactSize(d.type), compactSize(d.variant), i64le(d.value))),
    compactSize(effects.length), effects.sort(byType).map(bundle),
    compactSize(auths.length), auths.sort(byType).map(bundle),
  );
}

// ---------------------------------------------------------------- digests

function transparentEffectsDigest(t) {
  return H("ZTxIdTranspaH_v7", concat(
    H("ZTxIdPrevoutHash", concat(t.inputs.map((x) => concat(x.hash, u32le(x.index))))),
    H("ZTxIdSequencHash", concat(t.inputs.map((x) => u32le(x.sequence)))),
    H("ZTxIdOutputsHash", concat(t.outputs.map(encOutput))),
    H("ZTxIdPqTrnspHash", concat(encInputs(t.pqInputs), compactSize(t.pqOutputs.length), t.pqOutputs.map(encPqOutput))),
    t.inputs.length + t.pqInputs.length > 0 ? u32le(t.lockTime ?? 0) : new Uint8Array(0),
  ));
}

// The 32-byte digest the transaction id is made of, or null when a bundle this module cannot hash is present.
export function txidDigest(tx) {
  // The transparent bundle is hashed from its decoded form, so a transaction being built has an id too.
  if (tx.effects.some((e) => e.type !== BUNDLE.transparent || e.variant !== 0)) return null;
  const tagged = tx.transparent ? [concat(compactSize(0), compactSize(0), transparentEffectsDigest(tx.transparent))] : [];
  const header = H("ZTxIdHeadersH_v7", concat(u32le(tx.header ?? V7_HEADER), u32le(tx.group ?? V7_GROUP), u32le(tx.branchId), u32le(tx.expiryHeight)));
  const deltas = H("ZTxIdVPDeltaHash", concat([...tx.deltas].sort((a, b) => a.type - b.type).map((d) => concat(compactSize(d.type), compactSize(d.variant), i64le(d.value)))));
  const effects = H("ZTxIdEffBnd_Hash", concat(tagged));
  return H(concat(ascii("ZcashTxHash_"), u32le(tx.branchId)), concat(header, deltas, effects));
}

// Transaction ids are shown byte-reversed, as in Bitcoin.
export const txid = (tx) => { const d = txidDigest(tx); return d ? hex(reversed(d)) : null; };

export function authDigest(tx) {
  if (tx.auths.some((a) => a.type !== BUNDLE.transparent || a.variant !== 0)) return null;
  const tagged = [], ta = tx.transparentAuth, t = tx.transparent;
  if (t && ta && t.inputs.length + t.pqInputs.length > 0) {
    const pq = H("ZTxAuthPqTrnHash", concat(ta.pqInputs.map(encAuth)));
    tagged.push(concat(compactSize(0), compactSize(0), H("ZTxAuthTransH_v7", concat(ta.inputs.map(encAuth), pq))));
  }
  return hex(reversed(H(concat(ascii("ZTxAuthHash_"), u32le(tx.branchId)), H("ZTxAuthBnd__Hash", concat(tagged)))));
}

// spent = { legacy: [{ value, script }] in input order, pq: [{ value, format, scheme, commitment }] in PQ input order }
// which = { kind: "legacy" | "pq", index }
export function signatureDigest(tx, spent, which) {
  const id = txidDigest(tx);
  if (!id) throw new Error("this transaction has a bundle that cannot be hashed here");
  const t = tx.transparent;
  if (spent.legacy.length !== t.inputs.length || spent.pq.length !== t.pqInputs.length) throw new Error("one spent coin per input is required");
  let context;
  if (which.kind === "legacy") {
    const input = t.inputs[which.index], coin = spent.legacy[which.index];
    context = concat(input.hash, u32le(input.index), i64le(coin.value), compactSize(coin.script.length), coin.script, u32le(input.sequence), u16le(which.index));
  } else {
    const input = t.pqInputs[which.index], coin = spent.pq[which.index];
    context = concat(ascii("ZTxPqSigContext_"), input.hash, u32le(input.index), i64le(coin.value), u8(coin.format), u8(coin.scheme), coin.commitment, u32le(input.sequence), u16le(which.index));
  }
  return H("ZcashSigHash_v7_", concat(
    u8(0), id,
    H("ZTxTrAmountsHash", concat(spent.legacy.map((c) => i64le(c.value)))),
    H("ZTxTrScriptsHash", concat(spent.legacy.map((c) => concat(compactSize(c.script.length), c.script)))),
    H("ZTxPqSpentOutHsh", concat(spent.pq.map(encPqOutput))),
    compactSize(0), compactSize(0), context,
  ));
}

// ---------------------------------------------------------------- views

export const fee = (tx) => { const d = tx.deltas.find((x) => x.type === BUNDLE.fee); return d ? -d.value : 0n; };

// What a reader wants to see: plain JSON, amounts in zatoshis as strings.
export function describe(tx) {
  const t = tx.transparent, id = txid(tx);
  const outpoint = (x) => ({ txid: hex(reversed(x.hash)), index: x.index, sequence: x.sequence });
  return {
    txid: id,
    version: 7,
    branchId: tx.branchId.toString(16).padStart(8, "0"),
    nu8: tx.branchId === BRANCH_NU8,
    expiryHeight: tx.expiryHeight,
    feeZat: fee(tx).toString(),
    valuePoolDeltas: tx.deltas.map((d) => ({ bundle: BUNDLE_NAME[d.type] ?? "unknown " + d.type, valueZat: d.value.toString() })),
    bundles: tx.effects.map((e) => BUNDLE_NAME[e.type] ?? "unknown " + e.type),
    legacyInputs: t ? t.inputs.map(outpoint) : [],
    legacyOutputs: t ? t.outputs.map((o, n) => ({ n, valueZat: o.value.toString(), script: hex(o.script) })) : [],
    bonsaiInputs: t ? t.pqInputs.map(outpoint) : [],
    bonsaiOutputs: t ? t.pqOutputs.map((o, j) => ({ n: t.outputs.length + j, valueZat: o.value.toString(), format: o.format, scheme: o.scheme, commitment: hex(o.commitment) })) : [],
    lockTime: t ? t.lockTime : null,
  };
}
