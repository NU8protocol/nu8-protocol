// The launchpad's routes, added to the engine's own. Reads are open to anyone; the routes that make the
// server act (a new coin, a pulse, a burn) are budgeted per address.

export function padRoutes({ pad, json, allow }) {
  const slow = (what) => json(429, { error: "slow-down", message: "Too many " + what + " from this address. Wait a minute." });
  const idOf = (req) => String((req.query && (req.query.id || req.query.mint)) || (req.body && (req.body.id || req.body.mint)) || "");
  return {
    async "GET /v1/pad"() { return json(200, await pad.state()); },
    async "GET /v1/pad/quote"(req) { return json(200, await pad.quote({ sol: req.query.sol, percent: req.query.percent, payWith: String(req.query.payWith || "").toLowerCase() })); },
    async "GET /v1/pad/coins"(req) { return json(200, await pad.list({ sort: req.query.sort === "mcap" ? "mcap" : "new" })); },
    async "POST /v1/pad/coins"(req) {
      if (!allow(req.ip, "pad-create", 4)) return slow("launches");
      return json(200, await pad.create(req.body || {}));
    },
    // One coin. While it waits for its deposit, each read also lets the server look for it and launch.
    async "GET /v1/pad/coin"(req) {
      const rec = await pad.find(idOf(req));
      if (rec && (rec.status === "awaiting_funds" || rec.status === "launching") && allow(req.ip, "pad-advance", 20)) await pad.work(rec.id).catch(() => null);
      return json(200, await pad.coin(idOf(req)));
    },
    async "GET /v1/pad/vault"(req) { return json(200, await pad.vault(idOf(req))); },
    async "GET /v1/pad/stats"() { return json(200, await pad.stats()); },
    async "GET /v1/pad/meta"(req) {
      const m = await pad.metadata(String(req.query.id || "").replace(/\.json$/, ""));
      return m ? json(200, m, { "cache-control": "public, max-age=300" }) : json(404, { error: "not-found", message: "No such coin." });
    },
    async "GET /v1/pad/image"(req) {
      const p = await pad.picture(String(req.query.id || ""));
      if (!p) return json(404, { error: "not-found", message: "No such image." });
      return { status: 200, headers: { "content-type": p.type, "cache-control": "public, max-age=86400", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" }, body: p.bytes };
    },
    async "POST /v1/pad/trade/build"(req) {
      if (!allow(req.ip, "pad-trade", 20)) return slow("trades");
      return json(200, await pad.tradeBuild(req.body || {}));
    },
    async "POST /v1/pad/launch/build"(req) {
      if (!allow(req.ip, "pad-trade", 20)) return slow("requests");
      return json(200, await pad.launchBuild(req.body || {}));
    },
    async "POST /v1/pad/launch/sent"(req) {
      if (!allow(req.ip, "pad-trade", 20)) return slow("requests");
      return json(200, await pad.launchSent(req.body || {}));
    },
    async "POST /v1/pad/pay/build"(req) {
      if (!allow(req.ip, "pad-trade", 20)) return slow("requests");
      return json(200, await pad.payBuild(req.body || {}));
    },
    async "POST /v1/pad/burn/build"(req) {
      if (!allow(req.ip, "pad-burn", 12)) return slow("burns");
      return json(200, await pad.burnBuild(idOf(req), req.body || {}));
    },
    async "POST /v1/pad/burn/submit"(req) {
      if (!allow(req.ip, "pad-burn", 12)) return slow("burns");
      return json(200, await pad.burnSubmit(req.body || {}));
    },
    async "GET /v1/pad/burn"(req) { return json(200, await pad.burnStatus(String(req.query.signature || ""))); },
    // An open page asks the server to do what is due for the coin it shows. A lease lets one caller in at a time.
    async "POST /v1/pad/pulse"(req) {
      if (!allow(req.ip, "pad-pulse", 6)) return slow("pulses");
      const rec = await pad.find(idOf(req));
      if (!rec) return json(404, { error: "no-coin", message: "No coin with that id." });
      return json(200, await pad.work(rec.id));
    },
    // The scheduled pass over every coin. Only the scheduler, which knows the secret, can call it.
    async "GET /v1/pad/tick"(req) {
      if (!pad.tickAllowed(req.headers.authorization || "")) return json(401, { error: "not-allowed", message: "This route is for the scheduler." });
      return json(200, await pad.tick({}));
    },
  };
}
