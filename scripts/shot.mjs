// Screenshots a page with the installed Chrome, headless: node scripts/shot.mjs <url> <out.png> [width] [height] [scale]
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
const [url, out = "shot.png", w = "1440", h = "900", scale = "1"] = process.argv.slice(2);
if (!url) throw new Error("usage: shot.mjs <url> <out.png> [width] [height] [scale]");
const chrome = [join(process.env.ProgramFiles ?? "", "Google/Chrome/Application/chrome.exe"), join(process.env["ProgramFiles(x86)"] ?? "", "Google/Chrome/Application/chrome.exe"), join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"), join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft/Edge/Application/msedge.exe")].find(existsSync);
if (!chrome) throw new Error("Chrome or Edge was not found");
execFileSync(chrome, ["--headless=new", "--hide-scrollbars", "--no-first-run", "--disable-extensions", "--user-data-dir=" + join(process.env.TEMP ?? ".", "nu8-shot-profile"), "--force-device-scale-factor=" + scale, "--window-size=" + w + "," + h, "--virtual-time-budget=20000", "--screenshot=" + resolve(out), url], { stdio: "ignore", timeout: 90000 });
console.log("shot", out);
