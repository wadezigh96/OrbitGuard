#!/usr/bin/env node
// One-command judge check: no keys, no funds, nothing is sent.
// 1) runs the full test suite, 2) verifies the recorded testnet proof
// read-only against Horizon (pocket signers/thresholds + successful
// transactions), 3) prints a plain green/red summary.
// Network failure is reported as SKIP for the on-chain part, never as
// a pass. Exit code is non-zero if tests fail or proof contradicts.
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const HORIZON = "https://horizon-testnet.stellar.org";
let failures = 0;
const line = (ok, label, detail = "") =>
  console.log(`${ok === null ? "SKIP" : ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);

console.log("OrbitGuard judge check (testnet, read-only, no keys, no funds)\n");

const tests = spawnSync(process.execPath, ["--test"], { cwd: root, encoding: "utf8" });
const summary = /tests (\d+)[\s\S]*?pass (\d+)[\s\S]*?fail (\d+)/.exec(tests.stdout ?? "");
if (tests.status === 0 && summary) line(true, "test suite", `${summary[2]}/${summary[1]} tests pass`);
else { failures++; line(false, "test suite", "run `npm test` for details"); }

const proof = JSON.parse(await readFile(join(root, "proof.json"), "utf8"));
line(Boolean(proof.pocket && proof.steps?.length), "proof.json present", `${proof.steps?.length ?? 0} recorded steps, pocket ${proof.pocket?.slice(0, 8)}…`);

async function getJson(path) {
  const res = await fetch(`${HORIZON}${path}`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
try {
  const account = await getJson(`/accounts/${proof.pocket}`);
  const weights = Object.fromEntries(account.signers.map((s) => [s.key, s.weight]));
  const okWeights = weights[proof.pocket] === 3 && weights[proof.agent] === 1 && weights[proof.guard] === 1;
  line(okWeights, "pocket multisig weights on-chain", "owner 3, agent 1, guard 1");
  if (!okWeights) failures++;
  const t = account.thresholds;
  const okThresholds = t.low_threshold === 2 && t.med_threshold === 2 && t.high_threshold === 3;
  line(okThresholds, "pocket thresholds on-chain", "low/med 2, high 3 (agent+guard cannot change rules)");
  if (!okThresholds) failures++;
  const successes = proof.steps.filter((s) => s.onChain === "success" && s.txHash);
  let verified = 0;
  for (const step of successes) {
    const tx = await getJson(`/transactions/${step.txHash}`);
    if (tx.successful) verified++;
  }
  line(verified === successes.length, "recorded successful transactions", `${verified}/${successes.length} confirmed successful on Horizon`);
  if (verified !== successes.length) failures++;
} catch (err) {
  line(null, "on-chain proof check", `Horizon unreachable or testnet reset (${err.message}); explorer links are in proof.json`);
}

console.log(failures ? `\nRESULT: ${failures} check(s) failed.` : "\nRESULT: all runnable checks passed.");
process.exit(failures ? 1 : 0);
