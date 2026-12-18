// Sets the contract address of $NU8 shown by the site (the "CA" button in the bar, the token section,
// the check line and llms.txt). It reads the address on Solana first and refuses anything that is not
// a token mint.
//
//   node scripts/set-ca.mjs <address>          check on Solana, then write site/links.json
//   node scripts/set-ca.mjs <address> --dry    check only, write nothing
//   node scripts/set-ca.mjs --clear            remove the address again
//
// After it: node scripts/deploy.mjs, publish, then node scripts/check-live.mjs <site>.
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../site/links.json", import.meta.url);
const links = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2), dry = args.includes("--dry"), force = args.includes("--force");
const stop = (m) => { console.error("Refused: " + m); process.exit(1); };
const save = () => writeFileSync(file, JSON.stringify(links).replace(/^\{/, "{ ").replace(/\}$/, " }").replace(/","/g, '", "') + "\n");

if (args.includes("--clear")) { links.ca = ""; save(); console.log("Contract address removed from site/links.json."); process.exit(0); }
const ca = args.find((a) => !a.startsWith("--"));
if (!ca) stop("give the address:  node scripts/set-ca.mjs <address>");

// A Solana address is 32 bytes in base58.
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(s) {
  let n = 0n;
  for (const ch of s) { const i = ALPHABET.indexOf(ch); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch !== "1") break; out.unshift(0); }
  return out;
}
const bytes = base58(ca);
if (!bytes || bytes.length !== 32) stop("this is not a Solana address (32 bytes in base58).");

const RPCS = [process.env.SOLANA_RPC, "https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"].filter(Boolean);
async function rpc(method, params) {
  let last;
  for (const url of RPCS) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
      const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
    } catch (e) { last = e; }
  }
  throw last;
}
const PROGRAMS = { TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "SPL Token", TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Token-2022" };

let info;
try { info = (await rpc("getAccountInfo", [ca, { encoding: "jsonParsed" }])).value; }
catch (e) { stop("Solana did not answer (" + e.message + "). Nothing was written; try again."); }
if (!info) stop("no account at this address on Solana mainnet.");
const program = PROGRAMS[info.owner];
if (!program || info.data?.parsed?.type !== "mint") stop("this account is not a token mint (it is owned by " + info.owner + ").");
const m = info.data.parsed.info, supply = Number(BigInt(m.supply)) / 10 ** m.decimals;

console.log("Token mint found on Solana mainnet");
console.log("  address          " + ca);
console.log("  program          " + program);
console.log("  supply           " + supply.toLocaleString("en-US") + " (" + m.decimals + " decimals)");
console.log("  mint authority   " + (m.mintAuthority || "none: no more can be created"));
console.log("  freeze authority " + (m.freezeAuthority || "none: balances cannot be frozen"));
if (m.mintAuthority && !force) console.log("  note: more of this token can still be created by " + m.mintAuthority + ".");

if (dry) { console.log("\nDry run: nothing written."); process.exit(0); }
links.ca = ca; save();
console.log("\nWritten to site/links.json. Next: node scripts/deploy.mjs, publish, then check-live.");
