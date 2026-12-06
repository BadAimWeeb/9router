function perToken(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function perMillionValue(value) {
  const number = perToken(value);
  return number === null ? null : number * 1_000_000;
}

export function readOpenRouterPricing(pricing) {
  const input = perMillionValue(pricing?.prompt);
  const output = perMillionValue(pricing?.completion);
  const cached = perMillionValue(pricing?.input_cache_read);
  const cacheCreation = perMillionValue(pricing?.input_cache_write);
  const reasoning = perMillionValue(pricing?.internal_reasoning);
  return { input, output, cached, cacheCreation, reasoning };
}

export function effectiveOpenRouterInputPrice(price, usage) {
  if (price.input === null || !usage?.promptTokens) return null;
  const writes = Math.min(usage.promptTokens, usage.cacheCreationTokens || 0);
  const reads = Math.min(usage.promptTokens - writes, usage.cachedTokens || 0);
  return ((usage.promptTokens - reads - writes) * price.input
    + reads * (price.cached ?? price.input)
    + writes * (price.cacheCreation ?? price.input)) / usage.promptTokens;
}

export function openRouterPricingForListing(pricing) {
  const clean = {};
  for (const key of ["prompt", "completion", "input_cache_read", "input_cache_write", "internal_reasoning"]) {
    const value = perToken(pricing?.[key]);
    if (value !== null) clean[key] = String(value);
  }
  return Object.keys(clean).length ? clean : null;
}

export function formatPerMillionPrice(value) {
  return value === null || value === undefined ? "—" : `$${Number(value.toFixed(6)).toString()}`;
}
