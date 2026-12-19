# OrbitGuard security

This document states what OrbitGuard protects, what it does not, and
what was actually tested. We do not claim the system is "secure" in
absolute terms — only the properties below, each backed by a test or
an on-chain proof.

## Threat model

- The **agent/child key may be compromised or the agent may be
  manipulated** (prompt injection, buggy loop, curious kid). It must
  not be able to spend beyond the owner's rules, in any asset.
- The **calling MCP client is untrusted**: any agent that can call
  tools will try to approve its own payments, lift the kill switch,
  race the daily limit, replay requests, substitute a look-alike
  asset, and smuggle bypasses through memos or malformed inputs.
- The **remote MCP endpoint is network-facing**: unauthenticated or
  wrongly-authenticated callers must get nothing.
- The **owner key and guard key are trusted** and must stay secret.
  Whoever holds the owner key owns the pocket (by design).
- Out of scope for this MVP: mainnet funds, hosted/multi-tenant
  operation, account recovery, and protection against a compromised
  machine running the guard itself.

## What is enforced, and how

1. **On-chain multisig** (Stellar native): owner weight 3, agent 1,
   guard 1; thresholds low/medium 2, high 3. Agent alone and guard
   alone cannot pay; agent+guard cannot change signers/thresholds.
   Proven on testnet for both XLM and USDC: agent-only payments are
   rejected by the network with `txBadAuth` (see README proof table).
2. **Policy before co-signing, per asset**: per-transaction limit,
   daily limit (UTC day), destination allowlist, approval threshold,
   kill switch — separately for XLM and USDC. An asset with no
   configured limits is denied. Amounts are integer minor units
   (BigInt) — no float drift.
3. **Closed asset registry**: callers name an asset code (`XLM` or
   `USDC`); the issuer always comes from `src/assets.js`. USDC means
   Circle's official testnet issuer
   `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
   (verified against Stellar and Circle docs). A caller-supplied
   issuer that disagrees with the registry is rejected, so a
   look-alike token cannot be substituted to bypass limits.
4. **Daily-limit reconciliation from the ledger**: before every
   payment decision, today's outgoing payments and path payments
   (strict-send/strict-receive, counted by source asset/amount) are
   read from Horizon
   (fixed official testnet URL; pagination links are only followed on
   that host) and merged into history, deduplicated by transaction.
   Restarting the guard or deleting its state file does not reset the
   budget. Owner-signed payments count too. If Horizon is
   unreachable, local history is still enforced and the failure is
   reported in the result — the budget never silently widens.
5. **Expiring approvals**: pending approvals carry an expiry
   (default 24h, configurable). Expired requests are pruned and
   approving one is refused.
6. **Owner gate**: `approve_pending` / `set_kill_switch` MCP tools are
   not even registered unless `ORBITGUARD_OWNER_TOKEN` is set in the
   server environment, and each call must present it
   (constant-time comparison). The agent never sees the token.
7. **Remote MCP authentication**: the Streamable HTTP server refuses
   to start without `ORBITGUARD_REMOTE_TOKEN`; every request must
   present it as a Bearer token (constant-time comparison). The
   remote token is not the owner token and cannot approve payments.
   Binds to 127.0.0.1 by default; only `POST /mcp` is served.
   Hardening (stage 3): per-IP/token rate limits with a stricter
   per-IP auth-failure limit, concurrency cap, body cap (256 KB,
   declared length rejected up front), request timeouts, security
   headers, generic 500s, and a bounded audit log recording token
   fingerprints, never tokens. Public exposure requires the operator
   to put HTTPS in front — the process itself speaks plain HTTP on
   localhost and says so.
8. **Input validation**: destination must be a valid Ed25519 public
   key; amount must be a decimal string, > 0, at most 7 decimals
   (negatives, exponents, and excess precision rejected); memo capped
   at 28 bytes and never influences decisions; tool inputs are strict
   Zod schemas (unknown fields rejected).
9. **Race safety**: all mutating operations run through a mutex, so
   parallel MCP calls cannot interleave past the daily limit.
10. **Idempotency**: `requestId` replay with identical parameters
    returns the stored result without paying again; reuse with
    different parameters (including a different asset) is denied.
11. **Secret hygiene**: keys live in `.keys/` (gitignored, mode 0600),
    are never printed, never returned by any MCP tool or web
    endpoint, and error messages do not include them. The only
    network calls are to official Stellar testnet endpoints (Horizon,
    Soroban RPC, Friendbot) with fixed URLs — no URL comes from user
    input, so there is no SSRF surface. No `eval`, no shell execution,
    no runtime code downloads, no telemetry, no install scripts.
    The web demo binds to localhost and serves public data only.
12. **Dependencies**: pinned exact versions of official packages only —
    `@stellar/stellar-sdk` 17.5.0, `@modelcontextprotocol/server`
    2.6.0, `zod` 4.6.7 (runtime); `@modelcontextprotocol/client`
    2.6.0 (dev/test only). Stage 2 added no new dependencies.

## Audit performed (18 Dec 2026, build + hardening)

- **Unit + attack tests**: 37 tests, all passing (`npm test`;
  stage 3 added remote-hardening attack tests, path-payment
  reconciliation fixtures, and deterministic fuzz/property tests —
  see `AUDIT.md`). CI runs the suite plus a secret scan on push.
  Covers limit boundaries per asset, cross-asset budget isolation,
  unconfigured/unknown asset denial, look-alike issuer rejection,
  allowlist, memo-bypass attempt, kill switch, malformed
  address/amount/memo, idempotency replay and parameter-change reuse,
  self-approval attempts, wrong owner tokens, approval expiry
  (approve-after-TTL refused), reconciliation after state loss
  (on-chain spend counts, deduplication, Horizon-failure reporting),
  10 parallel requests, remote-MCP token requirements, and a
  secret-pattern scan of public outputs.
- **MCP integration tests**: stdio (`npm run test:mcp`) and remote
  HTTP (`npm run test:mcp-remote`) with the official MCP client —
  tool lists, owner tools absent without owner token, no/wrong remote
  token rejected, over-limit XLM and USDC checks denied, real 1 XLM
  and 1 USDC payments landed on testnet, replay did not double-pay.
- **On-chain proof** (`npm run demo`): multisig setup, allowed and
  denied XLM payments, owner-approved payment, kill-switch denial,
  USDC trustlines, buying official testnet USDC on the DEX, allowed
  5 USDC payment, denied 100 USDC with agent-only signature rejected
  by the network, restarted-guard reconciliation denial, and expired
  approval refusal — explorer links in `proof.json`.
- **Secret scan**: regex scan for Stellar secret keys
  (`S[A-Z2-7]{55}`) across the repo excluding `node_modules` and
  `.keys/` — no matches.
- **Dangerous-pattern scan**: no `eval`, `child_process`, `Function`,
  or non-Stellar URLs in source; the only `fetch` targets are the
  fixed official testnet endpoints and same-origin demo calls.
- **`npm audit`**: could not run in the build environment — the
  package registry proxy denies the audit endpoint
  (`policy_denied`). This is an environment limit, not a clean
  result. Run `npm audit` in a normal environment before any
  mainnet use. Dependency surface is four pinned official packages.

## Known limits / not yet tested

- Guard is a co-signing **service**, not a contract: if it is down,
  agent payments pause; if guard + agent keys both leak, together
  they reach the payment threshold and can drain the pocket
  (owner can still rotate signers with the owner key). Production
  hardening would split keys across machines/HSM and add on-chain
  signer rotation runbooks.
- Reconciliation counts today's outgoing **payment and path-payment**
  operations. Offers, claimable balances, and other operation
  types that move funds out of the pocket are not yet counted toward
  the daily budget. A compromised agent key alone still cannot create
  those operations (threshold), and the guard never co-signs them —
  but an owner-signed path payment would not reduce the agent's
  remaining budget until this is extended.
- Owner approval does not re-check the daily limit (owner is
  sovereign by design); the approved spend is recorded and reconciled
  like any other payment afterwards.
- Remote MCP has bearer-token auth with rate/concurrency/timeout
  hardening, but no OAuth and no TLS of its own — deploy behind
  HTTPS with a long random token. Rate-limit windows are per-process
  memory. ChatGPT-web connection through a
  public tunnel was not tested end-to-end; the server is proven
  locally with the official client.
- Testnet only. No mainnet, no hosted deployment, no third-party
  audit. Verified Grok/Muse MCP client configs are not included;
  see README for the honest status.
