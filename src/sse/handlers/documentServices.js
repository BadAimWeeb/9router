import { randomUUID } from "node:crypto";
import { PROVIDER_MEDIA } from "open-sse/providers/index.js";
import { getModelMeta } from "open-sse/config/providerModels.js";
import { buildRerankRequest, normalizeRerankResponse } from "open-sse/handlers/rerankCore.js";
import { buildParseRequest, normalizeParseResponse, openWebUIExtraction, readParseBody } from "open-sse/handlers/parseCore.js";
import { errorResponse, parseUpstreamError, unavailableResponse } from "open-sse/utils/error.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { extractUsageCost } from "open-sse/utils/usageTracking.js";
import { getSettings } from "@/lib/localDb";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { clearAccountError, extractApiKey, getProviderCredentials, isValidApiKey, markAccountUnavailable } from "../services/auth.js";
import { enforceKeyAccessResolved, getKeyAccessContext } from "../services/keyAccess.js";
import { getModelInfo } from "../services/model.js";
import * as log from "../utils/logger.js";

const ADAPTERS = {
  rerank: { build: buildRerankRequest, normalize: normalizeRerankResponse },
  parse: { build: buildParseRequest, normalize: normalizeParseResponse, readBody: readParseBody },
};
const ACCOUNT_FAILURE = new Set([401, 402, 403, 429, 498]);
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };

export function documentServiceOptions(method = "POST") {
  return new Response(null, { headers: { ...CORS_HEADERS,
    "Access-Control-Allow-Methods": `${method}, OPTIONS`, "Access-Control-Allow-Headers": "*" } });
}

function usageTokens(usage, kind) {
  if (!usage) return {};
  const prompt = usage.prompt_tokens ?? usage.input_tokens ?? (kind === "rerank" ? usage.total_tokens : undefined);
  const completion = usage.completion_tokens ?? usage.output_tokens;
  return { ...extractUsageCost(usage),
    ...(Number.isSafeInteger(prompt) && prompt >= 0 && { prompt_tokens: prompt }),
    ...(Number.isSafeInteger(completion) && completion >= 0 && { completion_tokens: completion }),
    ...(Number.isFinite(usage.search_units) && { search_units: usage.search_units }),
    ...(Number.isSafeInteger(usage.pages) && { pages: usage.pages }) };
}

async function runUpstream(prepared, selection, credentials, normalize, signal) {
  const { provider, config } = selection;
  const timeout = AbortSignal.timeout(config.timeoutMs ?? 60000);
  try {
    const response = await proxyAwareFetch(prepared.url, {
      method: "POST",
      headers: { ...config.headers, Accept: "application/json", Authorization: `Bearer ${credentials.apiKey || credentials.accessToken}`,
        ...(!prepared.form && { "Content-Type": "application/json" }) },
      body: prepared.form || prepared.json,
      signal: AbortSignal.any([signal, timeout]), redirect: "error", noReplay: true,
    }, credentials.providerSpecificData);
    if (!response.ok) {
      const failure = await parseUpstreamError(response);
      return { ...failure, retryAfter: response.headers.get("retry-after") };
    }
    const data = normalize(await response.json(), selection, prepared);
    return data ? { data } : { statusCode: 502, message: `Invalid ${provider} response` };
  } catch {
    if (signal.aborted) return { statusCode: 499, message: "Request cancelled" };
    if (timeout.aborted) return { statusCode: 504, message: `${provider} request timed out` };
    return { statusCode: 502, message: `Could not read the ${provider} response` };
  }
}

export function documentServiceHandler(kind, { externalExtraction = false } = {}) {
  const adapter = ADAPTERS[kind];
  return async function handleDocumentRequest(request) {
    const apiKey = extractApiKey(request);
    if ((await getSettings()).requireApiKey && (!apiKey || !await isValidApiKey(apiKey))) {
      return errorResponse(401, apiKey ? "Invalid API key" : "Missing API key");
    }
    const context = await getKeyAccessContext(request);
    if (context?.denied) return context.denied;

    let body;
    if (adapter.readBody) {
      const result = await adapter.readBody(request, { externalExtraction });
      if (result.error) return errorResponse(result.status || 400, result.error);
      body = result.body;
    } else {
      try { body = await request.json(); }
      catch { return errorResponse(400, "Invalid JSON body"); }
    }
    const requested = typeof body?.model === "string" ? body.model.trim() : "";
    if (!requested) return errorResponse(400, "model is required (use provider/model)");
    const { provider, model, upstreamProvider } = await getModelInfo(requested);
    const denied = await enforceKeyAccessResolved(context, requested, provider, model);
    if (denied) return denied;
    const config = provider && PROVIDER_MEDIA[provider]?.[`${kind}Config`];
    const meta = config && model && getModelMeta(provider, model);
    // Catalog-backed providers may add models without a gateway release.
    const dynamic = kind === "rerank" ? provider === "cohere" || provider === "openrouter" : provider === "cohere" && /^parse-[\w.-]+$/.test(model);
    if (!config || !model || (meta ? (meta.kind || meta.type) !== kind : !dynamic)) {
      return errorResponse(400, `Model does not support ${kind}: ${requested}`);
    }
    const fullModel = `${provider}/${model}`;
    const endpoint = new URL(request.url).pathname;
    log.request(request.method, `${endpoint} | ${fullModel}`);
    const selection = { provider, model, upstreamModel: meta?.upstreamModelId, upstreamProvider, fullModel, config };
    const prepared = await adapter.build(body, selection);
    if (prepared.error) return errorResponse(prepared.status || 400, prepared.error);
    if (!prepared.form) {
      prepared.json = JSON.stringify(prepared.payload);
      delete prepared.payload;
    }

    const excluded = new Set();
    let lastResponse;
    while (!request.signal.aborted) {
      const credentials = await getProviderCredentials(provider, excluded, model);
      if (request.signal.aborted) break;
      if (!credentials || credentials.allRateLimited) {
        if (lastResponse) return lastResponse;
        if (credentials?.allRateLimited) {
          return unavailableResponse(Number(credentials.lastErrorCode) || 503, `${fullModel} is unavailable`, credentials.retryAfter, credentials.retryAfterHuman);
        }
        return errorResponse(400, `No credentials for provider: ${provider}`);
      }
      const startedAt = Date.now();
      const { data, statusCode, message, resetsAtMs, retryAfter } = await runUpstream(prepared, selection, credentials, adapter.normalize, request.signal);
      await saveRequestUsage({ requestId: randomUUID(), provider, model, apiKey, connectionId: credentials.connectionId, endpoint,
        timestamp: new Date(startedAt).toISOString(), latencyMs: Date.now() - startedAt,
        tokens: usageTokens(data?.usage, kind), status: data ? "success" : String(statusCode) });
      if (data) {
        await clearAccountError(credentials.connectionId, credentials, model);
        if (externalExtraction) {
          const documents = openWebUIExtraction(data, body.file);
          if (!documents.length) return errorResponse(422, "The parser returned no indexable text");
          return Response.json(documents, { headers: CORS_HEADERS });
        }
        if (kind === "rerank" && body.return_documents === false) {
          for (const result of data.results) delete result.document;
        }
        return Response.json(data, { headers: CORS_HEADERS });
      }
      lastResponse = errorResponse(statusCode, message, retryAfter ? { "Retry-After": retryAfter } : null);
      // Retry explicit account rejections, not ambiguous timeouts or server errors that may already have billed.
      if (request.signal.aborted || !ACCOUNT_FAILURE.has(statusCode)) return lastResponse;
      const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, statusCode === 498 ? 401 : statusCode, `Upstream HTTP ${statusCode}`, provider, model, resetsAtMs);
      if (!shouldFallback) return lastResponse;
      excluded.add(credentials.connectionId);
    }
    return errorResponse(499, "Request cancelled");
  };
}
