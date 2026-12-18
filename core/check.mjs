// Checks every signature of a v7 transaction, from the transaction bytes and the coins it spends.
// It covers the two common shapes: a legacy pay-to-public-key-hash input signed with ECDSA, and a Bonsai
// single-key input. Anything else is reported as "not evaluated", never as valid.

import { secp256k1 } from "@noble/curves/secp256k1";
import { signatureDigest, txidDigest } from "./v7.mjs";
import { verify as bonsaiVerify, SIGNATURE_BYTES } from "./bonsai.mjs";
import { pushes, isMinimal, commitment, singleKeyOf, p2pkhHashOf, hash160 } from "./script.mjs";
import { ascii, equal, hex } from "./bytes.mjs";

export const PQ_CONTEXT = ascii("ZcashT");

function checkLegacy(tx, spent, index) {
  const coin = spent.legacy[index], auth = tx.transparentAuth.inputs[index];
  const target = p2pkhHashOf(coin.script);
  if (!target) return { kind: "legacy", index, verdict: "not evaluated", why: "the spent output is not pay-to-public-key-hash" };
  const items = pushes(auth.script);
  if (!items || items.length !== 2) return { kind: "legacy", index, verdict: "invalid", why: "the input script is not a signature and a public key" };
  const [sig, pub] = items;
  if (!equal(hash160(pub), target)) return { kind: "legacy", index, verdict: "invalid", why: "the public key does not hash to the spent output" };
  if (sig[sig.length - 1] !== 0x01) return { kind: "legacy", index, verdict: "invalid", why: "the hash type is not SIGHASH_ALL" };
  if (auth.sighashInfo.length !== 1 || auth.sighashInfo[0] !== 0) return { kind: "legacy", index, verdict: "not evaluated", why: "unknown sighash variant" };
  const digest = signatureDigest(tx, spent, { kind: "legacy", index });
  let ok = false;
  try { ok = secp256k1.verify(secp256k1.Signature.fromDER(hex(sig.subarray(0, sig.length - 1))), digest, pub, { lowS: false, prehash: false }); } catch { ok = false; }
  return { kind: "legacy", index, verdict: ok ? "valid" : "invalid", scheme: "ECDSA secp256k1", digest: hex(digest), signatureBytes: sig.length };
}

function checkBonsai(tx, spent, index) {
  const coin = spent.pq[index], auth = tx.transparentAuth.pqInputs[index];
  const base = { kind: "bonsai", index };
  if (coin.format !== 0 || coin.scheme !== 1) return { ...base, verdict: "not evaluated", why: "unknown format or scheme" };
  if (auth.sighashInfo.length !== 1 || auth.sighashInfo[0] !== 0) return { ...base, verdict: "invalid", why: "a PQ input must use sighash variant 0" };
  const items = pushes(auth.script);
  if (!items || !items.length || !isMinimal(auth.script, items)) return { ...base, verdict: "invalid", why: "the input script is not a list of minimal pushes" };
  const body = items[items.length - 1];
  if (!equal(commitment(body), coin.commitment)) return { ...base, verdict: "invalid", why: "the body does not hash to the commitment of the spent coin" };
  const key = singleKeyOf(body);
  if (!key || items.length !== 2) return { ...base, verdict: "not evaluated", why: "the body is not a single-key body", commitmentMatches: true, bodyBytes: body.length };
  const signature = items[0];
  if (signature.length !== SIGNATURE_BYTES) return { ...base, verdict: "invalid", why: "the signature is not 7,812 bytes" };
  const digest = signatureDigest(tx, spent, { kind: "pq", index });
  const ok = bonsaiVerify(key, digest, signature, PQ_CONTEXT);
  return { ...base, verdict: ok ? "valid" : "invalid", scheme: "Bonsai (ZPQ-B2SB-160)", digest: hex(digest), publicKey: hex(key), signatureBytes: signature.length, commitmentMatches: true };
}

// spent = { legacy: [{ value, script }], pq: [{ value, format, scheme, commitment }] }, one coin per input, in input order.
export function checkSignatures(tx, spent) {
  const t = tx.transparent;
  if (!t) return { inputs: [], allValid: false, why: "no transparent bundle" };
  if (!txidDigest(tx)) {
    const why = "the transaction also has a shielded or coinbase bundle, which this verifier cannot hash";
    return { inputs: [...t.inputs.map((_, index) => ({ kind: "legacy", index, verdict: "not evaluated", why })), ...t.pqInputs.map((_, index) => ({ kind: "bonsai", index, verdict: "not evaluated", why }))], allValid: false, why };
  }
  const inputs = [
    ...t.inputs.map((_, i) => checkLegacy(tx, spent, i)),
    ...t.pqInputs.map((_, i) => checkBonsai(tx, spent, i)),
  ];
  return { inputs, allValid: inputs.length > 0 && inputs.every((x) => x.verdict === "valid") };
}

// Total in minus total out must be the fee the transaction declares.
export function checkBalance(tx, spent) {
  const t = tx.transparent;
  const sum = (list) => list.reduce((n, c) => n + BigInt(c.value), 0n);
  const delta = sum(spent.legacy) + sum(spent.pq) - sum(t.outputs) - sum(t.pqOutputs);
  const declared = tx.deltas.find((d) => d.type === 0)?.value ?? 0n;
  return { transparentDeltaZat: delta.toString(), declaredZat: declared.toString(), matches: delta === declared };
}
