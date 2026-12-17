// OrbitGuard MCP remote server (Streamable HTTP).
//
// ChatGPT on the web and other remote agents cannot launch a local
// stdio process; they connect to a remote MCP URL. This server exposes
// the exact same tools and the exact same guard as the stdio server,
// over the official MCP Streamable HTTP transport.
//
// Security posture (deliberately strict):
// - ORBITGUARD_REMOTE_TOKEN is REQUIRED. Without it the server refuses
//   to start — an unauthenticated payment endpoint must never exist.
//   Every request must send `Authorization: Bearer <token>`
//   (constant-time comparison). This token identifies the calling
//   agent/operator; it is NOT the owner token and cannot approve
//   payments or lift the kill switch.
// - Owner tools stay disabled unless ORBITGUARD_OWNER_TOKEN is also
//   set, and still require that separate token per call. Do not give
//   the owner token to a remote agent.
// - Binds to 127.0.0.1 by default. Exposing it publicly is the
//   operator's explicit choice (ORBITGUARD_REMOTE_HOST) and should be
//   done behind HTTPS (a tunnel or reverse proxy) — this process
//   itself speaks plain HTTP on localhost.
// - Request bodies are size-capped; only POST /mcp is served.
//
// Environment:
//   ORBITGUARD_REMOTE_TOKEN  required, bearer token for callers
//   ORBITGUARD_REMOTE_HOST   default 127.0.0.1
//   ORBITGUARD_REMOTE_PORT   default 4174
//   ORBITGUARD_OWNER_TOKEN   unset = owner tools disabled (recommended)
//   plus the standard ORBITGUARD_*_FILE variables.

import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createOrbitGuardServer, loadGuardFromEnv } from "./mcp-tools.js";

const MAX_BODY_BYTES = 256 * 1024;

export function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Build the HTTP server around an existing guard. Exported for tests.
 * Throws if no remote token is configured.
 */
export function createRemoteMcpServer(guard, { remoteToken, ownerToken = null } = {}) {
  if (!remoteToken) {
    throw new Error(
      "ORBITGUARD_REMOTE_TOKEN is required: refusing to start an unauthenticated remote MCP server.",
    );
  }
  const handler = createMcpHandler(() => createOrbitGuardServer(guard, { ownerToken }));

  return createServer(async (req, res) => {
    const sendJson = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname !== "/mcp") return sendJson(404, { error: "Not found. MCP endpoint is POST /mcp." });
      const auth = req.headers.authorization ?? "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!tokenMatches(bearer, remoteToken)) {
        return sendJson(401, { error: "Unauthorized: Bearer token required." });
      }
      if (req.method !== "POST") return sendJson(405, { error: "Method not allowed: use POST." });

      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) return sendJson(413, { error: "Request body too large." });
        chunks.push(chunk);
      }
      const request = new Request(url, {
        method: "POST",
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      const response = await handler.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      if (response.body) {
        for await (const chunk of response.body) res.write(chunk);
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) sendJson(500, { error: `Remote MCP error: ${err?.message ?? err}` });
      else res.end();
    }
  });
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const remoteToken = process.env.ORBITGUARD_REMOTE_TOKEN || null;
  const host = process.env.ORBITGUARD_REMOTE_HOST ?? "127.0.0.1";
  const port = Number(process.env.ORBITGUARD_REMOTE_PORT ?? 4174);
  const { guard, ownerToken } = await loadGuardFromEnv();
  const server = createRemoteMcpServer(guard, { remoteToken, ownerToken });
  server.listen(port, host, () => {
    console.log(
      `orbitguard remote MCP at http://${host}:${port}/mcp (bearer token required; owner tools ${ownerToken ? "enabled" : "disabled"})`,
    );
    if (host !== "127.0.0.1" && host !== "localhost") {
      console.log("WARNING: bound beyond localhost. Put HTTPS (tunnel/reverse proxy) in front before exposing this publicly.");
    }
  });
}
