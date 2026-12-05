const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const OPENROUTER_CATALOG_TTL_MS = 5 * 60 * 1000;
const OPENROUTER_CATALOG_FAILURE_BACKOFF_MS = 30 * 1000;
const catalogCache = globalThis._openrouterCatalogCache ||= {
  models: null,
  expiresAt: 0,
  pending: null,
};

export function clearOpenRouterCatalog() {
  catalogCache.models = null;
  catalogCache.expiresAt = 0;
  catalogCache.pending = null;
}

export async function resolveOpenRouterCatalog() {
  if (catalogCache.models && catalogCache.expiresAt > Date.now()) return catalogCache.models;
  if (catalogCache.pending) return catalogCache.pending;

  catalogCache.pending = (async () => {
    try {
      const response = await fetch(OPENROUTER_MODELS_URL, {
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`OpenRouter catalog returned HTTP ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data?.data)) throw new Error("OpenRouter catalog returned an invalid response");
      catalogCache.models = data.data;
      catalogCache.expiresAt = Date.now() + OPENROUTER_CATALOG_TTL_MS;
      return catalogCache.models;
    } catch (error) {
      if (catalogCache.models) {
        catalogCache.expiresAt = Date.now() + OPENROUTER_CATALOG_FAILURE_BACKOFF_MS;
        return catalogCache.models;
      }
      throw error;
    } finally {
      catalogCache.pending = null;
    }
  })();
  return catalogCache.pending;
}
