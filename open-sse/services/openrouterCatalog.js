import { isOpenRouterRerankModel } from "./openrouterCapabilities.js";

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models?output_modalities=all";
const OPENROUTER_TRANSCRIPTION_MODELS_URL = "https://openrouter.ai/api/v1/audio/transcriptions/models";
const OPENROUTER_RERANK_MODELS_URL = "https://openrouter.ai/api/v1/rerank/models";
const OPENROUTER_CATALOG_TTL_MS = 5 * 60 * 1000;
const OPENROUTER_CATALOG_FAILURE_BACKOFF_MS = 30 * 1000;
const catalogCache = globalThis._openrouterCatalogCache ||= { models: null, expiresAt: 0, pending: null };
const transcriptionCatalogCache = globalThis._openrouterTranscriptionCatalogCache ||= { models: null, expiresAt: 0, pending: null };
const rerankCatalogCache = globalThis._openrouterRerankCatalogCache ||= { models: null, expiresAt: 0, pending: null };

function resetCache(cache) {
  cache.models = null;
  cache.expiresAt = 0;
  cache.pending = null;
}

export function clearOpenRouterCatalog() {
  resetCache(catalogCache);
  resetCache(transcriptionCatalogCache);
  resetCache(rerankCatalogCache);
}

async function resolveCatalog(cache, url, transform) {
  if (cache.models && cache.expiresAt > Date.now()) return cache.models;
  if (cache.pending) return cache.pending;

  cache.pending = (async () => {
    try {
      const response = await fetch(url, {
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`OpenRouter catalog returned HTTP ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data?.data)) throw new Error("OpenRouter catalog returned an invalid response");
      cache.models = transform ? transform(data.data) : data.data;
      cache.expiresAt = Date.now() + OPENROUTER_CATALOG_TTL_MS;
      return cache.models;
    } catch (error) {
      if (cache.models) {
        cache.expiresAt = Date.now() + OPENROUTER_CATALOG_FAILURE_BACKOFF_MS;
        return cache.models;
      }
      throw error;
    } finally {
      cache.pending = null;
    }
  })();
  return cache.pending;
}

export function resolveOpenRouterCatalog() {
  return resolveModelPools().then(({ regular }) => regular);
}

export function resolveOpenRouterBatchCatalog() {
  return resolveModelPools().then(({ batch }) => batch);
}

function resolveModelPools() {
  return resolveCatalog(catalogCache, OPENROUTER_MODELS_URL, (models) => {
    const regular = [];
    const batch = [];
    for (const model of models) {
      if (isOpenRouterRerankModel(model)) continue;
      (typeof model?.id === "string" && model.id.endsWith(":batch") ? batch : regular).push(model);
    }
    return { regular, batch };
  });
}

export async function resolveOpenRouterTranscriptionModels() {
  const models = await resolveCatalog(transcriptionCatalogCache, OPENROUTER_TRANSCRIPTION_MODELS_URL);
  return models.map((model) => ({ ...model, kind: "stt" }));
}

export function resolveOpenRouterRerankModels() {
  return resolveCatalog(rerankCatalogCache, OPENROUTER_RERANK_MODELS_URL, models => models
    .filter(model => typeof model?.id === "string" && model.id)
    .map(model => ({ ...model, name: model.display_name || model.name || model.id, kind: "rerank" })));
}
