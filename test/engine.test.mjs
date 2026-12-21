// node --test test/     No network: official vectors and transactions saved from mainnet.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { hex, unhex } from "../core/bytes.mjs";
import { decode, encode, txid, authDigest, signatureDigest } from "../core/v7.mjs";
import { checkSignatures, checkBalance } from "../core/check.mjs";
import { verify, sign, generate, usePlainHashing, PARAMETER_BLOCK } from "../core/bonsai.mjs";
import { blake2s } from "@noble/hashes/blake2s";
import { start, compress } from "../core/blake2s.mjs";
import { readAddress, bonsaiAddress, transparentAddress, unifiedAddress } from "../core/address.mjs";
import { shieldedDestination } from "../lib/bridge.mjs";
import { bonsaiSecret, bonsaiKey, transitKey, newWords, wordsAreValid, seedFromWords } from "../core/keys.mjs";
import { plan, signAll, conventionalFee } from "../core/build.mjs";
import { p2pkhScript } from "../core/script.mjs";
import { createApp } from "../lib/app.mjs";

const dir = new URL("./fixtures/", import.meta.url);
const J = (f) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const saved = Object.fromEntries(readdirSync(dir).filter((f) => /^[0-9a-f]{64}\.json$/.test(f)).map((f) => [f.slice(0, 64), J(f).data]));

test("Bonsai: the reference known-answer tests", () => {
  const kat = J("bonsai-kat.json");
  assert.equal(hex(PARAMETER_BLOCK), kat.parameter_block);
  assert.equal(kat.cases.length, 33);
  let signed = 0;
  for (const c of kat.cases) {
    const message = unhex(c.message), context = unhex(c.context);
    assert.equal(verify(unhex(c.public_key), message, unhex(c.signature), context), c.valid, c.name);
    // regular keys: the signature made here must be byte for byte the reference's
    if (c.valid && c.mode === "regular" && !c.name.startsWith("second-counter")) {
      const out = sign(unhex(c.secret), unhex(c.pk_seed), message, context);
      assert.equal(hex(out.publicKey), c.public_key, c.name);
      assert.equal(hex(out.signature), c.signature, c.name);
      signed++;
    }
  }
  assert.ok(signed >= 4, "signed " + signed);
});

test("BLAKE2s: the compression written out here gives the library's digests", () => {
  const digest = (data, personalization) => {
    const h = start(32, personalization), block = new Uint8Array(64), words = new Int32Array(block.buffer);
    let at = 0;
    while (data.length - at > 64) { block.set(data.subarray(at, at + 64)); at += 64; compress(h, words, at, false, h); }
    block.fill(0); block.set(data.subarray(at)); compress(h, words, data.length, true, h);
    return hex(new Uint8Array(h.buffer));
  };
  const tag = Uint8Array.from("ZPQWOTv1", (c) => c.charCodeAt(0));
  for (let length = 0; length <= 200; length++) {
    const data = Uint8Array.from({ length }, (_, i) => (i * 37 + length * 11 + 5) & 255);
    assert.equal(digest(data, null), hex(blake2s(data, { dkLen: 32 })), "length " + length);
    assert.equal(digest(data, tag), hex(blake2s(data, { dkLen: 32, personalization: tag })), "personalized, length " + length);
  }
});

test("Bonsai: the fast hashing and the plain one make the same key and the same signature", () => {
  const kat = J("bonsai-kat.json");
  try {
    for (let n = 0; n < 3; n++) {
      const secret = new Uint8Array(40).map((_, i) => (i * 7 + n * 31 + 3) & 255), publicSeed = new Uint8Array(20).map((_, i) => (i * 13 + n) & 255);
      const message = new Uint8Array(32).map((_, i) => (i + n * 5) & 255), context = Uint8Array.from({ length: n }, () => 66);
      usePlainHashing(false);
      const fastKey = generate(secret, publicSeed), fast = sign(secret, publicSeed, message, context, fastKey.topLeaves);
      usePlainHashing(true);
      const plainKey = generate(secret, publicSeed), plain = sign(secret, publicSeed, message, context);
      assert.equal(hex(fastKey.publicKey), hex(plainKey.publicKey));
      assert.equal(hex(fast.signature), hex(plain.signature));
      assert.equal(fast.position, plain.position);
      assert.ok(verify(plainKey.publicKey, message, fast.signature, context));
      usePlainHashing(false);
      assert.ok(verify(fastKey.publicKey, message, plain.signature, context));
    }
    usePlainHashing(true);
    for (const c of kat.cases) assert.equal(verify(unhex(c.public_key), unhex(c.message), unhex(c.signature), unhex(c.context)), c.valid, "plain: " + c.name);
  } finally { usePlainHashing(false); }
});

test("Bonsai: a signature made here verifies, and a changed message does not", () => {
  const secret = new Uint8Array(40).map((_, i) => i + 1), publicSeed = new Uint8Array(20).map((_, i) => 200 - i);
  const key = generate(secret, publicSeed), message = new Uint8Array(32).fill(7), context = Uint8Array.from([90, 99]);
  const out = sign(secret, publicSeed, message, context, key.topLeaves);
  assert.equal(out.signature.length, 7812);
  assert.ok(verify(key.publicKey, message, out.signature, context));
  assert.ok(!verify(key.publicKey, new Uint8Array(32).fill(8), out.signature, context));
  assert.ok(!verify(key.publicKey, message, out.signature, Uint8Array.from([90])));
});

test("ZIP 333: key derivation matches the official vectors", () => {
  let n = 0;
  for (const [seed, network, account, scope, index, , mode, k, s, pk, body, receiver] of J("zip-0333.json").slice(2)) {
    if (scope !== 0 || mode !== 0 || !["mainnet", "testnet"].includes(network)) continue;
    const sec = bonsaiSecret(unhex(seed), { network, account, index }), key = bonsaiKey(unhex(seed), { network, account, index });
    assert.equal(hex(sec.secret), k); assert.equal(hex(sec.publicSeed), s);
    assert.equal(hex(key.publicKey), pk); assert.equal(hex(key.body), body); assert.equal("01" + hex(key.commitment), receiver);
    n++;
  }
  assert.ok(n >= 5);
});

test("addresses: revision 2 vectors, a live Bonsai address, transparent addresses", () => {
  const rows = J("unified-address-r2.json").slice(2);
  let n = 0;
  for (const r of rows) { const a = r.find((x) => typeof x === "string" && /^(tu|zu|u)(test)?1/.test(x)); if (!a) continue; assert.ok(readAddress(a).ok, a); n++; }
  assert.equal(n, 60);
  const live = "tu18nrpg939z2raypgs7lgu4larvlqyj6lrpk479aq6uzyajrhqa804ylwuqt8ral7q5w8els0yz2m295meysdsejvv", a = readAddress(live);
  assert.equal(a.bonsai.commitment, "8dea75fd5bb82994fac071ff63c56e398830b852aa71e033c4a16870507fd80a");
  assert.equal(bonsaiAddress(unhex(a.bonsai.commitment)), live);
  assert.equal(transparentAddress(unhex("23aaa316518948bc911476437de348bb298b332c")), "t1M8C57wC5hKGxz8SSgWbJaai2Nk97Fu3nK");
  assert.equal(readAddress("t1M8C57wC5hKGxz8SSgWbJaai2Nk97Fu3nL").ok, false);
  assert.equal(readAddress(live.slice(0, -1) + "q").ok, false);
});

test("ZIP 248: ids, auth digests and signature digests of the official vectors", () => {
  for (const [name, raw, id, auth, amounts, scripts, pqSpent, , digests] of J("zip-0248-pq.json").slice(2)) {
    const tx = decode(raw);
    assert.equal(hex(encode(tx)), raw, name);
    assert.equal(authDigest(tx), hex(unhex(auth).reverse()), name);
    if (!txid(tx)) continue;                       // the coinbase vector
    assert.equal(txid(tx), hex(unhex(id).reverse()), name);
    const spent = { legacy: amounts.map((a, i) => ({ value: BigInt(a), script: unhex(scripts[i]) })), pq: pqSpent.map((p) => { const b = unhex(p); return { value: new DataView(b.buffer).getBigInt64(0, true), format: b[8], scheme: b[9], commitment: b.slice(10) }; }) };
    const mine = [...tx.transparent.inputs.map((_, i) => hex(signatureDigest(tx, spent, { kind: "legacy", index: i }))), ...tx.transparent.pqInputs.map((_, i) => hex(signatureDigest(tx, spent, { kind: "pq", index: i })))];
    assert.deepEqual(mine, digests, name);
  }
});

test("mainnet: saved NU8 transactions decode, hash and verify", () => {
  let checked = 0, bonsaiSignatures = 0;
  for (const [id, data] of Object.entries(saved)) {
    if (!data.hex.startsWith("07000080")) continue;
    const tx = decode(data.hex);
    assert.equal(hex(encode(tx)), data.hex, id);
    if (!txid(tx)) continue;
    assert.equal(txid(tx), id); assert.equal(authDigest(tx), data.decoded.authdigest, id);
    const t = tx.transparent, prev = (i) => saved[hex(Uint8Array.from(i.hash).reverse())];
    if (![...t.inputs, ...t.pqInputs].every(prev)) continue;
    const spent = {
      legacy: t.inputs.map((i) => { const o = prev(i).decoded.vout.find((v) => v.n === i.index); return { value: BigInt(o.valueZat), script: unhex(o.scriptPubKey.hex) }; }),
      pq: t.pqInputs.map((i) => { const o = prev(i).decoded.pqvout.find((v) => v.n === i.index); return { value: BigInt(o.valueZat), format: o.format, scheme: o.scheme, commitment: unhex(o.commitment) }; }),
    };
    const r = checkSignatures(tx, spent);
    assert.ok(r.allValid, id); assert.ok(checkBalance(tx, spent).matches, id);
    checked++; bonsaiSignatures += r.inputs.filter((x) => x.kind === "bonsai").length;
  }
  assert.ok(checked >= 4, "transactions checked: " + checked);
  assert.ok(bonsaiSignatures >= 6, "Bonsai signatures checked: " + bonsaiSignatures);
});

test("builder: into Bonsai, out of Bonsai, fees, refusals", () => {
  const words = "abandon ".repeat(23) + "art";
  assert.ok(wordsAreValid(words)); assert.ok(wordsAreValid(newWords())); assert.ok(!wordsAreValid("abandon ".repeat(24)));
  const seed = seedFromWords(words), b = bonsaiKey(seed), t = transitKey(seed);
  assert.match(b.address, /^tu1/); assert.match(t.address, /^t1/);
  // fees seen on mainnet for these shapes
  assert.equal(conventionalFee({ legacyInputs: 1, bonsaiOutputs: 1 }), 2000n);
  assert.equal(conventionalFee({ bonsaiInputs: 1, legacyOutputBytes: 34 }), 10000n);
  assert.equal(conventionalFee({ bonsaiInputs: 5, bonsaiOutputs: 1 }), 50000n);

  let p = plan({ coins: [{ kind: "legacy", txid: "aa".repeat(32), index: 0, value: 968000n, script: p2pkhScript(t.hash160) }], pay: [{ address: b.address }], sweep: true, height: 3690300 });
  let s = signAll(p, { transit: t });
  assert.equal(p.fee, 2000n); assert.ok(s.checks.allValid); assert.equal(s.bytes, decode(s.raw) && s.raw.length);
  assert.equal(decode(s.raw).transparent.pqOutputs[0].value, 966000n);

  p = plan({ coins: [{ kind: "pq", txid: s.txid, index: 0, value: 966000n, commitment: hex(b.commitment) }], pay: [{ address: t.address, value: 500000n }], change: b.address, height: 3690310 });
  s = signAll(p, { bonsai: b });
  const tx = decode(s.raw);
  assert.equal(p.fee, 10000n); assert.ok(s.checks.allValid);
  assert.equal(tx.transparent.outputs[0].value, 500000n); assert.equal(tx.transparent.pqOutputs[0].value, 456000n);
  // one byte changed anywhere in the signature and the verifier says no
  const broken = Uint8Array.from(s.raw); broken[broken.length - 200] ^= 1;
  assert.ok(!checkSignatures(decode(broken), p.spent).allValid);

  const other = transitKey(seedFromWords(newWords()));
  assert.throws(() => signAll(plan({ coins: [{ kind: "legacy", txid: "bb".repeat(32), index: 0, value: 50000n, script: p2pkhScript(t.hash160) }], pay: [{ address: b.address }], sweep: true, height: 1 }), { transit: other }), /does not own/);
  assert.throws(() => plan({ coins: [{ kind: "legacy", txid: "bb".repeat(32), index: 0, value: 1500n, script: p2pkhScript(t.hash160) }], pay: [{ address: b.address }], sweep: true, height: 1 }), /fee/);
  assert.throws(() => plan({ coins: [{ kind: "legacy", txid: "bb".repeat(32), index: 0, value: 50000n, script: p2pkhScript(t.hash160) }], pay: [{ address: "tutest1" + b.address.slice(3) }], sweep: true, height: 1 }));
});

test("the testnet record names transactions of the right shape", () => {
  const proof = J("testnet-proof.json");
  assert.equal(proof.network, "testnet"); assert.ok(proof.steps.length >= 2);
  for (const s of proof.steps) assert.match(s.txid, /^[0-9a-f]{64}$/);
});

test("routes that need no network", async () => {
  const app = createApp({ publicUrl: "http://x/api", site: "http://x" });
  const call = async (method, path, query = {}, body = null) => { const r = await app.handle({ method, path, query, body, ip: "t" }); return [r.status, JSON.parse(r.body)]; };
  assert.equal((await call("GET", "/v1/tx", { txid: "nope" }))[0], 400);
  assert.equal((await call("GET", "/v1/address", { address: "t1nope" }))[0], 400);
  const [, a] = await call("GET", "/v1/address", { address: "tu18nrpg939z2raypgs7lgu4larvlqyj6lrpk479aq6uzyajrhqa804ylwuqt8ral7q5w8els0yz2m295meysdsejvv", coins: "0" });
  assert.ok(a.postQuantum && a.thisEngineCanPay && !a.solanaBridgeCanPay);
  assert.equal((await call("GET", "/v1/fee", { legacyInputs: "1", bonsaiOutputs: "1" }))[1].feeZat, "2000");
  assert.equal((await call("GET", "/v1/spec"))[1].bonsai.signatureBytes, 7812);
  assert.ok((await call("GET", "/v1/openapi.json"))[1].paths["/v1/tx"]);
  assert.equal((await call("POST", "/v1/broadcast", {}, { hex: "zz" }))[0], 400);
  assert.equal((await call("POST", "/v1/tx/decode", {}, { hex: "00".repeat(40) }))[1].nu8, false);
  assert.equal((await call("GET", "/v1/route/quote", { asset: "DOGE", amount: "1" }))[0], 400);
  assert.equal((await call("GET", "/v1/nothing"))[0], 404);
});

test("a shielded destination is a mainnet u1 address with Orchard and nothing transparent", () => {
  const orchard = "d4714ee761d1ae823b6972152e20957fefa3f6e3129ea4dfb0a9e98703a63dab929589d6dc51c970f935b3";   // first official ZIP 316 vector
  const sapling = "d8ef8293d26de832e7193f296ba1922d90f122c6135bc231eebd91efdb03b1a8606771cd4fd6480574d43e";
  const u = (prefix, receivers, network = "mainnet") => unifiedAddress(prefix, receivers, network);
  assert.equal(shieldedDestination(u("u", [{ type: "orchard", data: orchard }])).ok, true);
  assert.equal(shieldedDestination(u("u", [{ type: "sapling", data: sapling }, { type: "orchard", data: orchard }])).ok, true);
  assert.match(shieldedDestination(u("u", [{ type: "sapling", data: sapling }])).reason, /Orchard/);                       // Sapling takes no deposits since NU8
  assert.match(shieldedDestination(u("u", [{ type: "p2pkh", data: new Uint8Array(20) }, { type: "orchard", data: orchard }])).reason, /transparent/);
  assert.match(shieldedDestination(u("zu", [{ type: "orchard", data: orchard }])).reason, /zu1/);                          // the route refuses revision 2 today
  assert.match(shieldedDestination(u("u", [{ type: "orchard", data: orchard }], "testnet")).reason, /mainnet/);
  assert.equal(shieldedDestination(transparentAddress(new Uint8Array(20), "p2pkh", "mainnet")).ok, false);
  assert.equal(shieldedDestination("hello").ok, false);
});
