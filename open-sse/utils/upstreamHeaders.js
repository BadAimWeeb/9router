const FORWARDED = new Set(["retry-after", "x-should-retry"]);
const FORWARDED_PREFIX = "anthropic-ratelimit-";

export function upstreamResponseHeaders(headers) {
  const out = {};
  if (typeof headers?.forEach !== "function") return out;
  headers.forEach((value, name) => {
    const key = name.toLowerCase();
    if (FORWARDED.has(key) || key.startsWith(FORWARDED_PREFIX)) out[key] = value;
  });
  return out;
}

const EXACT_CACHE_COST = Object.freeze({ cost: 0, costSource: "upstream", costMethod: "exact_response_cache" });

export function upstreamCostOverride(provider, headers) {
  // Token Harbor's response cache skips inference and bills $0, even if the
  // cached payload echoes the original request's token counts or cost.
  return provider === "tokenharbor" && headers.get("x-th-cache-layer") === "exact"
    ? EXACT_CACHE_COST : null;
}
