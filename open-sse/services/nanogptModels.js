import { PROVIDERS } from "../providers/index.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { makeKv } from "../../src/lib/db/helpers/kvStore.js";
import { getSettings } from "../../src/lib/db/repos/settingsRepo.js";

const catalog = makeKv("nanogpt");
const ttlMs = 5 * 60_000;
const caches = globalThis._nanoGptCatalog ||= {
  nanogpt: { snapshot: null, pending: null },
  "nanogpt-payg": { snapshot: null, pending: null },
};

// NanoGPT mixes USD per million (prompt/completion) with USD per thousand
// (cache and long-context rates). Internal estimates use USD per million.
function tokenRates(price) {
  if (price?.unit !== "per_million_tokens" || price.currency !== "USD" || price.note || price.request != null) return null;
  const valid = (value) => Number.isFinite(value) && value >= 0;
  if (!valid(price.prompt) || !valid(price.completion)) return null;
  function cacheRates(suffix) {
    const rates = {};
    for (const [key, field] of [["cached", "cacheReadInputPer1kTokens"], ["cache_creation", "cacheWriteInputPer1kTokens"], ["cache_creation_1h", "cacheWriteInputPer1kTokens1h"]]) {
      if (valid(price[field + suffix])) rates[key] = price[field + suffix] * 1000;
    }
    return rates;
  }
  const rates = { input: price.prompt, output: price.completion, ...cacheRates("") };
  const threshold = price.firstContextThresholdTokens ?? price.highContextThresholdTokens;
  const suffix = price.firstContextThresholdTokens != null ? "AboveFirstThreshold" : "Above200k";
  const input = price[`inputPer1kTokens${suffix}`];
  const output = price[`outputPer1kTokens${suffix}`];
  if (valid(threshold) && threshold > 0 && valid(input) && valid(output)) {
    rates.long_context = { threshold, input: input * 1000, output: output * 1000, ...cacheRates(suffix) };
  }
  return rates;
}

export function nanoGptPricing(provider, model) {
  if (provider === "nanogpt") return { input: 0, output: 0 };
  return caches[provider]?.snapshot?.models.find((entry) => entry.id === model)?.pricing ?? null;
}

function normalizeModels(payload, paid) {
  if (!Array.isArray(payload?.data)) throw new Error("Invalid NanoGPT model catalog.");
  const models = new Map();
  for (const row of payload.data) {
    const id = row?.id;
    // :thinking is a model identity. Other suffixes can select a paid route
    // or enable separate balance-funded features such as search and memory.
    if (typeof id !== "string" || !id || /\s/.test(id)) continue;
    if (!paid && !/^[^:]+(?::thinking)?$/.test(id)) continue;
    const output = row.architecture?.output_modalities;
    if (Array.isArray(output) && !output.includes("text")) continue;
    const caps = row.capabilities || {};
    const capabilities = {};
    for (const [key, value] of Object.entries({
      vision: caps.vision, reasoning: caps.reasoning ?? row.reasoning, tools: caps.tool_calling,
      pdf: caps.pdf_upload, audioInput: caps.audio_input, videoInput: caps.video_input,
    })) {
      if (typeof value === "boolean") capabilities[key] = value;
    }
    if (Number.isFinite(row.context_length) && row.context_length > 0) capabilities.contextWindow = row.context_length;
    if (Number.isFinite(row.max_output_tokens) && row.max_output_tokens > 0) capabilities.maxOutput = row.max_output_tokens;
    models.set(id, {
      id, name: row.name || id, capabilities,
      contextLength: capabilities.contextWindow, maxTokens: capabilities.maxOutput,
      isVL: capabilities.vision, isReasoning: capabilities.reasoning,
      ...(paid ? { pricing: tokenRates(row.pricing) } : {}),
    });
  }
  return [...models.values()];
}

async function refreshCatalog(provider, proxyOptions) {
  // Fetch public lists without credentials: an authenticated general catalog
  // can hide paid models. Never merge its rows into the subscription list.
  const response = await proxyAwareFetch(PROVIDERS[provider].modelsUrl, {
    headers: { Accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
  }, proxyOptions);
  if (!response.ok) throw new Error(`NanoGPT catalog returned HTTP ${response.status}.`);
  const snapshot = { models: normalizeModels(await response.json(), provider === "nanogpt-payg"), syncedAt: Date.now() };
  if (provider === "nanogpt") await catalog.set("subscription", snapshot);
  caches[provider].snapshot = snapshot;
  return snapshot;
}

// The manual list is the last successful subscription snapshot, not a user-
// editable allowlist. An empty response revokes all models. Failed automatic
// refreshes must not authorize an outdated model or overwrite the manual list.
export async function resolveNanoGptModels(provider, { forceRefresh = false, proxyOptions = null } = {}) {
  const cache = caches[provider];
  if (!forceRefresh && provider === "nanogpt") {
    const { nanoGptAutoSyncModels } = await getSettings();
    cache.snapshot ??= await catalog.get("subscription");
    if (nanoGptAutoSyncModels === false) {
      return cache.snapshot || { models: [], warning: "Select Refresh models to load the NanoGPT subscription catalog." };
    }
  }
  if (!forceRefresh && cache.snapshot?.syncedAt + ttlMs > Date.now()) return cache.snapshot;
  cache.pending ??= refreshCatalog(provider, proxyOptions).finally(() => { cache.pending = null; });
  return cache.pending;
}
