// The Solana side of the launchpad: Raydium LaunchLab. Reads a coin's curve, prices a first buy, and
// builds every transaction: the launch (signed by the coin's own wallet), a visitor's buy or sell and a
// holder's burn (returned unsigned, the visitor's wallet signs), and the fee claim (the coin's wallet).

import { Connection, PublicKey, SystemProgram, ComputeBudgetProgram, TransactionMessage, VersionedTransaction, TransactionInstruction } from "@solana/web3.js";
import {
  Raydium, Curve, TxVersion, LAUNCHPAD_PROGRAM, LaunchpadPool, LaunchpadConfig, PlatformConfig,
  getPdaLaunchpadPoolId, getPdaLaunchpadAuth, getPdaLaunchpadVaultId, getPdaPlatformVault, getPdaCreatorVault,
  getPdaCreatorFeeVaultAuth, getPdaPlatformId, getPdaPlatformFeeVaultAuth, buyExactInInstruction, claimCreatorFee, claimPlatformFeeFromVault,
  CpmmPoolInfoLayout, getPdaPoolAuthority, makeCollectCreatorFeeInstruction,
} from "@raydium-io/raydium-sdk-v2";
import {
  TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction,
  createSyncNativeInstruction, createCloseAccountInstruction, createBurnCheckedInstruction,
} from "@solana/spl-token";
import BN from "bn.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const CURVE_CONFIG = "6s1xP3hpbAfFoNtUNF8mfHsjr2Bd97JxFJRWLbL6aHuX";       // LaunchLab's constant-product curve quoted in SOL
export const POOL_CONFIG = "2LUhdN19zFJU7fUjWyRB5CfHmGSsA32NhL7qHmNj2rnB";        // the Raydium pool a coin moves to after its curve
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const SHAPE = { decimals: 6, supply: 1_000_000_000n, onCurve: 793_100_000n, raiseLamports: 85_000_000_000n };
export const LAMPORTS = 1_000_000_000;
const UNIT = 10n ** BigInt(SHAPE.decimals);
const TOKEN_ACCOUNT_RENT = 2_039_280n;
const NATIVE = new PublicKey(SOL_MINT), PROGRAM = LAUNCHPAD_PROGRAM, PUBLIC_RPC = ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"];
const STATE = ["curve", "migrating", "pool"];

export class PadStop extends Error {
  constructor(code, message, status = 400, extra = {}) { super(message); this.code = code; this.status = status; Object.assign(this, extra); }
}
export const isSolanaAddress = (s) => { try { return typeof s === "string" && s.length >= 32 && s.length <= 44 && new PublicKey(s).toBase58() === s; } catch { return false; } };
const key = (s) => (s instanceof PublicKey ? s : new PublicKey(s));
const text = (b) => Buffer.from(b).toString("utf8").replace(/\0+$/, "");
const bn = (v) => new BN(v.toString());

// Public endpoints refuse a caller that asks too fast: a request goes to the next endpoint that takes it.
function rotating(urls) {
  let at = 0;
  return async (_url, init) => {
    let last;
    for (let turn = 0; turn < urls.length * 2; turn++) {
      const i = (at + turn) % urls.length;
      try { const r = await fetch(urls[i], init); if (r.status < 500 && r.status !== 429 && r.status !== 403) { at = i; return r; } last = r; } catch (e) { last = e; }
      if (turn + 1 >= urls.length) await new Promise((go) => setTimeout(go, 350));
    }
    if (last instanceof Response) return last;
    throw last;
  };
}

export function openSolana({ rpc = "", platform = "", priorityMicroLamports = 60_000 } = {}) {
  const urls = String(rpc).split(",").map((s) => s.trim()).filter(Boolean);
  if (!urls.length) urls.push(...PUBLIC_RPC);
  const conn = new Connection(urls[0], { commitment: "confirmed", fetch: rotating(urls), disableRetryOnRateLimit: true });
  const authority = getPdaLaunchpadAuth(PROGRAM).publicKey;
  const memory = new Map();
  const remember = async (name, ms, read) => {
    const hit = memory.get(name);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = await read();
    memory.set(name, { until: Date.now() + ms, value });
    if (memory.size > 500) memory.delete(memory.keys().next().value);
    return value;
  };
  const poolOf = (mint) => getPdaLaunchpadPoolId(PROGRAM, key(mint), NATIVE).publicKey;
  const feeVaultOf = (creator) => getPdaCreatorVault(PROGRAM, key(creator), NATIVE).publicKey;
  const tokenAccount = (mint, owner) => getAssociatedTokenAddressSync(key(mint), key(owner), true);

  const curveConfig = () => remember("curve-config", 900_000, async () => {
    const a = await conn.getAccountInfo(key(CURVE_CONFIG));
    if (!a) throw new PadStop("chain-away", "The curve settings could not be read on Solana.", 502);
    return LaunchpadConfig.decode(a.data);
  });
  // The platform a coin launches under: its share of each trade and the share written to the coin's creator.
  const platformInfo = (id) => remember("platform:" + id, 300_000, async () => {
    const a = await conn.getAccountInfo(key(id));
    if (!a) return null;
    const p = PlatformConfig.decode(a.data);
    return { id: String(id), name: text(p.name), web: text(p.web), platformRate: Number(p.feeRate), creatorRate: Number(p.creatorFeeRate || 0), claimWallet: p.platformClaimFeeWallet.toBase58(), lockedLpToPlatform: Number(p.platformScale) / 1e6, lockedLpToCreator: Number(p.creatorScale) / 1e6, lpBurned: Number(p.burnScale) / 1e6, poolConfig: p.cpConfigId.toBase58() };
  });
  async function rates(platformId) {
    const [cfg, plat] = await Promise.all([curveConfig(), platformInfo(platformId)]);
    if (!plat) throw new PadStop("no-platform", "The launch platform is not on Solana yet.", 503);
    const protocol = Number(cfg.tradeFeeRate);
    return { cfg, plat, protocol, platform: plat.platformRate, creator: plat.creatorRate, total: protocol + plat.platformRate + plat.creatorRate };
  }

  // A curve before anyone has bought: the same starting numbers for every coin of this shape.
  async function freshCurve() {
    const cfg = await curveConfig();
    const supply = bn(SHAPE.supply * UNIT), totalSellA = bn(SHAPE.onCurve * UNIT), totalFundRaisingB = bn(SHAPE.raiseLamports);
    const init = Curve.getCurve(cfg.curveType).getInitParam({ supply, totalFundRaising: totalFundRaisingB, totalSell: totalSellA, totalLockedAmount: new BN(0), migrateFee: cfg.migrateFee });
    return { cfg, pool: { virtualA: init.a, virtualB: init.b, realA: new BN(0), realB: new BN(0), supply, totalSellA, totalFundRaisingB, vestingSchedule: { totalLockedAmount: new BN(0) }, mintDecimalsA: SHAPE.decimals, mintDecimalsB: 9 } };
  }
  const buyOn = (pool, r, lamports) => Curve.buyExactIn({ poolInfo: pool, curveType: r.cfg.curveType, protocolFeeRate: r.cfg.tradeFeeRate, platformFeeRate: new BN(r.platform), creatorFeeRate: new BN(r.creator), shareFeeRate: new BN(0), slot: 0, amountB: bn(lamports) });

  // The first buy of a coin that does not exist yet, by SOL spent or by share of the supply.
  async function firstBuy({ platformId, lamports = null, percent = null }) {
    const r = await rates(platformId), { pool } = await freshCurve();
    if (percent !== null) {
      const want = (SHAPE.supply * UNIT * BigInt(Math.round(percent * 1000))) / 100_000n;
      if (want <= 0n || want > SHAPE.onCurve * UNIT) throw new PadStop("bad-buy", "A first buy is between 0 and 79.31 percent of the supply.");
      const q = Curve.buyExactOut({ poolInfo: pool, curveType: r.cfg.curveType, protocolFeeRate: r.cfg.tradeFeeRate, platformFeeRate: new BN(r.platform), creatorFeeRate: new BN(r.creator), shareFeeRate: new BN(0), slot: 0, amountA: bn(want) });
      lamports = BigInt(q.amountB.toString());
    }
    lamports = BigInt(lamports);
    if (lamports <= 0n) return { lamports: 0n, tokens: 0n, percent: 0, feeRate: r.total / 1e6 };
    const q = buyOn(pool, r, lamports), spent = BigInt(q.amountB.toString()), out = BigInt(q.amountA.amount.toString()) - BigInt((q.amountA.fee || new BN(0)).toString());
    return { lamports: spent, tokens: out, percent: Number((out * 100_000n) / (SHAPE.supply * UNIT)) / 1000, feeRate: r.total / 1e6 };
  }

  // One coin as Solana has it now.
  async function coin(mint, { fresh = false } = {}) {
    if (!isSolanaAddress(mint)) return null;
    if (fresh) memory.delete("coin:" + mint);
    return remember("coin:" + mint, 2500, async () => {
      const [poolAcc, mintAcc] = await conn.getMultipleAccountsInfo([poolOf(mint), key(mint)]);
      if (!poolAcc || !poolAcc.owner.equals(PROGRAM)) return null;
      let raw; try { raw = LaunchpadPool.decode(poolAcc.data); } catch { return null; }
      if (!raw.mintB.equals(NATIVE)) return null;
      const r = await rates(raw.platformId.toBase58()).catch(() => null);
      const vault = await conn.getAccountInfo(feeVaultOf(raw.creator));
      const made = BigInt(raw.supply.toString()), existing = mintAcc && mintAcc.data.length >= 44 ? mintAcc.data.readBigUInt64LE(36) : made;
      const sold = BigInt(raw.realA.toString()), raised = BigInt(raw.realB.toString()), goal = BigInt(raw.totalFundRaisingB.toString());
      const vA = BigInt(raw.virtualA.toString()), vB = BigInt(raw.virtualB.toString());
      const status = STATE[raw.status] || "unknown", burned = made > existing ? made - existing : 0n;
      // lamports per whole coin, from the curve's own formula
      const priceLamports = vA > sold ? Number(((vB + raised) * UNIT * 1_000_000n) / (vA - sold)) / 1e6 : 0;
      return {
        mint, pool: poolOf(mint).toBase58(), status, creator: raw.creator.toBase58(), platformId: raw.platformId.toBase58(), platform: r ? r.plat.name : "",
        feeVault: feeVaultOf(raw.creator).toBase58(), feesWaitingLamports: (vault && vault.data.length >= 72 ? vault.data.readBigUInt64LE(64) : 0n).toString(),
        rates: r ? { raydium: r.protocol / 1e6, platform: r.platform / 1e6, creator: r.creator / 1e6, total: r.total / 1e6 } : null,
        supply: existing.toString(), burned: burned.toString(), sold: sold.toString(), raisedLamports: raised.toString(), goalLamports: goal.toString(),
        // coins that can be burned for a share: on the curve, what was bought and still exists
        circulating: (status === "curve" ? (sold > burned ? sold - burned : 0n) : existing).toString(),
        progress: goal > 0n ? Math.min(1, Number((raised * 10_000n) / goal) / 10_000) : 0,
        priceSol: priceLamports / LAMPORTS, marketCapSol: (priceLamports / LAMPORTS) * Number(existing / UNIT), raw,
      };
    });
  }
  const publicCoin = (c) => { if (!c) return c; const { raw, ...rest } = c; return rest; };

  const sdk = (owner) => Raydium.load({ connection: conn, owner: key(owner), cluster: "mainnet", disableLoadToken: true, disableFeatureCheck: true });
  const budget = (units) => [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityMicroLamports })];
  const feeFor = (units) => 5_000n * 2n + (BigInt(priorityMicroLamports) * BigInt(units)) / 1_000_000n;
  async function pack(payer, instructions, tables = []) {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: key(payer), recentBlockhash: blockhash, instructions }).compileToV0Message(tables));
    return Object.assign(tx, { lastValidBlockHeight });
  }

  // What a launch costs the coin's wallet besides the first buy: accounts, network fees, and a reserve
  // that pays the network fees of its first fee claims.
  const LAUNCH_UNITS = 420_000, WALLET_RESERVE = 6_000_000n;
  async function launchCost(buyLamports) {
    const rent = await remember("rent", 3_600_000, async () => {
      const [mintRent, poolRent, metaRent] = await Promise.all([conn.getMinimumBalanceForRentExemption(82), conn.getMinimumBalanceForRentExemption(480), conn.getMinimumBalanceForRentExemption(679)]);
      return BigInt(mintRent) + BigInt(poolRent) + BigInt(metaRent) + 3n * TOKEN_ACCOUNT_RENT + 15_000_000n;   // metadata fee and vaults
    });
    return rent + feeFor(LAUNCH_UNITS) + WALLET_RESERVE + (BigInt(buyLamports) > 0n ? TOKEN_ACCOUNT_RENT : 0n);
  }

  // The launch: the coin's wallet pays, signs and becomes the coin's creator for good (LaunchLab has no
  // instruction that changes a pool's creator), so only that wallet can claim the coin's creator fees.
  // The first buy happens in the same transaction and its coins go straight to `sendTo`.
  // With `payer`, somebody else's wallet pays for the launch and makes the first buy in its own name: the
  // coin's wallet is still the pool's creator (the program does not ask the creator to sign), and it
  // receives a small reserve for the network fees of its fee claims.
  async function buildLaunch({ wallet, mint, name, symbol, uri, platformId, buyLamports = 0n, sendTo = null, payer = null }) {
    const ray = await sdk(wallet), r = await rates(platformId), fresh = await freshCurve(), mintKey = key(mint), who = key(wallet);
    const pays = key(payer || wallet), direct = !pays.equals(who);
    const made = await ray.launchpad.createLaunchpad({
      programId: PROGRAM, mintA: mintKey, decimals: SHAPE.decimals, name, symbol, uri, migrateType: "cpmm",
      configId: key(CURVE_CONFIG), configInfo: fresh.cfg, mintBDecimals: 9, platformId: key(platformId),
      supply: fresh.pool.supply, totalSellA: fresh.pool.totalSellA, totalFundRaisingB: fresh.pool.totalFundRaisingB,
      txVersion: TxVersion.V0, feePayer: who, buyAmount: new BN(1), createOnly: true, slippage: new BN(100),
    });
    if (made.transactions.length !== 1) throw new PadStop("too-big", "The launch does not fit in one transaction.", 500);
    const message = made.transactions[0].message;
    const tables = (await Promise.all(message.addressTableLookups.map((l) => remember("table:" + l.accountKey.toBase58(), 3_600_000, async () => (await conn.getAddressLookupTable(l.accountKey)).value)))).filter(Boolean);
    if (tables.length !== message.addressTableLookups.length) throw new PadStop("chain-away", "A lookup table of the launch could not be read.", 502);
    const create = TransactionMessage.decompile(message, { addressLookupTableAccounts: tables }).instructions.filter((i) => !i.programId.equals(ComputeBudgetProgram.programId));
    if (direct) {
      const ix = create.find((i) => i.programId.equals(PROGRAM));
      if (!ix || create.length !== 1 || !ix.keys[0].pubkey.equals(who) || !ix.keys[1].pubkey.equals(who) || ix.keys.slice(2).some((k) => k.pubkey.equals(who))) throw new PadStop("shape", "The launch instruction is not the one this engine knows.", 500);
      ix.keys[0] = { pubkey: pays, isSigner: true, isWritable: true };
      ix.keys[1] = { pubkey: who, isSigner: false, isWritable: false };
    }
    const instructions = [...budget(LAUNCH_UNITS), ...create];
    if (direct) instructions.push(SystemProgram.transfer({ fromPubkey: pays, toPubkey: who, lamports: WALLET_RESERVE }));
    let bought = 0n, spent = 0n;
    buyLamports = BigInt(buyLamports);
    if (buyLamports > 0n) {
      if (!sendTo || !isSolanaAddress(sendTo)) throw new PadStop("bad-address", "The first buy needs the Solana address that receives the coins.");
      const q = buyOn(fresh.pool, r, buyLamports);
      spent = BigInt(q.amountB.toString()); bought = BigInt(q.amountA.amount.toString()) - BigInt((q.amountA.fee || new BN(0)).toString());
      const pool = poolOf(mint), wsol = tokenAccount(SOL_MINT, pays), bag = tokenAccount(mint, sendTo);
      instructions.push(
        createAssociatedTokenAccountIdempotentInstruction(pays, bag, key(sendTo), mintKey),
        createAssociatedTokenAccountIdempotentInstruction(pays, wsol, pays, NATIVE),
        SystemProgram.transfer({ fromPubkey: pays, toPubkey: wsol, lamports: spent }),
        createSyncNativeInstruction(wsol),
        buyExactInInstruction(PROGRAM, pays, authority, key(CURVE_CONFIG), key(platformId), pool, bag, wsol,
          getPdaLaunchpadVaultId(PROGRAM, pool, mintKey).publicKey, getPdaLaunchpadVaultId(PROGRAM, pool, NATIVE).publicKey, mintKey, NATIVE, TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID,
          getPdaPlatformVault(PROGRAM, key(platformId), NATIVE).publicKey, feeVaultOf(who), bn(spent), bn(bought), new BN(0)),
        createCloseAccountInstruction(wsol, pays, pays),
      );
    }
    const tx = await pack(pays, instructions, tables);
    const signers = tx.message.staticAccountKeys.slice(0, tx.message.header.numRequiredSignatures).map((k) => k.toBase58());
    if (signers.length !== 2 || signers[0] !== pays.toBase58() || signers[1] !== mintKey.toBase58()) throw new PadStop("signers", "The launch asks for signatures it should not need.", 500);
    return { tx, pool: poolOf(mint).toBase58(), boughtBase: bought, spentLamports: spent, bytes: tx.serialize().length };
  }

  // A visitor's buy or sell on the curve. amount: lamports for a buy, the coin's base units for a sell.
  async function quoteTrade({ mint, side, amount }) {
    const c = await coin(mint);
    if (!c) throw new PadStop("no-coin", "This address has no LaunchLab curve in SOL.", 404);
    if (c.status !== "curve") throw new PadStop("left-the-curve", "This coin left its curve. It trades in its Raydium pool now.", 409);
    const r = await rates(c.platformId), n = bn(BigInt(amount));
    if (n.lten(0)) throw new PadStop("bad-amount", "The amount must be more than zero.");
    const common = { poolInfo: c.raw, curveType: r.cfg.curveType, protocolFeeRate: r.cfg.tradeFeeRate, platformFeeRate: new BN(r.platform), creatorFeeRate: new BN(r.creator), shareFeeRate: new BN(0), slot: 0 };
    if (side === "buy") {
      const q = Curve.buyExactIn({ ...common, amountB: n }), out = q.amountA.amount.sub(q.amountA.fee || new BN(0));
      return { side, mint, payLamports: q.amountB.toString(), receiveBase: out.toString(), feeRate: r.total / 1e6, creatorFeeLamports: q.splitFee.creatorFee.toString() };
    }
    if (side === "sell") {
      const q = Curve.sellExactIn({ ...common, amountA: n });
      return { side, mint, payBase: n.toString(), receiveLamports: q.amountB.toString(), feeRate: r.total / 1e6, creatorFeeLamports: q.splitFee.creatorFee.toString() };
    }
    throw new PadStop("bad-side", "side is buy or sell.");
  }
  async function buildTrade({ owner, mint, side, amount, slippageBps = 300 }) {
    const quote = await quoteTrade({ mint, side, amount }), c = await coin(mint), r = await rates(c.platformId), ray = await sdk(owner);
    const common = { programId: PROGRAM, mintA: key(mint), txVersion: TxVersion.V0, slippage: new BN(slippageBps), poolInfo: c.raw, configInfo: r.cfg, platformFeeRate: new BN(r.platform), skipCheckMintA: true, skipCheckMintB: true, computeBudgetConfig: { units: 400_000, microLamports: priorityMicroLamports } };
    const made = side === "buy" ? await ray.launchpad.buyToken({ ...common, buyAmount: bn(BigInt(amount)) }) : await ray.launchpad.sellToken({ ...common, sellAmount: bn(BigInt(amount)) });
    return { tx: made.transaction, quote };
  }

  // The coin's wallet takes the creator fees waiting for it. They arrive as SOL in the wallet.
  async function buildClaim({ wallet }) {
    const who = key(wallet), wsol = tokenAccount(SOL_MINT, who);
    return pack(who, [
      ...budget(80_000),
      createAssociatedTokenAccountIdempotentInstruction(who, wsol, who, NATIVE),
      claimCreatorFee(PROGRAM, who, getPdaCreatorFeeVaultAuth(PROGRAM).publicKey, feeVaultOf(who), wsol, NATIVE, TOKEN_PROGRAM_ID),
      createCloseAccountInstruction(wsol, who, who),
    ]);
  }
  // Several plain transfers in one transaction: they all happen or none does.
  const buildTransfers = ({ from, list }) => pack(key(from), [...budget(1_000 * list.length + 1_000), ...list.map((t) => SystemProgram.transfer({ fromPubkey: key(from), toPubkey: key(t.to), lamports: BigInt(t.lamports) }))]);

  // After the curve the coin trades in a Raydium pool that keeps a creator fee in SOL for the coin's creator.
  async function afterCurve(mint) {
    return remember("after:" + mint, 60_000, async () => {
      const r = await fetch("https://api-v3.raydium.io/pools/info/mint?mint1=" + mint + "&poolType=standard&poolSortField=liquidity&sortType=desc&pageSize=5&page=1", { signal: AbortSignal.timeout(12_000) }).then((x) => x.json()).catch(() => null);
      const found = ((r && r.data && r.data.data) || []).find((x) => x.config && x.config.id === POOL_CONFIG);
      if (!found) return null;
      const a = await conn.getAccountInfo(key(found.id));
      if (!a) return null;
      const d = CpmmPoolInfoLayout.decode(a.data), solFirst = d.mintA.equals(NATIVE);
      return { id: found.id, program: found.programId, creator: d.poolCreator.toBase58(), feesWaitingLamports: (solFirst ? d.creatorFeesMintA : d.creatorFeesMintB).toString(), creatorFee: !!d.enableCreatorFee,
        priceSol: solFirst ? 1 / Number(found.price) : Number(found.price), heldByPool: solFirst ? Number(found.mintAmountB) : Number(found.mintAmountA), raw: d };
    });
  }
  async function buildCollect({ wallet, pool }) {
    const who = key(wallet), d = pool.raw, program = key(pool.program);
    const a = getAssociatedTokenAddressSync(d.mintA, who, true), b = getAssociatedTokenAddressSync(d.mintB, who, true), wsol = d.mintA.equals(NATIVE) ? a : b;
    return pack(who, [
      ...budget(120_000),
      createAssociatedTokenAccountIdempotentInstruction(who, a, who, d.mintA), createAssociatedTokenAccountIdempotentInstruction(who, b, who, d.mintB),
      makeCollectCreatorFeeInstruction(program, who, getPdaPoolAuthority(program).publicKey, key(pool.id), d.configId, d.vaultA, d.vaultB, d.mintA, d.mintB, a, b, d.mintProgramA, d.mintProgramB),
      createCloseAccountInstruction(wsol, who, who),
    ]);
  }
  // The platform's own share of every trade, kept by LaunchLab until the platform's wallet takes it.
  async function platformFeesWaiting(platformId) {
    const a = await conn.getAccountInfo(getPdaPlatformVault(PROGRAM, key(platformId), NATIVE).publicKey);
    return a && a.data.length >= 72 ? a.data.readBigUInt64LE(64) : 0n;
  }
  async function buildPlatformClaim({ wallet, platformId }) {
    const who = key(wallet), wsol = tokenAccount(SOL_MINT, who);
    return pack(who, [
      ...budget(90_000),
      createAssociatedTokenAccountIdempotentInstruction(who, wsol, who, NATIVE),
      claimPlatformFeeFromVault(PROGRAM, key(platformId), who, getPdaPlatformFeeVaultAuth(PROGRAM).publicKey, getPdaPlatformVault(PROGRAM, key(platformId), NATIVE).publicKey, wsol, NATIVE, TOKEN_PROGRAM_ID),
      createCloseAccountInstruction(wsol, who, who),
    ]);
  }

  // A holder burns coins and writes, in the same transaction, the Zcash address the share is paid to.
  async function buildBurn({ owner, mint, amount, memo }) {
    const who = key(owner), bag = tokenAccount(mint, who);
    return pack(who, [
      ...budget(40_000),
      createBurnCheckedInstruction(bag, key(mint), who, BigInt(amount), SHAPE.decimals),
      new TransactionInstruction({ programId: key(MEMO_PROGRAM), keys: [{ pubkey: who, isSigner: true, isWritable: false }], data: Buffer.from(memo, "utf8") }),
    ]);
  }
  // Reads a burn back from the chain: who burned, which coin, how much, and the memo next to it.
  async function readBurn(signature) {
    const t = await conn.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!t) return null;
    const all = [...t.transaction.message.instructions, ...(t.meta?.innerInstructions || []).flatMap((i) => i.instructions)];
    const burns = all.filter((i) => i.program === "spl-token" && i.parsed && (i.parsed.type === "burn" || i.parsed.type === "burnChecked"));
    const memos = t.transaction.message.instructions.filter((i) => (i.program === "spl-memo" || String(i.programId) === MEMO_PROGRAM) && typeof i.parsed === "string").map((i) => i.parsed);
    return {
      signature, failed: !!t.meta?.err, slot: t.slot, time: t.blockTime || null, memos,
      burns: burns.map((b) => ({ mint: b.parsed.info.mint, owner: b.parsed.info.authority || b.parsed.info.multisigAuthority || null, amount: String(b.parsed.info.tokenAmount ? b.parsed.info.tokenAmount.amount : b.parsed.info.amount) })),
    };
  }

  // Runs a transaction against the chain's current state without sending it. Signatures are not checked.
  async function simulate(tx, watch) {
    const who = key(watch), before = await conn.getBalance(who);
    const s = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses: [who.toBase58()] } });
    const after = s.value.accounts && s.value.accounts[0] ? s.value.accounts[0].lamports : null, logs = s.value.logs || [], all = logs.join(" ") + JSON.stringify(s.value.err || "");
    const why = !s.value.err ? null
      : before === 0 || /AccountNotFound|InvalidAccountForFee/.test(all) ? "This wallet has no SOL on Solana."
      : /insufficient lamports|insufficient funds|"Custom":1\b/.test(all) ? "This wallet does not hold enough for this transaction."
      : /slippage|ExceededSlippage/i.test(all) ? "The price moved past the slippage limit."
      : "Solana refused the transaction in simulation.";
    return { ok: !s.value.err, error: s.value.err || null, why, units: s.value.unitsConsumed || 0, costLamports: after === null ? null : String(before - after), logs: logs.slice(-10) };
  }
  const toText = (tx) => Buffer.from(tx.serialize()).toString("base64");
  const fromText = (b64) => VersionedTransaction.deserialize(Buffer.from(String(b64), "base64"));
  async function send(tx) {
    if (tx.signatures.some((s) => s.every((b) => b === 0))) throw new PadStop("unsigned", "The transaction is not fully signed.");
    try { return await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 }); }
    catch (e) { throw new PadStop("not-sent", "Solana did not take the transaction: " + String(e.message || e).slice(0, 220), 409); }
  }
  async function signatureState(signature) {
    const r = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true }), s = r.value[0];
    return s ? { found: true, state: s.err ? "failed" : s.confirmationStatus || "processed", error: s.err || null } : { found: false, state: "unknown" };
  }
  const balance = (address) => conn.getBalance(key(address)).then(BigInt);
  async function tokenBalance(owner, mint) {
    const a = await conn.getAccountInfo(tokenAccount(mint, owner));
    return a && a.data.length >= 72 ? a.data.readBigUInt64LE(64) : 0n;
  }
  // The platform an admin wallet owns, whether it exists yet or not.
  const platformOf = (admin) => getPdaPlatformId(PROGRAM, key(admin)).publicKey.toBase58();
  async function buildPlatform({ admin, name, web, img, creatorRate, platformRate }) {
    const ray = await sdk(admin), who = key(admin);
    const made = await ray.launchpad.createPlatformConfig({
      programId: PROGRAM, platformAdmin: who, platformClaimFeeWallet: who, platformLockNftWallet: who, platformVestingWallet: who, transferFeeExtensionAuth: who,
      cpConfigId: key(POOL_CONFIG), migrateCpLockNftScale: { platformScale: new BN(1_000_000), creatorScale: new BN(0), burnScale: new BN(0) },
      creatorFeeRate: new BN(creatorRate), feeRate: new BN(platformRate), name, web, img, txVersion: TxVersion.V0, feePayer: who,
      computeBudgetConfig: { units: 120_000, microLamports: priorityMicroLamports },
    });
    return { tx: made.transaction, platformId: platformOf(admin) };
  }

  return {
    conn, coin, publicCoin, rates, platformInfo, platformOf, firstBuy, launchCost, buildLaunch, quoteTrade, buildTrade, buildClaim, buildTransfers, afterCurve, buildCollect, platformFeesWaiting, buildPlatformClaim, buildBurn, readBurn,
    buildPlatform, simulate, toText, fromText, send, signatureState, balance, tokenBalance, poolOf: (m) => poolOf(m).toBase58(), feeVaultOf: (c) => feeVaultOf(c).toBase58(),
    slot: () => conn.getSlot(),
  };
}
