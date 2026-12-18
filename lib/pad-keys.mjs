// Every key the launchpad holds comes from one secret (NU8_PAD_KEY, 32 bytes). Whoever holds that secret
// holds every coin's Solana wallet and every coin's ZEC vault: it lives only in the server's environment.
//
//   wallet(id)   the coin's own Solana wallet: it launches the coin, is written into the pool as its
//                creator, claims its creator fees and sends them to Zcash
//   mint(id)     the key that signs once, to create the coin's mint
//   zcash(id)    the coin's Zcash keys: the Bonsai key of its vault (ZIP 333) and the transparent
//                address the route can pay before the coin is moved behind Bonsai
//   treasury()   the wallet that owns the launch platform and collects its share for the token's vault

import { hmac } from "@noble/hashes/hmac";
import { sha512 } from "@noble/hashes/sha512";
import { Keypair } from "@solana/web3.js";
import { bonsaiKey, transitKey } from "../core/keys.mjs";

const utf8 = (s) => new TextEncoder().encode(s);

export function openKeys(secretHex) {
  const s = String(secretHex || "").trim();
  if (!/^[0-9a-f]{64}$/i.test(s)) throw new Error("NU8_PAD_KEY is 64 hexadecimal characters.");
  const root = Uint8Array.from(Buffer.from(s, "hex"));
  const cut = (label) => hmac(sha512, root, utf8(label));
  const vaults = new Map();
  return {
    wallet: (id) => Keypair.fromSeed(cut("nu8-pad/wallet/v1/" + id).slice(0, 32)),
    mint: (id) => Keypair.fromSeed(cut("nu8-pad/mint/v1/" + id).slice(0, 32)),
    treasury: () => Keypair.fromSeed(cut("nu8-pad/treasury/v1").slice(0, 32)),
    // building a Bonsai key takes about half a second: kept for the life of the process
    zcash(id) {
      if (!vaults.has(id)) {
        const seed = cut("nu8-pad/zcash/v1/" + id);
        vaults.set(id, { bonsai: bonsaiKey(seed, { network: "mainnet" }), transit: transitKey(seed, { network: "mainnet" }) });
        if (vaults.size > 200) vaults.delete(vaults.keys().next().value);
      }
      return vaults.get(id);
    },
  };
}
