import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Keypair } from "@stellar/stellar-sdk";
import { GuardService } from "../src/guard-service.js";
import { evaluate, parseAmount, formatAmount } from "../src/policy.js";
import { ASSETS } from "../src/assets.js";
import { parseHorizonPaymentRecords } from "../src/stellar.js";
import { createRemoteMcpServer } from "../src/mcp-remote.js";

const recipient = Keypair.random().publicKey();
const pocket = Keypair.random().publicKey();
const execFileAsync = promisify(execFile);

async function makeGuard() {
  const dir = await mkdtemp(join(tmpdir(), "orbitguard-test3-"));
  return new GuardService({
    keys: { owner: Keypair.random().secret(), agent: Keypair.random().secret(), guard: Keypair.random().secret() },
    policy: {
      assets: {
        XLM: { perTxLimit: parseAmount("10"), dailyLimit: parseAmount("25"), approvalAbove: parseAmount("8") },
        USDC: { perTxLimit: parseAmount("20"), dailyLimit: parseAmount("50"), approvalAbove: parseAmount("15") },
      },
      allowlist: [recipient], killSwitch: false,
    },
    statePath: join(dir, "state.json"),
  });
}

async function withServer(options, fn) {
  const guard = await makeGuard();
  const auditLog = [];
  const server = createRemoteMcpServer(guard, { remoteToken: "correct-horse-token", auditLog, ...options });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try { await fn(`http://127.0.0.1:${server.address().port}/mcp`, auditLog); }
  finally { server.close(); }
}
const post = (url, token, body = "{}") => fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream",
             ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body,
});
const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "stage3", version: "0" } } });

test("remote hardening: token brute force is rate-limited, correct token still works", async () => {
  await withServer({ limits: { maxAuthFailures: 3, maxRequests: 50 } }, async (url, auditLog) => {
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await post(url, `wrong-${i}`, initialize)).status);
    assert.deepEqual(statuses.slice(0, 3), [401, 401, 401]);
    assert.ok(statuses.slice(3).includes(429), `brute force throttled, got ${statuses}`);
    const ok = await post(url, "correct-horse-token", initialize);
    assert.equal(ok.status, 200, "correct token still works after attack");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.equal(ok.headers.get("x-frame-options"), "DENY");
    assert.ok(!JSON.stringify(auditLog).includes("correct-horse-token"), "audit log never contains the token");
    assert.ok(!JSON.stringify(auditLog).includes("wrong-0"), "audit log never contains guessed tokens");
    assert.ok(auditLog.some((e) => e.event === "auth_rejected"));
  });
});

test("remote hardening: request flood gets 429 with Retry-After", async () => {
  await withServer({ limits: { maxRequests: 3, maxAuthFailures: 50 } }, async (url) => {
    const statuses = [];
    for (let i = 0; i < 5; i++) {
      const res = await post(url, "correct-horse-token", initialize);
      statuses.push(res.status);
      if (res.status === 429) assert.ok(Number(res.headers.get("retry-after")) >= 1);
    }
    assert.ok(statuses.includes(429), `flood throttled, got ${statuses}`);
  });
});

test("remote hardening: oversized body is 413, wrong method 405, unknown path 404", async () => {
  await withServer({ limits: { maxBodyBytes: 1024 } }, async (url) => {
    assert.equal((await post(url, "correct-horse-token", "x".repeat(5000))).status, 413);
    const get = await fetch(url, { headers: { authorization: "Bearer correct-horse-token" } });
    assert.equal(get.status, 405);
    assert.equal(get.headers.get("allow"), "POST");
    assert.equal((await fetch(url.replace("/mcp", "/admin"))).status, 404);
  });
});

test("remote hardening: slow body times out instead of hanging", async () => {
  await withServer({ limits: { timeoutMs: 150 } }, async (url) => {
    const { request } = await import("node:http");
    const status = await new Promise((resolve) => {
      const req = request(url, { method: "POST", headers: {
        "content-type": "application/json", authorization: "Bearer correct-horse-token",
        "content-length": "100",
      } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
      req.on("error", () => resolve(0));
      req.write("{"); // then stall: never send the rest promptly
      setTimeout(() => { try { req.destroy(); } catch {} }, 2000);
    });
    assert.ok([408, 0].includes(status), `stalled request cut off, got ${status}`);
  });
});

test("reconciliation: path payments count by source asset/amount, fakes ignored", () => {
  const at = "2026-12-19T10:00:00Z";
  const records = [
    { id: "1", type: "payment", from: pocket, to: recipient, asset_type: "native",
      amount: "5.0000000", created_at: at, transaction_hash: "a".repeat(64), transaction_successful: true },
    // strict-send: 7 XLM left, recipient got USDC -> budget counts 7 XLM
    { id: "2", type: "path_payment_strict_send", from: pocket, to: recipient,
      source_asset_type: "native", source_amount: "7.0000000",
      asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ASSETS.USDC.issuer,
      amount: "6.9000000", created_at: at, transaction_hash: "b".repeat(64), transaction_successful: true },
    // strict-receive: 11 USDC left to buy exactly 10 XLM -> counts 11 USDC, not 10 XLM
    { id: "3", type: "path_payment_strict_receive", from: pocket, to: recipient,
      source_asset_type: "credit_alphanum4", source_asset_code: "USDC",
      source_asset_issuer: ASSETS.USDC.issuer, source_amount: "11.0000000",
      asset_type: "native", amount: "10.0000000", created_at: at,
      transaction_hash: "c".repeat(64), transaction_successful: true },
    // look-alike USDC source: ignored
    { id: "4", type: "path_payment_strict_send", from: pocket, to: recipient,
      source_asset_type: "credit_alphanum4", source_asset_code: "USDC",
      source_asset_issuer: Keypair.random().publicKey(), source_amount: "99.0000000",
      asset_type: "native", amount: "99.0000000", created_at: at,
      transaction_hash: "d".repeat(64), transaction_successful: true },
    // incoming, failed, and non-payment records: ignored
    { id: "5", type: "payment", from: recipient, to: pocket, asset_type: "native",
      amount: "50.0000000", created_at: at, transaction_hash: "e".repeat(64), transaction_successful: true },
    { id: "6", type: "payment", from: pocket, to: recipient, asset_type: "native",
      amount: "50.0000000", created_at: at, transaction_hash: "f".repeat(64), transaction_successful: false },
    { id: "7", type: "manage_buy_offer", from: pocket, to: recipient,
      created_at: at, transaction_hash: "0".repeat(64), transaction_successful: true },
  ];
  const entries = parseHorizonPaymentRecords(records, pocket);
  assert.equal(entries.length, 3);
  const byAsset = {};
  for (const e of entries) byAsset[e.asset] = (byAsset[e.asset] ?? 0n) + BigInt(e.amountStroops);
  assert.equal(formatAmount(byAsset.XLM), "12", "5 payment + 7 strict-send source");
  assert.equal(formatAmount(byAsset.USDC), "11", "strict-receive source USDC");
  assert.ok(entries.every((e) => e.id && e.operationType));
});

test("reconciliation: two path payments in one transaction are not deduplicated away", async () => {
  const at = new Date().toISOString();
  const guard = await makeGuard();
  guard.historyProvider = async () => parseHorizonPaymentRecords([
    { id: "op-1", type: "path_payment_strict_send", from: pocket, to: recipient,
      source_asset_type: "native", source_amount: "12.0000000", asset_type: "native",
      amount: "12.0000000", created_at: at, transaction_hash: "a".repeat(64), transaction_successful: true },
    { id: "op-2", type: "path_payment_strict_send", from: pocket, to: recipient,
      source_asset_type: "native", source_amount: "12.0000000", asset_type: "native",
      amount: "12.0000000", created_at: at, transaction_hash: "a".repeat(64), transaction_successful: true },
  ], pocket);
  const result = await guard.requestPayment({ destination: recipient, amount: "5", requestId: "path-1" });
  assert.equal(result.reconciliation.added, 2, "both operations counted");
  assert.equal(result.decision, "deny", "24 already spent via path payments + 5 exceeds daily 25");
});

test("fuzz: amount parser round-trips and rejects malformed input deterministically", () => {
  let seed = 0x2f6e2b1;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 2000; i++) {
    const whole = Math.floor(rand() * 100000);
    const frac = Math.floor(rand() * 10000000);
    const text = frac ? `${whole}.${String(frac).padStart(7, "0").replace(/0+$/, "")}` : `${whole}`;
    assert.equal(formatAmount(parseAmount(text)), text === "0." ? "0" : text.replace(/\.$/, ""));
    assert.equal(parseAmount(formatAmount(parseAmount(text))), parseAmount(text));
  }
  for (const bad of ["", "-1", "+1", "1e3", "1.00000001", ".5", "5.", "  ", "1,5", "NaN", "Infinity", "0x10", "1_000"]) {
    assert.throws(() => parseAmount(bad), /Invalid amount/, `rejects ${JSON.stringify(bad)}`);
  }
});

test("fuzz: policy boundaries are exact at per-tx, approval and daily limits", () => {
  const policy = { assets: { XLM: { perTxLimit: parseAmount("10"), dailyLimit: parseAmount("25"),
    approvalAbove: parseAmount("8") } }, allowlist: [recipient], killSwitch: false };
  const at = new Date("2026-12-19T10:00:00Z");
  const decide = (amount, spent = "0") => evaluate(policy,
    { destination: recipient, asset: "XLM", amountStroops: parseAmount(amount), at },
    spent === "0" ? [] : [{ asset: "XLM", amountStroops: parseAmount(spent), at: at.toISOString() }]).decision;
  assert.equal(decide("8"), "allow", "at approval threshold: allow");
  assert.equal(decide("8.0000001"), "needs_approval", "one stroop above: approval");
  assert.equal(decide("10"), "needs_approval", "at per-tx limit: approval, not deny");
  assert.equal(decide("10.0000001"), "deny", "one stroop above per-tx: deny");
  assert.equal(decide("5", "20"), "allow", "spent + amount exactly at daily limit: allow");
  assert.equal(decide("5.0000001", "20"), "deny", "one stroop over daily limit: deny");
  let seed = 123456789;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 2000; i++) {
    const amount = (rand() * 30).toFixed(7);
    const spent = (rand() * 30).toFixed(7);
    const d = decide(amount, spent);
    const a = parseAmount(amount), s = parseAmount(spent);
    if (a > parseAmount("10") || s + a > parseAmount("25")) assert.equal(d, "deny");
    else if (a > parseAmount("8")) assert.equal(d, "needs_approval");
    else assert.equal(d, "allow");
  }
});

test("python example: dry-run prints payloads without network or token", async () => {
  const { stdout } = await execFileAsync("python3",
    ["examples/python_agent.py", "--dry-run", "--destination", recipient],
    { cwd: new URL("..", import.meta.url).pathname });
  const lines = stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].method, "initialize");
  assert.equal(lines[1].params.name, "check_payment");
  assert.ok(!stdout.includes("Bearer"), "no token in dry-run output");
});
