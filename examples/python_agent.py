#!/usr/bin/env python3
"""Call OrbitGuard's remote MCP server from Python (stdlib only).

Usage:
  ORBITGUARD_REMOTE_TOKEN=... python3 examples/python_agent.py \
      --destination G... --amount 1 --asset XLM
  python3 examples/python_agent.py --dry-run   # print payloads, no network

It asks the guard to *check* a payment first and only requests it when
the check allows. The bearer token comes from the environment, never
from argv, and is never printed.
"""
import argparse
import json
import os
import sys
import urllib.request
import uuid


def rpc(url, token, method, params, request_id):
    payload = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode(),
        headers={
            "content-type": "application/json",
            "accept": "application/json, text/event-stream",
            "authorization": f"Bearer {token}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as res:  # noqa: S310 - operator-supplied URL
        body = res.read().decode()
    # Streamable HTTP may answer as JSON or as an SSE frame.
    for line in body.splitlines():
        if line.startswith("data:"):
            return json.loads(line[5:].strip())
    return json.loads(body)


def tool_text(result):
    return json.loads(result["result"]["content"][0]["text"])


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--url", default=os.environ.get("ORBITGUARD_MCP_URL", "http://127.0.0.1:4174/mcp"))
    ap.add_argument("--destination", default="")
    ap.add_argument("--amount", default="1")
    ap.add_argument("--asset", default="XLM", choices=["XLM", "USDC"])
    ap.add_argument("--dry-run", action="store_true", help="print the JSON-RPC payloads and exit")
    args = ap.parse_args()

    calls = [
        ("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                        "clientInfo": {"name": "orbitguard-python-example", "version": "0.3.0"}}),
        ("tools/call", {"name": "check_payment",
                        "arguments": {"destination": args.destination, "amount": args.amount,
                                      "asset": args.asset}}),
    ]
    if args.dry_run:
        for i, (method, params) in enumerate(calls, 1):
            print(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params}))
        return 0

    token = os.environ.get("ORBITGUARD_REMOTE_TOKEN", "")
    if not token:
        print("Set ORBITGUARD_REMOTE_TOKEN in the environment.", file=sys.stderr)
        return 2
    if not args.destination:
        print("--destination is required unless --dry-run.", file=sys.stderr)
        return 2

    rpc(args.url, token, *calls[0], 1)
    checked = tool_text(rpc(args.url, token, *calls[1], 2))
    print("check:", json.dumps(checked))
    if checked.get("decision") != "allow":
        print("Guard did not allow this payment; not requesting it.")
        return 0
    paid = tool_text(rpc(args.url, token, "tools/call", {
        "name": "request_payment",
        "arguments": {"destination": args.destination, "amount": args.amount,
                      "asset": args.asset, "requestId": str(uuid.uuid4())},
    }, 3))
    print("request:", json.dumps(paid))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
