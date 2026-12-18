import { createHash } from "node:crypto";
import { deepRelayModelId } from "open-sse/config/connectionModelCatalog.js";
import { PROVIDERS } from "open-sse/providers/index.js";
import { getModelsByProviderId } from "open-sse/config/providerModels.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { isNonChatModel } from "@/shared/constants/models";
import { readReportedContextWindow } from "open-sse/services/modelContext.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";

const TTL_MS = 5 * 60_000;
const MAX_ACCOUNTS = 128;
const cache = new Map();

function isChatRow(provider, row) {
  if (provider === "deeprelay") return (row.modality ?? row.category) === "chat";
  if (provider === "llm7") return row.model_type === "chat";
  if (provider === "venice") return row.type === "text";
  if (provider === "vercel-ai-gateway") return row.type === "language";
  const output = row.architecture?.output_modalities;
  if (Array.isArray(output) && output.length && !output.includes("text")) return false;
  const type = row.kind || row.model_type || row.type;
  return !["embedding", "embeddings", "image", "video", "audio", "audio_to_text", "tts", "stt", "systemone"].includes(type);
}

async function fetchCatalog(provider, token, proxy) {
  const name = AI_PROVIDERS[provider].name;
  const config = PROVIDERS[provider];
  const response = await proxyAwareFetch(config.modelsUrl || config.validateUrl, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
  }, proxy);
  if (!response.ok) {
    return { error: `${name} model discovery failed (HTTP ${response.status}).`, status: response.status };
  }
  const { data } = await response.json();
  const models = new Map();
  for (const item of Array.isArray(data) ? data : []) {
    if (typeof item?.id !== "string" || !item.id || /\s/.test(item.id)) continue;
    const id = provider === "deeprelay" ? deepRelayModelId(item.id) : item.id;
    if (!id || models.has(id)) continue;
    let kind;
    if (provider === "deeprelay") {
      if (item.status && item.status !== "active") continue;
      const modality = item.modality ?? item.category;
      if (["image", "video", "embedding"].includes(modality)) kind = modality;
    } else if (provider === "tokenharbor") {
      if (item.status && item.status !== "active") continue;
      const output = item.architecture?.output_modalities;
      const type = item.kind || item.model_type || item.type || item.modality || item.category;
      if (Array.isArray(output) && output.length ? output.includes("image") && !output.includes("text") : type === "image") {
        kind = "image";
      }
    }
    if (!kind && (!isChatRow(provider, item) || isNonChatModel(provider, id))) continue;
    const label = item.display_name || item.name;
    const contextLength = readReportedContextWindow(item) ?? readReportedContextWindow(item.context_window && { context_length: item.context_window.tokens });
    const imageEdit = provider === "deeprelay" && kind === "image" &&
      Array.isArray(item.supported_parameters) && item.supported_parameters.includes("image");
    models.set(id, {
      id, name: typeof label === "string" && label.trim() ? label : id,
      ...(kind && { kind }),
      ...(provider === "deeprelay" && !kind && item.web_search === true && { webSearch: true }),
      ...(provider === "deeprelay" && !kind && item.pricing?.batch?.eligible === true && { batchEligible: true }),
      ...(contextLength && { contextLength }),
      ...((contextLength || imageEdit) && { capabilities: {
        ...(contextLength && { contextWindow: contextLength }),
        ...(imageEdit && { imageEdit: true }),
      } }),
    });
  }
  if (!models.size) return { error: `${name} returned no usable models.`, status: 502 };
  // A live chat catalog must not hide existing dedicated media models.
  return { models: [...models.values(), ...getModelsByProviderId(provider).filter(model => model.kind && model.kind !== "llm")] };
}

export async function resolveConnectionModelCatalog(connection, { forceRefresh = false } = {}) {
  const { provider } = connection;
  const name = AI_PROVIDERS[provider].name;
  const token = (connection.apiKey || connection.accessToken)?.trim();
  if (!token) return { error: `An API key for ${name} is required.`, status: 401 };
  const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  const key = createHash("sha256").update(JSON.stringify([provider, token, proxy])).digest("hex");
  const cached = cache.get(key);
  if (cached?.pending) return cached.pending;
  if (!forceRefresh && cached?.expiresAt > Date.now()) return cached.result;

  if (!cached && cache.size >= MAX_ACCOUNTS) cache.delete(cache.keys().next().value);
  const entry = {};
  entry.pending = fetchCatalog(provider, token, proxy)
    .catch(() => ({ error: `Could not read the ${name} model catalog.`, status: 502 }))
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
