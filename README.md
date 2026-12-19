# OrbitGuard

[![CI](https://github.com/wadezigh96/OrbitGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/wadezigh96/OrbitGuard/actions/workflows/ci.yml)

**A safe pocket wallet on Stellar — for your kid, your team, or your AI agent.**

You give someone (or some*thing*) a key that can spend, but only inside
rules you set: per-asset limits for **XLM and USDC**, a list of allowed
recipients, owner approval for bigger payments, expiring approval
requests, and a kill switch. The rules are not just app logic — they
are enforced by Stellar's native multisig, so the spender's key alone
can never move money. Daily spend is reconciled from the ledger
itself, so restarting the guard never resets today's budget.

![OrbitGuard architecture](docs/architecture.svg)

**Judges, start here (3 steps, no keys, no funds):**

```bash
npm install
npm run judge   # 37 tests + read-only on-chain proof check, green/red summary
npm run demo    # optional: replay the full story on testnet with fake funds
```

And because every AI agent speaks MCP now, OrbitGuard ships **two MCP
servers** — stdio for local agents and authenticated Streamable HTTP
for remote ones — so Claude, Grok, ChatGPT, Muse, or your own agent
all ask the same guard, with the same limits, no matter which agent
asks or how often.

## Who is it for?

- **Parents / families** — pocket money with limits and an allowlist.
- **Small teams** — a shared spending pocket nobody can drain alone.
- **AI agent owners** — your agent pays for APIs and services (the
  x402-style agent-payments world, where USDC is the default asset)
  without holding an unrestricted key.

## How enforcement works

The pocket is a normal Stellar account with three signers:

| Key | Weight | Can do alone |
| --- | --- | --- |
| Owner (master) | 3 | Everything — the owner stays sovereign |
| Agent / child | 1 | Nothing |
| Guard (co-signer service) | 1 | Nothing |

Thresholds: low 2, medium 2 (payments), high 3 (changing signers or
thresholds). So a payment needs **agent + guard** (1+1) or the owner
(3). The guard only adds its signature when the policy engine allows
the payment. Agent + guard together still cannot change the rules
(2 < 3). Refusing to co-sign is what makes the limits real on-chain.

Policy decisions: `allow` (guard co-signs), `needs_approval` (queued
for the owner, expires after 24h by default), `deny` (nothing is sent).

### Assets: XLM and USDC, per-asset budgets

Limits are configured **per asset** — spending XLM never consumes the
USDC budget. USDC always means Circle's official testnet issuer
`GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
(verified against [Stellar docs](https://developers.stellar.org/docs/build/agentic-payments/x402)
and [Circle docs](https://developers.circle.com/stablecoins/quickstarts/transfer-usdc-stellar)).
Callers name an asset code; the issuer comes from a closed registry in
`src/assets.js`, so a look-alike "USDC" from another issuer can never
be substituted to bypass limits. The demo funds the pocket with real
testnet USDC by buying it on the testnet DEX (path payment) — no
captcha faucet needed.

### Daily limits that survive restarts

Before every payment decision, the guard reconciles today's outgoing
payments from Horizon and merges them into its history (deduplicated
by transaction). Delete the state file, restart the guard — the
ledger still remembers what left the pocket today, whoever signed it.
If Horizon is unreachable, local history is still enforced and the
failure is reported in the result, never hidden.

## Run it (one command each)

Requires Node.js >= 22.12.

```bash
npm install
npm test              # 37 unit, attack, fuzz and hardening tests
npm run judge         # tests + read-only verification of the proof below
npm run demo          # full testnet story (XLM + USDC), writes proof.json
npm run test:mcp      # drives the stdio MCP server like a real agent
npm run test:mcp-remote  # drives the remote HTTP MCP server with auth checks
npm start             # web demo at http://127.0.0.1:4173
npm run mcp           # MCP server on stdio (for your agent)
ORBITGUARD_REMOTE_TOKEN=choose-a-long-secret npm run mcp:remote  # remote MCP on 127.0.0.1:4174
```

`npm run demo` creates throwaway testnet accounts via Friendbot (fake
funds, no real money), installs the multisig guard, and proves the
whole story below, including buying official testnet USDC on the DEX,
a restarted guard with empty local state still enforcing the daily
limit from ledger history, and an expired approval being refused.

## Testnet proof (latest demo run)

Pocket: [`GD76KX7C5KZDX6FROR5CPGYG4FPX2EXXPQJTRLM6M52AFYT3FPUXMMYM`](https://stellar.expert/explorer/testnet/account/GD76KX7C5KZDX6FROR5CPGYG4FPX2EXXPQJTRLM6M52AFYT3FPUXMMYM)

| Step | Result | Transaction |
| --- | --- | --- |
| Install multisig guard on pocket account | success | [`56a46156…`](https://stellar.expert/explorer/testnet/tx/56a461566bfe94d389bea789841922ed2879c34fed8bc8baa261e8b976a8d4b0) |
| 1) Agent pays 5 XLM to allowlisted recipient | success | [`744cfe4e…`](https://stellar.expert/explorer/testnet/tx/744cfe4e78470b35a564702796eac05c4cdcac62c170537f65c04f934bcd1d7b) |
| 2) Agent tries to pay 50 XLM (per-transaction limit is 10) | rejected | attempted `2e2a92e5…` |
| 3) Agent tries to pay 1 XLM to a stranger (not on allowlist) | rejected | attempted `2c941f7b…` |
| 4) Payment of 9 XLM (above the 8 XLM approval threshold) | success | [`43e90a5a…`](https://stellar.expert/explorer/testnet/tx/43e90a5a4c1daa735240d2023d82be81c3820935ec6700f1fcdd009a466a249f) |
| 5) Kill switch ON, agent tries a small 0.5 XLM payment | rejected | attempted `f315567e…` |
| 6) Pocket adds USDC trustline (owner signs) | success | [`e5aa4d66…`](https://stellar.expert/explorer/testnet/tx/e5aa4d66c9c04e2c6cfa040f573ff7a52008658df8989e958118d665b7a2f047) |
| 7) Recipient adds USDC trustline | success | [`5858fc6f…`](https://stellar.expert/explorer/testnet/tx/5858fc6fbde094c334203dffe022523e96dffa9ea9ebbeed34677519741c1de8) |
| 8) Owner buys 30 testnet USDC with XLM on the testnet DEX (path payment) | success | [`d471e98c…`](https://stellar.expert/explorer/testnet/tx/d471e98caa87bd9b071ab0aa83440d67b7f676eeebd130992b04741ecfe53875) |
| 9) Agent pays 5 USDC to allowlisted recipient (guard co-signs) | success | [`3cd99b37…`](https://stellar.expert/explorer/testnet/tx/3cd99b3723a7b6036d0386d70e4e8e2b23e363b9fb0e4bb3231a63d1ed2201ea) |
| 10) Agent tries 100 USDC (per-transaction limit is 20 USDC) | not sent | — |
| 11) Agent-only 100 USDC signature submitted anyway (network must reject) | rejected | attempted `6045d7a3…` |
| 12) Restarted guard reconciles daily spend from Horizon (empty local state) | not sent | — |
| 13) Pending approval expires; late owner approval refused | not sent | — |

Full machine-readable proof is in [`proof.json`](proof.json).
Testnet resets roughly quarterly, so these links may expire.

## MCP tools

Agent tools (always on): `get_policy` (per-asset limits, spent and
remaining today), `check_payment` (simulate, sends nothing),
`request_payment` (real testnet XLM/USDC payment if rules pass;
idempotent via `requestId`), `list_pending_approvals`, `wallet_status`
(XLM + USDC balances, signers, thresholds).

Owner tools (`approve_pending`, `set_kill_switch`) are registered
**only** when `ORBITGUARD_OWNER_TOKEN` is set in the server's
environment, and every call must present that token. The calling
agent never sees the token, so it cannot approve its own payments,
lift the kill switch, or raise its own limits. Default: disabled.

### Connect your agent (stdio)

Replace `/ABSOLUTE/PATH/TO/orbitguard` with this repo's path.
Run `npm run demo` once first so the pocket, keys, and `policy.json` exist.

**Claude Desktop** — add to `claude_desktop_config.json`
(Settings → Developer → Edit Config), then restart the app:

```json
{
  "mcpServers": {
    "orbitguard": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/orbitguard/src/mcp-server.js"]
    }
  }
}
```

**Claude Code:**

```bash
claude mcp add --transport stdio orbitguard -- node /ABSOLUTE/PATH/TO/orbitguard/src/mcp-server.js
```

**Grok and Muse** — we could not verify an official MCP-client
config format for Grok or Muse from their public docs at build time,
so we will not invent one. Both are expected to accept the standard
MCP `mcpServers` JSON shape shown above if/when they expose MCP client
settings; the server itself is plain standard MCP and was tested with
the official MCP client SDK.

### Connect a remote agent (ChatGPT web)

ChatGPT on the web only connects to *remote* MCP servers. OrbitGuard's
remote server speaks the official Streamable HTTP transport:

```bash
ORBITGUARD_REMOTE_TOKEN=choose-a-long-secret npm run mcp:remote
# -> http://127.0.0.1:4174/mcp   (Bearer token required on every request)
```

It refuses to start without `ORBITGUARD_REMOTE_TOKEN`, binds to
localhost by default, rate-limits requests and auth failures per
IP/token, caps concurrency and body size, times out slow requests,
sends security headers, and keeps a bounded audit log of token
fingerprints (never tokens). It keeps owner tools disabled unless you also
set `ORBITGUARD_OWNER_TOKEN` (do not give that one to a remote agent).
To reach it from ChatGPT web, put HTTPS in front of it (a tunnel or
reverse proxy) and add the public `/mcp` URL as a custom MCP server
with the bearer token. The wrapper is proven locally by
`npm run test:mcp-remote` (no token and wrong token are rejected,
correct token works, owner tools absent); a hosted public deployment
is not included.

## Configuration

- `policy.json` — per-asset limits, allowlist, kill switch, approval
  TTL (written by the demo):

```json
{
  "assets": {
    "XLM":  { "perTxLimit": "10", "dailyLimit": "25", "approvalAbove": "8" },
    "USDC": { "perTxLimit": "20", "dailyLimit": "50", "approvalAbove": "15" }
  },
  "allowlist": ["G..."],
  "killSwitch": false,
  "approvalTtlHours": 24
}
```

- `.keys/testnet-keys.json` — throwaway testnet secrets (gitignored,
  mode 0600, never printed). **Never put mainnet keys here.**
- `.keys/state.json` — spend history, pending approvals, idempotency,
  decision log.
- Env: `ORBITGUARD_KEYS_FILE`, `ORBITGUARD_POLICY_FILE`,
  `ORBITGUARD_STATE_FILE`, `ORBITGUARD_OWNER_TOKEN`,
  `ORBITGUARD_REMOTE_TOKEN`, `ORBITGUARD_REMOTE_HOST`,
  `ORBITGUARD_REMOTE_PORT`.

## Honest limits

- **Testnet only** in this version; XLM and Circle testnet USDC only.
- The guard is a **co-signing service**, not a smart contract. If the
  guard service is offline, agent payments pause (the owner can always
  spend alone). If the guard key and agent key both leak together,
  they reach the payment threshold and can drain the pocket — keep
  them apart; see [SECURITY.md](SECURITY.md).
- Reconciliation reads today's outgoing payments **and path payments**
  (strict-send and strict-receive, counted by the source asset that
  left the pocket) from Horizon. Offers, claimable balances, and
  other operation types are not yet counted toward the daily budget;
  owner-signed spends are counted (the budget is the pocket's).
- No user accounts, no hosted service, no traction claims. This is a
  working MVP built for Stellar Hacks: Full Orbit (Dec 2026).

## Layout

```
src/assets.js         closed asset registry (XLM, Circle testnet USDC)
src/policy.js         pure policy engine (per-asset limits, allowlist, approval, kill switch)
src/stellar.js        multisig setup, trustlines, DEX buy, payments, Horizon reconciliation
src/guard-service.js  enforcement point: validation, mutex, idempotency, expiry, owner gate
src/mcp-tools.js      shared MCP tool surface
src/mcp-server.js     MCP server (stdio) for local agents
src/mcp-remote.js     MCP server (Streamable HTTP, bearer auth) for remote agents
scripts/demo-testnet.js    end-to-end testnet proof (XLM + USDC)
scripts/mcp-check.js       stdio MCP integration test
scripts/mcp-remote-check.js remote MCP integration test
scripts/judge.js           one-command judge check (tests + read-only proof)
scripts/serve.js           tiny web demo server (localhost only)
examples/                  Claude Code, ChatGPT remote, Python agent (stdlib)
docs/architecture.svg      architecture diagram
AUDIT.md                   self-audit: threat model, fixes, remaining risk
public/index.html          web demo page (live pocket, decisions, proof)
test/                      unit, attack, fuzz and hardening tests (37)
```

Built with `@stellar/stellar-sdk` 17.5.0 and the official
`@modelcontextprotocol/server` 2.6.0. Stellar docs:
[multisig](https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig),
[networks & Friendbot](https://developers.stellar.org/docs/networks),
[x402 / testnet USDC](https://developers.stellar.org/docs/build/agentic-payments/x402).

## License

Apache License 2.0 — see [LICENSE](LICENSE).
