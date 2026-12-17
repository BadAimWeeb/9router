import { getPricingForModel, PROVIDER_PRICING } from "../providers/pricing.js";
import { PROVIDERS, PROVIDER_MEDIA } from "../providers/index.js";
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

// Keep price matching independent of model authorization. A catalog refresh
// replaces its snapshot, so an old index cannot outlive its rates.
const priceIndexes = new WeakMap();
const priceName = name => name.toLowerCase().replace(/[\s_-]+/g, "");

function priceIndex(snapshot) {
  if (!snapshot) return null;
  if (priceIndexes.has(snapshot)) return priceIndexes.get(snapshot);
  const ids = new Map();
  const names = new Map();
  for (const row of snapshot.models) {
    ids.set(row.id.toLowerCase(), row);
    if (!row.pricing) continue;
    for (const value of [row.id.split("/").pop(), row.name]) {
      const key = priceName(value);
      if (!names.has(key)) names.set(key, row);
      else if (names.get(key) !== row) names.set(key, null);
    }
  }
  const index = { ids, names, missingPrices: snapshot.models.some(row => !row.pricing) };
  priceIndexes.set(snapshot, index);
  return index;
}

export function nanoGptPricing(provider, model, overrides, { exactOnly = false } = {}) {
  const id = model.toLowerCase();
  const snapshot = caches["nanogpt-payg"].snapshot;
  const paid = provider === "nanogpt-payg" || snapshot?.syncedAt + ttlMs > Date.now() ? priceIndex(snapshot) : null;
  const own = provider === "nanogpt" ? priceIndex(caches.nanogpt.snapshot) : paid;
  const row = own?.ids.get(id);
  // The detailed subscription catalog also publishes USD list prices, so a
  // Pro-only installation doesn't need a second request or a PAYG credential.
  const exact = overrides?.[model] ?? paid?.ids.get(id)?.pricing ?? row?.pricing;
  if (exact) return exact;
  if (exactOnly) return null;
  const base = id.split("/").pop();
  for (const value of [row?.name, base]) {
    if (!value) continue;
    const key = priceName(value);
    const match = paid?.names.get(key) ?? own?.names.get(key);
    if (match) return overrides?.[match.id] ?? match.pricing;
  }
  const canonical = base.replace(/:thinking$/, "");
  const vendor = id.split("/", 1)[0];
  const prices = PROVIDER_PRICING[vendor];
  const named = prices && Object.keys(prices).find(key => key.toLowerCase() === canonical);
  return named ? prices[named] : getPricingForModel(provider, canonical);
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
      pricing: tokenRates(row.pricing),
      // Batch rows must target an endpoint the model lists (PAYG balance only).
      ...(caps.batch_api === true && Array.isArray(row.supported_batch_endpoints) && {
        batchEndpoints: row.supported_batch_endpoints.filter(path => typeof path === "string"),
      }),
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
      if (!cache.snapshot) return { models: [], warning: "Select Refresh models to load the NanoGPT subscription catalog." };
      return withSubscriptionPrices(cache.snapshot, proxyOptions);
    }
  }
  if (!forceRefresh && cache.snapshot?.syncedAt + ttlMs > Date.now()) {
    return provider === "nanogpt" ? withSubscriptionPrices(cache.snapshot, proxyOptions) : cache.snapshot;
  }
  cache.pending ??= refreshCatalog(provider, proxyOptions).finally(() => { cache.pending = null; });
  return provider === "nanogpt" ? withSubscriptionPrices(await cache.pending, proxyOptions) : cache.pending;
}

// Older pinned subscription lists have no price fields. Look up prices only;
// a missing or failed price feed must never grant or revoke model access.
async function withSubscriptionPrices(snapshot, proxyOptions) {
  const index = priceIndex(snapshot);
  if (index.missingPrices && !(index.retryAfter > Date.now())) {
    try {
      await resolveNanoGptModels("nanogpt-payg", { proxyOptions });
    } catch {
      index.retryAfter = Date.now() + ttlMs;
    }
  }
  return snapshot;
}

// Media catalogs are separate lists: /models?detailed=true has text rows only.
// Each kind reads registry `${kind}Config.modelsUrl`; Pro lists only what its
// subscription includes (images, decisions). A provider without the config
// does not offer the kind.
const mediaCaches = globalThis._nanoGptMediaCatalog ||= new Map();
const outputs = row => Array.isArray(row?.architecture?.output_modalities) ? row.architecture.output_modalities : [];
const imageSizeKey = size => String(size ?? "").trim().toLowerCase().replace("*", "x");

// Size keys appear as both 1024x1024 and 1024*1024. Token-billed models
// ("billing": "actual_usage") list only tiers, so no flat estimate applies.
function perImageRates(pricing) {
  if (pricing?.currency !== "USD" || pricing.billing === "actual_usage" || !pricing.per_image || typeof pricing.per_image !== "object") return null;
  const rates = {};
  for (const [size, value] of Object.entries(pricing.per_image)) {
    if (Number.isFinite(value) && value >= 0) rates[imageSizeKey(size)] = value;
  }
  return Object.keys(rates).length ? rates : null;
}

const strings = value => Array.isArray(value) ? value.filter(item => typeof item === "string") : undefined;

// accepts: which catalog rows belong to the kind (the TTS list also carries
// music and audio-processing models). extra: kind-specific fields.
const MEDIA_KINDS = {
  image: {
    accepts: row => (row.category === "image" || outputs(row).includes("image")) &&
      (!Array.isArray(row.architecture?.input_modalities) || row.architecture.input_modalities.includes("text")),
    extra: row => ({ sizes: strings(row.supported_parameters?.resolutions), perImage: perImageRates(row.pricing), params: ["n", "size", "response_format"] }),
  },
  systemone: { accepts: row => outputs(row).includes("decisions") },
  embedding: {
    accepts: () => true,
    extra: row => ({ dimensions: row.dimensions, supportsDimensions: row.supports_dimensions === true,
      inputTypes: strings(row.input_types), batchEndpoints: strings(row.supported_batch_endpoints) }),
  },
  tts: {
    accepts: row => row.capabilities?.text_to_speech === true || row.category === "audio_tts",
    extra: row => ({ voices: strings(row.supported_parameters?.voices) }),
  },
  stt: { accepts: row => row.capabilities?.speech_to_text === true || row.category === "audio_stt", extra: () => ({ params: ["language"] }) },
  video: {
    accepts: row => (row.category === "video" || outputs(row).includes("video")) &&
      (!Array.isArray(row.supported_tasks) || row.supported_tasks.includes("generate")),
    extra: row => ({ params: row.architecture?.input_modalities?.includes("image") ? ["image"] : [],
      requiresImage: Array.isArray(row.architecture?.input_modalities) &&
        !row.architecture.input_modalities.includes("text") && row.architecture.input_modalities.includes("image") }),
  },
};

function normalizeMediaModels(kind, payload) {
  if (!Array.isArray(payload?.data)) throw new Error(`Invalid NanoGPT ${kind} catalog.`);
  const { accepts, extra } = MEDIA_KINDS[kind];
  const models = new Map();
  for (const row of payload.data) {
    const id = row?.id;
    if (typeof id !== "string" || !id || /\s/.test(id) || !accepts(row)) continue;
    const fields = extra ? Object.fromEntries(Object.entries(extra(row)).filter(([, value]) => value !== undefined)) : {};
    // listedPricing is NanoGPT's raw per-kind price object (per_image,
    // per_thousand_chars, per_minute, per_million_tokens, video tiers...).
    models.set(id, { id, name: row.name || id, kind, type: kind, listedPricing: row.pricing ?? null, ...fields });
  }
  return [...models.values()];
}

export function nanoGptMediaKinds(provider) {
  return Object.keys(MEDIA_KINDS).filter(kind => PROVIDER_MEDIA[provider]?.[`${kind}Config`]?.modelsUrl);
}

// Returns { models, syncedAt }. Throws (status 400) when the provider doesn't
// offer the kind, or when the public list can't be read: callers fail closed.
export async function resolveNanoGptMediaModels(provider, kind, { forceRefresh = false, proxyOptions = null } = {}) {
  const url = MEDIA_KINDS[kind] && PROVIDER_MEDIA[provider]?.[`${kind}Config`]?.modelsUrl;
  if (!url) throw Object.assign(new Error(`NanoGPT ${provider === "nanogpt" ? "Pro" : "Pay-As-You-Go"} does not offer ${kind}.`), { status: 400 });
  const key = `${provider}:${kind}`;
  if (!mediaCaches.has(key)) mediaCaches.set(key, { snapshot: null, pending: null });
  const cache = mediaCaches.get(key);
  if (!forceRefresh && cache.snapshot?.syncedAt + ttlMs > Date.now()) return cache.snapshot;
  cache.pending ??= (async () => {
    // Public lists: fetch without credentials, like the chat catalog.
    const response = await proxyAwareFetch(url, {
      headers: { Accept: "application/json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
    }, proxyOptions);
    if (!response.ok) throw new Error(`NanoGPT ${kind} catalog returned HTTP ${response.status}.`);
    cache.snapshot = { models: normalizeMediaModels(kind, await response.json()), syncedAt: Date.now() };
    return cache.snapshot;
  })().finally(() => { cache.pending = null; });
  return cache.pending;
}

// Last fetched catalog row, without a request (for cost estimates).
export function nanoGptMediaModel(provider, kind, model) {
  return mediaCaches.get(`${provider}:${kind}`)?.snapshot?.models.find(entry => entry.id === model) || null;
}

export const resolveNanoGptImageModels = (provider, options) => resolveNanoGptMediaModels(provider, "image", options);

// Listed USD price for one image at this size, or null when unknown.
export function nanoGptImagePrice(provider, model, size) {
  const price = nanoGptMediaModel(provider, "image", model)?.perImage?.[imageSizeKey(size)];
  return Number.isFinite(price) ? price : null;
}
