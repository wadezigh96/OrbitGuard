import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { GuardService, validatePaymentInput } from "../src/guard-service.js";
import { xlmToStroops } from "../src/policy.js";

const recipient = Keypair.random().publicKey();
const stranger = Keypair.random().publicKey();

async function makeGuard(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "orbitguard-test-"));
  return new GuardService({
    keys: {
      owner: Keypair.random().secret(),
      agent: Keypair.random().secret(),
      guard: Keypair.random().secret(),
    },
    policy: {
      perTxLimitStroops: xlmToStroops("10"),
      dailyLimitStroops: xlmToStroops("25"),
      approvalAboveStroops: xlmToStroops("8"),
      allowlist: [recipient],
      killSwitch: false,
      ...overrides.policy,
    },
    statePath: join(dir, "state.json"),
    ownerToken: overrides.ownerToken ?? null,
  });
}

test("input validation rejects malformed destinations and amounts", () => {
  for (const bad of [
    { destination: "not-a-key", amountXlm: "1" },
    { destination: recipient, amountXlm: "-5" },
    { destination: recipient, amountXlm: "0" },
    { destination: recipient, amountXlm: "1.00000001" }, // 8 decimals
    { destination: recipient, amountXlm: "1e3" },
    { destination: recipient, amountXlm: "abc" },
    { destination: recipient, amountXlm: "1", memo: "x".repeat(29) },
  ]) {
    assert.throws(() => validatePaymentInput(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(validatePaymentInput({ destination: recipient, amountXlm: "0.25" }).amountStroops, 2_500_000n);
});

test("check_payment denies over-limit, stranger, and kill-switch payments", async () => {
  const guard = await makeGuard();
  assert.equal(guard.checkPayment({ destination: recipient, amountXlm: "50" }).decision, "deny");
  assert.equal(guard.checkPayment({ destination: stranger, amountXlm: "1" }).decision, "deny");
  assert.equal(
    guard.checkPayment({ destination: stranger, amountXlm: "1", memo: "allowlist" }).decision,
    "deny",
    "memo must not bypass the allowlist",
  );
  const killed = await makeGuard({ policy: { killSwitch: true } });
  assert.equal(killed.checkPayment({ destination: recipient, amountXlm: "0.1" }).decision, "deny");
});

test("request_payment idempotency: replay never re-processes, changed params denied", async () => {
  const guard = await makeGuard();
  const first = await guard.requestPayment({ destination: recipient, amountXlm: "50", requestId: "r1" });
  assert.equal(first.decision, "deny");
  const replay = await guard.requestPayment({ destination: recipient, amountXlm: "50", requestId: "r1" });
  assert.equal(replay.replayed, true);
  const changed = await guard.requestPayment({ destination: recipient, amountXlm: "5", requestId: "r1" });
  assert.equal(changed.decision, "deny");
  assert.match(changed.reasons[0], /already used/);
});

test("approval-needed payments queue as pending and cannot self-approve", async () => {
  const guard = await makeGuard(); // no owner token configured
  const result = await guard.requestPayment({ destination: recipient, amountXlm: "9", requestId: "r2" });
  assert.equal(result.decision, "needs_approval");
  assert.equal(guard.listPendingApprovals().length, 1);
  await assert.rejects(
    () => guard.approvePending({ pendingId: result.pendingId, ownerToken: "guess" }),
    /disabled/,
  );
  await assert.rejects(() => guard.setKillSwitch({ on: false, ownerToken: "guess" }), /disabled/);
});

test("owner token gate rejects wrong tokens", async () => {
  const guard = await makeGuard({ ownerToken: "correct-horse" });
  await assert.rejects(() => guard.setKillSwitch({ on: true, ownerToken: "wrong" }), /Invalid owner token/);
  await assert.rejects(() => guard.setKillSwitch({ on: true, ownerToken: "" }), /Invalid owner token/);
  const ok = await guard.setKillSwitch({ on: true, ownerToken: "correct-horse" });
  assert.equal(ok.killSwitch, true);
  // Kill switch immediately stops co-signing decisions.
  assert.equal(guard.checkPayment({ destination: recipient, amountXlm: "0.1" }).decision, "deny");
});

test("parallel requests are serialized: daily limit cannot be raced", async () => {
  const guard = await makeGuard();
  // Ten parallel over-approval requests: each queues pending, none pays.
  // The lock guarantees state writes do not interleave or lose entries.
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      guard.requestPayment({ destination: recipient, amountXlm: "9", requestId: `race-${i}` }),
    ),
  );
  assert.ok(results.every((r) => r.decision === "needs_approval"));
  assert.equal(guard.listPendingApprovals().length, 10);
  const ids = new Set(results.map((r) => r.pendingId));
  assert.equal(ids.size, 10);
});

test("public outputs never contain secret keys", async () => {
  const guard = await makeGuard();
  const outputs = JSON.stringify([
    guard.publicPolicy(),
    guard.checkPayment({ destination: recipient, amountXlm: "5" }),
    guard.listPendingApprovals(),
  ]);
  assert.ok(!/S[A-Z2-7]{55}/.test(outputs), "no Stellar secret key pattern in outputs");
});
