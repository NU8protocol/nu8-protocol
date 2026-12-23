// node --test test/     Quantum Swap, without network: how the route's answer is turned into a swap's numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { swapView, destinationOf, readBalances, zecText, DESTINATIONS, QUOTE_SECONDS } from "../lib/swap.mjs";

// the shape lib/bridge.mjs returns for one SOL
const routeAnswer = (over = {}) => ({
  pay: { asset: "SOL", amount: "1", base: "1000000000", usd: "59.61" },
  arrive: { zat: "8549419", atLeastZat: "8463904", usd: "59.20" },
  seconds: 120, route: "NEAR Intents 1Click", source: "https://route.test",
  bridge: { quotedAt: "2026-12-23T08:00:00.000Z", signature: "ed25519:abc", id: "q1", withdrawFeeZat: null }, ...over,
});

test("a swap into Bonsai: the NU8 fee is taken off, the rate is not", () => {
  const s = swapView(routeAnswer(), { to: "bonsai", nu8FeeZat: 2000n });
  assert.equal(s.to.estimatedZat, "8547419");
  assert.equal(s.to.minimumZat, "8461904");
  assert.equal(s.to.minimum, "0.08461904");
  assert.deepEqual(s.rate, { one: "1 SOL", zec: "0.08549419", zat: "8549419" });
  assert.equal(s.fees.protocol, "0");
  assert.equal(s.fees.nu8TransactionZat, "2000");
  assert.equal(s.lands.postQuantum, true);
  assert.equal(s.lands.private, false);
  assert.equal(s.enough, true);
  assert.equal(s.validForSeconds, QUOTE_SECONDS);
  assert.equal(s.opened, false);
  // a quote opens nothing: it never carries an address
  assert.ok(!JSON.stringify(s).includes("depositAddress"));
});

test("a shielded or a plain swap keeps the whole amount and says what it does not protect", () => {
  const sh = swapView(routeAnswer(), { to: "shielded", nu8FeeZat: 2000n });
  assert.equal(sh.to.minimumZat, "8463904");
  assert.equal(sh.fees.nu8TransactionZat, "0");
  assert.deepEqual([sh.lands.postQuantum, sh.lands.private], [false, true]);
  const t = swapView(routeAnswer(), { to: "transparent", nu8FeeZat: 2000n });
  assert.equal(t.to.estimatedZat, "8549419");
  assert.deepEqual([t.lands.postQuantum, t.lands.private], [false, false]);
});

test("the rate follows the decimals of what is paid", () => {
  const usdc = swapView(routeAnswer({ pay: { asset: "USDC", amount: "25", base: "25000000", usd: "25" }, arrive: { zat: "3580000", atLeastZat: "3544200", usd: "24.9" } }), { to: "bonsai", nu8FeeZat: 2000n });
  assert.deepEqual(usdc.rate, { one: "1 USDC", zec: "0.001432", zat: "143200" });
  const zec = swapView(routeAnswer({ pay: { asset: "ZEC on Solana", amount: "0.5", base: "50000000", usd: "350" }, arrive: { zat: "49800000", atLeastZat: "49302000", usd: "349" } }), { to: "bonsai", nu8FeeZat: 2000n });
  assert.equal(zec.from.asset, "ZEC");
  assert.equal(zec.rate.zec, "0.996");
});

test("a swap too small to pay its own NU8 fee is not enough, and never shows a negative amount", () => {
  const s = swapView(routeAnswer({ arrive: { zat: "1500", atLeastZat: "1400", usd: "0.01" } }), { to: "bonsai", nu8FeeZat: 2000n });
  assert.equal(s.enough, false);
  assert.equal(s.to.minimumZat, "0");
  assert.equal(s.to.estimated, "0");
});

test("only three destinations, and only Bonsai is called post-quantum", () => {
  assert.equal(destinationOf(undefined), "bonsai");
  assert.equal(destinationOf("Shielded"), "shielded");
  assert.throws(() => destinationOf("moon"), (e) => e.code === "bad-destination");
  assert.deepEqual(Object.entries(DESTINATIONS).filter(([, d]) => d.postQuantum).map(([k]) => k), ["bonsai"]);
  assert.deepEqual(Object.entries(DESTINATIONS).filter(([, d]) => d.private).map(([k]) => k), ["shielded"]);
});

test("balances: lamports from the wallet, amounts from the token accounts, zero when an account is missing", () => {
  const tokenAccount = (amount) => { const d = Buffer.alloc(165); d.writeBigUInt64LE(amount, 64); return { data: d, lamports: 2039280 }; };
  const b = readBalances([{ lamports: 2500000000, data: Buffer.alloc(0) }, tokenAccount(12340000n), null]);
  assert.deepEqual(b.SOL, { base: "2500000000", amount: "2.5" });
  assert.deepEqual(b.USDC, { base: "12340000", amount: "12.34" });
  assert.equal(b.ZEC.amount, "0");
  assert.deepEqual(readBalances([null, null, null]).SOL, { base: "0", amount: "0" });
  assert.equal(zecText(100000000n), "1");
});
