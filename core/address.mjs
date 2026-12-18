// Zcash addresses: transparent (t1, t3), unified (u1) and the two NU8 forms of ZIP 316 revision 2:
// zu1 (shielded receivers only) and tu1 (may carry the post-quantum Bonsai receiver, typecode 0x04).

import { blake2b } from "@noble/hashes/blake2b";
import { sha256 } from "@noble/hashes/sha256";
import { concat, ascii, equal, hex, bytes as toBytes } from "./bytes.mjs";
import { p2pkhScript } from "./script.mjs";

export const NETWORKS = {
  mainnet: { p2pkh: [0x1c, 0xb8], p2sh: [0x1c, 0xbd], suffix: "", coinType: 133 },
  testnet: { p2pkh: [0x1d, 0x25], p2sh: [0x1c, 0xba], suffix: "test", coinType: 1 },
};
export const TYPECODE = { p2pkh: 0, p2sh: 1, sapling: 2, orchard: 3, bonsai: 4 };
const NAME = ["p2pkh", "p2sh", "sapling", "orchard", "bonsai"];
const LENGTH = { 0: 20, 1: 20, 2: 43, 3: 43, 4: 33 };

// ---------------------------------------------------------------- base58check

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58(data) {
  let n = 0n;
  for (const b of data) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of data) { if (b) break; out = "1" + out; }
  return out;
}

function unbase58(text) {
  let n = 0n;
  for (const c of text) { const i = B58.indexOf(c); if (i < 0) throw new Error("bad character"); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of text) { if (c !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}

const check = (payload) => sha256(sha256(payload)).subarray(0, 4);

export function transparentAddress(hash20, kind = "p2pkh", network = "mainnet") {
  const payload = concat(Uint8Array.from(NETWORKS[network][kind]), hash20);
  return base58(concat(payload, check(payload)));
}

// ---------------------------------------------------------------- bech32m and F4Jumble

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l", BECH32M = 0x2bc830a3;

function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]; }
  return chk >>> 0;
}
const expand = (hrp) => [...[...hrp].map((c) => c.charCodeAt(0) >>> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];

function bech32mEncode(hrp, data) {
  const five = [];
  let acc = 0, bits = 0;
  for (const b of data) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; five.push((acc >>> bits) & 31); } acc &= (1 << bits) - 1; }
  if (bits) five.push((acc << (5 - bits)) & 31);
  const pm = polymod([...expand(hrp), ...five, 0, 0, 0, 0, 0, 0]) ^ BECH32M;
  const sum = [0, 1, 2, 3, 4, 5].map((i) => (pm >>> (5 * (5 - i))) & 31);
  return hrp + "1" + [...five, ...sum].map((v) => CHARSET[v]).join("");
}

function bech32mDecode(text) {
  const s = String(text).trim();
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) throw new Error("mixed case");
  const t = s.toLowerCase(), at = t.lastIndexOf("1");
  if (at < 1 || at + 7 > t.length) throw new Error("no separator");
  const hrp = t.slice(0, at), data = [...t.slice(at + 1)].map((c) => { const i = CHARSET.indexOf(c); if (i < 0) throw new Error("bad character"); return i; });
  if (polymod([...expand(hrp), ...data]) !== BECH32M) throw new Error("bad checksum");
  const out = [];
  let acc = 0, bits = 0;
  for (const v of data.slice(0, -6)) { acc = (acc << 5) | v; bits += 5; while (bits >= 8) { bits -= 8; out.push((acc >>> bits) & 255); } acc &= (1 << bits) - 1; }
  if (bits >= 5 || acc) throw new Error("bad padding");
  return { hrp, data: Uint8Array.from(out) };
}

const personal = (tag, tail) => { const p = new Uint8Array(16); p.set(ascii(tag)); p.set(tail, 13); return p; };
const xor = (a, b) => a.map((v, i) => v ^ b[i]);
function jumbleParts(length) {
  const lL = Math.min(64, Math.floor(length / 2)), lR = length - lL;
  const H = (i, u) => blake2b(u, { dkLen: lL, personalization: personal("UA_F4Jumble_H", [i, 0, 0]) });
  const G = (i, u) => { const out = new Uint8Array(Math.ceil(lR / 64) * 64); for (let j = 0; j * 64 < lR; j++) out.set(blake2b(u, { dkLen: 64, personalization: personal("UA_F4Jumble_G", [i, j & 255, j >>> 8]) }), j * 64); return out.subarray(0, lR); };
  return { lL, H, G };
}
function f4jumble(m) {
  const { lL, H, G } = jumbleParts(m.length), a = m.subarray(0, lL), b = m.subarray(lL);
  const x = xor(b, G(0, a)), y = xor(a, H(0, x)), d = xor(x, G(1, y)), c = xor(y, H(1, d));
  return concat(c, d);
}
function f4jumbleInv(m) {
  const { lL, H, G } = jumbleParts(m.length), c = m.subarray(0, lL), d = m.subarray(lL);
  const y = xor(c, H(1, d)), x = xor(d, G(1, y)), a = xor(y, H(0, x)), b = xor(x, G(0, a));
  return concat(a, b);
}

// ---------------------------------------------------------------- unified addresses

const padding = (hrp) => { const p = new Uint8Array(16); p.set(ascii(hrp)); return p; };

// receivers: [{ type: 0..4 | name, data }]. prefix: "u", "zu" or "tu".
export function unifiedAddress(prefix, receivers, network = "mainnet") {
  const hrp = prefix + NETWORKS[network].suffix;
  const items = receivers.map((r) => ({ type: typeof r.type === "string" ? TYPECODE[r.type] : r.type, data: toBytes(r.data) })).sort((a, b) => a.type - b.type);
  for (const it of items) if (LENGTH[it.type] !== undefined && it.data.length !== LENGTH[it.type]) throw new Error("wrong receiver length");
  if (prefix !== "tu" && items.some((it) => it.type === 4 || (prefix === "zu" && it.type < 2))) throw new Error("this prefix cannot carry that receiver");
  return bech32mEncode(hrp, f4jumble(concat(items.map((it) => concat(Uint8Array.of(it.type, it.data.length), it.data)), padding(hrp))));
}

// The address that pays a Bonsai commitment and nothing else.
export const bonsaiAddress = (commitment, network = "mainnet", scheme = 1) =>
  unifiedAddress("tu", [{ type: 4, data: concat(Uint8Array.of(scheme), toBytes(commitment)) }], network);

function readUnified(text) {
  const { hrp, data } = bech32mDecode(text);
  const network = hrp.endsWith("test") ? "testnet" : "mainnet";
  const prefix = network === "testnet" ? hrp.slice(0, -4) : hrp;
  if (!["u", "zu", "tu"].includes(prefix)) throw new Error("not a unified address");
  if (data.length < 38) throw new Error("too short");
  const raw = f4jumbleInv(data), end = raw.length - 16;
  if (!equal(raw.subarray(end), padding(hrp))) throw new Error("the address does not decode");
  const receivers = [];
  let at = 0, last = -1;
  const compact = () => { const v = raw[at++]; if (v < 253) return v; if (v === 253) { const n = raw[at] | (raw[at + 1] << 8); at += 2; return n; } throw new Error("long item"); };
  while (at < end) {
    const type = compact(), length = compact();
    if (at + length > end) throw new Error("overrun");
    if (type <= last) throw new Error("receivers out of order");
    if (LENGTH[type] !== undefined && length !== LENGTH[type]) throw new Error("wrong receiver length");
    last = type;
    receivers.push({ type, name: NAME[type] ?? (type >= 0xe0 ? "metadata-" + type.toString(16) : "unknown-" + type), data: raw.slice(at, at + length) });
    at += length;
  }
  if (!receivers.some((r) => r.type <= 4)) throw new Error("no receiver");
  const has = (n) => receivers.some((r) => r.name === n);
  if (prefix === "zu" && (has("p2pkh") || has("p2sh") || has("bonsai"))) throw new Error("a zu address cannot carry a transparent receiver");
  if (prefix !== "tu" && has("bonsai")) throw new Error("only a tu address can carry a post-quantum receiver");
  if (has("bonsai") && (has("p2pkh") || has("p2sh") || has("sapling"))) throw new Error("a post-quantum receiver cannot be combined with that receiver");
  return { network, prefix, revision: prefix === "u" ? 0 : 2, receivers };
}

// ---------------------------------------------------------------- any address

// { ok, kind, network, receivers: [names], bonsai?: { scheme, commitment }, hash160?, script?, reason? }
export function readAddress(text) {
  const s = String(text ?? "").trim();
  if (!s) return { ok: false, reason: "Empty." };
  if (/^t[123m][1-9A-HJ-NP-Za-km-z]{30,36}$/.test(s)) {
    try {
      const raw = unbase58(s), payload = raw.subarray(0, raw.length - 4);
      if (raw.length !== 26 || !equal(check(payload), raw.subarray(22))) return { ok: false, reason: "The checksum of this transparent address is wrong." };
      for (const [network, n] of Object.entries(NETWORKS)) for (const kind of ["p2pkh", "p2sh"]) {
        if (payload[0] === n[kind][0] && payload[1] === n[kind][1]) {
          const hash160 = payload.slice(2);
          const script = kind === "p2pkh" ? p2pkhScript(hash160) : concat(Uint8Array.of(0xa9, 0x14), hash160, Uint8Array.of(0x87));
          return { ok: true, kind: "transparent", form: kind, network, receivers: [kind], postQuantum: false, hash160: hex(hash160), script: hex(script) };
        }
      }
      return { ok: false, reason: "Not a Zcash transparent address." };
    } catch { return { ok: false, reason: "Not a valid transparent address." }; }
  }
  try {
    const u = readUnified(s);
    const names = u.receivers.map((r) => r.name);
    const pq = u.receivers.find((r) => r.name === "bonsai");
    const out = { ok: true, kind: "unified", form: u.prefix + "1", revision: u.revision, network: u.network, receivers: names, postQuantum: !!pq };
    if (pq) out.bonsai = { scheme: pq.data[0], commitment: hex(pq.data.subarray(1)), known: pq.data[0] === 1 };
    out.shieldedOnly = !names.some((n) => n === "p2pkh" || n === "p2sh" || n === "bonsai");
    return out;
  } catch (e) {
    return { ok: false, reason: "Not a valid Zcash address (" + e.message + ")." };
  }
}
