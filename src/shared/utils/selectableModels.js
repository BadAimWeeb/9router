import { filterAvailableAccounts, getEarliestModelLockUntil } from "open-sse/services/accountFallback.js";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { ALIBABA_STUDIO_PROVIDER, formatAlibabaStudioModel, getAlibabaStudioRegion } from "open-sse/config/alibabaStudio.js";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";
import { CONNECTION_MODEL_CATALOG_PROVIDERS } from "open-sse/config/connectionModelCatalog.js";
import { applyQoderModelNames, getCustomSystemoneModels } from "@/shared/utils/providerCustomModels";
import { getModelsByProviderId, getModelKind, isNonChatModel } from "@/shared/constants/models";
import {
  OAUTH_PROVIDERS,
  APIKEY_PROVIDERS,
  FREE_PROVIDERS,
  FREE_TIER_PROVIDERS,
  AI_PROVIDERS,
  isOpenAICompatibleProvider,
  isAnthropicCompatibleProvider,
  isCustomSystemoneProvider,
  getProviderAlias,
} from "@/shared/constants/providers";
import { getDeactivatedProviderIds } from "@/shared/utils/connectionStatus";

// Provider order: OAuth first, then Free Tier, then API Key (matches dashboard/providers)
export const PROVIDER_ORDER = [
  ...Object.keys(OAUTH_PROVIDERS),
  ...Object.keys(FREE_PROVIDERS),
  ...Object.keys(FREE_TIER_PROVIDERS),
  ...Object.keys(APIKEY_PROVIDERS),
];

// Authentication requirements are independent of billing category: no-auth
// providers such as SearXNG can live outside the "free" group.
export const NO_AUTH_PROVIDER_IDS = Object.keys(AI_PROVIDERS)
  .filter((id) => AI_PROVIDERS[id].noAuth && !AI_PROVIDERS[id].hidden);

// Only these registry validation URLs are also OpenAI-style model catalogs.
export const REGISTRY_MODEL_ENDPOINTS = [
  "api-airforce", "baidu", "bazaarlink", "bluesminds", "deeprelay", "featherless",
  "kilo-gateway", "llm7", "morph", "opendesign-go", "poolside", "qwencloud", "sambanova",
  "sensenova", "sensenova-intl", "tencent", "tokenrouter", "venice", "xiaomi-mimo",
];

// Account entitlements, regions, and endpoints must not share a catalog snapshot.
const ACCOUNT_CATALOG_PROVIDERS = new Set([
  "cursor", "cline", "clinepass", "zed", "claude", "commandcode", "antigravity", "cohere", "pollinations",
  "cloudflare-ai", "sail", "inference-net", "ollama-local", "kimi", "openrouter",
  ...CONNECTION_MODEL_CATALOG_PROVIDERS, ...NANO_GPT_PROVIDERS, ...ALIBABA_CATALOG_PROVIDERS,
]);

export const LIVE_CATALOG_PROVIDERS = [
  ...ACCOUNT_CATALOG_PROVIDERS,
  ...REGISTRY_MODEL_ENDPOINTS.filter((id) => !ACCOUNT_CATALOG_PROVIDERS.has(id)),
  "codebuddy-cn", "codebuddy-intl", "codex", "gemini-cli", "github", "grok-cli", "kiro", "kimchi", "qoder", "qoder-cn",
  "anthropic", "atria", "byteplus", "cerebras", "chutes", "deepseek", "fireworks", "gemini", "groq", "hyperbolic",
  "minimax", "mistral", "muse", "nebius", "nous", "nvidia", "ollama", "openai", "perplexity", "siliconflow", "together",
  "volcengine-ark", "xai", "blackbox", "xiaomi-tokenplan", "glm", "glm-cn", "minimax-code", "minimax-code-global",
  "opencode-go", "opencode-zen", "kilocode",
];

const BAD_STATUSES = new Set(["error", "expired", "failed", "invalid"]);

export function selectCatalogAccount(connections, lastFailed) {
  const now = Date.now();
  const available = filterAvailableAccounts(connections).filter((conn) => {
    if (conn.isActive === false || BAD_STATUSES.has(conn.testStatus) || getEarliestModelLockUntil(conn)) return false;
    const expiresAt = conn.expiresAt || conn.tokenExpiresAt;
    if (!conn.apiKey && !conn.refreshToken && expiresAt && new Date(expiresAt).getTime() <= now) return false;
    return true;
  });
  // Preserve connection priority within each health tier.
  const healthy = (conn) => conn.testStatus === "active" || conn.testStatus === "success";
  const ordered = [...available.filter(healthy), ...available.filter((conn) => !healthy(conn))];
  const index = ordered.findIndex((conn) => conn.id === lastFailed);
  return ordered[index + 1] || ordered[0];
}

export function supportsLiveCatalog(connection) {
  return LIVE_CATALOG_PROVIDERS.includes(connection.provider) && connection.isActive !== false;
}

export function supportsSharedCatalog(connection) {
  return supportsLiveCatalog(connection) && !ACCOUNT_CATALOG_PROVIDERS.has(connection.provider);
}

export async function loadAccountCatalogs(connections, { kind, signal } = {}) {
  const accounts = connections.filter((connection) => connection?.id && connection.isActive !== false
    && ACCOUNT_CATALOG_PROVIDERS.has(connection.provider) && connection.provider !== "openrouter"
    && (!kind || (AI_PROVIDERS[connection.provider]?.serviceKinds || ["llm"]).includes(kind)));
  const catalogs = await Promise.all(accounts.map(async (connection) => {
    const { provider } = connection;
    const scopedKind = kind && (NANO_GPT_PROVIDERS.includes(provider) || provider === "inference-net" || provider === "sail");
    const query = scopedKind ? `?kind=${encodeURIComponent(kind)}` : "";
    try {
      const response = await fetch(`/api/providers/${encodeURIComponent(connection.id)}/models${query}`, { cache: "no-store", signal });
      if (!response.ok) return null;
      const { models } = await response.json();
      return Array.isArray(models) ? models : null;
    } catch (error) {
      if (!signal?.aborted) console.warn("Could not load account models", provider, error.name);
      return null;
    }
  }));

  const grouped = new Map();
  catalogs.forEach((models, index) => {
    if (!models) return;
    const { provider, providerSpecificData } = accounts[index];
    if (!models.length && !["cohere", "pollinations", ALIBABA_STUDIO_PROVIDER].includes(provider) && !NANO_GPT_PROVIDERS.includes(provider)) return;
    const region = provider === ALIBABA_STUDIO_PROVIDER ? getAlibabaStudioRegion(providerSpecificData?.region) : null;
    let byId = grouped.get(provider);
    if (!byId) grouped.set(provider, byId = new Map());
    for (const model of models) {
      if (!model?.id) continue;
      const id = region ? formatAlibabaStudioModel(region.id, model.id) : model.id;
      if (!byId.has(id)) byId.set(id, id === model.id ? model : { ...model, id });
    }
  });
  return Object.fromEntries([...grouped].map(([provider, byId]) => {
    const models = [...byId.values()];
    return [provider, provider === "cloudflare-ai" ? mergeCatalogModels(provider, models) : models];
  }));
}

export function mergeCatalogModels(provider, models) {
  const byId = new Map(models.map((model) => [model.id, model]));
  if (!byId.size) return [];
  for (const model of getModelsByProviderId(provider)) {
    if (byId.has(model.id)) continue;
    const kind = getModelKind(model);
    const base = model.upstreamModelId || (model.id.endsWith("[1m]") && model.id.slice(0, -4));
    if ((kind && kind !== "llm") || (base && byId.has(base))) {
      byId.set(model.id, model);
    }
  }
  return [...byId.values()];
}

export function activeCatalogProviders(connections) {
  return new Set(connections.filter(supportsSharedCatalog).map((conn) => conn.provider));
}

export function catalogModelsByProvider(catalogs) {
  return Object.fromEntries([...catalogs].map(([id, entry]) => [id, mergeCatalogModels(id, entry.models)]));
}

/**
 * Capabilities carried by a live catalog row, when the provider reports any.
 *
 * Live rows use their own field names (isVL / isReasoning / contextLength) and some
 * providers return only {id,name}; undefined lets callers fall back to /api/models.
 */
export const liveModelCaps = (model) => {
  if (!model) return undefined;
  const { isVL, isReasoning, contextLength, maxTokens, maxOutputTokens, thinking_levels } = model;
  const declared = model.capabilities && !Array.isArray(model.capabilities) ? model.capabilities : undefined;
  const hasLevels = Array.isArray(thinking_levels) && thinking_levels.length > 0;
  if (
    isVL === undefined &&
    isReasoning === undefined &&
    contextLength === undefined &&
    maxTokens === undefined &&
    maxOutputTokens === undefined &&
    !declared &&
    !hasLevels
  ) {
    return undefined;
  }
  return {
    ...declared,
    vision: isVL ?? declared?.vision ?? false,
    reasoning: isReasoning ?? declared?.reasoning ?? false,
    contextWindow: contextLength ?? declared?.contextWindow,
    maxOutput: maxOutputTokens ?? maxTokens ?? declared?.maxOutput,
    ...(hasLevels ? { thinking_levels } : {}),
  };
};

export const TYPED_KINDS = new Set(["image", "video", "tts", "stt", "embedding", "imageToText", "systemone", "realtime", "rerank", "parse", "async"]);

export function buildStandardProviderModels({ alias, hardcodedModels, customModels, modelAliases, kindFilter, modelDisplayNames }) {
  const typed = TYPED_KINDS.has(kindFilter);
  const catalog = typed
    ? hardcodedModels.filter((m) => getModelKind(m) === kindFilter)
    : hardcodedModels;
  const catalogIds = new Set(catalog.map((m) => m.id));
  // Aliases carry no kind. In the chat picker, providers with a catalog only
  // expose aliases whose name is the model ID (the old Add Model pattern).
  const aliasModels = typed ? [] : Object.entries(modelAliases).flatMap(([name, value]) => {
    if (!value.startsWith(`${alias}/`)) return [];
    const id = value.slice(alias.length + 1);
    if (catalogIds.has(id) || (catalog.length > 0 && name !== id)) return [];
    return [{ id, name, value, isCustom: true }];
  });

  const aliasIds = new Set(aliasModels.map((m) => m.id));
  const registeredModels = customModels
    .filter((m) => m.providerAlias === alias && !catalogIds.has(m.id) && !aliasIds.has(m.id))
    .filter((m) => !typed || getModelKind(m) === kindFilter)
    .map((m) => ({ id: m.id, name: m.displayName || m.name || m.id, value: `${alias}/${m.id}`, kind: getModelKind(m), isCustom: true }));

  const merged = [
    ...applyQoderModelNames(catalog, customModels, alias).map((m) => ({
      id: m.id, name: modelDisplayNames?.[`${alias}/${m.id}`] || m.name || m.id, value: `${alias}/${m.id}`, kind: getModelKind(m), caps: liveModelCaps(m),
    })),
    ...aliasModels,
    ...registeredModels,
  ];
  const chatPicker = !kindFilter || kindFilter === "llm";
  const seen = new Set();
  return merged.filter((m) => {
    // Exclude dedicated services before deduplication: chat can use the same upstream ID.
    if (chatPicker && m.kind && m.kind !== "llm" && !(m.isCustom && m.kind === "imageToText")) return false;
    if (seen.has(m.value)) return false;
    seen.add(m.value);
    return true;
  });
}

export const ALL_PROVIDERS = { ...OAUTH_PROVIDERS, ...FREE_PROVIDERS, ...FREE_TIER_PROVIDERS, ...APIKEY_PROVIDERS };

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * Build the grouped, ordered, filtered model list shown by the pickers.
 *
 * @param {object} input
 * @param {Array} [input.connections]     Connections eligible for selection (optional).
 * @param {Array} [input.allConnections]  Every connection, used to resolve custom-provider display names.
 * @param {string|null} [input.kindFilter]  e.g. "image" | "webSearch"; null/undefined = LLM picker.
 * @param {object} [input.modelAliases]   aliasName -> "providerAlias/modelId"
 * @param {Array}  [input.providerNodes]  Compatible-provider nodes
 * @param {Array}  [input.customModels]   Rows from /api/models/custom
 * @param {object} [input.disabledModels] alias -> [modelId]
 * @param {object} [input.liveModels]     { cursor: [], cline: [], clinepass: [], zed: [] }
 * @returns {Object<string, {name: string, alias: string, color: string, models: Array}>}
 */
export function buildModelGroups({
  connections,
  allConnections,
  kindFilter = null,
  modelAliases = {},
  providerNodes = [],
  customModels = [],
  modelDisplayNames = {},
  disabledModels = {},
  liveModels = {},
  providers = ALL_PROVIDERS,
} = {}) {
  const effectiveConnections = asArray(allConnections ?? connections);
  const providerNodesSafe = asArray(providerNodes);
  const customModelsSafe = asArray(customModels);
  const typedAliases = TYPED_KINDS.has(kindFilter)
    ? new Set(customModelsSafe.filter((model) => getModelKind(model) === kindFilter).map((model) => model.providerAlias))
    : null;
  const filteredActiveProviders = asArray(connections ?? allConnections).filter((connection) => {
    if (!connection?.provider || connection.isActive === false) return false;
    if (isCustomSystemoneProvider(connection.provider)) return kindFilter === "systemone";
    return !kindFilter || (AI_PROVIDERS[connection.provider]?.serviceKinds || ["llm"]).includes(kindFilter) ||
      typedAliases?.has(getProviderAlias(connection.provider));
  });
  const modelAliasesSafe = modelAliases || {};
  const disabledModelsSafe = disabledModels || {};
  const allProviders = providers || ALL_PROVIDERS;
  // Paused providers (every connection of theirs is inactive) drop out; providers
  // with no connection row at all stay, e.g. keyless local endpoints.
  const deactivatedProviderIds = getDeactivatedProviderIds(effectiveConnections);
  const live = liveModels || {};
  const builtInName = (alias, model) => modelDisplayNames[`${alias}/${model.id}`] || model.name || model.id;

  const groups = {};

  // Kinds where the provider IS the model (no per-model selection needed)
  const PROVIDER_AS_MODEL_KINDS = new Set(["webSearch", "webFetch"]);
  // For these kinds, providers without hardcoded models can still be picked (provider-as-model fallback)
  const ALLOW_PROVIDER_FALLBACK_KINDS = new Set(["tts", "image", "webFetch"]);

  // Get all active provider IDs from connections (filtered by kindFilter if set)
  const activeConnectionIds = filteredActiveProviders.map(p => p.provider);

  // No-auth providers: filter by kindFilter as well
  const noAuthIds = (kindFilter
    ? NO_AUTH_PROVIDER_IDS.filter((id) => (AI_PROVIDERS[id]?.serviceKinds || ["llm"]).includes(kindFilter))
    : NO_AUTH_PROVIDER_IDS).filter((id) => !deactivatedProviderIds.has(id));

  // Compatible nodes (OpenAI/Anthropic Compatible) that already have user-added
  // custom models should be selectable even without an API-key connection. Local /
  // self-hosted endpoints (Ollama, internal relays, etc.) don't always need a stored
  // key, so gating on connections hides models the user already added. These nodes
  // are LLM-only, so only surface them when no kind filter is active.
  // See #4177, #2113, #2119, #1988.
  const existingNodeIds = new Set((providerNodesSafe || []).map((n) => n?.id).filter(Boolean));
  const compatibleNodeIds = kindFilter
    ? []
    : customModelsSafe
        .map((m) => m.providerAlias)
        .filter((alias) =>
          (isOpenAICompatibleProvider(alias) || isAnthropicCompatibleProvider(alias)) &&
          existingNodeIds.has(alias) &&
          !deactivatedProviderIds.has(alias)
        );

  // Only show connected providers (including both standard and custom)
  const providerIdsToShow = new Set([
    ...activeConnectionIds,  // Only connected providers
    ...noAuthIds,            // No-auth providers (kind-filtered)
    ...compatibleNodeIds,    // Compatible nodes with user-added models
  ].filter((id) => !deactivatedProviderIds.has(id)));

  // Sort by PROVIDER_ORDER
  const sortedProviderIds = [...providerIdsToShow].sort((a, b) => {
    const indexA = PROVIDER_ORDER.indexOf(a);
    const indexB = PROVIDER_ORDER.indexOf(b);
    return (indexA === -1 ? 999 : indexA) - (indexB === -1 ? 999 : indexB);
  });

  sortedProviderIds.forEach((providerId) => {
    const alias = getProviderAlias(providerId);
    const providerInfo = allProviders[providerId] || { name: providerId, color: "#666" };
    const isCustomProvider = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);

    if (isCustomSystemoneProvider(providerId)) {
      const node = providerNodesSafe.find((item) => item.id === providerId);
      const connection = filteredActiveProviders.find((item) => item.provider === providerId);
      const prefix = node?.prefix || connection.providerSpecificData?.prefix;
      if (!prefix) return;
      const models = getCustomSystemoneModels(customModelsSafe, providerId, prefix).map((model) => ({
        id: model.id,
        name: model.displayName || model.name || model.id,
        value: `${prefix}/${model.id}`,
        kind: "systemone",
        isCustom: true,
      }));
      if (models.length) {
        groups[providerId] = { name: node?.name || prefix, alias: prefix, color: "#6366F1", models, isCustom: true };
      }
      return;
    }

    // For provider-as-model kinds (webSearch/webFetch): emit a single entry where value === providerId
    if (kindFilter && PROVIDER_AS_MODEL_KINDS.has(kindFilter)) {
      groups[providerId] = {
        name: providerInfo.name,
        alias,
        color: providerInfo.color,
        models: [{ id: providerId, name: providerInfo.name, value: providerId }],
      };
      return;
    }

    if (providerInfo.passthroughModels && !["cohere", "pollinations"].includes(providerId)) {
      const liveProviderModels = asArray(live[providerId]);
      const providerModels = liveProviderModels.length > 0 ? liveProviderModels : getModelsByProviderId(providerId);
      const aliasModels = Object.entries(modelAliasesSafe)
        .filter(([, fullModel]) => fullModel.startsWith(`${alias}/`))
        .map(([aliasName, fullModel]) => ({
          id: fullModel.replace(`${alias}/`, ""),
          name: aliasName,
          value: fullModel,
        }));
      const customRegisteredModels = customModelsSafe
        .filter((m) => m.providerAlias === alias)
        .map((m) => ({
          id: m.id,
          name: m.displayName || m.name || m.id,
          value: `${alias}/${m.id}`,
          kind: getModelKind(m),
          isCustom: true,
        }));

      let combined = aliasModels;
      if (kindFilter && TYPED_KINDS.has(kindFilter)) {
        const registeredTyped = customRegisteredModels.filter((m) => getModelKind(m) === kindFilter);
        combined = [
          ...registeredTyped,
          ...providerModels
          .filter((m) => getModelKind(m) === kindFilter)
          .map((m) => ({ id: m.id, name: builtInName(alias, m), value: `${alias}/${m.id}`, kind: getModelKind(m) }))
          .filter((m) => !registeredTyped.some((registered) => registered.value === m.value)),
        ];
        // Fallback: provider-as-model when no hardcoded models match (tts/image/webFetch only)
        if (providerId !== "deeprelay" && combined.length === 0 && ALLOW_PROVIDER_FALLBACK_KINDS.has(kindFilter)) {
          const supports = (providerInfo.serviceKinds || ["llm"]).includes(kindFilter);
          if (supports) combined = [{ id: providerId, name: providerInfo.name, value: alias }];
        }
      } else {
        const registeredLlms = customRegisteredModels.filter((m) => (!m.kind || m.kind === "llm") && !isNonChatModel(providerId, m.id));
        const seen = new Set(registeredLlms.map((m) => m.value));
        const chatAliases = aliasModels.filter((m) => !seen.has(m.value) && !isNonChatModel(providerId, m.id));
        for (const m of chatAliases) seen.add(m.value);
        const hardcoded = providerModels
          .filter((m) => !getModelKind(m) || getModelKind(m) === "llm")
          .map((m) => ({ id: m.id, name: builtInName(alias, m), value: `${alias}/${m.id}`, kind: getModelKind(m), caps: liveModelCaps(m) }))
          .filter((m) => !seen.has(m.value));
        combined = [...registeredLlms, ...chatAliases, ...hardcoded];
      }

      if (combined.length > 0) {
        // Check for custom name from providerNodesSafe (for compatible providers)
        const matchedNode = providerNodesSafe.find(node => node.id === providerId);
        const displayName = matchedNode?.name || providerInfo.name;

        groups[providerId] = {
          name: displayName,
          alias: alias,
          color: providerInfo.color,
          models: combined,
        };
      }
    } else if (isCustomProvider) {
      // Custom (openai/anthropic-compatible) providers are LLM-only — skip for typed media kinds
      if (kindFilter && TYPED_KINDS.has(kindFilter)) return;
      // Find connection object to get prefix synchronously without waiting for providerNodesSafe fetch
      const connection = filteredActiveProviders.find(p => p.provider === providerId) || effectiveConnections.find(p => p.provider === providerId);
      const matchedNode = providerNodesSafe.find(node => node.id === providerId);
      const displayName = matchedNode?.name || connection?.name || providerInfo.name;
      const nodePrefix = connection?.providerSpecificData?.prefix || matchedNode?.prefix || providerId;

      // Aliases are stored using the raw providerId as key (e.g. "openai-compatible-chat-<uuid>/glm-4.7"),
      // so we must filter by providerId, not by the display prefix.
      const nodeModels = Object.entries(modelAliasesSafe)
        .filter(([, fullModel]) => fullModel.startsWith(`${providerId}/`))
        .map(([aliasName, fullModel]) => ({
          id: fullModel.replace(`${providerId}/`, ""),
          name: aliasName,
          value: `${nodePrefix}/${fullModel.replace(`${providerId}/`, "")}`,
        }));

      // Merge custom models registered via /api/models/custom for this provider
      // providerAlias in DB uses the raw providerId, not the display prefix
      const registeredCustom = customModelsSafe
        .filter((m) => m.providerAlias === providerId)
        .map((m) => ({
          id: m.id,
          name: m.displayName || m.name || m.id,
          value: `${nodePrefix}/${m.id}`,
          isCustom: true,
        }));
      const seen = new Set(nodeModels.map((m) => m.value));
      const mergedModels = [...nodeModels, ...registeredCustom.filter((m) => !seen.has(m.value))];

      // Always show compatible providers that are connected, even with no aliases.
      // When no aliases exist, show a placeholder so users know it's available.
      const modelsToShow = mergedModels.length > 0 ? mergedModels : [{
        id: `__placeholder__${providerId}`,
        name: `${nodePrefix}/model-id`,
        value: `${nodePrefix}/model-id`,
        isPlaceholder: true,
      }];

      groups[providerId] = {
        name: displayName,
        alias: nodePrefix,
        color: providerInfo.color,
        models: modelsToShow,
        isCustom: true,
        hasModels: mergedModels.length > 0,
      };
    } else {
      const nanoGptCatalog = NANO_GPT_PROVIDERS.includes(providerId);
      const liveRows = live[providerId];
      const catalogOwnsEmpty = nanoGptCatalog || ["cohere", "pollinations", ALIBABA_STUDIO_PROVIDER].includes(providerId);
      const hardcodedModels = Array.isArray(liveRows) && (liveRows.length > 0 || catalogOwnsEmpty)
        ? liveRows : getModelsByProviderId(providerId);
      let allModels = buildStandardProviderModels({
        alias, hardcodedModels, kindFilter, modelDisplayNames,
        customModels: nanoGptCatalog ? [] : customModelsSafe,
        modelAliases: nanoGptCatalog ? {} : modelAliasesSafe,
      });

      // Provider-as-model fallback: providers that support the kind but have no hardcoded models
      // can still be picked (value = providerAlias). Skips embedding (always needs model).
      if (!catalogOwnsEmpty && allModels.length === 0 && kindFilter && ALLOW_PROVIDER_FALLBACK_KINDS.has(kindFilter)) {
        const supports = (providerInfo.serviceKinds || ["llm"]).includes(kindFilter);
        if (supports) {
          allModels = [{ id: providerId, name: providerInfo.name, value: alias }];
        }
      }

      if (allModels.length > 0) {
        groups[providerId] = {
          name: providerInfo.name,
          alias: alias,
          color: providerInfo.color,
          models: allModels,
        };
      }
    }
  });

  // Filter out disabled models per provider (disabled keyed by storage alias OR providerId)
  Object.entries(groups).forEach(([providerId, group]) => {
    const aliasKey = group.alias || getProviderAlias(providerId);
    const disabledIds = new Set([
      ...(disabledModelsSafe[aliasKey] || []),
      ...(disabledModelsSafe[providerId] || []),
    ]);
    if (disabledIds.has("*")) {
      delete groups[providerId];
      return;
    }
    if (disabledIds.size === 0) return;
    group.models = group.models.filter((m) => !disabledIds.has(m.id));
    if (group.models.length === 0) delete groups[providerId];
  });

  // Filter by enabledModels if explicitly configured on any active connection for this provider
  Object.entries(groups).forEach(([providerId, group]) => {
    if (NANO_GPT_PROVIDERS.includes(providerId) || providerId === ALIBABA_STUDIO_PROVIDER) return;
    const providerConns = filteredActiveProviders.filter((p) => p.provider === providerId);
    const explicitEnabled = [];
    for (const conn of providerConns) {
      if (Array.isArray(conn.providerSpecificData?.enabledModels) && conn.providerSpecificData.enabledModels.length > 0) {
        explicitEnabled.push(...conn.providerSpecificData.enabledModels);
      }
    }
    if (explicitEnabled.length > 0) {
      const enabledSet = new Set(explicitEnabled);
      const alias = group.alias || getProviderAlias(providerId) || providerId;
      group.models = group.models.filter((m) =>
        enabledSet.has(m.id) ||
        enabledSet.has(m.value) ||
        enabledSet.has(`${alias}/${m.id}`) ||
        (m.value && enabledSet.has(m.value.replace(`${alias}/`, "")))
      );
      if (group.models.length === 0) delete groups[providerId];
    }
  });

  return groups;
}

/**
 * Flatten grouped models to the routing values a caller can hand to a tool
 * ("alias/model-id"). Used by "Add All Active Models"; the picker reads groups
 * directly so it keeps names/kinds.
 */
export function collectModelValues(groups) {
  const values = [];
  const seen = new Set();
  Object.values(groups || {}).forEach((group) => {
    asArray(group?.models).forEach((model) => {
      const value = typeof model === "string" ? model : model?.value;
      if (!value || seen.has(value)) return;
      seen.add(value);
      values.push(value);
    });
  });
  return values;
}
