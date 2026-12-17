// Supported assets — a closed registry, deliberately.
//
// The guard only ever co-signs payments in assets listed here. There is
// no way for a caller to supply an issuer: "USDC" always means Circle's
// official testnet USDC below, so a look-alike token with the same code
// from a different issuer can never be substituted to bypass limits.
//
// Testnet USDC issuer verified against official docs (18 Dec 2026):
//   https://developers.stellar.org/docs/build/agentic-payments/x402
//   https://developers.circle.com/stablecoins/quickstarts/transfer-usdc-stellar
// Both list GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5.

export const ASSETS = {
  XLM: { code: "XLM", issuer: null, native: true, label: "XLM (native, testnet)" },
  USDC: {
    code: "USDC",
    issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    native: false,
    label: "USDC (Circle testnet issuer)",
  },
};

export const ASSET_CODES = Object.keys(ASSETS);

/** Resolve an asset code to its registry entry, or throw. */
export function requireAsset(code) {
  const asset = ASSETS[code ?? "XLM"];
  if (!asset) {
    throw new Error(`Unsupported asset: ${code}. Supported: ${ASSET_CODES.join(", ")}.`);
  }
  return asset;
}
