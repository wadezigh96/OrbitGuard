# OrbitGuard — Stellar Hacks: Full Orbit submission draft

> Submitted 18 Dec 2026 as build 55234. Stage-3 strengthening
> (19 Dec 2026) is in the repo; this draft mirrors it for a later
> submission edit. Deadline: 30 Dec 2026, 03:00 WIB.
> Deadline: 30 Dec 2026, 03:00 WIB (29 Dec 2026, 20:00 UTC).

## Project name

OrbitGuard

## Tagline

A safe pocket wallet on Stellar — for your kid, your team, or your AI
agent. The owner sets the rules; Stellar multisig enforces them.

## Description

Everyone is about to give spending power to something they do not fully
control: a child with pocket money, a teammate with a shared budget, or
an AI agent paying for APIs. Today that means handing over a key that
can spend everything, or trusting app-level rules that a leaked key
simply ignores.

OrbitGuard is a pocket wallet on Stellar with rules the network itself
enforces. The pocket is a normal Stellar account with three signers:
owner (weight 3), agent/child (weight 1), and a guard co-signer
(weight 1), with payment threshold 2 and rule-change threshold 3. The
spender's key alone can never move money. The guard co-signs only when
the owner's rules pass:

- **Per-asset limits for XLM and USDC** — per-transaction cap, daily
  cap, and an approval threshold, configured separately per asset.
  USDC always means Circle's official issuer from a closed registry,
  so a look-alike token can never be substituted to bypass limits.
- **Allowlist** of recipients the spender may pay.
- **Owner approval** for bigger payments, with requests that
  **expire after 24 hours** instead of staying approvable forever.
- **Kill switch** that stops all co-signing instantly.
- **Daily budgets reconciled from the ledger**: before every decision
  the guard reads today's outgoing payments from Horizon, so
  restarting the guard or losing its state file never resets the
  budget. The ledger remembers, even if the service forgets.

Because agents are the fastest-growing spenders, OrbitGuard is
agent-native: it ships **two MCP servers** — stdio for local agents
(Claude Desktop/Code, Codex) and authenticated Streamable HTTP for
remote agents such as ChatGPT web. Claude, Grok, ChatGPT, Muse, or a
custom agent all ask the same guard through tools like
`check_payment` and `request_payment`, and none of them can approve
its own payment, lift the kill switch, or raise its own limits: owner
tools exist only when an owner token is configured and must present
it on every call.

## How it works

1. Owner creates a pocket; OrbitGuard installs the multisig signer set
   on-chain (one transaction).
2. Agent/child requests a payment directly or via MCP.
3. Guard validates input, reconciles today's spend from Horizon, and
   evaluates the per-asset policy: allow, needs approval, or deny.
4. On allow, agent + guard signatures reach threshold and the payment
   settles on Stellar. On deny, nothing is signed — and even if the
   agent submits its lone signature anyway, the network rejects it
   (`txBadAuth`), which the demo proves for both XLM and USDC.
5. Bigger payments queue for the owner and expire if not approved.

## On-chain proof (Stellar testnet)

Pocket: https://stellar.expert/explorer/testnet/account/GD76KX7C5KZDX6FROR5CPGYG4FPX2EXXPQJTRLM6M52AFYT3FPUXMMYM

- Install multisig guard: https://stellar.expert/explorer/testnet/tx/56a461566bfe94d389bea789841922ed2879c34fed8bc8baa261e8b976a8d4b0
- Agent pays 5 XLM (allowlisted): https://stellar.expert/explorer/testnet/tx/744cfe4e78470b35a564702796eac05c4cdcac62c170537f65c04f934bcd1d7b
- Owner-approved 9 XLM payment: https://stellar.expert/explorer/testnet/tx/43e90a5a4c1daa735240d2023d82be81c3820935ec6700f1fcdd009a466a249f
- Pocket USDC trustline: https://stellar.expert/explorer/testnet/tx/e5aa4d66c9c04e2c6cfa040f573ff7a52008658df8989e958118d665b7a2f047
- Buy 30 official testnet USDC on the DEX: https://stellar.expert/explorer/testnet/tx/d471e98caa87bd9b071ab0aa83440d67b7f676eeebd130992b04741ecfe53875
- Agent pays 5 USDC (guard co-signs): https://stellar.expert/explorer/testnet/tx/3cd99b3723a7b6036d0386d70e4e8e2b23e363b9fb0e4bb3231a63d1ed2201ea
- Over-limit 50 XLM, stranger payment, kill-switch payment, and
  100 USDC agent-only attempts: all denied by the guard and rejected
  by the network itself. Full table with every transaction hash is in
  the repo README and `proof.json`.
- A restarted guard with empty local state still denied a payment
  that would exceed the daily limit, by reconciling spend from
  Horizon. An expired approval request was refused.

MCP proof: `npm run test:mcp` pays 1 XLM and 1 USDC through real MCP
tool calls; `npm run test:mcp-remote` proves the HTTP server rejects
missing/wrong bearer tokens and serves the same tools with the right
one.

## Stage 3 strengthening (19 Dec 2026)

Remote MCP hardening (rate limits, auth-failure throttling, concurrency
cap, timeouts, security headers, fingerprint audit log — attack-tested),
path-payment reconciliation, deterministic fuzz/property tests (37 total),
`npm run judge` one-command verification, GitHub Actions CI, examples for
Claude Code / ChatGPT remote / Python, and a written self-audit (AUDIT.md).

## How to run (judges)

Requires Node.js >= 22.12. Testnet only, fake funds, no account needed.

```bash
npm install
npm run judge            # 37 tests + read-only on-chain proof check
npm test                 # 37 unit, attack, fuzz and hardening tests
npm run demo             # full testnet story, prints explorer links
npm run test:mcp         # stdio MCP integration test
npm run test:mcp-remote  # remote MCP auth + tools test
npm start                # web demo at http://127.0.0.1:4173
```

The web demo shows the live pocket, per-asset remaining daily budget,
decision history (allowed / denied / needs approval), and the full
testnet proof. No secrets ever reach the browser.

## Tech

- Stellar native multisig (no custom contract needed for enforcement)
- `@stellar/stellar-sdk` 17.5.0, Horizon + Soroban RPC testnet,
  Friendbot, testnet DEX path payments for official USDC
- Official MCP SDK `@modelcontextprotocol/server` 2.6.0 (stdio +
  Streamable HTTP), Zod-validated tool inputs
- Plain Node.js, no framework, four pinned official dependencies

## Honest limits

- Testnet only; XLM and Circle testnet USDC.
- The guard is a co-signing service, not a smart contract: if it is
  offline, agent payments pause (the owner can always spend alone);
  guard + agent keys leaked together can drain the pocket.
- Reconciliation counts outgoing payment and path-payment operations;
  offers and other operation types are not yet counted toward the
  daily budget. Remote MCP is rate-limited and hardened but has no
  OAuth or TLS of its own (deploy behind HTTPS). Self-audit in
  AUDIT.md; no third-party audit.
- No hosted service, no user accounts, and no traction claims — this
  is a working MVP built during the hackathon window, designed to be
  useful to families, small teams, and agent owners after it.
