// Stellar layer: native multisig enforcement.
//
// Pocket account signer weights and thresholds:
//   owner key (master) weight 3  -> can do everything alone (sovereign)
//   agent/child key    weight 1  -> alone reaches nothing
//   guard key          weight 1  -> alone reaches nothing
//   low threshold 2, medium threshold 2 (payments), high threshold 3
//     (changing signers/thresholds, account merge)
//
// So a payment needs agent+guard (1+1=2) or the owner (3). The agent
// cannot spend alone, the guard cannot spend alone, and agent+guard
// together still cannot change the rules (2 < 3). The guard only adds
// its signature when the policy engine allows the payment; refusing to
// co-sign is what makes the limits real on-chain, not just UI rules.
//
// Docs: https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig
//       https://developers.stellar.org/docs/networks

import { Account, Keypair, Networks, Operation, Asset, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { ASSETS, requireAsset } from "./assets.js";
import { parseAmount } from "./policy.js";

export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";
export const RPC_TESTNET = "https://soroban-testnet.stellar.org";
export const FRIENDBOT = "https://friendbot.stellar.org";
export const EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx/";
export const EXPLORER_ACCOUNT = "https://stellar.expert/explorer/testnet/account/";

export const WEIGHTS = { owner: 3, agent: 1, guard: 1 };
export const THRESHOLDS = { low: 2, med: 2, high: 3 };

/** Fund a fresh testnet account with Friendbot (10,000 fake XLM). */
export async function friendbotFund(publicKey) {
  const res = await fetch(`${FRIENDBOT}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`Friendbot failed for ${publicKey}: HTTP ${res.status}`);
  return res.json();
}

async function buildTx(sourcePublicKey, operations) {
  const account = await loadAccount(sourcePublicKey);
  const builder = new TransactionBuilder(account, {
    fee: "1000", // stroops; generous for testnet
    networkPassphrase: Networks.TESTNET,
  });
  for (const op of operations) builder.addOperation(op);
  return builder.setTimeout(120).build();
}

/**
 * Turn a fresh account into an OrbitGuard pocket: add agent + guard
 * signers and set thresholds. Signed by the owner (master) key while
 * thresholds are still the default 0.
 */
export async function setupPocket({ owner, agent, guard }) {
  const tx = await buildTx(owner.publicKey(), [
    Operation.setOptions({
      masterWeight: WEIGHTS.owner,
      lowThreshold: THRESHOLDS.low,
      medThreshold: THRESHOLDS.med,
      highThreshold: THRESHOLDS.high,
      signer: { ed25519PublicKey: agent.publicKey(), weight: WEIGHTS.agent },
    }),
    Operation.setOptions({
      signer: { ed25519PublicKey: guard.publicKey(), weight: WEIGHTS.guard },
    }),
  ]);
  tx.sign(owner);
  const result = await submit(tx);
  if (!result.ok) throw new Error(`Pocket setup failed: ${JSON.stringify(result.error)}`);
  return result;
}

/** Stellar SDK Asset for a registry code. Issuer is never caller-supplied. */
export function sdkAsset(code = "XLM") {
  const entry = requireAsset(code);
  return entry.native ? Asset.native() : new Asset(entry.code, entry.issuer);
}

/** Build an unsigned payment from the pocket in a registry asset. */
export async function buildPayment({ pocketPublicKey, destination, amountXlm, amount, asset = "XLM" }) {
  return buildTx(pocketPublicKey, [
    Operation.payment({ destination, asset: sdkAsset(asset), amount: String(amount ?? amountXlm) }),
  ]);
}

/** Build an unsigned trustline (changeTrust) for a registry asset. */
export async function buildTrustline({ accountPublicKey, asset = "USDC" }) {
  const entry = requireAsset(asset);
  if (entry.native) throw new Error("Native XLM needs no trustline.");
  return buildTx(accountPublicKey, [Operation.changeTrust({ asset: sdkAsset(asset) })]);
}

/**
 * Build an unsigned path-payment-strict-receive that buys an exact
 * amount of `destAsset` with native XLM on the testnet DEX. Used to
 * fund the pocket with official testnet USDC without a captcha faucet:
 * the owner signs, the destination is the pocket itself.
 */
export async function buildBuyAsset({ pocketPublicKey, destAsset = "USDC", destAmount, sendMaxXlm }) {
  return buildTx(pocketPublicKey, [
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: String(sendMaxXlm),
      destination: pocketPublicKey,
      destAsset: sdkAsset(destAsset),
      destAmount: String(destAmount),
      path: [],
    }),
  ]);
}


function registryAsset(type, code, issuer) {
  if (type === "native") return "XLM";
  if (code === "USDC" && issuer === ASSETS.USDC.issuer) return "USDC";
  return null;
}

/**
 * Convert Horizon /payments records into outgoing-spend history.
 * Horizon represents three operation types there:
 * - payment: amount/asset_* is what left the pocket.
 * - path_payment_strict_send: source_amount/source_asset_* left.
 * - path_payment_strict_receive: source_amount/source_asset_* left
 *   (amount/asset_* is what the destination received, possibly a
 *   different asset, so it must NOT be used for the pocket budget).
 * Only registry assets count. Pure function: unit-tested with
 * realistic Horizon fixtures, no network.
 */
export function parseHorizonPaymentRecords(records, pocketPublicKey) {
  const entries = [];
  for (const record of records ?? []) {
    if (record.from !== pocketPublicKey) continue;
    if (record.transaction_successful === false) continue;
    let asset = null, amount = null;
    if (record.type === "payment") {
      asset = registryAsset(record.asset_type, record.asset_code, record.asset_issuer);
      amount = record.amount;
    } else if (record.type === "path_payment_strict_send" || record.type === "path_payment_strict_receive") {
      asset = registryAsset(record.source_asset_type, record.source_asset_code, record.source_asset_issuer);
      amount = record.source_amount;
    } else continue;
    if (!asset || amount === undefined || amount === null) continue;
    entries.push({
      id: record.id ?? null,
      operationType: record.type,
      asset,
      amountStroops: parseAmount(amount).toString(),
      at: record.created_at,
      destination: record.to,
      txHash: record.transaction_hash,
      source: "onchain",
    });
  }
  return entries;
}

/**
 * Reconcile today's spends from on-chain history: outgoing payments
 * and path payments (strict-send and strict-receive, counted by the
 * source asset/amount that actually left the pocket),
 * from the pocket, read from Horizon (fixed official testnet URL).
 * Only registry assets count; a look-alike USDC from another issuer is
 * ignored, exactly like it is ignored everywhere else. Returns history
 * entries { asset, amountStroops, at, destination, txHash, source }.
 *
 * This is what stops a guard restart (or a deleted state file) from
 * resetting the daily limit: the ledger remembers.
 */
export async function fetchPocketPayments(pocketPublicKey, { since } = {}) {
  const startOfDay = since ?? (() => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; })();
  const entries = [];
  let url = `${HORIZON_TESTNET}/accounts/${pocketPublicKey}/payments?limit=200&order=desc`;
  for (let page = 0; page < 10 && url; page++) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Horizon payments lookup failed: HTTP ${res.status}`);
    const body = await res.json();
    const records = body?._embedded?.records ?? [];
    let reachedBefore = false;
    const todays = records.filter((record) => {
      if (new Date(record.created_at) < startOfDay) { reachedBefore = true; return false; }
      return true;
    });
    entries.push(...parseHorizonPaymentRecords(todays, pocketPublicKey));
    if (reachedBefore || records.length === 0) break;
    url = body?._links?.next?.href ?? null;
    // Never follow a pagination link off the official Horizon host.
    if (url && !url.startsWith(`${HORIZON_TESTNET}/`)) break;
  }
  return entries;
}

/**
 * Submit a signed transaction. Returns { ok, hash, error } instead of
 * throwing, so denied attempts can be recorded as proof too.
 */
export async function submit(tx) {
  const hash = Buffer.from(tx.hash()).toString("hex");
  let sent;
  try {
    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetch(RPC_TESTNET, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "sendTransaction",
          params: { transaction: tx.toXDR() },
        }),
        });
        break;
      } catch (err) {
        if (attempt >= 2) throw err;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    const body = await res.json();
    if (body.error) throw new Error(body.error.message ?? "RPC error");
    sent = body.result;
  } catch (err) {
    // Network-level failure: the transaction may still have landed.
    const found = await lookupTx(hash);
    if (found) return found;
    return { ok: false, hash, error: `network error submitting transaction: ${err?.message ?? err}` };
  }
  if (sent.status === "ERROR") {
    let code = "rejected by network";
    try {
      const result = xdr.TransactionResult.fromXDR(sent.errorResultXdr, "base64");
      code = result.result?.type ?? code;
    } catch { /* keep generic code */ }
    return { ok: false, hash, error: code };
  }
  // PENDING / DUPLICATE: poll until the ledger closes with it.
  const sentHash = sent.hash ?? hash;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const found = await lookupTx(sentHash);
    if (found) return found;
  }
  return { ok: false, hash, error: "timed out waiting for ledger confirmation" };
}

/** Look a transaction up on Horizon; null while not yet visible. */
async function lookupTx(hash) {
  try {
    const res = await fetch(`${HORIZON_TESTNET}/transactions/${hash}`);
    if (!res.ok) return null;
    const found = await res.json();
    return found.successful
      ? { ok: true, hash, ledger: found.ledger }
      : { ok: false, hash, error: "transaction failed on-chain" };
  } catch {
    return null;
  }
}

/** Load an account (sequence + signers + balances) from Horizon. */
export async function loadAccount(publicKey) {
  const res = await fetch(`${HORIZON_TESTNET}/accounts/${publicKey}`);
  if (!res.ok) throw new Error(`Account not found on testnet: ${publicKey}`);
  const data = await res.json();
  // TransactionBuilder needs an Account-like object with sequenceNumber().
  const account = new Account(publicKey, data.sequence);
  account.signers = data.signers;
  account.thresholds = data.thresholds;
  account.balances = data.balances;
  return account;
}

export { Keypair };
