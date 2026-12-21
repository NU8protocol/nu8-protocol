// node --test test/     The launchpad, without network: its arithmetic, its keys, its vault transactions, its records.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES, shareOf, splitFees, creatorZcashAddress, createPad } from "../lib/pad.mjs";
import { openKeys } from "../lib/pad-keys.mjs";
import { payoutShape, payoutAddress, payOut, intoVault, MAX_INPUTS } from "../lib/pad-vault.mjs";
import { folderStore, readJson, putJson, update } from "../lib/pad-store.mjs";
import { decode } from "../core/v7.mjs";
import { unhex } from "../core/bytes.mjs";

const SECRET = "11".repeat(32);
const T1 = "t1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs";
const coin = (n, value) => ({ txid: String(n).padStart(64, "0"), index: 0, value: String(value) });

test("a burn's share: proportional, rounded down, never more than the vault", () => {
  assert.equal(shareOf({ availableZat: 1_000_000n, burned: 250n, circulatingBefore: 1000n }), 250_000n);
  assert.equal(shareOf({ availableZat: 10n, burned: 1n, circulatingBefore: 3n }), 3n);
  assert.equal(shareOf({ availableZat: 777n, burned: 5000n, circulatingBefore: 1000n }), 777n);
  assert.equal(shareOf({ availableZat: 0n, burned: 5n, circulatingBefore: 10n }), 0n);
  // whatever the order of burns, the vault never owes more than it holds
  let vault = 1_000_003n, circ = 997n, paid = 0n;
  for (const b of [1n, 13n, 400n, 83n, 500n]) { const s = shareOf({ availableZat: vault, burned: b, circulatingBefore: circ }); paid += s; vault -= s; circ -= b; }
  assert.equal(circ, 0n); assert.equal(vault, 0n); assert.equal(paid, 1_000_003n);
});

test("fees split 80 / 20, and everything goes to the vault when the launcher gave no address", () => {
  assert.equal(RULES.toVaultBps + RULES.toCreatorBps, 10_000);
  assert.deepEqual(splitFees(1_000_000_000n, true), { vault: 800_000_000n, creator: 200_000_000n });
  assert.deepEqual(splitFees(1_000_000_000n, false), { vault: 1_000_000_000n, creator: 0n });
  const odd = splitFees(1_000_000_007n, true); assert.equal(odd.vault + odd.creator, 1_000_000_007n);
  assert.ok(RULES.creatorRate <= 10_000, "LaunchLab refuses a creator fee above 1%");
});

test("which Zcash addresses are accepted, and for what", () => {
  assert.equal(creatorZcashAddress(T1).ok, true);
  assert.equal(creatorZcashAddress("not an address").ok, false);
  assert.equal(payoutAddress(T1).kind, "transparent");
  const keys = openKeys(SECRET).zcash("coin-a");
  assert.equal(payoutAddress(keys.bonsai.address).kind, "bonsai");
  assert.equal(creatorZcashAddress(keys.bonsai.address).ok, false, "the route does not pay tu1 addresses yet");
  // a shielded-only address cannot be paid by a burn: this engine writes no shielded output
  assert.equal(payoutAddress("u18a5uxx3zvkr4xv8ncx562gppvr2z4ymxw8hu5qv7dxnmuwnh729756fwaxh7ay0zstlc6t0v3t92ya3n63jp4tktngnlk5gnfutgk5q6").ok, false);
});

test("every coin has its own wallet, mint and vault, all from one secret", () => {
  const a = openKeys(SECRET), b = openKeys(SECRET), other = openKeys("22".repeat(32));
  assert.equal(a.wallet("x").publicKey.toBase58(), b.wallet("x").publicKey.toBase58());
  assert.notEqual(a.wallet("x").publicKey.toBase58(), a.wallet("y").publicKey.toBase58());
  assert.notEqual(a.wallet("x").publicKey.toBase58(), a.mint("x").publicKey.toBase58());
  assert.notEqual(a.wallet("x").publicKey.toBase58(), a.treasury().publicKey.toBase58());
  assert.notEqual(a.wallet("x").publicKey.toBase58(), other.wallet("x").publicKey.toBase58());
  const zx = a.zcash("x"), zy = a.zcash("y");
  assert.match(zx.bonsai.address, /^tu1/); assert.match(zx.transit.address, /^t1/);
  assert.notEqual(zx.bonsai.address, zy.bonsai.address);
  assert.throws(() => openKeys("abc"));
});

test("the shape of a payout: exact, fee taken from the payout, biggest coins first", () => {
  const coins = [coin(1, 50_000), coin(2, 900_000), coin(3, 200_000)];
  const s = payoutShape(coins, T1, 400_000n);
  assert.equal(s.picked.length, 1); assert.equal(s.picked[0].value, "900000");
  assert.equal(s.change, true); assert.equal(s.receiveZat, 400_000n - s.feeZat);
  const all = payoutShape(coins, T1, 1_150_000n);
  assert.equal(all.picked.length, 3); assert.equal(all.change, false); assert.equal(all.receiveZat, 1_150_000n - all.feeZat);
  assert.throws(() => payoutShape(coins, T1, 2_000_000n), (e) => e.code === "short");
  assert.throws(() => payoutShape(coins, T1, 3_000n), (e) => e.code === "too-small");
  const many = Array.from({ length: MAX_INPUTS + 4 }, (_, k) => coin(k + 10, 100_000));
  assert.throws(() => payoutShape(many, T1, 900_000n), (e) => e.code === "scattered");
});

test("vault transactions are NU8 transactions: into Bonsai, and out with a Bonsai signature", async () => {
  const keys = openKeys(SECRET).zcash("coin-a"), height = 3_690_000;
  // what arrived on the transit address moves behind Bonsai
  const arrived = [{ txid: "aa".repeat(32), index: 1, value: "500000" }];
  const moved = await intoVault(keys, arrived, { send: false, height });
  const tx = decode(unhex(moved.hex));
  assert.equal(tx.transparent.pqOutputs.length, 1, "one Bonsai output");
  assert.equal(tx.transparent.pqOutputs[0].value, BigInt(moved.zat));
  assert.equal(BigInt(moved.zat) + BigInt(moved.feeZat), 500_000n);
  // a burn is paid out of the vault with a Bonsai signature
  const vaultCoin = { txid: moved.txid, index: 0, value: moved.zat };
  const paid = await payOut(keys, [vaultCoin], T1, 120_000n, { send: false, height });
  assert.equal(paid.inputs, 1); assert.equal(BigInt(paid.paidZat) + BigInt(paid.feeZat), 120_000n);
  assert.ok(paid.bytes > 7_800, "a Bonsai signature is 7,812 bytes");
  const out = decode(unhex(paid.hex));
  assert.equal(out.transparent.pqInputs.length, 1, "spent with one Bonsai signature");
  assert.equal(out.transparent.outputs[0].value, BigInt(paid.paidZat));
});

test("records: a conditional write never overwrites a change made in between", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nu8-pad-")), store = folderStore(dir);
  try {
    assert.equal(await readJson(store, "a.json"), null);
    assert.ok(await putJson(store, "a.json", { n: 1 }, { ifTag: null }));
    assert.equal(await putJson(store, "a.json", { n: 9 }, { ifTag: null }), false, "only if absent");
    const first = await readJson(store, "a.json");
    await putJson(store, "a.json", { n: 2 });
    assert.equal(await putJson(store, "a.json", { n: 3 }, { ifTag: first.tag }), false, "the record changed since it was read");
    await Promise.all(Array.from({ length: 8 }, () => update(store, "a.json", (r) => { r.n += 1; return r; }, { tries: 40 })));
    assert.equal((await readJson(store, "a.json")).value.n, 10);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("without a key the launchpad is closed: it reads, and refuses to make a coin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nu8-pad-")), store = folderStore(dir);
  const solana = { platformOf: () => "", platformInfo: async () => null };
  try {
    const pad = createPad({ store, solana, publicUrl: "https://example.org/api" });
    const s = await pad.state();
    assert.equal(s.mode, "closed"); assert.equal(s.open, false); assert.match(s.rules.custody, /holds the key/);
    await assert.rejects(() => pad.create({ name: "A", symbol: "AAA" }), (e) => e.code === "not-open" && e.status === 503);
    assert.equal(pad.tickAllowed("Bearer anything"), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Bitcoin refund addresses: every mainnet form, and nothing else", async () => {
  const { readBitcoinAddress } = await import("../lib/btc-address.mjs");
  const good = { "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa": "p2pkh", "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy": "p2sh", "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq": "p2wpkh", "BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4": "p2wpkh",
    "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3": "p2wsh", "bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297": "p2tr", "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0": "p2tr" };
  for (const [address, kind] of Object.entries(good)) { const r = readBitcoinAddress(address); assert.ok(r.ok, address); assert.equal(r.kind, kind); assert.equal(r.network, "mainnet"); }
  assert.equal(readBitcoinAddress("BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4").address, "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
  const bad = ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb",                               // one character changed
    "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdx",                                   // one character changed
    "bc1Qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",                                   // mixed case
    "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", "mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn",   // test network
    "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh",                                   // version 0 with the Taproot checksum
    "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd",               // version 1 with the old checksum
    "t1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs", "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", "", null, "bc1"];
  for (const address of bad) { const r = readBitcoinAddress(address); assert.equal(r.ok, false, String(address)); assert.ok(r.reason.length > 10); }
});
