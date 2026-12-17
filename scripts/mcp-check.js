// MCP integration test: drives the OrbitGuard MCP server over stdio
// with the official MCP client, exactly like Claude/Grok/ChatGPT/Muse
// would. Requires `npm run demo` first (creates pocket, keys, policy).
//
// Proves: tools list, check_payment denies over-limit, request_payment
// within limits lands on Stellar testnet with a tx hash, replaying the
// same requestId does not pay twice, and owner tools are absent when
// no owner token is configured.

import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = new URL("..", import.meta.url);
const proof = JSON.parse(await readFile(new URL("proof.json", root), "utf8"));
const recipient = proof.recipient;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL("src/mcp-server.js", root).pathname],
  env: { ...process.env, ORBITGUARD_OWNER_TOKEN: "" },
});
const client = new Client({ name: "orbitguard-test", version: "0.1.0" });
await client.connect(transport);

const parse = (result) => JSON.parse(result.content[0].text);
let failures = 0;
const check = (label, condition, detail = "") => {
  console.log(`${condition ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!condition) failures++;
};

const tools = (await client.listTools()).tools.map((t) => t.name);
console.log("Tools:", tools.join(", "));
for (const name of ["get_policy", "check_payment", "request_payment", "list_pending_approvals", "wallet_status"]) {
  check(`tool ${name} present`, tools.includes(name));
}
check("owner tools absent without owner token", !tools.includes("approve_pending") && !tools.includes("set_kill_switch"));

const policy = parse(await client.callTool({ name: "get_policy", arguments: {} }));
check("get_policy shows per-asset limits", policy.assets?.XLM?.perTxLimit === "10" && policy.assets?.USDC?.perTxLimit === "20" && policy.killSwitch === false, JSON.stringify(policy.assets));

const denied = parse(
  await client.callTool({
    name: "check_payment",
    arguments: { destination: recipient, amountXlm: "50" },
  }),
);
check("check_payment denies 50 XLM over limit", denied.decision === "deny", denied.reasons?.[0]);

const requestId = `mcp-test-${Date.now()}`;
const paid = parse(
  await client.callTool({
    name: "request_payment",
    arguments: { destination: recipient, amountXlm: "1", requestId },
  }),
);
check("request_payment 1 XLM allowed with tx hash", paid.decision === "allow" && Boolean(paid.txHash), paid.explorer ?? JSON.stringify(paid));

const replay = parse(
  await client.callTool({
    name: "request_payment",
    arguments: { destination: recipient, amountXlm: "1", requestId },
  }),
);
check("replayed requestId does not pay twice", replay.replayed === true && replay.txHash === paid.txHash);

const usdcDenied = parse(
  await client.callTool({
    name: "check_payment",
    arguments: { destination: recipient, amount: "100", asset: "USDC" },
  }),
);
check("check_payment denies 100 USDC over limit", usdcDenied.decision === "deny", usdcDenied.reasons?.[0]);

const usdcPaid = parse(
  await client.callTool({
    name: "request_payment",
    arguments: { destination: recipient, amount: "1", asset: "USDC", requestId: `mcp-usdc-${Date.now()}` },
  }),
);
check("request_payment 1 USDC allowed with tx hash", usdcPaid.decision === "allow" && Boolean(usdcPaid.txHash), usdcPaid.explorer ?? JSON.stringify(usdcPaid));

const status = parse(await client.callTool({ name: "wallet_status", arguments: {} }));
check("wallet_status shows multisig signers", status.signers?.length === 3, `balances ${JSON.stringify(status.balances)}`);

await client.close();
console.log(failures ? `\n${failures} MCP check(s) FAILED` : "\nAll MCP checks passed.");
process.exit(failures ? 1 : 0);
