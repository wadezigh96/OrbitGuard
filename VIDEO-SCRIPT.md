# OrbitGuard demo video — narration script

Format: 1280x720, English narration, large on-screen English text.
All claims are Stellar **testnet** proof from `proof.json` (18 Dec 2026 run).
No user or traction claims.

## Scene 1 — The problem
On screen: "Your agent can spend on its own. Who stops it?"
Narration: "Your AI agent can spend money on its own. So can your kid, or a teammate with a shared budget. Who stops them when a payment goes too far?"

## Scene 2 — OrbitGuard
On screen: OrbitGuard — per-transaction + daily limits (XLM / USDC), allowlist, owner approval, kill switch.
Narration: "OrbitGuard is a safe pocket wallet on Stellar. The owner sets per-transaction and daily limits for XLM and USDC, an allowlist, owner approval for bigger payments, and a kill switch."

## Scene 3 — How it works (isometric explainer)
On screen: Agent → Guard → Stellar. Agent key alone: weight 1. Payment threshold: 2.
Narration: "Stellar multisig enforces it. The agent's key alone can never move money. A payment needs the agent plus the guard, and the guard only co-signs when the rules pass."

## Scene 4 — Testnet proof: XLM
On screen: 5 XLM paid (tx 744cfe4e…), 50 XLM over the 10 limit — denied + network rejected (txBadAuth).
Narration: "This is real testnet proof. Five XLM to an allowlisted recipient: paid. Fifty XLM, over the limit of ten: denied by the guard, and rejected by the network itself."

## Scene 5 — Testnet proof: USDC + anti-reset budget
On screen: 5 USDC paid (tx 3cd99b37…), 100 USDC denied. Daily budget reconciled from the ledger.
Narration: "Five USDC: paid. One hundred USDC: denied. And daily limits are reconciled from the ledger, so restarting the guard never resets today's budget."

## Scene 6 — MCP for every agent
On screen: Claude · Grok · ChatGPT · Muse — one guard via MCP. Owner controls stay with the owner.
Narration: "Every agent asks the same guard through MCP: Claude, Grok, ChatGPT, Muse. Agents can request payments, but they can never approve their own, lift the kill switch, or raise their limits."

## Scene 7 — Close
On screen: OrbitGuard — for families, small teams, and AI agent owners. Stellar testnet today.
Narration: "OrbitGuard: for families, small teams, and AI agent owners. Live on Stellar testnet today, built for many people to use tomorrow."
