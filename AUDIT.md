# OrbitGuard self-audit (stage 3, 19 Dec 2026)

This is a **self-audit by the builder**, not a third-party audit. It
records the threat model, what was attacked, what was fixed in stage 3,
and what risk honestly remains. `SECURITY.md` is the shorter public
summary; this file is the working record.

## Threat model

Assets: pocket funds (testnet today), owner/agent/guard secret keys,
the owner's spending rules, availability of agent payments.

Adversaries and failure modes considered:

1. **Manipulated or compromised agent** (prompt injection, buggy loop,
   curious kid) holding the agent key and MCP access. Goal: spend
   beyond limits, pay strangers, approve itself, lift the kill switch,
   race/replay payments, substitute a look-alike asset.
2. **Network attacker** against the remote MCP endpoint. Goal: guess
   the bearer token, flood the service, hang connections, smuggle
   oversized bodies, learn secrets from logs/errors.
3. **State loss / restart** of the guard. Goal (accidental or
   deliberate): reset the daily budget by deleting local state.
4. **Owner-signed side channels**: funds leaving the pocket through
   operation types the budget does not count (path payments, offers),
   so the agent's remaining budget is overstated.
5. Out of scope: compromised owner key (sovereign by design),
   compromised guard host, mainnet, hosted multi-tenancy, recovery.

## Stage-3 findings and fixes

| # | Finding | Fix | Evidence |
| --- | --- | --- | --- |
| A1 | Remote MCP had bearer auth but **no rate limiting**: unlimited token guessing and request floods. | Per-IP/token fixed-window limit (default 120 req/min), stricter per-IP auth-failure limit (10/min, keyed by IP alone so varying guesses cannot reset it), `429` + `Retry-After`. | Attack tests: brute force throttled while correct token still works; flood gets 429. |
| A2 | No concurrency cap or request timeout: slow bodies could pin connections. | Concurrency cap (default 8, `503` beyond), body + handler timeouts (default 30 s), `headersTimeout`/`requestTimeout` on the server. | Slow-body test is cut off; oversized body 413 (declared length rejected before reading). |
| A3 | Remote responses carried no security headers; errors echoed internal messages. | `nosniff`, frame denial, no-referrer, no-store, restrictive CSP on every response; 500s return a generic message. | Header assertions in stage-3 tests. |
| A4 | No audit trail for remote access; naive logging would risk leaking tokens. | Bounded in-memory audit log (500 events): event, IP, status, duration, and a truncated SHA-256 **fingerprint** of the presented token — never the token. | Test asserts neither correct nor guessed tokens appear in the log. |
| A5 | Daily-budget reconciliation counted only `payment` operations. Owner path payments (e.g. buying USDC) did not reduce the budget. | Horizon parser now also counts `path_payment_strict_send` and `path_payment_strict_receive` by the **source** asset/amount that left the pocket; look-alike issuers ignored; deduplication keyed by operation id so two path payments in one transaction both count. | Fixture tests with realistic Horizon records, incl. strict-receive counting source USDC not received XLM. |
| A6 | Policy boundaries were example-tested, not property-tested. | Deterministic fuzz/property tests: amount round-trip over 2,000 generated values, malformed-input rejection, exact boundaries at approval/per-tx/daily limits ±1 stroop, 2,000 randomized decisions checked against the rule. | `test/stage3.test.js`, fixed seeds, no flakiness. |
| A7 | Judges had to assemble verification themselves. | `npm run judge`: runs the suite, then verifies pocket weights/thresholds and every recorded successful transaction read-only on Horizon; network failure is SKIP, never PASS. | Run 19 Dec 2026: 37/37 tests, weights/thresholds confirmed, 7/7 transactions successful. |

A real bug was caught by the new tests before shipping: the first
auth-failure bucket was keyed by IP + token fingerprint, so an attacker
varying each guess got a fresh bucket. It is now keyed by IP alone.

## What was already enforced (stages 1–2, re-verified)

Native multisig (owner 3 / agent 1 / guard 1, thresholds 2/2/3) proven
on testnet with agent-only `txBadAuth` rejections for XLM and USDC;
per-asset limits with a closed asset registry; allowlist; expiring
approvals; kill switch; mutex against races; idempotent `requestId`;
owner tools unregistered without an owner token; secret hygiene
(gitignored `.keys/`, mode 0600, never logged or returned); fetch only
to fixed official testnet endpoints. Full list in `SECURITY.md`.

## Remaining risk (honest)

- **Guard + agent keys leaked together can drain the pocket** (1+1
  reaches the payment threshold). Mitigation today: keep keys apart;
  owner can rotate signers. Production would split keys across
  machines/HSM. The guard is a co-signer service, not a contract:
  guard downtime pauses agent payments (owner can always spend).
- **Offers, claimable balances, and other non-payment operations**
  are still not counted toward the daily budget. The agent alone
  cannot create them (threshold) and the guard never co-signs them,
  but an owner-signed offer fill would not reduce the agent budget.
- **Remote MCP**: bearer token only — no OAuth, no TLS of its own
  (deploy behind HTTPS), rate limits are per-process memory (a
  restart resets windows; multiple replicas would each count
  separately). ChatGPT-web through a public tunnel is untested
  end-to-end; local official-client proof only.
- **`npm audit` could not run** in the build environment (registry
  proxy denies the audit endpoint). That is an environment limit, not
  a clean result. Dependencies are four pinned official packages;
  run `npm audit` in a normal environment before mainnet use. CI now
  runs tests + secret scan on every push, which does not replace
  dependency auditing.
- **Testnet only.** No mainnet keys, funds, or hosted deployment.
  No third-party audit has been performed.

## Test inventory

37 tests (`npm test`): policy/attack (stage 1), per-asset/USDC/
reconciliation/expiry/remote-auth (stage 2), remote hardening attack
tests, path-payment reconciliation fixtures, deterministic fuzz, and
the Python example dry-run (stage 3). Plus integration checks
`npm run test:mcp`, `npm run test:mcp-remote`, the on-chain demo
`npm run demo`, and the read-only `npm run judge`.
