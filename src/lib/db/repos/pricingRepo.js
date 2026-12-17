import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";

const pricingKv = makeKv("pricing");
const CACHE_TTL_MS = 5000;

let cache = { value: null, expiresAt: 0 };

function invalidate() {
  cache = { value: null, expiresAt: 0 };
}

export async function getUserPricing() {
  return await pricingKv.getAll();
}

export async function getPricing() {
  const now = Date.now();
  if (cache.value && cache.expiresAt > now) return cache.value;

  const userPricing = await getUserPricing();
  const { PROVIDER_PRICING } = await import("open-sse/providers/pricing.js");
  const merged = {};

  for (const [provider, models] of Object.entries(PROVIDER_PRICING)) {
    merged[provider] = { ...models };
    if (userPricing[provider]) {
      for (const [model, pricing] of Object.entries(userPricing[provider])) {
        merged[provider][model] = merged[provider][model]
          ? { ...merged[provider][model], ...pricing }
          : pricing;
      }
    }
  }

  for (const [provider, models] of Object.entries(userPricing)) {
    if (!merged[provider]) {
      merged[provider] = { ...models };
    } else {
      for (const [model, pricing] of Object.entries(models)) {
        if (!merged[provider][model]) merged[provider][model] = pricing;
      }
    }
  }

  cache = { value: merged, expiresAt: now + CACHE_TTL_MS };
  return merged;
}

export async function getPricingForModel(provider, model, provenance) {
  if (!model) return null;
  const using = (rates, method) => {
    if (provenance && rates) provenance.method = method;
    return rates;
  };
  const userPricing = await getUserPricing();
  const isNanoGpt = provider === "nanogpt" || provider === "nanogpt-payg";
  const nanoOverrides = isNanoGpt ? userPricing["nanogpt-payg"] : null;
  const override = userPricing[provider]?.[model] ?? nanoOverrides?.[model];
  if (override) return using(override, "pricing_override");
  const { getPricingForModel: resolveConst, PROVIDER_PRICING, isFreeModel, ZERO_PRICING } = await import("open-sse/providers/pricing.js");
  const staticRates = PROVIDER_PRICING[provider]?.[model];
  if (provider === "tokenharbor" && model.endsWith(":free")) return using(ZERO_PRICING, "free_model");
  if (isFreeModel(model)) return using(staticRates ?? ZERO_PRICING, staticRates ? "provider_table" : "free_model");
  if (isNanoGpt) {
    const { nanoGptPricing } = await import("open-sse/services/nanogptModels.js");
    const exact = nanoGptPricing(provider, model, null, { exactOnly: true });
    if (exact) return using(exact, "provider_catalog");
  }
  if (provider === "tokenharbor") {
    const { getTokenHarborPricing } = await import("open-sse/services/tokenHarborPricing.js");
    const live = await getTokenHarborPricing(model);
    if (live) return using(live, "provider_catalog");
  }
  if (provider === "openrouter" && model.includes("/")) {
    try {
      const { resolveOpenRouterCatalog } = await import("open-sse/services/openrouterCatalog.js");
      const { readOpenRouterPricing } = await import("@/shared/utils/openrouterPricing.js");
      const catalogModel = (await resolveOpenRouterCatalog()).find((entry) => entry?.id === model);
      const live = readOpenRouterPricing(catalogModel?.pricing);
      if (live.input !== null && live.output !== null) {
        return using({
          input: live.input,
          output: live.output,
          ...(live.cached !== null ? { cached: live.cached } : {}),
          ...(live.cacheCreation !== null ? { cache_creation: live.cacheCreation } : {}),
          ...(live.reasoning !== null ? { reasoning: live.reasoning } : {}),
        }, "provider_catalog");
      }
    } catch { /* retain static pricing when the cached catalog is unavailable */ }
  }
  const { getCatalogPricing } = await import("open-sse/providers/catalogOverride.js");
  const synced = getCatalogPricing(provider, model);
  if (synced) return using(staticRates?.service_tiers ? { ...synced, service_tiers: staticRates.service_tiers } : synced, "models_dev_catalog");
  if (staticRates) return using(staticRates, "provider_table");
  if (isNanoGpt) {
    const { nanoGptPricing } = await import("open-sse/services/nanogptModels.js");
    return using(nanoGptPricing(provider, model, nanoOverrides), "model_fallback");
  }
  return using(resolveConst(provider, model), "model_fallback");
}

// Atomic merge inside transaction (per-provider read-modify-write)
export async function updatePricing(pricingData) {
  const db = await getAdapter();
  db.transaction(() => {
    for (const [provider, models] of Object.entries(pricingData)) {
      const row = db.get(`SELECT value FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
      const current = row ? (parseJson(row.value, {}) || {}) : {};
      const merged = { ...current };
      for (const [model, pricing] of Object.entries(models)) {
        merged[model] = pricing;
      }
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES('pricing', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [provider, stringifyJson(merged)]
      );
    }
  });
  invalidate();
  return await getUserPricing();
}

export async function resetPricing(provider, model) {
  if (!provider) return await getUserPricing();
  const db = await getAdapter();
  db.transaction(() => {
    if (!model) {
      db.run(`DELETE FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
      return;
    }
    const row = db.get(`SELECT value FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
    const current = row ? (parseJson(row.value, {}) || {}) : {};
    delete current[model];
    if (Object.keys(current).length === 0) {
      db.run(`DELETE FROM kv WHERE scope = 'pricing' AND key = ?`, [provider]);
    } else {
      db.run(
        `INSERT INTO kv(scope, key, value) VALUES('pricing', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
        [provider, stringifyJson(current)]
      );
    }
  });
  invalidate();
  return await getUserPricing();
}

export async function resetAllPricing() {
  await pricingKv.clear();
  invalidate();
  return {};
}
