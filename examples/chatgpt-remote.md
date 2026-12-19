# OrbitGuard with a remote agent (ChatGPT web)

ChatGPT on the web connects to remote MCP servers, not local stdio
processes. Start OrbitGuard's Streamable HTTP server with a long random
bearer token:

```bash
npm install
npm run demo
ORBITGUARD_REMOTE_TOKEN='choose-a-long-random-secret' npm run mcp:remote
# OrbitGuard now listens on http://127.0.0.1:4174/mcp
```

Put HTTPS in front of it (your tunnel or reverse proxy of choice), then
add the public `https://…/mcp` URL in ChatGPT as a custom MCP server
with header `Authorization: Bearer <the same token>`.

Hardening built into the remote server: bearer auth (constant-time),
per-IP/token rate limits, stricter auth-failure limits, a concurrency
cap, request timeouts, a 256 KB body cap, security headers, and an
audit log that records token fingerprints — never the token itself.
Limits are tunable with `ORBITGUARD_REMOTE_RATE_LIMIT`,
`ORBITGUARD_REMOTE_AUTH_LIMIT`, `ORBITGUARD_REMOTE_MAX_CONCURRENT`,
and `ORBITGUARD_REMOTE_TIMEOUT_MS`.

Do not set `ORBITGUARD_OWNER_TOKEN` for a remote agent you do not fully
control: without it, owner tools are not even registered, so the agent
cannot approve its own payments or lift the kill switch. The process
speaks plain HTTP on localhost; TLS is the tunnel/proxy's job, and a
hosted public deployment is not included. A public-tunnel connection
from ChatGPT web has not been tested end-to-end by us; the server is
proven locally with the official MCP client (`npm run test:mcp-remote`).
