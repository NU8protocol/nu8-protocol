// Byte helpers shared by every module. No dependency, runs in Node and in a browser.

export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function unhex(s) {
  if (typeof s !== "string" || s.length % 2 || /[^0-9a-fA-F]/.test(s)) throw new Error("not hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

export const bytes = (x) => (typeof x === "string" ? unhex(x) : x instanceof Uint8Array ? x : Uint8Array.from(x));
export const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
export const reversed = (b) => Uint8Array.from(b).reverse();
export const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function concat(...parts) {
  const flat = parts.flat();
  const out = new Uint8Array(flat.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of flat) { out.set(p, at); at += p.length; }
  return out;
}

export const u8 = (n) => Uint8Array.of(n & 255);
export const u16le = (n) => Uint8Array.of(n & 255, (n >>> 8) & 255);
export const u32le = (n) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
export const u32be = (n) => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);

export function i64le(v) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, BigInt(v), true);
  return out;
}

export function u64be(v) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(v), false);
  return out;
}

// Bitcoin's compactSize, shortest form only.
export function compactSize(n) {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 255, n >>> 8);
  if (n <= 0xffffffff) return concat(Uint8Array.of(0xfe), u32le(n));
  throw new Error("compactSize too large");
}

export class Reader {
  constructor(buf) { this.buf = buf; this.at = 0; }
  get left() { return this.buf.length - this.at; }
  take(n) {
    if (n < 0 || this.at + n > this.buf.length) throw new Error("truncated");
    const out = this.buf.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  u8() { return this.take(1)[0]; }
  u32() { const b = this.take(4); return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0; }
  i64() { const b = this.take(8); return new DataView(b.buffer, b.byteOffset, 8).getBigInt64(0, true); }
  compact() {
    const first = this.u8();
    if (first < 0xfd) return first;
    if (first === 0xfd) { const b = this.take(2); const v = b[0] | (b[1] << 8); if (v < 0xfd) throw new Error("non-canonical compactSize"); return v; }
    if (first === 0xfe) { const v = this.u32(); if (v <= 0xffff) throw new Error("non-canonical compactSize"); return v; }
    throw new Error("compactSize too large");
  }
  bytes() { return this.take(this.compact()); }
  end() { if (this.left) throw new Error("trailing bytes"); }
}
