// How long Bonsai takes on this machine: making a key, signing, verifying, with the fast hashing (what the
// engine runs) and with the plain one (the hash library called once per node).   node scripts/bench.mjs [rounds]
import { generate, sign, verify, usePlainHashing } from "../core/bonsai.mjs";

const rounds = Math.max(1, Number(process.argv[2]) || 5);
const bytes = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 131 + seed * 17 + 7) & 255);
const ms = (f) => { const t = performance.now(); const out = f(); return [performance.now() - t, out]; };
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

const secret = bytes(40, 1), publicSeed = bytes(20, 2);
const hex = (u) => Array.from(u.subarray(0, 8), (x) => x.toString(16).padStart(2, "0")).join("");

function run(isPlain) {
  usePlainHashing(isPlain);
  const times = { key: [], sign: [], signWithoutKeptKey: [], verify: [] };
  let last;
  for (let r = 0; r < rounds; r++) {
    const [g, key] = ms(() => generate(secret, publicSeed));
    const message = bytes(32, 10 + r);
    const [s, made] = ms(() => sign(secret, publicSeed, message, new Uint8Array(0), key.topLeaves));
    const [c] = ms(() => sign(secret, publicSeed, message));
    const [v, ok] = ms(() => { let good = true; for (let i = 0; i < 20; i++) good = verify(made.publicKey, message, made.signature) && good; return good; });
    if (!ok) throw new Error("a signature did not verify");
    times.key.push(g); times.sign.push(s); times.signWithoutKeptKey.push(c); times.verify.push(v / 20);
    last = made;
  }
  usePlainHashing(false);
  return { keyMs: median(times.key), signMs: median(times.sign), signWithoutKeptKeyMs: median(times.signWithoutKeptKey), verifyMs: median(times.verify), signature: hex(last.signature) };
}

run(false);                                       // once to warm up
const fast = run(false), plain = run(true);
if (fast.signature !== plain.signature) throw new Error("the two implementations disagree");
const round = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== "signature").map(([k, v]) => [k, +v.toFixed(k === "verifyMs" ? 3 : 1)]));
console.log(JSON.stringify({
  rounds,
  fast: round(fast),
  plain: round(plain),
  timesFaster: { key: +(plain.keyMs / fast.keyMs).toFixed(1), sign: +(plain.signMs / fast.signMs).toFixed(1), verify: +(plain.verifyMs / fast.verifyMs).toFixed(1) },
  sameSignature: true,
}, null, 1));
