import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, xlmToStroops, stroopsToXlm, spentOnDay } from "../src/policy.js";

const ALLOWED = "GALLOWEDDESTINATIONAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const STRANGER = "GSTRANGERDESTINATIONAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function policy(overrides = {}) {
  return {
    perTxLimitStroops: xlmToStroops("10"),
    dailyLimitStroops: xlmToStroops("25"),
    approvalAboveStroops: xlmToStroops("8"),
    allowlist: [ALLOWED],
    killSwitch: false,
    ...overrides,
  };
}

const now = new Date("2026-12-18T10:00:00Z");
const req = (amount, destination = ALLOWED, at = now) => ({
  destination,
  amountStroops: xlmToStroops(amount),
  at,
});

test("xlm/stroop conversion round-trips", () => {
  assert.equal(xlmToStroops("1"), 10_000_000n);
  assert.equal(xlmToStroops("0.25"), 2_500_000n);
  assert.equal(xlmToStroops("10.0000001"), 100_000_001n);
  assert.equal(stroopsToXlm(2_500_000n), "0.25");
  assert.equal(stroopsToXlm(100_000_000n), "10");
  assert.throws(() => xlmToStroops("1.00000001"));
  assert.throws(() => xlmToStroops("-5"));
});

test("small payment to allowlisted destination is allowed", () => {
  assert.equal(evaluate(policy(), req("5")).decision, "allow");
});

test("payment above approval threshold needs owner approval", () => {
  const result = evaluate(policy(), req("9"));
  assert.equal(result.decision, "needs_approval");
  assert.match(result.reasons[0], /owner approval/i);
});

test("payment at exactly the approval threshold is allowed", () => {
  assert.equal(evaluate(policy(), req("8")).decision, "allow");
});

test("payment above per-transaction limit is denied outright", () => {
  const result = evaluate(policy(), req("50"));
  assert.equal(result.decision, "deny");
  assert.match(result.reasons[0], /per-transaction limit/);
});

test("destination outside the allowlist is denied", () => {
  const result = evaluate(policy(), req("1", STRANGER));
  assert.equal(result.decision, "deny");
  assert.match(result.reasons[0], /allowlist/);
});

test("empty allowlist means any destination", () => {
  assert.equal(evaluate(policy({ allowlist: [] }), req("1", STRANGER)).decision, "allow");
});

test("daily limit counts earlier spends on the same UTC day", () => {
  const history = [
    { amountStroops: xlmToStroops("20"), at: "2026-12-18T01:00:00Z" },
    { amountStroops: xlmToStroops("20"), at: "2026-12-17T23:00:00Z" }, // yesterday: ignored
  ];
  assert.equal(spentOnDay(history, now), xlmToStroops("20"));
  assert.equal(evaluate(policy(), req("6"), history).decision, "deny");
  assert.equal(evaluate(policy(), req("5"), history).decision, "allow");
});

test("kill switch denies everything, even tiny allowlisted payments", () => {
  const result = evaluate(policy({ killSwitch: true }), req("0.1"));
  assert.equal(result.decision, "deny");
  assert.match(result.reasons[0], /Kill switch/);
});

test("zero amount is denied", () => {
  assert.equal(evaluate(policy(), req("0")).decision, "deny");
});
