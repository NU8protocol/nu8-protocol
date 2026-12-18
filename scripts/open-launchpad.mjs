// Opens the launchpad on the hosted site, once:  node scripts/open-launchpad.mjs
//   1. makes the launchpad's secret (never shown), keeps a private copy in data/pad-key.txt
//   2. makes the scheduler's secret
//   3. creates the private store for the launchpad's records, if the project has none
//   4. sets NU8_PAD_KEY and CRON_SECRET on the hosted project (production, sensitive)
//   5. prints the treasury address: it needs a little SOL to create the launch platform
// It never replaces an existing key: another key would give every coin another wallet and another vault.
//   --again   set the same key on the hosted project again
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { openKeys } from "../lib/pad-keys.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), ".."), hosted = join(here, "..", "..", "online", "nu8-protocol");
const keyFile = join(here, "data", "pad-key.txt"), cronFile = join(here, "data", "cron-secret.txt");
const again = process.argv.includes("--again");
if (!existsSync(join(hosted, ".vercel"))) { console.error("The hosted folder is not linked: run the deploy once first."); process.exit(1); }
const vercel = (args, input) => spawnSync("npx vercel " + args, { cwd: hosted, input, encoding: "utf8", shell: true });
const said = (r) => ((r.stdout || "") + (r.stderr || "")).trim();

if (existsSync(keyFile) && !again) { console.error("A launchpad key already exists (data/pad-key.txt). It is never replaced. Use --again to set the same one on the hosted project."); process.exit(1); }
const secret = existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : randomBytes(32).toString("hex");
if (!existsSync(keyFile)) writeFileSync(keyFile, secret + "\n", { mode: 0o600 });
const cron = existsSync(cronFile) ? readFileSync(cronFile, "utf8").trim() : randomBytes(24).toString("hex");
if (!existsSync(cronFile)) writeFileSync(cronFile, cron + "\n", { mode: 0o600 });

const listed = said(vercel("env ls production"));
if (!/BLOB_READ_WRITE_TOKEN/.test(listed)) {
  const made = vercel("blob create-store nu8-pad-records --access private --yes --environment production");
  console.log(made.status === 0 ? "store   created: nu8-pad-records (private)" : "store   could not be created:\n" + said(made).split("\n").slice(-4).join("\n"));
  if (made.status !== 0) process.exit(1);
} else console.log("store   the project already has one");
for (const [name, value] of [["NU8_PAD_KEY", secret], ["CRON_SECRET", cron]]) {
  const r = vercel("env add " + name + " production --sensitive --force --yes", value);
  if (r.status !== 0) { console.error(name + " could not be set:\n" + said(r).split("\n").slice(-4).join("\n")); process.exit(1); }
  console.log("set     " + name + " (production, sensitive)");
}
const treasury = openKeys(secret).treasury().publicKey.toBase58();
console.log("\ntreasury  " + treasury + "\nSend it 0.05 SOL: the engine then creates the launch platform by itself within two minutes.\nNext: node scripts/deploy.mjs, then the hosted deploy, then node scripts/check-live.mjs");
