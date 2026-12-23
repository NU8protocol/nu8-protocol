// NU8 Protocol site. Everything shown is read from Zcash, Solana or the engine; the one sample is labelled as such.
import * as E from "./assets/engine.js";

const LINKS = window.NU8_LINKS || { x: "", github: "", ca: "" };
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const API = local ? "http://localhost:8807" : location.origin + "/api";
const SAMPLE = "0e98e9025f72ea3e5503837a4b811ddcb5baa0f7a17b44a642739895300791a8";   // a mainnet transaction with five Bonsai signatures
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (s, n = 6) => (s && s.length > n * 2 + 2 ? s.slice(0, n) + "…" + s.slice(-n) : s || "");
const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const b64Of = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (bytes) => { let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of bytes) { if (b === 0) s = "1" + s; else break; } return s; };
const zec = (zats) => { const n = BigInt(zats || 0), s = (n / 100000000n).toString() + "." + (n % 100000000n).toString().padStart(8, "0"); return s.replace(/0+$/, "").replace(/\.$/, "") || "0"; };
const toZats = (text) => { const m = /^\s*(\d*)(?:[.,](\d{0,8}))?\s*$/.exec(text || ""); if (!m || (!m[1] && !m[2])) return null; return BigInt(m[1] || "0") * 100000000n + BigInt(((m[2] || "") + "00000000").slice(0, 8)); };
const num = (n) => Number(n).toLocaleString("en");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const paint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));   // lets the page draw before heavy work
const say = (box, html, fresh) => { if (fresh) box.innerHTML = ""; const d = document.createElement("div"); d.innerHTML = html; box.appendChild(d); return d; };
const ok = (t) => '<span class="ok">' + esc(t) + "</span>", bad = (t) => '<span class="bad">' + esc(t) + "</span>";
const zx = (id, network) => '<a href="' + (network === "testnet" ? "https://testnet.zcashexplorer.app/transactions/" : "https://mainnet.zcashexplorer.app/transactions/") + esc(id) + '" target="_blank" rel="noopener">' + esc(short(id, 8)) + "</a>";

async function api(path, options = {}) {
  let r;
  try { r = await fetch(API + path, { ...options, headers: { ...(options.body ? { "content-type": "application/json" } : {}) } }); }
  catch { throw new Error("The engine did not answer."); }
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, body: j };
}
const ask = async (path, body) => { const r = await api(path, body ? { method: "POST", body: JSON.stringify(body) } : {}); if (!r.ok) throw new Error(r.body.message || r.body.error || "The engine refused (" + r.status + ")."); return r.body; };
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } }, del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } } };

// ---- Solana wallets (Wallet Standard) ----------------------------------------------------------
const wallets = []; let W = null;
const register = (...list) => { for (const w of list) if (w && w.features && w.features["solana:signTransaction"] && !wallets.some((x) => x.name === w.name)) wallets.push(w); };
try {
  window.addEventListener("wallet-standard:register-wallet", (e) => e.detail({ register }));
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register } }));
} catch { /* no wallet */ }
async function connect(w) {
  const out = await w.features["standard:connect"].connect();
  const account = (out.accounts && out.accounts[0]) || (w.accounts && w.accounts[0]);
  if (!account) throw new Error("The wallet shared no account.");
  W = { wallet: w, account, address: account.address };
  store.set("nu8.wallet", w.name); paintWallet(); estimate();
}
function paintWallet() { const b = $("wallet"); b.textContent = W ? short(W.address, 4) : "connect wallet"; b.classList.toggle("on", !!W); b.title = W ? "Disconnect " + W.address : ""; paintBalance(); }
async function chooseWallet() {
  if (W) { try { const d = W.wallet.features["standard:disconnect"]; if (d) await d.disconnect(); } catch { /* ignore */ } W = null; store.del("nu8.wallet"); paintWallet(); return; }
  if (!wallets.length) { say($("mout"), bad("No Solana wallet found in this browser.") + " Install Phantom, Solflare, Backpack or Jupiter, or open this page in the wallet's own browser.", true); location.hash = "#swap"; return; }
  if (wallets.length === 1) return connect(wallets[0]).catch((e) => say($("mout"), bad(e.message), true));
  const list = $("picklist"); list.innerHTML = "";
  for (const w of wallets) { const b = document.createElement("button"); b.type = "button"; b.innerHTML = (w.icon ? '<img alt="" src="' + esc(w.icon) + '">' : "") + esc(w.name); b.onclick = () => { $("pick").close(); connect(w).catch(() => {}); }; list.appendChild(b); }
  $("pick").showModal();
}
// Sends the deposit: the wallet sends it itself when it can, otherwise it signs and the engine relays the signed bytes.
async function sendOnSolana(b64) {
  const f = W.wallet.features["solana:signAndSendTransaction"];
  if (f) { const out = await f.signAndSendTransaction({ account: W.account, transaction: bytesOf(b64), chain: "solana:mainnet" }); return b58(out[0].signature); }
  const out = await W.wallet.features["solana:signTransaction"].signTransaction({ account: W.account, transaction: bytesOf(b64), chain: "solana:mainnet" });
  return (await ask("/v1/solana/send", { transaction: b64Of(out[0].signedTransaction) })).signature;
}

// ---- the verifier -------------------------------------------------------------------------------
let H = null, NET = null;
async function verify(ev) {
  if (ev) ev.preventDefault();
  const box = $("vlog"), id = $("vtx").value.trim().toLowerCase(), network = $("vnet").value, b = $("vrun");
  if (!/^[0-9a-f]{64}$/.test(id)) { say(box, bad("A transaction id is 64 hexadecimal characters."), true); return; }
  b.disabled = true;
  const q = "/v1/tx?txid=" + id + (network === "testnet" ? "&network=testnet" : "");
  say(box, '<span class="o">&gt;</span> GET <a href="' + esc(API + q) + '" target="_blank" rel="noopener">' + esc(q.replace(id, short(id, 8))) + "</a>", true);
  try {
    const t = await ask(q + "&raw=1");
    if (!t.nu8) { say(box, "<em>" + esc(t.note) + "</em>"); return; }
    const row = (k, v) => say(box, '<div class="row2"><span>' + k + "</span><span>" + v + "</span></div>");
    row("format", "<b>version 7</b> · " + num(t.bytes) + " bytes · branch " + esc(t.branchId) + (t.height ? " · block " + num(t.height) : " · not mined yet"));
    row("transaction id", t.recomputed.txidMatches ? ok("recomputed from the bytes, matches") : t.recomputed.txid ? bad("does not match") : "<em>not hashed here (shielded part)</em>");
    row("auth digest", t.recomputed.authDigestMatches ? ok("recomputed, matches the node") : t.recomputed.authDigestMatches === false ? bad("does not match") : "<em>not compared</em>");
    const li = t.legacyInputs.length, bi = t.bonsaiInputs.length, lo = t.legacyOutputs.length, bo = t.bonsaiOutputs.length;
    row("shape", "<b>" + esc(t.bonsai.flow) + "</b> · in: " + li + " legacy, " + bi + " Bonsai · out: " + lo + " legacy, " + bo + " Bonsai · fee " + zec(t.feeZat) + " ZEC");
    for (const o of t.bonsaiOutputs) row("bonsai output", zec(o.valueZat) + " ZEC → " + esc(short(o.address || o.commitment, 12)));
    for (const s of t.signatures.inputs) row("input " + s.index + " · " + (s.kind === "bonsai" ? "bonsai" : "ecdsa"), (s.verdict === "valid" ? ok("signature valid") : s.verdict === "invalid" ? bad("signature invalid") : "<em>not evaluated</em>") + (s.signatureBytes ? " · " + num(s.signatureBytes) + " bytes" : "") + (s.why ? " · " + esc(s.why) : ""));
    if (t.balance) row("balance", t.balance.matches ? ok("inputs minus outputs equal the declared fee") : bad("does not balance"));
    // once more, in this page
    if (t.raw && t.spent && t.recomputed.txid) {
      const line = say(box, '<div class="row2"><span>this page</span><span>checking again in your browser…</span></div>');
      await paint();
      const t0 = performance.now();
      const tx = E.decode(E.unhex(t.raw));
      const spent = { legacy: t.spent.legacy.map((c) => ({ value: BigInt(c.value), script: E.unhex(c.script) })), pq: t.spent.pq.map((c) => ({ value: BigInt(c.value), format: c.format, scheme: c.scheme, commitment: E.unhex(c.commitment) })) };
      const mine = E.checkSignatures(tx, spent), same = E.txid(tx) === id, ms = Math.round(performance.now() - t0);
      const good = mine.inputs.filter((x) => x.verdict === "valid").length;
      line.innerHTML = '<div class="row2"><span>this page</span><span>' + (same && mine.allValid ? ok("same id, " + good + " of " + mine.inputs.length + " signatures valid") : bad("this page disagrees: " + good + " of " + mine.inputs.length + " valid")) + " · checked in your browser in " + ms + " ms</span></div>";
    }
    row("explorer", zx(id, network));
  } catch (e) { say(box, bad(e.message)); }
  finally { b.disabled = false; }
}
function chips() {
  const box = $("vchips"); box.innerHTML = "";
  const add = (label, id, network) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.onclick = () => { $("vtx").value = id; $("vnet").value = network; verify(); }; box.appendChild(b); };
  add("five bonsai signatures · mainnet", SAMPLE, "mainnet");
  if (NET && NET.recent && NET.recent[0]) add("latest move into bonsai · mainnet", NET.recent[0].txid, "mainnet");
  const proof = H && H.testnetProof && H.testnetProof.transactions || [];
  proof.forEach((p, i) => add("written by this engine · testnet " + (i + 1), p.txid, "testnet"));
  if (H && H.mainnetProof && H.mainnetProof.transactions) H.mainnetProof.transactions.forEach((p, i) => add("written by this engine · mainnet " + (i + 1), p.txid, "mainnet"));
}

// ---- the vault ----------------------------------------------------------------------------------
// Stored: the words, encrypted with the password (PBKDF2-SHA256, AES-256-GCM), and the two public addresses.
let V = store.get("nu8.vault"), K = null;   // K: unlocked keys, in memory only
async function keyFrom(password, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(words, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(password, salt), new TextEncoder().encode(words)));
  return { salt: E.hex(salt), iv: E.hex(iv), ct: E.hex(ct) };
}
async function unseal(password) {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: E.unhex(V.iv) }, await keyFrom(password, E.unhex(V.salt)), E.unhex(V.ct));
  return new TextDecoder().decode(pt);
}
function keysOf(words) { const seed = E.seedFromWords(words); return { words, transit: E.transitKey(seed), bonsai: E.bonsaiKey(seed) }; }
function askPassword() {
  return new Promise((resolve) => {
    const d = $("passd"); $("passin").value = ""; $("passerr").textContent = "";
    const done = (v) => { d.close(); $("passf").onsubmit = null; resolve(v); };
    $("passx").onclick = () => done(null);
    $("passf").onsubmit = async (e) => {
      e.preventDefault();
      try { const words = await unseal($("passin").value); $("passerr").textContent = "Deriving the Bonsai key…"; await paint(); K = keysOf(words); done(K); }
      catch { $("passerr").innerHTML = bad("Wrong password."); }
    };
    d.showModal(); $("passin").focus();
  });
}
const unlocked = async () => K || (V ? askPassword() : null);
async function makeVault(words) {
  const out = $("vout"), pw = $("vpass").value;
  if (pw.length < 8) { say(out, bad("Choose a password of at least 8 characters."), true); return; }
  say(out, "Deriving the Bonsai key from the words…", true); await paint();
  const t0 = performance.now(); K = keysOf(words);
  V = { v: 1, ...(await seal(words, pw)), bonsai: K.bonsai.address, transit: K.transit.address };
  store.set("nu8.vault", V); $("vpass").value = ""; $("vwordsin").value = "";
  say(out, ok("Vault made in this browser") + " · Bonsai key derived in " + Math.round(performance.now() - t0) + " ms. Write the words down now.", true);
  paintVault(); showWords(words);
}
function showWords(words) { $("wordsout").innerHTML = words.split(" ").map((w, i) => "<span><i>" + (i + 1) + "</i>" + esc(w) + "</span>").join(""); $("wordsd").showModal(); }
const copyBtn = (el, text) => { el.textContent = short(text, 12); el.title = "Copy " + text; el.onclick = () => navigator.clipboard.writeText(text).then(() => { el.textContent = "copied"; setTimeout(() => { el.textContent = short(text, 12); }, 1200); }); };
let balances = { bonsai: null, transit: null };
async function paintVault() {
  $("v-none").hidden = !!V; $("v-has").hidden = !V;
  if (!V) return;
  copyBtn($("v-addr"), V.bonsai); copyBtn($("v-taddr"), V.transit);
  for (const [key, el] of [["bonsai", "v-bal"], ["transit", "v-tbal"]]) {
    try { const a = await ask("/v1/address?address=" + V[key]); balances[key] = a.coins; $(el).textContent = a.coins ? zec(a.coins.totalZat) + " ZEC · " + a.coins.count + (a.coins.count === 1 ? " coin" : " coins") : "could not be read"; }
    catch { $(el).textContent = "could not be read"; }
  }
  $("v-sweep").hidden = !(balances.transit && balances.transit.count > 0);
}
const coinsOf = async (address) => { const r = await ask("/v1/coins?address=" + address); return { height: r.height, coins: r.coins.map((c) => ({ ...c, value: BigInt(c.value) })) }; };

// Writes, signs and relays one NU8 transaction. `log` receives each step.
async function writeAndSend({ from, pay, sweep, change, keys, log }) {
  const { height, coins } = await coinsOf(from);
  if (!coins.length) throw new Error("No confirmed coin on " + short(from, 8) + " yet.");
  let use = coins.slice().sort((a, b) => (a.value < b.value ? 1 : -1)), p = null;
  if (sweep) p = E.plan({ coins: (use = use.slice(0, 6)), pay, sweep: true, height });
  else for (let n = 1; n <= Math.min(use.length, 6) && !p; n++) { try { p = E.plan({ coins: use.slice(0, n), pay, change, height }); use = use.slice(0, n); } catch (e) { if (n === Math.min(use.length, 6)) throw e; } }
  log("Writing a version 7 transaction: " + use.length + (use.length === 1 ? " coin" : " coins") + " in, fee " + zec(p.fee) + " ZEC…"); await paint();
  const t0 = performance.now(), s = E.signAll(p, keys);
  log("Signed and verified on this device in " + Math.round(performance.now() - t0) + " ms · " + num(s.bytes) + " bytes.");
  const r = await ask("/v1/broadcast", { hex: s.hex });
  return { ...r, fee: p.fee, bytes: s.bytes, outputs: p.outputs };
}
async function sweepTransit(dest, box) {
  const keys = await unlocked(); if (!keys) return null;
  const r = await writeAndSend({ from: V.transit, pay: [{ address: dest }], sweep: true, keys: { transit: keys.transit }, log: (t) => say(box, esc(t)) });
  say(box, ok("Landed behind Bonsai") + " · " + zec(r.outputs[0].value) + " ZEC · " + zx(r.txid, "mainnet") + ' · <a href="#verify" data-verify="' + esc(r.txid) + '">verify it here</a>');
  store.del("nu8.pending"); setTimeout(paintVault, 4000);
  return r;
}
async function sendFromBonsai(ev) {
  ev.preventDefault();
  const out = $("vout"), b = $("v-sendb"), to = $("v-to").value.trim(), amount = $("v-amt").value.trim();
  const a = E.readAddress(to);
  if (!a.ok || a.network !== "mainnet" || !(a.kind === "transparent" || (a.bonsai && a.bonsai.known))) { say(out, bad(a.ok ? "Give a mainnet tu1 or t address." : a.reason), true); return; }
  const all = !amount || amount.toLowerCase() === "all", value = all ? 0n : toZats(amount);
  if (!all && (!value || value <= 0n)) { say(out, bad("Give the amount as a number, or leave it empty to send everything."), true); return; }
  const keys = await unlocked(); if (!keys) return;
  b.disabled = true; say(out, "Reading the vault's coins…", true);
  try {
    const r = await writeAndSend({ from: V.bonsai, pay: [{ address: to, value }], sweep: all, change: V.bonsai, keys: { bonsai: keys.bonsai }, log: (t) => say(out, esc(t)) });
    say(out, ok("Sent, signed with Bonsai") + " · " + zx(r.txid, "mainnet") + ' · <a href="#verify" data-verify="' + esc(r.txid) + '">verify it here</a>');
    setTimeout(paintVault, 4000);
  } catch (e) { say(out, bad(e.message)); }
  finally { b.disabled = false; }
}

// ---- quantum swap: from Solana to native ZEC ------------------------------------------------------
// The swap is the route (NEAR Intents); what this page adds is the last step, written here, into Bonsai.
const QUOTE_EVERY = 30, SOLADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
let estTimer = null, lastQuote = null, quoteAt = 0, quoteSeq = 0, asking = 0, busy = false, swapInView = false, BAL = null;
const toKind = () => ({ vault: "bonsai", other: "bonsai", shielded: "shielded", t1: "transparent" }[$("mto").value]);
const amountNow = () => $("mamt").value.trim().replace(",", ".");
const goodAmount = (a) => /^\d*\.?\d+$/.test(a) && Number(a) > 0;
const usd = (n) => (n == null ? "–" : Number(n).toFixed(2));
const FIRST = ["solana", "Your wallet signs one deposit to a one-time address. NEAR Intents fills the swap, not this site."];
const PATH = {
  bonsai: [FIRST, ["zcash · transit", "Native ZEC is paid to an address made from your twenty-four words. Its key is an ordinary one: not post-quantum yet."], ["zcash · bonsai", "Your browser writes the NU8 transaction. From then on, only a Bonsai signature can spend the coin. Amounts stay public."]],
  shielded: [FIRST, ["zcash · shielded pool", "The route pays your u1 address in the Orchard pool, in a transaction it writes itself. Amounts and addresses are hidden from there. Not post-quantum."]],
  transparent: [FIRST, ["zcash · t1", "The route pays the address you gave, and nothing follows. An ordinary key: public amounts, and not post-quantum."]],
};
function paintPath() { $("spath").innerHTML = PATH[toKind()].map(([h, t], i, all) => "<li" + (i === all.length - 1 ? ' class="end"' : "") + "><b>" + esc(h) + "</b><span>" + esc(t) + "</span></li>").join(""); }
// A shielded destination: a mainnet u1 address with an Orchard receiver and no transparent one.
function shieldedDestination(text) {
  const a = E.readAddress(text);
  if (!a.ok || a.kind !== "unified") return { ok: false, reason: "Give a Zcash unified address: it starts with u1." };
  if (a.network !== "mainnet") return { ok: false, reason: "That address is not a mainnet address." };
  if (a.form !== "u1") return { ok: false, reason: "The route does not pay " + a.form + " addresses yet. Give a u1 address." };
  if (!a.shieldedOnly) return { ok: false, reason: "That address also has a transparent receiver. Give a shielded-only address, so the payment cannot land in the open." };
  if (!a.receivers.includes("orchard")) return { ok: false, reason: "That address has no Orchard receiver. Since NU8, the shielded pool that takes deposits is Orchard." };
  return { ok: true, address: text.trim(), shielded: true };
}
function destination() {
  const pick = $("mto").value;
  if (pick === "shielded") return shieldedDestination($("msh").value.trim());
  if (pick === "t1") {
    const t = $("mt1").value.trim(), a = E.readAddress(t);
    if (!a.ok) return { ok: false, reason: a.reason };
    if (a.kind !== "transparent" || a.form !== "p2pkh" || a.network !== "mainnet") return { ok: false, reason: "Give a mainnet t1 address." };
    return { ok: true, address: t };
  }
  if (pick === "vault") return V ? { ok: true, address: V.bonsai } : { ok: false, reason: "Create a vault below first: it holds the Bonsai key and the transit key." };
  const a = E.readAddress($("mdest").value);
  if (!a.ok) return { ok: false, reason: a.reason };
  if (a.network !== "mainnet" || !a.bonsai || !a.bonsai.known) return { ok: false, reason: "Give a mainnet tu1 address with a Bonsai receiver." };
  return { ok: true, address: $("mdest").value.trim() };
}
function clearQuote() { lastQuote = null; quoteAt = 0; quoteSeq++; for (const id of ["q-min", "q-rate", "q-fee", "q-time", "q-next"]) $(id).textContent = "–"; $("sget").textContent = "–"; }
function estimate() {
  clearTimeout(estTimer);
  const pick = $("mto").value;
  $("mdestl").hidden = pick !== "other"; $("mshl").hidden = pick !== "shielded"; $("mt1l").hidden = pick !== "t1";
  $("mb").textContent = { vault: "swap", other: "swap", shielded: "swap · shielded", t1: "swap · to t1" }[pick];
  paintPath(); $("mest").textContent = "";
  if (!goodAmount(amountNow())) { clearQuote(); return; }
  quoteAt = 0; $("q-next").textContent = "asking…";
  estTimer = setTimeout(quoteNow, 150);
}
// One request per question: the swap and the checks further down share the same answer for a few seconds.
const quotes = new Map();
function swapQuote(asset, amount, to) {
  const path = "/v1/swap/quote?from=" + asset + "&amount=" + amount + "&to=" + to, hit = quotes.get(path);
  if (hit && Date.now() - hit.at < 3000) return hit.value;
  const value = ask(path); quotes.set(path, { at: Date.now(), value });
  value.catch(() => quotes.delete(path));
  return value;
}
const took = (s) => (s >= 60 ? Math.floor(s / 60) + " min " + String(s % 60).padStart(2, "0") + " s" : s + " s");
// The price right now, from the route. Asked when the page opens, so it is there before the swap is on
// screen, then again every thirty seconds while the swap is on screen.
async function quoteNow() {
  const amount = amountNow(), asset = $("mwith").value, to = toKind(), n = ++quoteSeq;
  if (!goodAmount(amount)) return;
  asking++;
  try {
    const q = await swapQuote(asset, amount, to);
    if (n !== quoteSeq) return;
    lastQuote = q; quoteAt = Date.now();
    $("sget").textContent = q.enough ? q.to.estimated : "–";
    $("q-min").textContent = q.to.minimum + " ZEC";
    $("q-rate").textContent = q.rate.one + " = " + (Number(q.rate.zec).toFixed(6).replace(/0+$/, "").replace(/\.$/, "") || "0") + " ZEC";
    $("q-fee").textContent = BigInt(q.fees.nu8TransactionZat) > 0n ? zec(q.fees.nu8TransactionZat) + " ZEC · included" : "none · nothing follows";
    $("q-time").textContent = q.seconds ? "about " + Math.max(1, Math.round(q.seconds / 60)) + " min" : "–";
    $("q-next").textContent = QUOTE_EVERY + " s";
    $("mest").innerHTML = q.enough ? "about $" + usd(q.to.usd) + " of ZEC for $" + usd(q.from.usd) + " · at most 1% under the estimate, or the route refunds" : bad("Too small to land: a swap carries about 0.0014 ZEC or more.");
  } catch (e) { if (n === quoteSeq) { clearQuote(); $("mest").innerHTML = bad(e.message); } }
  finally { asking--; }
}
setInterval(() => {
  if (!lastQuote || !quoteAt) return;
  const el = $("q-next"), left = QUOTE_EVERY - Math.floor((Date.now() - quoteAt) / 1000);
  if (busy) { el.textContent = "held while your swap runs"; return; }
  if (left > 0) { el.textContent = left + " s"; return; }
  el.textContent = "asking…";
  if (swapInView && !document.hidden && !asking) quoteNow();
}, 1000);
// What the connected wallet can spend, read on Solana through the engine.
async function paintBalance() {
  const el = $("sbal"), asset = $("mwith").value;
  if (!W) { BAL = null; el.textContent = "no wallet connected"; return; }
  if (!BAL || BAL.address !== W.address || Date.now() - BAL.at > 20_000) {
    el.textContent = "reading your balance…";
    try { const r = await ask("/v1/swap/balance?address=" + W.address); BAL = { address: W.address, at: Date.now(), ...r.balances }; }
    catch { el.textContent = "balance not readable just now"; return; }
  }
  if (!W) return;
  el.innerHTML = "balance <b>" + esc(BAL[asset].amount) + " " + esc(asset) + "</b>";
}
async function share(pct) {
  if (!W) return chooseWallet();
  await paintBalance(); if (!BAL) return;
  const asset = $("mwith").value, dec = { SOL: 9, USDC: 6, ZEC: 8 }[asset], keep = asset === "SOL" ? 10_000_000n : 0n;   // 0.01 SOL stays for fees
  let base = BigInt(BAL[asset].base); base = ((base > keep ? base - keep : 0n) * BigInt(pct)) / 100n;
  const p = 10n ** BigInt(dec);
  $("mamt").value = ((base / p).toString() + "." + (base % p).toString().padStart(dec, "0")).replace(/0+$/, "").replace(/\.$/, "") || "0";
  estimate();
}

// ---- your swaps: a list kept in this browser, read again from the route ---------------------------
const swaps = () => store.get("nu8.swaps") || [];
function noteSwap(id, patch) {
  const all = swaps(); let s = all.find((x) => x.id === id);
  if (!s) { s = { id, at: Date.now() }; all.unshift(s); }
  Object.assign(s, patch); store.set("nu8.swaps", all.slice(0, 12)); paintSwaps();
}
function paintSwaps() {
  const all = swaps(); $("smine").hidden = !all.length;
  const link = (id) => (id ? '<a href="https://mainnet.zcashexplorer.app/transactions/' + esc(id) + '" target="_blank" rel="noopener">' : "");
  $("slist").innerHTML = all.map((s) => {
    const stale = s.state === "opened" && Date.now() - s.at > 96 * 3600_000;
    const time = s.took ? " · " + took(s.took) : "";
    const state = s.state === "bonsai" ? ok("behind bonsai" + time)
      : s.state === "paid" ? ok(s.kind === "bonsai" ? "paid on zcash · the vault finishes it" : (s.kind === "shielded" ? "paid into the shielded pool" : "paid on zcash") + time)
      : s.state === "failed" ? bad("did not go through · the route refunds") : esc(stale ? "never funded · expired" : s.state === "sent" ? "deposit sent · the route is working" : "waiting for the deposit");
    const links = [s.sig && '<a href="https://solscan.io/tx/' + esc(s.sig) + '" target="_blank" rel="noopener">solana</a>', s.ztx && link(s.ztx) + "zcash</a>", s.btx && link(s.btx) + "bonsai</a>", s.btx && '<a href="#verify" data-verify="' + esc(s.btx) + '">verify</a>'].filter(Boolean).join(" · ");
    return '<div class="srow"><span>' + esc(new Date(s.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })) + "</span><span><b>" + esc(s.amount) + " " + esc(s.asset) + "</b> → " + (s.gotZat ? "<b>" + zec(s.gotZat) + " ZEC</b>" : "at least " + zec(s.minZat) + " ZEC") + "</span><span>" + state + "</span><span>" + links + "</span></div>";
  }).join("");
}
async function refreshSwaps() {
  for (const s of swaps().filter((x) => (x.state === "opened" || x.state === "sent") && Date.now() - x.at < 96 * 3600_000).slice(0, 4)) {
    try {
      const st = await ask("/v1/route/status?deposit=" + s.id);
      if (st.done) noteSwap(s.id, { state: "paid", ztx: st.zcashTransactions[0] || null, gotZat: s.kind === "bonsai" ? null : st.arrivedZat });
      else if (st.failed) noteSwap(s.id, { state: "failed" });
      else if (s.state === "opened" && st.status !== "PENDING_DEPOSIT") noteSwap(s.id, { state: "sent" });
    } catch { /* asked again on the next visit */ }
  }
}

// One swap, start to finish. `byHand` is the path without a wallet extension: the route gives a deposit
// address, and the deposit is a plain transfer from any Solana wallet.
async function swap(byHand) {
  const out = $("mout"), b = byHand ? $("mmanb") : $("mb"), amount = amountNow(), asset = $("mwith").value, kind = toKind(), refund = $("mref").value.trim();
  out.innerHTML = "";
  if (!goodAmount(amount)) { say(out, bad("Enter an amount first.")); return; }
  if (kind === "bonsai" && !V) { say(out, bad("Create a vault below first.") + " It makes the transit address the route pays, and the key that signs the NU8 transaction."); location.hash = "#vault"; return; }
  const dest = destination(); if (!dest.ok) { say(out, bad(dest.reason)); return; }
  if (byHand && !SOLADDR.test(refund)) { say(out, bad("Give the Solana address the route refunds to.")); return; }
  if (!byHand && !W) { say(out, "Connect a Solana wallet to sign the deposit."); return chooseWallet(); }
  if (kind === "bonsai" && !byHand && !(await unlocked())) return;
  const where = kind === "bonsai" ? "your transit address " + short(V.transit, 8) : kind === "shielded" ? short(dest.address, 10) + " in the shielded pool" : short(dest.address, 8);
  b.disabled = true; busy = true;
  try {
    say(out, "Opening the swap for " + esc(amount) + " " + esc(asset) + "…");
    const body = { asset, amount, payer: byHand ? refund : W.address, manual: byHand };
    if (kind === "shielded") body.shielded = dest.address; else body.transit = kind === "bonsai" ? V.transit : dest.address;
    const r = await ask("/v1/route/open", body), id = r.depositAddress;
    if (kind === "bonsai") store.set("nu8.pending", { deposit: id, dest: dest.address, at: Date.now() });
    const after = kind === "bonsai" && lastQuote ? BigInt(lastQuote.fees.nu8TransactionZat) : 0n, min = BigInt(r.arrive.atLeastZat) - after;
    noteSwap(id, { asset, amount, kind, minZat: (min > 0n ? min : 0n).toString(), state: "opened" });
    if (byHand) {
      const line = say(out, ok("Swap open") + " · send exactly <b>" + esc(r.send.amount) + " " + esc(asset) + "</b> on Solana to ");
      const cp = document.createElement("button"); cp.type = "button"; cp.className = "cp"; cp.title = "Copy"; cp.textContent = id;
      cp.onclick = () => navigator.clipboard.writeText(id).then(() => { cp.textContent = "copied"; setTimeout(() => { cp.textContent = id; }, 1200); });
      line.appendChild(cp);
      say(out, "before " + esc(new Date(r.deadline).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })) + ". At least <b>" + zec(r.arrive.atLeastZat) + " ZEC</b> is then paid to " + esc(where) + ". If the swap does not go through, the route refunds " + esc(short(refund, 6)) + ".");
    } else {
      say(out, "Swap open: at least <b>" + zec(r.arrive.atLeastZat) + " ZEC</b> will be paid to " + esc(where) + ". Your wallet now signs the deposit.");
      const sig = await sendOnSolana(r.transaction);
      noteSwap(id, { state: "sent", sig });
      say(out, ok("Deposit sent on Solana") + ' · <a href="https://solscan.io/tx/' + esc(sig) + '" target="_blank" rel="noopener">' + esc(short(sig, 8)) + "</a>");
      ask("/v1/route/sent", { depositAddress: id, signature: sig }).catch(() => {});
    }
    await follow(id, kind, dest.address, out, byHand ? 0 : Date.now());
  } catch (e) { say(out, bad(e.message || "Stopped.")); }
  finally { b.disabled = false; busy = false; BAL = null; paintBalance(); }
}
// Waits for the route, asking every two seconds. For a Bonsai destination the transit address is watched at
// the same time, from the moment the route has the deposit: the NU8 transaction is written as soon as the
// coin is there, without waiting for the route to say it has finished. `from` is when the deposit left.
async function follow(deposit, kind, dest, out, from) {
  const line = say(out, "Waiting for the route to pay…"), bonsai = kind === "bonsai"; let st = null, coin = null;
  const key = (c) => c.txid + ":" + c.index, fresh = (c) => c && c.coins.find((x) => !had.has(key(x)));
  const had = new Set(bonsai ? ((await coinsOf(V.transit).catch(() => null)) || { coins: [] }).coins.map(key) : []);
  const clock = () => (from ? Math.max(1, Math.round((Date.now() - from) / 1000)) : 0);
  for (let i = 0; i < 400 && !coin; i++) {
    await wait(i < 150 ? 2000 : 5000);
    const [s, c] = await Promise.all([ask("/v1/route/status?deposit=" + deposit).catch(() => null), bonsai && st && st.status !== "PENDING_DEPOSIT" ? coinsOf(V.transit).catch(() => null) : null]);
    if (s) st = s;
    if (!st) continue;
    if (!from && st.status !== "PENDING_DEPOSIT") from = Date.now();
    coin = fresh(c) || null;
    line.textContent = "Route: " + st.status.toLowerCase().replace(/_/g, " ") + (from ? " · " + took(clock()) : "") + "…";
    if (st.done || st.failed) break;
  }
  const ztx = (st && st.zcashTransactions[0]) || (coin && coin.txid) || null, paid = ztx ? " · " + zx(ztx, "mainnet") : "";
  if (st && st.failed && !coin) { noteSwap(deposit, { state: "failed" }); if (bonsai) store.del("nu8.pending"); line.innerHTML = bad("The swap did not go through (" + st.status + "). The route refunds the Solana address it was opened with."); return; }
  if (!coin && (!st || !st.done)) { line.innerHTML = bad(bonsai ? "The route is taking long. Come back later: the vault below finishes the swap when the coin arrives." : "The route is taking long. It pays your address when it completes: this page shows it in your swaps."); return; }
  noteSwap(deposit, Object.assign({ state: "paid", ztx, gotZat: bonsai ? null : st.arrivedZat }, bonsai || !from ? {} : { took: clock() }));
  const time = from ? " · " + took(clock()) + " after the deposit" : "";
  if (kind === "shielded") { line.innerHTML = ok("Paid into the shielded pool") + paid + time + " · from here on, the amount and the address are hidden. Your Zcash wallet shows the coin after it syncs."; return; }
  if (kind === "transparent") { line.innerHTML = ok("Native ZEC paid to your t1 address") + paid + time + " · an ordinary key holds it: not post-quantum."; return; }
  line.innerHTML = ok("Native ZEC paid on Zcash") + paid;
  const seen = say(out, coin ? "" : "Waiting for a Zcash block to confirm the coin (about 75 seconds)…");
  for (let i = 0; i < 240 && !coin; i++) {
    coin = fresh(await coinsOf(V.transit).catch(() => null)) || null;
    if (!coin) await wait(3000);
  }
  if (!coin) { seen.innerHTML = bad("The coin is not visible yet. The vault below finishes the swap when it is."); return; }
  seen.innerHTML = ok("Coin confirmed on your transit address") + " · " + zec(coin.value) + " ZEC";
  const r = await sweepTransit(dest, out);
  if (r) { noteSwap(deposit, Object.assign({ state: "bonsai", btx: r.txid, gotZat: String(r.outputs[0].value) }, from ? { took: clock() } : {})); if (from) say(out, "Swap finished in <b>" + took(clock()) + "</b>, from the deposit to Bonsai."); }
}

// ---- sign one here ------------------------------------------------------------------------------
async function demo() {
  const out = $("demoout"), b = $("demo"); b.disabled = true;
  say(out, "Making a throwaway Bonsai key…", true); await paint();
  try {
    let t0 = performance.now();
    const key = E.bonsaiKey(crypto.getRandomValues(new Uint8Array(32)));
    say(out, "Key made in " + Math.round(performance.now() - t0) + " ms · public key " + key.publicKey.length + " bytes · " + esc(short(key.address, 14)), true);
    const coin = { kind: "pq", txid: E.hex(crypto.getRandomValues(new Uint8Array(32))), index: 0, value: 1000000n, commitment: key.commitment, scheme: 1, format: 0 };
    say(out, "Sample coin: 0.01 ZEC behind that key (it does not exist on any chain)."); await paint();
    t0 = performance.now();
    const p = E.plan({ coins: [coin], pay: [{ address: key.address }], sweep: true, height: (H && H.zcash && H.zcash.height) || 3690000 });
    const s = E.signAll(p, { bonsai: key }), signed = Math.round(performance.now() - t0);
    const tx = E.decode(s.raw), script = tx.transparentAuth.pqInputs[0].script;
    t0 = performance.now(); const again = E.checkSignatures(tx, p.spent); const checked = Math.round(performance.now() - t0);
    say(out, "Version 7 transaction written and signed in " + signed + " ms · <b>" + num(s.bytes) + " bytes</b> · fee " + zec(p.fee) + " ZEC (ZIP 317)");
    say(out, "Bonsai signature, " + num(E.SIGNATURE_BYTES) + ' bytes:<span class="sig">' + esc(E.hex(script.subarray(3, 3 + 220))) + "…</span>");
    say(out, (again.allValid ? ok("Signature valid") : bad("Signature invalid")) + " · verified in " + checked + " ms · id " + esc(short(s.txid, 10)) + " · <em>sample, not sent</em>");
  } catch (e) { say(out, bad(e.message)); }
  finally { b.disabled = false; }
}

// ---- what the page reads on load ---------------------------------------------------------------
function check(state, label, html, href) {
  const d = document.createElement("div"); d.className = "c " + state;
  d.innerHTML = "<i>" + (state === "ok" ? "■" : state === "no" ? "□" : state === "bad" ? "×" : "·") + "</i><b>" + esc(label) + "</b><span>" + html + "</span>" + (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">check</a>' : "<a></a>");
  $("checklist").appendChild(d); return d;
}
async function refresh() {
  try { H = await ask("/v1/health"); } catch { H = null; }
  try { NET = await ask("/v1/network"); } catch { NET = null; }
  const pill = $("mode");
  if (H && H.ok) { pill.textContent = "nu8 active · block " + num(H.zcash.height); pill.className = "pill live"; } else { pill.textContent = "zcash not readable"; pill.className = "pill sim"; }
  if (NET) {
    $("s-height").textContent = num(NET.height);
    $("s-since").innerHTML = num(NET.nu8.blocksSince) + " <s>blocks</s>";
    if (NET.bonsai) { $("s-zec").innerHTML = (Number(NET.bonsai.intoBonsaiZat) / 1e8).toFixed(2) + " <s>ZEC</s>"; $("s-moves").textContent = num(NET.bonsai.fromLegacy.transactions + NET.bonsai.fromShielded.transactions); }
  }
  chips();
  // the list
  $("checklist").innerHTML = "";
  check(H && H.ok ? "ok" : "bad", "NU8 on Zcash mainnet", H && H.ok ? "active since block " + num(H.zcash.nu8ActivationHeight) + " · now at " + num(H.zcash.height) : "could not be read", API + "/v1/network");
  const real = check("", "A real mainnet transaction", "checking five Bonsai signatures in this page…", API + "/v1/tx?txid=" + SAMPLE);
  ask("/v1/tx?txid=" + SAMPLE + "&raw=1").then(async (t) => {
    await paint(); const t0 = performance.now(), tx = E.decode(E.unhex(t.raw));
    const spent = { legacy: [], pq: t.spent.pq.map((c) => ({ value: BigInt(c.value), format: c.format, scheme: c.scheme, commitment: E.unhex(c.commitment) })) };
    const mine = E.checkSignatures(tx, spent), good = mine.inputs.filter((x) => x.verdict === "valid").length;
    real.className = "c " + (mine.allValid && E.txid(tx) === SAMPLE ? "ok" : "bad"); real.querySelector("i").textContent = mine.allValid ? "■" : "×";
    real.querySelector("span").innerHTML = "id recomputed, " + good + " of " + mine.inputs.length + " Bonsai signatures valid · checked in your browser in " + Math.round(performance.now() - t0) + " ms";
  }).catch(() => { real.className = "c bad"; real.querySelector("span").textContent = "could not be fetched"; });
  for (const p of (H && H.testnetProof && H.testnetProof.transactions) || []) {
    const line = check("", "Written by this engine · testnet", esc(p.step) + " · reading…", API + "/v1/tx?txid=" + p.txid + "&network=testnet");
    ask("/v1/tx?txid=" + p.txid + "&network=testnet").then((t) => { const good = t.signatures.allValid && t.recomputed.txidMatches; line.className = "c " + (good ? "ok" : "bad"); line.querySelector("i").textContent = good ? "■" : "×"; line.querySelector("span").innerHTML = esc(p.step) + " · " + (t.height ? "mined in block " + num(t.height) : "accepted, not mined yet") + " · signatures valid · " + zx(p.txid, "testnet"); }).catch(() => { line.querySelector("span").textContent = esc(p.step) + " · could not be read"; });
  }
  const main = H && H.mainnetProof && H.mainnetProof.transactions;
  if (main && main.length) for (const p of main) check("ok", "Written by this engine · mainnet", esc(p.step) + " · " + zx(p.txid, "mainnet"), API + "/v1/tx?txid=" + p.txid);
  else check("no", "Written by this engine · mainnet", "none recorded yet: the first move made through this page will be listed here", "");
  const route = check(H && H.solanaRoute.open ? "ok" : "bad", "Quantum Swap", H && H.solanaRoute.open ? "open · asking for a quote…" : "the route did not answer", API + "/v1/swap/quote?from=SOL&amount=1");
  if (H && H.solanaRoute.open) swapQuote("SOL", "1", "bonsai").then((q) => { route.querySelector("span").innerHTML = "open · 1 SOL swaps to at least " + esc(q.to.minimum) + " ZEC behind Bonsai, in about " + Math.max(1, Math.round(q.seconds / 60)) + " min · quote signed by the route at " + new Date(q.bridge.quotedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) + " · no protocol fee"; }).catch((e) => { route.className = "c bad"; route.querySelector("i").textContent = "×"; route.querySelector("span").textContent = e.message; });
  const sh = check(H && H.solanaRoute.open ? "ok" : "bad", "Route to the shielded pool", H && H.solanaRoute.open ? "asking for a quote…" : "the route did not answer", API + "/v1/route/quote?asset=SOL&amount=0.05&to=shielded");
  if (H && H.solanaRoute.open) ask("/v1/route/quote?asset=SOL&amount=0.05&to=shielded").then((q) => { sh.querySelector("span").innerHTML = "open · 0.05 SOL lands shielded as at least " + zec(q.landing.landsAtLeastZat) + " ZEC · paid by the route, not written by this engine · no arrival recorded here yet"; }).catch((e) => { sh.className = "c bad"; sh.querySelector("span").textContent = e.message; });
  check("no", "Route paying tu1 directly", "not live: the route refuses NU8 addresses today, hence the transit address", "");
  const ag = check("", "Agents (MCP endpoint)", "asking for its tools…", API + "/v1/mcp");
  mcp("tools/list").then((r) => { const t = r.result.tools; ag.className = "c ok"; ag.querySelector("i").textContent = "■"; ag.querySelector("span").innerHTML = t.length + " tools answered · " + t.filter((x) => x.annotations.readOnlyHint).length + " read-only · none signs for the agent"; }).catch(() => { ag.className = "c bad"; ag.querySelector("i").textContent = "×"; ag.querySelector("span").textContent = "the endpoint did not answer"; });
  check(H ? "ok" : "bad", "Keys held by the server", H ? esc(H.engine.serverKeys) + " · custody: " + esc(H.engine.custody) : "unknown", API + "/v1/health");
  check("ok", "Source", "the engine as it runs, the tests and the official vectors it passes", "source/");
  check("no", "Audit", "none", "");
  check(LINKS.ca ? "ok" : "no", "$NU8", LINKS.ca ? esc(LINKS.ca) : "not launched", "");
  $("st-live").innerHTML = ["Verifying any NU8 transaction: id, auth digest, ECDSA and Bonsai signatures", "A Bonsai vault made and kept in your browser", "Writing and signing version 7 transactions on your device", "Quantum Swap: SOL, USDC or ZEC on Solana into native ZEC, finished by your browser into Bonsai", "The same route to a shielded address: the bridge accepts it and opens (new, first arrivals not recorded here yet)", "A relay that only carries transactions it has verified", "A Model Context Protocol endpoint: agents read the launchpad and prepare launches, trades and burns that their own wallet signs (new)"].map((t) => "<li>" + t + "</li>").join("");
}
function statics() {
  $("f-health").href = API + "/v1/health"; $("l-open").href = API + "/v1/openapi.json";
  $("c-verify").textContent = "curl \"" + API + "/v1/tx?txid=<id>\"\n\n{\n  \"nu8\": true, \"version\": 7,\n  \"bonsai\": { \"inputs\": 5, \"outputs\": 1, \"flow\": \"within Bonsai\" },\n  \"recomputed\": { \"txidMatches\": true, \"authDigestMatches\": true },\n  \"signatures\": { \"allValid\": true, \"inputs\": [\n    { \"kind\": \"bonsai\", \"verdict\": \"valid\", \"signatureBytes\": 7812 }, …\n  ] }\n}\n\n# add &network=testnet for testnet, &raw=1 for the bytes";
  $("c-build").textContent = "import * as nu8 from\n  \"" + location.origin + (local ? location.pathname.replace(/[^/]*$/, "") : "/") + "assets/engine.js\";\n\nconst seed = nu8.seedFromWords(words);\nconst vault = nu8.bonsaiKey(seed);        // tu1… (ZIP 333)\nconst transit = nu8.transitKey(seed);     // t1…\n\nconst api = \"" + API + "\";\nconst { coins, height } = await (await fetch(\n  api + \"/v1/coins?address=\" + transit.address)).json();\nconst plan = nu8.plan({ coins, height, sweep: true,\n  pay: [{ address: vault.address }] });\n// signs, then verifies its own work\nconst tx = nu8.signAll(plan, { transit });\n\nawait fetch(api + \"/v1/broadcast\", { method: \"POST\",\n  headers: { \"content-type\": \"application/json\" },\n  body: JSON.stringify({ hex: tx.hex }) });";
  const R = [["GET", "/v1/health", "What runs and what does not, read live."], ["GET", "/v1/network", "Chain tip, NU8 status, what moved into Bonsai."], ["GET", "/v1/tx", "Decode a transaction, recompute its id, verify each signature."], ["POST", "/v1/tx/decode", "The same from raw bytes."], ["GET", "/v1/address", "Read any Zcash address, tu1 and zu1 included."], ["GET", "/v1/coins", "Unspent coins of a transparent or Bonsai address."], ["GET", "/v1/fee", "The ZIP 317 fee of a transaction shape."], ["POST", "/v1/broadcast", "Relay a signed NU8 transaction, after verifying it."], ["GET", "/v1/swap/quote", "Quantum Swap: estimate, minimum, rate, for a swap from Solana."], ["GET", "/v1/route/quote", "From Solana: what would land in Bonsai."], ["POST", "/v1/route/open", "Open the route: its deposit address and the unsigned deposit."], ["GET", "/v1/route/status", "Where a route is."], ["GET", "/v1/proof", "Transactions this engine wrote that a network accepted."], ["GET", "/v1/spec", "The NU8 and Bonsai numbers the engine implements."], ["GET", "/v1/openapi.json", "The same list, for machines."], ["POST", "/rpc", "Zcash NU8 over JSON-RPC: a node's method names, and the engine's own."], ["POST", "/mcp", "The same engine as Model Context Protocol tools, for agents."]];
  $("routes").innerHTML = R.map((r) => "<div><i>" + r[0] + "</i><b>" + r[1] + "</b><span>" + r[2] + "</span></div>").join("");
  if (LINKS.x) { $("x").href = LINKS.x; $("x").target = "_blank"; $("x").rel = "noopener"; }
  if (LINKS.github) { $("gh").href = LINKS.github; $("gh").target = "_blank"; $("gh").rel = "noopener"; }
  if (LINKS.ca) { const b = $("ca"); b.hidden = false; b.querySelector("span").textContent = short(LINKS.ca, 4); b.onclick = () => navigator.clipboard.writeText(LINKS.ca).then(() => { b.querySelector("span").textContent = "copied"; setTimeout(() => { b.querySelector("span").textContent = short(LINKS.ca, 4); }, 1200); }); $("tk-ca").textContent = LINKS.ca; $("tk-note").textContent = "$NU8 is live on Solana. This address is the only one to trust. NU8 Protocol is an independent project: NU8 is the name of Zcash's network upgrade."; }
}

// ---- agents: the page speaks to the MCP endpoint exactly as an agent does -------------------------
let rpcId = 0;
async function mcp(method, params) {
  const r = await fetch(API + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j;
}
const TRY = [["list_coins", {}], ["launchpad_status", {}], ["get_vault", { coin: "nu8" }], ["verify_transaction", { txid: SAMPLE }], ["quote_route", { asset: "SOL", amount: "0.05" }], ["zcash_network", {}], ["protocol_status", {}], ["quote_launch", { payWith: "btc" }], ["quote_launch", { payWith: "zec" }]];
function agents() {
  const url = API + "/mcp", cmd = "claude mcp add --transport http nu8 " + url;
  const copy = (b, t) => { b.textContent = t; b.onclick = () => navigator.clipboard.writeText(t).then(() => { b.textContent = "copied"; setTimeout(() => { b.textContent = t; }, 1200); }); };
  copy($("ag-cmd"), cmd); copy($("ag-url"), url);
  $("ag-tool").innerHTML = TRY.map(([n, a], i) => '<option value="' + i + '">' + n + (Object.keys(a).length ? " · " + esc(Object.values(a).map((v) => short(String(v), 6)).join(" ")) : "") + "</option>").join("");
  mcp("tools/list").then((r) => { const n = r.result.tools.length; $("ag-pill").textContent = n + " tools live"; $("ag-pill").className = "pill live"; $("ag-n").textContent = String(n); })
    .catch(() => { $("ag-pill").textContent = "not answering"; $("ag-pill").className = "pill sim"; });
  $("agf").onsubmit = async (e) => {
    e.preventDefault();
    const [name, args] = TRY[Number($("ag-tool").value)], log = $("ag-log"), b = $("ag-run"); b.disabled = true;
    say(log, '<span class="o">&gt;</span> POST ' + esc(new URL(url).pathname) + ' · <b>tools/call</b> ' + esc(name) + " " + esc(JSON.stringify(args)), true);
    try {
      const t0 = performance.now(), r = await mcp("tools/call", { name, arguments: args }), ms = Math.round(performance.now() - t0);
      say(log, (r.result.isError ? bad("the tool refused") : ok("answered")) + " in " + ms + " ms · jsonrpc 2.0 · id " + r.id);
      const pre = document.createElement("pre"); pre.textContent = JSON.stringify(r.result.structuredContent, null, 1).slice(0, 2600); log.appendChild(pre);
    } catch (err) { say(log, bad(err.message)); }
    finally { b.disabled = false; }
  };
}

// ---- wiring -------------------------------------------------------------------------------------
// the launchpad's state, read from the engine
ask("/v1/pad").then((p) => {
  const label = { open: "open · mainnet", local: "local server · simulation only", setup: "not open yet", closed: "not open yet" }[p.mode] || p.mode;
  $("pd-state").innerHTML = p.mode === "open" ? ok(label) : esc(label);
  const pc = (r) => +(r * 100).toFixed(2) + "%";
  $("pd-fee").textContent = pc(p.platform.creatorFee); $("pd-split").textContent = pc(p.rules.fees.toVault) + " · " + pc(p.rules.fees.toLauncher);
  check(p.mode === "open" ? "ok" : "no", "Launchpad", p.mode === "open" ? "open · " + num(p.coins.launched) + " coins · platform " + esc(short(p.platform.id, 5)) + " · custody, not audited" : esc(label) + (p.why ? " · " + esc(p.why) : ""), API + "/v1/pad");
}).catch(() => { $("pd-state").textContent = "not reachable"; });
ask("/v1/pad/stats").then((s) => { $("pd-coins").textContent = num(s.vaults); $("pd-zec").textContent = zec(s.zecInVaultsZat) + " ZEC"; $("pd-nu8").textContent = s.tokenVaultZat == null ? "–" : zec(s.tokenVaultZat) + " ZEC"; }).catch(() => {});
$("wallet").onclick = chooseWallet; $("pickx").onclick = () => $("pick").close(); $("wordsx").onclick = () => { $("wordsd").close(); $("wordsout").innerHTML = ""; };
$("vf").onsubmit = verify; $("demo").onclick = demo;
$("mamt").oninput = estimate; $("mwith").onchange = () => { estimate(); paintBalance(); }; $("mto").onchange = estimate; $("mf").onsubmit = (e) => { e.preventDefault(); swap(false); };
for (const b of document.querySelectorAll(".pct button")) b.onclick = () => share(Number(b.dataset.pct));
new IntersectionObserver((seen) => { swapInView = seen.some((x) => x.isIntersecting); if (swapInView && !asking && !busy && (!lastQuote || Date.now() - quoteAt > QUOTE_EVERY * 1000)) quoteNow(); }, { rootMargin: "200px" }).observe($("swap"));
$("mman").onclick = () => { const box = $("mmanbox"); box.hidden = !box.hidden; $("mman").setAttribute("aria-expanded", String(!box.hidden)); if (!box.hidden) $("mref").focus(); };
$("mmanb").onclick = () => swap(true);
$("vnew").onclick = () => makeVault(E.newWords());
$("vimp").onclick = () => { const l = $("vwordsl"); if (l.hidden) { l.hidden = false; $("vwordsin").focus(); return; } const w = $("vwordsin").value.trim().toLowerCase().split(/\s+/).join(" "); if (!E.wordsAreValid(w)) { say($("vout"), bad("These are not twenty-four valid words."), true); return; } makeVault(w); };
$("v-send").onclick = () => { $("v-sendf").hidden = !$("v-sendf").hidden; };
$("v-sendf").onsubmit = sendFromBonsai;
$("v-words").onclick = async () => { const k = await unlocked(); if (k) showWords(k.words); };
$("v-forget").onclick = () => { if (confirm("Remove the vault from this browser? Without the twenty-four words, its coins are lost.")) { store.del("nu8.vault"); store.del("nu8.pending"); V = null; K = null; $("vout").innerHTML = ""; paintVault(); } };
$("v-sweep").onclick = async () => { const out = $("vout"), b = $("v-sweep"), pending = store.get("nu8.pending"); b.disabled = true; say(out, "Moving the transit coin into Bonsai…", true); try { const r = await sweepTransit((pending && pending.dest) || V.bonsai, out), s = swaps().find((x) => x.kind === "bonsai" && x.state !== "bonsai" && x.state !== "failed"); if (r && s) noteSwap(s.id, { state: "bonsai", btx: r.txid, gotZat: String(r.outputs[0].value) }); } catch (e) { say(out, bad(e.message)); } finally { b.disabled = false; } };
document.addEventListener("click", (e) => { const id = e.target && e.target.dataset && e.target.dataset.verify; if (id) { $("vtx").value = id; $("vnet").value = "mainnet"; verify(); } });

statics(); agents(); paintWallet(); paintVault(); paintPath(); paintSwaps(); refreshSwaps(); quoteNow();
const wanted = new URLSearchParams(location.search);
$("vtx").value = /^[0-9a-f]{64}$/.test(wanted.get("tx") || "") ? wanted.get("tx") : SAMPLE;
if (wanted.get("net") === "testnet") $("vnet").value = "testnet";
refresh().then(() => { if (wanted.get("tx")) { location.hash = "#verify"; verify(); } });
// a swap left unfinished: pick it up where it stopped
const pending = store.get("nu8.pending");
if (pending && V && Date.now() - pending.at < 6 * 3600_000) say($("mout"), 'A swap was left unfinished. If the coin shows on your transit address in the vault below, press "finish: transit to bonsai".', true);
// reconnect quietly to the wallet used last time
setTimeout(() => { const name = store.get("nu8.wallet") || "", w = wallets.find((x) => x.name === name); if (w && !W) w.features["standard:connect"].connect({ silent: true }).then((o) => { const a = (o.accounts && o.accounts[0]) || w.accounts[0]; if (a) { W = { wallet: w, account: a, address: a.address }; paintWallet(); } }).catch(() => {}); }, 600);
