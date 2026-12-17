import { createHash } from "node:crypto";
import tokenHarbor from "open-sse/providers/registry/tokenharbor.js";
import { readReportedContextWindow } from "open-sse/services/modelContext.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";

const TTL_MS = 5 * 60_000;
const MAX_ACCOUNTS = 128;
const cache = new Map();

async function fetchCatalog(token, proxy) {
  const response = await proxyAwareFetch(tokenHarbor.transport.validateUrl, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
  }, proxy);
  if (!response.ok) {
    return { error: `TokenHarbor model discovery failed (HTTP ${response.status}).`, status: response.status };
  }
  const { data } = await response.json();
  const models = new Map();
  for (const item of Array.isArray(data) ? data : []) {
    if (typeof item?.id !== "string" || !item.id || /\s/.test(item.id) || models.has(item.id)) continue;
    const name = item.display_name || item.name;
    const contextLength = readReportedContextWindow(item);
    models.set(item.id, {
      id: item.id, name: typeof name === "string" && name.trim() ? name : item.id,
      ...(contextLength && { contextLength, capabilities: { contextWindow: contextLength } }),
    });
  }
  return models.size ? { models: [...models.values()] } : { error: "TokenHarbor returned no usable models.", status: 502 };
}

export async function resolveTokenHarborModels(connection, { forceRefresh = false } = {}) {
  const token = connection.apiKey?.trim();
  if (!token) return { error: "A TokenHarbor API key is required.", status: 401 };
  const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  const key = createHash("sha256").update(JSON.stringify([token, proxy])).digest("hex");
  const cached = cache.get(key);
  if (cached?.pending) return cached.pending;
  if (!forceRefresh && cached?.expiresAt > Date.now()) return cached.result;

  if (!cached && cache.size >= MAX_ACCOUNTS) cache.delete(cache.keys().next().value);
  const entry = {};
  entry.pending = fetchCatalog(token, proxy)
    .catch(() => ({ error: "Could not read the TokenHarbor model catalog.", status: 502 }))
    .then(result => {
      if (cache.get(key) === entry) {
        if (result.error) cache.delete(key);
        else {
          entry.result = result;
          entry.expiresAt = Date.now() + TTL_MS;
          entry.pending = null;
        }
      }
      return result;
    });
  cache.set(key, entry);
  return entry.pending;
}
