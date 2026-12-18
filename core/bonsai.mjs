// Bonsai (ZPQ-B2SB-160, ZIP 274): the hash-based post-quantum signature NU8 uses for transparent outputs.
// Key generation, signing and verification, written from the public specification and checked against
// its published test vectors (test/bonsai.test.mjs). Runs in Node and in a browser.
//
// Public key 40 bytes, signature 7,812 bytes. Only the "regular" key mode can sign here; both modes verify.

import { blake2s } from "@noble/hashes/blake2s";
import { blake2b } from "@noble/hashes/blake2b";
import { concat, ascii, u32be, u64be, equal } from "./bytes.mjs";

export const NODE = 20;
export const PUBLIC_KEY_BYTES = 40;
export const SIGNATURE_BYTES = 7812;
export const SIGNING_BUDGET = 2 ** 21;          // signatures a regular key may make in its whole life

const HEIGHTS = [8, 8, 16];                      // bottom layer first
const LIVE = [7, 7, 9];                          // what a regular key really builds of each tree
const FORS_TREES = 18, FORS_HEIGHT = 10;
const CHAINS = 53, DIGIT_SUM = 232, STEPS = 7;
const WOTS_BYTES = 4 + CHAINS * NODE;
const REGULAR_MASK = 0xfe008080;                 // bits of the position a regular key cannot sign at

const pad16 = (name) => concat(ascii(name), new Uint8Array(8));
const P_MSG = pad16("ZPQMSGv1"), P_DGS = pad16("ZPQDGSv1"), P_RND = pad16("ZPQRNDv1"), P_PRN = pad16("ZPQPRNv1");
const P_WOT = ascii("ZPQWOTv1");

// The parameter block every secret is bound to (specification, section 4).
export const PARAMETER_BLOCK = concat(
  [20, 18, 10, 0, 3, 8, 7, 8, 7, 16, 9, 3, 53, 232, 1, 4].map(u32be),
  u32be(16), P_MSG, u32be(16), P_DGS, u32be(16), P_RND, u32be(8), P_WOT, u32be(16), P_PRN,
  u32be(11), ascii("BLAKE2s-256"),
);
const PARAMETER_HASH = blake2b(PARAMETER_BLOCK, { dkLen: 64 });

function address(layer, tree, type, a = 0, b = 0, c = 0) {
  return concat(Uint8Array.of(layer), u64be(tree), Uint8Array.of(type), u32be(a), u32be(b), u32be(c));
}

// F and H (BLAKE2s) and T (BLAKE2b), each starting from the block that holds the public seed.
function hashers(seed) {
  const s = blake2s.create({ dkLen: 32 }).update(concat(seed, new Uint8Array(64 - NODE)));
  const b = blake2b.create({ dkLen: 64 }).update(concat(seed, new Uint8Array(128 - NODE)));
  const run = (base) => (adrs, data) => base.clone().update(adrs).update(data).digest().subarray(0, NODE);
  return { F: run(s), T: run(b) };
}

const withContext = (message, context) => {
  if (context.length > 255) throw new Error("context longer than 255 bytes");
  return concat(Uint8Array.of(0, context.length), context, message);
};

// The 512-bit digest D, read as 18 ten-bit FORS indices followed by the 32-bit position J.
function digest(randomizer, publicKey, bound) {
  const first = blake2b(concat(randomizer, publicKey, bound), { dkLen: 64, personalization: P_MSG });
  const d = blake2b(concat(randomizer, publicKey.subarray(0, NODE), first), { dkLen: 64, personalization: P_DGS });
  const indices = [];
  let acc = 0, bits = 0, at = 0;
  const read = (n) => {
    while (bits < n) { acc = acc * 256 + d[at++]; bits += 8; }
    const shift = 2 ** (bits - n), v = Math.floor(acc / shift);
    acc -= v * shift; bits -= n;
    return v;
  };
  for (let t = 0; t < FORS_TREES; t++) indices.push(read(FORS_HEIGHT));
  return { indices, position: read(16) * 65536 + read(16) };
}

function digits(seed, layer, tree, leaf, node, counter) {
  const g = blake2s(concat(seed, address(layer, tree, 0, leaf), node, counter), { dkLen: 32, personalization: P_WOT });
  if (g[0] & 0x80) return null;
  const out = new Array(CHAINS);
  let sum = 0;
  for (let i = 0; i < CHAINS; i++) {
    const bit = 1 + i * 3;
    let v = 0;
    for (let k = 0; k < 3; k++) v = (v << 1) | ((g[(bit + k) >> 3] >> (7 - ((bit + k) & 7))) & 1);
    out[i] = v; sum += v;
  }
  return sum === DIGIT_SUM ? out : null;
}

// ---------------------------------------------------------------- verification

export function verify(publicKey, message, signature, context = new Uint8Array(0)) {
  if (publicKey.length !== PUBLIC_KEY_BYTES || signature.length !== SIGNATURE_BYTES || context.length > 255) return false;
  const seed = publicKey.subarray(0, NODE), root = publicKey.subarray(NODE);
  const { F, T } = hashers(seed);
  const { indices, position } = digest(signature.subarray(0, NODE), publicKey, withContext(message, context));
  let at = NODE;
  const next = () => signature.subarray(at, (at += NODE));

  const forsTree = Math.floor(position / 256), forsLeaf = position % 256;
  const roots = [];
  for (let t = 0; t < FORS_TREES; t++) {
    let index = t * 1024 + indices[t];
    let value = F(address(0, forsTree, 3, forsLeaf, 0, index), next());
    for (let h = 1; h <= FORS_HEIGHT; h++) {
      const sibling = next();
      const pair = index & 1 ? concat(sibling, value) : concat(value, sibling);
      index >>>= 1;
      value = F(address(0, forsTree, 3, forsLeaf, h, index), pair);
    }
    roots.push(value);
  }
  let value = T(address(0, forsTree, 4, forsLeaf), concat(roots));

  let index = position;
  for (let layer = 0; layer < 3; layer++) {
    const size = 2 ** HEIGHTS[layer];
    const tree = Math.floor(index / size);
    let leaf = index % size;
    const counter = signature.subarray(at, (at += 4));
    const d = digits(seed, layer, tree, leaf, value, counter);
    if (!d) return false;
    const ends = [];
    for (let c = 0; c < CHAINS; c++) {
      let v = next();
      for (let step = d[c]; step < STEPS; step++) v = F(address(layer, tree, 0, leaf, c, step), v);
      ends.push(v);
    }
    value = T(address(layer, tree, 1, leaf), concat(ends));
    for (let h = 1; h <= HEIGHTS[layer]; h++) {
      const sibling = next();
      const pair = leaf & 1 ? concat(sibling, value) : concat(value, sibling);
      leaf >>>= 1;
      value = F(address(layer, tree, 2, 0, h, leaf), pair);
    }
    index = tree;
  }
  return at === signature.length && equal(value, root);
}

// ---------------------------------------------------------------- keys

// secret: 40 bytes used for nothing else. publicSeed: 20 bytes, unique to this key.
export function deriveSeeds(secret, mode = 0) {
  if (secret.length !== 40) throw new Error("the secret is 40 bytes");
  const role = (r) => blake2b(concat(Uint8Array.of(mode, r), PARAMETER_HASH), { dkLen: 64, key: secret }).subarray(0, NODE);
  return { seed: role(0), prf: role(1) };
}

function signer(secret, publicSeed) {
  if (publicSeed.length !== NODE) throw new Error("the public seed is 20 bytes");
  const { seed, prf } = deriveSeeds(secret, 0);
  const { F, T } = hashers(publicSeed);

  const chainSecret = (layer, tree, leaf, chain) => F(address(layer, tree, 5, leaf, chain), seed);
  const leafOf = (layer, tree, leaf) => {
    const ends = [];
    for (let c = 0; c < CHAINS; c++) {
      let v = chainSecret(layer, tree, leaf, c);
      for (let step = 0; step < STEPS; step++) v = F(address(layer, tree, 0, leaf, c, step), v);
      ends.push(v);
    }
    return T(address(layer, tree, 1, leaf), concat(ends));
  };
  const derivedSibling = (layer, tree, height) =>
    blake2b(concat(publicSeed, address(layer, tree, 2, 0, height, 1)), { dkLen: 64, key: prf, personalization: P_PRN }).subarray(0, NODE);

  // All the nodes of the slice a regular key builds: levels[h][i], h from 0 to the live height.
  const liveLevels = (layer, tree, leaves) => {
    const levels = [leaves ?? Array.from({ length: 2 ** LIVE[layer] }, (_, i) => leafOf(layer, tree, i))];
    for (let h = 1; h <= LIVE[layer]; h++) {
      const below = levels[h - 1], row = [];
      for (let i = 0; i < below.length; i += 2) row.push(F(address(layer, tree, 2, 0, h, i >> 1), concat(below[i], below[i + 1])));
      levels.push(row);
    }
    return levels;
  };
  // The authentication path of one leaf and the root of its tree.
  const open = (layer, tree, leaf, levels) => {
    const path = [];
    for (let h = 0; h < LIVE[layer]; h++) path.push(levels[h][(leaf >> h) ^ 1]);
    let node = levels[LIVE[layer]][0];
    for (let h = LIVE[layer]; h < HEIGHTS[layer]; h++) {
      const sibling = derivedSibling(layer, tree, h);
      path.push(sibling);
      node = F(address(layer, tree, 2, 0, h + 1, 0), concat(node, sibling));
    }
    return { path, root: node };
  };
  return { seed, prf, F, T, chainSecret, leafOf, liveLevels, open };
}

// Builds the 512 one-time keys at the top of a regular key. The slow part of key generation; the result
// (topLeaves, 10 KB) can be kept so that signing does not build them again.
export function generate(secret, publicSeed) {
  const s = signer(secret, publicSeed);
  const topLeaves = Array.from({ length: 2 ** LIVE[2] }, (_, i) => s.leafOf(2, 0, i));
  const { root } = s.open(2, 0, 0, s.liveLevels(2, 0, topLeaves));
  return { publicKey: concat(publicSeed, root), topLeaves };
}

// Deterministic: the same key, message and context always give the same 7,812 bytes.
export function sign(secret, publicSeed, message, context = new Uint8Array(0), topLeaves = null) {
  const s = signer(secret, publicSeed);
  const top = s.liveLevels(2, 0, topLeaves);
  const publicKey = concat(publicSeed, s.open(2, 0, 0, top).root);
  const bound = withContext(message, context);

  const keyed = blake2b.create({ dkLen: 64, key: s.prf, personalization: P_RND }).update(publicSeed).update(bound);
  let randomizer, picked;
  for (let c = 0; ; c++) {
    if (c > 0xffffffff) throw new Error("no usable position");
    randomizer = keyed.clone().update(u32be(c)).digest().subarray(0, NODE);
    picked = digest(randomizer, publicKey, bound);
    if ((picked.position & REGULAR_MASK) === 0) break;
  }
  const out = [randomizer];

  const forsTree = Math.floor(picked.position / 256), forsLeaf = picked.position % 256;
  const roots = [];
  for (let t = 0; t < FORS_TREES; t++) {
    const base = t * 1024;
    let row = [];
    for (let i = 0; i < 1024; i++) row.push(s.F(address(0, forsTree, 3, forsLeaf, 0, base + i), s.F(address(0, forsTree, 6, forsLeaf, 0, base + i), s.seed)));
    let index = picked.indices[t];
    out.push(s.F(address(0, forsTree, 6, forsLeaf, 0, base + index), s.seed));
    for (let h = 1; h <= FORS_HEIGHT; h++) {
      out.push(row[index ^ 1]);
      const above = [], first = t * 2 ** (FORS_HEIGHT - h);
      for (let i = 0; i < row.length; i += 2) above.push(s.F(address(0, forsTree, 3, forsLeaf, h, first + (i >> 1)), concat(row[i], row[i + 1])));
      row = above; index >>= 1;
    }
    roots.push(row[0]);
  }
  let value = s.T(address(0, forsTree, 4, forsLeaf), concat(roots));

  let index = picked.position;
  for (let layer = 0; layer < 3; layer++) {
    const size = 2 ** HEIGHTS[layer];
    const tree = Math.floor(index / size), leaf = index % size;
    // The smallest counter that qualifies, always: a one-time key must never reveal two digit sets.
    let counter, d;
    for (let c = 0; ; c++) {
      if (c > 0xffffffff) throw new Error("no counter qualifies");
      counter = u32be(c);
      d = digits(publicSeed, layer, tree, leaf, value, counter);
      if (d) break;
    }
    out.push(counter);
    for (let c = 0; c < CHAINS; c++) {
      let v = s.chainSecret(layer, tree, leaf, c);
      for (let step = 0; step < d[c]; step++) v = s.F(address(layer, tree, 0, leaf, c, step), v);
      out.push(v);
    }
    const opened = s.open(layer, tree, leaf, layer === 2 ? top : s.liveLevels(layer, tree));
    out.push(...opened.path);
    value = opened.root;
    index = tree;
  }
  const signature = concat(out);
  if (signature.length !== SIGNATURE_BYTES || !equal(value, publicKey.subarray(NODE))) throw new Error("signing failed its own check");
  return { signature, publicKey, position: picked.position };
}
