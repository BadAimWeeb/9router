const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models?output_modalities=all";
const OPENROUTER_TRANSCRIPTION_MODELS_URL = "https://openrouter.ai/api/v1/audio/transcriptions/models";
const OPENROUTER_CATALOG_TTL_MS = 5 * 60 * 1000;
const OPENROUTER_CATALOG_FAILURE_BACKOFF_MS = 30 * 1000;
const catalogCache = globalThis._openrouterCatalogCache ||= { models: null, expiresAt: 0, pending: null };
const transcriptionCatalogCache = globalThis._openrouterTranscriptionCatalogCache ||= { models: null, expiresAt: 0, pending: null };

function resetCache(cache) {
  cache.models = null;
  cache.expiresAt = 0;
  cache.pending = null;
}

export function clearOpenRouterCatalog() {
  resetCache(catalogCache);
  resetCache(transcriptionCatalogCache);
}

async function resolveCatalog(cache, url) {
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
      cache.models = data.data;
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
  return resolveCatalog(catalogCache, OPENROUTER_MODELS_URL);
}

export async function resolveOpenRouterTranscriptionModels() {
  const models = await resolveCatalog(transcriptionCatalogCache, OPENROUTER_TRANSCRIPTION_MODELS_URL);
  return models.map((model) => ({ ...model, kind: "stt" }));
}
