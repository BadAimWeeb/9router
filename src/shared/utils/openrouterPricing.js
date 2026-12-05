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
  const average = input === null || output === null ? null : (input + output) / 2;
  return { input, output, cached, cacheCreation, reasoning, average };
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
