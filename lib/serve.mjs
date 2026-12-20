// Local server:  node lib/serve.mjs   (port 8807). The same app runs behind /api when hosted.
import http from "node:http";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { createApp } from "./app.mjs";
import { folderStore, blobStore } from "./pad-store.mjs";
import { fileURLToPath } from "node:url";

const env = (name, fallback = "") => (process.env && process.env[name]) || fallback;
const port = Number(env("PORT", "8807"));
const readJson = (url) => { try { return existsSync(url) ? JSON.parse(readFileSync(url, "utf8")) : null; } catch { return null; } };

export const optionsFromEnv = () => ({
  rpcUrl: env("SOLANA_RPC"),
  site: env("NU8_SITE"),
  publicUrl: env("NU8_PUBLIC_URL", "http://localhost:" + port),
  links: readJson(new URL("../site/links.json", import.meta.url)) || readJson(new URL("./links.json", import.meta.url)) || {},
  mainnetProof: readJson(new URL("../test/fixtures/mainnet-proof.json", import.meta.url)),
  // the launchpad: its key, where it keeps its records, its platform on LaunchLab, the scheduler's secret
  padKey: env("NU8_PAD_KEY"), padPlatform: env("NU8_PAD_PLATFORM"), tickSecret: env("CRON_SECRET"),
  padStore: env("BLOB_READ_WRITE_TOKEN") ? blobStore() : folderStore(env("NU8_PAD_DATA") || fileURLToPath(new URL("../data/pad", import.meta.url))),
});

export async function toRequest(req, prefix = "") {
  const url = new URL(req.url, "http://x");
  // Behind the hosted rewrite the path arrives as ?__path=v1/health; locally it is the path itself.
  const routed = url.searchParams.get("__path"); url.searchParams.delete("__path");
  let body = null, badBody = false, given, batch = null;
  // A host that parses the body itself throws from this getter when the JSON is broken.
  try { given = req.body; } catch { given = undefined; badBody = req.method === "POST"; }
  const parse = (text) => { try { const v = JSON.parse(text || "{}"); if (Array.isArray(v)) batch = v; if (v === null || typeof v !== "object" || Array.isArray(v)) { badBody = true; return {}; } return v; } catch { badBody = true; return {}; } };
  if (badBody) body = {};
  else if (req.method === "POST" && given !== undefined) {
    if (typeof given === "string") body = parse(given);
    else if (Buffer.isBuffer(given)) body = parse(given.toString("utf8"));
    else if (given === null || typeof given !== "object" || Array.isArray(given)) { if (Array.isArray(given)) batch = given; badBody = true; body = {}; }
    else body = given;
  } else if (req.method === "POST") {
    const chunks = []; let size = 0;
    // Read to the end even when it is too long, so the connection stays usable; the bytes are dropped.
    for await (const c of req) { size += c.length; if (size <= 800_000) chunks.push(c); }
    if (size > 800_000) { badBody = "too-large"; body = {}; } else body = parse(Buffer.concat(chunks).toString("utf8"));
  }
  const headers = {}; for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  const path = routed !== null ? "/" + routed.replace(/^\/+/, "") : prefix && url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) || "/" : url.pathname;
  return { method: req.method, path, query: Object.fromEntries(url.searchParams), headers, body, badBody, batch, ip: (headers["x-forwarded-for"] || "").split(",")[0].trim() || (req.socket && req.socket.remoteAddress) || "" };
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("lib/serve.mjs")) {
  const options = optionsFromEnv();
  // --pad-dev, local only: a throwaway key that never holds funds, and Raydium's own platform as a stand-in,
  // so the launchpad can be built and simulated on mainnet. Nothing is ever sent from a local server.
  if (process.argv.includes("--pad-dev") && !options.padKey) {
    const file = fileURLToPath(new URL("../data/pad-dev-key.txt", import.meta.url));
    if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, randomBytes(32).toString("hex")); }
    options.padKey = readFileSync(file, "utf8").trim(); options.padPlatform ||= "4Bu96XjU84XjPDSpveTVf6LYGCkfW5FK7SNkREWcEfV4";
  }
  const app = createApp(options);
  http.createServer(async (req, res) => {
    const out = await app.handle(await toRequest(req));
    res.writeHead(out.status, out.headers); res.end(out.body);
  }).listen(port, () => console.log("NU8 Protocol engine on http://localhost:" + port));
}
