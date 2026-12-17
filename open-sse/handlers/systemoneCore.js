import { CUSTOM_SYSTEMONE_PREFIX, systemoneApiRoot } from "../config/customSystemone.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { createErrorResult, parseUpstreamError, formatProviderError } from "../utils/error.js";
import { HTTP_STATUS, FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { PROVIDER_MEDIA } from "../providers/index.js";
import { getModelMeta, getModelUpstreamId } from "../config/providerModels.js";
import { generateSessionId } from "../executors/opencode-zen.js";
import { parallelDecisions, validateParallelQuestions } from "./parallelDecisions.js";
import { inferenceNetError, inferenceNetHeaders } from "./inferenceNet.js";
import { resolveNanoGptMediaModels } from "../services/nanogptModels.js";
import { validateNanoGptKey } from "../services/usage/nanogpt.js";

const OPENCODE_PROVIDERS = new Set(["opencode", "opencode-zen"]);
const NANO_GPT_PROVIDERS = new Set(["nanogpt", "nanogpt-payg"]);
const NANO_GPT_DECISION_TYPES = new Set(["choice", "score", "noul"]);
const NANO_GPT_ACCOUNT_FIELDS = [
  "remainingBalance", "remaining_balance", "paymentSource", "payment_source",
  "balance", "usd_balance", "usd_spendable_balance", "nano_balance",
];

function validateNanoGptDecisionPayload(body, model) {
  if (typeof model !== "string" || !model.trim()) return "Missing decision model ID";
  if (body.stream) return "NanoGPT decisions do not stream";
  const state = body.state;
  if (!(typeof state === "string" || isPlainObject(state) || Array.isArray(state))) {
    return "state must be a string, object or array";
  }
  if (!isPlainObject(body.questions) || !Object.keys(body.questions).length) return "Provide at least one question";
  for (const question of Object.values(body.questions)) {
    if (!isPlainObject(question) || !NANO_GPT_DECISION_TYPES.has(question.type)) {
      return "NanoGPT questions require type choice, score or noul";
    }
    if (question.instructions !== undefined && typeof question.instructions !== "string") {
      return "Question instructions must be a string";
    }
  }
  if (body.session_id !== undefined && typeof body.session_id !== "string") return "session_id must be a string";
  if (body.user !== undefined && typeof body.user !== "string") return "user must be a string";
  return null;
}

function nanoGptDecisionRate(listed) {
  if (listed?.currency !== "USD") return null;
  if (listed.unit !== undefined && listed.unit !== "per_million_tokens") return null;
  return Number.isFinite(listed.prompt) && listed.prompt >= 0 ? listed.prompt : null;
}

function validCost(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function nanoGptDecisionUsage(rawUsage, listed) {
  const usage = getSystemoneUsage(rawUsage);
  if (!usage) return null;
  if (validCost(usage.cost)) {
    return { ...usage, cost: usage.cost, cost_source: usage.cost_source === "estimate" ? "estimate" : "upstream" };
  }
  if (validCost(usage.estimated_cost)) {
    return { ...usage, cost: usage.estimated_cost, cost_source: "estimate", estimated: true };
  }
  const rate = nanoGptDecisionRate(listed);
  const input = usage.input_tokens ?? usage.prompt_tokens;
  if (rate !== null && Number.isSafeInteger(input) && input >= 0) {
    return { ...usage, cost: input * rate / 1_000_000, cost_source: "estimate", estimated: true };
  }
  return usage;
}

function stripNanoGptAccountFields(body) {
  if (!isPlainObject(body)) return body;
  const clean = { ...body };
  for (const field of NANO_GPT_ACCOUNT_FIELDS) delete clean[field];
  return clean;
}

async function executeNanoGptDecision({ provider, model, body, credentials, log, signal, onRequestSuccess }) {
  const paid = provider === "nanogpt-payg";
  const apiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";
  if (!apiKey) return createErrorResult(HTTP_STATUS.UNAUTHORIZED, "NanoGPT API key required.");
  const proxy = credentials?.providerSpecificData || null;

  let entry;
  try {
    const { models } = await resolveNanoGptMediaModels(provider, "systemone", { proxyOptions: proxy });
    entry = models.find((item) => item.id === model);
  } catch {
    return createErrorResult(HTTP_STATUS.SERVICE_UNAVAILABLE, "Could not verify NanoGPT decision model availability. No decision request was sent.");
  }
  if (!entry) {
    const catalog = paid ? "Pay-As-You-Go" : "Pro subscription";
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, `Model is not in the NanoGPT ${catalog} decision catalog.`);
  }
  try {
    await validateNanoGptKey(provider, apiKey, proxy, { model, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    return createErrorResult(
      error.status || HTTP_STATUS.SERVICE_UNAVAILABLE,
      error.status ? error.message : "Could not verify NanoGPT billing or model availability. No decision request was sent."
    );
  }

  // Native System One fields only: never forward client provider selection,
  // billing overrides, headers, or trace/provider extensions.
  const request = { model, state: body.state, questions: body.questions, include_usage: true };
  if (body.session_id !== undefined) request.session_id = body.session_id;
  if (body.user !== undefined) request.user = body.user;
  // The general decisions route can otherwise draw on the subscription first.
  if (paid) request.billing_mode = "paygo";

  log?.debug?.("SYSTEMONE", `${provider.toUpperCase()} | ${model}`);
  let response;
  try {
    const timeout = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
    response = await proxyAwareFetch(PROVIDER_MEDIA[provider].systemoneConfig.baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(request),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }, proxy);
  } catch (error) {
    if (signal?.aborted) throw error;
    const errMsg = formatProviderError(error, provider, model, HTTP_STATUS.BAD_GATEWAY);
    log?.debug?.("SYSTEMONE", `Fetch error: ${errMsg}`);
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, errMsg);
  }
  if (!response.ok) {
    const { statusCode, message } = await parseUpstreamError(response);
    const errMsg = formatProviderError(new Error(message), provider, model, statusCode);
    log?.debug?.("SYSTEMONE", `Provider error: ${errMsg}`);
    return createErrorResult(statusCode, errMsg);
  }
  let responseBody;
  try {
    responseBody = await response.json();
  } catch {
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, `Invalid JSON response from ${provider}`);
  }
  if (onRequestSuccess) await onRequestSuccess();
  return {
    success: true,
    usage: nanoGptDecisionUsage(responseBody?.usage, entry.listedPricing),
    response: new Response(JSON.stringify(stripNanoGptAccountFields(responseBody)), {
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    }),
  };
}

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
    if (meta?.kind !== "systemone" || meta.id !== model) return "Use parallel/decisions-fast for Parallel Decisions";
    return validateParallelQuestions(body);
  }
  if (NANO_GPT_PROVIDERS.has(provider)) return validateNanoGptDecisionPayload(body, model);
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
  if (NANO_GPT_PROVIDERS.has(provider)) {
    const payloadError = validateSystemonePayload(body, provider, model);
    if (payloadError) return createErrorResult(HTTP_STATUS.BAD_REQUEST, payloadError);
    return executeNanoGptDecision({ provider, model, body, credentials, log, signal, onRequestSuccess });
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
