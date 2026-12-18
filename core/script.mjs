// Scripts: the pushes of an input script, the single-key Bonsai body (ZIP 273) and pay-to-public-key-hash.

import { blake2b } from "@noble/hashes/blake2b";
import { sha256 } from "@noble/hashes/sha256";
import { ripemd160 } from "@noble/hashes/ripemd160";
import { concat, ascii, equal } from "./bytes.mjs";

export const OP_CHECKPQSIG = 0xba;
export const SINGLE_KEY_BODY_BYTES = 42;
export const SINGLE_KEY_INPUT_SCRIPT_BYTES = 7858;

export const hash160 = (b) => ripemd160(sha256(b));

// The shortest push of an item, as consensus requires in a PQ input script.
export function push(item) {
  const n = item.length;
  if (n === 0) return Uint8Array.of(0x00);
  if (n === 1 && item[0] >= 1 && item[0] <= 16) return Uint8Array.of(0x50 + item[0]);
  if (n === 1 && item[0] === 0x81) return Uint8Array.of(0x4f);
  if (n <= 75) return concat(Uint8Array.of(n), item);
  if (n <= 255) return concat(Uint8Array.of(0x4c, n), item);
  if (n <= 65535) return concat(Uint8Array.of(0x4d, n & 255, n >> 8), item);
  return concat(Uint8Array.of(0x4e, n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24), item);
}

// Reads a script made only of pushes. Returns the pushed items, or null if anything else is in it.
export function pushes(script) {
  const out = [];
  let at = 0;
  const take = (n) => { if (at + n > script.length) throw new Error("truncated push"); const v = script.subarray(at, at + n); at += n; return v; };
  try {
    while (at < script.length) {
      const op = script[at++];
      let item;
      if (op === 0x00) item = new Uint8Array(0);
      else if (op <= 75) item = take(op);
      else if (op === 0x4c) item = take(take(1)[0]);
      else if (op === 0x4d) { const l = take(2); item = take(l[0] | (l[1] << 8)); }
      else if (op === 0x4e) { const l = take(4); item = take((l[0] | (l[1] << 8) | (l[2] << 16) | (l[3] << 24)) >>> 0); }
      else if (op === 0x4f) item = Uint8Array.of(0x81);
      else if (op >= 0x51 && op <= 0x60) item = Uint8Array.of(op - 0x50);
      else return null;
      out.push(item);
    }
  } catch { return null; }
  return out;
}

export const isMinimal = (script, items) => equal(script, concat(items.map(push)));

// ---------------------------------------------------------------- Bonsai, single key

export function singleKeyBody(publicKey) {
  if (publicKey.length !== 40) throw new Error("a Bonsai public key is 40 bytes");
  return concat(Uint8Array.of(0x28), publicKey, Uint8Array.of(OP_CHECKPQSIG));
}

export const commitment = (body) => blake2b(body, { dkLen: 32, personalization: ascii("ZcashIP273Script") });
export const singleKeyCommitment = (publicKey) => commitment(singleKeyBody(publicKey));

export function singleKeyOf(body) {
  return body.length === SINGLE_KEY_BODY_BYTES && body[0] === 0x28 && body[41] === OP_CHECKPQSIG ? body.subarray(1, 41) : null;
}

export const singleKeyInputScript = (signature, publicKey) => concat(push(signature), push(singleKeyBody(publicKey)));

// ---------------------------------------------------------------- legacy pay-to-public-key-hash

export const p2pkhScript = (pubkeyHash) => concat(Uint8Array.of(0x76, 0xa9, 0x14), pubkeyHash, Uint8Array.of(0x88, 0xac));

export function p2pkhHashOf(script) {
  return script.length === 25 && script[0] === 0x76 && script[1] === 0xa9 && script[2] === 0x14 && script[23] === 0x88 && script[24] === 0xac ? script.subarray(3, 23) : null;
}

export function p2shHashOf(script) {
  return script.length === 23 && script[0] === 0xa9 && script[1] === 0x14 && script[22] === 0x87 ? script.subarray(2, 22) : null;
}
