import "open-sse/index.js";

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  isValidApiKey,
} from "../services/auth.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { getSettings, getCustomModels } from "@/lib/localDb";
import { isCustomSystemoneProvider } from "@/shared/constants/providers";
import { sailTierError } from "open-sse/config/sail.js";
import { getModelInfo, getComboModels } from "../services/model.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { getTransform as getPxpipeTransform } from "@/lib/pxpipe/loader.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { hasQuotaRules } from "@/shared/utils/keyLimits.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { classifyClaudeError } from "open-sse/utils/claudeCloaking.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { handleComboChat, handleFusionChat, detectRequiredCapabilities } from "open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy } from "open-sse/services/capacityAdapter.js";
import { handleBypassRequest } from "open-sse/utils/bypassHandler.js";
import { hasAstraPersistence } from "open-sse/services/astraPersistence.js";
import { claudeCompactionBeta, usesResponsesCompaction } from "open-sse/services/responsesCompaction.js";
import { usesVideoRead } from "open-sse/translator/schema/videoRead.js";
import { compactionError } from "../services/compactionPolicy.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { getModelType, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { NANO_GPT_PAYG_PROVIDER } from "open-sse/config/nanogpt.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { detectFormatByEndpoint } from "open-sse/translator/formats.js";
import { resolveSessionIdentity } from "open-sse/utils/sessionManager.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { getProjectIdForConnection } from "open-sse/services/projectId.js";
import { normalizeChatModel } from "open-sse/utils/modelMarkers.js";
import { extractClientApiKey, buildKeyAccessContext, enforceKeyAccess, enforceModelBudget, filterAdapterModels } from "../services/keyAccess.js";
import { resolveSmartChoice } from "../services/systemoneRouter.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { requiresVisionWithTools, mixedModalityErrorMessage } from "open-sse/services/mixedModality.js";
import { resolveRouteCapabilities, resolveComboRouteCapabilities } from "../services/routeCapabilities.js";
import { detectClientTool } from "open-sse/utils/clientDetector.js";
import { CLAUDE_COMPACT_HEADER, CLAUDE_COMPACT_TRIGGERS, isValidClaudeCompactModel } from "@/shared/constants/cliTools.js";

const dedicatedEndpoints = {
  realtime: "realtime", systemone: "systemone", embedding: "embeddings",
  tts: "audio/speech", stt: "audio/transcriptions", video: "videos/generations",
};

function getClaudeCompactModel({ headers, endpoint }, body) {
  const model = headers?.[CLAUDE_COMPACT_HEADER];
  if (!model || !isValidClaudeCompactModel(model)) return null;
  if (!/^\/(?:api\/)?v1\/(?:v1\/)?messages\/?$/.test(endpoint)) return null;
  if (detectClientTool(headers, body) !== "claude") return null;
  if (!CLAUDE_COMPACT_TRIGGERS.includes(headers["x-claude-code-compaction"])) return null;
  const requestClass = headers["x-claude-code-request-class"];
  if (requestClass && requestClass !== "compaction") return null;
  return model.trim();
}

/**
 * Handle chat completion request
 * Supports: OpenAI, Claude, Gemini, OpenAI Responses API formats
 * Format detection and translation handled by translator
 */
export async function handleChat(request, clientRawRequest = null, body = undefined) {
  try {
    if (body === undefined) body = await request.json();
  } catch {
    log.warn("CHAT", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  // Build clientRawRequest for logging (if not provided)
  if (!clientRawRequest) {
    const url = new URL(request.url);
    clientRawRequest = {
      endpoint: url.pathname,
      body,
      headers: Object.fromEntries(request.headers.entries())
    };
  }
  const originalModel = normalizeChatModel(body.model);
  if (originalModel !== body.model) body.model = originalModel;
  const compactModel = getClaudeCompactModel(clientRawRequest, body);
  // This per-client preference is private to the gateway, including on normal turns.
  if (clientRawRequest.headers?.[CLAUDE_COMPACT_HEADER] !== undefined) {
    const headers = { ...clientRawRequest.headers };
    delete headers[CLAUDE_COMPACT_HEADER];
    clientRawRequest = { ...clientRawRequest, headers };
  }
  const session = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
  const sessionId = session?.sessionId || null;

  // Request summary is emitted as the unified "▶" line in chatCore (has fmt/thinking/account)

  // Log API key (masked)
  const authHeader = request.headers.get("Authorization");
  const apiKey = extractClientApiKey(request);
  if (authHeader && apiKey) {
    const masked = log.maskKey(apiKey);
    log.debug("AUTH", `API Key: ${masked}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    const valid = await isValidApiKey(apiKey);
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }

  if (!originalModel) {
    log.warn("CHAT", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  // Both targets must be authorized before bypass, combo expansion or credential lookup.
  const keyRecord = apiKey ? await getApiKeyByKey(apiKey) : null;
  const keyAccess = keyRecord ? await buildKeyAccessContext(keyRecord) : null;
  const keyAccessDenied = await enforceKeyAccess(keyAccess, originalModel);
  if (keyAccessDenied) return keyAccessDenied;

  const modelStr = compactModel ? normalizeChatModel(compactModel) : originalModel;
  if (modelStr !== originalModel) {
    const compactDenied = await enforceKeyAccess(keyAccess, modelStr);
    if (compactDenied) return compactDenied;
    body.model = modelStr;
  }

  // Bypass naming/warmup requests before combo rotation to avoid wasting rotation slots
  const userAgent = request?.headers?.get("user-agent") || "";
  const nativeCompaction = usesResponsesCompaction(body) || claudeCompactionBeta(body);
  const videoRead = usesVideoRead(body);
  const bypassResponse = hasAstraPersistence(body) || nativeCompaction || videoRead
    ? null : handleBypassRequest(body, modelStr, userAgent, !!settings.ccFilterNaming);
  if (bypassResponse) return bypassResponse.response || bypassResponse;

  const requiredCapabilities = videoRead ? null : detectRequiredCapabilities(body);

  // Check if model is a combo (has multiple models with fallback)
  const comboModels = await getComboModels(modelStr);
  if (comboModels) {
    if (nativeCompaction) return errorResponse(400, "Compaction requires a single model, not a combo.");
    if (videoRead) return errorResponse(400, "Client video reads require a single model, not a combo.");
    // Check for combo-specific strategy first, fallback to global
    const comboStrategies = settings.comboStrategies || {};
    const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
    const comboStrategy = comboSpecificStrategy || settings.comboStrategy || "fallback";
    const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, settings), comboModels);
    const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

    if (comboStrategy === "fusion") {
      log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
      return handleFusionChat({
        body,
        models: comboModels,
        handleSingleModel: (b, m, isPanel) => {
          let cleanRawReq = clientRawRequest;
          if (isPanel && clientRawRequest) {
            const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
            cleanRawReq = { ...clientRawRequest, body: cleanBody };
          }
          return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, keyAccess, keyRecord);
        },
        log,
        comboName: modelStr,
        judgeModel: comboStrategies[modelStr]?.judgeModel,
        tuning: comboStrategies[modelStr]?.fusionTuning,
      });
    }

    const routeCapabilities = requiredCapabilities.has("visionWithTools")
      ? await resolveComboRouteCapabilities(augmentedModels)
      : null;
    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    const comboCfg = comboStrategies[modelStr] || {};
    log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    return handleComboChat({
      body,
      models: augmentedModels,
      routeCapabilities,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, keyAccess, keyRecord),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy,
      comboStickyLimit,
      sessionId,
      smartPolicy: comboCfg.smartPolicy || "smart",
      sessionSticky: comboCfg.sessionSticky !== false,
      confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.8,
      resolveSmartChoice: comboStrategy === "smart"
        ? (b, m) => resolveSmartChoice({
            body: b,
            models: m,
            routerModel: comboCfg.routerModel,
            routingInstructions: comboCfg.routingInstructions,
            modelHints: comboCfg.modelHints,
            log,
            apiKey,
            budget: keyAccess?.budget,
            endpoint: new URL(request.url).pathname,
          })
        : null,
    });
  }

  // Single model request — may still switch to a capacity-adapter model if the
  // target lacks a capability the request needs (e.g. no vision, request has an image).
  // Checkpoints are opaque to other providers. Never migrate them through a capacity adapter.
  const soloAugmented = nativeCompaction || videoRead ? [modelStr]
    : await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter([modelStr], requiredCapabilities, settings), [modelStr]);
  if (soloAugmented.length > 1) {
    const adapterAdded = soloAugmented.filter((m) => m !== modelStr);
    log.info("CHAT", `Capacity adapter for [${[...requiredCapabilities].join(",")}] on "${modelStr}" → trying ${soloAugmented.join(", ")}`);
    const routeCapabilities = requiredCapabilities.has("visionWithTools")
      ? await resolveComboRouteCapabilities(soloAugmented)
      : null;
    return handleComboChat({
      body,
      models: soloAugmented,
      routeCapabilities,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, keyAccess, keyRecord),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy: getActiveAdapterStrategy(requiredCapabilities, settings)
    });
  }

  return handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, keyAccess, keyRecord, true);
}

/**
 * Resolve the chat feature flags for a request's key: the key record's
 * tokenSaverOverride forces the savers off, and customPromptOverride replaces
 * the active global preset, including its examples.
 * @param {object|null} keyRecord row from getApiKeyByKey()
 * @param {object} chatSettings global settings
 */
export function resolveKeyFeatureFlags(keyRecord, chatSettings) {
  const tokenSaverForcedOff = keyRecord?.tokenSaverOverride === "off";
  const keyPromptOverride = keyRecord?.customPromptOverride || null;
  const { active, presets } = chatSettings.customPromptConfig || {};
  const promptPreset = !keyPromptOverride && chatSettings.customPromptEnabled && presets?.find(p => p.name === active);
  return {
    tokenSaverForcedOff,
    rtkEnabled: !tokenSaverForcedOff && !!chatSettings.rtkEnabled,
    headroomEnabled: !tokenSaverForcedOff && !!chatSettings.headroomEnabled,
    cavemanEnabled: !tokenSaverForcedOff && !!chatSettings.cavemanEnabled,
    ponytailEnabled: !tokenSaverForcedOff && !!chatSettings.ponytailEnabled,
    customPromptEnabled: keyPromptOverride ? keyPromptOverride.enabled === true : !!chatSettings.customPromptEnabled,
    customPrompt: keyPromptOverride ? keyPromptOverride.prompt || "" : promptPreset?.system ?? chatSettings.customPrompt ?? "",
    customPromptPairs: promptPreset?.pairs,
  };
}

async function handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, keyAccess, keyRecord, budgetChecked = false) {
  const modelInfo = await getModelInfo(modelStr);

  // If provider is null, this might be a combo name - check and handle
  if (!modelInfo.provider) {
    const comboModels = await getComboModels(modelStr);
    if (comboModels) {
      if (usesVideoRead(body)) return errorResponse(400, "Client video reads require a single model, not a combo.");
      const chatSettings = await getSettings();
      // Check for combo-specific strategy first, fallback to global
      const comboStrategies = chatSettings.comboStrategies || {};
      const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
      const comboStrategy = comboSpecificStrategy || chatSettings.comboStrategy || "fallback";
      const requiredCapabilities = detectRequiredCapabilities(body);
      // Nested combo (a combo member that is itself a combo): the access decision
      // was made on the outer target; only drop adapter models the key may not call.
      const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, chatSettings), comboModels);
      const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

      if (comboStrategy === "fusion") {
        log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
        return handleFusionChat({
          body,
          models: comboModels,
          handleSingleModel: (b, m, isPanel) => {
            let cleanRawReq = clientRawRequest;
            if (isPanel && clientRawRequest) {
              const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
              cleanRawReq = { ...clientRawRequest, body: cleanBody };
            }
            return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, keyAccess, keyRecord);
          },
          log,
          comboName: modelStr,
          judgeModel: comboStrategies[modelStr]?.judgeModel,
          tuning: comboStrategies[modelStr]?.fusionTuning,
        });
      }

      const routeCapabilities = requiredCapabilities.has("visionWithTools")
        ? await resolveComboRouteCapabilities(augmentedModels)
        : null;
      const comboStickyLimit = chatSettings.comboStickyRoundRobinLimit;
      const comboCfg = comboStrategies[modelStr] || {};
      const nestedSession = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
      const nestedSessionId = nestedSession?.sessionId || null;
      log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        models: augmentedModels,
        routeCapabilities,
        handleSingleModel: withCapacityAdapterStripping(
          (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, keyAccess, keyRecord),
          adapterAdded
        ),
        log,
        comboName: modelStr,
        comboStrategy,
        comboStickyLimit,
        sessionId: nestedSessionId,
        smartPolicy: comboCfg.smartPolicy || "smart",
        sessionSticky: comboCfg.sessionSticky !== false,
        confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.8,
        resolveSmartChoice: comboStrategy === "smart"
          ? (b, m) => resolveSmartChoice({
              body: b,
              models: m,
              routerModel: comboCfg.routerModel,
              routingInstructions: comboCfg.routingInstructions,
              modelHints: comboCfg.modelHints,
              log,
              apiKey,
              budget: keyAccess?.budget,
              endpoint: new URL(request.url).pathname,
            })
          : null,
      });
    }
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;
  if (provider === "sail") {
    const invalid = sailTierError(model, body, false);
    if (invalid) return errorResponse(HTTP_STATUS.BAD_REQUEST, invalid);
  }
  if (!budgetChecked && hasQuotaRules(keyRecord)) {
    const denied = await enforceModelBudget(keyRecord, provider, model);
    if (denied) return denied;
  }
  const mixedModalityRequest = requiresVisionWithTools(body);
  const routeCapabilities = mixedModalityRequest
    ? await resolveRouteCapabilities(provider, model)
    : getCapabilitiesForModel(provider, model);
  if (mixedModalityRequest && routeCapabilities.visionWithTools === false) {
    return errorResponse(
      HTTP_STATUS.BAD_REQUEST,
      mixedModalityErrorMessage(provider, model, modelInfo.upstreamProvider)
    );
  }

  let kind = getModelType(PROVIDER_ID_TO_ALIAS[provider] || provider, model);
  if (isCustomSystemoneProvider(provider)) kind = "systemone";
  if (provider === "inference-net" && !kind) {
    const custom = (await getCustomModels()).find(c => c.providerAlias === provider && c.id === model);
    kind = custom?.kind || custom?.type;
  }
  const endpoint = dedicatedEndpoints[kind];
  if (endpoint) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, `Model ${provider}/${model} requires the /v1/${endpoint} endpoint`);
  }

  // Routing shown in the unified "▶" line (client model → provider/model)

  // Extract userAgent from request
  const userAgent = request?.headers?.get("user-agent") || "";

  // Try with available accounts (fallback on errors)
  const excludeConnectionIds = new Set();
  let lastError = null;
  let lastStatus = null;
  let lastHeaders = null;

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { requestedModel: model, region: modelInfo.region });

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const upstreamStatus = lastStatus || Number(credentials.lastErrorCode) || 0;
        const status = upstreamStatus === HTTP_STATUS.RATE_LIMITED
          ? HTTP_STATUS.RATE_LIMITED
          : HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("CHAT", `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman, lastHeaders);
      }
      if (excludeConnectionIds.size === 0) {
        log.warn("AUTH", `No active credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.NOT_FOUND, `No active credentials for provider: ${provider}`);
      }
      log.warn("CHAT", "No more accounts available", { provider });
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable", lastHeaders);
    }

    // Account selection shown in the unified "▶" line (acc:...)
    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    // Ensure real project ID is available for providers that need it (P0 fix: cold miss)
    if ((provider === "antigravity" || provider === "gemini-cli") && !refreshedCredentials.projectId) {
      const pid = await getProjectIdForConnection(credentials.connectionId, refreshedCredentials.accessToken, provider);
      if (pid) {
        refreshedCredentials.projectId = pid;
        // Persist to DB in background so subsequent requests have it immediately
        updateProviderCredentials(credentials.connectionId, { projectId: pid }).catch(() => { });
      }
    }

    // Use shared chatCore
    const chatSettings = await getSettings();
    const invalidCompaction = compactionError(body, provider, model, credentials, chatSettings);
    if (invalidCompaction) return errorResponse(400, invalidCompaction);
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    const keyFlags = resolveKeyFeatureFlags(keyRecord, chatSettings);
    const nanoGptDefaults = provider === NANO_GPT_PAYG_PROVIDER ? chatSettings.nanoGptPaygProviderDefaults : null;
    const nanoGptModelId = nanoGptDefaults && stripThinkingSuffix(model);
    const nanoGptDefault = nanoGptModelId && Object.hasOwn(nanoGptDefaults, nanoGptModelId)
      ? nanoGptDefaults[nanoGptModelId] : null;
    const result = await handleChatCore({
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: nanoGptDefault && !modelInfo.upstreamProvider ? { ...modelInfo, upstreamProvider: nanoGptDefault } : modelInfo,
      openrouterProviderDefaults: provider === "openrouter" ? chatSettings.openrouterProviderDefaults : undefined,
      credentials: refreshedCredentials,
      log,
      clientRawRequest,
      connectionId: credentials.connectionId,
      userAgent,
      apiKey,
      ccFilterNaming: !!chatSettings.ccFilterNaming,
      rtkEnabled: keyFlags.rtkEnabled,
      headroomEnabled: keyFlags.headroomEnabled,
      headroomUrl: chatSettings.headroomUrl || DEFAULT_HEADROOM_URL,
      headroomCompressUserMessages: !!chatSettings.headroomCompressUserMessages,
      headroomTimeoutMs: chatSettings.headroomTimeoutMs,
      cavemanEnabled: keyFlags.cavemanEnabled,
      cavemanLevel: chatSettings.cavemanLevel || "full",
      ponytailEnabled: keyFlags.ponytailEnabled,
      ponytailLevel: chatSettings.ponytailLevel || "full",
      customPromptEnabled: keyFlags.customPromptEnabled,
      customPrompt: keyFlags.customPrompt,
      customPromptPairs: keyFlags.customPromptPairs,
      reaAllowEnabled: !!chatSettings.reaAllowEnabled,
      pxpipeEnabled: !!chatSettings.pxpipeEnabled,
      pxpipeMinChars: chatSettings.pxpipeMinChars,
      pxpipeTimeoutMs: chatSettings.pxpipeTimeoutMs,
      // Lazily warms the in-process module on first use; null when not installed (fail-open)
      pxpipeTransform: chatSettings.pxpipeEnabled ? await getPxpipeTransform() : null,
      onPxpipeEvent: appendPxpipeEvent,
      providerThinking,
      // Per-provider user overrides (custom headers / connect timeout) from settings
      providerOverrides: (chatSettings.providerOverrides || {})[provider] || null,
      routeCapabilities,
      // Detect source format by endpoint + body
      sourceFormatOverride: request?.url ? detectFormatByEndpoint(new URL(request.url).pathname, body) : null,
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          ...newCreds,
          existingProviderSpecificData: credentials.providerSpecificData,
          testStatus: "active"
        });
      },
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials, model);
        // "Consecutive" strikes: a success clears the breaker for this pair.
        clearAntigravityStrikes(credentials.connectionId, model);
      }
    });

    if (result.success) return result.response;

    // A request-scoped Claude failure (model-level 429, entitlement refusal,
    // transport error) belongs to this request. Rotating accounts or cooling
    // the credential down would evict a healthy connection.
    const claudeError = provider === "claude"
      ? classifyClaudeError(result.status, result.error, result.response?.headers)
      : null;
    if (claudeError?.requestScoped) return result.response;

    // Antigravity 409/429: refresh live quota to get exact resetAt before locking
    let quotaResetMs = null;
    let resetsAtMs = result.resetsAtMs || claudeError?.resetsAtMs;
    if (provider === "antigravity" && (result.status === 409 || result.status === 429)) {
      quotaResetMs = await handleAntigravityQuotaError(
        credentials.connectionId, result.status, model,
        refreshedCredentials.accessToken, credentials.providerSpecificData
      );
      if (quotaResetMs) resetsAtMs = quotaResetMs;
    }

    // Exhausted Antigravity model is blocked only in RAM cache until upstream resetAt.
    // Do not persist a modelLock_* for this path.
    const shouldFallback = provider === "antigravity" && quotaResetMs
      ? true
      : (await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, resetsAtMs)).shouldFallback;

    if (shouldFallback) {
      log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} UNAVAILABLE (${result.status}) → NEXT ACCOUNT`);
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      lastHeaders = upstreamResponseHeaders(result.response?.headers);
      continue;
    }

    return result.response;
  }
}
