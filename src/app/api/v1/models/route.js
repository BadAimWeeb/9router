import { sailTierInfo } from "open-sse/config/sail.js";
import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS, getModelKind, isNonChatModel } from "@/shared/constants/models";
import {
  ALIAS_TO_ID,
  AI_PROVIDERS,
  FREE_PROVIDERS,
  getProviderAlias,
  isAnthropicCompatibleProvider,
  isCustomSystemoneProvider,
  isOpenAICompatibleProvider,
} from "@/shared/constants/providers";
import { getProviderConnections, getCombos, getCustomModels, getModelAliases } from "@/lib/localDb";
import { readProviderCatalogs } from "@/lib/db/repos/connectionsRepo.js";
import { activeCatalogProviders, catalogModelsByProvider, selectCatalogAccount, supportsSharedCatalog } from "@/shared/utils/selectableModels";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { getKeyAccessContext, filterModelsListForKey } from "@/sse/services/keyAccess.js";
import { resolveKiroModels } from "open-sse/services/kiroModels.js";
import { resolveKimchiModels } from "open-sse/services/kimchiModels.js";
import { resolveQoderModels, routableQoderModels } from "open-sse/services/qoderModels.js";
import { resolveCopilotModels } from "open-sse/services/copilotModels.js";
import { resolveClinepassModels, resolveClineModels } from "open-sse/services/clinepassModels.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { resolveZedModels } from "open-sse/shared/zedAuth.js";
import { resolveCommandCodeModels } from "open-sse/services/commandcodeModels.js";
import { resolveMiniMaxModels } from "open-sse/services/minimaxModels.js";
import { resolveCodeBuddyModels } from "open-sse/services/codebuddyModels.js";
import { installCodeBuddyMetadataSource } from "open-sse/providers/codebuddyMetadataOverride.js";
import { updateProviderCredentials } from "@/sse/services/tokenRefresh";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { capabilitiesFromServiceKind, getCapabilitiesForModel, aggregateComboCapabilities } from "open-sse/providers/capabilities.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { modelCompaction } from "open-sse/providers/compaction.js";
import { modelVideoRead } from "open-sse/providers/videoRead.js";
import { hostedVideoAvailable } from "@/sse/handlers/hostedVideo.js";
import { getSettings } from "@/lib/db/repos/settingsRepo.js";
import { getAzureDeploymentPool } from "open-sse/providers/azureDeployment.js";
import { resolveCohereModels } from "open-sse/services/cohereModels.js";
import { resolveInferenceNetModels } from "@/lib/inferenceNetModels.js";
import { CONNECTION_MODEL_CATALOG_PROVIDERS } from "open-sse/config/connectionModelCatalog.js";
import { resolveConnectionModelCatalog } from "@/lib/connectionModelCatalog.js";
import { resolvePollinationsModels } from "open-sse/services/pollinationsModels.js";
import { nanoGptMediaKinds, nanoGptPricing, resolveNanoGptMediaModels, resolveNanoGptModels } from "open-sse/services/nanogptModels.js";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";
import { readReportedContextWindow, readOpenRouterContextWindow } from "open-sse/services/modelContext.js";
import { resolveOpenRouterCatalog, resolveOpenRouterRerankModels } from "open-sse/services/openrouterCatalog.js";
import { openRouterPricingForListing } from "@/shared/utils/openrouterPricing.js";
import { getUserPricing } from "@/lib/db/repos/pricingRepo.js";
import { getModelDisplayNames } from "@/lib/db/repos/aliasRepo.js";
import { getPricingForModel as getStaticPricingForModel, PROVIDER_PRICING } from "open-sse/providers/pricing.js";
import { getCatalogPricing } from "open-sse/providers/catalogOverride.js";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { resolveAlibabaModels, resolveAlibabaStudioModelCatalog } from "@/lib/alibabaModels.js";
import { ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_PROVIDER, formatAlibabaStudioModel, getAlibabaStudioRegion, splitAlibabaStudioModel } from "open-sse/config/alibabaStudio.js";

// Qoder shares one live resolver across intl (qoder) and CN (qoder-cn); the
// credentials carry the provider id so qoderModels picks the right region's
// catalog endpoint.
async function resolveQoderLiveModels(conn, provider) {
  const result = await resolveQoderModels({
    provider,
    accessToken: conn.accessToken,
    // PAT (pt-...) connections keep the token in apiKey; without it the live
    // catalog silently fails and /v1/models falls back to the static list.
    apiKey: conn.apiKey,
    refreshToken: conn.refreshToken,
    email: conn.email,
    displayName: conn.displayName,
    providerSpecificData: conn.providerSpecificData || {}
  });
  // Visible + hidden (enable:false) catalog keys — chat routes all of them.
  const models = routableQoderModels(result);
  if (!models.length) return null;
  return { models: models.map((m) => ({ id: m.id, name: m.name })) };
}

// Combo seats use UI aliases; the model registry also has transport aliases.
// Capability overrides and catalog limits are keyed by provider id.
const ALIAS_TO_PROVIDER_ID = {
  ...Object.fromEntries(
    Object.entries(PROVIDER_ID_TO_ALIAS).map(([id, alias]) => [alias, id])
  ),
  ...ALIAS_TO_ID,
};

function comboSeatCapabilities(seat, customCapabilities = null) {
  const slash = seat.indexOf("/");
  if (slash <= 0) return null;
  const alias = seat.slice(0, slash);
  // Strip a trailing thinking-level override like "(max)" or "(high)" before the
  // capability lookup — it is not part of the model id. Otherwise the lookup
  // misses the provider-scoped catalog entry and falls through to a default.
  const model = seat.slice(slash + 1).replace(/\([^()]+\)\s*$/, "").trim();
  const capabilities = getCapabilitiesForModel(ALIAS_TO_PROVIDER_ID[alias] || alias, model);
  const custom = customCapabilities?.get(`${alias}/${model}`);
  return custom ? { ...capabilities, ...custom } : capabilities;
}

const OPENCODE_CACHE_TTL_MS = 5 * 60 * 1000;
const OPENCODE_ERROR_TTL_MS = 30 * 1000;
const OPENCODE_FETCH_TIMEOUT_MS = 4000;
let opencodeModelsCache = { result: null, expiresAt: 0 };
let opencodeModelsInflight = null;

export function resetOpencodeModelsCache() {
  opencodeModelsCache = { result: null, expiresAt: 0 };
  opencodeModelsInflight = null;
}

async function fetchOpencodeLiveModels() {
  const now = Date.now();
  if (opencodeModelsCache.expiresAt > now) {
    return opencodeModelsCache.result;
  }
  if (opencodeModelsInflight) return opencodeModelsInflight;

  opencodeModelsInflight = (async () => {
    try {
      const res = await fetch("https://opencode.ai/zen/v1/models", {
        headers: { "x-opencode-client": "desktop" },
        cache: "no-store",
        signal: AbortSignal.timeout(OPENCODE_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        opencodeModelsCache = { result: opencodeModelsCache.result, expiresAt: Date.now() + OPENCODE_ERROR_TTL_MS };
        return opencodeModelsCache.result;
      }
      const data = await res.json();
      const raw = Array.isArray(data?.models) ? data.models : Array.isArray(data?.data) ? data.data : [];
      const KNOWN_FREE = new Set(["big-pickle"]);
      const DEAD = new Set(["deepseek-v4-flash-free"]);
      const models = raw
        .filter((m) => {
          const id = m?.id || m?.name;
          if (typeof id !== "string") return false;
          return id.endsWith("-free") || KNOWN_FREE.has(id);
        })
        .filter((m) => !DEAD.has(m?.id || m?.name))
        .map((m) => {
          const id = m.id || m.name;
          const caps = {};
          if (m.limit?.context) caps.contextWindow = m.limit.context;
          if (m.limit?.output) caps.maxOutput = m.limit.output;
          if (m.capabilities?.reasoning?.supported) caps.reasoning = true;
          if (m.capabilities?.tools?.supported) caps.tools = true;
          return { id, name: m.name || id, capabilities: Object.keys(caps).length ? caps : undefined };
        });
      const result = models.length ? { models } : null;
      opencodeModelsCache = { result, expiresAt: Date.now() + OPENCODE_CACHE_TTL_MS };
      return result;
    } catch {
      opencodeModelsCache = { result: opencodeModelsCache.result, expiresAt: Date.now() + OPENCODE_ERROR_TTL_MS };
      return opencodeModelsCache.result;
    } finally {
      opencodeModelsInflight = null;
    }
  })();

  return opencodeModelsInflight;
}

// Per-provider live model resolvers. Each receives a connection record and
// returns { models: [{ id, name? }, ...] } | null on failure.
// Adding a provider here makes /v1/models prefer the live catalog for it.
const codeBuddyLiveResolver = (providerId) => async (conn) => {
  installCodeBuddyMetadataSource();
  const result = await resolveCodeBuddyModels(conn, providerId, {
    log: console,
    onCredentialsRefreshed: async (refreshed) => {
      await updateProviderCredentials(conn.id, {
        ...refreshed,
        existingProviderSpecificData: conn.providerSpecificData || {},
      });
    },
  });
  return result?.models?.length ? { models: result.models } : null;
};

const LIVE_MODEL_RESOLVERS = {
  "codebuddy-cn": codeBuddyLiveResolver("codebuddy-cn"),
  "codebuddy-intl": codeBuddyLiveResolver("codebuddy-intl"),
  minimax: (conn) => resolveMiniMaxModels(conn),
  "inference-net": resolveInferenceNetModels,
  ...Object.fromEntries(CONNECTION_MODEL_CATALOG_PROVIDERS.map(id => [id, resolveConnectionModelCatalog])),
  ...Object.fromEntries(NANO_GPT_PROVIDERS.map((id) => [id, async (conn, kindFilter = []) => {
    const proxyOptions = await resolveConnectionProxyConfig(conn.providerSpecificData || {});
    const media = nanoGptMediaKinds(id).filter((kind) => kindFilter.includes(kind));
    const catalogs = await Promise.all([
      ...(kindFilter.includes("llm") || kindFilter.includes("imageToText") ? [resolveNanoGptModels(id, { proxyOptions })] : []),
      ...media.map((kind) => resolveNanoGptMediaModels(id, kind, { proxyOptions }).catch(() => ({ models: [] }))),
    ]);
    return { models: catalogs.flatMap(({ models }) => models) };
  }])),
  ...Object.fromEntries(ALIBABA_CATALOG_PROVIDERS.filter((id) => id !== ALIBABA_STUDIO_PROVIDER).map((id) => [id, resolveAlibabaModels])),
  openrouter: async () => ({
    models: (await resolveOpenRouterCatalog()).map((model) => {
      const contextWindow = readOpenRouterContextWindow(model);
      return { ...model, capabilities: { ...model.capabilities, ...(contextWindow ? { contextWindow } : {}) } };
    }),
  }),
  opencode: fetchOpencodeLiveModels,
  cohere: async (conn) => resolveCohereModels(conn, {
    proxyOptions: await resolveConnectionProxyConfig(conn.providerSpecificData || {}),
  }),
  pollinations: async (conn) => resolvePollinationsModels(conn, {
    proxyOptions: await resolveConnectionProxyConfig(conn.providerSpecificData || {}),
  }),
  kiro: async (conn) => {
    const result = await resolveKiroModels({
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      providerSpecificData: conn.providerSpecificData || {}
    }, { log: console });
    return result?.models?.length ? { models: result.models } : null;
  },
  qoder: async (conn) => resolveQoderLiveModels(conn, "qoder"),
  "qoder-cn": async (conn) => resolveQoderLiveModels(conn, "qoder-cn"),
  kimchi: async (conn) => {
    const result = await resolveKimchiModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
      providerSpecificData: conn.providerSpecificData || {}
    }, { log: console });
    return result?.models?.length ? { models: result.models } : null;
  },
  github: async (conn) => {
    const result = await resolveCopilotModels({
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      providerSpecificData: conn.providerSpecificData || {}
    }, {
      log: console,
      onCredentialsRefreshed: async (refreshed) => {
        await updateProviderCredentials(conn.id, {
          copilotToken: refreshed.copilotToken,
          copilotTokenExpiresAt: refreshed.copilotTokenExpiresAt,
          existingProviderSpecificData: conn.providerSpecificData || {},
        });
      },
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  clinepass: async (conn) => {
    const result = await resolveClinepassModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  cline: async (conn) => {
    const result = await resolveClineModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  "grok-cli": async (conn) => {
    const proxy = await resolveConnectionProxyConfig(conn.providerSpecificData || {});
    const result = await resolveGrokCliModels({
      ...conn,
      connectionId: conn.id,
    }, {
      log: console,
      proxyOptions: {
        connectionProxyEnabled: proxy.connectionProxyEnabled === true,
        connectionProxyUrl: proxy.connectionProxyUrl || "",
        connectionNoProxy: proxy.connectionNoProxy || "",
        vercelRelayUrl: proxy.vercelRelayUrl || "",
        strictProxy: proxy.strictProxy === true,
      },
      onCredentialsRefreshed: async (refreshed) => {
        await updateProviderCredentials(conn.id, {
          ...refreshed,
          existingProviderSpecificData: conn.providerSpecificData || {},
        });
      },
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  cursor: async (conn) => {
    const result = await resolveCursorModels({
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    }, { log: console });
    return result?.models?.length ? { models: result.models } : null;
  },
  zed: async (conn) => {
    const result = await resolveZedModels({
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    });
    if (!result?.models?.length) return null;
    return {
      models: result.models
        .filter((m) => !m.isDisabled)
        .map((m) => ({
          id: m.id,
          name: m.name,
          capabilities: m.supportsTools ? { tools: true } : undefined,
        })),
    };
  },
  // CommandCode's catalog is public and account-independent, so no per-connection
  // credentials are needed — the connection only has to exist and be active.
  commandcode: async () => {
    const result = await resolveCommandCodeModels();
    if (!result?.models?.length) return null;
    return { models: result.models.map(({ id, name }) => ({ id, name })) };
  },
};

const parseOpenAIStyleModels = (data) => {
  if (Array.isArray(data)) return data;
  return data?.data || data?.models || data?.results || [];
};

// Header sent by fetchCompatibleModels to detect cross-instance /models fetches
// and break recursive loops between 9router instances connected to each other.
const INTERNAL_MODELS_FETCH_HEADER = "x-9r-internal-models-fetch";

// LLM kind sentinel — combos/models with no explicit kind default to LLM
const LLM_KIND = "llm";

// Map per-model `type` field (in PROVIDER_MODELS) to service kind.
// Models without `type` are treated as LLM.
const MODEL_TYPE_TO_KIND = {
  image: "image",
  tts: "tts",
  embedding: "embedding",
  stt: "stt",
  imageToText: "imageToText",
  video: "video",
  // Decision models (e.g. oc/jev-1.13-free) only speak /v1/systemone. Listing
  // them as LLMs makes clients pick them for chat, where the upstream rejects
  // the protocol with 400 ModelProtocolUnsupported.
  systemone: "systemone",
  rerank: "rerank",
  parse: "parse",
  async: "async",
  decision: "systemone",
  speech: "tts",
  transcription: "stt",
  realtime: "realtime",
};

function modelKind(model, background = false) {
  if (background && model.serviceTiers?.includes("flex")) return "async";
  const k = model?.kind || model?.type;
  if (!k) return LLM_KIND;
  return MODEL_TYPE_TO_KIND[k] || LLM_KIND;
}

function reasoningMetadata(provider, model, caps, liveLevels) {
  const levels = liveLevels ?? getThinkingLevels(provider, model, caps);
  if (!Array.isArray(levels) || !levels.length) return {};
  return {
    thinking_levels: levels,
    supported_reasoning_efforts: levels,
    supported_reasoning_levels: levels.map((effort) => ({ effort, description: effort })),
  };
}

function staticPricingForListing(pricing) {
  if (!pricing) return null;
  const clean = {};
  const fields = {
    prompt: pricing.input,
    completion: pricing.output,
    input_cache_read: pricing.cached,
    input_cache_write: pricing.cache_creation,
    internal_reasoning: pricing.reasoning,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (Number.isFinite(value) && value >= 0) clean[key] = String(value / 1_000_000);
  }
  return Object.keys(clean).length ? clean : null;
}

function listingName(label) {
  const name = typeof label === "string" ? label.trim() : "";
  return name ? { name, metadata: { display_name: name } } : {};
}

// For dynamic/unknown model IDs (compatible providers, alias map, custom models)
// fall back to provider-level kind matching when per-model type is unavailable.
function inferKindFromUnknownModelId(modelId) {
  const lower = String(modelId).toLowerCase();
  if (/embed/.test(lower)) return "embedding";
  if (/tts|speech|audio|voice/.test(lower)) return "tts";
  if (/image|imagen|dall-?e|flux|sdxl|sd-|stable-diffusion/.test(lower)) return "image";
  return LLM_KIND;
}

// Hosts whose LM Studio native list (/api/v0/models) was not reachable; skipped for a while
// so a cloud OpenAI-compatible node does not pay a failing extra request on every listing.
const LMSTUDIO_PROBE_MISS_TTL_MS = 10 * 60 * 1000;
const lmStudioProbeMisses = new Map();

async function fetchJson(url, headers, timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { method: "GET", headers, cache: "no-store", redirect: "error", signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

// LM Studio's OpenAI-compatible /v1/models returns only ids; the loaded window is in its
// native /api/v0/models (`loaded_context_length`, set only while the model is loaded).
async function fetchLmStudioLoadedContexts(baseUrl, headers) {
  if (!/\/v1$/.test(baseUrl)) return new Map();
  const root = baseUrl.slice(0, -3);
  const missAt = lmStudioProbeMisses.get(root);
  if (missAt && Date.now() - missAt < LMSTUDIO_PROBE_MISS_TTL_MS) return new Map();
  try {
    const data = await fetchJson(`${root}/api/v0/models`, headers, 3000);
    const contexts = new Map();
    for (const model of parseOpenAIStyleModels(data)) {
      const n = Number(model?.loaded_context_length);
      if (model?.id && Number.isFinite(n) && n > 0) contexts.set(model.id, Math.floor(n));
    }
    if (!data) lmStudioProbeMisses.set(root, Date.now());
    else lmStudioProbeMisses.delete(root);
    return contexts;
  } catch {
    lmStudioProbeMisses.set(root, Date.now());
    return new Map();
  }
}

// Returns [{ id, contextLength }] for a compatible provider node. contextLength is the
// runtime window the node reports, or null when it reports none (the caller then falls
// back to the static capability table, as before).
async function fetchCompatibleModels(connection) {
  if (!connection?.apiKey) return [];

  const baseUrl = typeof connection?.providerSpecificData?.baseUrl === "string"
    ? connection.providerSpecificData.baseUrl.trim().replace(/\/$/, "")
    : "";

  if (!baseUrl) return [];

  let url = `${baseUrl}/models`;
  const headers = {
    "Content-Type": "application/json",
  };

  const isOpenAICompatible = isOpenAICompatibleProvider(connection.provider);
  if (isOpenAICompatible) {
    headers.Authorization = `Bearer ${connection.apiKey}`;
  } else if (isAnthropicCompatibleProvider(connection.provider)) {
    if (url.endsWith("/messages/models")) {
      url = `${baseUrl.slice(0, -9)}/models`;
    }
    headers["x-api-key"] = connection.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    headers.Authorization = `Bearer ${connection.apiKey}`;
  } else {
    return [];
  }

  try {
    const data = await fetchJson(url, { ...headers, [INTERNAL_MODELS_FETCH_HEADER]: "1" }, 5000);
    if (!data) return [];
    const byId = new Map();
    for (const model of parseOpenAIStyleModels(data)) {
      const id = model?.id || model?.name || model?.model;
      if (typeof id !== "string" || id.trim() === "" || byId.has(id)) continue;
      byId.set(id, { id, name: model.metadata?.display_name || model.display_name || model.name, contextLength: readReportedContextWindow(model), pricing: model.pricing });
    }
    const models = Array.from(byId.values());
    if (isOpenAICompatible && models.length > 0 && models.every((m) => m.contextLength === null)) {
      const loaded = await fetchLmStudioLoadedContexts(baseUrl, headers);
      for (const model of models) {
        if (loaded.has(model.id)) model.contextLength = loaded.get(model.id);
      }
    }
    return models;
  } catch {
    return [];
  }
}

// Provider matches kindFilter when its serviceKinds intersect the requested kinds.
// LLM is the default kind for providers missing serviceKinds.
function providerMatchesKinds(providerId, kindFilter) {
  if (isCustomSystemoneProvider(providerId)) return kindFilter.includes("systemone");
  if (providerId === "sail" && kindFilter.includes("async")) return true;
  const provider = AI_PROVIDERS[providerId];
  const kinds = Array.isArray(provider?.serviceKinds) && provider.serviceKinds.length > 0
    ? provider.serviceKinds
    : [LLM_KIND];
  return kindFilter.some((k) => kinds.includes(k));
}

// Combo matches kindFilter when its `kind` field is in the list.
// Combos with no kind are treated as LLM.
function comboMatchesKinds(combo, kindFilter) {
  const kind = combo?.kind || LLM_KIND;
  return kindFilter.includes(kind);
}

// Nested combo names are valid seats — the model selector exposes them and
// chat routing resolves them recursively — but a no-slash seat is otherwise
// treated as a literal model and publishes the 200k floor. Expand nested
// names (cycle-guarded) so the published window is the true min across the
// whole chain.
function comboSeatLimits(combo, combosByName, customCapabilities, visiting = new Set()) {
  const name = typeof combo?.name === "string" ? combo.name : null;
  if (name) {
    if (visiting.has(name)) return { contextWindow: undefined, maxOutput: undefined };
    visiting.add(name);
  }

  let contextWindow = Infinity;
  let maxOutput = Infinity;
  try {
    for (const seat of Array.isArray(combo?.models) ? combo.models : []) {
      if (typeof seat !== "string") continue;
      const slash = seat.indexOf("/");
      if (slash <= 0) {
        const nested = combosByName.get(seat);
        if (nested) {
          const nestedLimits = comboSeatLimits(nested, combosByName, customCapabilities, visiting);
          if (Number.isFinite(nestedLimits.contextWindow)) contextWindow = Math.min(contextWindow, nestedLimits.contextWindow);
          if (Number.isFinite(nestedLimits.maxOutput)) maxOutput = Math.min(maxOutput, nestedLimits.maxOutput);
          continue;
        }
      }
      const caps = comboSeatCapabilities(seat, customCapabilities) || getCapabilitiesForModel(null, seat);
      if (Number.isFinite(caps?.contextWindow)) contextWindow = Math.min(contextWindow, caps.contextWindow);
      if (Number.isFinite(caps?.maxOutput)) maxOutput = Math.min(maxOutput, caps.maxOutput);
    }
  } finally {
    if (name) visiting.delete(name);
  }

  return {
    contextWindow: Number.isFinite(contextWindow) ? contextWindow : undefined,
    maxOutput: Number.isFinite(maxOutput) ? maxOutput : undefined,
  };
}

// Combos have no fixed rate. Use the highest listed rate for each token class
// only when every seat is priced; request usage still reports actual cost.
function comboListingPricing(name, combosByName, pricingById, visiting = new Set()) {
  if (visiting.has(name)) return null;
  visiting.add(name);
  let rates = null;
  try {
    for (const seat of combosByName.get(name)?.models || []) {
      if (typeof seat !== "string") return null;
      const id = seat.replace(/\([^()]+\)\s*$/, "").trim();
      const slash = id.indexOf("/");
      const provider = slash > 0 ? ALIAS_TO_PROVIDER_ID[id.slice(0, slash)] : null;
      const pricing = combosByName.has(id)
        ? comboListingPricing(id, combosByName, pricingById, visiting)
        : pricingById.get(id) ?? (provider && pricingById.get(`${provider}/${id.slice(slash + 1)}`));
      if (pricing?.prompt === undefined || pricing.completion === undefined) return null;
      if (!rates) rates = { ...pricing };
      else {
        for (const key of Object.keys(rates)) {
          if (pricing[key] === undefined) delete rates[key];
          else if (Number(pricing[key]) > Number(rates[key])) rates[key] = pricing[key];
        }
      }
    }
    return rates;
  } finally {
    visiting.delete(name);
  }
}

/**
 * Build OpenAI-format models list filtered by service kinds.
 * @param {string[]} kindFilter - List of service kinds to include (e.g. ["llm"], ["webSearch","webFetch"]).
 */
export async function buildModelsList(kindFilter, options = {}) {
  const background = kindFilter.includes("async");
  // When this header is present, the /v1/models request came from another
  // 9router instance's fetchCompatibleModels — skip dynamic fetch to break
  // cross-instance recursive loops.
  const skipDynamicFetch = options.skipDynamicFetch === true;
  const includeKind = options.includeKind === true;
  const hostedVideo = kindFilter.includes(LLM_KIND) && hostedVideoAvailable();
  let connections = [];
  try {
    connections = await getProviderConnections();
    connections = connections.filter(c => c.isActive !== false);
  } catch (e) {
    console.log("Could not fetch providers, returning all models");
  }

  let combos = [];
  try {
    combos = await getCombos();
  } catch (e) {
    console.log("Could not fetch combos");
  }

  let customModels = [];
  try {
    customModels = await getCustomModels();
  } catch (e) {
    console.log("Could not fetch custom models");
  }
  const displayNames = await getModelDisplayNames().catch(() => ({}));
  const { compactionOverrides } = kindFilter.includes(LLM_KIND) ? await getSettings() : {};

  let modelAliases = {};
  try {
    modelAliases = await getModelAliases();
  } catch (e) {
    console.log("Could not fetch model aliases");
  }

  let disabledByAlias = {};
  try {
    disabledByAlias = await getDisabledModels();
  } catch (e) {
    console.log("Could not fetch disabled models");
  }
  const isProviderDisabled = (alias) =>
    Array.isArray(disabledByAlias[alias]) && disabledByAlias[alias].includes("*");
  const isDisabled = (alias, modelId) =>
    Array.isArray(disabledByAlias[alias]) &&
    (disabledByAlias[alias].includes("*") || disabledByAlias[alias].includes(modelId));

  let savedModels = {};
  try {
    const catalogs = await readProviderCatalogs(activeCatalogProviders(connections));
    for (const entry of catalogs.values()) {
      if (entry.routable?.length) {
        const visible = new Set(entry.models.map((m) => m.id));
        for (const id of entry.routable) {
          if (!visible.has(id)) entry.models.push({ id });
        }
      }
    }
    savedModels = catalogModelsByProvider(catalogs);
  } catch (error) {
    console.warn("[models] Failed to load saved catalogs", error.name);
  }

  const activeConnectionByProvider = new Map();
  for (const conn of connections) {
    if (!activeConnectionByProvider.has(conn.provider)) {
      activeConnectionByProvider.set(conn.provider, conn);
    }
  }

  // Include no-auth free providers (e.g. opencode) so their models are exposed in /v1/models
  for (const [id, provider] of Object.entries(FREE_PROVIDERS || {})) {
    if (provider?.noAuth && !activeConnectionByProvider.has(id)) {
      activeConnectionByProvider.set(id, {
        id: "noauth",
        provider: id,
        isActive: true,
      });
    }
  }

  const customCapabilities = new Map();
  for (const customModel of customModels) {
    if (!customModel?.id || !customModel.caps || (customModel.type || LLM_KIND) !== LLM_KIND) continue;
    const aliases = new Set([
      customModel.providerAlias,
      PROVIDER_ID_TO_ALIAS[customModel.providerAlias],
      activeConnectionByProvider.get(customModel.providerAlias)?.providerSpecificData?.prefix,
    ]);
    for (const alias of aliases) {
      if (alias) customCapabilities.set(`${alias}/${customModel.id}`, customModel.caps);
    }
  }

  let configuredPricing = {};
  try {
    configuredPricing = await getUserPricing();
  } catch (error) {
    console.log("Could not fetch pricing, using static catalog", error?.message || error);
  }

  const models = [];
  const pricingById = new Map();
  const combosByName = new Map(
    combos.filter((c) => typeof c?.name === "string").map((c) => [c.name, c]),
  );

  // Lookup map so aggregateComboCapabilities can recursively resolve nested combos
  const comboByName = Object.fromEntries(combos.map((c) => [c.name, c.models]));

  // Combos first (filtered by kind). Web combos expose `kind` so AI knows search vs fetch.
  for (const combo of combos) {
    if (!comboMatchesKinds(combo, kindFilter)) continue;
    const entry = {
      id: combo.name,
      object: "model",
      owned_by: "combo",
      ...listingName(combo.displayName || combo.name),
    };
    if (combo.kind === "webSearch" || combo.kind === "webFetch") {
      entry.kind = combo.kind;
    } else if (includeKind && combo.kind !== "llm") {
      entry.kind = combo.kind;
    } else {
      const comboCaps = aggregateComboCapabilities(combo.models, comboByName, (seat) => comboSeatCapabilities(seat, customCapabilities));
      entry.capabilities = { ...comboCaps, compaction: modelCompaction("combo", combo.name) };
      // Any seat can serve the request, so the only window a combo can promise is
      // its smallest. Combo entries were the only models on this endpoint that
      // published no limits at all, which leaves a client to guess from the name —
      // and it guesses high (see the snake_case note on the per-provider path).
      const { contextWindow, maxOutput } = comboSeatLimits(combo, combosByName, customCapabilities);
      if (Number.isFinite(contextWindow)) entry.context_length = contextWindow;
      if (Number.isFinite(maxOutput)) entry.max_completion_tokens = maxOutput;
    }
    models.push(entry);
  }

  // Web providers have virtual models, not a static chat catalog. Publish
  // keyless tools even on a new installation with no saved connections.
  if (kindFilter.includes("webSearch") || kindFilter.includes("webFetch")) {
    for (const provider of Object.values(AI_PROVIDERS)) {
      if (provider.hidden || (!provider.noAuth && !activeConnectionByProvider.has(provider.id))) continue;
      const connection = activeConnectionByProvider.get(provider.id);
      const alias = connection?.providerSpecificData?.prefix?.trim() || provider.alias || provider.id;
      if (kindFilter.includes("webSearch") && (provider.searchConfig || provider.searchViaChat) && !provider.hiddenKinds?.includes("webSearch")) {
        models.push({ id: `${alias}/search`, object: "model", kind: "webSearch", owned_by: alias });
      }
      if (kindFilter.includes("webFetch") && provider.fetchConfig && !provider.hiddenKinds?.includes("webFetch")) {
        models.push({ id: `${alias}/fetch`, object: "model", kind: "webFetch", owned_by: alias });
      }
    }
  }

  if (connections.length === 0) {
    // DB unavailable -> return static models, filtered by per-model kind
    for (const [alias, providerModels] of Object.entries(PROVIDER_MODELS)) {
      const providerId = ALIAS_TO_PROVIDER_ID[alias] || alias;
      if (!providerMatchesKinds(providerId, kindFilter)) continue;
      for (const model of providerModels) {
        const kind = modelKind(model, background);
        if (!kindFilter.includes(kind)) continue;
        if (isDisabled(alias, model.id) || isDisabled(providerId, model.id)) continue;
        const pricing = staticPricingForListing(configuredPricing[providerId]?.[model.id] || PROVIDER_PRICING[providerId]?.[model.id] || getCatalogPricing(providerId, model.id) || getStaticPricingForModel(providerId, model.id));
        if (pricing) pricingById.set(`${providerId}/${model.id}`, pricing);
        models.push({
          id: `${alias}/${model.id}`,
          ...((kind === "parse" || kind === "rerank") && { kind, endpoint: `/v1/${kind}` }),
          ...(includeKind && { kind }),
          object: "model",
          owned_by: alias,
          ...listingName(displayNames[`${providerId}/${model.id}`] || displayNames[`${alias}/${model.id}`] || model.name),
          capabilities: { ...(modelKind(model) === "systemone" && model.capabilities || getCapabilitiesForModel(alias, model.id)),
            ...(kind === LLM_KIND && { compaction: modelCompaction(providerId, model.id, compactionOverrides), videoRead: modelVideoRead(providerId, model.id, hostedVideo) }) },
          ...(modelKind(model) === LLM_KIND ? reasoningMetadata(providerId, model.id) : {}),
          ...(pricing ? { pricing } : {}),
        });
      }
    }

    for (const customModel of customModels) {
      if (!customModel?.id || (customModel.type && customModel.type !== "llm")) continue;
      // Custom models without active connection are LLM-only by current schema
      if (!kindFilter.includes(LLM_KIND)) continue;
      const providerAlias = customModel.providerAlias;
      if (!providerAlias || NANO_GPT_PROVIDERS.includes(providerAlias)) continue;

      const modelId = String(customModel.id).trim();
      if (!modelId) continue;
      if (isNonChatModel(providerAlias, modelId)) continue;

      const pricing = staticPricingForListing(configuredPricing[providerAlias]?.[modelId] || getCatalogPricing(providerAlias, modelId) || getStaticPricingForModel(providerAlias, modelId));
      if (pricing) pricingById.set(`${providerAlias}/${modelId}`, pricing);
      models.push({
        id: `${providerAlias}/${modelId}`,
        object: "model",
        owned_by: providerAlias,
        ...listingName(customModel.displayName || displayNames[`${providerAlias}/${modelId}`] || customModel.name),
        capabilities: { compaction: modelCompaction(ALIAS_TO_PROVIDER_ID[providerAlias] || providerAlias, modelId, compactionOverrides) },
        ...(pricing ? { pricing } : {}),
      });
    }
  } else {
    const studioConnections = connections.filter((connection) => connection.provider === ALIBABA_STUDIO_PROVIDER);
    const studioCatalogs = !providerMatchesKinds(ALIBABA_STUDIO_PROVIDER, kindFilter) ? [] : skipDynamicFetch
      ? (studioConnections.some((c) => getAlibabaStudioRegion(c.providerSpecificData?.region)?.id === ALIBABA_STUDIO_DEFAULT_REGION) ? [{ region: ALIBABA_STUDIO_DEFAULT_REGION }] : [])
      : await resolveAlibabaStudioModelCatalog(studioConnections);
    const entries = [...activeConnectionByProvider.entries()].filter(([provider]) => provider !== ALIBABA_STUDIO_PROVIDER);
    for (const studio of studioCatalogs) entries.push([ALIBABA_STUDIO_PROVIDER, null, studio]);
    for (const [providerId, conn, studio] of entries) {
      if (!providerMatchesKinds(providerId, kindFilter)) continue;

      const staticAlias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
      const nanoGptCatalog = NANO_GPT_PROVIDERS.includes(providerId);
      const outputAlias = (
        (!nanoGptCatalog && conn?.providerSpecificData?.prefix)
        || getProviderAlias(providerId)
        || staticAlias
      ).trim();
      // Skip providers disabled via the "*" wildcard sentinel before running
      // any live catalog fetch (including noAuth providers such as opencode).
      if (isProviderDisabled(outputAlias) || isProviderDisabled(staticAlias) || isProviderDisabled(providerId)) {
        continue;
      }
      const regionalStudio = studio && studio.region !== ALIBABA_STUDIO_DEFAULT_REGION;
      const providerModels = regionalStudio ? [] : PROVIDER_MODELS[staticAlias] || [];
      let enabledModels = nanoGptCatalog ? null : conn?.providerSpecificData?.enabledModels;
      if (providerId === "azure") {
        const pooledModels = connections.filter((connection) => connection.provider === providerId)
          .flatMap((connection) => getAzureDeploymentPool(connection.providerSpecificData));
        enabledModels = [...(Array.isArray(enabledModels) ? enabledModels : []), ...pooledModels];
      }
      const hasExplicitEnabledModels =
        Array.isArray(enabledModels) && enabledModels.length > 0;
      const isCompatibleProvider =
        isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);
      const catalogProvider = isCompatibleProvider ? outputAlias : providerId;

      // Build kind lookup for static models so we can filter even when only IDs are exposed
      const staticModelKindById = new Map(
        providerModels.map((m) => [m.id, modelKind(m, background)])
      );
      const staticNamesById = new Map(providerModels.map(({ id, name }) => [id, name]));
      const liveNamesById = new Map();
      const liveModelKindById = new Map();
      const liveById = new Map();
      const catalogId = (id) => {
        // These providers expose IDs containing their own upstream namespace.
        if (nanoGptCatalog || providerId === "inference-net") return id;
        const slash = id.indexOf("/");
        if (slash < 0) return id;
        const prefix = id.slice(0, slash);
        return prefix === outputAlias || prefix === staticAlias || prefix === providerId ? id.slice(slash + 1) : id;
      };
      let livePricingById = new Map();

      // Compatible providers mirror the GUI list ("Add OpenAI-compatible models
      // manually or import them from the /models endpoint."): the connection's
      // enabledModels plus its custom models. The static registry and the node's
      // live /models catalog do NOT leak in — import from /models is how a model
      // gets announced. Discovery runs only while the GUI list is still empty,
      // so a fresh connection has something to show before the first import.
      let guiOnly = false;
      if (isCompatibleProvider) {
        const customCount = customModels.filter((m) =>
          m?.id && (m.providerAlias === staticAlias || m.providerAlias === outputAlias || m.providerAlias === providerId)).length;
        guiOnly = hasExplicitEnabledModels || customCount > 0;
      }

      let rawModelIds = hasExplicitEnabledModels
        ? Array.from(
            new Set(
              enabledModels.filter(
                (modelId) => typeof modelId === "string" && modelId.trim() !== "",
              ),
            ),
          )
        : providerModels.map((model) => model.id);
      if (guiOnly && !hasExplicitEnabledModels) rawModelIds = [];

      // Runtime context windows reported by a compatible node itself (e.g. the window
      // LM Studio loaded). They beat the static table, which can only guess from the id.
      let liveContextById = new Map();
      if (isCompatibleProvider && rawModelIds.length === 0 && !skipDynamicFetch && !guiOnly) {
        const account = selectCatalogAccount(connections.filter((c) => c.provider === providerId && c.apiKey && c.providerSpecificData?.baseUrl));
        const compatibleModels = await fetchCompatibleModels(account);
        rawModelIds = compatibleModels.map((m) => m.id);
        liveContextById = new Map(
          compatibleModels
            .filter((m) => Number.isFinite(m.contextLength))
            .map((m) => [catalogId(m.id), m.contextLength])
        );
        livePricingById = new Map(compatibleModels.filter((m) => m.pricing).map((m) => [catalogId(m.id), m.pricing]));
        for (const { id, name } of compatibleModels) if (name) liveNamesById.set(catalogId(id), name);
      }

      // Config-driven live catalog override (e.g. Kiro returns dynamic
      // -thinking/-agentic variants per account). On failure, fall back to
      // whatever rawModelIds already holds.
      const connectionCatalog = CONNECTION_MODEL_CATALOG_PROVIDERS.includes(providerId);
      const scheduled = globalThis.__routerModelSync && conn && supportsSharedCatalog(conn);
      const liveResolver = scheduled ? null : LIVE_MODEL_RESOLVERS[providerId];
      const saved = savedModels[providerId];
      const useLiveCatalog = !hasExplicitEnabledModels && !guiOnly && !(skipDynamicFetch &&
        (providerId === "inference-net" || connectionCatalog || ALIBABA_CATALOG_PROVIDERS.includes(providerId)));
      if (studio?.models || (saved?.length && useLiveCatalog) || (liveResolver && (providerId === "openrouter" || useLiveCatalog))) {
        try {
          const openRouterRerank = providerId === "openrouter" && kindFilter.includes("rerank") && !skipDynamicFetch;
          const live = studio || (openRouterRerank ? { models: await resolveOpenRouterRerankModels() }
            : saved?.length ? { models: saved }
            : await (nanoGptCatalog ? liveResolver(conn, kindFilter) : liveResolver(conn)));
          if (Array.isArray(live?.models) && (live.models.length || providerId === "cohere" || providerId === "pollinations")) {
            const liveRows = live.models.filter((m) => typeof m?.id === "string" && m.id.trim());
            if (openRouterRerank) rawModelIds = [...rawModelIds, ...liveRows.map(model => model.id)];
            else if (providerId !== "openrouter") rawModelIds = liveRows.map((m) => m.id);
            for (const row of liveRows) {
              const id = catalogId(row.id);
              if (openRouterRerank || providerId !== "openrouter") {
                // A live row without type metadata cannot reclassify a dedicated endpoint.
                const registeredKind = staticModelKindById.get(id);
                liveModelKindById.set(id, registeredKind && registeredKind !== LLM_KIND ? registeredKind : modelKind(row, background));
              }
              liveById.set(id, row);
              if (row.pricing) livePricingById.set(id, row.pricing);
              if (row.name && row.name !== row.id) liveNamesById.set(id, row.name);
            }
          }
        } catch (err) {
          console.log(`Live model fetch failed for ${providerId}: ${err?.message || err}`);
        }
      }

      const modelIds = rawModelIds.filter((id) => typeof id === "string" && id.trim()).map(catalogId);

      const idInCatalog = (id) => {
        if (!studio) return id;
        const { region = ALIBABA_STUDIO_DEFAULT_REGION, model } = splitAlibabaStudioModel(id);
        return region === studio.region ? model : "";
      };
      const customModelKindById = new Map();
      const customContextById = new Map();
      const customNamesById = new Map();
      const customModelIds = nanoGptCatalog ? [] : customModels
        .filter((m) => {
          if (!m?.id) return false;
          const kind = getModelKind(m) || LLM_KIND;
          if (providerId === "inference-net" && m.providerAlias === providerId) {
            customModelKindById.set(m.id, kind);
          }
          // imageToText custom models are vision-capable chat models: expose them
          // both in the default LLM list and in /v1/models/image-to-text.
          if (!kindFilter.includes(kind) && !(kind === "imageToText" && kindFilter.includes(LLM_KIND))) return false;
          const alias = m.providerAlias;
          return alias === staticAlias || alias === outputAlias || alias === providerId;
        })
        .map((m) => {
          const modelId = idInCatalog(String(m.id).trim());
          if (modelId) {
            customModelKindById.set(modelId, getModelKind(m) || LLM_KIND);
            customNamesById.set(modelId, m);
            // Manually saved context window (from import or hand edit) beats the
            // node's live report and the static table.
            const saved = Number(m.caps?.contextWindow);
            if (Number.isFinite(saved) && saved > 0) customContextById.set(modelId, Math.floor(saved));
          }
          return modelId;
        })
        .filter((modelId) => modelId !== "");

      const aliasModelIds = nanoGptCatalog ? [] : Object.values(modelAliases || {})
        .filter((fullModel) => {
          if (typeof fullModel !== "string" || !fullModel.includes("/")) return false;
          return (
            fullModel.startsWith(`${outputAlias}/`) ||
            fullModel.startsWith(`${staticAlias}/`) ||
            fullModel.startsWith(`${providerId}/`)
          );
        })
        .map((fullModel) => {
          if (fullModel.startsWith(`${outputAlias}/`)) {
            return fullModel.slice(outputAlias.length + 1);
          }
          if (fullModel.startsWith(`${staticAlias}/`)) {
            return fullModel.slice(staticAlias.length + 1);
          }
          if (fullModel.startsWith(`${providerId}/`)) {
            return fullModel.slice(providerId.length + 1);
          }
          return fullModel;
        })
        .map(idInCatalog)
        .filter((modelId) => typeof modelId === "string" && modelId.trim() !== "");

      const mergedModelIds = Array.from(new Set([...modelIds, ...customModelIds, ...aliasModelIds]));

      for (const modelId of mergedModelIds) {
        // An older suggestion imported as chat cannot change a dedicated endpoint.
        const customKind = customModelKindById.get(modelId);
        const liveKind = liveModelKindById.get(modelId);
        const registered = staticModelKindById.get(modelId);
        const kind = registered && registered !== LLM_KIND && customKind === LLM_KIND
          ? registered : customKind || liveKind || registered || inferKindFromUnknownModelId(modelId);
        // imageToText custom models stay in the LLM list (vision-capable chat models)
        const allowAsLlm = kind === "imageToText" && kindFilter.includes(LLM_KIND);
        if (!kindFilter.includes(kind) && !allowAsLlm) continue;
        if (isDisabled(outputAlias, modelId) || isDisabled(staticAlias, modelId) || isDisabled(providerId, modelId)) continue;

        const listedModelId = studio ? formatAlibabaStudioModel(studio.region, modelId) : modelId;
        if (listedModelId !== modelId && isDisabled(outputAlias, listedModelId)) continue;
        const pricing = nanoGptCatalog && kind !== LLM_KIND ? null : staticPricingForListing(configuredPricing[providerId]?.[listedModelId] ?? configuredPricing[outputAlias]?.[listedModelId])
          || (nanoGptCatalog
            ? staticPricingForListing(nanoGptPricing(providerId, modelId, configuredPricing["nanogpt-payg"]))
            : openRouterPricingForListing(livePricingById.get(modelId)))
          || (!nanoGptCatalog && !regionalStudio && (staticPricingForListing(PROVIDER_PRICING[providerId]?.[modelId])
            || staticPricingForListing(getCatalogPricing(catalogProvider, modelId))
            || staticPricingForListing(getStaticPricingForModel(providerId, modelId))
            || staticPricingForListing(getStaticPricingForModel(outputAlias, modelId))));
        if (pricing) {
          pricingById.set(`${outputAlias}/${listedModelId}`, pricing);
          pricingById.set(`${providerId}/${listedModelId}`, pricing);
        }
        const custom = customNamesById.get(modelId);
        const displayName = custom?.displayName || displayNames[`${providerId}/${listedModelId}`]
          || displayNames[`${outputAlias}/${listedModelId}`] || displayNames[`${staticAlias}/${listedModelId}`]
          || (custom?.name !== modelId ? custom?.name : undefined) || liveNamesById.get(modelId)
          || staticNamesById.get(modelId);
        const model = {
          id: `${outputAlias}/${listedModelId}`,
          object: "model",
          owned_by: outputAlias,
          ...(includeKind && { kind }),
          ...(studio ? { region: studio.region } : {}),
          ...listingName(displayName),
          ...(pricing ? { pricing } : {}),
        };
        if (providerId === "inference-net" && (kind === "embedding" || kind === "systemone")) {
          model.kind = kind;
          model.endpoint = kind === "embedding" ? "/v1/embeddings" : "/v1/systemone";
        }
        if (kind === "rerank" || kind === "parse") {
          model.kind = kind;
          model.endpoint = `/v1/${kind}`;
        }
        if ((nanoGptCatalog || providerId === "deeprelay" || providerId === "tokenharbor") && kind !== LLM_KIND) model.kind = kind;
        // Live-catalog resolvers (kiro/qoder/github/clinepass) mostly only return
        // { id, name } — no per-model capability data. Fall back to the same
        // pattern-matched capabilities the dashboard uses (useModelCaps.js) so
        // dynamically-discovered LLM models still surface vision/reasoning/search/tools.
        const liveModel = liveById.get(modelId);
        const liveCaps = Array.isArray(liveModel?.capabilities) ? null : liveModel?.capabilities;
        const serviceCaps = capabilitiesFromServiceKind(customKind || liveKind);
        const staticCaps = kind === LLM_KIND ? getCapabilitiesForModel(providerId, modelId, catalogProvider)
          : kind === "systemone" ? providerModels.find(entry => entry.id === modelId)?.capabilities : null;
        const caps = liveCaps && staticCaps ? { ...staticCaps, ...liveCaps } : liveCaps || serviceCaps || staticCaps;
        if (caps) model.capabilities = liveModel && kind === LLM_KIND ? {
          ...caps,
          ...(Number.isFinite(liveModel.contextLength) && { contextWindow: liveModel.contextLength }),
          ...(Number.isFinite(liveModel.maxOutputTokens) && { maxOutput: liveModel.maxOutputTokens }),
          ...(typeof liveModel.isVL === "boolean" && { vision: liveModel.isVL }),
          ...(typeof liveModel.isReasoning === "boolean" && { reasoning: liveModel.isReasoning }),
        } : caps;
        // Token limits under the snake_case names the OpenAI/OpenRouter
        // convention uses. `capabilities.contextWindow` is camelCase and nested,
        // so clients matching context_length find nothing, fall back to guessing
        // the window from the model name, and guess high — a 372k model read as
        // 1.05M never reaches its compaction threshold and hard-fails upstream.
        // Emitted at top level because not every client recurses into nested
        // objects; the camelCase `capabilities` block stays for compatibility.
        if (kind === LLM_KIND || allowAsLlm) {
          const liveContext = customContextById.get(modelId) ?? liveContextById.get(modelId);
          if (Number.isFinite(liveContext)) model.capabilities = { ...model.capabilities, contextWindow: liveContext };
          model.capabilities = { ...model.capabilities,
            compaction: modelCompaction(providerId, modelId, compactionOverrides, conn?.providerSpecificData?.apiType),
            videoRead: modelVideoRead(providerId, modelId, hostedVideo) };
          const limits = model.capabilities;
          const fallback = staticCaps || ((!Number.isFinite(limits.contextWindow) || !Number.isFinite(limits.maxOutput))
            ? getCapabilitiesForModel(providerId, modelId, catalogProvider) : null);
          const contextWindow = Number.isFinite(limits.contextWindow) ? limits.contextWindow : fallback?.contextWindow;
          const maxOutput = Number.isFinite(limits.maxOutput) ? limits.maxOutput : fallback?.maxOutput;
          if (Number.isFinite(contextWindow)) model.context_length = contextWindow;
          if (Number.isFinite(maxOutput)) model.max_completion_tokens = maxOutput;
          Object.assign(model, reasoningMetadata(providerId, modelId, limits, liveModel?.thinking_levels));
        }
        models.push(model);
      }
    }
  }

  const dedupedModels = [];
  const seenModelIds = new Set();
  for (const model of models) {
    if (!model?.id || seenModelIds.has(model.id)) continue;
    if (model.owned_by === "sail") {
      const id = model.id.slice("sail/".length);
      const meta = PROVIDER_MODELS.sail.find(entry => entry.id === id);
      if (meta?.serviceTiers) {
        Object.assign(model, sailTierInfo(meta, background));
        if (background) {
          model.kind = "async";
          model.context_length = meta.contextLength;
          // A foreground base price would misrepresent both background tiers.
          delete model.pricing;
        }
        const rates = configuredPricing.sail?.[id] || PROVIDER_PRICING.sail[id];
        if (rates) model.pricing_by_tier = Object.fromEntries(model.service_tiers.map(tier =>
          [tier, staticPricingForListing(rates.service_tiers?.[tier] || rates)]));
      }
    }
    seenModelIds.add(model.id);
    if (kindFilter.includes(LLM_KIND) && model.owned_by === "combo" && !model.kind) {
      const pricing = comboListingPricing(model.id, combosByName, pricingById);
      if (pricing) model.pricing = pricing;
    }
    dedupedModels.push(model);
  }

  return dedupedModels;
}

/**
 * Handle CORS preflight
 */
export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
  });
}

/**
 * GET /v1/models - OpenAI compatible models list (LLM/chat models only by default).
 * For other capabilities use /v1/models/{kind} (image, tts, stt, embedding, image-to-text, web).
 */
export async function GET(request) {
  try {
    // Detect cross-instance recursive /models fetch (another 9router fetching our /models)
    const skipDynamicFetch = request?.headers?.get(INTERNAL_MODELS_FETCH_HEADER) === "1";
    const data = await filterModelsListForKey(
      await getKeyAccessContext(request),
      await buildModelsList([LLM_KIND], { skipDynamicFetch })
    );
    return Response.json({ object: "list", data }, {
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  } catch (error) {
    console.log("Error fetching models:", error);
    return Response.json(
      { error: { message: error.message, type: "server_error" } },
      { status: 500 }
    );
  }
}
