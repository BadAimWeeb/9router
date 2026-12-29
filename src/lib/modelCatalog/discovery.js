import { REGISTRY_MODEL_ENDPOINTS } from "@/shared/utils/selectableModels";
import { AI_PROVIDERS, isAnthropicCompatibleProvider, isCustomSystemoneProvider, isOpenAICompatibleProvider } from "@/shared/constants/providers";
import { FILTERS } from "@/app/api/providers/suggested-models/filters.js";
import { buildKimiHeaders } from "open-sse/config/appConstants.js";
import { isKimiPlatformApiKey, KIMI_PLATFORM_MODELS_URL } from "open-sse/services/kimi.js";
import { resolveCopilotModels } from "open-sse/services/copilotModels.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { ZED_HOSTED_CONFIG } from "@/lib/oauth/constants/oauth";
import { checkAndRefreshToken, updateProviderCredentials } from "@/sse/services/tokenRefresh";
import { PROVIDERS, resolveOllamaLocalHost, resolveXiaomiTokenplanBaseUrl } from "open-sse/config/providers.js";
import { getModelMeta, getModelsByProviderId } from "open-sse/config/providerModels.js";
import { ANTIGRAVITY_IDE_BASE_URL, ANTIGRAVITY_IDE_USER_AGENT, ANTIGRAVITY_IDE_VERSION } from "open-sse/providers/shared.js";
import { resolveKiroModels } from "open-sse/services/kiroModels.js";
import { resolveKimchiModels } from "open-sse/services/kimchiModels.js";
import { resolveQoderModels, routableQoderModels } from "open-sse/services/qoderModels.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { resolveZedModels } from "open-sse/shared/zedAuth.js";
import { resolveClineModels, resolveClinepassModels } from "open-sse/services/clinepassModels.js";
import { NOUS_MODELS_URL, normalizeNousModels } from "open-sse/services/nous.js";
import { resolveCommandCodeModels } from "open-sse/services/commandcodeModels.js";
import { resolveMiniMaxModels } from "open-sse/services/minimaxModels.js";
import { resolveCodeBuddyModels } from "open-sse/services/codebuddyModels.js";
import { installCodeBuddyMetadataSource } from "open-sse/providers/codebuddyMetadataOverride.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import codexProvider, { getCodexModelDisplayName } from "open-sse/providers/registry/codex.js";
import { sailTierInfo } from "open-sse/config/sail.js";
import { resolveCohereModels } from "open-sse/services/cohereModels.js";
import { resolvePollinationsModels } from "open-sse/services/pollinationsModels.js";
import { nanoGptMediaKinds, resolveNanoGptMediaModels, resolveNanoGptModels } from "open-sse/services/nanogptModels.js";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";
import { readReportedContextWindow, readOpenRouterContextWindow } from "open-sse/services/modelContext.js";
import { resolveOpenRouterCatalog, resolveOpenRouterRerankModels, resolveOpenRouterTranscriptionModels } from "open-sse/services/openrouterCatalog.js";
import { readOpenRouterCapabilities } from "open-sse/services/openrouterCapabilities.js";
import { getOpenRouterInputMix } from "@/lib/db/repos/usageRepo.js";
import { effectiveOpenRouterInputPrice, readOpenRouterPricing } from "@/shared/utils/openrouterPricing.js";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { resolveAlibabaModels } from "@/lib/alibabaModels.js";
import { resolveInferenceNetModels } from "@/lib/inferenceNetModels.js";
import { CONNECTION_MODEL_CATALOG_PROVIDERS } from "open-sse/config/connectionModelCatalog.js";
import { resolveConnectionModelCatalog } from "@/lib/connectionModelCatalog.js";

/**
 * Fill in what the provider omitted, in the field names the pickers already read.
 *
 * Live catalogs are inconsistent: commandcode reports isVL / isReasoning /
 * contextLength, cursor and zed report almost nothing. Consumers that seed a
 * model's capabilities (CLI-tool cards) otherwise fall back to a text-only,
 * non-reasoning default for every live model. The local registry already knows
 * most of it, so only fill gaps and never overwrite what the provider said.
 */
export const withModelCapabilities = (provider, models) => {
  if (!Array.isArray(models)) return [];

  return models.map((model) => {
    if (typeof model === "string") model = { id: model };
    const id = model?.id || model?.slug || model?.model;
    if (!id) return model;

    const declared = provider === "openrouter" ? readOpenRouterCapabilities(model) : null;
    const upstreamCaps = Array.isArray(model.capabilities) ? null : model.capabilities;
    const capabilities = declared && upstreamCaps ? { ...upstreamCaps, ...declared } : declared || upstreamCaps;
    const caps = getCapabilitiesForModel(provider, id, capabilities ? { capabilities } : null);
    const levels = model.thinking_levels ?? getThinkingLevels(provider, id, caps);
    const detectedContextLength = model.detectedContextLength ?? (provider === "openrouter"
      ? readOpenRouterContextWindow(model)
      : readReportedContextWindow(model));

    return {
      ...model,
      id,
      name: model.display_name || model.displayName || model.name || id,
      detectedContextLength,
      contextLength: detectedContextLength ?? model.contextLength ?? caps.contextWindow,
      // MiniMax advertises its own output limit per model; without it the
      // generic rule hides the value the catalogue reports.
      ...(provider === "minimax" ? { maxOutputTokens: model.maxOutputTokens ?? caps.maxOutput } : {}),
      isVL: model.isVL ?? caps.vision,
      isReasoning: model.isReasoning ?? caps.reasoning,
      ...((model.kind || declared?.kind) && { kind: model.kind || declared.kind }),
      ...(Array.isArray(levels) && levels.length > 0 ? { thinking_levels: levels } : {}),
    };
  });
};

const GEMINI_CLI_MODELS_URL = "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";

// Model discovery must identify as the same Codex CLI version as inference.
const CODEX_MODELS_URL = `https://chatgpt.com/backend-api/codex/models?client_version=${codexProvider.transport.cliVersion}`;

const parseOpenAIStyleModels = (data) => {
  if (Array.isArray(data)) return data;
  return data?.data || data?.models || data?.results || [];
};

const parseGeminiCliModels = (data) => {
  if (Array.isArray(data?.models)) {
    return data.models
      .map((item) => {
        const id = item?.id || item?.model || item?.name;
        if (!id) return null;
        return { id, name: item?.displayName || item?.name || id };
      })
      .filter(Boolean);
  }

  if (data?.models && typeof data.models === "object") {
    return Object.entries(data.models)
      .filter(([, info]) => !info?.isInternal)
      .map(([id, info]) => ({
        id,
        name: info?.displayName || info?.name || id,
      }));
  }

  return [];
};

const appendCodexReviewModels = (models) => models.flatMap((model) => {
  const id = model?.id || model?.slug || model?.model || model?.name;
  if (typeof id !== "string" || model.visibility === "hide" || model.disabled) return [];
  const name = model?.display_name || model?.displayName || model?.name || id;
  const normalized = { ...model, id, name };
  const isChatModel = !nonChatKind(model, id);
  if (!isChatModel || id.endsWith("-review")) return [normalized];
  return [
    normalized,
    {
      ...normalized,
      id: `${id}-review`,
      upstreamModelId: id,
      quotaFamily: "review",
    },
  ];
});

const parseCodexModels = (data) => appendCodexReviewModels(parseOpenAIStyleModels(data));

const createOpenAIModelsConfig = (url) => ({
  url,
  method: "GET",
  headers: { "Content-Type": "application/json" },
  authHeader: "Authorization",
  authPrefix: "Bearer ",
  parseResponse: parseOpenAIStyleModels
});

const getStaticProviderModels = (providerId) =>
  getModelsByProviderId(providerId).map((model) => ({
    ...model,
    id: model.id,
    name: model.name || model.id,
  }));

const REQUEST_TIMEOUT_MS = 15_000;
const DIRECT_RESOLVERS = new Set(["github", "kiro", "cline", "clinepass", "cursor", "zed"]);

async function catalogProxy(connection) {
  const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  if (proxy?.source === "error") throw new Error("Could not resolve connection proxy");
  return proxy;
}

async function fetchCatalog(connection, url, options, useProxyFetch = false) {
  const proxy = await catalogProxy(connection);
  const init = { cache: "no-store", redirect: "error", ...options, signal: options.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
  if (useProxyFetch || proxy?.connectionProxyEnabled || proxy?.vercelRelayUrl || proxy?.strictProxy) {
    return proxyAwareFetch(url, init, proxy);
  }
  return fetch(url, init);
}

async function resolveCloudflareModels(connection) {
  const accountId = connection.providerSpecificData?.accountId;
  if (!accountId) return { error: "Missing Cloudflare Account ID", status: 400 };
  const token = connection.apiKey || connection.accessToken;
  if (!token) return { error: "No API token found", status: 401 };

  try {
    const staticKinds = new Map(getStaticProviderModels("cloudflare-ai").map(model => [model.id, model.kind || "llm"]));
    const skip = /bge-|embedding|plamo-embedding|aura-|melotts|whisper|nova-|deepgram\/flux|pipecat|smart-turn|resnet|distilbert|m2m100|indictrans|llama-guard|reranker|image-classif|speech|asr/i;
    const images = /flux|stable-diffusion|dreamshaper|sdxl|phoenix|lucid|sd-v|imagen/i;
    const models = new Map();
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let pages = 1;
    for (let page = 1; page <= pages; page++) {
      const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?page=${page}&per_page=100`;
      const response = await fetchCatalog(connection, url, { headers: { Authorization: `Bearer ${token}` }, signal }, true);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (data.success === false || data.errors?.length) throw new Error("Cloudflare returned an API error");
      const info = data.result_info;
      pages = Number(info?.total_pages) || Math.ceil(Number(info?.total_count || 0) / Number(info?.per_page || 100)) || 1;
      if (pages > 20) throw new Error("Cloudflare catalog exceeds 20 pages");
      const rows = Array.isArray(data.result) ? data.result : Array.isArray(data) ? data : [];
      for (const row of rows) {
        // Cloudflare names the inference route separately from its internal UUID.
        const id = [row?.name, row?.id].find(value => typeof value === "string" && /^@(cf|hf)\//.test(value));
        if (!id || skip.test(id) || staticKinds.get(id) === "systemone") continue;
        const task = row.task?.name || row.type || "";
        if (/embedding|speech|classification|translation|rerank|audio|text.to.speech/i.test(task)) continue;
        const kind = staticKinds.get(id) === "image" || images.test(id) || /image.generation|text.to.image/i.test(task) ? "image" : "llm";
        const name = typeof row.name === "string" && row.name && row.name !== id ? row.name : id.split("/").pop().replace(/[-_]/g, " ").replace(/\b\w/g, char => char.toUpperCase());
        models.set(id, { id, name, kind, description: typeof row.description === "string" ? row.description : "" });
      }
    }
    if (models.size) return { models: [...models.values()] };
    throw new Error("Cloudflare returned no supported chat/image models");
  } catch (error) {
    const reason = error.name === "TypeError" ? "network request failed" : error.message;
    return { models: getStaticProviderModels("cloudflare-ai"), warning: `Failed to fetch Cloudflare models (${reason}); using static catalog.` };
  }
}

async function resolveCompatibleModels(connection) {
  const anthropic = isAnthropicCompatibleProvider(connection.provider);
  let base = connection.providerSpecificData?.baseUrl?.replace(/\/$/, "");
  if (!base) return { error: "No base URL configured for compatible provider", status: 400 };
  if (anthropic && base.endsWith("/messages")) base = base.slice(0, -9);
  const headers = connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {};
  if (anthropic) Object.assign(headers, { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01" });
  const response = await fetchCatalog(connection, `${base}/models`, { headers });
  return response.ok
    ? { models: parseOpenAIStyleModels(await response.json()) }
    : { error: `Failed to fetch models: ${response.status}`, status: response.status };
}

async function resolveNanoCatalog(connection, { kind, forceRefresh }) {
  const { provider } = connection;
  const options = { forceRefresh, proxyOptions: await catalogProxy(connection) };
  if (!kind || kind === "llm") return resolveNanoGptModels(provider, options);
  if (!nanoGptMediaKinds(provider).includes(kind)) return { models: [] };
  const { models } = await resolveNanoGptMediaModels(provider, kind, options);
  return { models: models.map(({ listedPricing, perImage, ...model }) => model) };
}

async function resolveOpenRouterModels(_connection, { kind }) {
  if (kind === "stt") return { models: await resolveOpenRouterTranscriptionModels() };
  if (kind === "rerank") return { models: await resolveOpenRouterRerankModels() };
  const [models, inputMix] = await Promise.all([resolveOpenRouterCatalog(), getOpenRouterInputMix()]);
  return { models: models.map((model) => ({
    ...model,
    effectiveInputPrice: effectiveOpenRouterInputPrice(readOpenRouterPricing(model.pricing), inputMix.get(model.id)),
  })) };
}

// Qoder shares one resolver across intl (qoder) and CN (qoder-cn); the
// credentials carry the connection's provider so qoderModels picks the right
// region's catalog endpoint, and the ids keep the provider prefix.
function buildQoderModelsResolver(providerId) {
  return {
    customResolver: async (connection) => {
      const credentials = {
        provider: providerId,
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
        refreshToken: connection.refreshToken,
        email: connection.email,
        displayName: connection.displayName,
        providerSpecificData: connection.providerSpecificData || {},
      };
      let warning;
      try {
        const result = await resolveQoderModels(credentials, {
          forceRefresh: true,
          proxyOptions: await catalogProxy(connection),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (result?.models?.length) {
          return {
            routable: routableQoderModels(result).map((m) => m.id),
            models: result.models.map((m) => ({
              id: m.id,
              name: m.name,
              contextLength: m.contextLength,
              isVL: m.isVL,
              isReasoning: m.isReasoning,
              maxOutputTokens: m.maxOutputTokens,
              description: m.description,
            })),
          };
        }
        warning = "Qoder returned no models; falling back to static catalog.";
      } catch (error) {
        warning = "Failed to fetch Qoder models.";
        console.warn("Failed to fetch Qoder models", error.name);
      }
      return { models: [], warning };
    },
  };
}

function buildCodeBuddyModelsResolver(providerId) {
  return {
    customResolver: async (connection) => {
      installCodeBuddyMetadataSource();
      let warning;
      try {
        const result = await resolveCodeBuddyModels(connection, providerId, {
          fetchImpl: (url, init) => fetchCatalog(connection, url, init),
          forceRefresh: true,
          log: console,
          onCredentialsRefreshed: async (refreshed) => {
            await updateProviderCredentials(connection.id, {
              ...refreshed,
              existingProviderSpecificData: connection.providerSpecificData || {},
            });
            if (refreshed.accessToken) connection.accessToken = refreshed.accessToken;
            if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
          },
        });
        if (result?.models?.length) return result;
        warning = "CodeBuddy returned no models; falling back to static catalog.";
      } catch (error) {
        warning = "Failed to fetch CodeBuddy models.";
        console.warn("Failed to fetch CodeBuddy models", error.name);
      }
      return { models: [], warning };
    },
  };
}

// Provider models endpoints configuration
const PROVIDER_MODELS_CONFIG = {
  ...Object.fromEntries(REGISTRY_MODEL_ENDPOINTS.map((id) => [
    id, createOpenAIModelsConfig(PROVIDERS[id]?.validateUrl),
  ])),
  blackbox: createOpenAIModelsConfig("https://api.blackbox.ai/v1/models"),
  "alitp-intl": createOpenAIModelsConfig("https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/models"),
  "xiaomi-tokenplan": createOpenAIModelsConfig((conn) => `${resolveXiaomiTokenplanBaseUrl(conn)}/models`),
  glm: createOpenAIModelsConfig("https://api.z.ai/api/paas/v4/models"),
  "glm-cn": createOpenAIModelsConfig("https://open.bigmodel.cn/api/coding/paas/v4/models"),
  kimi: (conn) => {
    if (isKimiPlatformApiKey(conn.apiKey)) return createOpenAIModelsConfig(KIMI_PLATFORM_MODELS_URL);
    const coding = createOpenAIModelsConfig("https://api.kimi.com/coding/v1/models");
    return conn.apiKey
      ? { ...coding, authHeader: "x-api-key", authPrefix: "" }
      : { ...coding, headers: buildKimiHeaders(conn.providerSpecificData?.deviceId) };
  },
  ...Object.fromEntries(["minimax-code", "minimax-code-global", "opencode-go", "opencode-zen", "kilocode"].map((id) => {
    const { url, type } = AI_PROVIDERS[id]?.modelsFetcher || {};
    return [id, {
      ...createOpenAIModelsConfig(url),
      public: true,
      parseResponse: type === "minimax-code" ? (data) => FILTERS[type](data?.data ?? data?.models ?? data) : parseOpenAIStyleModels,
    }];
  })),
  "muse": {
    url: "https://api.meta.ai/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json", "x-api-version": "1.0.0" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data || [],
  },
  // OAuth (sk-ant-oat) token: Bearer + oauth beta header. Live list lets new
  // Claude models show up without waiting for a 9router release.
  claude: {
    url: "https://api.anthropic.com/v1/models?limit=1000",
    method: "GET",
    headers: {
      "Anthropic-Version": "2023-06-01",
      "Anthropic-Beta": "oauth-2025-04-20",
      "Content-Type": "application/json"
    },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => (data.data || []).map((m) => ({ id: m.id, name: m.display_name || m.id }))
  },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authQuery: "key", // Use query param for API key
    parseResponse: (data) => (data.models || [])
      .filter((m) => m.supportedGenerationMethods?.includes("generateContent") !== false)
      .map((m) => ({ id: m.name?.replace(/^models\//, ""), name: m.displayName,
        contextLength: m.inputTokenLimit, maxOutputTokens: m.outputTokenLimit }))
  },
  codex: {
    ...createOpenAIModelsConfig(CODEX_MODELS_URL),
    headers: { Accept: "application/json", originator: "codex_cli_rs" },
    parseResponse: parseCodexModels,
  },
  antigravity: {
    url: `${ANTIGRAVITY_IDE_BASE_URL}/v1internal:fetchAvailableModels`,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": ANTIGRAVITY_IDE_USER_AGENT,
      "X-Client-Name": "antigravity",
      "X-Client-Version": ANTIGRAVITY_IDE_VERSION,
    },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    body: {},
    parseResponse: (data) => Object.entries(data?.models || {})
      .filter(([id, info]) => !info?.isInternal && !id.includes("-disabled") && !id.startsWith("tab_"))
      .map(([id, info]) => ({
        id,
        name: info?.displayName || id,
        contextLength: info?.maxTokens,
        maxOutputTokens: info?.maxOutputTokens,
        isVL: !!info?.supportsImages,
        isReasoning: !!info?.supportsThinking,
      }))
  },
  github: {
    customResolver: async (conn) => (await resolveCopilotModels(conn, {
      forceRefresh: true,
      log: console,
      onCredentialsRefreshed: (refreshed) => updateProviderCredentials(conn.id, {
        ...refreshed, existingProviderSpecificData: conn.providerSpecificData || {},
      }),
    })) ?? { models: [], warning: "Copilot returned no models." },
  },
  openai: createOpenAIModelsConfig("https://api.openai.com/v1/models"),
  openrouter: { customResolver: resolveOpenRouterModels, raw: true },
  sail: { ...createOpenAIModelsConfig("https://api.sailresearch.com/v1/models"), proxyFetch: true, raw: true },
  "cloudflare-ai": { customResolver: resolveCloudflareModels, raw: true },
  "inference-net": { raw: true, customResolver: async (connection, { kind }) => {
    const result = await resolveInferenceNetModels(connection);
    if (result.error) return result;
    const selectedKind = ["embedding", "systemone"].includes(kind) ? kind : "llm";
    return { models: result.models.filter(model => model.kind === selectedKind) };
  } },
  nous: {
    ...createOpenAIModelsConfig(NOUS_MODELS_URL),
    parseResponse: normalizeNousModels,
  },
  commandcode: {
    customResolver: async (conn) => {
      const result = await resolveCommandCodeModels((url, init) => fetchCatalog(conn, url, init));
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("commandcode"),
        warning: "CommandCode returned no live models; falling back to static catalog.",
      };
    },
  },
  minimax: {
    customResolver: async (conn) => (await resolveMiniMaxModels(conn, (url, init) => fetchCatalog(conn, url, init), true)) ?? {
      models: getStaticProviderModels("minimax"),
      warning: "MiniMax returned no live models; falling back to static catalog.",
    },
  },
  anthropic: {
    url: "https://api.anthropic.com/v1/models?limit=1000",
    method: "GET",
    headers: {
      "Anthropic-Version": "2026-10-21",
      "Content-Type": "application/json"
    },
    authHeader: "x-api-key",
    parseResponse: (data) => data.data || []
  },

  ...Object.fromEntries(ALIBABA_CATALOG_PROVIDERS.map((id) => [id, { customResolver: resolveAlibabaModels, raw: true }])),
  ...Object.fromEntries(CONNECTION_MODEL_CATALOG_PROVIDERS.map((id) => [id, { customResolver: resolveConnectionModelCatalog, raw: true }])),
  ...Object.fromEntries(NANO_GPT_PROVIDERS.map((id) => [id, { customResolver: resolveNanoCatalog, raw: true }])),
  "volcengine-ark": createOpenAIModelsConfig("https://ark.cn-beijing.volces.com/api/coding/v3/models"),
  byteplus: createOpenAIModelsConfig("https://ark.ap-southeast.bytepluses.com/api/coding/v3/models"),

  // OpenAI-compatible API key providers
  deepseek: createOpenAIModelsConfig("https://api.deepseek.com/models"),
  groq: createOpenAIModelsConfig("https://api.groq.com/openai/v1/models"),
  xai: createOpenAIModelsConfig("https://api.x.ai/v1/models"),
  mistral: createOpenAIModelsConfig("https://api.mistral.ai/v1/models"),
  perplexity: createOpenAIModelsConfig(PROVIDERS.perplexity?.validateUrl),
  together: createOpenAIModelsConfig("https://api.together.xyz/v1/models"),
  fireworks: createOpenAIModelsConfig("https://api.fireworks.ai/inference/v1/models"),
  cerebras: createOpenAIModelsConfig("https://api.cerebras.ai/v1/models"),
  cohere: { raw: true, customResolver: async (connection, { forceRefresh }) => resolveCohereModels(connection, {
    forceRefresh, proxyOptions: await catalogProxy(connection),
  }) },
  pollinations: { raw: true, customResolver: async (connection, { forceRefresh }) => resolvePollinationsModels(connection, {
    forceRefresh, proxyOptions: connection.id ? await catalogProxy(connection) : {},
  }) },
  nebius: createOpenAIModelsConfig("https://api.studio.nebius.ai/v1/models"),
  siliconflow: createOpenAIModelsConfig("https://api.siliconflow.com/v1/models"),
  hyperbolic: createOpenAIModelsConfig("https://api.hyperbolic.xyz/v1/models"),
  ollama: createOpenAIModelsConfig("https://ollama.com/api/tags"),
  // ollama-local: url resolved dynamically below via providerSpecificData.baseUrl
  nanobanana: createOpenAIModelsConfig("https://api.nanobananaapi.ai/v1/models"),
  chutes: createOpenAIModelsConfig("https://llm.chutes.ai/v1/models"),
  nvidia: createOpenAIModelsConfig("https://integrate.api.nvidia.com/v1/models"),
  assemblyai: createOpenAIModelsConfig("https://api.assemblyai.com/v1/models"),
  atria: createOpenAIModelsConfig("https://api.atria-asi.ai/v1/models"),
  kimchi: {
    customResolver: async (connection) => {
      const result = await resolveKimchiModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
        providerSpecificData: connection.providerSpecificData || {},
      }, { forceRefresh: true, log: console, proxyOptions: await catalogProxy(connection) });
      if (result?.models?.length) {
        return { models: result.models };
      }
      return {
        models: getStaticProviderModels("kimchi"),
        warning: "Kimchi returned no live models; falling back to static catalog.",
      };
    }
  },
  cursor: {
    customResolver: async (connection) => {
      const result = await resolveCursorModels({
        accessToken: connection.accessToken,
        providerSpecificData: connection.providerSpecificData || {},
      }, { forceRefresh: true, log: console });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("cursor"),
        warning: "Cursor returned no live models; falling back to static catalog.",
      };
    },
  },
  // Zed has no static catalog by design (live /models only) — same cursor
  // direct pattern: resolve with the connection's own credentials (never
  // exposed to the browser), return rich metadata, drop disabled entries.
  // Empty/failure yields an explicit warning, never a silent zero list.
  zed: {
    customResolver: async (connection) => {
      try {
        const result = await resolveZedModels({
          accessToken: connection.accessToken,
          providerSpecificData: connection.providerSpecificData || {},
        }, { config: ZED_HOSTED_CONFIG, forceRefresh: true, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        const models = (result?.models || [])
          .filter((m) => m && !m.isDisabled)
          .map((m) => ({
            id: m.id,
            name: m.name || m.id,
            provider: m.provider,
            contextLength: m.contextLength,
            contextLengthInMaxMode: m.contextLengthInMaxMode,
            maxOutputTokens: m.maxOutputTokens,
            supportsTools: m.supportsTools,
            supportsImages: m.supportsImages,
            supportsThinking: m.supportsThinking,
            supportsDisablingThinking: m.supportsDisablingThinking,
            supportsFastMode: m.supportsFastMode,
            supportsServerSideCompaction: m.supportsServerSideCompaction,
            supportedEffortLevels: m.supportedEffortLevels || [],
            supportsStreamingTools: m.supportsStreamingTools,
            supportsParallelToolCalls: m.supportsParallelToolCalls,
          }));
        if (models.length > 0) return { models };
        return { models: [], warning: "Zed returned no live models." };
      } catch (error) {
        console.warn("Failed to fetch Zed models", error.name);
        return { models: [], warning: "Failed to fetch Zed models." };
      }
    },
  },

  // Cline/ClinePass share api.cline.bot/api/v1/models. The service layer already
  // handles Bearer-vs-`workos:` auth and swallows failures into null, so these follow
  // the cursor direct pattern (no refreshFn) and only differ in filtering:
  // cline returns the whole catalog verbatim, clinepass keeps cline-pass/* only.
  cline: {
    customResolver: async (connection) => {
      const result = await resolveClineModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
      });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("cline"),
        warning: "Cline returned no live models; falling back to static catalog.",
      };
    },
  },
  clinepass: {
    customResolver: async (connection) => {
      const result = await resolveClinepassModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
      });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("clinepass"),
        warning: "ClinePass returned no live models; falling back to static catalog.",
      };
    },
  },

  // Custom resolvers (non-OpenAI-shaped APIs / token-refresh flows)
  kiro: {
    customResolver: async (connection) => {
      const credentials = {
        accessToken: connection.accessToken,
        refreshToken: connection.refreshToken,
        providerSpecificData: connection.providerSpecificData || {}
      };
      let warning;
      try {
        const result = await resolveKiroModels(credentials, {
          forceRefresh: true,
          log: console,
          onCredentialsRefreshed: async (refreshed) => {
            if (refreshed?.accessToken) {
              await updateProviderCredentials(connection.id, {
                accessToken: refreshed.accessToken,
                refreshToken: refreshed.refreshToken || connection.refreshToken,
                expiresIn: refreshed.expiresIn,
              });
              connection.accessToken = refreshed.accessToken;
              if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
            }
          }
        });
        if (result?.models?.length) {
          return {
            models: result.models.map((m) => ({
              id: m.id,
              name: m.name,
              upstreamModelId: m.upstreamModelId,
              contextLength: m.contextLength,
              rateMultiplier: m.rateMultiplier,
              capabilities: m.capabilities,
              description: m.description
            }))
          };
        }
        warning = "Kiro returned no models; falling back to static catalog.";
      } catch (error) {
        warning = "Failed to fetch Kiro models.";
        console.warn("Failed to fetch Kiro models", error.name);
      }
      return { models: [], warning };
    }
  },
  qoder: buildQoderModelsResolver("qoder"),
  "qoder-cn": buildQoderModelsResolver("qoder-cn"),
  "codebuddy-cn": buildCodeBuddyModelsResolver("codebuddy-cn"),
  "codebuddy-intl": buildCodeBuddyModelsResolver("codebuddy-intl"),
  "gemini-cli": {
    ...createOpenAIModelsConfig(GEMINI_CLI_MODELS_URL),
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "google-api-nodejs-client/9.15.1",
      "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
    },
    body: (conn) => ({ project: conn.projectId || conn.providerSpecificData?.projectId }),
    parseResponse: parseGeminiCliModels,
  },
  "grok-cli": {
    customResolver: async (connection) => {
      const result = await resolveGrokCliModels({
        ...connection,
        connectionId: connection.id,
      }, {
        log: console,
        proxyOptions: await catalogProxy(connection),
        fetchFn: (url, init) => fetchCatalog(connection, url, init),
        onCredentialsRefreshed: async (refreshed) => {
          await updateProviderCredentials(connection.id, {
            ...refreshed,
            existingProviderSpecificData: connection.providerSpecificData || {},
          });
        },
      });
      if (result.models.length) return result;
      return {
        models: getStaticProviderModels("grok-cli"),
        warning: "Grok CLI returned no live models.",
      };
    },
  },
  "ollama-local": {
    customResolver: async (connection) => {
      const url = `${resolveOllamaLocalHost(connection)}/api/tags`;
      const response = await fetchCatalog(connection, url, {
        method: "GET",
        headers: { "Content-Type": "application/json" }
      });
      if (!response.ok) {
        return { error: `Failed to fetch models: ${response.status}`, status: response.status };
      }
      const data = await response.json();
      return { models: parseOpenAIStyleModels(data) };
    }
  }
};


const REFRESHABLE = new Set(["claude", "codex", "antigravity", "gemini-cli", "kimi", "xai"]);
const MODEL_FIELDS = [
  "upstreamModelId", "quotaFamily", "contextLength", "maxOutputTokens", "rateMultiplier", "description",
  "isVL", "isReasoning", "provider", "contextLengthInMaxMode", "supportsTools", "supportsImages",
  "supportsThinking", "supportsDisablingThinking", "supportsFastMode", "supportsServerSideCompaction",
  "supportedEffortLevels", "supportsStreamingTools", "supportsParallelToolCalls",
];

function nonChatKind(model, id) {
  const type = model.kind || model.type;
  if (["image", "embedding", "stt", "tts", "video", "systemone", "imageToText", "rerank", "realtime", "parse", "async"].includes(type)) return type;
  if (/embed/i.test(id)) return "embedding";
  if (/^(whisper|gpt-.*-transcribe)/i.test(id)) return "stt";
  if (/^(tts-|gpt-.*-tts)/i.test(id)) return "tts";
  if (/^(gpt-image|dall-e|imagen-|flux-)|-image(-preview)?$/i.test(id)) return "image";
  return null;
}

function normalizeCatalog(provider, rows) {
  const known = new Map(getModelsByProviderId(provider).map((m) => [m.id, m]));
  const models = new Map();
  for (const row of rows) {
    const m = typeof row === "string" ? { id: row } : row;
    const raw = m?.id ?? m?.slug ?? m?.model ?? m?.name;
    if (typeof raw !== "string" || !raw.trim() || m.isDisabled || m.disabled || m.hidden) continue;
    const id = raw.trim();
    if (models.has(id) || /[\x00-\x1f]/.test(id)) continue;
    const original = known.get(id);
    const kind = original?.kind || original?.type || nonChatKind(m, id);
    const outputs = m.architecture?.output_modalities;
    if (!kind && Array.isArray(outputs) && !outputs.includes("text")) continue;
    if (!kind && /^(rerank|moderation|audio|realtime|fine-tuning)$/.test(m.type)) continue;
    if (!original && /^(omni-moderation|text-moderation|sora-|gpt-.*-realtime)/i.test(id)) continue;
    const name = [m.display_name, m.displayName, m.name, original?.name].find((v) => typeof v === "string" && v.trim());
    const model = { id, name: provider === "codex" ? getCodexModelDisplayName(id, name) : name || id };
    if (m.isFree === true) model.isFree = true;
    if (kind) model.kind = kind;
    for (const key of MODEL_FIELDS) {
      const value = m[key];
      if (["string", "number", "boolean"].includes(typeof value)) model[key] = value;
      if (key === "supportedEffortLevels" && Array.isArray(value)) model[key] = value.filter((v) => typeof v === "string");
    }
    if (provider === "nous") model.upstreamModelId = id;
    if (provider === "kiro" || provider === "kimchi") model.capabilities = m.capabilities;
    if (provider === "zed" && m.supportsTools) model.capabilities = { tools: true };
    model.isVL ??= m.supportsImages;
    model.isReasoning ??= m.supportsThinking ?? m.supportsReasoning;
    model.detectedContextLength = readReportedContextWindow(m);
    model.contextLength ??= m.maxInputTokens;
    model.maxOutputTokens ??= m.max_output_tokens ?? m.top_provider?.max_completion_tokens ?? m.limit?.output;
    if (typeof model.isVL !== "boolean") delete model.isVL;
    if (typeof model.isReasoning !== "boolean") delete model.isReasoning;
    if (!Number.isFinite(model.contextLength) || model.contextLength <= 0) delete model.contextLength;
    if (!Number.isFinite(model.maxOutputTokens) || model.maxOutputTokens <= 0) delete model.maxOutputTokens;
    models.set(id, model);
  }
  return withModelCapabilities(provider, [...models.values()]);
}

async function requestModels(conn, config, options) {
  if (DIRECT_RESOLVERS.has(conn.provider) && (await catalogProxy(conn))?.strictProxy) {
    return { models: [], warning: "Model discovery does not support this strict proxy." };
  }
  if (config.customResolver) return config.customResolver(conn, options);
  const token = conn.apiKey || conn.accessToken;
  if (!config.public && !token) return { error: "No valid token found", status: 401 };
  let url = typeof config.url === "function" ? config.url(conn) : config.url;
  if (conn.provider === "llm7" && conn.providerSpecificData?.baseUrl) {
    url = conn.providerSpecificData.baseUrl.replace(/\/$/, "") + "/models";
  }
  if (!url) return { error: "Missing models endpoint", status: 400 };
  const headers = { ...config.headers };
  if (config.authQuery) {
    const target = new URL(url);
    target.searchParams.set(config.authQuery, token);
    url = target.toString();
  } else if (!config.public && config.authHeader) {
    headers[config.authHeader] = (config.authPrefix || "") + token;
  }
  if (conn.provider === "codex" && conn.providerSpecificData?.chatgptAccountId) {
    headers["ChatGPT-Account-Id"] = conn.providerSpecificData.chatgptAccountId;
  }
  const body = typeof config.body === "function" ? config.body(conn) : config.body;
  const response = await fetchCatalog(conn, url, { method: config.method, headers, body: JSON.stringify(body) }, config.proxyFetch);
  if (!response.ok) return { error: `Failed to fetch models: ${response.status}`, status: response.status };
  const data = await response.json();
  const models = config.parseResponse(data);
  if (!Array.isArray(models)) return { error: "Invalid models response", status: 502 };
  if (conn.provider === "sail") {
    return { models: models.flatMap(model => {
      const meta = getModelMeta("sail", model.id);
      if (meta?.kind === "async" && options.kind !== "async") return [];
      return meta ? [{ ...model, ...sailTierInfo(meta, options.kind === "async") }] : [model];
    }) };
  }
  return { models: conn.provider === "api-airforce" ? FILTERS["airforce-free"](models) : models };
}

export async function discoverConnectionModels(conn, { kind = null, forceRefresh = false } = {}) {
  const { provider } = conn;
  const compatible = isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider) || isCustomSystemoneProvider(provider);
  const entry = compatible ? { customResolver: resolveCompatibleModels, raw: true }
    : Object.hasOwn(PROVIDER_MODELS_CONFIG, provider) && PROVIDER_MODELS_CONFIG[provider];
  const config = typeof entry === "function" ? entry(conn) : entry;
  if (!config) return { error: "Model listing unavailable for this connection", status: 400 };
  const options = { kind, forceRefresh };
  let result = await requestModels(conn, config, options);
  if (result.status === 401 && !conn.apiKey && conn.refreshToken && REFRESHABLE.has(provider)) {
    const refreshed = await checkAndRefreshToken(provider, conn, { force: true });
    if (refreshed.accessToken && refreshed.accessToken !== conn.accessToken) result = await requestModels(refreshed, config, options);
  }
  if (result.error) return result;
  return {
    ...result,
    models: config.raw ? withModelCapabilities(provider, result.models) : normalizeCatalog(provider, result.models || []),
  };
}

const ACCOUNT_CATALOG_TTL_MS = 5 * 60 * 1000;
const MAX_ACCOUNT_CATALOGS = 256;
const accountCatalogs = globalThis._providerModelListCache ||= new Map();

export function clearProviderModelListCache() {
  accountCatalogs.clear();
}

export function getAccountCatalog(connection, options = {}) {
  // These resolvers already own refresh and caching (including settings changes).
  if (NANO_GPT_PROVIDERS.includes(connection.provider) || ALIBABA_CATALOG_PROVIDERS.includes(connection.provider)
    || CONNECTION_MODEL_CATALOG_PROVIDERS.includes(connection.provider)) return discoverConnectionModels(connection, options);
  const key = JSON.stringify([connection.provider, connection.id, options.kind || null]);
  const existing = accountCatalogs.get(key);
  if (!options.forceRefresh && existing && existing.version === connection.updatedAt && existing.expiresAt > Date.now()) return existing.task;

  const entry = { version: connection.updatedAt, expiresAt: Date.now() + ACCOUNT_CATALOG_TTL_MS };
  const remove = () => { if (accountCatalogs.get(key) === entry) accountCatalogs.delete(key); };
  entry.task = discoverConnectionModels(connection, options).then((result) => {
    if (result.error) remove();
    return result;
  }, (error) => { remove(); throw error; });
  if (accountCatalogs.size >= MAX_ACCOUNT_CATALOGS && !accountCatalogs.has(key)) {
    accountCatalogs.delete(accountCatalogs.keys().next().value);
  }
  accountCatalogs.set(key, entry);
  return entry.task;
}
