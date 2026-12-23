// Puts together the folder that goes online:  node scripts/deploy.mjs
//   public/          the page, its scripts, the bundled engine, llms.txt
//   public/source/   the engine as it runs, readable
//   api/, lib/, core/  the function behind /api/*
// The site's address is read from NU8_SITE or data/site.txt. Never sent: data/, node_modules.
// It refuses to finish if a file to publish contains a word listed in data/never-publish.txt.
import { readFileSync, writeFileSync, rmSync, mkdirSync, copyFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const src = join(dirname(fileURLToPath(import.meta.url)), ".."), out = join(src, "..", "..", "online", "nu8-protocol");
const read = (p, d = "") => (existsSync(p) ? readFileSync(p, "utf8") : d);
const site = (process.env.NU8_SITE || read(join(src, "data", "site.txt")).trim()).replace(/\/+$/, "");
if (!/^https:\/\//.test(site)) { console.error("No site address: set NU8_SITE or write it in data/site.txt."); process.exit(1); }
const links = JSON.parse(read(join(src, "site", "links.json"), "{}"));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

execFileSync(process.execPath, [join(src, "scripts", "bundle.mjs")], { stdio: "inherit" });
for (const p of ["public", "api", "lib", "core", "test"]) rmSync(join(out, p), { recursive: true, force: true });
for (const p of ["public/assets", "public/source", "api", "lib", "core", "test/fixtures"]) mkdirSync(join(out, p), { recursive: true });
writeFileSync(join(out, ".gitignore"), [".vercel", "node_modules", ".env*", ""].join("\n"));

// the page
const stamp = Date.now().toString(36);
let page = readFileSync(join(src, "site", "index.html"), "utf8").replaceAll("%%ORIGIN%%", site);
page = page.replace('<script src="tree.js"></script>', "<script>window.NU8_LINKS=" + JSON.stringify({ x: links.x || "", github: links.github || "", ca: links.ca || "" }).replace(/</g, "\\u003c") + '</script>\n<script src="tree.js?' + stamp + '"></script>')
  .replace('<script type="module" src="app.js"></script>', '<script type="module" src="app.js?' + stamp + '"></script>').replace('href="style.css"', 'href="style.css?' + stamp + '"');
writeFileSync(join(out, "public", "index.html"), page);
// the launchpad page
let padPage = readFileSync(join(src, "site", "pad.html"), "utf8").replaceAll("%%ORIGIN%%", site).replaceAll('href="index.html"', 'href="./"');
padPage = padPage.replace('<script type="module" src="pad.js"></script>', "<script>window.NU8_LINKS=" + JSON.stringify({ x: links.x || "", github: links.github || "", ca: links.ca || "" }).replace(/</g, "\\u003c") + '</script>\n<script type="module" src="pad.js?' + stamp + '"></script>').replace('href="style.css"', 'href="style.css?' + stamp + '"');
writeFileSync(join(out, "public", "pad.html"), padPage);
// the API page
let docsPage = readFileSync(join(src, "site", "docs.html"), "utf8").replaceAll("%%ORIGIN%%", site).replaceAll('href="index.html', 'href="./').replaceAll('href="pad.html', 'href="pad').replaceAll('href="docs.html', 'href="docs');
docsPage = docsPage.replace('<script type="module" src="docs.js"></script>', "<script>window.NU8_LINKS=" + JSON.stringify({ x: links.x || "", github: links.github || "", ca: links.ca || "" }).replace(/</g, "\\u003c") + '</script>\n<script type="module" src="docs.js?' + stamp + '"></script>').replace('href="style.css"', 'href="style.css?' + stamp + '"');
writeFileSync(join(out, "public", "docs.html"), docsPage);
writeFileSync(join(out, "public", "pad.html"), padPage.replaceAll('href="docs.html', 'href="docs'));
writeFileSync(join(out, "public", "index.html"), page.replaceAll('href="pad.html', 'href="pad').replaceAll('href="docs.html', 'href="docs'));
for (const f of ["style.css", "tree.js", "app.js", "pad.js", "docs.js"]) copyFileSync(join(src, "site", f), join(out, "public", f));
for (const a of readdirSync(join(src, "site", "assets"))) if (statSync(join(src, "site", "assets", a)).isFile()) copyFileSync(join(src, "site", "assets", a), join(out, "public", "assets", a));
writeFileSync(join(out, "public", "robots.txt"), ["User-agent: *", "Allow: /", ""].join("\n"));
writeFileSync(join(out, "public", "llms.txt"), readFileSync(join(src, "site", "llms.txt"), "utf8").replaceAll("%%ORIGIN%%", site).replaceAll("%%X%%", links.x || "none yet").replaceAll("%%GITHUB%%", links.github || site + "/source/").replaceAll("%%CA%%", links.ca || "not launched"));

// the function
for (const d of ["lib", "core"]) for (const f of readdirSync(join(src, d))) if (f.endsWith(".mjs")) copyFileSync(join(src, d, f), join(out, d, f));
writeFileSync(join(out, "lib", "links.json"), JSON.stringify({ x: links.x || "", github: links.github || "", ca: links.ca || "" }) + "\n");
for (const f of ["testnet-proof.json", "mainnet-proof.json"]) if (existsSync(join(src, "test", "fixtures", f))) copyFileSync(join(src, "test", "fixtures", f), join(out, "test", "fixtures", f));
// the public address is fixed here, never taken from the request's host
writeFileSync(join(out, "api", "index.mjs"), readFileSync(join(src, "api", "index.mjs"), "utf8").replace("let app;", "process.env.NU8_SITE ||= " + JSON.stringify(site) + ";\nprocess.env.NU8_PUBLIC_URL ||= " + JSON.stringify(site + "/api") + ";\nlet app;"));
const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
writeFileSync(join(out, "package.json"), JSON.stringify({ name: "nu8-protocol", private: true, type: "module", engines: { node: ">=20" }, dependencies: pkg.dependencies,
  // a websocket helper of the Solana library loads uuid with require(); the newest uuid is ESM only and the hosted runtime refuses that
  overrides: { "rpc-websockets": { uuid: "9.0.1" } } }, null, 2) + "\n");
writeFileSync(join(out, "vercel.json"), JSON.stringify({
  $schema: "https://openapi.vercel.sh/vercel.json", installCommand: "npm install --omit=dev", buildCommand: "", outputDirectory: "public",
  cleanUrls: true,
  rewrites: [{ source: "/api/:path*", destination: "/api/index?__path=:path*" }],
  // the launchpad's engine is woken every two minutes; the route answers only to the scheduler's secret
  crons: [{ path: "/api/v1/pad/tick", schedule: "*/2 * * * *" }],
  functions: { "api/index.mjs": { maxDuration: 60, includeFiles: "{lib,core,test}/**" } },
  headers: [
    { source: "/(.*)", headers: [{ key: "X-Content-Type-Options", value: "nosniff" }, { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }] },
    { source: "/(.*)\\.(js|css)", headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }] },
    { source: "/source/(.*)\\.(mjs|js|md|json|css|txt)", headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }] },
  ],
}, null, 2) + "\n");

// the sources, as they run
const files = [
  ["README.md", "README.md", "What the engine is, how a move works, what it is checked against, what it does not do"],
  ["core/v7.mjs", "v7.mjs", "The version 7 transaction: decode, encode, id, auth digest, signature digests"],
  ["core/bonsai.mjs", "bonsai.mjs", "The Bonsai post-quantum signature: keys, signing, verification"],
  ["core/blake2s.mjs", "blake2s.mjs", "One BLAKE2s compression with its rounds written out: what makes Bonsai fast"],
  ["scripts/make-blake2s.mjs", "make-blake2s.mjs", "Writes blake2s.mjs"],
  ["scripts/bench.mjs", "bench.mjs", "Times a Bonsai key, a signature and a verification, fast and plain"],
  ["core/script.mjs", "script.mjs", "Bonsai bodies, commitments and input scripts"],
  ["core/address.mjs", "address.mjs", "Zcash addresses, with the NU8 forms tu1 and zu1"],
  ["core/keys.mjs", "keys.mjs", "Bonsai keys from a wallet seed, the transit key, the twenty-four words"],
  ["core/build.mjs", "build.mjs", "Plans, prices and signs a transaction, then verifies its own work"],
  ["core/check.mjs", "check.mjs", "Verifies every transparent signature, ECDSA or Bonsai"],
  ["core/bytes.mjs", "bytes.mjs", "Byte helpers"],
  ["core/browser.mjs", "browser.mjs", "What the page loads, before bundling"],
  ["lib/app.mjs", "app.mjs", "Every route of the API"],
  ["lib/chain.mjs", "chain.mjs", "Reading Zcash and relaying signed transactions"],
  ["lib/bridge.mjs", "bridge.mjs", "From Solana to native ZEC"],
  ["lib/serve.mjs", "serve.mjs", "The HTTP side"],
  ["lib/pad.mjs", "pad.mjs", "The launchpad: launches, fees into ZEC, vaults, burns"],
  ["lib/pad-solana.mjs", "pad-solana.mjs", "The launchpad on Raydium LaunchLab"],
  ["lib/pad-vault.mjs", "pad-vault.mjs", "A coin's Bonsai vault: moves in, payouts"],
  ["lib/pad-keys.mjs", "pad-keys.mjs", "How each coin's wallet and vault derive from one secret"],
  ["lib/btc-address.mjs", "btc-address.mjs", "Reads a Bitcoin address, for the refund of a launch paid in BTC"],
  ["lib/pad-store.mjs", "pad-store.mjs", "Where the launchpad keeps its records"],
  ["lib/pad-routes.mjs", "pad-routes.mjs", "The launchpad's routes"],
  ["lib/mcp.mjs", "mcp.mjs", "The API as Model Context Protocol tools, for agents"],
  ["test/mcp.test.mjs", "mcp.test.mjs", "The agents' door: its tests"],
  ["lib/rpc.mjs", "rpc.mjs", "Zcash NU8 over JSON-RPC"],
  ["lib/swap.mjs", "swap.mjs", "Quantum Swap: a swap's numbers, and what each destination protects"],
  ["test/swap.test.mjs", "swap.test.mjs", "Quantum Swap: its tests"],
  ["test/rpc.test.mjs", "rpc.test.mjs", "The JSON-RPC door: its tests"],
  ["site/pad.js", "site-pad.js", "The launchpad page's script"],
  ["site/docs.js", "site-docs.js", "The API page: its routes and its console"],
  ["test/pad.test.mjs", "pad.test.mjs", "The launchpad's tests"],
  ["api/index.mjs", "api-index.mjs", "The hosted function"],
  ["site/app.js", "site-app.js", "The page's script: verifier, vault, move"],
  ["site/tree.js", "site-tree.js", "The tree of the hero and how it reacts to the pointer"],
  ["test/engine.test.mjs", "engine.test.mjs", "The tests"],
  ["test/fixtures/zip-0333.json", "vectors-zip-0333.json", "Official key derivation vectors"],
  ["test/fixtures/zip-0248-pq.json", "vectors-zip-0248-pq.json", "Official version 7 transaction vectors"],
  ["test/fixtures/testnet-proof.json", "testnet-proof.json", "The transactions this engine wrote on testnet"],
  ["scripts/testnet-proof.mjs", "testnet-proof.mjs", "How those testnet transactions were made"],
  ["scripts/check-live.mjs", "check-live.mjs", "The checks run against the live site after each release"],
  ["scripts/bundle.mjs", "bundle.mjs", "Bundles the engine for the page"],
  ["package.json", "package.json", "Dependencies"],
];
for (const [from, to] of files) copyFileSync(join(src, from), join(out, "public", "source", to));
writeFileSync(join(out, "public", "source", "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NU8 Protocol · source</title>
<link rel="icon" href="../assets/icon.png" type="image/png">
<style>body{background:#060606;color:#EDE8DC;font:15px/1.6 ui-monospace,Menlo,Consolas,monospace;max-width:900px;margin:0 auto;padding:48px 24px}a{color:#F4B728;text-decoration:none}a:hover{text-decoration:underline}h1{font-size:18px;font-weight:500;margin:0 0 6px}p{color:#A8A397;margin:0 0 28px}li{list-style:none;display:grid;grid-template-columns:250px 1fr;gap:16px;padding:11px 0;border-top:1px solid #23221D}ul{padding:0}span{color:#A8A397}@media(max-width:640px){li{grid-template-columns:1fr;gap:2px}}</style></head><body>
<h1>nu8 protocol · source</h1><p>The engine as it runs behind <a href="../">${esc(site.replace(/^https:\/\//, ""))}</a>. No audit.</p>
<ul>${files.map(([, to, what]) => `<li><a href="${to}">${to}</a><span>${esc(what)}</span></li>`).join("")}</ul></body></html>\n`);

// nothing that must stay private goes out
const banned = read(join(src, "data", "never-publish.txt")).split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter((s) => s && !s.startsWith("#"));
const textual = new Set([".html", ".js", ".mjs", ".css", ".json", ".md", ".txt", ".svg"]);
const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? (f === ".vercel" || f === "node_modules" ? [] : walk(p)) : [p]; });
const bad = [];
for (const p of walk(out)) {
  if (!textual.has(extname(p))) continue;
  const raw = readFileSync(p, "utf8"), t = raw.toLowerCase();
  for (const w of banned) if (t.includes(w)) bad.push(p.slice(out.length + 1) + ": " + w);
  if (/"words"\s*:|PRIVATE KEY/.test(raw)) bad.push(p.slice(out.length + 1) + ": looks like key material");
}
if (!banned.length) bad.push("data/never-publish.txt is missing or empty");
if (bad.length) { console.error("Not ready to publish:\n  " + bad.join("\n  ")); for (const p of ["public", "api", "lib", "core", "test"]) rmSync(join(out, p), { recursive: true, force: true }); process.exit(1); }
console.log("Ready in " + out + "\n  site " + site + "\n  " + walk(out).length + " files, " + files.length + " sources. Next: npx vercel deploy --prod --yes (from that folder), then node scripts/check-live.mjs " + site);
