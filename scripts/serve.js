// Tiny local demo server: serves public/index.html, exposes the live
// guard status (policy, remaining daily budget, decision history,
// pending approvals — public data only, never secrets), evaluates
// payment requests with the real policy engine, and exposes proof.json.
// No dependencies beyond Node itself. Usage: npm start  (port 4173)
// Binds to localhost only.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { evaluate, parseAmount } from "../src/policy.js";
import { requireAsset } from "../src/assets.js";

const PORT = process.env.PORT ?? 4173;
const HOST = process.env.HOST ?? "127.0.0.1";
const root = new URL("..", import.meta.url);
const MAX_BODY_BYTES = 64 * 1024;

// Load the real guard if a demo pocket exists; the page still works
// (simulator + proof) without one.
let guard = null;
try {
  const { loadGuardFromEnv } = await import("../src/mcp-tools.js");
  ({ guard } = await loadGuardFromEnv());
  await guard.reconcileHistory().catch(() => {});
} catch {
  guard = null;
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(new URL(path, root), "utf8"));
  } catch {
    return fallback;
  }
}

const server = createServer(async (req, res) => {
  const send = (status, type, body) => {
    res.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff" });
    res.end(body);
  };
  const sendJson = (status, body) => send(status, "application/json", JSON.stringify(body));

  try {
    if (req.url === "/" || req.url === "/index.html") {
      return send(200, "text/html; charset=utf-8", await readFile(new URL("public/index.html", root)));
    }

    if (req.url === "/api/proof") {
      const proof = await readJson("proof.json", null);
      return sendJson(proof ? 200 : 404, proof ?? { error: "Run npm run demo first." });
    }

    if (req.url === "/api/status") {
      if (!guard) return sendJson(404, { error: "No demo pocket yet. Run npm run demo first." });
      await guard.reconcileHistory().catch(() => {});
      return sendJson(200, {
        policy: guard.publicPolicy(),
        pending: guard.listPendingApprovals(),
        decisions: guard.listDecisions(30),
      });
    }

    if (req.url === "/api/evaluate" && req.method === "POST") {
      let body = "";
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) return sendJson(413, { error: "Request body too large." });
        body += chunk;
      }
      const input = JSON.parse(body);
      const asset = requireAsset(input.asset ?? "XLM").code;
      const policy = {
        assets: {
          [asset]: {
            perTxLimit: parseAmount(input.perTxLimit),
            dailyLimit: parseAmount(input.dailyLimit),
            approvalAbove: parseAmount(input.approvalAbove),
          },
        },
        allowlist: input.allowlist ?? [],
        killSwitch: Boolean(input.killSwitch),
      };
      const result = evaluate(
        policy,
        {
          destination: input.destination,
          asset,
          amountStroops: parseAmount(input.amount),
          at: new Date(),
        },
        (input.history ?? []).map((h) => ({
          asset,
          amountStroops: parseAmount(h.amount),
          at: h.at,
        })),
      );
      return sendJson(200, result);
    }

    return send(404, "text/plain", "Not found");
  } catch (err) {
    return sendJson(400, { error: String(err.message ?? err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`OrbitGuard demo at http://${HOST}:${PORT} (guard ${guard ? "loaded" : "not loaded — run npm run demo"})`);
});
