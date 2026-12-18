// Where the launchpad keeps its records: one small file per coin, the coin list, the images and the
// metadata Solana points to. Two homes with the same four calls: a folder (local use, tests) and a
// private Vercel Blob store (hosted). A write can be made conditional on what was read, so two
// requests at the same instant cannot both act on the same record.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

const safe = (key) => { if (!/^[a-z0-9][a-z0-9/_.-]{0,120}$/i.test(key) || key.includes("..")) throw new Error("bad key"); return key; };

export function folderStore(dir) {
  const at = (key) => join(dir, ...safe(key).split("/"));
  const tagOf = (bytes) => createHash("sha1").update(bytes).digest("hex");
  return {
    kind: "folder",
    async get(key) { const p = at(key); if (!existsSync(p)) return null; const bytes = readFileSync(p); return { bytes, tag: tagOf(bytes) }; },
    // ifTag: the tag read before; null means "only if it does not exist yet"; undefined means unconditional.
    async put(key, bytes, { ifTag } = {}) {
      const p = at(key), body = Buffer.from(bytes);
      if (ifTag === null && existsSync(p)) return false;
      if (typeof ifTag === "string" && (!existsSync(p) || tagOf(readFileSync(p)) !== ifTag)) return false;
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p + ".part", body); renameSync(p + ".part", p);
      return true;
    },
    async list(prefix) {
      const base = at(prefix.replace(/\/+$/, ""));
      return existsSync(base) ? readdirSync(base).filter((f) => !f.endsWith(".part")).map((f) => prefix.replace(/\/+$/, "") + "/" + f) : [];
    },
  };
}

export function blobStore({ sdk = null, root = "pad" } = {}) {
  let lib = sdk;
  const load = async () => (lib ||= await import("@vercel/blob"));
  const at = (key) => root + "/" + safe(key);
  return {
    kind: "blob",
    async get(key) {
      const { get } = await load();
      const r = await get(at(key), { access: "private", useCache: false }).catch((e) => { if (/not.?found|404/i.test(String(e && (e.name + e.message)))) return null; throw e; });
      if (!r || r.statusCode !== 200) return null;
      // a read can return a weak tag (W/"…"); the conditional write wants the strict form
      return { bytes: Buffer.from(await new Response(r.stream).arrayBuffer()), tag: String(r.blob.etag || "").replace(/^W\//, "") };
    },
    async put(key, bytes, { ifTag, type = "application/json" } = {}) {
      const { put, BlobPreconditionFailedError } = await load();
      try {
        await put(at(key), Buffer.from(bytes), { access: "private", addRandomSuffix: false, contentType: type, ...(typeof ifTag === "string" ? { ifMatch: ifTag, allowOverwrite: true } : ifTag === null ? { allowOverwrite: false } : { allowOverwrite: true }) });
        return true;
      } catch (e) {
        if (e instanceof BlobPreconditionFailedError || /already exists|precondition/i.test(String(e && e.message))) return false;
        throw e;
      }
    },
    async list(prefix) {
      const { list } = await load(), out = [];
      let cursor;
      do { const r = await list({ prefix: at(prefix), cursor, limit: 1000 }); for (const b of r.blobs) out.push(b.pathname.slice(root.length + 1)); cursor = r.hasMore ? r.cursor : undefined; } while (cursor);
      return out;
    },
  };
}

export async function readJson(store, key) {
  const r = await store.get(key);
  return r ? { value: JSON.parse(r.bytes.toString("utf8")), tag: r.tag } : null;
}
const write = (value) => Buffer.from(JSON.stringify(value));

// Reads a record, lets `change` edit it, writes it back only if nobody else wrote in between; otherwise starts over.
// `change` returns the new record, or undefined to leave it alone. `make` gives the record when it does not exist.
export async function update(store, key, change, { make = null, tries = 6 } = {}) {
  for (let turn = 0; turn < tries; turn++) {
    const had = await readJson(store, key);
    if (!had && !make) return null;
    const next = await change(had ? had.value : make());
    if (next === undefined) return had ? had.value : null;
    if (await store.put(key, write(next), { ifTag: had ? had.tag : null })) return next;
    await new Promise((go) => setTimeout(go, 40 + Math.random() * 120));
  }
  throw Object.assign(new Error("The record is busy. Try again."), { code: "busy", status: 503 });
}
export const putJson = (store, key, value, options) => store.put(key, write(value), options);
