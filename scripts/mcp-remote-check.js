// Remote MCP integration test: starts the Streamable HTTP server on
// localhost with a throwaway bearer token and drives it with the
// official MCP client, like ChatGPT web would (behind HTTPS/tunnel).
// Requires `npm run demo` first.
//
// Proves: no token -> rejected, wrong token -> rejected, correct
// token -> tools work, owner tools absent, over-limit USDC denied.

import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { loadGuardFromEnv } from "../src/mcp-tools.js";
import { createRemoteMcpServer } from "../src/mcp-remote.js";

const root = new URL("..", import.meta.url);
const proof = JSON.parse(await readFile(new URL("proof.json", root), "utf8"));
const recipient = proof.recipient;

process.env.ORBITGUARD_OWNER_TOKEN = "";
const { guard } = await loadGuardFromEnv();
const remoteToken = randomBytes(24).toString("hex"); // throwaway, never printed
const server = createRemoteMcpServer(guard, { remoteToken, ownerToken: null });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);

let failures = 0;
const check = (label, condition, detail = "") => {
  console.log(`${condition ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!condition) failures++;
};

try {
  const anon = new Client({ name: "anon", version: "0.0.1" });
  let anonRejected = false;
  try {
    await anon.connect(new StreamableHTTPClientTransport(url));
  } catch { anonRejected = true; }
  check("no bearer token is rejected", anonRejected);

  const wrong = new Client({ name: "wrong", version: "0.0.1" });
  let wrongRejected = false;
  try {
    await wrong.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: "Bearer wrong-token" } },
      }),
    );
  } catch { wrongRejected = true; }
  check("wrong bearer token is rejected", wrongRejected);

  const client = new Client({ name: "remote-test", version: "0.0.1" });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${remoteToken}` } },
    }),
  );
  const tools = (await client.listTools()).tools.map((t) => t.name);
  console.log("Tools:", tools.join(", "));
  check("request_payment present over remote MCP", tools.includes("request_payment"));
  check("owner tools absent on remote", !tools.includes("approve_pending") && !tools.includes("set_kill_switch"));

  const denied = JSON.parse(
    (await client.callTool({
      name: "check_payment",
      arguments: { destination: recipient, amount: "100", asset: "USDC" },
    })).content[0].text,
  );
  check("remote check_payment denies 100 USDC", denied.decision === "deny", denied.reasons?.[0]);

  const policy = JSON.parse(
    (await client.callTool({ name: "get_policy", arguments: {} })).content[0].text,
  );
  check("remote get_policy shows USDC limits", policy.assets?.USDC?.perTxLimit === "20");
  await client.close();
} finally {
  server.close();
}
console.log(failures ? `\n${failures} remote MCP check(s) FAILED` : "\nAll remote MCP checks passed.");
process.exit(failures ? 1 : 0);
