// Bundles core/ into one browser module:  node scripts/bundle.mjs
import { build } from "esbuild";
const out = new URL("../site/assets/engine.js", import.meta.url), entry = new URL("../core/browser.mjs", import.meta.url);
const path = (u) => decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, "$1");
const r = await build({ entryPoints: [path(entry)], outfile: path(out), bundle: true, format: "esm", target: "es2020", minify: true, legalComments: "none", metafile: true });
console.log("engine.js", Object.values(r.metafile.outputs)[0].bytes, "bytes");
