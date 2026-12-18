// Local server:  node lib/serve.mjs   (port 8807). The same app runs behind /api when hosted.
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { createApp } from "./app.mjs";

const env = (name, fallback = "") => (process.env && process.env[name]) || fallback;
const port = Number(env("PORT", "8807"));
const readJson = (url) => { try { return existsSync(url) ? JSON.parse(readFileSync(url, "utf8")) : null; } catch { return null; } };

export const optionsFromEnv = () => ({
  rpcUrl: env("SOLANA_RPC"),
  site: env("NU8_SITE"),
  publicUrl: env("NU8_PUBLIC_URL", "http://localhost:" + port),
  links: readJson(new URL("../site/links.json", import.meta.url)) || readJson(new URL("./links.json", import.meta.url)) || {},
  mainnetProof: readJson(new URL("../test/fixtures/mainnet-proof.json", import.meta.url)),
});

export async function toRequest(req, prefix = "") {
  const url = new URL(req.url, "http://x");
  // Behind the hosted rewrite the path arrives as ?__path=v1/health; locally it is the path itself.
  const routed = url.searchParams.get("__path"); url.searchParams.delete("__path");
  let body = null, badBody = false, given;
  // A host that parses the body itself throws from this getter when the JSON is broken.
  try { given = req.body; } catch { given = undefined; badBody = req.method === "POST"; }
  const parse = (text) => { try { const v = JSON.parse(text || "{}"); if (v === null || typeof v !== "object" || Array.isArray(v)) { badBody = true; return {}; } return v; } catch { badBody = true; return {}; } };
  if (badBody) body = {};
  else if (req.method === "POST" && given !== undefined) {
    if (typeof given === "string") body = parse(given);
    else if (Buffer.isBuffer(given)) body = parse(given.toString("utf8"));
    else if (given === null || typeof given !== "object" || Array.isArray(given)) { badBody = true; body = {}; }
    else body = given;
  } else if (req.method === "POST") {
    const chunks = []; let size = 0;
    // Read to the end even when it is too long, so the connection stays usable; the bytes are dropped.
    for await (const c of req) { size += c.length; if (size <= 800_000) chunks.push(c); }
    if (size > 800_000) { badBody = "too-large"; body = {}; } else body = parse(Buffer.concat(chunks).toString("utf8"));
  }
  const headers = {}; for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  const path = routed !== null ? "/" + routed.replace(/^\/+/, "") : prefix && url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) || "/" : url.pathname;
  return { method: req.method, path, query: Object.fromEntries(url.searchParams), headers, body, badBody, ip: (headers["x-forwarded-for"] || "").split(",")[0].trim() || (req.socket && req.socket.remoteAddress) || "" };
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("lib/serve.mjs")) {
  const app = createApp(optionsFromEnv());
  http.createServer(async (req, res) => {
    const out = await app.handle(await toRequest(req));
    res.writeHead(out.status, out.headers); res.end(out.body);
  }).listen(port, () => console.log("NU8 Protocol engine on http://localhost:" + port));
}
