# NU8 Protocol

The first Zcash NU8 transaction protocol on Solana.

An engine that reads, verifies, writes and signs Zcash NU8 transactions (version 7), including the post-quantum
Bonsai outputs NU8 introduced, and a route that funds them from a Solana wallet.

## What is in here

| Path | What it is |
|---|---|
| `core/v7.mjs` | The version 7 format: decode, encode, transaction id, auth digest, signature digests (ZIP 248) |
| `core/bonsai.mjs` | The Bonsai signature, ZPQ-B2SB-160: key generation, signing, verification (ZIP 274) |
| `core/script.mjs` | Bonsai bodies, commitments and input scripts (ZIP 273), pay-to-public-key-hash |
| `core/address.mjs` | t1, t3, u1, and the revision 2 forms zu1 and tu1 with the Bonsai receiver (ZIP 316) |
| `core/keys.mjs` | Bonsai keys from a wallet seed (ZIP 333), the transit key (BIP 44), the twenty-four words (BIP 39) |
| `core/build.mjs` | Plans a transaction, computes the fee (ZIP 317), signs each input, verifies its own work |
| `core/check.mjs` | Verifies every transparent signature of a transaction, ECDSA or Bonsai |
| `core/browser.mjs` | The same engine, bundled for a web page by `scripts/bundle.mjs` |
| `lib/chain.mjs` | Reads Zcash (two public sources) and relays signed transactions |
| `lib/bridge.mjs` | From Solana to native ZEC through NEAR Intents |
| `lib/app.mjs` | The API |
| `lib/mcp.mjs` | The same API as Model Context Protocol tools, for agents (`POST /mcp`) |
| `lib/rpc.mjs` | Zcash NU8 over JSON-RPC: a node's method names and the engine's own (`POST /rpc`) |
| `site/` | The page: verifier, vault, move, docs |
| `test/` | Official vectors, transactions saved from mainnet, the builder |

`core/` has no network access and no state. It runs unchanged in Node and in a browser.

## How a move works

1. A Solana wallet signs one deposit of SOL, USDC or ZEC into the NEAR Intents route.
2. The route pays native ZEC to a transparent address derived from the user's twenty-four words, in the user's browser.
3. The browser writes a version 7 transaction that spends that coin into a Bonsai output, signs it, and checks it with
   the same verifier that reads mainnet.
4. The API relays it, after verifying every signature again.

The server holds no key and no funds. The stop on a transparent address exists because the route does not pay NU8
addresses yet.

## Quantum Swap

The page's swap is that same move, read as a swap: pay SOL, USDC or ZEC on Solana, receive native ZEC.
`GET /v1/swap/quote?from=SOL&amount=1&to=bonsai` returns the estimate, the minimum received, the rate, the fees and
what the destination protects; `GET /v1/swap/balance?address=` reads what a Solana wallet can spend. A quote opens
nothing. The swap itself is opened with `POST /v1/route/open`, and the numbers are shaped in `lib/swap.mjs`.

Three destinations: `bonsai` (the browser finishes into an output only a Bonsai signature can spend), `shielded`
(below) and `transparent` (a plain `t1` address, nothing follows). This protocol adds no fee: the route's spread is in
the rate, and a swap into Bonsai also pays the ZIP 317 fee of its NU8 transaction.

What "quantum" means here, and only this: the coin ends behind a post-quantum spending signature. The swap is filled
by NEAR Intents, its amounts and addresses are public, and the transit step holds the coin under an ordinary ECDSA key
until the browser has moved it. A swap that ends shielded or on a `t1` address is not post-quantum.

What this engine does to keep a swap short. The price is asked when the page opens, so it is on screen before the
swap is; the same quote asked again within a few seconds is shared (one request to the route, and a short cache at
the network's edge). While a swap runs, the page asks the route every 2 seconds and, for Bonsai, watches the transit
address at the same time from the moment the route has the deposit: the NU8 transaction is written as soon as the
coin is confirmed, without waiting for the route to report it. Each finished swap shows how long it took. What this
does not shorten: the route's own work and the Zcash block that confirms the coin.

## The shielded destination

The same route can pay a shielded address instead: give `shielded` (a mainnet `u1` address with an Orchard receiver and
no transparent one) in place of `transit`. The route then pays into Zcash's shielded pool in a transaction it writes
itself; this engine opens the route, checks the address and follows the status. No vault is involved.

What that gives and what it does not: inside the pool, zero-knowledge proofs hide amounts and addresses. The Solana
deposit is public, and the route publishes the amount and the destination of its payment. The shielded pool is not
post-quantum. No arrival through this path has been recorded here yet.

## The launchpad

`lib/pad*.mjs`. A coin is created on Raydium LaunchLab by a wallet made for that coin alone, with the launcher's
first buy in the same transaction; the launch can be paid in SOL, in native ZEC or in native BTC (a Bitcoin deposit has a floor, about 0.07 SOL, set by the route: a smaller launch has its first buy raised to reach it). Because that wallet is the pool's
creator, and a pool's creator cannot be changed, the coin's creator fee (1% of each trade, on the curve and in the
Raydium pool after it) can only be claimed by that wallet. The engine claims it, sends 80% through the route to
Zcash and writes the NU8 transaction that locks it in the coin's vault, a Bonsai output; 20% goes to the launcher's
Zcash address. The platform's 0.25% feeds the $NU8 vault. Burning coins (a burn with a memo naming the Zcash address)
pays `vault x burned / circulating`, in order, one payout per Zcash block.

This part is custody: every coin wallet and every vault derive from one secret held by the server
(`lib/pad-keys.mjs`). It is not audited. Without that secret the launchpad stays closed and only reads.

## For agents

`lib/mcp.mjs` offers the API as Model Context Protocol tools at `POST /mcp`: stateless HTTP, one JSON-RPC
message in, one JSON answer out, no key and no session. Nineteen tools. Twelve only read: the protocol's state, the
Zcash tip, a transaction's verification, an address, a route's price and its state, the launchpad, its coins and
their vaults, a launch priced in SOL, native BTC or native ZEC. Five prepare a move (a launch, a fresh launch
transaction, a trade, a burn, a route from Solana to native ZEC) and return a Solana transaction for the agent's own
wallet to sign. One, `launch_with_deposit`, launches a coin paid by a deposit of native BTC, native ZEC or SOL: it
returns an address and an amount, and the agent pays from its own wallet on that chain, with no Solana signature.
One relays a transaction that is already signed. No tool holds a key or signs for the agent, and each tool runs a
route of the API through the same checks and the same budgets as any other request.

    claude mcp add --transport http nu8 https://<the site>/api/mcp

## RPC

`lib/rpc.mjs` answers JSON-RPC 2.0 at `POST /rpc`, one message or a batch of up to ten, without a key. It takes
the method names of a Zcash node for reading the chain (`getblockchaininfo`, `getblockcount`, `getblock`,
`getrawtransaction`, `getrawmempool`, `getaddressutxos` and others) and for relaying a signed transaction
(`sendrawtransaction`, which only carries version 7 transactions whose every signature the engine has verified).
It adds the engine's own methods for what NU8 brought: `nu8_verifytransaction`, `nu8_decodeaddress`,
`nu8_getcoins`, `nu8_estimatefee`, `nu8_getnetwork`, `nu8_getspec`. `GET /v1/rpc` lists every method.

Chain reads are answered from public Zcash sources (`lib/chain.mjs`) and kept a few seconds. There is no node of
our own behind this address, and `getblock` serves verbosity 1 only.

    curl -X POST https://<the site>/api/rpc -H "content-type: application/json" \
      -d '{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}'

## Speed

A Bonsai signature is hash chains: about three hundred thousand hashes to make a key, as many to sign. Each
one is a single BLAKE2s compression that starts from the same state, so `core/blake2s.mjs` writes that
compression out and `core/bonsai.mjs` runs every node on one reused block, with no allocation per step.

`node scripts/bench.mjs` times both ways on your machine, the fast one the engine runs and the plain one
that calls the hash library once per node. On the machine this was written on, in Node:

    making a key     616 ms  ->  31 ms
    one signature    537 ms  ->  30 ms
    one verification 1.97 ms ->  0.17 ms

In Chrome the sample on the home page ("Sign one here") went from about 1.2 seconds for the key and 1 second
for the signature to about 35 milliseconds each. The bytes did not change: the tests sign with both and
compare, and the fast one reproduces the reference signatures of the published vectors.

## Checked against

- The reference Bonsai known-answer tests: 33 of 33, and signatures made here are byte for byte the reference's.
- The official ZIP 333, ZIP 248 and unified-address revision 2 test vectors.
- Real mainnet transactions, including one with five Bonsai signatures.
- Zcash testnet: two transactions written by this engine were mined, one into a Bonsai output and one spending it
  (`test/fixtures/testnet-proof.json`).

```
npm install
npm test
node lib/serve.mjs          # the API on http://localhost:8807
node scripts/bundle.mjs     # site/assets/engine.js
```

## What it does not do

- A Bonsai output is not private: it is transparent. Post-quantum is about who can spend a coin. Privacy comes only
  from the shielded destination, and only once the coin is in the pool.
- It writes no shielded transaction and no zero-knowledge proof: the route does that part.
- Transparent bundles only. Shielded parts of a transaction are read past, not hashed.
- Single-key Bonsai bodies only.
- No audit. Several of the specifications are still marked Draft.

NU8 Protocol is an independent project. NU8 is the name of Zcash's network upgrade.
