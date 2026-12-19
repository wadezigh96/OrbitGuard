// Guard service: the single enforcement point behind the MCP servers
// (stdio + remote HTTP) and the demo. Holds the agent + guard keys,
// applies the policy, and co-signs only payments that pass. Owner-only
// actions (approve, kill switch) require the owner token and are
// disabled entirely when no token is configured.
//
// Security notes:
// - Secret keys are loaded from a local file, never returned by any
//   method, never logged.
// - All payment requests are serialized through a mutex, so parallel
//   calls cannot race past the daily limit.
// - requestId idempotency: replaying the same requestId with the same
//   parameters returns the stored result instead of paying twice;
//   reusing it with different parameters is denied.
// - Only registry assets (native XLM, Circle testnet USDC) can be
//   paid. Callers name an asset code; the issuer always comes from
//   src/assets.js, so a look-alike token cannot be substituted.
// - Daily limits are reconciled from on-chain payment history
//   (Horizon) before every payment decision, so restarting the guard
//   or losing the local state file does not reset today's budget.
// - Pending approvals expire (default 24h); approving an expired
//   request is refused.
// - Memo is capped at 28 bytes and never influences decisions.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { timingSafeEqual, randomUUID } from "node:crypto";
import { StrKey } from "@stellar/stellar-sdk";
import { evaluate, parseAmount, formatAmount, spentOnDay, assetLimits } from "./policy.js";
import { ASSETS, ASSET_CODES, requireAsset } from "./assets.js";
import {
  Keypair, buildPayment, submit, loadAccount, fetchPocketPayments,
  EXPLORER_TX, EXPLORER_ACCOUNT,
} from "./stellar.js";

export const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

export function validatePaymentInput(input) {
  const { destination, memo } = input;
  if (typeof destination !== "string" || !StrKey.isValidEd25519PublicKey(destination)) {
    throw new Error("Invalid Stellar destination address.");
  }
  const asset = requireAsset(input.asset ?? "XLM").code;
  // An issuer supplied by the caller is never honoured; if it disagrees
  // with the registry it is an attempted substitution — reject loudly.
  if (input.issuer !== undefined && input.issuer !== ASSETS[asset].issuer) {
    throw new Error(`Issuer mismatch for ${asset}: only the official registry issuer is accepted.`);
  }
  const rawAmount = input.amount ?? input.amountXlm;
  if (rawAmount === undefined) throw new Error("Amount is required.");
  // parseAmount rejects negatives, exponents, and >7 decimal places.
  const amountStroops = parseAmount(rawAmount);
  if (amountStroops <= 0n) throw new Error("Amount must be greater than zero.");
  if (memo !== undefined) {
    if (typeof memo !== "string" || Buffer.byteLength(memo, "utf8") > 28) {
      throw new Error("Memo must be a string of at most 28 bytes.");
    }
  }
  return { destination, asset, amountStroops, memo };
}

/** Parse policy.json (per-asset format, with legacy XLM fallback). */
export function parsePolicy(raw) {
  const assets = {};
  if (raw.assets) {
    for (const code of ASSET_CODES) {
      const entry = raw.assets[code];
      if (!entry) continue;
      assets[code] = {
        perTxLimit: parseAmount(entry.perTxLimit),
        dailyLimit: parseAmount(entry.dailyLimit),
        approvalAbove: parseAmount(entry.approvalAbove),
      };
    }
  }
  if (!assets.XLM && raw.perTxLimitXlm !== undefined) {
    assets.XLM = {
      perTxLimit: parseAmount(raw.perTxLimitXlm),
      dailyLimit: parseAmount(raw.dailyLimitXlm),
      approvalAbove: parseAmount(raw.approvalAboveXlm),
    };
  }
  return {
    assets,
    allowlist: raw.allowlist ?? [],
    killSwitch: Boolean(raw.killSwitch),
    approvalTtlMs:
      raw.approvalTtlHours !== undefined
        ? Number(raw.approvalTtlHours) * 60 * 60 * 1000
        : DEFAULT_APPROVAL_TTL_MS,
  };
}

export class GuardService {
  constructor({ keys, policy, statePath, ownerToken, nowFn, historyProvider, approvalTtlMs }) {
    this.owner = Keypair.fromSecret(keys.owner);
    this.agent = Keypair.fromSecret(keys.agent);
    this.guard = Keypair.fromSecret(keys.guard);
    this.policy = policy; // per-asset limits (BigInt), allowlist, killSwitch
    this.statePath = statePath;
    this.ownerToken = ownerToken || null;
    this.nowFn = nowFn ?? (() => new Date());
    this.approvalTtlMs = approvalTtlMs ?? policy.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
    // historyProvider: async () => on-chain history entries. Injected
    // in tests; defaults to Horizon reconciliation in load(). Direct
    // construction without a provider means local state only.
    this.historyProvider = historyProvider ?? null;
    this.state = { history: [], pending: [], processed: {}, decisions: [] };
    this.queue = Promise.resolve();
  }

  static async load({ keysPath, policyPath, statePath, ownerToken, nowFn, historyProvider }) {
    const keys = JSON.parse(await readFile(keysPath, "utf8"));
    const policy = parsePolicy(JSON.parse(await readFile(policyPath, "utf8")));
    const service = new GuardService({ keys, policy, statePath, ownerToken, nowFn });
    try {
      const saved = JSON.parse(await readFile(statePath, "utf8"));
      service.state = { history: [], pending: [], processed: {}, decisions: [], ...saved };
    } catch { /* first run: empty state */ }
    service.historyProvider =
      historyProvider ?? (() => fetchPocketPayments(service.owner.publicKey()));
    return service;
  }

  async saveState() {
    await mkdir(new URL(".", `file://${this.statePath}`).pathname, { recursive: true }).catch(() => {});
    await writeFile(this.statePath, JSON.stringify(this.state, null, 2) + "\n", { mode: 0o600 });
  }

  /** Serialize mutating operations so limits cannot be raced. */
  withLock(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Merge on-chain payment history into local state (deduplicated by
   * tx hash + asset + amount + destination). Owner-signed spends count
   * too: the daily budget is the pocket's budget, whoever signed.
   * Network failure keeps local history — it never widens the budget
   * beyond what local state already counted, and the failure is
   * reported in the return value instead of being hidden.
   */
  async reconcileHistory() {
    if (!this.historyProvider) return { reconciled: false, added: 0, reason: "no history provider" };
    let onChain;
    try {
      onChain = await this.historyProvider();
    } catch (err) {
      return { reconciled: false, added: 0, reason: `history lookup failed: ${err?.message ?? err}` };
    }
    const key = (e) => `${e.id ?? e.txHash ?? ""}|${e.operationType ?? "payment"}|${e.asset ?? "XLM"}|${e.amountStroops}|${e.destination ?? ""}`;
    const seen = new Set(this.state.history.map(key));
    let added = 0;
    for (const entry of onChain) {
      if (seen.has(key(entry))) continue;
      seen.add(key(entry));
      this.state.history.push(entry);
      added++;
    }
    return { reconciled: true, added };
  }

  pruneExpiredPending() {
    const now = this.nowFn().getTime();
    const before = this.state.pending.length;
    this.state.pending = this.state.pending.filter(
      (p) => !p.expiresAt || new Date(p.expiresAt).getTime() > now,
    );
    return before - this.state.pending.length;
  }

  recordDecision(entry) {
    this.state.decisions.push({ at: this.nowFn().toISOString(), ...entry });
    if (this.state.decisions.length > 200) {
      this.state.decisions = this.state.decisions.slice(-200);
    }
  }

  publicPolicy() {
    const now = this.nowFn();
    const assets = {};
    for (const code of ASSET_CODES) {
      const limits = assetLimits(this.policy, code);
      if (!limits) continue;
      const spent = spentOnDay(this.state.history, now, code);
      assets[code] = {
        label: ASSETS[code].label,
        issuer: ASSETS[code].issuer,
        perTxLimit: formatAmount(limits.perTxLimit),
        dailyLimit: formatAmount(limits.dailyLimit),
        approvalAbove: formatAmount(limits.approvalAbove),
        spentToday: formatAmount(spent),
        remainingToday: formatAmount(
          BigInt(limits.dailyLimit) > spent ? BigInt(limits.dailyLimit) - spent : 0n,
        ),
      };
    }
    const xlm = assets.XLM ?? {};
    return {
      pocket: this.owner.publicKey(),
      pocketExplorer: `${EXPLORER_ACCOUNT}${this.owner.publicKey()}`,
      network: "Stellar testnet",
      assets,
      // Legacy XLM fields, kept for existing clients and the demo.
      asset: "XLM (native, testnet)",
      perTxLimitXlm: xlm.perTxLimit,
      dailyLimitXlm: xlm.dailyLimit,
      approvalAboveXlm: xlm.approvalAbove,
      spentTodayXlm: xlm.spentToday,
      allowlist: this.policy.allowlist,
      killSwitch: this.policy.killSwitch,
      approvalTtlHours: this.approvalTtlMs / 3600000,
    };
  }

  checkPayment(input) {
    const { destination, asset, amountStroops } = validatePaymentInput(input);
    const result = evaluate(
      this.policy,
      { destination, asset, amountStroops, at: this.nowFn() },
      this.state.history,
    );
    return {
      ...result,
      asset,
      amount: formatAmount(amountStroops),
      amountXlm: asset === "XLM" ? formatAmount(amountStroops) : undefined,
      destination,
    };
  }

  async requestPayment(input) {
    return this.withLock(async () => {
      const { destination, asset, amountStroops, memo } = validatePaymentInput(input);
      const requestId = input.requestId ?? randomUUID();
      if (typeof requestId !== "string" || requestId.length > 128) {
        throw new Error("requestId must be a string of at most 128 characters.");
      }
      const fingerprint = `${asset}|${destination}|${amountStroops}|${memo ?? ""}`;
      const seen = this.state.processed[requestId];
      if (seen) {
        if (seen.fingerprint !== fingerprint) {
          return { decision: "deny", reasons: ["requestId already used with different parameters."], requestId };
        }
        return { ...seen.result, requestId, replayed: true };
      }

      // Reconcile before deciding: the ledger, not local state alone,
      // is the source of truth for today's spend.
      const reconciliation = await this.reconcileHistory();
      this.pruneExpiredPending();

      const decision = evaluate(
        this.policy,
        { destination, asset, amountStroops, at: this.nowFn() },
        this.state.history,
      );
      let result;
      if (decision.decision === "deny") {
        result = { decision: "deny", reasons: decision.reasons };
      } else if (decision.decision === "needs_approval") {
        const createdAt = this.nowFn();
        const pending = {
          id: randomUUID(),
          destination,
          asset,
          amount: formatAmount(amountStroops),
          amountXlm: asset === "XLM" ? formatAmount(amountStroops) : undefined,
          memo: memo ?? null,
          reasons: decision.reasons,
          createdAt: createdAt.toISOString(),
          expiresAt: new Date(createdAt.getTime() + this.approvalTtlMs).toISOString(),
        };
        this.state.pending.push(pending);
        result = {
          decision: "needs_approval",
          reasons: decision.reasons,
          pendingId: pending.id,
          expiresAt: pending.expiresAt,
        };
      } else {
        const tx = await buildPayment({
          pocketPublicKey: this.owner.publicKey(),
          destination,
          amount: formatAmount(amountStroops),
          asset,
        });
        tx.sign(this.agent);
        tx.sign(this.guard);
        const submitted = await submit(tx);
        if (submitted.ok) {
          this.state.history.push({
            asset,
            amountStroops: amountStroops.toString(),
            at: this.nowFn().toISOString(),
            destination,
            txHash: submitted.hash,
            source: "guard",
          });
          result = {
            decision: "allow",
            reasons: decision.reasons,
            txHash: submitted.hash,
            explorer: `${EXPLORER_TX}${submitted.hash}`,
          };
        } else {
          result = { decision: "allow", reasons: decision.reasons, error: `On-chain submission failed: ${submitted.error}` };
        }
      }
      result = { ...result, asset, amount: formatAmount(amountStroops), destination, reconciliation };
      this.recordDecision({
        asset,
        amount: formatAmount(amountStroops),
        destination,
        decision: result.decision,
        reasons: result.reasons,
        txHash: result.txHash ?? null,
        explorer: result.explorer ?? null,
      });
      this.state.processed[requestId] = { fingerprint, result };
      await this.saveState();
      return { ...result, requestId };
    });
  }

  listPendingApprovals() {
    this.pruneExpiredPending();
    return this.state.pending;
  }

  listDecisions(limit = 50) {
    return this.state.decisions.slice(-limit).reverse();
  }

  async walletStatus() {
    await this.reconcileHistory().catch(() => {});
    this.pruneExpiredPending();
    const account = await loadAccount(this.owner.publicKey());
    const balances = {};
    for (const code of ASSET_CODES) {
      const entry = ASSETS[code];
      const found = account.balances.find((b) =>
        entry.native
          ? b.asset_type === "native"
          : b.asset_code === code && b.asset_issuer === entry.issuer,
      );
      balances[code] = found?.balance ?? "0";
    }
    return {
      ...this.publicPolicy(),
      balances,
      balanceXlm: balances.XLM,
      signers: account.signers.map((s) => ({ key: s.key, weight: s.weight })),
      thresholds: account.thresholds,
      pendingApprovals: this.state.pending.length,
    };
  }

  // ---- Owner-only actions. Disabled unless ORBITGUARD_OWNER_TOKEN is
  // set in the server environment; the agent calling MCP tools never
  // sees that token, so it cannot approve its own payments, lift the
  // kill switch, or raise its own limits.

  assertOwner(token) {
    if (!this.ownerToken) throw new Error("Owner actions are disabled (no owner token configured).");
    const given = Buffer.from(String(token ?? ""));
    const expected = Buffer.from(this.ownerToken);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new Error("Invalid owner token.");
    }
  }

  async approvePending({ pendingId, ownerToken }) {
    return this.withLock(async () => {
      this.assertOwner(ownerToken);
      const index = this.state.pending.findIndex((p) => p.id === pendingId);
      if (index === -1) throw new Error("Pending approval not found.");
      const pending = this.state.pending[index];
      if (pending.expiresAt && new Date(pending.expiresAt).getTime() <= this.nowFn().getTime()) {
        this.state.pending.splice(index, 1);
        await this.saveState();
        throw new Error("Pending approval has expired; ask the agent to request again.");
      }
      if (this.policy.killSwitch) throw new Error("Kill switch is on; approval refused.");
      const asset = pending.asset ?? "XLM";
      const amount = pending.amount ?? pending.amountXlm;
      const tx = await buildPayment({
        pocketPublicKey: this.owner.publicKey(),
        destination: pending.destination,
        amount,
        asset,
      });
      tx.sign(this.owner);
      const submitted = await submit(tx);
      if (!submitted.ok) throw new Error(`On-chain submission failed: ${submitted.error}`);
      this.state.pending.splice(index, 1);
      this.state.history.push({
        asset,
        amountStroops: parseAmount(amount).toString(),
        at: this.nowFn().toISOString(),
        destination: pending.destination,
        txHash: submitted.hash,
        source: "owner-approval",
      });
      this.recordDecision({
        asset,
        amount,
        destination: pending.destination,
        decision: "owner_approved",
        reasons: ["Owner approved the pending payment."],
        txHash: submitted.hash,
        explorer: `${EXPLORER_TX}${submitted.hash}`,
      });
      await this.saveState();
      return { approved: true, asset, amount, txHash: submitted.hash, explorer: `${EXPLORER_TX}${submitted.hash}` };
    });
  }

  async setKillSwitch({ on, ownerToken }) {
    return this.withLock(async () => {
      this.assertOwner(ownerToken);
      this.policy.killSwitch = Boolean(on);
      this.recordDecision({
        asset: null,
        amount: null,
        destination: null,
        decision: on ? "kill_switch_on" : "kill_switch_off",
        reasons: [`Owner turned the kill switch ${on ? "on" : "off"}.`],
        txHash: null,
        explorer: null,
      });
      await this.saveState();
      return { killSwitch: this.policy.killSwitch };
    });
  }
}
