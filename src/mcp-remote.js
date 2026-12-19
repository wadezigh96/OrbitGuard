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
import { timingSafeEqual, createHash } from "node:crypto";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createOrbitGuardServer, loadGuardFromEnv } from "./mcp-tools.js";

const MAX_BODY_BYTES = 256 * 1024;
export const REMOTE_DEFAULTS = Object.freeze({
  windowMs: 60_000, maxRequests: 120, maxAuthFailures: 10,
  maxConcurrent: 8, timeoutMs: 30_000, maxBodyBytes: MAX_BODY_BYTES,
});
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};
function fingerprint(value) {
  return createHash("sha256").update(String(value ?? "")).digest("hex").slice(0, 12);
}
class FixedWindow {
  constructor(windowMs, max, nowFn) { this.windowMs=windowMs; this.max=max; this.nowFn=nowFn; this.buckets=new Map(); }
  hit(key) {
    const now=this.nowFn(); let b=this.buckets.get(key);
    if (!b || now-b.start>=this.windowMs) { b={start:now,count:0}; this.buckets.set(key,b); }
    b.count++;
    if (this.buckets.size>10000) { for (const [k,v] of this.buckets) if (now-v.start>=this.windowMs) this.buckets.delete(k); }
    return { allowed:b.count<=this.max, retryAfterSec:Math.max(1,Math.ceil((b.start+this.windowMs-now)/1000)), count:b.count };
  }
}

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
export function createRemoteMcpServer(guard, options = {}) {
  const { remoteToken, ownerToken = null, auditLog = [], nowFn = () => Date.now() } = options;
  const limits = { ...REMOTE_DEFAULTS, ...(options.limits ?? {}) };
  if (!remoteToken) {
    throw new Error(
      "ORBITGUARD_REMOTE_TOKEN is required: refusing to start an unauthenticated remote MCP server.",
    );
  }
  const handler = createMcpHandler(() => createOrbitGuardServer(guard, { ownerToken }));
  const requestWindow = new FixedWindow(limits.windowMs, limits.maxRequests, nowFn);
  const authWindow = new FixedWindow(limits.windowMs, limits.maxAuthFailures, nowFn);
  let inFlight = 0;
  const audit = (event, fields = {}) => {
    auditLog.push({ at: new Date(nowFn()).toISOString(), event, ...fields });
    if (auditLog.length > 500) auditLog.splice(0, auditLog.length - 500);
  };

  const server = createServer(async (req, res) => {
    const started = nowFn();
    const ip = req.socket?.remoteAddress ?? "unknown";
    const sendJson = (status, body, extra = {}) => {
      if (res.writableEnded) return;
      res.writeHead(status, { "content-type": "application/json", ...SECURITY_HEADERS, ...extra });
      res.end(JSON.stringify(body));
    };
    let timer;
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname !== "/mcp") { audit("not_found", { ip }); return sendJson(404, { error: "Not found. MCP endpoint is POST /mcp." }); }
      if (req.method !== "POST") { audit("method_not_allowed", { ip, method: req.method }); return sendJson(405, { error: "Method not allowed: use POST." }, { allow: "POST" }); }
      const auth = req.headers.authorization ?? "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const tokenFp = fingerprint(bearer);
      if (!tokenMatches(bearer, remoteToken)) {
        // Keyed by IP alone: varying the guessed token must not reset the bucket.
        const verdict = authWindow.hit(ip);
        audit("auth_rejected", { ip, tokenFingerprint: tokenFp, rateLimited: !verdict.allowed });
        if (!verdict.allowed) return sendJson(429, { error: "Too many authentication failures. Try again later." }, { "retry-after": String(verdict.retryAfterSec) });
        return sendJson(401, { error: "Unauthorized: Bearer token required." }, { "www-authenticate": "Bearer" });
      }
      const verdict = requestWindow.hit(`${ip}|${tokenFp}`);
      if (!verdict.allowed) {
        audit("rate_limited", { ip, tokenFingerprint: tokenFp });
        return sendJson(429, { error: "Rate limit exceeded. Try again later." }, { "retry-after": String(verdict.retryAfterSec) });
      }
      if (inFlight >= limits.maxConcurrent) {
        audit("concurrency_rejected", { ip, tokenFingerprint: tokenFp, inFlight });
        return sendJson(503, { error: "Server busy: too many concurrent requests." }, { "retry-after": "1" });
      }
      const declared = Number(req.headers["content-length"] ?? 0);
      if (Number.isFinite(declared) && declared > limits.maxBodyBytes) {
        audit("body_too_large", { ip, tokenFingerprint: tokenFp, declaredBytes: declared });
        req.resume();
        return sendJson(413, { error: "Request body too large." });
      }
      inFlight++;
      try {
        const chunks = []; let size = 0;
        const body = await Promise.race([
          (async () => {
            for await (const chunk of req) {
              size += chunk.length;
              if (size > limits.maxBodyBytes) { const e = new Error("body_too_large"); e.code = 413; throw e; }
              chunks.push(chunk);
            }
            return Buffer.concat(chunks);
          })(),
          new Promise((_, reject) => { timer = setTimeout(() => { const e = new Error("request_timeout"); e.code = 408; reject(e); }, limits.timeoutMs); }),
        ]);
        const request = new Request(url, { method: "POST", headers: req.headers, body });
        const response = await Promise.race([
          handler.fetch(request),
          new Promise((_, reject) => { clearTimeout(timer); timer = setTimeout(() => { const e = new Error("request_timeout"); e.code = 504; reject(e); }, limits.timeoutMs); }),
        ]);
        const headers = { ...Object.fromEntries(response.headers.entries()), ...SECURITY_HEADERS };
        res.writeHead(response.status, headers);
        if (response.body) for await (const chunk of response.body) res.write(chunk);
        res.end();
        audit("request_completed", { ip, tokenFingerprint: tokenFp, status: response.status, durationMs: nowFn() - started });
      } finally { clearTimeout(timer); inFlight--; }
    } catch (err) {
      clearTimeout(timer);
      const status = err?.code === 413 ? 413 : err?.code === 408 ? 408 : err?.code === 504 ? 504 : 500;
      audit("request_error", { ip, status, error: status === 500 ? "internal_error" : err.message });
      if (!res.headersSent) sendJson(status, { error: status === 413 ? "Request body too large." : status === 500 ? "Remote MCP error." : "Request timed out." });
      else if (!res.writableEnded) res.end();
      req.destroy?.();
    }
  });
  server.headersTimeout = Math.min(limits.timeoutMs, 60_000);
  server.requestTimeout = limits.timeoutMs + 5_000;
  server.auditLog = auditLog;
  server.orbitguardLimits = limits;
  return server;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const remoteToken = process.env.ORBITGUARD_REMOTE_TOKEN || null;
  const host = process.env.ORBITGUARD_REMOTE_HOST ?? "127.0.0.1";
  const port = Number(process.env.ORBITGUARD_REMOTE_PORT ?? 4174);
  const { guard, ownerToken } = await loadGuardFromEnv();
  const num = (name, fallback) => { const v = Number(process.env[name]); return Number.isFinite(v) && v > 0 ? v : fallback; };
  const server = createRemoteMcpServer(guard, { remoteToken, ownerToken, limits: {
    maxRequests: num("ORBITGUARD_REMOTE_RATE_LIMIT", REMOTE_DEFAULTS.maxRequests),
    maxAuthFailures: num("ORBITGUARD_REMOTE_AUTH_LIMIT", REMOTE_DEFAULTS.maxAuthFailures),
    maxConcurrent: num("ORBITGUARD_REMOTE_MAX_CONCURRENT", REMOTE_DEFAULTS.maxConcurrent),
    timeoutMs: num("ORBITGUARD_REMOTE_TIMEOUT_MS", REMOTE_DEFAULTS.timeoutMs),
  } });
  server.listen(port, host, () => {
    console.log(
      `orbitguard remote MCP at http://${host}:${port}/mcp (bearer token required; owner tools ${ownerToken ? "enabled" : "disabled"})`,
    );
    if (host !== "127.0.0.1" && host !== "localhost") {
      console.log("WARNING: bound beyond localhost. Put HTTPS (tunnel/reverse proxy) in front before exposing this publicly.");
    }
  });
}
