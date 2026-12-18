// Pushes on the live API:  node scripts/stress-live.mjs https://…     Reads only. Nothing here can be mined.
// Odd inputs must be refused with a 4xx and a reason, never a 5xx; bursts must all answer; times are printed.
const site = (process.argv[2] || "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(site)) { console.error("usage: node scripts/stress-live.mjs https://the-site"); process.exit(1); }
const api = site + (site.includes("localhost") ? "" : "/api");
let pass = 0, fail = 0;
const ok = (name, good, note = "") => { console.log((good ? "  ok   " : "  FAIL ") + name + (note ? "  · " + note : "")); good ? pass++ : fail++; };
const call = async (path, init) => { const t = Date.now(); try { const r = await fetch(api + path, { ...init, signal: AbortSignal.timeout(60_000) }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ } return { status: r.status, json, text, ms: Date.now() - t }; } catch (e) { return { status: 0, json: null, text: String(e.message), ms: Date.now() - t }; } };
const post = (path, body, raw) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: raw ?? JSON.stringify(body) });
const refused = (r) => r.status >= 400 && r.status < 500 && r.json && typeof r.json.error === "string";

const TX = "0e98e9025f72ea3e5503837a4b811ddcb5baa0f7a17b44a642739895300791a8";
const odd = [
  ["/v1/tx", "no id"], ["/v1/tx?txid=", "empty id"], ["/v1/tx?txid=" + "f".repeat(64), "an id that does not exist"], ["/v1/tx?txid=" + TX + "0", "65 characters"],
  ["/v1/tx?txid=" + TX + "&network=moon", "unknown network"], ["/v1/tx?txid=%00%00", "control characters"], ["/v1/tx?txid=" + "g".repeat(64), "not hexadecimal"],
  ["/v1/address", "no address"], ["/v1/address?address=" + "a".repeat(5000), "a 5,000 character address"], ["/v1/address?address=t1", "a short address"],
  ["/v1/address?address=<script>alert(1)</script>", "markup"], ["/v1/coins", "no address"], ["/v1/coins?address=zs1qqqq", "a shielded address"],
  ["/v1/fee?legacyInputs=-1", "a negative count"], ["/v1/fee?legacyInputs=1e9&bonsaiOutputs=1", "a billion inputs"], ["/v1/fee?legacyInputs=abc", "letters for a count"],
  ["/v1/route/quote", "no asset"], ["/v1/route/quote?asset=SOL", "no amount"], ["/v1/route/quote?asset=SOL&amount=-1", "a negative amount"], ["/v1/route/quote?asset=SOL&amount=0", "zero"],
  ["/v1/route/quote?asset=SOL&amount=0.000001", "below the route's minimum"], ["/v1/route/quote?asset=SOL&amount=1e30", "an absurd amount"], ["/v1/route/quote?asset=SOL&amount=NaN", "not a number"],
  ["/v1/route/quote?asset=SOL&amount=100000", "above the cap"], ["/v1/route/status", "no deposit address"], ["/v1/route/status?deposit=nope", "a bad deposit address"],
  ["/v1/nothing", "an unknown route"], ["/v2/health", "an unknown version"],
];
console.log("odd inputs");
for (const [path, what] of odd) { const r = await call(path); ok(what, refused(r), r.status + (r.json ? " " + r.json.error : " " + r.text.slice(0, 60)) + " · " + r.ms + " ms"); }
const oddPosts = [
  ["/v1/tx/decode", {}, null, "decode with no bytes"], ["/v1/tx/decode", { hex: "zz" }, null, "decode with letters"], ["/v1/tx/decode", { hex: "00" }, null, "decode of one byte"],
  ["/v1/tx/decode", null, "{not json", "decode with broken JSON"], ["/v1/tx/decode", { hex: "ab".repeat(600_000) }, null, "decode of 600,000 bytes"],
  ["/v1/broadcast", {}, null, "relay with no bytes"], ["/v1/broadcast", { hex: "ff".repeat(200) }, null, "relay of noise"], ["/v1/broadcast", { hex: 12 }, null, "relay with a number"],
  ["/v1/route/open", {}, null, "open with nothing"], ["/v1/route/open", { asset: "SOL", amount: "0.05", payer: "nope", transit: "t1nope" }, null, "open with bad addresses"],
  ["/v1/route/open", { asset: "SOL", amount: "0.05", payer: "11111111111111111111111111111111", transit: "tu18nrpg939z2raypgs7lgu4larvlqyj6lrpk479aq6uzyajrhqa804ylwuqt8ral7q5w8els0yz2m295meysdsejvv" }, null, "open paying a Bonsai address directly"],
  ["/v1/route/sent", {}, null, "sent with nothing"], ["/v1/solana/send", {}, null, "send with nothing"], ["/v1/solana/send", { tx: "AAAA" }, null, "send of noise"],
];
for (const [path, body, raw, what] of oddPosts) { const r = await post(path, body, raw); ok(what, refused(r), r.status + (r.json ? " " + r.json.error : " " + r.text.slice(0, 60)) + " · " + r.ms + " ms"); }
{ const r = await call("/v1/health", { method: "DELETE" }); ok("a method that is not allowed", r.status >= 400 && r.status < 500, String(r.status)); }
{ const r = await call("/v1/health", { method: "OPTIONS", headers: { origin: "https://example.org", "access-control-request-method": "POST" } }); ok("a browser preflight", r.status < 300, String(r.status)); }

console.log("\nbursts");
for (const [path, n] of [["/v1/health", 12], ["/v1/network", 12], ["/v1/tx?txid=" + TX, 8], ["/v1/proof", 12], ["/v1/spec", 20], ["/v1/route/quote?asset=SOL&amount=0.05", 4]]) {
  const rs = await Promise.all(Array.from({ length: n }, () => call(path)));
  const good = rs.filter((r) => r.status === 200).length, limited = rs.filter((r) => r.status === 429).length, ms = rs.map((r) => r.ms).sort((a, b) => a - b);
  ok(n + " at once on " + path.split("?")[0], good + limited === n, good + " answered, " + limited + " rate limited · median " + ms[Math.floor(n / 2)] + " ms, slowest " + ms[n - 1] + " ms");
}
console.log("\nsame answer twice");
{ const a = await call("/v1/tx?txid=" + TX), b = await call("/v1/tx?txid=" + TX); ok("a transaction reads the same twice", a.json && b.json && JSON.stringify(a.json.signatures) === JSON.stringify(b.json.signatures) && a.json.recomputed.txid === b.json.recomputed.txid, b.ms + " ms the second time"); }
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
