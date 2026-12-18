// The proof that this engine writes NU8 transactions a real network accepts, on Zcash TESTNET (coins
// without value). It moves faucet coins from an ordinary transparent address into a Bonsai output,
// then spends that Bonsai output with a post-quantum signature.
//
//   node scripts/testnet-proof.mjs address      the two test addresses (creates the test seed on first use)
//   node scripts/testnet-proof.mjs claim        asks the public testnet faucet for coins
//   node scripts/testnet-proof.mjs into         transparent -> Bonsai
//   node scripts/testnet-proof.mjs out          Bonsai -> transparent, signed with Bonsai
//   node scripts/testnet-proof.mjs status
//
// The test seed lives in data/ (never published) and only ever holds testnet coins.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { bonsaiKey, transitKey } from "../core/keys.mjs";
import { plan, signAll } from "../core/build.mjs";
import { tip, unspent, coinAt, broadcast, explorerLink } from "../lib/chain.mjs";
import { hex, unhex } from "../core/bytes.mjs";

const NET = "testnet";
const here = (p) => new URL(p, import.meta.url);
const SEED = here("../data/testnet-seed.hex"), RECORD = here("../test/fixtures/testnet-proof.json");
mkdirSync(here("../data/"), { recursive: true });
if (!existsSync(SEED)) writeFileSync(SEED, randomBytes(32).toString("hex"));
const seed = unhex(readFileSync(SEED, "utf8").trim());
const record = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, "utf8")) : { network: NET, note: "Written and signed by this engine, accepted by Zcash testnet.", steps: [] };
const save = () => writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");

const transit = transitKey(seed, { network: NET });
const bonsai = bonsaiKey(seed, { network: NET });
const coins = async (address) => Promise.all((await unspent(address, NET)).map((u) => coinAt(u.txid, u.index, NET)));

const command = process.argv[2] || "status";
if (command === "address" || command === "status") {
  const t = await tip(NET);
  console.log("testnet height", t.height, "NU8 active:", t.nu8.active);
  console.log("transparent:", transit.address);
  console.log("bonsai     :", bonsai.address);
  if (command === "status") {
    for (const [name, a] of [["transparent", transit.address], ["bonsai", bonsai.address]]) {
      const list = await unspent(a, NET).catch((e) => "unreadable: " + e.message);
      console.log(name, "coins:", JSON.stringify(list));
    }
    console.log(JSON.stringify(record.steps, null, 1));
  }
} else if (command === "claim") {
  const r = await fetch("https://faucet.testnet.valargroup.dev/api/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: transit.address }) });
  console.log(r.status, (await r.text()).slice(0, 500));
} else if (command === "into" || command === "out") {
  const t = await tip(NET);
  const from = command === "into" ? transit.address : bonsai.address, to = command === "into" ? bonsai.address : transit.address;
  const list = await coins(from);
  if (!list.length) { console.log("no coin at", from); process.exit(1); }
  const p = plan({ coins: list.slice(0, 1), pay: [{ address: to }], sweep: true, height: t.height, network: NET });
  const started = Date.now();
  const s = signAll(p, command === "into" ? { transit } : { bonsai });
  console.log(command, s.bytes, "bytes, fee", p.fee.toString(), "zat, signed and self-verified in", Date.now() - started, "ms");
  const sent = await broadcast(s.hex, NET);
  console.log("accepted:", JSON.stringify(sent));
  record.steps.push({
    step: command === "into" ? "transparent to Bonsai" : "Bonsai to transparent (Bonsai signature)",
    txid: s.txid, bytes: s.bytes, feeZat: p.fee.toString(), valueZat: p.outputs[0].value.toString(),
    from, to, heightAtSend: t.height, link: explorerLink(s.txid, NET),
  });
  save();
} else console.log("unknown command");
