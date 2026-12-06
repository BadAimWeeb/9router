import { createHash } from "node:crypto";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import REGISTRY from "open-sse/providers/registry/index.js";
import { readReportedContextWindow } from "open-sse/services/modelContext.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";

const catalogs = new Map(REGISTRY.filter(({ id }) => ALIBABA_CATALOG_PROVIDERS.includes(id)).map((provider) => [provider.id, {
  url: provider.transport.baseUrl.replace(/\/chat\/completions$/, "/models"),
  seeds: new Map(provider.models.map((model) => [model.id, model])),
}]));
const cache = new Map();
const TTL_MS = 5 * 60_000;
const RETRY_MS = 30_000;

function normalizeModels(payload, seeds) {
  const rows = payload?.data ?? payload?.output?.models;
  if (!Array.isArray(rows)) throw new Error("Alibaba returned an invalid model catalog.");
  const models = new Map();
  for (const row of rows) {
    const rawId = row?.id ?? row?.model;
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id || row.deprecated === true || row.is_deprecated === true || models.has(id)) continue;
    // These four gateway registrations serve chat only. Leave other modalities to their own endpoints.
    const output = row.inference_metadata?.response_modality;
    if ((Array.isArray(output) && output.length && !output.some((value) => /^text$/i.test(value)))
      || /(?:^|[-_.])(?:embed(?:ding)?|rerank(?:er)?|tts|asr|realtime|image|video)(?:$|[-_.0-9])/i.test(id)
      || id === "decision-model") continue;
    const contextWindow = readReportedContextWindow(row);
    const maxOutput = row.model_info?.max_output_tokens ?? row.max_completion_tokens;
    const capabilities = {
      ...(contextWindow ? { contextWindow } : {}),
      ...(Number.isSafeInteger(maxOutput) && maxOutput > 0 ? { maxOutput } : {}),
    };
    models.set(id, {
      ...seeds.get(id),
      ...row,
      id,
      name: row.display_name || row.name || seeds.get(id)?.name || id,
      kind: "llm",
      capabilities: Object.keys(capabilities).length ? capabilities : undefined,
    });
  }
  if (!models.size) throw new Error("Alibaba returned no chat models.");
  return [...models.values()];
}

export async function resolveAlibabaModels(connection, { forceRefresh = false } = {}) {
  const { url, seeds } = catalogs.get(connection.provider);
  const token = connection.apiKey || connection.accessToken;
  if (!token) throw Object.assign(new Error("Alibaba API key is required."), { status: 401 });
  const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  const key = createHash("sha256").update(JSON.stringify([url, token, proxy])).digest("hex");
  let entry = cache.get(key);
  if (entry?.pending) return entry.pending;
  if (!forceRefresh && entry?.expiresAt > Date.now()) {
    if (entry.error) throw entry.error;
    return entry.result;
  }
  if (!entry) {
    if (cache.size >= 128) cache.delete(cache.keys().next().value);
    entry = {};
    cache.set(key, entry);
  }
  entry.pending = (async () => {
    try {
      const response = await proxyAwareFetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      }, proxy);
      if (!response.ok) throw Object.assign(new Error(`Alibaba model catalog request failed (${response.status}).`), { status: response.status });
      entry.result = { models: normalizeModels(await response.json(), seeds) };
      entry.error = null;
      entry.expiresAt = Date.now() + TTL_MS;
      return entry.result;
    } catch (error) {
      entry.expiresAt = Date.now() + RETRY_MS;
      if (!entry.result) {
        entry.error = error;
        throw error;
      }
      entry.result = { models: entry.result.models, warning: "Could not refresh the Alibaba model catalog. Showing the last successful list." };
      return entry.result;
    } finally {
      entry.pending = null;
    }
  })();
  return entry.pending;
}
