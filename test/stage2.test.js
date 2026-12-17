import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { GuardService, validatePaymentInput, parsePolicy } from "../src/guard-service.js";
import { evaluate, parseAmount, spentOnDay } from "../src/policy.js";
import { ASSETS } from "../src/assets.js";
import { createRemoteMcpServer, tokenMatches } from "../src/mcp-remote.js";

const recipient = Keypair.random().publicKey();
const stranger = Keypair.random().publicKey();

function multiAssetPolicy(overrides = {}) {
  return {
    assets: {
      XLM: { perTxLimit: parseAmount("10"), dailyLimit: parseAmount("25"), approvalAbove: parseAmount("8") },
      USDC: { perTxLimit: parseAmount("20"), dailyLimit: parseAmount("50"), approvalAbove: parseAmount("15") },
    },
    allowlist: [recipient],
    killSwitch: false,
    ...overrides,
  };
}

async function makeGuard(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "orbitguard-test2-"));
  return new GuardService({
    keys: {
      owner: Keypair.random().secret(),
      agent: Keypair.random().secret(),
      guard: Keypair.random().secret(),
    },
    policy: overrides.policy ?? multiAssetPolicy(),
    statePath: join(dir, "state.json"),
    ownerToken: overrides.ownerToken ?? null,
    nowFn: overrides.nowFn,
    historyProvider: overrides.historyProvider ?? null,
    approvalTtlMs: overrides.approvalTtlMs,
  });
}

const now = new Date("2026-12-18T10:00:00Z");
const req = (amount, asset, destination = recipient) => ({
  destination, asset, amountStroops: parseAmount(amount), at: now,
});

test("per-asset limits: USDC has its own budget, XLM spend does not consume it", () => {
  const history = [{ asset: "XLM", amountStroops: parseAmount("25"), at: now.toISOString() }];
  assert.equal(spentOnDay(history, now, "USDC"), 0n);
  assert.equal(evaluate(multiAssetPolicy(), req("20", "USDC"), history).decision, "needs_approval");
  assert.equal(evaluate(multiAssetPolicy(), req("10", "USDC"), history).decision, "allow");
  assert.equal(evaluate(multiAssetPolicy(), req("1", "XLM"), history).decision, "deny", "XLM daily budget exhausted");
  assert.equal(evaluate(multiAssetPolicy(), req("21", "USDC")).decision, "deny", "USDC per-tx limit is 20");
});

test("asset without configured limits is denied, unknown asset is rejected", async () => {
  const xlmOnly = multiAssetPolicy();
  delete xlmOnly.assets.USDC;
  assert.equal(evaluate(xlmOnly, req("1", "USDC")).decision, "deny");
  assert.throws(() => validatePaymentInput({ destination: recipient, amount: "1", asset: "EURC" }), /Unsupported asset/);
  assert.throws(() => validatePaymentInput({ destination: recipient, amount: "1", asset: "usdc" }), /Unsupported asset/);
});

test("look-alike USDC issuer substitution is rejected", () => {
  const fakeIssuer = Keypair.random().publicKey();
  assert.throws(
    () => validatePaymentInput({ destination: recipient, amount: "1", asset: "USDC", issuer: fakeIssuer }),
    /Issuer mismatch/,
  );
  const ok = validatePaymentInput({ destination: recipient, amount: "1", asset: "USDC", issuer: ASSETS.USDC.issuer });
  assert.equal(ok.asset, "USDC");
  // Registry issuer is Circle's official testnet issuer (docs-verified).
  assert.equal(ASSETS.USDC.issuer, "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
});

test("policy.json per-asset format parses; legacy format still works", () => {
  const parsed = parsePolicy({
    assets: { USDC: { perTxLimit: "20", dailyLimit: "50", approvalAbove: "15" } },
    allowlist: [recipient],
    approvalTtlHours: 12,
  });
  assert.equal(parsed.assets.USDC.perTxLimit, parseAmount("20"));
  assert.equal(parsed.approvalTtlMs, 12 * 3600000);
  const legacy = parsePolicy({ perTxLimitXlm: "10", dailyLimitXlm: "25", approvalAboveXlm: "8" });
  assert.equal(legacy.assets.XLM.dailyLimit, parseAmount("25"));
});

test("reconciliation: on-chain history counts toward the daily limit after state loss", async () => {
  // Simulate a guard that lost its state file: local history is empty,
  // but the ledger shows 24 XLM already spent today.
  const guard = await makeGuard({
    historyProvider: async () => [
      {
        asset: "XLM",
        amountStroops: parseAmount("24").toString(),
        at: new Date().toISOString(),
        destination: recipient,
        txHash: "a".repeat(64),
        source: "onchain",
      },
    ],
  });
  const result = await guard.requestPayment({ destination: recipient, amount: "5", requestId: "recon-1" });
  assert.equal(result.decision, "deny", "24 already spent on-chain + 5 exceeds daily 25");
  assert.equal(result.reconciliation.reconciled, true);
  assert.equal(result.reconciliation.added, 1);
  // Second request: dedupe means the same on-chain entry is not double-counted.
  const again = await guard.requestPayment({ destination: recipient, amount: "2", requestId: "recon-2" });
  assert.equal(again.reconciliation.added, 0);
  assert.equal(guard.publicPolicy().assets.XLM.spentToday, "24");
  assert.equal(guard.publicPolicy().assets.XLM.remainingToday, "1");
});

test("reconciliation failure is reported, never silently widens the budget", async () => {
  const guard = await makeGuard({
    historyProvider: async () => { throw new Error("horizon down"); },
  });
  guard.state.history.push({
    asset: "XLM", amountStroops: parseAmount("25").toString(),
    at: new Date().toISOString(), destination: recipient, txHash: "b".repeat(64),
  });
  const result = await guard.requestPayment({ destination: recipient, amount: "1", requestId: "recon-fail" });
  assert.equal(result.decision, "deny", "local history still enforced when Horizon is down");
  assert.equal(result.reconciliation.reconciled, false);
  assert.match(result.reconciliation.reason, /horizon down/);
});

test("pending approvals expire: approve after TTL is refused and pruned", async () => {
  let clock = new Date("2026-12-18T10:00:00Z");
  const guard = await makeGuard({
    ownerToken: "owner-secret",
    nowFn: () => clock,
    approvalTtlMs: 60 * 60 * 1000, // 1 hour
  });
  const queued = await guard.requestPayment({ destination: recipient, amount: "9", requestId: "exp-1" });
  assert.equal(queued.decision, "needs_approval");
  assert.ok(queued.expiresAt);
  clock = new Date(clock.getTime() + 61 * 60 * 1000); // past expiry
  assert.equal(guard.listPendingApprovals().length, 0, "expired pending pruned from list");
  await assert.rejects(
    () => guard.approvePending({ pendingId: queued.pendingId, ownerToken: "owner-secret" }),
    /not found|expired/,
  );
});

test("pending approval inside TTL is still listed with expiry", async () => {
  const guard = await makeGuard({ ownerToken: "owner-secret", approvalTtlMs: 24 * 3600000 });
  const queued = await guard.requestPayment({ destination: recipient, amount: "16", asset: "USDC", requestId: "exp-2" });
  assert.equal(queued.decision, "needs_approval", "16 USDC is above the 15 USDC approval threshold");
  const pending = guard.listPendingApprovals();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].asset, "USDC");
  assert.ok(new Date(pending[0].expiresAt) > new Date(pending[0].createdAt));
});

test("USDC stranger and over-limit checks deny; decision log records them", async () => {
  const guard = await makeGuard();
  assert.equal(guard.checkPayment({ destination: stranger, amount: "1", asset: "USDC" }).decision, "deny");
  assert.equal(guard.checkPayment({ destination: recipient, amount: "100", asset: "USDC" }).decision, "deny");
  const denied = await guard.requestPayment({ destination: recipient, amount: "100", asset: "USDC", requestId: "log-1" });
  assert.equal(denied.decision, "deny");
  const decisions = guard.listDecisions();
  assert.equal(decisions[0].decision, "deny");
  assert.equal(decisions[0].asset, "USDC");
  assert.ok(!/S[A-Z2-7]{55}/.test(JSON.stringify(decisions)), "no secrets in decision log");
});

test("remote MCP refuses to start without a token; token compare is exact", async () => {
  const guard = await makeGuard();
  assert.throws(() => createRemoteMcpServer(guard, { remoteToken: null }), /required/);
  assert.throws(() => createRemoteMcpServer(guard, {}), /required/);
  assert.equal(tokenMatches("abc", "abc"), true);
  assert.equal(tokenMatches("abc", "abd"), false);
  assert.equal(tokenMatches("", "abc"), false);
  assert.equal(tokenMatches("abc", ""), false);
});

test("remote MCP HTTP: 401 without token, tools work with token, owner tools absent", async () => {
  const guard = await makeGuard();
  const server = createRemoteMcpServer(guard, { remoteToken: "remote-secret" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const { Client } = await import("@modelcontextprotocol/client");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");

    // No token: transport must fail to connect / call.
    const anon = new Client({ name: "anon", version: "0.0.1" });
    await assert.rejects(
      () => anon.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`))),
    );

    const client = new Client({ name: "remote-test", version: "0.0.1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: "Bearer remote-secret" } },
      }),
    );
    const tools = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(tools.includes("request_payment"));
    assert.ok(!tools.includes("approve_pending"), "owner tools absent on remote by default");
    const checked = JSON.parse(
      (await client.callTool({
        name: "check_payment",
        arguments: { destination: recipient, amount: "100", asset: "USDC" },
      })).content[0].text,
    );
    assert.equal(checked.decision, "deny");
    await client.close();
  } finally {
    server.close();
  }
});
