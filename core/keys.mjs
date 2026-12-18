// Keys. A Bonsai key is derived from a wallet seed exactly as ZIP 333 says (so another NU8 wallet restores
// it from the same seed), and the transit key is the first transparent key of the same seed (BIP 44), so
// a coin left on it can be recovered with any Zcash wallet from the same words.

import { blake2b } from "@noble/hashes/blake2b";
import { HDKey } from "@scure/bip32";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { concat, ascii, u32le, hex } from "./bytes.mjs";
import { generate } from "./bonsai.mjs";
import { singleKeyBody, commitment, hash160 } from "./script.mjs";
import { bonsaiAddress, transparentAddress, NETWORKS } from "./address.mjs";

const HARDENED = 0x80000000;
const person = (s) => ascii(s);
const prfExpand = (key, data) => blake2b(concat(key, data), { dkLen: 64, personalization: person("Zcash_ExpandSeed") });

// ZIP 32, registered key derivation.
function ckd(parent, index, lead, tag) {
  if (index < HARDENED) throw new Error("hardened indices only");
  const leadEnc = lead === 0 && tag.length === 0 ? new Uint8Array(0) : Uint8Array.of(lead);
  const I = prfExpand(parent.c, concat(Uint8Array.of(0xac), parent.sk, u32le(index), leadEnc, tag));
  return { sk: I.subarray(0, 32), c: I.subarray(32) };
}
function registeredRoot(context, seed, zip) {
  if (seed.length < 32 || seed.length > 252) throw new Error("a wallet seed is 32 to 252 bytes");
  const I = blake2b(concat(Uint8Array.of(context.length), context, Uint8Array.of(seed.length), seed), { dkLen: 64, personalization: person("ZIPRegistered_KD") });
  return ckd({ sk: I.subarray(0, 32), c: I.subarray(32) }, (zip + HARDENED) >>> 0, 0, new Uint8Array(0));
}

// ZIP 333: m_pq / 333' / coin_type' / account' / scope' / (index', [scheme, mode]) -> K (40 bytes), S (20 bytes).
export function bonsaiSecret(seed, { network = "mainnet", account = 0, index = 0 } = {}) {
  const none = new Uint8Array(0), h = (n) => (n + HARDENED) >>> 0;
  let node = registeredRoot(ascii("Zcash PQ transparent keys"), seed, 333);
  node = ckd(node, h(NETWORKS[network].coinType), 0, none);
  node = ckd(node, h(account), 0, none);
  node = ckd(node, h(0), 0, none);                       // external scope, the only one allowed today
  const c = ckd(node, h(index), 1, Uint8Array.of(1, 0)); // scheme 1 (Bonsai), mode 0 (regular)
  const C = concat(c.sk, c.c);
  return { secret: C.slice(0, 40), publicSeed: C.slice(40, 60) };
}

// Everything a wallet shows for one Bonsai key. Builds the 512 top one-time keys (about half a second).
export function bonsaiKey(seed, options = {}) {
  const network = options.network ?? "mainnet";
  const { secret, publicSeed } = bonsaiSecret(seed, options);
  const { publicKey, topLeaves } = generate(secret, publicSeed);
  const body = singleKeyBody(publicKey), commit = commitment(body);
  return { secret, publicSeed, publicKey, topLeaves, body, commitment: commit, address: bonsaiAddress(commit, network), network };
}

// The transit key: m/44'/coin'/0'/0/index, the first transparent address of the seed. The bridge can pay it.
// It only holds coins for the few minutes between the bridge payout and the move into a Bonsai output.
export function transitKey(seed, { network = "mainnet", index = 0 } = {}) {
  const node = HDKey.fromMasterSeed(seed).derive("m/44'/" + NETWORKS[network].coinType + "'/0'/0/" + index);
  const publicKey = node.publicKey, pkh = hash160(publicKey);
  return { privateKey: node.privateKey, publicKey, hash160: pkh, address: transparentAddress(pkh, "p2pkh", network), network };
}

// Twenty-four words (BIP 39). The wallet seed is the 64-byte BIP 39 seed, without a passphrase.
export const newWords = () => generateMnemonic(wordlist, 256);
export const wordsAreValid = (words) => validateMnemonic(String(words).trim().toLowerCase().split(/\s+/).join(" "), wordlist);
export const seedFromWords = (words) => mnemonicToSeedSync(String(words).trim().toLowerCase().split(/\s+/).join(" "));

export const describeKey = (k) => ({ address: k.address, publicKey: hex(k.publicKey), commitment: k.commitment ? hex(k.commitment) : undefined });
