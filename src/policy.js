// OrbitGuard policy engine.
//
// Pure functions, no network, no keys. Amounts are integer minor units
// (1 unit = 10,000,000 minor units for both XLM stroops and Stellar
// USDC, which also uses 7 decimals) handled as BigInt so limits never
// suffer floating-point drift.
//
// Limits are PER ASSET: spending XLM never consumes the USDC budget and
// vice versa, and an asset with no configured limits is denied. A
// policy is plain data set by the pocket owner:
// {
//   assets: {
//     XLM:  { perTxLimit, dailyLimit, approvalAbove },  // BigInt minor units
//     USDC: { perTxLimit, dailyLimit, approvalAbove },
//   },
//   allowlist:  string[] destination public keys (empty = any)
//   killSwitch: boolean  true = guard refuses everything
// }
//
// Legacy single-asset policies ({ perTxLimitStroops, ... }) are still
// accepted and treated as the XLM limits, so old configs and tests
// keep working.
//
// A request is { destination, amountStroops, asset, at }.
// History entries are { amountStroops, asset, at } (asset defaults XLM).
//
// The decision is one of:
//   "allow"           guard co-signs with the agent/child key
//   "needs_approval"  only the owner key may authorize this payment
//   "deny"            nobody co-signs; the payment cannot reach threshold

export const STROOPS_PER_UNIT = 10_000_000n;
export const STROOPS_PER_XLM = STROOPS_PER_UNIT;

/** Parse a decimal amount string like "5" or "0.25" into minor units. */
export function parseAmount(value) {
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
  if (!match) throw new Error(`Invalid amount: ${value}`);
  const whole = BigInt(match[1]) * STROOPS_PER_UNIT;
  const frac = BigInt((match[2] ?? "").padEnd(7, "0") || "0");
  return whole + frac;
}

/** Format minor units (BigInt) as a decimal string. */
export function formatAmount(minor) {
  const value = BigInt(minor);
  const whole = value / STROOPS_PER_UNIT;
  const frac = (value % STROOPS_PER_UNIT).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

// Backwards-compatible XLM names.
export const xlmToStroops = parseAmount;
export const stroopsToXlm = formatAmount;

function sameUtcDay(a, b) {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

/** Total minor units of `asset` already spent on the UTC day of `at`. */
export function spentOnDay(history, at, asset = "XLM") {
  let total = 0n;
  for (const entry of history) {
    if ((entry.asset ?? "XLM") !== asset) continue;
    if (sameUtcDay(new Date(entry.at), at)) total += BigInt(entry.amountStroops);
  }
  return total;
}

/** Limits for one asset, honouring the legacy single-asset shape. */
export function assetLimits(policy, asset = "XLM") {
  if (policy.assets?.[asset]) return policy.assets[asset];
  if (asset === "XLM" && policy.perTxLimitStroops !== undefined) {
    return {
      perTxLimit: policy.perTxLimitStroops,
      dailyLimit: policy.dailyLimitStroops,
      approvalAbove: policy.approvalAboveStroops,
    };
  }
  return null;
}

export function evaluate(policy, request, history = []) {
  const asset = request.asset ?? "XLM";
  const amount = BigInt(request.amountStroops);
  const at = request.at instanceof Date ? request.at : new Date(request.at);
  const reasons = [];

  if (amount <= 0n) {
    return { decision: "deny", reasons: ["Amount must be greater than zero."] };
  }
  if (policy.killSwitch) {
    return { decision: "deny", reasons: ["Kill switch is on: the guard refuses to co-sign anything."] };
  }
  const limits = assetLimits(policy, asset);
  if (!limits) {
    return {
      decision: "deny",
      reasons: [`No spending limits are configured for ${asset}; the owner has not enabled this asset.`],
    };
  }
  if (policy.allowlist?.length && !policy.allowlist.includes(request.destination)) {
    return {
      decision: "deny",
      reasons: ["Destination is not on the owner's allowlist."],
    };
  }
  if (amount > BigInt(limits.perTxLimit)) {
    return {
      decision: "deny",
      reasons: [
        `Amount ${formatAmount(amount)} ${asset} exceeds the per-transaction limit of ${formatAmount(limits.perTxLimit)} ${asset}.`,
      ],
    };
  }

  const spent = spentOnDay(history, at, asset);
  if (spent + amount > BigInt(limits.dailyLimit)) {
    return {
      decision: "deny",
      reasons: [
        `Daily ${asset} limit would be exceeded: ${formatAmount(spent)} ${asset} already spent today, limit is ${formatAmount(limits.dailyLimit)} ${asset}.`,
      ],
    };
  }

  if (amount > BigInt(limits.approvalAbove)) {
    reasons.push(
      `Amount ${formatAmount(amount)} ${asset} is above the approval threshold of ${formatAmount(limits.approvalAbove)} ${asset}: owner approval required.`,
    );
    return { decision: "needs_approval", reasons };
  }

  reasons.push("Within per-transaction and daily limits, destination allowed.");
  return { decision: "allow", reasons };
}
