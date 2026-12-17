export function getEffectiveCost(detail) {
  const breakdown = detail?.costBreakdown;
  if (breakdown) {
    return getCostSource(detail) === "upstream" && breakdown.billedCurrency === "USD"
      ? breakdown.billedCost : breakdown.estimatedCost;
  }
  const cost = detail?.cost ?? detail?.tokens?.cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null;
}

export function getCostSource(detail) {
  const breakdown = detail?.costBreakdown;
  if (breakdown) {
    if (detail.costSource === "estimate" || detail.tokens?.cost_source === "estimate") {
      return breakdown.estimatedCost != null ? "estimate" : null;
    }
    if (breakdown.billedCost != null && breakdown.billedCurrency === "USD") return "upstream";
    return breakdown.estimatedCost != null ? "estimate" : null;
  }
  const source = detail?.costSource ?? detail?.tokens?.cost_source ?? detail?.tokens?.costSource;
  return source === "upstream" || source === "estimate" || source === "mixed" ? source : null;
}

export function formatEffectiveCost(cost) {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return "—";
  if (cost === 0) return "$0.00";
  if (cost < 0.00000001) return `$${cost.toExponential(2)}`;
  return `$${cost.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`;
}

export function getCostSourceLabel(source) {
  if (source === "upstream") return "Billed";
  if (source === "estimate") return "Estimated";
  if (source === "mixed") return "Mixed";
  return "";
}
