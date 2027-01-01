import "open-sse/index.js";

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  isValidApiKey,
} from "../services/auth.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { getSettings, getCustomModels } from "@/lib/localDb";
import { getCombos } from "@/lib/db/index.js";
import { isCustomSystemoneProvider } from "@/shared/constants/providers";
import { sailTierError } from "open-sse/config/sail.js";
import { getModelInfo, getComboModels } from "../services/model.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { fetch as directFetch } from "undici";
import { approvedHeadroomUrl } from "@/lib/db/repos/settingsRepo.js";
import { getTransform as getPxpipeTransform } from "@/lib/pxpipe/loader.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { classifyClaudeError } from "open-sse/utils/claudeCloaking.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { handleComboChat, handleFusionChat, detectRequiredCapabilities } from "open-sse/services/combo.js";
import {
  augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy,
  getCapacityAdapterModels, createCapabilityRanker, CAPABILITY_TIER,
} from "open-sse/services/capacityAdapter.js";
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
import { normalizeChatModel, stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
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
  const clientModel = body.model;
  const originalModel = normalizeChatModel(clientModel);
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

  const context = { clientRawRequest, request, apiKey, settings, keyAccess, keyRecord, sessionId, nativeCompaction, videoRead };
  context.streamThinking = settings.comboStreamThinking === true && clientRawRequest?.endpoint?.endsWith("/chat/completions");
  const comboModels = await getComboModels(modelStr);
  if (comboModels) return handleChatCombo(body, modelStr, comboModels, context);

  // Opaque checkpoints and client video references cannot move to an adapter.
  const requiredCapabilities = nativeCompaction || videoRead ? new Set() : detectRequiredCapabilities(body);
  const adapterSettings = requiredCapabilities.size ? getCapacityAdapterModels(settings) : [];
  if (adapterSettings.length) {
    const routeCapabilities = requiredCapabilities.has("visionWithTools")
      ? await resolveComboRouteCapabilities([modelStr, ...adapterSettings])
      : null;
    const capabilityRank = createCapabilityRanker(requiredCapabilities, null, null, routeCapabilities);
    const augmented = augmentModelsWithCapacityAdapter([modelStr], requiredCapabilities, settings, capabilityRank);
    const soloAugmented = await filterAdapterModels(keyAccess, augmented, [modelStr]);
    if (soloAugmented.length > 1) {
      const adapterAdded = soloAugmented.filter((m) => m !== modelStr);
      log.info("CHAT", `Capacity adapter for [${[...requiredCapabilities].join(",")}] on "${modelStr}" → trying ${soloAugmented.join(", ")}`);
      const child = { ...context, routeCapabilities };
      return handleComboChat({
        body,
        streamThinking: context.streamThinking,
        models: soloAugmented,
        routeCapabilities,
        capabilityRank,
        handleSingleModel: withCapacityAdapterStripping((b, m) => handleSingleModelChat(b, m, child), adapterAdded),
        log,
        comboName: modelStr,
        comboStrategy: getActiveAdapterStrategy(requiredCapabilities, settings),
      });
    }
    context.routeCapabilities = routeCapabilities;
  }

  const { model: baseModel, contextMarker } = stripModelContextMarker(compactModel || clientModel);
  const requestedModel = contextMarker && baseModel === modelStr
    ? `${modelStr.slice(modelStr.indexOf("/") + 1)}[${contextMarker}]` : null;
  return handleSingleModelChat(body, modelStr, context, { requestedModel, budgetChecked: true });
}

function comboLeafModels(models, comboLookup) {
  const seen = new Set();
  const leaves = [];
  function visit(model) {
    if (typeof model !== "string" || !model || seen.has(model)) return;
    seen.add(model);
    const members = comboLookup && Object.hasOwn(comboLookup, model) && !model.includes("/") ? comboLookup[model] : null;
    if (Array.isArray(members)) members.forEach(visit);
    else leaves.push(model);
  }
  models.forEach(visit);
  return leaves;
}

// Top-level and nested combos share one request snapshot, but never share an active path.
async function handleChatCombo(body, modelStr, comboModels, context) {
  const { clientRawRequest, settings, keyAccess, apiKey, sessionId, deferUnsupported, nativeCompaction, videoRead } = context;
  if (nativeCompaction) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Compaction requires a single model, not a combo.");
  if (videoRead) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Client video reads require a single model, not a combo.");
  if (!Array.isArray(comboModels)) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid combo members");
  const path = new Set(context.path).add(modelStr);
  const members = comboModels.filter((m) => typeof m === "string" && m && !path.has(m));
  if (!members.length) return errorResponse(HTTP_STATUS.BAD_REQUEST, "No reachable combo members");

  const comboCfg = settings.comboStrategies?.[modelStr] || {};
  const comboStrategy = comboCfg.fallbackStrategy || settings.comboStrategy || "fallback";
  const required = detectRequiredCapabilities(body);
  const candidates = required.has("visionWithTools") && !context.routeCapabilities
    ? [...members, ...getCapacityAdapterModels(settings)] : members;
  let comboLookup = context.comboLookup;
  if (!comboLookup && required.size && candidates.some((m) => !m.includes("/"))) {
    comboLookup = Object.fromEntries((await getCombos()).map((c) => [c.name, c.models]));
  }
  const routeCapabilities = context.routeCapabilities || (required.has("visionWithTools")
    ? await resolveComboRouteCapabilities(comboLeafModels(candidates, comboLookup)) : null);
  const capabilityRank = required.size ? createCapabilityRanker(required, comboLookup, path, routeCapabilities) : null;
  const child = { ...context, path, comboLookup, routeCapabilities, deferUnsupported: null };
  if (comboStrategy === "fusion") {
    const panel = [];
    const remaining = [];
    for (const member of members) {
      if (deferUnsupported && capabilityRank?.(member) === CAPABILITY_TIER.UNSUPPORTED) remaining.push(member);
      else panel.push(member);
    }

    // Buffer by seat: parallel replies, retries and late arrivals must not reorder the parent queue.
    const deferred = new Map(panel.map((m) => [m, null]));
    log.info("CHAT", `Combo "${modelStr}" with ${panel.length} models (strategy: fusion)`);
    try {
      return await handleFusionChat({
        body,
        models: panel,
        handleSingleModel: (b, m, isPanel) => {
          const next = deferUnsupported && deferred.has(m)
            ? { ...child, deferUnsupported: (attempts) => deferred.set(m, attempts) }
            : child;
          if (!isPanel || !clientRawRequest) return handleSingleModelChat(b, m, next);
          const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
          return handleSingleModelChat(b, m, { ...next, clientRawRequest: { ...clientRawRequest, body: cleanBody } });
        },
        log,
        comboName: modelStr,
        judgeModel: comboCfg.judgeModel,
        tuning: comboCfg.fusionTuning,
      });
    } finally {
      // Send one batch per panel so the outer seat retains both child and local fallbacks.
      const later = [...deferred.values()].filter(Boolean).flat();
      if (remaining.length) {
        later.push({
          model: modelStr,
          lastResort: true,
          run: (b) => handleChatCombo(b, modelStr, remaining, { ...context, comboLookup, routeCapabilities, deferUnsupported: null }),
        });
      }
      if (later.length) deferUnsupported(later);
    }
  }

  const augmented = augmentModelsWithCapacityAdapter(members, required, settings, capabilityRank);
  // The outer key grants original members only; adapter additions still need explicit access.
  const models = await filterAdapterModels(keyAccess, augmented, members);
  const adapterAdded = models.filter((m) => !members.includes(m));
  const comboStickyLimit = settings.comboStickyRoundRobinLimit;
  log.info("CHAT", `Combo "${modelStr}" with ${models.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
  return handleComboChat({
    body, models, comboLookup, capabilityRank, routeCapabilities, deferUnsupported,
    streamThinking: context.streamThinking && !context.path,
    handleSingleModel: withCapacityAdapterStripping(
      (b, m, defer) => handleSingleModelChat(b, m, defer ? { ...child, deferUnsupported: defer } : child),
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
          endpoint: clientRawRequest?.endpoint,
        })
      : null,
  });
}

/** Resolve per-key token saver and system prompt overrides. */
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

async function handleSingleModelChat(body, modelStr, context, { requestedModel, budgetChecked = false } = {}) {
  const { clientRawRequest, request, apiKey, keyAccess, keyRecord, comboLookup, path, videoRead } = context;
  if (path?.has(modelStr)) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Circular combo reference");
  if (comboLookup && Object.hasOwn(comboLookup, modelStr) && !modelStr.includes("/")) {
    return handleChatCombo(body, modelStr, comboLookup[modelStr], context);
  }
  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) {
    const comboModels = await getComboModels(modelStr);
    if (comboModels) return handleChatCombo(body, modelStr, comboModels, context);
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;
  if (provider === "sail") {
    const invalid = sailTierError(model, body, false);
    if (invalid) return errorResponse(HTTP_STATUS.BAD_REQUEST, invalid);
  }
  if (!budgetChecked && keyAccess?.budget) {
    const denied = await enforceModelBudget(keyAccess.budget, provider, model);
    if (denied) return denied;
  }
  const mixedModalityRequest = requiresVisionWithTools(body);
  const routeCapabilities = mixedModalityRequest
    ? context.routeCapabilities?.get(modelStr) || await resolveRouteCapabilities(provider, model)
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
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { requestedModel: requestedModel || model, region: modelInfo.region });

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
    const headroomUrl = chatSettings.headroomEnabled ? await approvedHeadroomUrl(chatSettings.headroomUrl) : null;
    const { active, presets } = chatSettings.customPromptConfig || {};
    const promptPreset = chatSettings.customPromptEnabled && presets?.find(p => p.name === active);
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    const keyFlags = resolveKeyFeatureFlags(keyRecord, chatSettings);
    const nanoGptDefaults = provider === NANO_GPT_PAYG_PROVIDER ? chatSettings.nanoGptPaygProviderDefaults : null;
    const nanoGptModelId = nanoGptDefaults && stripThinkingSuffix(model);
    const nanoGptDefault = nanoGptModelId && Object.hasOwn(nanoGptDefaults, nanoGptModelId)
      ? nanoGptDefaults[nanoGptModelId] : null;
    const result = await handleChatCore({
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: nanoGptDefault && !modelInfo.upstreamProvider ? { ...modelInfo, upstreamProvider: nanoGptDefault } : modelInfo,
      accountChanged: excludeConnectionIds.size > 0,
      openrouterProviderDefaults: provider === "openrouter" ? chatSettings.openrouterProviderDefaults : undefined,
      credentials: refreshedCredentials,
      log,
      clientRawRequest,
      videoSignal: videoRead ? request.signal : undefined,
      connectionId: credentials.connectionId,
      userAgent,
      apiKey,
      ccFilterNaming: !!chatSettings.ccFilterNaming,
      rtkEnabled: keyFlags.rtkEnabled,
      headroomEnabled: keyFlags.headroomEnabled && !!headroomUrl,
      headroomUrl,
      headroomFetch: directFetch,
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
    if (videoRead && request.signal?.aborted) return result.response;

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
