// Reads a Bitcoin mainnet address, so that a launch paid in BTC always has somewhere real to be refunded.
// Legacy (1…), script (3…), SegWit (bc1q…) and Taproot (bc1p…), each with its checksum. No network, no keys.

import { sha256 } from "@noble/hashes/sha256";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function base58(text) {
  let n = 0n;
  for (const c of text) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const body = [];
  while (n > 0n) { body.unshift(Number(n & 255n)); n >>= 8n; }
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}

function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i];
  }
  return chk >>> 0;
}

// Five-bit groups back to bytes; the padding must be zeros and shorter than a group.
function toBytes(groups) {
  let acc = 0, bits = 0;
  const out = [];
  for (const g of groups) { acc = (acc << 5) | g; bits += 5; while (bits >= 8) { bits -= 8; out.push((acc >>> bits) & 255); } acc &= (1 << bits) - 1; }
  return bits >= 5 || acc !== 0 ? null : Uint8Array.from(out);
}

const no = (reason) => ({ ok: false, reason });
const HELP = "Give a Bitcoin mainnet address: it starts with bc1, 1 or 3.";

export function readBitcoinAddress(input) {
  const text = String(input ?? "").trim();
  if (text.length < 26 || text.length > 90) return no(HELP);
  const lower = text.toLowerCase();

  if (lower.startsWith("bc1")) {
    if (text !== lower && text !== text.toUpperCase()) return no("That Bitcoin address mixes upper and lower case.");
    const data = [];
    for (const c of lower.slice(3)) { const i = B32.indexOf(c); if (i < 0) return no("That is not a Bitcoin address."); data.push(i); }
    if (data.length < 7) return no("That is not a Bitcoin address.");
    const sum = polymod([3, 3, 0, 2, 3, ...data]);          // the prefix "bc", expanded
    const version = data[0], program = toBytes(data.slice(1, -6));
    if (!program) return no("That is not a Bitcoin address.");
    if (version === 0 && sum === 1 && (program.length === 20 || program.length === 32)) return { ok: true, network: "mainnet", kind: program.length === 20 ? "p2wpkh" : "p2wsh", address: lower };
    if (version === 1 && sum === 0x2bc830a3 && program.length === 32) return { ok: true, network: "mainnet", kind: "p2tr", address: lower };
    return no("That Bitcoin address does not pass its checksum. Check each character.");
  }
  if (/^(tb1|bcrt1)/.test(lower) || /^[mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(text)) return no("That is a Bitcoin test address. " + HELP);
  if (text[0] !== "1" && text[0] !== "3") return no(HELP);

  const raw = base58(text);
  if (!raw || raw.length !== 25) return no("That is not a Bitcoin address.");
  const check = sha256(sha256(raw.subarray(0, 21)));
  for (let i = 0; i < 4; i++) if (check[i] !== raw[21 + i]) return no("That Bitcoin address does not pass its checksum. Check each character.");
  if (raw[0] === 0x00) return { ok: true, network: "mainnet", kind: "p2pkh", address: text };
  if (raw[0] === 0x05) return { ok: true, network: "mainnet", kind: "p2sh", address: text };
  return no(HELP);
}
