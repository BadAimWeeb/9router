/**
 * Search Dispatcher — routes /v1/search requests to dedicated search APIs
 * or chat-based LLM search wrappers, with retry-friendly error envelope.
 *
 * Dependency map:
 *   provider.searchConfig    → dedicated search API (callers + normalizers)
 *   provider.searchViaChat   → wrap chat-completions (chatSearch.js)
 */

import { buildSearchRequest } from "./callers.js";
import { makeResult, normalizeSearchResponse } from "./normalizers.js";
import { webAdapters } from "../web/index.js";
import { handleChatSearch } from "./chatSearch.js";
import { fetchPublic } from "../../../src/shared/utils/ssrfGuard.js";
import { runParallelSearch } from "./parallel.js";
import { runDeepRelaySearch } from "./deeprelay.js";

const GLOBAL_TIMEOUT_MS = 15000;
const NON_RETRIABLE = new Set([400, 401, 403, 404]);

const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

/** Normalize and validate query string. */
function sanitizeQuery(query) {
  if (CONTROL_CHAR_RE.test(query)) return { error: "Query contains invalid control characters" };
  const clean = query.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!clean) return { error: "Query is empty after normalization" };
  return { clean };
}

// Strip non-ASCII chars from header values (HTTP headers must be ByteString).
function sanitizeHeaders(headers) {
  if (!headers) return headers;
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = typeof v === "string" ? v.replace(/[^\x00-\xFF]/g, "").trim() : v;
  }
  return out;
}

/** Build a JSON Response wrapper used by the auth layer. */
function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
  });
}

/** Wrap an error result with a Response object so the auth wrapper can return it directly. */
function errorResult(status, error, retryAfter) {
  const response = jsonResponse({ error: { message: error, code: status } }, status);
  if (retryAfter) response.headers.set("Retry-After", retryAfter);
  return {
    success: false,
    status,
    error,
    response,
  };
}

/** Wrap a success payload. */
function successResult(data) {
  return { success: true, data, response: jsonResponse(data, 200) };
}

/** Origin of the deployment-configured endpoint, which may legitimately be internal. */
function configuredOrigin(providerConfig) {
  try {
    return [new URL(providerConfig.baseUrl).origin];
  } catch {
    return [];
  }
}

/**
 * Run a single dedicated search provider attempt.
 * @returns {Promise<{success:boolean, status?:number, error?:string, data?:object}>}
 */
async function tryDedicatedProvider({ provider, providerConfig, body, credentials, log, globalStartTime, signal, proxyOptions }) {
  const startTime = Date.now();
  const token = credentials?.apiKey || credentials?.accessToken || undefined;

  if (providerConfig.authType !== "none" && !token) {
    return { success: false, status: 401, error: `No credentials for provider: ${provider.id}` };
  }

  // Keep Jina's paginated POST for plain web queries and its native GET for news and filters.
  const jinaGet = provider.id === "jina-reader" && (providerConfig.method === "GET" || body.search_type === "news"
    || body.country != null || body.language != null || body.domain_filter != null);
  const search = jinaGet ? null : webAdapters.get(provider.id)?.search;
  const parallel = provider.id === "parallel" || provider.id === "parallel-api";
  if ((search || parallel) && body.max_results != null && (!Number.isSafeInteger(body.max_results) || body.max_results < 1)) {
    return { success: false, status: 400, error: "max_results must be a positive integer" };
  }

  const params = {
    query: body.query,
    searchType: body.search_type || (providerConfig.searchTypes?.[0] || "web"),
    mode: body.mode,
    verticalId: body.vertical_id,
    verticalArgs: body.arguments,
    requestedMaxResults: body.max_results,
    maxResults: Math.min(body.max_results || providerConfig.defaultMaxResults || 5, providerConfig.maxMaxResults || 100),
    token,
    country: body.country,
    language: body.language,
    timeRange: body.time_range,
    offset: body.offset,
    domainFilter: body.domain_filter,
    contentOptions: body.content_options,
    providerOptions: body.provider_options,
    providerSpecificData: credentials?.providerSpecificData
  };

  let url, init;
  try {
    if (search) {
      if (!providerConfig.searchTypes.includes(params.searchType)) throw new Error("Unsupported search_type");
      if (params.offset != null && (!Number.isSafeInteger(params.offset) || params.offset < 0)) throw new Error("Invalid search offset");
      if ((params.offset ?? 0) + params.maxResults > providerConfig.maxMaxResults) {
        throw new Error(`offset + max_results cannot exceed ${providerConfig.maxMaxResults}`);
      }
      for (const field of ["country", "language", "time_range", "domain_filter", "content_options"]) {
        if (body[field] != null && !providerConfig.params.includes(field)) throw new Error(`Unsupported search parameter: ${field}`);
      }
    } else {
      if (jinaGet && body.offset != null && body.offset !== 0) throw new Error("Jina news and filtered searches do not support offset");
      const config = jinaGet ? { ...providerConfig, baseUrl: providerConfig.baseUrl.replace(/\/$/, "") } : providerConfig;
      ({ url, init } = buildSearchRequest({ id: provider.id, ...config }, params));
    }
  } catch (err) {
    return { success: false, status: 400, error: err?.message || `Invalid request for ${provider.id}` };
  }

  // Timeout = min(provider timeout, remaining global)
  const remaining = GLOBAL_TIMEOUT_MS - (Date.now() - globalStartTime);
  const timeout = Math.min(providerConfig.timeoutMs || 10000, Math.max(remaining, 1000));
  let timer;

  log?.info?.("SEARCH", `${provider.id} | "${params.query.slice(0, 80)}" | type=${params.searchType}`);

  try {
    let data, normalized;
    if (search) {
      const offset = params.offset ?? 0;
      const result = await search({ ...params, offset, providerConfig, timeoutMs: timeout, signal, proxyOptions,
        apiKey: providerConfig.authType === "none" ? undefined : token });
      if (!result.success) return result;
      const now = new Date().toISOString();
      normalized = {
        creditsUsed: result.data.creditsUsed,
        results: result.data.results.map((item, idx) => makeResult(provider.id, item, idx + offset, now)),
        totalResults: result.data.totalResults ?? null,
      };
    } else if (parallel) {
      return await runParallelSearch({ url, init }, { timeoutMs: timeout, signal, proxyOptions }, provider.id, params, startTime);
    } else {
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), timeout);
      // Configured endpoints may be internal. Overrides and redirects must be public.
      const resp = await fetchPublic(url, { ...init, headers: sanitizeHeaders(init.headers), signal: controller.signal }, {
        trustedOrigins: configuredOrigin(providerConfig),
        maxRedirects: providerConfig.maxRedirects,
      });
      clearTimeout(timer);
      if (!resp.ok) {
        const errText = await resp.text().catch(() => "");
        const detail = (token ? errText.replaceAll(token, "[redacted]") : errText).slice(0, 200);
        log?.error?.("SEARCH", `${provider.id} ${resp.status}: ${detail}`);
        return { success: false, status: resp.status, error: `${provider.id} returned ${resp.status}: ${detail}` };
      }
      data = await resp.json();
    }
    normalized ??= normalizeSearchResponse(provider.id, data, params.query, params.searchType);
    // TinyFish has fixed 10-result pages.
    const pageOffset = provider.id === "tinyfish" && Number.isInteger(params.offset) && params.offset > 0 ? params.offset % 10 : 0;
    const results = normalized.results.slice(pageOffset, pageOffset + params.maxResults);
    const duration = Date.now() - startTime;
    const usage = {
      queries_used: 1,
      search_cost_usd: providerConfig.costPerQuery ?? null,
    };
    if (Number.isFinite(normalized.creditsUsed)) usage.provider_credits_used = normalized.creditsUsed;
    if (Number.isFinite(providerConfig.creditsPerResult)) {
      usage.provider_credits_used = results.length * providerConfig.creditsPerResult;
    }

    return {
      success: true,
      data: {
        provider: provider.id,
        query: params.query,
        results,
        answer: null,
        usage,
        ...(normalized.pagination ? { pagination: normalized.pagination } : {}),
        metrics: { response_time_ms: duration, upstream_latency_ms: duration, total_results_available: normalized.totalResults },
        errors: []
      }
    };
  } catch (err) {
    if (search) return { success: false, status: 502, error: `Invalid ${provider.id} search response` };
    clearTimeout(timer);
    const isTimeout = err.name === "AbortError";
    const status = isTimeout ? 504 : 502;
    const detail = token ? err.message.replaceAll(token, "[redacted]") : err.message;
    const error = `${provider.id} ${isTimeout ? "timeout" : "error"}: ${detail}`;
    log?.error?.("SEARCH", error);
    return { success: false, status, error };
  }
}

/**
 * Core search handler. Dispatches to dedicated API or chat-based LLM.
 * Same calling convention as handleEmbeddingsCore: returns `{success, response, status?, error?}`.
 *
 * @param {object}   options
 * @param {object}   options.body            Sanitized body from auth wrapper
 * @param {object}   options.provider        Provider entry from AI_PROVIDERS
 * @param {object}   [options.providerConfig] Provider's searchConfig (if dedicated)
 * @param {object|null} options.credentials  Provider credentials
 * @param {object}   [options.log]           Logger
 * @param {AbortSignal} [options.signal]
 * @param {object} [options.proxyOptions]
 */
export async function handleSearchCore({ body, provider, providerConfig, credentials, log, signal, proxyOptions, resolveSearchModel }) {
  const globalStartTime = Date.now();

  // 1. Sanitize query
  const vertical = body.search_type === "vertical";
  if ((vertical || body.search_type === "verticals" || body.search_type === "images") && !providerConfig?.searchTypes?.includes(body.search_type)) {
    return errorResult(400, `Provider ${provider.id} does not support this search_type`);
  }
  const { clean, error: sanitizeError } = vertical ? { clean: "" } : sanitizeQuery(body.query || "");
  if (sanitizeError) return errorResult(400, sanitizeError);
  const normalizedBody = { ...body, query: clean };

  if (provider.id === "deeprelay" && provider.searchViaChat) {
    const result = await runDeepRelaySearch({ body: normalizedBody, config: provider.searchViaChat, credentials, signal, proxyOptions, resolveSearchModel });
    if (result.success) return { ...successResult(result.data), tokens: result.tokens };
    return { ...errorResult(result.status, result.error, result.retryAfter), retryable: result.retryable };
  }

  // 2. Route: dedicated search API takes priority over chat-based
  let result;
  if (providerConfig) {
    result = await tryDedicatedProvider({
      provider,
      providerConfig,
      body: normalizedBody,
      credentials,
      log,
      signal,
      proxyOptions,
      globalStartTime
    });
  } else if (provider.searchViaChat) {
    result = await handleChatSearch({
      provider: provider.id,
      query: clean,
      maxResults: normalizedBody.max_results,
      model: provider.searchViaChat.defaultModel,
      credentials,
      log
    });
  } else {
    return errorResult(400, `Provider ${provider.id} does not support web search`);
  }

  if (result.success) return successResult(result.data);

  // 3. Failover within global timeout for retriable errors
  if (
    !NON_RETRIABLE.has(result.status || 0) &&
    Date.now() - globalStartTime < GLOBAL_TIMEOUT_MS &&
    provider.searchViaChat &&
    providerConfig
  ) {
    log?.warn?.("SEARCH", `${provider.id} dedicated failed (${result.status}), falling back to chat-based search`);
    const fallback = await handleChatSearch({
      provider: provider.id,
      query: clean,
      maxResults: normalizedBody.max_results,
      model: provider.searchViaChat.defaultModel,
      credentials,
      log
    });
    if (fallback.success) return successResult(fallback.data);
  }

  return errorResult(result.status || 502, result.error || "Search failed", result.retryAfter);
}
