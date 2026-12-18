// The hosted function: every /api/* request lands here.
import { createApp } from "../lib/app.mjs";
import { optionsFromEnv, toRequest } from "../lib/serve.mjs";

let app;
export default async function handler(req, res) {
  try {
    app ||= createApp(optionsFromEnv());
    const out = await app.handle(await toRequest(req, "/api"));
    res.writeHead(out.status, out.headers); res.end(out.body);
  } catch (e) {
    app = null; console.error(e);
    res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "internal", message: "The engine could not start." }));
  }
}
