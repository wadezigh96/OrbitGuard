// OrbitGuard MCP server (stdio, Model Context Protocol).
//
// Any MCP-capable agent — Claude, Grok, ChatGPT/Codex, Muse, or your
// own — can ask this guard to check and request payments from the
// pocket. The guard enforces the owner's limits no matter which agent
// asks, or how often. Tools live in src/mcp-tools.js, shared with the
// remote HTTP server (src/mcp-remote.js).
//
// Environment:
//   ORBITGUARD_KEYS_FILE    default .keys/testnet-keys.json
//   ORBITGUARD_POLICY_FILE  default policy.json
//   ORBITGUARD_STATE_FILE   default .keys/state.json
//   ORBITGUARD_OWNER_TOKEN  unset = owner tools disabled
//
// Run `npm run demo` first to create a testnet pocket, keys, and policy.

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createOrbitGuardServer, loadGuardFromEnv } from "./mcp-tools.js";

const { guard, ownerToken } = await loadGuardFromEnv();

serveStdio(() => createOrbitGuardServer(guard, { ownerToken }));
console.error(
  `orbitguard MCP server on stdio (owner tools ${ownerToken ? "enabled, token required" : "disabled"})`,
);
