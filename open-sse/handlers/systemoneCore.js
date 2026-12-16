import { CUSTOM_SYSTEMONE_PREFIX, systemoneApiRoot } from "../config/customSystemone.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { createErrorResult, parseUpstreamError, formatProviderError } from "../utils/error.js";
import { HTTP_STATUS, FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { PROVIDER_MEDIA } from "../providers/index.js";
import { getModelMeta, getModelUpstreamId } from "../config/providerModels.js";
import { generateSessionId } from "../executors/opencode-zen.js";
import { parallelDecisions, validateParallelQuestions } from "./parallelDecisions.js";
import { inferenceNetError, inferenceNetHeaders } from "./inferenceNet.js";

const OPENCODE_PROVIDERS = new Set(["opencode", "opencode-zen"]);

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Known decision/extraction models require their native map; custom models accept either.
export function validateSystemonePayload(body, provider, model, customPayloadShape = null) {
  if (!isPlainObject(body)) return "Invalid JSON body";
  if (body.state === undefined || body.state === null) return "Missing required field: state";
  const meta = provider && model ? getModelMeta(provider, model) : null;
  if (provider === "parallel") {
    if (meta?.kind !== "systemone" || meta.id !== model) return "Use parallel/web-decisions for Parallel Decisions";
    return validateParallelQuestions(body);
  }
  if (provider === "inference-net") {
    if (typeof model !== "string" || !model.trim()) return "Missing decision model ID";
    if (body.stream) return "Inference.net System One does not stream";
    if (meta && meta.kind !== "systemone") return "Use a decision model, not a chat model, for Inference.net System One";
    if (typeof body.state !== "string" && !isPlainObject(body.state)) return "state must be a string or object";
    if (!isPlainObject(body.questions) || !Object.keys(body.questions).length) return "Provide at least one question";
    for (const question of Object.values(body.questions)) {
      if (!isPlainObject(question) || !["noul", "choice", "score"].includes(question.type)) {
        return "Inference.net questions require type noul, choice or score";
      }
      if (question.instructions !== undefined && typeof question.instructions !== "string") {
        return "Question instructions must be a string";
      }
    }
    return null;
  }
  const shape = customPayloadShape || meta?.payloadShape || (meta ? "questions" : null);
  if (shape === "fields") return isPlainObject(body.fields) ? null : "Missing required field: fields";
  if (shape === "questions") return isPlainObject(body.questions) ? null : "Missing required field: questions";
  return isPlainObject(body.questions) || isPlainObject(body.fields) ? null : "Missing required field: questions";
}

/**
 * Resolve the System One URL. A saved host override is joined with the registry
 * `path` (e.g. "/v1/systemone") without doubling a "/v1" or "/v1/systemone" the
 * user already included. Without `path`, the override is used as a full URL.
 */
export function buildSystemoneUrl(override, cfg) {
  const base = override?.trim();
  if (!base) return cfg?.baseUrl;
  if (!cfg?.path) return base;
  const host = base.replace(/\/+$/, "");
  const path = cfg.path.replace(/\/+$/, "");
  if (host.endsWith(path)) return host;
  const prefix = path.slice(0, path.lastIndexOf("/"));
  if (prefix && host.endsWith(prefix)) return host + path.slice(prefix.length);
  return host + path;
}

function getSystemoneUsage(usage) {
  if (!isPlainObject(usage)) return null;
  const tokens = {
    ...usage,
    prompt_tokens: usage.prompt_tokens ?? usage.input_tokens ?? 0,
    completion_tokens: usage.completion_tokens ?? usage.output_tokens ?? 0,
  };
  // Pricing and quota storage fall back to native aliases on zero. Keep both
  // names consistent on the accounting copy without changing the provider reply.
  if (usage.input_tokens !== undefined) tokens.input_tokens = tokens.prompt_tokens;
  if (usage.output_tokens !== undefined) tokens.output_tokens = tokens.completion_tokens;
  return tokens;
}

/**
 * Core System One (Jev) handler — native decision payload pass-through.
 * URL/headers come from the registry's systemoneConfig; body and JSON response
 * are forwarded untouched (decision models have no chat translation layer), except that
 * Cloudflare's { result } envelope is unwrapped.
 *
 * @returns {Promise<{ success: boolean, response: Response, usage?: object, status?: number, error?: string }>}
 */
export async function handleSystemoneCore({
  body,
  modelInfo,
  credentials,
  log,
  signal,
  onRequestSuccess,
}) {
  const { provider, model, upstreamModelId: customUpstreamModelId, payloadShape: customPayloadShape } = modelInfo;
  const custom = provider.startsWith(CUSTOM_SYSTEMONE_PREFIX);
  const cfg = custom ? { path: "/systemone" } : PROVIDER_MEDIA[provider]?.systemoneConfig;
  if (provider === "parallel") {
    const error = validateSystemonePayload(body, provider, model);
    if (error) return createErrorResult(HTTP_STATUS.BAD_REQUEST, error);
    const result = await parallelDecisions(body, { timeoutMs: cfg.timeoutMs, signal, proxyOptions: credentials?.providerSpecificData });
    if (!result.success) return result;
    if (onRequestSuccess) await onRequestSuccess();
    return {
      success: true,
      usage: { ...getSystemoneUsage(result.data.usage), cost: 0 },
      response: Response.json({ ...result.data, model }, { headers: { "Access-Control-Allow-Origin": "*" } }),
    };
  }
  const base = credentials?.providerSpecificData?.baseUrl;
  const override = custom ? systemoneApiRoot(base) : provider === "inference-net" ? null : base;
  let targetUrl = cfg && buildSystemoneUrl(override, cfg);
  if (!targetUrl) {
    return createErrorResult(
      HTTP_STATUS.BAD_REQUEST,
      `Provider '${provider}' does not support System One.`
    );
  }
  // Cloudflare-style endpoints embed the account and model in the path.
  if (targetUrl.includes("{accountId}")) {
    const accountId = credentials?.providerSpecificData?.accountId;
    if (!accountId) {
      return createErrorResult(
        HTTP_STATUS.BAD_REQUEST,
        `Provider '${provider}' requires accountId in providerSpecificData.`
      );
    }
    targetUrl = targetUrl.replace("{accountId}", accountId);
  }
  if (targetUrl.includes("{model}")) {
    targetUrl = targetUrl.replace(/\{model\}/g, model);
  }

  const payloadError = validateSystemonePayload(body, provider, model, customPayloadShape);
  if (payloadError) return createErrorResult(HTTP_STATUS.BAD_REQUEST, payloadError);

  // noAuth free lanes carry accessToken "public" from the credential stub.
  const token = credentials?.apiKey || credentials?.accessToken;
  const headers = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(cfg.headers || {}),
    // Zen lanes expect the official client session header; other providers don't need it.
    ...(OPENCODE_PROVIDERS.has(provider) ? { "x-opencode-session": generateSessionId() } : {}),
  };
  // Cloudflare body selectors are short names; the URL retains the full model ID.
  const customSelector = typeof customUpstreamModelId === "string" ? customUpstreamModelId.trim() : "";
  const requestBody = { ...body, model: customSelector || getModelUpstreamId(provider, model) || model };

  log?.debug?.("SYSTEMONE", `${provider.toUpperCase()} | ${model}`);

  let providerResponse;
  try {
    const timeout = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    const proxy = credentials?.providerSpecificData;
    const options = {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(custom && { redirect: "error" }),
    };
    providerResponse = proxy?.connectionProxyEnabled || proxy?.vercelRelayUrl
      ? await proxyAwareFetch(targetUrl, options, proxy) : await fetch(targetUrl, options);
  } catch (error) {
    const errMsg = formatProviderError(error, provider, model, HTTP_STATUS.BAD_GATEWAY);
    log?.debug?.("SYSTEMONE", `Fetch error: ${errMsg}`);
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, errMsg);
  }

  if (!providerResponse.ok) {
    if (provider === "inference-net") return inferenceNetError(providerResponse);
    const { statusCode, message } = await parseUpstreamError(providerResponse);
    const errMsg = formatProviderError(new Error(message), provider, model, statusCode);
    log?.debug?.("SYSTEMONE", `Provider error: ${errMsg}`);
    return createErrorResult(statusCode, errMsg);
  }

  let responseBody;
  try {
    responseBody = await providerResponse.json();
  } catch {
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, `Invalid JSON response from ${provider}`);
  }

  // Cloudflare's REST API wraps the answer as { result: {...}, success, errors, messages }.
  // Callers speak System One, so hand them the inner result like any other provider's.
  if (responseBody?.result?.answers && !responseBody.answers) {
    responseBody = responseBody.result;
  }

  if (onRequestSuccess) await onRequestSuccess();

  return {
    success: true,
    usage: getSystemoneUsage(responseBody?.usage),
    response: new Response(JSON.stringify(responseBody), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        ...(provider === "inference-net" && inferenceNetHeaders(providerResponse)),
      },
    }),
  };
}
