// NU8 Protocol launchpad. Everything shown is read from the engine, which reads Solana and Zcash.
const LINKS = window.NU8_LINKS || { x: "", github: "", ca: "" };
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const API = local ? "http://localhost:8807" : location.origin + "/api";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (s, n = 6) => (s && s.length > n * 2 + 2 ? s.slice(0, n) + "…" + s.slice(-n) : s || "");
const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const b64Of = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (bytes) => { let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of bytes) { if (b === 0) s = "1" + s; else break; } return s; };
const zec = (zats, places = 8) => { const n = BigInt(zats || 0), s = (n / 100000000n).toString() + "." + (n % 100000000n).toString().padStart(8, "0").slice(0, places); return s.replace(/0+$/, "").replace(/\.$/, "") || "0"; };
const num = (n, d = 0) => Number(n).toLocaleString("en", { maximumFractionDigits: d });
const usd = (n) => (n == null ? "–" : n >= 1000 ? "$" + (n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : (n / 1e3).toFixed(1) + "K") : "$" + Number(n).toFixed(n < 1 ? 4 : 2));
const pct = (r) => (r * 100).toFixed(r * 100 % 1 ? 2 : 0) + "%";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (box, html, fresh) => { if (fresh) box.innerHTML = ""; const d = document.createElement("div"); d.innerHTML = html; box.appendChild(d); return d; };
const ok = (t) => '<span class="ok">' + esc(t) + "</span>", bad = (t) => '<span class="bad">' + esc(t) + "</span>";
const zx = (id) => '<a href="https://mainnet.zcashexplorer.app/transactions/' + esc(id) + '" target="_blank" rel="noopener">' + esc(short(id, 8)) + "</a>";
const sx = (sig) => '<a href="https://solscan.io/tx/' + esc(sig) + '" target="_blank" rel="noopener">' + esc(short(sig, 6)) + "</a>";
const copyable = (text, label) => '<button class="cp" type="button" data-copy="' + esc(text) + '" title="Copy">' + esc(label || text) + "</button>";
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 90 ? Math.round(s) + " s ago" : s < 5400 ? Math.round(s / 60) + " min ago" : s < 129600 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago"; };

async function api(path, options = {}) {
  let r;
  try { r = await fetch(API + path, { ...options, headers: { ...(options.body ? { "content-type": "application/json" } : {}) } }); }
  catch { throw new Error("The engine did not answer."); }
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, body: j };
}
const ask = async (path, body) => { const r = await api(path, body ? { method: "POST", body: JSON.stringify(body) } : {}); if (!r.ok) throw new Error(r.body.message || r.body.error || "The engine refused (" + r.status + ")."); return r.body; };
const mem = { get(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } }, del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } } };
document.addEventListener("click", (e) => { const b = e.target.closest("[data-copy]"); if (!b) return; navigator.clipboard.writeText(b.dataset.copy).then(() => { const was = b.textContent; b.textContent = "copied"; setTimeout(() => { b.textContent = was; }, 900); }); });

// ---- Solana wallets (Wallet Standard) ----
const wallets = []; let W = null;
const register = (...list) => { for (const w of list) if (w && w.features && w.features["solana:signTransaction"] && !wallets.some((x) => x.name === w.name)) wallets.push(w); };
try {
  window.addEventListener("wallet-standard:register-wallet", (e) => e.detail({ register }));
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register } }));
} catch { /* no wallet */ }
async function connect(w) {
  const out = await w.features["standard:connect"].connect();
  const account = (out.accounts && out.accounts[0]) || w.accounts[0];
  if (!account) throw new Error("The wallet shared no account.");
  W = { wallet: w, account, address: account.address };
  mem.set("nu8.wallet", w.name); paintWallet();
}
function paintWallet() {
  const b = $("wallet"); b.textContent = W ? short(W.address, 4) : "connect wallet"; b.classList.toggle("on", !!W); b.title = W ? "Disconnect " + W.address : "";
  if (W && !$("lsol").value) $("lsol").value = W.address;
  if (!(created && created.payWith === "wallet")) $("lpaywallet").textContent = W ? "pay with my wallet" : "connect a wallet to pay";
}
async function chooseWallet() {
  if (W) { try { const d = W.wallet.features["standard:disconnect"]; if (d) await d.disconnect(); } catch { /* ignore */ } W = null; mem.del("nu8.wallet"); paintWallet(); return false; }
  if (!wallets.length) { alertLine("No Solana wallet found in this browser. Install Phantom, Solflare, Backpack or Jupiter, or open this page in the wallet's own browser."); return false; }
  if (wallets.length === 1) { await connect(wallets[0]).catch((e) => alertLine(e.message)); return !!W; }
  const list = $("picklist"); list.innerHTML = "";
  return new Promise((done) => {
    for (const w of wallets) { const b = document.createElement("button"); b.type = "button"; b.innerHTML = (w.icon ? '<img alt="" src="' + esc(w.icon) + '">' : "") + esc(w.name); b.onclick = () => { $("pick").close(); connect(w).then(() => done(true), (e) => { alertLine(e.message); done(false); }); }; list.appendChild(b); }
    $("pick").showModal();
  });
}
function alertLine(text) { const box = { coin: $("bout"), launch: $("lfollow") }[VIEW] || $("pwhy"); if (box) say(box, bad(text), true); }
async function sendOnSolana(b64) {
  const f = W.wallet.features["solana:signAndSendTransaction"];
  if (f) { const out = await f.signAndSendTransaction({ account: W.account, transaction: bytesOf(b64), chain: "solana:mainnet" }); return b58(out[0].signature); }
  const out = await W.wallet.features["solana:signTransaction"].signTransaction({ account: W.account, transaction: bytesOf(b64), chain: "solana:mainnet" });
  return (await ask("/v1/solana/send", { transaction: b64Of(out[0].signedTransaction) })).signature;
}

// ---- state shared by the views ----
let PAD = null, VIEW = "", COIN = null, timer = null, sortBy = "new";
async function loadPad() {
  PAD = await ask("/v1/pad").catch(() => null);
  const pill = $("pmode"), why = $("pwhy");
  if (!PAD) { pill.textContent = "engine not reachable"; pill.className = "pill"; return; }
  const label = { open: "open · mainnet", local: "local server · simulation only", setup: "not open yet", closed: "not open yet" }[PAD.mode];
  pill.textContent = label; pill.className = "pill " + (PAD.mode === "open" ? "live" : "sim");
  why.textContent = PAD.mode === "closed" || PAD.mode === "setup" ? "Launches open as soon as the launchpad's engine is switched on. Everything else on this page is live." : PAD.mode === "open" ? "Coins launch on Raydium LaunchLab under the platform " + short(PAD.platform.id, 5) + ". The server holds each coin's wallet and vault: custody, not audited." : PAD.why || "";
  const total = PAD.platform.creatorFee + PAD.platform.platformFee + PAD.platform.raydiumFee;
  $("s-fee").textContent = pct(PAD.platform.creatorFee);
  $("k-fee").textContent = pct(total); $("k-coin").textContent = pct(PAD.platform.creatorFee); $("k-split").textContent = pct(PAD.rules.fees.toVault) + " · " + pct(PAD.rules.fees.toLauncher);
  $("h-total").textContent = pct(total); $("h-creator").textContent = pct(PAD.platform.creatorFee); $("h-plat").textContent = pct(PAD.platform.platformFee); $("h-vault").textContent = pct(PAD.rules.fees.toVault); $("h-you").textContent = pct(PAD.rules.fees.toLauncher);
}

// ---- coins ----
async function showHome() {
  ask("/v1/pad/stats").then((s) => { $("s-zec").innerHTML = zec(s.zecInVaultsZat, 4) + " <s>ZEC</s>"; $("s-coins").textContent = num(s.vaults); }).catch(() => {});
  ask("/v1/network").then((n) => { $("s-block").textContent = num(n.height); }).catch(() => {});
  const list = await ask("/v1/pad/coins?sort=" + sortBy).catch(() => ({ coins: [] }));
  const box = $("cards"); box.innerHTML = "";
  for (const c of list.coins) {
    const a = document.createElement("a"); a.className = "card" + (c.kind === "token" ? " tok" : ""); a.href = "#/c/" + c.id;
    a.innerHTML = '<img alt="" loading="lazy" src="' + esc(c.image || "assets/icon.png") + '"><div><b>' + esc(c.name) + "</b><span>$" + esc(c.symbol) + (c.kind === "token" ? " · the protocol's token" : c.status === "pool" ? " · raydium pool" : "") + '</span></div><dl><div><dt>mcap</dt><dd>' + usd(c.marketCapUsd) + "</dd></div><div><dt>vault</dt><dd>" + (c.vaultZat == null ? "–" : zec(c.vaultZat, 4) + " ZEC") + "</dd></div></dl>" + (c.progress != null && c.status !== "pool" ? '<i class="bar"><i style="width:' + Math.round(c.progress * 100) + '%"></i></i>' : "");
    box.appendChild(a);
  }
  $("cards-none").hidden = list.coins.some((c) => c.kind === "coin");
}
$("sort-new").onclick = () => { sortBy = "new"; showHome(); };
$("sort-mcap").onclick = () => { sortBy = "mcap"; showHome(); };

// ---- launch ----
let picture = "", created = null;
const step = (n) => { for (const k of [1, 2, 3]) $("l" + k).hidden = k !== n; [...$("lsteps").children].forEach((s, i) => s.classList.toggle("on", i === n - 1)); };
// Any image becomes a 512 px square, small enough to travel in the request.
function readPicture(file) {
  return new Promise((done, fail) => {
    if (!file || !/^image\//.test(file.type)) return fail(new Error("Pick an image file."));
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement("canvas"), side = Math.min(img.naturalWidth, img.naturalHeight); c.width = c.height = 512;
      c.getContext("2d").drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 512, 512);
      URL.revokeObjectURL(url);
      let out = c.toDataURL("image/webp", 0.9); if (!out.startsWith("data:image/webp")) out = c.toDataURL("image/jpeg", 0.9);
      done(out);
    };
    img.onerror = () => fail(new Error("That file could not be read as an image."));
    img.src = url;
  });
}
async function takePicture(file) { try { picture = await readPicture(file); $("lprev").src = picture; $("lprev").hidden = false; $("ldroptx").textContent = "change the image"; $("l1err").textContent = ""; } catch (e) { $("l1err").innerHTML = bad(e.message); } }
$("limg").onchange = (e) => takePicture(e.target.files[0]);
$("ldrop").ondragover = (e) => { e.preventDefault(); $("ldrop").classList.add("over"); };
$("ldrop").ondragleave = () => $("ldrop").classList.remove("over");
$("ldrop").ondrop = (e) => { e.preventDefault(); $("ldrop").classList.remove("over"); takePicture(e.dataTransfer.files[0]); };
$("l1go").onclick = () => {
  const name = $("lname").value.trim(), sym = $("lsym").value.trim().replace(/^\$/, "");
  const err = !picture ? "Add an image." : name.length < 2 ? "Give the coin a name." : !/^[A-Za-z0-9]{2,10}$/.test(sym) ? "The ticker is 2 to 10 letters or digits." : "";
  $("l1err").innerHTML = err ? bad(err) : ""; if (!err) { step(2); quoteBuy(); }
};
$("l2back").onclick = () => step(1);
let quoteTurn = 0;
async function quoteBuy() {
  const turn = ++quoteTurn, v = $("lbuy").value.trim().replace(",", "."), box = $("lquote");
  if (!/^\d*\.?\d*$/.test(v) || v === "" || v === ".") { box.innerHTML = bad("Give a number, or 0 for no first buy."); return null; }
  try {
    const pay = $("lpay").value, q = await ask("/v1/pad/quote?" + ($("lbuyin").value === "percent" ? "percent=" : "sol=") + encodeURIComponent(v) + (pay === "btc" ? "&payWith=btc" : pay === "zec" ? "&payWith=zec" : ""));
    if (turn !== quoteTurn) return null;
    box.innerHTML = "First buy <b>" + num(q.firstBuySol, 4) + " SOL</b> for <b>" + num(q.coins) + "</b> coins (" + q.percent + "% of the supply) · " + ($("lpay").value === "wallet" ? "plus about 0.022 SOL of accounts and network fees, all in one signature" : "launch cost " + num(q.launchCostSol, 4) + " SOL · <b>to send: " + (q.bitcoin ? esc(q.bitcoin.btc) + " BTC</b> (" + num(q.bitcoin.sats) + " sats, worth " + q.requiredSol + " SOL)" : q.zcash ? esc(q.zcash.zec) + " ZEC</b> (worth " + q.requiredSol + " SOL)" : q.requiredSol + " SOL</b>"))
      + (q.bitcoin && q.bitcoin.firstBuyRaised ? '<br><span class="o">The Bitcoin route carries at least ' + q.bitcoin.floorSol + " SOL, so your first buy is raised to reach it. You receive its coins.</span>" : "");
    $("k-cost").textContent = num(q.launchCostSol, 4) + " SOL";
    return q;
  } catch (e) { if (turn === quoteTurn) box.innerHTML = bad(e.message); return null; }
}
let quoteWait; const quoteSoon = () => { clearTimeout(quoteWait); quoteWait = setTimeout(quoteBuy, 350); };
$("lbuy").oninput = quoteSoon; $("lbuyin").onchange = quoteBuy;
function payChoice() {
  const v = $("lpay").value;
  $("lrefl").hidden = v !== "zec"; $("lrefbl").hidden = v !== "btc";
  $("l2go").textContent = v === "wallet" ? "launch from my wallet" : "create and get the deposit address";
  $("lpayhelp").textContent = v === "wallet" ? "Your wallet signs one transaction that creates the coin and makes your first buy, if you chose one. Without a first buy it costs about 0.022 SOL in accounts and network fees." : v === "sol" ? "You get the address of the coin's own wallet. Send the amount from anywhere, and the coin goes live when it lands." : v === "btc" ? "You get a Bitcoin address. Send the BTC from any Bitcoin wallet: it is swapped and arrives as SOL in the coin's wallet once Bitcoin has confirmed it, which can take half an hour or more." : "You get a Zcash address. The ZEC is swapped and arrives as SOL in the coin's wallet in a few minutes.";
}
$("lpay").onchange = () => { payChoice(); quoteBuy(); }; payChoice();
$("l2go").onclick = async () => {
  const b = $("l2go"), err = $("l2err"), buy = $("lbuy").value.trim().replace(",", "."), direct = $("lpay").value === "wallet";
  if (direct && !W && !(await chooseWallet())) { err.innerHTML = bad("Connect a Solana wallet to launch from it, or choose a deposit."); return; }
  if (direct && !$("lsol").value.trim()) $("lsol").value = W.address;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test($("lsol").value.trim())) { err.innerHTML = bad("Give the Solana address that receives your first buy."); return; }
  if ($("lpay").value === "zec" && !/^t1/.test(($("lref").value || $("lzec").value).trim())) { err.innerHTML = bad("To pay in ZEC, give a transparent t1 refund address."); return; }
  if ($("lpay").value === "btc" && !/^(bc1|BC1|1|3)[0-9A-Za-z]{24,}$/.test($("lrefb").value.trim())) { err.innerHTML = bad("To pay in BTC, give your Bitcoin address (bc1…, 1… or 3…): the BTC returns there if the launch cannot happen."); return; }
  b.disabled = true; err.textContent = "Creating the coin's wallet, mint and vault…";
  try {
    created = await ask("/v1/pad/coins", { name: $("lname").value.trim(), symbol: $("lsym").value.trim(), description: $("labout").value, website: $("lsite").value.trim(), twitter: $("lx").value.trim(), image: picture,
      [$("lbuyin").value === "percent" ? "devBuyPercent" : "devBuySol"]: buy, devSolAddress: $("lsol").value.trim(), devZecAddress: $("lzec").value.trim(), payWith: $("lpay").value, payer: direct ? W.address : undefined, refundZecAddress: $("lref").value.trim(), refundBtcAddress: $("lrefb").value.trim() });
    err.textContent = ""; step(3); showFund();
  } catch (e) { err.innerHTML = bad(e.message); }
  b.disabled = false;
};
function showFund() {
  const c = created, box = $("lfund");
  box.innerHTML = "";
  if (c.payWith === "wallet") {
    say(box, "One signature from your wallet creates <b>" + esc($("lname").value.trim()) + "</b> on Raydium LaunchLab" + (Number(c.firstBuy.sol) > 0 ? " and makes your first buy of <b>" + num(c.firstBuy.sol, 4) + " SOL</b>." : ". No first buy, no deposit."));
    say(box, c.launch.ok ? "Cost on Solana, checked on mainnet with your balance: <b>" + num(c.launch.costSol, 4) + " SOL</b> in all." : bad(c.launch.why || "Solana would refuse this launch.") + " A launch without a first buy needs about 0.022 SOL in the wallet.");
    say(box, '<span class="o">mint</span> ' + copyable(c.mint, short(c.mint, 8)) + ' <span class="o">· vault</span> ' + copyable(c.vault, short(c.vault, 10)));
    if (!c.sendsForReal) say(box, '<span class="bad">Local server: nothing is sent and no coin will go live.</span>');
    $("lopen").hidden = false; $("lopen").href = "#/c/" + c.coinId;
    $("lpaywallet").hidden = false; $("lpaywallet").textContent = "sign and launch";
    mem.set("nu8.pad.last", { id: c.coinId, at: Date.now() });
    say($("lfollow"), c.launch.ok && c.sendsForReal ? "Your wallet opens to sign." : "", true);
    if (c.launch.ok && c.sendsForReal) launchFromWallet(c.launch.transaction);
    return;
  }
  $("lpaywallet").textContent = W ? "pay with my wallet" : "connect a wallet to pay";
  say(box, "Send exactly <b>" + esc(c.amount) + " " + esc(c.asset) + "</b> to");
  say(box, copyable(c.depositAddress) + (c.asset === "ZEC" ? ' <span class="o">· native ZEC, from any Zcash wallet</span>' : c.asset === "BTC" ? ' <span class="o">· native BTC, on Bitcoin, from any wallet</span>' : ' <span class="o">· the coin\'s own wallet on Solana</span>'));
  if (c.asset === "BTC") say(box, '<span class="o">' + num(c.bitcoin.sats) + " sats · worth " + num(c.firstBuy.sol, 4) + " SOL of first buy plus the launch cost · if the launch cannot happen the BTC returns to</span> " + copyable(c.refundTo, short(c.refundTo, 8)));
  if (c.asset === "BTC" && c.bitcoin.firstBuyRaised) say(box, '<span class="o">The Bitcoin route carries at least ' + c.bitcoin.floorSol + " SOL: your first buy was raised to " + num(c.firstBuy.sol, 4) + " SOL, and its coins go to your Solana address.</span>");
  say(box, '<span class="o">mint</span> ' + copyable(c.mint, short(c.mint, 8)) + ' <span class="o">· vault</span> ' + copyable(c.vault, short(c.vault, 10)));
  say(box, c.sendsForReal ? (c.asset === "BTC" ? "The coin goes live by itself once Bitcoin has confirmed the deposit and the SOL has landed. That can take half an hour or more: you can close this page and come back to the coin's page." : "The coin goes live by itself when the deposit lands. Keep this page open to watch it, or come back to the coin's page.") : '<span class="bad">Local server: nothing is sent and no coin will go live.</span> The launch transaction was built with this coin\'s own wallet and mint (' + c.launchBytes + " bytes).");
  $("lopen").hidden = false; $("lopen").href = "#/c/" + c.coinId;
  $("lpaywallet").hidden = c.asset !== "SOL";
  mem.set("nu8.pad.last", { id: c.coinId, at: Date.now() });
  followLaunch(c.coinId);
}
// The launch signed by the launcher's own wallet. A transaction lives about a minute, so a fresh one is asked for on each try.
async function launchFromWallet(ready) {
  const out = $("lfollow"), c = created;
  if (!W && !(await chooseWallet())) return;
  try {
    const tx = ready || (await ask("/v1/pad/launch/build", { id: c.coinId, payer: W.address })).transaction;
    say(out, "Your wallet now signs the launch.", true);
    const sig = await sendOnSolana(tx);
    ask("/v1/pad/launch/sent", { id: c.coinId, signature: sig }).catch(() => {});
    followLaunch(c.coinId, sig);
  } catch (e) { say(out, bad(e.message || "The wallet did not sign.") + " Press sign and launch to try again.", true); }
}
$("lpaywallet").onclick = async () => {
  if (created && created.payWith === "wallet") return launchFromWallet(null);
  const out = $("lfollow");
  if (!W && !(await chooseWallet())) return;
  try {
    const t = await ask("/v1/pad/pay/build", { id: created.coinId, payer: W.address });
    say(out, "Your wallet now signs a transfer of " + esc(created.amount) + " SOL to the coin's wallet.", true);
    const sig = await sendOnSolana(t.transaction);
    say(out, ok("Sent") + " · " + sx(sig));
  } catch (e) { say(out, bad(e.message), true); }
};
async function followLaunch(id, sent) {
  const out = $("lfollow"), line = say(out, sent ? ok("Sent") + " · " + sx(sent) + " · confirming on Solana…" : "Waiting for the deposit…", true);
  for (let k = 0; k < 400 && created && created.coinId === id && VIEW === "launch"; k++) {
    const c = await ask("/v1/pad/coin?id=" + id).catch(() => null);
    if (c) {
      if (c.status === "live" || c.status === "pool") { line.innerHTML = ok("Live on Raydium LaunchLab") + (c.launch.signature || sent ? " · " + sx(c.launch.signature || sent) : "") + ' · <a href="#/c/' + id + '">open the coin</a>'; return; }
      if (sent) { await wait(4000); if (k % 3 === 2) ask("/v1/pad/launch/sent", { id, signature: sent }).catch(() => {}); continue; }
      line.innerHTML = c.status === "launching" ? "Deposit seen. Launch sent to Solana, confirming… " + (c.launch.signature ? sx(c.launch.signature) : "") : c.status === "failed" || c.status === "expired" ? bad("This launch " + c.status + ". " + (c.note ? c.note.text : "")) : "Waiting for the deposit… " + (c.note ? '<span class="o">' + esc(c.note.text) + "</span>" : "");
      if (c.status === "failed" || c.status === "expired") return;
    }
    await wait(6000);
  }
}

// ---- one coin ----
let side = "buy";
function coinHead(c) {
  const st = { awaiting_funds: "waiting for its deposit", launching: "launching", live: "on its curve", pool: "raydium pool", token: "the protocol's token", failed: "failed", expired: "expired" }[c.status] || c.status;
  $("chead").innerHTML = '<img alt="" src="' + esc(c.image || "assets/icon.png") + '"><div><h1>' + esc(c.name) + ' <span>$' + esc(c.symbol) + '</span></h1><p class="tx">' + esc(c.description || (c.kind === "token" ? "The protocol's own token. It was not launched here: its vault is fed by the platform's share of every trade on coins launched here." : "")) + '</p><div class="tags"><span class="pill ' + (c.status === "live" || c.status === "pool" || c.status === "token" ? "live" : "sim") + '">' + esc(st) + "</span>" + copyable(c.mint, "CA " + short(c.mint, 6)) + (c.website ? '<a href="' + esc(c.website) + '" target="_blank" rel="noopener nofollow">site</a>' : "") + (c.twitter ? '<a href="' + esc(c.twitter) + '" target="_blank" rel="noopener nofollow">x</a>' : "") + '<a href="https://solscan.io/token/' + esc(c.mint) + '" target="_blank" rel="noopener">solscan</a></div></div>';
}
function coinBoxes(c) {
  const m = c.market, v = c.vault;
  $("cmarket").innerHTML = '<div class="lab">market</div>' + (m
    ? '<div class="big">' + usd(m.marketCapUsd) + '<small>market cap</small></div><div class="kv"><span>price</span><b>' + (m.priceUsd == null ? "–" : "$" + m.priceUsd.toPrecision(4)) + '</b></div><div class="kv"><span>trading</span><b>' + esc(m.where) + (m.platform ? " · " + esc(m.platform) : "") + '</b></div><div class="kv"><span>curve</span><b>' + num(m.raisedSol, 2) + " / 85 SOL</b></div>" + '<i class="bar"><i style="width:' + Math.round(m.progress * 100) + '%"></i></i><div class="kv"><span>fee per trade</span><b>' + (m.feeRates ? pct(m.feeRates.total) + " · " + pct(m.feeRates.creator) + " to the coin" : "–") + '</b></div><div class="kv"><span>fees waiting on Solana</span><b>' + num(m.feesWaitingSol, 4) + " SOL</b></div>" + (m.tradeOn ? '<a class="btn" target="_blank" rel="noopener" href="' + esc(m.tradeOn) + '">trade on raydium</a>' : "")
    : '<p class="tx dim">' + (c.status === "awaiting_funds" ? (c.launch && c.launch.pay && c.launch.pay.with === "wallet" ? "Not on Solana yet: this coin waits for its launcher's signature." : "Not on Solana yet: this coin waits for its deposit.") : "Solana did not answer.") + "</p>" + (c.launch && c.launch.pay && c.launch.pay.address ? '<div class="kv"><span>send</span><b>' + esc(c.launch.pay.amount) + " " + esc(c.launch.pay.asset) + '</b></div><div class="kv"><span>to</span><b>' + copyable(c.launch.pay.address, short(c.launch.pay.address, 8)) + "</b></div>" : ""));
  $("cvault").innerHTML = '<div class="lab">vault · zcash mainnet</div>' + (v
    ? '<div class="big gold">' + (v.heldZat == null ? "–" : zec(v.heldZat, 6)) + " <s>ZEC</s><small>" + (v.heldUsd == null ? "" : usd(v.heldUsd) + " · ") + 'held behind bonsai</small></div><div class="kv"><span>per 1M coins</span><b>' + (v.zecPerMillionCoins == null ? "–" : v.zecPerMillionCoins.toFixed(6) + " ZEC") + '</b></div><div class="kv"><span>arriving</span><b>' + (v.arrivingZat == null ? "–" : zec(v.arrivingZat, 6) + " ZEC") + '</b></div><div class="kv"><span>owed to burns</span><b>' + zec(v.owedToBurnsZat, 6) + ' ZEC</b></div><div class="kv"><span>paid out so far</span><b>' + zec(v.paidOutZat, 6) + ' ZEC</b></div><div class="kv"><span>vault address</span><b>' + copyable(v.address, short(v.address, 9)) + '</b></div><a class="btn" target="_blank" rel="noopener" href="' + esc(v.check) + '">read the vault on zcash</a>'
    : '<p class="tx dim">The vault could not be read.</p>');
  $("cburn").classList.toggle("off", !(c.status === "live" || c.status === "pool" || c.status === "token"));
  $("ctrade").hidden = !(m && m.where === "curve");
  const rows = [];
  for (const x of c.fees.lastClaims) rows.push({ at: x.at, html: "claimed <b>" + num(x.sol, 4) + " SOL</b> of fees from the " + esc(x.from) + " · " + sx(x.signature) });
  for (const x of c.routes) rows.push({ at: x.at, html: "<b>" + num(x.sol, 4) + " SOL</b> to Zcash for the " + esc(x.to) + " · " + esc(x.state) + (x.zat ? " · <em>" + zec(x.zat, 6) + " ZEC</em>" : "") + " · " + sx(x.solana) + (x.zcash ? " · " + zx(x.zcash) : "") });
  for (const x of c.moves) rows.push({ at: x.at, html: "<em>" + zec(x.zat, 6) + " ZEC</em> " + esc(x.kind) + " · " + zx(x.txid) });
  for (const x of c.burns) rows.push({ at: x.at, html: "burn of <b>" + num(Number(BigInt(x.coins) / 1000000n)) + "</b> coins · " + esc(x.state) + " · " + zec(x.grossZat, 6) + " ZEC · " + sx(x.signature) + (x.zcash ? " · " + zx(x.zcash) : "") });
  rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  $("cflow").innerHTML = rows.length ? rows.slice(0, 14).map((r) => '<div class="row2"><span>' + esc(ago(r.at)) + "</span><span>" + r.html + "</span></div>").join("") : '<span class="o">Nothing yet. Fees are claimed once 0.02 SOL waits, and leave for Zcash once the coin\'s wallet holds 0.1 SOL.</span>' + (c.note ? '<div class="o">' + esc(c.note.text) + "</div>" : "");
}
async function showCoin(id) {
  const first = !COIN || COIN.id !== id;
  if (first) { $("chead").innerHTML = '<p class="tx dim">Reading the coin…</p>'; $("cmarket").innerHTML = $("cvault").innerHTML = ""; $("bout").innerHTML = $("tout").innerHTML = $("best").innerHTML = ""; }
  try { COIN = await ask("/v1/pad/coin?id=" + encodeURIComponent(id)); } catch (e) { if (first) $("chead").innerHTML = '<p class="tx">' + bad(e.message) + ' <a href="#/">Back to the coins</a></p>'; return; }
  coinHead(COIN); coinBoxes(COIN); if (first) { burnEstimate(); tradeEstimate(); }
}
const coinUnits = (text) => { const m = /^\s*(\d+)(?:[.,](\d{0,6}))?\s*$/.exec(text || ""); return m ? BigInt(m[1]) * 1000000n + BigInt(((m[2] || "") + "000000").slice(0, 6)) : null; };
function burnEstimate() {
  const n = coinUnits($("bamt").value), box = $("best");
  if (!COIN || !COIN.vault || !COIN.market) { box.textContent = ""; return; }
  if (n === null || n <= 0n) { box.textContent = "Your share is the vault times what you burn, divided by the coins in circulation."; return; }
  const avail = BigInt(COIN.vault.availableZat || 0), circ = BigInt(COIN.market.circulating || 0);
  if (circ <= 0n) { box.innerHTML = bad("No coins in circulation yet."); return; }
  const gross = n >= circ ? avail : (avail * n) / circ;
  box.innerHTML = "About <b>" + zec(gross) + " ZEC</b> before the Zcash network fee (about 0.0001 ZEC) · " + (Number((n * 1000000n) / circ) / 10000).toFixed(4) + "% of the coins in circulation";
}
$("bamt").oninput = burnEstimate;
$("bgo").onclick = async () => {
  const out = $("bout"), b = $("bgo"), n = coinUnits($("bamt").value), to = $("bto").value.trim();
  if (n === null || n <= 0n) { say(out, bad("Give how many coins to burn."), true); return; }
  if (!to) { say(out, bad("Give the Zcash address your share is paid to."), true); return; }
  if (!W && !(await chooseWallet())) return;
  b.disabled = true;
  try {
    say(out, "Preparing the burn…", true);
    const t = await ask("/v1/pad/burn/build", { id: COIN.id, owner: W.address, amount: n.toString(), payoutTo: to });
    say(out, "You burn <b>" + num(t.burn.coins) + "</b> coins and receive about <b>" + (t.share.receiveZat ? zec(t.share.receiveZat) : zec(t.share.grossZat)) + " ZEC</b>" + (t.share.networkFeeZat ? " (network fee " + zec(t.share.networkFeeZat) + ")" : "") + ". A burn cannot be undone. Your wallet now signs it.", true);
    const sig = await sendOnSolana(t.transaction);
    const line = say(out, ok("Burned") + " · " + sx(sig) + " · reading it back from Solana…");
    let s = null;
    for (let k = 0; k < 12 && !s; k++) { await wait(2500); s = await ask("/v1/pad/burn/submit", { signature: sig }).catch(() => null); }
    for (let k = 0; k < 80 && s && s.state !== "paid" && s.state !== "too small"; k++) {
      line.innerHTML = ok("Burned") + " · " + sx(sig) + " · payout " + esc(s.state) + (s.zcashTransaction ? " · " + zx(s.zcashTransaction) : "") + ' <span class="o">(paid in the next Zcash blocks)</span>';
      await wait(15000); s = await ask("/v1/pad/burn?signature=" + sig).catch(() => s);
    }
    if (s) line.innerHTML = s.state === "paid" ? ok("Paid " + zec(s.paidZat) + " ZEC") + " · " + zx(s.zcashTransaction) + " · " + sx(sig) : bad("Payout " + s.state) + " · " + sx(sig);
    else line.innerHTML = bad("The burn went through but the engine has not read it yet.") + " Submit its signature again later: " + sx(sig);
  } catch (e) { say(out, bad(e.message), true); }
  b.disabled = false;
};
function setSide(s) { side = s; $("tbuy").classList.toggle("on", s === "buy"); $("tsell").classList.toggle("on", s === "sell"); $("tlab").firstChild.textContent = s === "buy" ? "SOL to spend " : "coins to sell "; $("tgo").textContent = s; $("tamt").value = s === "buy" ? "0.1" : ""; $("test").textContent = ""; }
$("tbuy").onclick = () => setSide("buy"); $("tsell").onclick = () => setSide("sell");
function tradeAmount() { const v = $("tamt").value.trim().replace(",", "."); if (!/^\d*\.?\d+$/.test(v)) return null; return side === "buy" ? BigInt(Math.round(Number(v) * 1e9)) : coinUnits(v); }
function tradeEstimate() { $("test").textContent = COIN && COIN.market && COIN.market.feeRates ? "Fee " + pct(COIN.market.feeRates.total) + " in all, " + pct(COIN.market.feeRates.creator) + " of it to this coin's vault and launcher. Slippage limit 3%." : ""; }
$("tgo").onclick = async () => {
  const out = $("tout"), b = $("tgo"), n = tradeAmount();
  if (n === null || n <= 0n) { say(out, bad("Give an amount."), true); return; }
  if (!W && !(await chooseWallet())) return;
  b.disabled = true;
  try {
    const t = await ask("/v1/pad/trade/build", { mint: COIN.mint, owner: W.address, side, amount: n.toString(), slippageBps: 300 });
    if (!t.simulation.ok) throw new Error(t.simulation.why || "Solana refused this trade in simulation.");
    say(out, side === "buy" ? "About <b>" + num(Number(BigInt(t.quote.receiveBase) / 1000000n)) + "</b> coins for " + num(Number(t.quote.payLamports) / 1e9, 4) + " SOL. Your wallet now signs." : "About <b>" + num(Number(t.quote.receiveLamports) / 1e9, 4) + " SOL</b>. Your wallet now signs.", true);
    const sig = await sendOnSolana(t.transaction);
    say(out, ok("Sent") + " · " + sx(sig)); setTimeout(() => showCoin(COIN.id), 5000);
  } catch (e) { say(out, bad(e.message), true); }
  b.disabled = false;
};

// ---- api page ----
function showApi() {
  $("a-base").textContent = API;
  $("a-mcp").textContent = "claude mcp add --transport http nu8 " + API + "/mcp";
  const rows = [["GET", "/v1/pad", "Whether the launchpad is open, its fees and rules"], ["GET", "/v1/pad/quote?percent=3", "Price a first buy (or ?sol=1) and the deposit a launch needs"], ["POST", "/v1/pad/coins", "Create a coin: returns where to send the deposit"], ["GET", "/v1/pad/coins?sort=new", "Coins launched here (new or mcap)"], ["GET", "/v1/pad/coin?id=", "One coin: status, market, vault, fees, burns"], ["GET", "/v1/pad/vault?id=", "The vault on Zcash, coin by coin"], ["POST", "/v1/pad/trade/build", "An unsigned buy or sell on a coin's curve"], ["POST", "/v1/solana/send", "Relay a transaction you signed"], ["POST", "/v1/pad/burn/build", "Burn for ZEC, step one: an unsigned burn"], ["POST", "/v1/pad/burn/submit", "Step two: the burn's signature"], ["GET", "/v1/pad/burn?signature=", "Where a burn and its payout are"], ["GET", "/v1/pad/stats", "Totals"]];
  $("a-routes").innerHTML = rows.map((r) => "<div><i>" + r[0] + "</i><b>" + esc(r[1]) + "</b><span>" + esc(r[2]) + "</span></div>").join("");
  $("a-create").textContent = 'const r = await fetch("' + API + '/v1/pad/coins", {\n  method: "POST",\n  headers: { "content-type": "application/json" },\n  body: JSON.stringify({\n    name: "Nightjar", symbol: "NJAR",\n    image: "data:image/png;base64,…",\n    devBuyPercent: "3",\n    devSolAddress: "YOUR_SOL_ADDRESS",\n    devZecAddress: "YOUR_ZEC_ADDRESS",\n    payWith: "sol"   // or "zec", "btc"\n  })\n});\n// { coinId, depositAddress, amount, asset,\n//   expiresAt, mint, vault }';
  $("a-burn").textContent = '// 1. an unsigned burn, with your address in its memo\nPOST /v1/pad/burn/build\n{ "id": "COIN_ID", "owner": "YOUR_SOL_ADDRESS",\n  "amount": "1000000000",   // base units, 6 decimals\n  "payoutTo": "t1… or tu1…" }\n\n// 2. sign it, send it, then\nPOST /v1/pad/burn/submit\n{ "signature": "SIGNATURE" }\n\n// 3. follow the payout\nGET /v1/pad/burn?signature=SIGNATURE';
}

// ---- views ----
async function route() {
  const h = location.hash.replace(/^#\/?/, ""), m = /^c\/([A-Za-z0-9]{3,44})/.exec(h);
  VIEW = m ? "coin" : ["launch", "how", "api"].includes(h) ? h : "home";
  for (const v of document.querySelectorAll("[data-view]")) v.hidden = v.dataset.view !== VIEW;
  for (const a of document.querySelectorAll("[data-nav]")) a.classList.toggle("on", a.dataset.nav === VIEW);
  clearInterval(timer); window.scrollTo(0, 0);
  if (!PAD) await loadPad();
  if (VIEW === "home") { showHome(); timer = setInterval(showHome, 30000); }
  if (VIEW === "coin") { await showCoin(m[1]); let beat = 0; timer = setInterval(() => { if (document.hidden) return; showCoin(m[1]); if (++beat % 4 === 0 && COIN) ask("/v1/pad/pulse", { id: COIN.id }).catch(() => {}); }, 15000); }
  if (VIEW === "api") showApi();
  if (VIEW === "launch") { const closed = PAD && (PAD.mode === "closed" || PAD.mode === "setup"); $("l1err").innerHTML = closed ? '<span class="soon">Launches are not open yet. They open as soon as the launchpad\'s engine is switched on.</span>' : ""; $("l1go").disabled = !!closed; }
}
window.addEventListener("hashchange", route);
$("wallet").onclick = () => chooseWallet(); $("pickx").onclick = () => $("pick").close();
if (LINKS.x) $("x").href = LINKS.x;
if (LINKS.github) $("gh").href = LINKS.github;
if (LINKS.ca) { const b = $("ca"); b.hidden = false; b.querySelector("span").textContent = short(LINKS.ca, 4); b.dataset.copy = LINKS.ca; }
$("f-pad").href = API + "/v1/pad";
setTimeout(() => { const name = mem.get("nu8.wallet") || "", w = wallets.find((x) => x.name === name); if (w && !W) w.features["standard:connect"].connect({ silent: true }).then((o) => { const a = (o.accounts && o.accounts[0]) || w.accounts[0]; if (a) { W = { wallet: w, account: a, address: a.address }; paintWallet(); } }).catch(() => {}); }, 400);
route();
