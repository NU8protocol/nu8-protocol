// Writes a v7 transaction: picks the outputs from the destination addresses, computes the ZIP 317 fee,
// signs each input (ECDSA for a legacy coin, Bonsai for a post-quantum coin) and checks its own work
// with the same verifier that reads mainnet transactions.

import { secp256k1 } from "@noble/curves/secp256k1";
import { V7_HEADER, V7_GROUP, BRANCH_NU8, BUNDLE, SIGHASH_INFO_V0, encode, decode, txid, signatureDigest } from "./v7.mjs";
import { sign as bonsaiSign } from "./bonsai.mjs";
import { push, singleKeyInputScript, singleKeyCommitment, p2pkhScript, p2pkhHashOf, hash160, SINGLE_KEY_INPUT_SCRIPT_BYTES } from "./script.mjs";
import { readAddress } from "./address.mjs";
import { checkSignatures, checkBalance, PQ_CONTEXT } from "./check.mjs";
import { bytes, concat, hex, unhex, reversed, equal, compactSize } from "./bytes.mjs";

export const MARGINAL_FEE = 1000n, GRACE_ACTIONS = 2;
export const LEGACY_INPUT_BYTES = 151;           // the largest pay-to-public-key-hash input in v7
export const BONSAI_INPUT_BYTES = 36 + 4 + 2 + 3 + SINGLE_KEY_INPUT_SCRIPT_BYTES;   // 7,903
export const DUST_LEGACY = 54n, DUST_BONSAI = 57n;
export const DEFAULT_EXPIRY_DELTA = 40;

// ZIP 317 revision 3, transparent part.
export function conventionalFee({ legacyInputs = 0, bonsaiInputs = 0, legacyOutputBytes = 0, bonsaiOutputs = 0 }) {
  const inputTerm = Math.ceil((5 * legacyInputs * LEGACY_INPUT_BYTES + bonsaiInputs * BONSAI_INPUT_BYTES) / 800);
  const outputTerm = Math.ceil((legacyOutputBytes + 42 * bonsaiOutputs) / 34);
  return MARGINAL_FEE * BigInt(Math.max(GRACE_ACTIONS, inputTerm, outputTerm));
}

// An address becomes an output: a 42-byte Bonsai output for a tu1 address, a script for a t address.
export function outputFor(address, value, network = "mainnet") {
  const a = typeof address === "string" ? readAddress(address) : address;
  if (!a.ok) throw new Error(a.reason);
  if (a.network !== network) throw new Error("That address is for " + a.network + ", not " + network + ".");
  if (a.bonsai) {
    if (!a.bonsai.known) throw new Error("This address uses a post-quantum scheme this code does not know.");
    return { kind: "pq", value: BigInt(value), format: 0, scheme: a.bonsai.scheme, commitment: unhex(a.bonsai.commitment) };
  }
  if (a.kind === "transparent") return { kind: "legacy", value: BigInt(value), script: unhex(a.script) };
  throw new Error("This address has no transparent or post-quantum receiver: a transparent transaction cannot pay it.");
}

// coins: [{ kind: "legacy", txid, index, value, script } | { kind: "pq", txid, index, value, commitment, scheme, format }]
// pay:   [{ address, value }]; with sweep, the single destination gets everything minus the fee.
// change: an address for what is left, or null to refuse a transaction that leaves change.
export function plan({ coins, pay, change = null, sweep = false, height, network = "mainnet", branchId = BRANCH_NU8, expiryDelta = DEFAULT_EXPIRY_DELTA, lockTime = 0 }) {
  if (!coins.length) throw new Error("No coin to spend.");
  if (!pay.length) throw new Error("No destination.");
  const legacy = coins.filter((c) => c.kind === "legacy"), pq = coins.filter((c) => c.kind === "pq");
  const total = coins.reduce((n, c) => n + BigInt(c.value), 0n);
  let outputs = pay.map((p) => outputFor(p.address, sweep ? 0n : p.value, network));
  if (sweep && outputs.length !== 1) throw new Error("A sweep has one destination.");
  const feeOf = (list) => conventionalFee({
    legacyInputs: legacy.length, bonsaiInputs: pq.length,
    legacyOutputBytes: list.filter((o) => o.kind === "legacy").reduce((n, o) => n + 8 + compactSize(o.script.length).length + o.script.length, 0),
    bonsaiOutputs: list.filter((o) => o.kind === "pq").length,
  });
  let fee = feeOf(outputs);
  if (sweep) {
    if (total <= fee) throw new Error("These coins do not cover the fee.");
    outputs[0].value = total - fee;
  } else {
    const spend = outputs.reduce((n, o) => n + o.value, 0n);
    let left = total - spend - fee;
    if (left < 0n) throw new Error("These coins do not cover the amount and the fee.");
    if (left > 0n) {
      if (!change) throw new Error("This would leave change and no change address was given.");
      const withChange = [...outputs, outputFor(change, 0n, network)];
      const feeWith = feeOf(withChange);
      left = total - spend - feeWith;
      const dust = withChange[withChange.length - 1].kind === "pq" ? DUST_BONSAI : DUST_LEGACY;
      if (left >= dust) { withChange[withChange.length - 1].value = left; outputs = withChange; fee = feeWith; }
      else fee = total - spend;                    // too small to be an output: it goes to the fee
    }
  }
  for (const o of outputs) if (o.value < (o.kind === "pq" ? DUST_BONSAI : DUST_LEGACY)) throw new Error("An output would be dust.");
  const input = (c) => ({ hash: reversed(unhex(c.txid)), index: c.index, sequence: 0xffffffff });
  const tx = {
    header: V7_HEADER, group: V7_GROUP, branchId, expiryHeight: height + expiryDelta,
    deltas: [{ type: BUNDLE.transparent, variant: 0, value: fee }, { type: BUNDLE.fee, variant: 0, value: -fee }],
    effects: [], auths: [],
    transparent: {
      inputs: legacy.map(input),
      outputs: outputs.filter((o) => o.kind === "legacy").map((o) => ({ value: o.value, script: o.script })),
      pqInputs: pq.map(input),
      pqOutputs: outputs.filter((o) => o.kind === "pq").map((o) => ({ value: o.value, format: o.format, scheme: o.scheme, commitment: o.commitment })),
      lockTime,
    },
    transparentAuth: { inputs: legacy.map(() => ({ sighashInfo: Uint8Array.of(0), script: new Uint8Array(0) })), pqInputs: pq.map(() => ({ sighashInfo: Uint8Array.of(0), script: new Uint8Array(0) })) },
  };
  const spent = {
    legacy: legacy.map((c) => ({ value: BigInt(c.value), script: bytes(c.script) })),
    pq: pq.map((c) => ({ value: BigInt(c.value), format: c.format ?? 0, scheme: c.scheme ?? 1, commitment: bytes(c.commitment) })),
  };
  return { tx, spent, fee, total, outputs };
}

// keys: { transit?: { privateKey, publicKey }, bonsai?: { secret, publicSeed, publicKey, topLeaves } }
export function signAll({ tx, spent }, keys) {
  const t = tx.transparent;
  t.inputs.forEach((_, index) => {
    const k = keys.transit;
    if (!k) throw new Error("A legacy coin is spent and no transparent key was given.");
    const target = p2pkhHashOf(spent.legacy[index].script);
    if (!target || !equal(target, hash160(k.publicKey))) throw new Error("The transparent key does not own input " + index + ".");
    const digest = signatureDigest(tx, spent, { kind: "legacy", index });
    const der = secp256k1.sign(digest, k.privateKey, { lowS: true, prehash: false }).toDERRawBytes();
    tx.transparentAuth.inputs[index] = { sighashInfo: Uint8Array.of(0), script: concat(push(concat(der, Uint8Array.of(0x01))), push(k.publicKey)) };
  });
  t.pqInputs.forEach((_, index) => {
    const k = keys.bonsai;
    if (!k) throw new Error("A Bonsai coin is spent and no Bonsai key was given.");
    if (!equal(singleKeyCommitment(k.publicKey), spent.pq[index].commitment)) throw new Error("The Bonsai key does not own input " + index + ".");
    const digest = signatureDigest(tx, spent, { kind: "pq", index });
    const { signature } = bonsaiSign(k.secret, k.publicSeed, digest, PQ_CONTEXT, k.topLeaves);
    tx.transparentAuth.pqInputs[index] = { sighashInfo: Uint8Array.of(0), script: singleKeyInputScript(signature, k.publicKey) };
  });
  const raw = encode(tx);
  // Read it back the way a stranger would, and refuse to hand out anything that does not verify.
  const again = decode(raw), checks = checkSignatures(again, spent), balance = checkBalance(again, spent);
  if (!checks.allValid || !balance.matches) throw new Error("The transaction failed its own verification and was not released.");
  return { raw, hex: hex(raw), txid: txid(again), bytes: raw.length, checks, balance };
}

export { SIGHASH_INFO_V0 };
