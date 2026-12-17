import { proxyAwareFetch } from "../utils/proxyFetch.js";

const MODEL_PAGES = "https://tokenharbor.ai/models/";
const cache = new Map();
const SUCCESS_TTL = 60 * 60_000;
const FAILURE_TTL = 60_000;
const MAX_MODELS = 256;

function readPriceOffer(html, model) {
  for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)) {
    let graph;
    try { graph = JSON.parse(json)?.["@graph"]; } catch { continue; }
    if (!Array.isArray(graph)) continue;
    for (const product of graph) {
      if (product?.["@type"] !== "Product" || typeof product.url !== "string"
        || !product.url.startsWith(MODEL_PAGES)) continue;
      if (decodeURIComponent(product.url.slice(MODEL_PAGES.length)) !== model) continue;
      const specs = product.offers?.priceSpecification;
      if (!Array.isArray(specs)) continue;
      const rate = name => specs.find(spec => spec?.name === name && spec.priceCurrency === "USD"
        && spec.referenceQuantity?.value === 1_000_000 && Number.isFinite(spec.price) && spec.price >= 0)?.price;
      const input = rate("Input tokens");
      const output = rate("Output tokens");
      if (input !== undefined && output !== undefined) return { input, output };
    }
  }
  return null;
}

function readPageRates(html, model) {
  const rates = readPriceOffer(html, model);
  if (!rates) return null;
  // The Product offer has base rates only. The model's overview lists cache
  // prices, and the summary lists whole-request rates for longer contexts.
  const cacheFields = { "Cache hit": "cached", "Cache write": "cache_creation", "1-hour cache write": "cache_creation_1h" };
  for (const [, label, price] of html.matchAll(/>(Cache hit|Cache write|1-hour cache write)<\/span>\s*<span[^>]*>\$([\d.]+) \/ 1M tokens</g)) {
    if (Number.isFinite(Number(price))) rates[cacheFields[label]] = Number(price);
  }
  const tiers = [];
  for (const [, over, limit, input, output, cached, write] of html.matchAll(/>(?:(Over) )?(\d+)K(?:-\d+K|\+)? tokens: \$(\d+(?:\.\d+)?) in \u00b7 \$(\d+(?:\.\d+)?) out(?: \u00b7 \$(\d+(?:\.\d+)?) cache hit)?(?: \u00b7 \$(\d+(?:\.\d+)?) cache write)?</g)) {
    tiers.push({
      minInputTokens: Number(limit) * 1000 + (over ? 1 : 0), input: Number(input), output: Number(output),
      ...(cached !== undefined && { cached: Number(cached) }),
      ...(write !== undefined && { cache_creation: Number(write) }),
    });
  }
  if (tiers.length) rates.context_tiers = tiers.sort((a, b) => b.minInputTokens - a.minInputTokens);
  return rates;
}

export async function getTokenHarborPricing(model) {
  // Only fetch fixed-origin model pages, never a caller-supplied URL.
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._:/-]{0,255}$/.test(model)) return null;
  const cached = cache.get(model);
  if (cached?.pending) return cached.pending;
  if (cached?.expiresAt > Date.now()) return cached.rates;
  if (!cached && cache.size >= MAX_MODELS) cache.delete(cache.keys().next().value);
  const entry = {};
  entry.pending = (async () => {
    let rates = null;
    try {
      const response = await proxyAwareFetch(MODEL_PAGES + encodeURIComponent(model), {
        headers: { Accept: "text/html" }, redirect: "error", signal: AbortSignal.timeout(3000),
      });
      if (response.ok) rates = readPageRates(await response.text(), model);
    } catch { /* Keep the existing pricing fallback when the public page is unavailable. */ }
    entry.rates = rates;
    entry.expiresAt = Date.now() + (rates ? SUCCESS_TTL : FAILURE_TTL);
    entry.pending = null;
    return rates;
  })();
  cache.set(model, entry);
  return entry.pending;
}
