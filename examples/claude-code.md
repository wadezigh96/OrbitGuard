# OrbitGuard with Claude Code

Run the demo once so the testnet pocket, keys, and `policy.json` exist:

```bash
npm install
npm run demo
claude mcp add --transport stdio orbitguard -- node /ABSOLUTE/PATH/TO/orbitguard/src/mcp-server.js
```

Then ask Claude, for example:

> Use OrbitGuard `get_policy`, then `check_payment` for 5 XLM to the
> allowlisted recipient. Only call `request_payment` if the check allows it,
> and use a unique `requestId`.

The agent gets `get_policy`, `check_payment`, `request_payment`,
`list_pending_approvals`, and `wallet_status`. It does **not** get owner
tools unless the server operator sets `ORBITGUARD_OWNER_TOKEN`, and even
then every owner call must present that token. Never paste the owner
token into an agent prompt.
