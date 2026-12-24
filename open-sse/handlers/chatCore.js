import { detectFormat, getTargetFormat, resolveTransport } from "../services/provider.js";
import { translateRequest } from "../translator/index.js";
import { AntigravityInlineDataError } from "../translator/errors.js";
import { applyThinking, extractThinking, stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";
import { FORMATS } from "../translator/formats.js";
import { normalizeClaudePassthrough, anchorClaudeCache, addDefaultThinking } from "../translator/formats/claude.js";
import { createStreamController } from "../utils/streamHandler.js";
import { refreshWithRetry } from "../services/tokenRefresh.js";
import { createPromptRetentionContext, snapshotOriginalBody } from "@/lib/promptRetention.js";
import { getModelTargetFormat, getModelSupportedFormats, getModelStrip, getModelUpstreamId, getModelType, PROVIDER_ID_TO_ALIAS } from "../config/providerModels.js";
import { PROVIDERS } from "../config/providers.js";
import { createErrorResult, parseUpstreamError, formatProviderError } from "../utils/error.js";
import { upstreamResponseHeaders } from "../utils/upstreamHeaders.js";
import { HTTP_STATUS, TOKEN_SAVER_HEADER } from "../config/runtimeConfig.js";
import { handleBypassRequest } from "../utils/bypassHandler.js";
import { trackPendingRequest, appendRequestLog, saveRequestDetail } from "@/lib/usageDb.js";
import { getExecutor } from "../executors/index.js";
import { supportsGrokCliReasoningEffort } from "../config/grokCli.js";
import { hasAstraPersistence, validateCodexAstraPersistence } from "../services/astraPersistence.js";
import { claudeCompactionBeta, compactionTransport, usesResponsesCompaction } from "../services/responsesCompaction.js";
import { clientVideoReadError } from "../services/responsesVideoRead.js";
import { modelVideoRead } from "../providers/videoRead.js";
import { usesVideoRead } from "../translator/schema/videoRead.js";
import { buildRequestDetail, extractRequestConfig } from "./chatCore/requestDetail.js";
import { handleForcedSSEToJson } from "./chatCore/sseToJsonHandler.js";
import { handleNonStreamingResponse } from "./chatCore/nonStreamingHandler.js";
import { handleStreamingResponse, buildOnStreamComplete } from "./chatCore/streamingHandler.js";
import { detectClientTool, isNativePassthrough } from "../utils/clientDetector.js";
import { dedupeTools } from "../utils/toolDeduper.js";
import { takeRenamedToolNames } from "../utils/opencodeFingerprint.js";
import { recoverDsmlToolCalls } from "../utils/dsmlToolCalls.js";
import { injectCaveman } from "../rtk/caveman.js";
import { injectPonytail } from "../rtk/ponytail.js";
import { injectCustomPrompt } from "../rtk/customPrompt.js";
import { applyReaAllow } from "../translator/concerns/systemPrompt.js";
import { compressMessages, formatRtkLog } from "../rtk/index.js";
import { compressWithHeadroom, formatHeadroomLog, formatHeadroomSizeLog, isHeadroomPhantomSavings } from "../rtk/headroom.js";
import { compressWithPxpipe } from "../rtk/pxpipe.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { stripUnsupportedModalities } from "../translator/concerns/modality.js";
import { prefetchRemoteImages } from "../translator/concerns/prefetch.js";
import { defaultClaudeToolType, shouldDefaultClaudeToolType } from "../translator/concerns/toolCall.js";
import { resolveSessionId } from "../utils/sessionManager.js";
import { captureReasoning, prepareReasoningInput } from "../services/codexThinkingStore.js";
import {
  captureSignedTurns, cleanChatMessage, completeImportedToolHistory, isolateThinkingBlocks, prepareSignedTurns, reasoningScope,
} from "../services/thoughtSignatureStore.js";
import { captureClaudeThinking, prepareClaudeTurns } from "../services/claudeThinkingStore.js";
import { resolveCohereModels } from "../services/cohereModels.js";
import { resolvePollinationsModels } from "../services/pollinationsModels.js";
import { requiresVisionWithTools, mixedModalityErrorMessage } from "../services/mixedModality.js";

// Strip translator-only continuity fields before sending Chat-format messages upstream.
export function stripContinuityFields(body) {
  if (Array.isArray(body?.messages)) body.messages = body.messages.map(cleanChatMessage);
  return body;
}

/**
 * Core chat handler - shared between SSE and Worker
 * @param {object} options.body - Request body
 * @param {object} options.modelInfo - { provider, model }
 * @param {object} options.credentials - Provider credentials
 * @param {string} options.sourceFormatOverride - Override detected source format (e.g. "openai-responses")
 */
export async function handleChatCore({ body, modelInfo, credentials, accountChanged = false, log, onCredentialsRefreshed, onRequestSuccess, onDisconnect, clientRawRequest, connectionId, userAgent, apiKey, ccFilterNaming, rtkEnabled, headroomEnabled, headroomUrl, headroomFetch, headroomCompressUserMessages, headroomTimeoutMs, cavemanEnabled, cavemanLevel, ponytailEnabled, ponytailLevel, customPromptEnabled, customPrompt, customPromptPairs, reaAllowEnabled, pxpipeEnabled, pxpipeMinChars, pxpipeTimeoutMs, pxpipeTransform, onPxpipeEvent, sourceFormatOverride, providerThinking, providerOverrides, openrouterProviderDefaults, routeCapabilities = null, videoSignal }) {
  const { provider, model } = modelInfo;
  const requestStartTime = Date.now();
  // Stable per-session color so all lines of one CLI conversation share a tag
  const sessionSeed = (() => {
    try {
      return resolveSessionId({ headers: clientRawRequest?.headers, body, connectionId, scope: provider });
    } catch {
      return connectionId || "";
    }
  })();
  const reqTag = log?.tagForSession ? log.tagForSession(sessionSeed) : (log?.nextTag ? log.nextTag() : "");

  const sourceFormat = sourceFormatOverride || detectFormat(body);
  const videoRead = usesVideoRead(body);
  if (videoRead) {
    if (sourceFormat !== FORMATS.OPENAI_RESPONSES || !modelVideoRead(provider, model)) {
      return createErrorResult(400, "Client video reads require a supported model on /v1/responses.");
    }
    const invalid = clientVideoReadError(body);
    if (invalid) return createErrorResult(400, invalid);
  }
  const compactContext = sourceFormat === FORMATS.OPENAI_RESPONSES && usesResponsesCompaction(body);
  const claudeCompact = sourceFormat === FORMATS.CLAUDE && claudeCompactionBeta(body);
  const persistent = hasAstraPersistence(body);
  if (persistent) {
    const invalid = provider === "codex" && sourceFormat === FORMATS.OPENAI_RESPONSES
      ? validateCodexAstraPersistence(body, getModelUpstreamId("cx", model))
      : "Persistent reasoning requires a supported native Responses endpoint.";
    if (invalid) return createErrorResult(HTTP_STATUS.BAD_REQUEST, invalid);
  }

  // Check for bypass patterns (warmup, skip, cc naming)
  const bypassResponse = persistent || compactContext || claudeCompact || videoRead ? null : handleBypassRequest(body, model, userAgent, ccFilterNaming);
  if (bypassResponse) return bypassResponse;

  const alias = PROVIDER_ID_TO_ALIAS[provider] || provider;
  const modelTargetFormat = getModelTargetFormat(alias, model);
  // Multi-endpoint providers: pick transport matching sourceFormat → zero translation.
  // Per-model guard: only use the transport when the model declares support for that
  // sourceFormat — opencode-go models differ in endpoint support (kimi/glm only do
  // /chat/completions), so without this guard a claude-format request would wrongly
  // route kimi to /messages.
  const modelSupportedFormats = getModelSupportedFormats(alias, model);
  const compactTransport = compactContext && compactionTransport(provider, credentials);
  const videoTransport = videoRead && provider === "openai" && {
    format: FORMATS.OPENAI_RESPONSES, baseUrl: PROVIDERS.openai.responsesUrl, headers: PROVIDERS.openai.headers,
  };
  const runtimeTransport = compactTransport || videoTransport || resolveTransport(provider, sourceFormat, credentials);
  // Per-model guard: when a model declares supportedFormats, only use the
  // sourceFormat-matched transport if that format is declared (opencode-go models
  // differ — kimi/glm only do /chat/completions). Undeclared models keep the
  // upstream default (use the transport), preserving behavior for glm/deepseek/...
  // When the client's wire format is NOT among the model's supportedFormats, fall
  // back to the transport for the model's declared targetFormat so the URL always
  // matches the translated body. Without this, a Responses-only model (e.g. Muse
  // Spark: supportedFormats ["openai-responses"]) requested by an OpenAI client is
  // translated to the Responses body (`input`) yet POSTed to the default Chat
  // Completions URL, and upstream rejects it: "unknown parameter `input`".
  const modelTargetTransport = modelTargetFormat ? resolveTransport(provider, modelTargetFormat, credentials) : null;
  const useTransport = (!modelSupportedFormats || modelSupportedFormats.includes(sourceFormat))
    ? runtimeTransport
    : modelTargetTransport;
  // A source-format-matched endpoint keeps the request lossless. Prefer it
  // over a model-level targetFormat, which is only the fallback for clients
  // whose wire format has no supported transport (for example MiniMax-M3:
  // OpenAI clients should stay on /chat/completions; other clients can fall
  // back to its declared Claude target).
  const targetFormat = useTransport?.format || modelTargetFormat || getTargetFormat(provider, credentials);
  if (compactContext && targetFormat !== FORMATS.OPENAI_RESPONSES) {
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Compaction requires a native Responses transport for this model.");
  }
  if (videoRead && targetFormat !== FORMATS.OPENAI_RESPONSES) {
    return createErrorResult(400, "Client video reads require a native Responses transport.");
  }
  if (claudeCompact && (targetFormat !== FORMATS.CLAUDE ||
      (!["claude", "anthropic", "bedrock"].includes(provider) && !provider.startsWith("anthropic-compatible-")))) {
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Claude compaction requires a native Anthropic Messages provider.");
  }
  if (compactContext && provider === "xai" && body.context_management) {
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Use /v1/responses/compact for xAI; automatic compaction is not supported.");
  }
  if (compactContext && (body.previous_response_id || body.conversation || body.prompt ||
      (Array.isArray(body.input) && body.input.some(item => item?.type === "item_reference" || item?.file_id ||
        (Array.isArray(item?.content) && item.content.some(block => block?.file_id)))))) {
    return createErrorResult(400, "Replay compaction checkpoints with inline input, not stored provider references.");
  }
  if (claudeCompact && body.compaction && body.context_management) {
    return createErrorResult(400, "Use either on-demand compaction or context management, not both.");
  }
  if (credentials) {
    if (useTransport) credentials.runtimeTransport = useTransport;
    else delete credentials.runtimeTransport;
  }
  const stripList = getModelStrip(alias, model);

  // This is a request-specific 400, before media stripping, upstream dispatch,
  // or SSE commitment. It must never trigger an account refresh or retry.
  if (requiresVisionWithTools(body) && routeCapabilities?.visionWithTools === false) {
    return createErrorResult(
      HTTP_STATUS.BAD_REQUEST,
      mixedModalityErrorMessage(provider, model, modelInfo.upstreamProvider)
    );
  }

  const promptRetentionContext = persistent || videoRead ? null : await createPromptRetentionContext(apiKey);
  snapshotOriginalBody(promptRetentionContext, body);

  // Inject provider-level thinking config override (only if client hasn't set)
  // on/off → extended type (body.thinking), none/low/medium/high → effort type (body.reasoning_effort)
  if (!videoRead && !persistent && providerThinking?.mode && providerThinking.mode !== "auto") {
    const mode = providerThinking.mode;
    if (mode === "on" && !body.thinking) {
      console.log("Injecting provider-level thinking config override: on");
      body = { ...body, thinking: { type: "enabled", budget_tokens: 10000 } };
    } else if (mode === "off" && !body.thinking) {
      body = { ...body, thinking: { type: "disabled" } };
    } else if (!body.reasoning_effort) {
      body = { ...body, reasoning_effort: mode };
    }
  }

  const upstreamModel = getModelUpstreamId(alias, model, body);

  // Per-request opt-out: client can bypass all token savers via header
  const tokenSaverEnabled = !videoRead && clientRawRequest?.headers?.[TOKEN_SAVER_HEADER]?.toLowerCase() !== "off";

  // Cursor's translator rewrites tool_result into user text, so RTK must run on
  // the source body before translation. Every other pair translates the tool
  // shapes 1:1 — keep the post-translate pass there so those providers are
  // untouched (and a retry never re-compresses an already-compressed body).
  const preTranslateRtk = provider === "cursor"
    ? compressMessages(body, tokenSaverEnabled && rtkEnabled)
    : null;
  const preTranslateRtkLine = formatRtkLog(preTranslateRtk);
  if (preTranslateRtkLine) console.log(preTranslateRtkLine);

  const clientRequestedStreaming = body.stream === true || sourceFormat === FORMATS.ANTIGRAVITY || sourceFormat === FORMATS.GEMINI || sourceFormat === FORMATS.GEMINI_CLI;
  const providerRequiresStreaming = PROVIDERS[provider]?.forceStream === true && !compactTransport && !(videoRead && provider === "openai");
  // Native Messages and video requests default to JSON.
  let stream = providerRequiresStreaming || (sourceFormat === FORMATS.CLAUDE || compactContext || videoRead ? body.stream === true : body.stream !== false);

  // Image generation models require non-streaming (Google v1internal:generateContent)
  const modelType = getModelType(alias, model);
  const isImageGenModel = modelType === "imageGen" || /image|imagen|image-generation/i.test(model);
  if (isImageGenModel && (provider === "antigravity" || provider === "gemini-cli")) {
    stream = false;
  }

  // DeepSeek-TUI: interactive TUI panel sends stream:true and needs SSE.
  // Non-interactive mode (-p flag) sends without stream and can't parse SSE.
  // Only force non-streaming when client didn't explicitly request it.
  const detectedTool = detectClientTool(clientRawRequest?.headers || {}, body);
  if (detectedTool === "deepseek-tui" && body.stream !== true) stream = false;

  // Check client Accept header preference for non-streaming requests
  // This fixes AI SDK compatibility where clients send Accept: application/json
  const acceptHeader = clientRawRequest?.headers?.accept || "";
  const clientPrefersJson = acceptHeader.includes("application/json");
  const clientPrefersSSE = acceptHeader.includes("text/event-stream");
  if (clientPrefersJson && !clientPrefersSSE && body.stream !== true && !providerRequiresStreaming) {
    stream = false;
  }

  log?.debug?.("FORMAT", `${sourceFormat} → ${targetFormat} | stream=${stream}`);

  // Native passthrough: CLI tool and provider are the same ecosystem
  // Skip all translation/normalization — only model and Bearer are swapped
  const clientTool = detectClientTool(clientRawRequest?.headers || {}, body);
  const passthrough = isNativePassthrough(clientTool, provider);

  // Expose raw client headers to translators/executors for session-id resolution
  if (credentials) credentials.rawHeaders = clientRawRequest?.headers || {};

  // Auto-strip media blocks the model can't read (vision/audio/pdf) before translation.
  if (!passthrough && !videoRead) {
    let caps = getCapabilitiesForModel(provider, model);
    if (provider === "cohere" || provider === "pollinations") {
      try {
        const resolveModels = provider === "cohere" ? resolveCohereModels : resolvePollinationsModels;
        const { models } = await resolveModels(credentials, { proxyOptions: credentials?.providerSpecificData || {} });
        const live = models.find(entry => entry.id === stripThinkingSuffix(model) || entry.aliases?.includes(stripThinkingSuffix(model)));
        if (live?.capabilities) caps = { ...caps, ...live.capabilities };
      } catch (error) {
        log?.warn?.("MODELS", `${provider} catalog unavailable: ${error.message}`);
      }
    }
    if (stripUnsupportedModalities(body, sourceFormat, caps)) {
      log?.debug?.("MODALITY", `stripped unsupported media for ${provider}/${model}`);
    }
    // Convert remote image URLs to base64 for targets that can't fetch URLs.
    try {
      const n = await prefetchRemoteImages(body, sourceFormat, targetFormat, { signal: undefined });
      if (n > 0) log?.debug?.("MODALITY", `prefetched ${n} remote image(s) for ${targetFormat}`);
    } catch (e) { log?.warn?.("MODALITY", `image prefetch failed: ${e.message}`); }
  }

  const reasoning = reasoningScope({ provider, model: stripThinkingSuffix(upstreamModel), connectionId, credentials,
    headers: clientRawRequest?.headers, body, apiKey, sourceFormat, targetFormat, accountChanged });
  if (videoRead) {
    reasoning.capture = false;
    reasoning.trackIssuer = false;
    reasoning.replay = false;
  }
  const claudeBinding = reasoning.policy.adapter === "claude" && reasoning.capture ? reasoning : null;
  body = isolateThinkingBlocks(body, reasoning);
  let translatedBody;
  let toolNameMap;
  let customToolNames;
  if (videoRead) {
    const include = body.include ?? [];
    translatedBody = { ...body, model: stripThinkingSuffix(upstreamModel), store: false, stream,
      include: include.includes("reasoning.encrypted_content") ? include : [...include, "reasoning.encrypted_content"] };
  } else if (compactTransport) {
    translatedBody = { ...body, model: stripThinkingSuffix(upstreamModel), store: false, stream };
  } else if (passthrough) {
    log?.debug?.("PASSTHROUGH", `${clientTool} → ${provider} | native lossless`);
    translatedBody = { ...body, model: stripThinkingSuffix(upstreamModel) };
    if (provider === "codex" && !persistent) {
      const suffixThinking = {};
      applyThinking(sourceFormat, upstreamModel, suffixThinking, provider);
      if (suffixThinking.reasoning_effort) {
        const reasoning = translatedBody.reasoning;
        translatedBody.reasoning = {
          ...(reasoning && typeof reasoning === "object" && !Array.isArray(reasoning) ? reasoning : {}),
          effort: suffixThinking.reasoning_effort,
        };
        delete translatedBody.reasoning_effort;
      }
    }
    // Normalize newer Cowork/CC beta shapes (adaptive thinking, mid-conversation system) the API rejects
    if (clientTool === "claude") normalizeClaudePassthrough(translatedBody, translatedBody.model, provider, claudeBinding);
  } else {
    try {
      translatedBody = translateRequest(sourceFormat, targetFormat, upstreamModel, body, stream, credentials, provider, null, stripList, connectionId, clientTool, claudeBinding);
    } catch (error) {
      if (error instanceof AntigravityInlineDataError) return createErrorResult(HTTP_STATUS.BAD_REQUEST, error.message);
      throw error;
    }
    if (!translatedBody) {
      return createErrorResult(HTTP_STATUS.BAD_REQUEST, `Failed to translate request for ${sourceFormat} → ${targetFormat}`);
    }
    toolNameMap = translatedBody._toolNameMap;
    delete translatedBody._toolNameMap;
    customToolNames = translatedBody._customToolNames;
    delete translatedBody._customToolNames;
    translatedBody.model = stripThinkingSuffix(upstreamModel);
  }
  if (Array.isArray(body.input) || sourceFormat === FORMATS.OPENAI_RESPONSES) stripContinuityFields(translatedBody);
  if (persistent) translatedBody.reasoning = body.reasoning;

  if (provider === "openrouter") {
    const modelId = stripThinkingSuffix(model);
    const defaultProvider = openrouterProviderDefaults && Object.hasOwn(openrouterProviderDefaults, modelId)
      ? openrouterProviderDefaults[modelId]
      : undefined;
    const upstreamProvider = modelInfo.upstreamProvider || defaultProvider;
    if (compactContext) {
      if (!modelId.startsWith("openai/") || (upstreamProvider && !["openai", "azure"].includes(upstreamProvider))) {
        return createErrorResult(400, "OpenRouter compaction requires an OpenAI model routed through OpenAI or Azure.");
      }
      translatedBody.provider = { only: [upstreamProvider || "openai"], allow_fallbacks: false };
    } else if (upstreamProvider) translatedBody.provider = { only: [upstreamProvider] };
    else delete translatedBody.provider;
  }

  // Tool normalization: MCP-equivalent built-in dedup (Claude clients) + same-name
  // dedup for DeepSeek models (upstream rejects duplicate tool names on all endpoints).
  if (!videoRead && Array.isArray(translatedBody.tools)) {
    const { tools: deduped, stripped } = dedupeTools(translatedBody.tools, { clientTool, model, messages: translatedBody.messages });
    if (stripped.length > 0) {
      translatedBody.tools = deduped;
      log?.debug?.("TOOLDEDUP", `stripped ${stripped.length}: ${stripped.slice(0, 3).join(", ")}${stripped.length > 3 ? "..." : ""}`);
    }
  }

  // Token savers: applied at the final body just before dispatch
  // Covers both passthrough (source shape) and translated (target shape) flows
  const finalFormat = passthrough ? sourceFormat : targetFormat;

  // Request line: one correlated summary (fmt + thinking + counts + account)
  if (log?.line) {
    const clientModel = clientRawRequest?.body?.model || `${provider}/${model}`;
    const msgN = translatedBody.messages?.length || translatedBody.input?.length || translatedBody.contents?.length || body.messages?.length || body.input?.length || 0;
    const toolN = translatedBody.tools?.length || body.tools?.length || 0;
    const fmtStr = passthrough ? `FMT: ${sourceFormat} (passthrough)` : `FMT: ${sourceFormat}→${targetFormat}`;
    const showThinking = provider !== "grok-cli" || supportsGrokCliReasoningEffort(model);
    const think = showThinking ? log.fmtThink?.(extractThinking(translatedBody)) : null;
    const acc = credentials?.connectionName || credentials?.connectionId?.slice(0, 8) || "-";
    const parts = [
      `POST ${clientModel} → ${provider}/${model}`,
      fmtStr,
      stream ? "STREAM" : "JSON",
      `${msgN} MSG`,
    ];
    if (toolN) parts.push(`${toolN} TOOL`);
    if (think) parts.push(`THINK:${think}`);
    parts.push(`ACC:${acc}`);
    log.line(reqTag, "▶", parts.join(" · "));
  }

  // TTS models don't support tool messages/function calling
  if (getModelType(alias, model) === "tts" && translatedBody.messages) {
    translatedBody.messages = translatedBody.messages.filter(msg => msg.role !== "tool");
    delete translatedBody.tools;
  }

  // Claude tool schema requires `type` to be explicitly set; strict gateways (e.g., MiniMax)
  // reject legacy payloads that omit it with HTTP 400. Default to "custom" when missing.
  // Provider-scoped via quirks (shouldDefaultClaudeToolType): only gateways that declare
  // requireClaudeToolType get the explicit type. Applying it unconditionally breaks
  // Claude-format endpoints that only accept the legacy typeless tool shape — DeepSeek's
  // Anthropic-compatible endpoint 400s with "unknown variant `custom`" (#3905).
  if (shouldDefaultClaudeToolType(provider, finalFormat, translatedBody.tools, PROVIDERS)) {
    translatedBody.tools = defaultClaudeToolType(translatedBody.tools);
  }

  // RTK: compress tool_result content. Skipped when already done pre-translate.
  const rtkStats = preTranslateRtk || compressMessages(translatedBody, tokenSaverEnabled && rtkEnabled);

  // Headroom: optional external proxy compression; fail open if proxy is absent.
  const headroomDiagnostics = {};
  const headroomStats = await compressWithHeadroom(translatedBody, { enabled: tokenSaverEnabled && headroomEnabled, url: headroomUrl, fetchImpl: headroomFetch, model: upstreamModel, format: finalFormat, compressUserMessages: headroomCompressUserMessages, timeoutMs: headroomTimeoutMs, diagnostics: headroomDiagnostics });
  const headroomLine = formatHeadroomLog(headroomStats);
  const headroomSizeLine = formatHeadroomSizeLog(headroomDiagnostics);
  if (headroomLine) {
    log?.info?.("HEADROOM", `${headroomLine}${headroomSizeLine ? ` | ${headroomSizeLine}` : ""}`);
    if (isHeadroomPhantomSavings(headroomStats, headroomDiagnostics)) {
      log?.warn?.("HEADROOM", `reported token delta, but messages and outbound JSON shrank <5% | ${formatHeadroomSizeLog(headroomDiagnostics)}`);
    }
  } else if (tokenSaverEnabled && headroomEnabled) log?.warn?.("HEADROOM", `skipped: ${headroomDiagnostics.reason || "compression unavailable"}${headroomDiagnostics.endpoint ? ` (${headroomDiagnostics.endpoint})` : ""}`);

  // Token-saver flags accumulator for the single "⚙" log line below.
  const xf = [];

  if (rtkStats?.hits?.length) xf.push(`RTK:${rtkStats.hits.length}`);

  // REA allow: strip built-in security-policy paragraphs, then inject REA guidance for every client.
  if (!videoRead && reaAllowEnabled && applyReaAllow(translatedBody, finalFormat)) {
    xf.push("REAALLOW");
  }

  // Caveman: inject terse-style system prompt
  if (tokenSaverEnabled && cavemanEnabled && cavemanLevel) {
    injectCaveman(translatedBody, finalFormat, cavemanLevel);
    xf.push(`CAVEMAN:${cavemanLevel}`);
  }

  // Ponytail: inject lazy-senior-dev system prompt
  if (tokenSaverEnabled && ponytailEnabled && ponytailLevel) {
    injectPonytail(translatedBody, finalFormat, ponytailLevel);
    xf.push(`PONYTAIL:${ponytailLevel}`);
  }

  // Keep examples out of the original request, session detection and compression.
  if (!videoRead && customPromptEnabled) {
    const pairs = body.previous_response_id || body.conversation ? null : customPromptPairs;
    const originalInput = translatedBody.input;
    if (injectCustomPrompt(translatedBody, finalFormat, customPrompt, pairs)) {
      xf.push(`CUSTOMPROMPT:${customPrompt?.trim().length || 0}c${pairs?.length ? `+${pairs.length}pairs` : ""}`);
      // Codex derives its cache key from the first assistant turn unless given the original session.
      if (provider === "codex" && pairs?.length && originalInput !== translatedBody.input &&
          !translatedBody.prompt_cache_key && sessionSeed && sessionSeed !== connectionId) {
        translatedBody.prompt_cache_key = sessionSeed;
      }
    }
  }

  // PXPIPE: image bulky context (Claude-format bodies only), last saver before dispatch
  let pxpipeSummary = null;
  if (!videoRead && pxpipeEnabled) {
    const pxpipeResult = await compressWithPxpipe(translatedBody, {
      enabled: true, format: finalFormat, model: upstreamModel,
      minChars: pxpipeMinChars, timeoutMs: pxpipeTimeoutMs, transform: pxpipeTransform,
    });
    pxpipeSummary = pxpipeResult.summary;
    if (pxpipeResult.body) translatedBody = pxpipeResult.body;
    if (pxpipeSummary?.applied) xf.push(`PXPIPE:${pxpipeSummary.imageCount}img`);
    try { onPxpipeEvent?.({ provider, model, ...pxpipeSummary }); } catch { /* stats must not break requests */ }
  }

  if (xf.length && log?.line) log.line(reqTag, "⚙", xf.join(" · "));

  // Pin cache breakpoints to the final body — every saver above can reshape
  // system/tools/messages, and a stale anchor costs a full prefix rewrite.
  if (passthrough && clientTool === "claude") anchorClaudeCache(translatedBody);

  // Restore after prompt and tool transforms so changed history cannot match an old turn.
  if (!reasoning.codex && reasoning.policy.adapter === "responses" && Array.isArray(translatedBody.input)) {
    translatedBody = { ...translatedBody, input: prepareReasoningInput(translatedBody.input, reasoning, translatedBody) };
  } else if (claudeBinding) {
    prepareClaudeTurns(translatedBody, claudeBinding);
  } else if (!isImageGenModel) {
    prepareSignedTurns(translatedBody, reasoning);
    completeImportedToolHistory(translatedBody, reasoning);
  }
  if (targetFormat === FORMATS.CLAUDE) addDefaultThinking(translatedBody, provider, reasoning.policy);

  const executor = getExecutor(provider);
  const pending = trackPendingRequest(model, provider, connectionId, true);
  const trackDone = () => pending?.finish();
  appendRequestLog({ model, provider, connectionId, status: "PENDING" }).catch(() => { });

  const msgCount = translatedBody.messages?.length || translatedBody.input?.length || translatedBody.contents?.length || translatedBody.request?.contents?.length || 0;
  log?.debug?.("REQUEST", `${provider.toUpperCase()} | ${model} | ${msgCount} msgs`);

  const streamController = createStreamController({
    onDisconnect,
    onFinish: trackDone,
    onActivity: pending?.touch,
    log, provider, model, reqTag
  });
  const upstreamSignal = videoSignal ? AbortSignal.any([streamController.signal, videoSignal]) : streamController.signal;

  const proxyOptions = {
    connectionProxyEnabled: credentials?.providerSpecificData?.connectionProxyEnabled === true,
    connectionProxyUrl: credentials?.providerSpecificData?.connectionProxyUrl || "",
    connectionNoProxy: credentials?.providerSpecificData?.connectionNoProxy || "",
    vercelRelayUrl: credentials?.providerSpecificData?.vercelRelayUrl || "",
    // Strict pools must never silently fall back to a direct connection —
    // honored on the Cursor AgentService h2 path and in proxyFetch (#4333).
    proxyPoolId: credentials?.providerSpecificData?.connectionProxyPoolId || null,
    strictProxy: credentials?.providerSpecificData?.strictProxy === true,
  };

  if (proxyOptions.vercelRelayUrl) {
    const connectionName = credentials?.connectionName || credentials?.connectionId || "unknown";
    const poolId = credentials?.providerSpecificData?.connectionProxyPoolId || "none";
    log?.info?.("PROXY", `${provider.toUpperCase()} | ${model} | conn=${connectionName} | pool=${poolId} | vercel-relay=${proxyOptions.vercelRelayUrl}`);
  } else if (proxyOptions.connectionProxyEnabled && proxyOptions.connectionProxyUrl) {
    let maskedProxyUrl = proxyOptions.connectionProxyUrl;
    try {
      const parsed = new URL(proxyOptions.connectionProxyUrl);
      const host = parsed.hostname || "";
      const port = parsed.port ? `:${parsed.port}` : "";
      const protocol = parsed.protocol || "http:";
      maskedProxyUrl = `${protocol}//${host}${port}`;
    } catch {
      // Keep raw if URL parsing fails
    }

    const poolId = credentials?.providerSpecificData?.connectionProxyPoolId || "none";
    const connectionName = credentials?.connectionName || credentials?.connectionId || "unknown";
    log?.info?.("PROXY", `${provider.toUpperCase()} | ${model} | conn=${connectionName} | pool=${poolId} | url=${maskedProxyUrl}`);
  }

  if (proxyOptions.connectionProxyEnabled && proxyOptions.connectionNoProxy) {
    const connectionName = credentials?.connectionName || credentials?.connectionId || "unknown";
    log?.debug?.("PROXY", `${provider.toUpperCase()} | ${model} | conn=${connectionName} | no_proxy=${proxyOptions.connectionNoProxy}`);
  }

  // Execute request
  let providerResponse, providerUrl, finalBody;
  // Most executors return their registry format. Cursor AgentService is an
  // exception: it is decoded by the executor into OpenAI-compatible output.
  let providerResponseFormat = targetFormat;
  try {
    const result = await executor.execute({
      model,
      upstreamProvider: modelInfo.upstreamProvider,
      body: translatedBody,
      stream,
      sourceFormat,
      clientRequestedStreaming,
      credentials,
      providerSessionId: sessionSeed,
      ...(reasoning?.codex && { reasoningScope: reasoning }),
      ...(claudeBinding && { claudeBinding }),
      clientTool,
      signal: upstreamSignal,
      log,
      proxyOptions,
      providerOverrides,
    });
    providerResponse = result.response;
    providerUrl = result.url;
    finalBody = result.transformedBody;
    providerResponseFormat = result.responseFormat || targetFormat;
  } catch (error) {
    pending?.finish(true);
    appendRequestLog({ model, provider, connectionId, status: `FAILED ${error.name === "AbortError" ? 499 : HTTP_STATUS.BAD_GATEWAY}` }).catch(() => { });
    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId, promptRetentionContext, apiKey,
      latency: { ttft: 0, total: Date.now() - requestStartTime },
      tokens: { prompt_tokens: 0, completion_tokens: 0 },
      request: extractRequestConfig(body, stream),
      providerRequest: translatedBody || null,
      response: { error: persistent ? "Codex persistent reasoning transport failed." : error.message || String(error), status: error.name === "AbortError" ? 499 : 502, thinking: null },
      pxpipe: pxpipeSummary,
      status: "error"
    })).catch(() => { });

    if (error.name === "AbortError") {
      streamController.handleError(error);
      return createErrorResult(499, "Request aborted");
    }
    if (persistent) return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Codex persistent reasoning transport failed.");
    const errMsg = formatProviderError(error, provider, model, HTTP_STATUS.BAD_GATEWAY);
    if (log?.errorLine) {
      log.errorLine(reqTag, "✗", `ERROR 502 · ${provider}/${model} · ${Date.now() - requestStartTime}ms\n    ${errMsg}${error.stack ? `\n    ${error.stack}` : ""}`);
    }
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, errMsg);
  }

  // Handle 401/403 - try token refresh (skip for noAuth providers)
  if (!executor.noAuth && (providerResponse.status === HTTP_STATUS.UNAUTHORIZED || providerResponse.status === HTTP_STATUS.FORBIDDEN)) {
    try {
      // Mutate credentials after each successful refresh: rotating refresh_token
      // providers (xAI/grok-cli) issue a new RT on every refresh; without this,
      // refreshWithRetry's 2nd/3rd attempt reuses the already-consumed RT →
      // invalid_grant → auth_failed retryable=false.
      const newCredentials = await refreshWithRetry(async () => {
        const result = await executor.refreshCredentials(credentials, log);
        if (result?.refreshToken && result.refreshToken !== credentials.refreshToken) {
          if (result.accessToken) credentials.accessToken = result.accessToken;
          credentials.refreshToken = result.refreshToken;
        }
        return result;
      }, 3, log);
      if (newCredentials?.accessToken || newCredentials?.copilotToken) {
        if (log?.line) log.line(reqTag, "🔑", `TOKEN REFRESHED · ${provider}/${model}`);
        Object.assign(credentials, newCredentials);
        if (onCredentialsRefreshed) {
          try { await onCredentialsRefreshed(newCredentials); } catch (e) { log?.warn?.("TOKEN", `onCredentialsRefreshed failed: ${e.message}`); }
        }
        try {
          const retryResult = await executor.execute({
            model,
            upstreamProvider: modelInfo.upstreamProvider,
            body: translatedBody,
            stream,
            sourceFormat,
            clientRequestedStreaming,
            credentials,
            providerSessionId: sessionSeed,
            ...(reasoning?.codex && { reasoningScope: reasoning }),
            ...(claudeBinding && { claudeBinding }),
            clientTool,
            signal: upstreamSignal,
            log,
            proxyOptions,
            providerOverrides,
          });
          if (retryResult.response.ok) {
            providerResponse = retryResult.response;
            providerUrl = retryResult.url;
            finalBody = retryResult.transformedBody;
            providerResponseFormat = retryResult.responseFormat || targetFormat;
          }
        } catch { log?.warn?.("TOKEN", `${provider.toUpperCase()} | retry after refresh failed`); }
      } else {
        log?.warn?.("TOKEN", `${provider.toUpperCase()} | refresh failed`);
      }
    } catch (e) {
      log?.warn?.("TOKEN", `${provider.toUpperCase()} | refresh threw: ${e.message}`);
    }
  }

  // Provider returned error
  if (!providerResponse.ok) {
    const upstreamError = await parseUpstreamError(providerResponse, executor)
      .finally(() => pending?.finish(true));
    const { statusCode, resetsAtMs } = upstreamError;
    const message = persistent ? "Codex rejected the experimental persistent reasoning request." : upstreamError.message;
    appendRequestLog({ model, provider, connectionId, status: `FAILED ${statusCode}` }).catch(() => { });
    saveRequestDetail(buildRequestDetail({
      provider, model, connectionId, promptRetentionContext, apiKey,
      latency: { ttft: 0, total: Date.now() - requestStartTime },
      tokens: { prompt_tokens: 0, completion_tokens: 0 },
      request: extractRequestConfig(body, stream),
      providerRequest: finalBody || translatedBody || null,
      response: { error: message, status: statusCode, thinking: null },
      pxpipe: pxpipeSummary,
      status: "error"
    })).catch(() => { });

    const errMsg = formatProviderError(new Error(message), provider, model, statusCode);
    if (log?.errorLine) {
      const urlStr = providerUrl ? `\n    URL: ${providerUrl}` : "";
      log.errorLine(reqTag, "✗", `ERROR ${statusCode} · ${provider}/${model} · ${Date.now() - requestStartTime}ms${urlStr}\n    ${errMsg}`);
    }
    return createErrorResult(statusCode, errMsg, resetsAtMs, upstreamResponseHeaders(providerResponse.headers));
  }

  const renamedToolNames = takeRenamedToolNames(translatedBody);
  if (renamedToolNames?.size) toolNameMap = new Map([...(toolNameMap || []), ...renamedToolNames]);

  // Runs before turn capture so stored history matches the tool calls the client replays.
  if (providerResponseFormat === FORMATS.OPENAI) {
    providerResponse = recoverDsmlToolCalls(providerResponse, { provider, model, request: finalBody?.tools ? finalBody : translatedBody,
      stream: stream && (clientRequestedStreaming || !providerRequiresStreaming) });
  }

  // Claude OAuth and Codex observe their own responses after handling provider-specific retries.
  if ((reasoning.capture || reasoning.trackIssuer) && !reasoning.policy.captureInExecutor && providerResponseFormat === targetFormat) {
    if (reasoning.policy.adapter === "responses") providerResponse = captureReasoning(providerResponse, reasoning);
    else if (claudeBinding) providerResponse = captureClaudeThinking(providerResponse, claudeBinding);
    else providerResponse = captureSignedTurns(providerResponse, reasoning);
  }
  const sharedCtx = { provider, model, body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, clientRawRequest, onRequestSuccess, pxpipe: pxpipeSummary, reqTag, log, promptRetentionContext };
  const appendLog = (extra) => appendRequestLog({ model, provider, connectionId, ...extra }).catch(() => { });
  pending?.touch();

  // Provider forced streaming but client wants JSON. The Responses wire always
  // streams upstream (openaiToOpenAIResponsesRequest pins stream:true), so a
  // non-stream OpenAI/native client behind a Responses upstream must also take
  // this path — handleForcedSSEToJson returns null when the body is not SSE.
  const jsonFromStream = !clientRequestedStreaming && (providerRequiresStreaming || providerResponseFormat === FORMATS.OPENAI_RESPONSES);
  if (jsonFromStream) {
    const result = await handleForcedSSEToJson({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, customToolNames, toolNameMap, trackDone, appendLog });
    if (result) { streamController.handleComplete(); return result; }
  }

  // A forced-stream provider can still reply with JSON; keep the request
  // pending until the JSON reader consumes it, not the SSE transport.
  if (!stream || jsonFromStream) {
    const result = await handleNonStreamingResponse({ ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, toolNameMap, customToolNames, trackDone, appendLog });
    streamController.handleComplete();
    return result;
  }

  // Streaming response
  try {
    const { onStreamComplete, streamDetailId } = buildOnStreamComplete(sharedCtx);
    return await handleStreamingResponse({
      ...sharedCtx, providerResponse, sourceFormat, targetFormat: providerResponseFormat, userAgent,
      toolNameMap, customToolNames, streamController, streamDetailId, credentials,
      onStreamComplete, onTerminal: trackDone,
    });
  } catch (error) {
    pending?.finish(true);
    throw error;
  }
}

export function isTokenExpiringSoon(expiresAt, bufferMs = 5 * 60 * 1000) {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() - Date.now() < bufferMs;
}
