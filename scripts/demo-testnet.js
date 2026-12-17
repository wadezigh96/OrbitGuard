// OrbitGuard testnet demo — runs the whole story end to end on the
// Stellar testnet with throwaway keys and fake XLM:
//
//   1. Create owner / agent / guard / recipient accounts (Friendbot).
//   2. Turn the owner account into a guarded pocket (native multisig).
//   3. Agent pays 5 XLM to an allowlisted recipient   -> guard co-signs, succeeds.
//   4. Agent tries to pay 50 XLM (over the limit)     -> guard refuses;
//      agent-only signature is rejected by the network itself.
//   5. Agent tries to pay a stranger (not allowlisted)-> guard refuses.
//   6. Payment of 9 XLM needs owner approval          -> owner signs, succeeds.
//   7. Kill switch on                                 -> guard refuses everything.
//
// Public proof (public keys, decisions, tx hashes) is written to
// proof.json. Secret keys stay in .keys/ (gitignored) and are never printed.

import { mkdir, writeFile, rm } from "node:fs/promises";
import { evaluate, xlmToStroops, parseAmount } from "../src/policy.js";
import {
  Keypair, friendbotFund, setupPocket, buildPayment, buildTrustline,
  buildBuyAsset, submit, fetchPocketPayments,
  EXPLORER_TX, EXPLORER_ACCOUNT, WEIGHTS, THRESHOLDS,
} from "../src/stellar.js";
import { GuardService } from "../src/guard-service.js";
import { ASSETS } from "../src/assets.js";

const owner = Keypair.random();
const agent = Keypair.random();
const guard = Keypair.random();
const recipient = Keypair.random();
const stranger = Keypair.random();

const policy = {
  assets: {
    XLM: { perTxLimit: parseAmount("10"), dailyLimit: parseAmount("25"), approvalAbove: parseAmount("8") },
    USDC: { perTxLimit: parseAmount("20"), dailyLimit: parseAmount("50"), approvalAbove: parseAmount("15") },
  },
  allowlist: [recipient.publicKey()],
  killSwitch: false,
};

const history = [];
const steps = [];
const log = (line) => console.log(line);

async function attempt({ label, amountXlm, destination, signers, note }) {
  const decision = evaluate(
    policy,
    { destination, amountStroops: xlmToStroops(amountXlm), at: new Date() },
    history,
  );
  log(`\n${label}`);
  log(`  policy decision: ${decision.decision} — ${decision.reasons.join(" ")}`);
  if (note) log(`  ${note}`);

  const tx = await buildPayment({
    pocketPublicKey: owner.publicKey(),
    destination,
    amountXlm,
  });
  for (const signer of signers(decision)) tx.sign(signer);
  const result = await submit(tx);
  log(
    result.ok
      ? `  on-chain: SUCCESS  ${EXPLORER_TX}${result.hash}`
      : `  on-chain: REJECTED ${JSON.stringify(result.error)} (attempted tx ${result.hash})`,
  );
  if (result.ok) {
    history.push({ amountStroops: xlmToStroops(amountXlm), at: new Date().toISOString() });
  }
  steps.push({
    label,
    amountXlm,
    destination,
    decision: decision.decision,
    reasons: decision.reasons,
    onChain: result.ok ? "success" : "rejected",
    txHash: result.hash,
    explorer: result.ok ? `${EXPLORER_TX}${result.hash}` : null,
    error: result.ok ? null : result.error,
  });
  return result;
}

log("OrbitGuard testnet demo");
log("Funding pocket, recipient and stranger accounts via Friendbot...");
await friendbotFund(owner.publicKey());
await friendbotFund(recipient.publicKey());
await friendbotFund(stranger.publicKey());

log(`Pocket account: ${owner.publicKey()}`);
log(`  ${EXPLORER_ACCOUNT}${owner.publicKey()}`);
log(`Installing multisig guard (owner weight ${WEIGHTS.owner}, agent ${WEIGHTS.agent}, guard ${WEIGHTS.guard}; thresholds low/med/high ${THRESHOLDS.low}/${THRESHOLDS.med}/${THRESHOLDS.high})...`);
const setup = await setupPocket({ owner, agent, guard });
log(`  setup tx: ${EXPLORER_TX}${setup.hash}`);
steps.push({ label: "Install multisig guard on pocket account", onChain: "success", txHash: setup.hash, explorer: `${EXPLORER_TX}${setup.hash}` });

// Guard co-signs only on "allow"; on anything else the agent is left
// with a weight-1 signature that cannot reach the medium threshold of 2.
const agentPlusGuardIfAllowed = (decision) =>
  decision.decision === "allow" ? [agent, guard] : [agent];

await attempt({
  label: "1) Agent pays 5 XLM to allowlisted recipient",
  amountXlm: "5",
  destination: recipient.publicKey(),
  signers: agentPlusGuardIfAllowed,
});

await attempt({
  label: "2) Agent tries to pay 50 XLM (per-transaction limit is 10)",
  amountXlm: "50",
  destination: recipient.publicKey(),
  signers: agentPlusGuardIfAllowed,
  note: "Guard refuses to co-sign; submitting with the agent key alone to prove the network rejects it.",
});

await attempt({
  label: "3) Agent tries to pay 1 XLM to a stranger (not on allowlist)",
  amountXlm: "1",
  destination: stranger.publicKey(),
  signers: agentPlusGuardIfAllowed,
  note: "Guard refuses to co-sign; agent-only signature again.",
});

await attempt({
  label: "4) Payment of 9 XLM (above the 8 XLM approval threshold)",
  amountXlm: "9",
  destination: recipient.publicKey(),
  signers: (decision) => (decision.decision === "needs_approval" ? [owner] : [agent]),
  note: "Owner approves and signs with the owner key.",
});

policy.killSwitch = true;
await attempt({
  label: "5) Kill switch ON, agent tries a small 0.5 XLM payment",
  amountXlm: "0.5",
  destination: recipient.publicKey(),
  signers: agentPlusGuardIfAllowed,
  note: "Guard refuses everything while the kill switch is on.",
});

// ---- Stage 2: USDC, reconciliation, approval expiry -----------------
policy.killSwitch = false;
log("\n--- Stage 2: USDC (Circle testnet issuer), reconciliation, expiry ---");
log(`USDC issuer (official, docs-verified): ${ASSETS.USDC.issuer}`);

async function signedStep(label, build, signers) {
  const tx = await build();
  for (const signer of signers) tx.sign(signer);
  const result = await submit(tx);
  log(result.ok
    ? `  ${label}: SUCCESS ${EXPLORER_TX}${result.hash}`
    : `  ${label}: REJECTED ${JSON.stringify(result.error)}`);
  steps.push({
    label, onChain: result.ok ? "success" : "rejected",
    txHash: result.hash, explorer: result.ok ? `${EXPLORER_TX}${result.hash}` : null,
    error: result.ok ? null : result.error,
  });
  return result;
}

await signedStep("6) Pocket adds USDC trustline (owner signs)",
  () => buildTrustline({ accountPublicKey: owner.publicKey(), asset: "USDC" }), [owner]);
await signedStep("7) Recipient adds USDC trustline",
  () => buildTrustline({ accountPublicKey: recipient.publicKey(), asset: "USDC" }), [recipient]);
await signedStep("8) Owner buys 30 testnet USDC with XLM on the testnet DEX (path payment)",
  () => buildBuyAsset({ pocketPublicKey: owner.publicKey(), destAsset: "USDC", destAmount: "30", sendMaxXlm: "30" }),
  [owner]);

// From here the real GuardService decides, exactly like MCP calls do.
await mkdir(new URL("../.keys", import.meta.url), { recursive: true });
const statePath = new URL("../.keys/state.json", import.meta.url).pathname;
await rm(statePath, { force: true });
const keys = { owner: owner.secret(), agent: agent.secret(), guard: guard.secret() };
const service = new GuardService({
  keys, policy, statePath, ownerToken: "demo-owner-token",
  historyProvider: () => fetchPocketPayments(owner.publicKey()),
});

async function serviceStep(label, input) {
  const result = await service.requestPayment(input);
  log(`\n${label}`);
  log(`  decision: ${result.decision} — ${result.reasons.join(" ")}`);
  if (result.txHash) log(`  on-chain: SUCCESS ${result.explorer}`);
  steps.push({
    label, asset: result.asset, amount: result.amount, destination: result.destination,
    decision: result.decision, reasons: result.reasons,
    onChain: result.txHash ? "success" : "not sent",
    txHash: result.txHash ?? null, explorer: result.explorer ?? null,
    error: result.error ?? null,
  });
  return result;
}

await serviceStep("9) Agent pays 5 USDC to allowlisted recipient (guard co-signs)",
  { destination: recipient.publicKey(), amount: "5", asset: "USDC", requestId: "demo-usdc-allow" });
await serviceStep("10) Agent tries 100 USDC (per-transaction limit is 20 USDC)",
  { destination: recipient.publicKey(), amount: "100", asset: "USDC", requestId: "demo-usdc-deny" });
// Prove the network itself rejects the agent alone for USDC too.
await signedStep("11) Agent-only 100 USDC signature submitted anyway (network must reject)",
  () => buildPayment({ pocketPublicKey: owner.publicKey(), destination: recipient.publicKey(), amount: "100", asset: "USDC" }),
  [agent]);

// Reconciliation: a brand-new guard with EMPTY local state must still
// know today's spend from the ledger. Owner lowered the XLM daily
// limit to 15 for this check; 14 XLM already left the pocket today
// (5 + 9 in steps 1 and 4), so 5 more must be denied even though
// local state knows nothing.
const restarted = new GuardService({
  keys,
  policy: { ...policy, assets: { ...policy.assets, XLM: { ...policy.assets.XLM, dailyLimit: parseAmount("15") } } },
  statePath: new URL("../.keys/state-restarted.json", import.meta.url).pathname,
  ownerToken: "demo-owner-token",
  historyProvider: () => fetchPocketPayments(owner.publicKey()),
});
await rm(restarted.statePath, { force: true });
const recon = await restarted.requestPayment(
  { destination: recipient.publicKey(), amount: "5", asset: "XLM", requestId: "demo-recon" });
log("\n12) Guard restarted with empty local state, XLM daily limit now 15, agent asks 5 XLM");
log(`  decision: ${recon.decision} — ${recon.reasons.join(" ")}`);
log(`  reconciled from Horizon: ${recon.reconciliation.reconciled}, entries added: ${recon.reconciliation.added}`);
steps.push({
  label: "12) Restarted guard reconciles daily spend from Horizon (empty local state)",
  asset: "XLM", amount: "5", destination: recipient.publicKey(),
  decision: recon.decision, reasons: recon.reasons,
  onChain: "not sent", txHash: null, explorer: null, error: null,
  reconciliation: recon.reconciliation,
});

// Approval expiry: queue a 16 USDC payment on a 1-second TTL guard,
// wait, and show the owner can no longer approve it.
const expiring = new GuardService({
  keys, policy, statePath: new URL("../.keys/state-expiry.json", import.meta.url).pathname,
  ownerToken: "demo-owner-token", approvalTtlMs: 1000,
  historyProvider: () => fetchPocketPayments(owner.publicKey()),
});
await rm(expiring.statePath, { force: true });
const queued = await expiring.requestPayment(
  { destination: recipient.publicKey(), amount: "16", asset: "USDC", requestId: "demo-expiry" });
log(`\n13) Agent asks 16 USDC (above 15 approval threshold): ${queued.decision}, expires ${queued.expiresAt}`);
await new Promise((r) => setTimeout(r, 1200));
let expiryError = null;
try {
  await expiring.approvePending({ pendingId: queued.pendingId, ownerToken: "demo-owner-token" });
} catch (err) { expiryError = err.message; }
log(`  owner approves after expiry: REFUSED — ${expiryError}`);
steps.push({
  label: "13) Pending approval expires; late owner approval refused",
  asset: "USDC", amount: "16", destination: recipient.publicKey(),
  decision: queued.decision, reasons: queued.reasons,
  onChain: "not sent", txHash: null, explorer: null, error: expiryError,
});


const proof = {
  product: "OrbitGuard",
  network: "Stellar testnet",
  generatedAt: new Date().toISOString(),
  pocket: owner.publicKey(),
  pocketExplorer: `${EXPLORER_ACCOUNT}${owner.publicKey()}`,
  agent: agent.publicKey(),
  guard: guard.publicKey(),
  recipient: recipient.publicKey(),
  weights: WEIGHTS,
  thresholds: THRESHOLDS,
  policy: {
    assets: {
      XLM: { perTxLimit: "10", dailyLimit: "25", approvalAbove: "8" },
      USDC: { perTxLimit: "20", dailyLimit: "50", approvalAbove: "15", issuer: ASSETS.USDC.issuer },
    },
    allowlist: policy.allowlist,
  },
  steps,
};
await writeFile(new URL("../proof.json", import.meta.url), JSON.stringify(proof, null, 2) + "\n");

await mkdir(new URL("../.keys", import.meta.url), { recursive: true });
await writeFile(
  new URL("../.keys/testnet-keys.json", import.meta.url),
  JSON.stringify(
    {
      warning: "Throwaway Stellar TESTNET keys for the OrbitGuard demo. Never use on mainnet.",
      owner: owner.secret(),
      agent: agent.secret(),
      guard: guard.secret(),
      recipient: recipient.secret(),
      stranger: stranger.secret(),
    },
    null,
    2,
  ) + "\n",
  { mode: 0o600 },
);

await writeFile(
  new URL("../policy.json", import.meta.url),
  JSON.stringify(
    {
      assets: {
        XLM: { perTxLimit: "10", dailyLimit: "25", approvalAbove: "8" },
        USDC: { perTxLimit: "20", dailyLimit: "50", approvalAbove: "15" },
      },
      allowlist: [recipient.publicKey()],
      killSwitch: false,
      approvalTtlHours: 24,
    },
    null,
    2,
  ) + "\n",
);

log("\nProof written to proof.json (public keys + tx hashes only). Policy written to policy.json for the MCP server.");
log("Secret testnet keys saved to .keys/testnet-keys.json (gitignored, never printed).");
