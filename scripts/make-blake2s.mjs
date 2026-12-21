// Writes core/blake2s.mjs: one BLAKE2s compression with its ten rounds written out, so that the Bonsai
// hash chains run without a table lookup or an allocation per step.   node scripts/make-blake2s.mjs
import { writeFileSync } from "node:fs";

const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const MIX = [[0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15], [0, 5, 10, 15], [1, 6, 11, 12], [2, 7, 8, 13], [3, 4, 9, 14]];
const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const hex = (n) => "0x" + n.toString(16).padStart(8, "0");

const g = (a, b, c, d, x, y) =>
  `  v${a} = (v${a} + v${b} + m${x}) | 0; v${d} ^= v${a}; v${d} = (v${d} >>> 16) | (v${d} << 16);` +
  ` v${c} = (v${c} + v${d}) | 0; v${b} ^= v${c}; v${b} = (v${b} >>> 12) | (v${b} << 20);\n` +
  `  v${a} = (v${a} + v${b} + m${y}) | 0; v${d} ^= v${a}; v${d} = (v${d} >>> 8) | (v${d} << 24);` +
  ` v${c} = (v${c} + v${d}) | 0; v${b} ^= v${c}; v${b} = (v${b} >>> 7) | (v${b} << 25);\n`;

let rounds = "";
SIGMA.forEach((s, r) => {
  rounds += `  // round ${r + 1}\n`;
  MIX.forEach(([a, b, c, d], i) => { rounds += g(a, b, c, d, s[2 * i], s[2 * i + 1]); });
});
const list = (f, n = 16) => Array.from({ length: n }, (_, i) => f(i)).join(", ");

const source = `// BLAKE2s (RFC 7693), one compression, with its ten rounds written out.
// Written by scripts/make-blake2s.mjs: change that file, not this one.
//
// The Bonsai signature is hash chains: about three hundred thousand calls to make a key, as many to sign.
// Every one of them is a single compression that starts from the same state, so this is where the time goes.
// test/engine.test.mjs checks the result against the published vectors and against a second implementation.

export const IV = Int32Array.of(${IV.map(hex).join(", ")});

// True where a 32-bit view of a byte buffer reads its words the way BLAKE2s wants them. Everywhere this
// engine runs today; where it is false the callers keep to the plain implementation.
export const LITTLE_ENDIAN = new Uint8Array(Int32Array.of(1).buffer)[0] === 1;

// The starting state for a digest of outLength bytes with an optional 8-byte personalization, no key.
export function start(outLength, personalization = null) {
  const h = Int32Array.from(IV);
  h[0] ^= 0x01010000 ^ outLength;
  if (personalization) {
    if (personalization.length !== 8) throw new Error("the personalization is 8 bytes");
    const p = personalization;
    h[6] ^= p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24);
    h[7] ^= p[4] | (p[5] << 8) | (p[6] << 16) | (p[7] << 24);
  }
  return h;
}

// h: the state (8 words). m: the 64-byte block as 16 words. t: bytes hashed so far, this block included
// (under 2^32). last: true for the final block. The new state is written to out, which may be h.
export function compress(h, m, t, last, out) {
  const ${list((i) => `m${i} = m[${i}]`)};
  let ${list((i) => `v${i} = h[${i}]`, 8)},
    ${list((i) => `v${i + 8} = ${hex(IV[i])}`, 4)},
    v12 = ${hex(IV[4])} ^ t, v13 = ${hex(IV[5])}, v14 = last ? ~${hex(IV[6])} : ${hex(IV[6])}, v15 = ${hex(IV[7])};
${rounds}  ${Array.from({ length: 8 }, (_, i) => `const o${i} = h[${i}] ^ v${i} ^ v${i + 8};`).join(" ")}
  ${Array.from({ length: 8 }, (_, i) => `out[${i}] = o${i};`).join(" ")}
}
`;
writeFileSync(new URL("../core/blake2s.mjs", import.meta.url), source);
console.log("core/blake2s.mjs", source.length, "bytes");
