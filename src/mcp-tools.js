// Shared MCP tool surface for OrbitGuard, used by both transports:
//   src/mcp-server.js  stdio (Claude Desktop/Code, Codex, local agents)
//   src/mcp-remote.js  Streamable HTTP (ChatGPT web, remote agents)
//
// Agent tools (always on): get_policy, check_payment, request_payment,
// list_pending_approvals, wallet_status.
// Owner tools (approve_pending, set_kill_switch) are registered ONLY
// when an owner token is configured, and every call must present it.
// The calling agent never sees that token.

import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

const text = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});
const fail = (err) => ({
  isError: true,
  content: [{ type: "text", text: `Error: ${err?.message ?? err}` }],
});
const wrap = (fn) => async (args) => {
  try {
    return text(await fn(args ?? {}));
  } catch (err) {
    return fail(err);
  }
};

const paymentInput = z
  .object({
    destination: z.string().describe("Destination Stellar public key (G...)"),
    amount: z
      .string()
      .optional()
      .describe('Amount as a decimal string, e.g. "5" or "0.25" (max 7 decimals)'),
    amountXlm: z
      .string()
      .optional()
      .describe('Legacy alias for amount when asset is XLM'),
    asset: z
      .enum(["XLM", "USDC"])
      .optional()
      .describe("Asset code: XLM (native testnet) or USDC (Circle testnet issuer). Default XLM. Issuer is fixed by the guard; look-alike tokens are impossible."),
    memo: z.string().max(28).optional().describe("Optional memo, max 28 bytes; never affects the decision"),
    requestId: z
      .string()
      .max(128)
      .optional()
      .describe("Idempotency key: replaying the same requestId never pays twice"),
  })
  .strict();

export function createOrbitGuardServer(guard, { ownerToken = null } = {}) {
  const server = new McpServer({ name: "orbitguard", version: "0.2.0" });

  server.registerTool(
    "get_policy",
    {
      description:
        "Show the pocket's spending rules per asset (XLM and USDC): per-transaction limit, daily limit, approval threshold, spent and remaining today, allowlist, kill switch. Read-only.",
      inputSchema: z.object({}).strict(),
    },
    wrap(async () => guard.publicPolicy()),
  );

  server.registerTool(
    "check_payment",
    {
      description:
        "Simulate a payment decision (allow / needs_approval / deny) without sending anything on-chain.",
      inputSchema: paymentInput,
    },
    wrap(async (args) => guard.checkPayment(args)),
  );

  server.registerTool(
    "request_payment",
    {
      description:
        "Request a real payment from the guarded pocket (Stellar testnet XLM or USDC). Daily spend is reconciled from on-chain history first. If the owner's rules pass, the guard co-signs and submits, returning the tx hash. If approval is needed, the request is queued for the owner (expires in 24h by default). If denied, nothing is sent.",
      inputSchema: paymentInput,
    },
    wrap(async (args) => guard.requestPayment(args)),
  );

  server.registerTool(
    "list_pending_approvals",
    {
      description: "List payments waiting for owner approval (expired ones are pruned). Read-only; agents cannot approve.",
      inputSchema: z.object({}).strict(),
    },
    wrap(async () => guard.listPendingApprovals()),
  );

  server.registerTool(
    "wallet_status",
    {
      description: "Pocket balances (XLM and USDC), signers, thresholds, policy, and pending approval count. Read-only.",
      inputSchema: z.object({}).strict(),
    },
    wrap(async () => guard.walletStatus()),
  );

  if (ownerToken) {
    server.registerTool(
      "approve_pending",
      {
        description:
          "OWNER ONLY: approve a pending payment before it expires. Requires the owner token; agents do not have it.",
        inputSchema: z
          .object({ pendingId: z.string(), ownerToken: z.string() })
          .strict(),
      },
      wrap(async (args) => guard.approvePending(args)),
    );
    server.registerTool(
      "set_kill_switch",
      {
        description:
          "OWNER ONLY: turn the kill switch on or off. Requires the owner token; agents do not have it.",
        inputSchema: z
          .object({ on: z.boolean(), ownerToken: z.string() })
          .strict(),
      },
      wrap(async (args) => guard.setKillSwitch(args)),
    );
  }

  return server;
}

/** Load the guard from the standard env/file locations. */
export async function loadGuardFromEnv() {
  const { GuardService } = await import("./guard-service.js");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const ownerToken = process.env.ORBITGUARD_OWNER_TOKEN || null;
  const guard = await GuardService.load({
    keysPath: process.env.ORBITGUARD_KEYS_FILE ?? `${root}.keys/testnet-keys.json`,
    policyPath: process.env.ORBITGUARD_POLICY_FILE ?? `${root}policy.json`,
    statePath: process.env.ORBITGUARD_STATE_FILE ?? `${root}.keys/state.json`,
    ownerToken,
  });
  return { guard, ownerToken };
}
