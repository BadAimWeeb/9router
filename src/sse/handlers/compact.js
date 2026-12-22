import { getSettings } from "@/lib/localDb";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { isOpenAICompatibleProvider } from "@/shared/constants/providers";
import { PROVIDERS } from "open-sse/config/providers.js";
import { PROVIDER_ID_TO_ALIAS, getModelSupportedFormats, getModelUpstreamId } from "open-sse/config/providerModels.js";
import { getExecutor } from "open-sse/executors/index.js";
import { extractUsageFromResponse } from "open-sse/handlers/chatCore/requestDetail.js";
import { hasAstraPersistence } from "open-sse/services/astraPersistence.js";
import { resolveTransport } from "open-sse/services/provider.js";
import { compactionTransport } from "open-sse/services/responsesCompaction.js";
import { compactionError } from "../services/compactionPolicy.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { usesVideoRead } from "open-sse/translator/schema/videoRead.js";
import { convertResponsesStreamToJson } from "open-sse/transformer/streamToJsonConverter.js";
import { errorResponse } from "open-sse/utils/error.js";
import { hasOneMCatalogVariant, stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { asyncResourceConnection, compatibleResponsesRoot, loadAsyncResource, projectHeaders } from "../services/asyncProvider.js";
import { getProviderCredentials } from "../services/auth.js";
import { buildKeyAccessContext, enforceKeyAccessResolved, extractClientApiKey } from "../services/keyAccess.js";
import { getModelInfo } from "../services/model.js";
import { checkAndRefreshToken } from "../services/tokenRefresh.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";

const fields = new Set([
  "model", "input", "instructions", "previous_response_id", "image", "tools", "reasoning", "service_tier",
  "prompt_cache_key", "prompt_cache_options", "prompt_cache_retention", "safety_identifier",
]);
const codexFields = new Set(["parallel_tool_calls", "text", "client_metadata"]);

function invalidInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Expected a JSON object.";
  if (typeof body.model !== "string" || !body.model.trim()) return "Specify a model for compaction.";
  if (body.stream != null && body.stream !== false) return "Standalone compaction returns JSON. Use /v1/responses for streaming.";
  if (body.background || body.store || hasAstraPersistence(body)) return "Compaction does not create stored or background responses.";
  if (body.previous_response_id != null && (typeof body.previous_response_id !== "string" || !body.previous_response_id.startsWith("resp_9r_"))) {
    return "Use an owned 9Router previous_response_id or send the full inline input.";
  }
  const { input } = body;
  if (input == null && !body.previous_response_id) return "Provide input or an owned previous_response_id.";
  if (input != null && !(typeof input === "string" && input.trim()) && !(Array.isArray(input) && input.length)) return "Expected nonempty Responses input.";
  if (body.instructions != null && typeof body.instructions !== "string") return "Expected string instructions.";
  if (body.tools != null && (!Array.isArray(body.tools) || body.tools.some(tool => !tool || typeof tool !== "object" ||
      tool.type === "file_search" || tool.type === "code_interpreter" || tool.type === "mcp"))) return "Use inline tool definitions for compaction.";
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object" || Array.isArray(item) || item.type === "item_reference" || item.file_id ||
          (item.id && !item.type && !item.role) || (Array.isArray(item.content) && item.content.some(part => !part || part.file_id)) ||
          (Array.isArray(item.output) && item.output.some(part => part?.file_id))) return "Use inline input, not stored file or item references.";
    }
  }
  if (body.conversation || body.prompt || (body.prompt_cache_options != null &&
      Object.keys(body.prompt_cache_options).some(field => !["mode", "ttl"].includes(field)))) return "Stored provider references are not supported.";
  return null;
}

// Compaction is a distinct JSON operation, never a Chat Completions translation.
// Resolve the URL and headers together, without mutating the shared executor.
async function compactUpstream(request, provider, model, body, credentials, settings, pinned) {
  const executor = getExecutor(provider);
  const format = FORMATS.OPENAI_RESPONSES;
  const transport = compactionTransport(provider, credentials) || resolveTransport(provider, format, credentials);
  const data = credentials.providerSpecificData || {};
  const root = isOpenAICompatibleProvider(provider) ? compatibleResponsesRoot({ provider, providerSpecificData: data }) : null;
  const endpoint = root ? `${root}/responses` : transport || PROVIDERS[provider]?.format === format
    ? executor.buildUrl(model, false, 0, { ...credentials, runtimeTransport: transport }) : null;
  if (!endpoint?.endsWith("/responses")) return errorResponse(400, "This provider has no native Responses compaction endpoint.");
  const url = `${endpoint}/compact`;
  const proxy = pinned ? await resolveConnectionProxyConfig(data) : {
    connectionProxyEnabled: data.connectionProxyEnabled, connectionProxyUrl: data.connectionProxyUrl,
    connectionNoProxy: data.connectionNoProxy, vercelRelayUrl: data.vercelRelayUrl,
    proxyPoolId: data.connectionProxyPoolId, strictProxy: data.strictProxy,
  };
  let wire = {};
  for (const field of Object.keys(body)) {
    if (provider === "xai" && field !== "input") continue;
    if (fields.has(field) || (provider === "codex" && codexFields.has(field))) wire[field] = body[field];
  }
  wire.model = stripThinkingSuffix(getModelUpstreamId(PROVIDER_ID_TO_ALIAS[provider] || provider, model, body));
  if (provider === "codex") await executor.prepareCompact(wire);
  if (provider === "azure") wire = executor.transformRequest(model, wire, false, { ...credentials, runtimeTransport: transport });
  const rawHeaders = Object.fromEntries(request.headers);
  const send = creds => {
    const headers = executor.buildHeaders({ ...creds, rawHeaders, runtimeTransport: transport }, false, url, wire.model, wire);
    Object.assign(headers, projectHeaders({ provider, providerSpecificData: data }), settings.providerOverrides?.[provider]?.headers, { Accept: "application/json" });
    return proxyAwareFetch(url, { method: "POST", body: JSON.stringify(wire), headers,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]), redirect: "error", noReplay: true }, proxy);
  };
  let upstream = await send(credentials);
  if (provider !== "codex") return upstream;
  if (upstream.status === 401 && credentials.refreshToken) {
    const refreshed = await checkAndRefreshToken(provider, credentials, { force: true });
    if (refreshed.accessToken && refreshed.accessToken !== credentials.accessToken) {
      await upstream.body?.cancel();
      credentials = refreshed;
      upstream = await send(credentials);
    }
  }
  // Codex v2 uses a request-only trigger and the normal Responses stream.
  // Never replay a rejected payload, rate limit or ambiguous network failure.
  if (![404, 405, 501].includes(upstream.status)) return upstream;
  await upstream.body?.cancel();
  wire.input.push({ type: "compaction_trigger" });
  const result = await executor.execute({ model: wire.model, body: wire, stream: true, clientRequestedStreaming: false,
    sourceFormat: format, credentials: { ...credentials, rawHeaders }, signal: request.signal, proxyOptions: proxy,
    providerOverrides: settings.providerOverrides?.[provider] });
  if (!result.response.ok) return result.response;
  const compacted = await convertResponsesStreamToJson(result.response.body);
  if (compacted.status !== "completed" || !compacted.output.some(item => item?.type === "compaction" && item.encrypted_content)) {
    return errorResponse(502, "Codex did not return a completed compaction checkpoint.");
  }
  return Response.json({ id: compacted.id, object: "response.compaction", created_at: compacted.created_at,
    output: compacted.output, usage: compacted.usage });
}

export async function handleCompact(request) {
  let body;
  try { body = await request.json(); } catch { return errorResponse(400, "Invalid JSON body."); }
  const invalid = invalidInput(body);
  if (invalid) return errorResponse(400, invalid);
  const settings = await getSettings();
  const apiKey = extractClientApiKey(request);
  const key = apiKey && await getApiKeyByKey(apiKey);
  if ((settings.requireApiKey || apiKey || body.previous_response_id) && !key?.isActive) return errorResponse(401, "An active 9Router API key is required.");
  const { model: requested, contextMarker } = stripModelContextMarker(body.model.trim());
  const { provider, model } = await getModelInfo(contextMarker && hasOneMCatalogVariant(requested) ? `${requested}-1m` : requested);
  if (!provider || !model) return errorResponse(400, "Choose a single provider/model for compaction, not a combo.");
  const denied = key && await enforceKeyAccessResolved(await buildKeyAccessContext(key), requested, provider, model);
  if (denied) return denied;
  if (provider === "codex" && usesVideoRead(body)) return errorResponse(400, "Standalone Codex compaction does not support client video history.");
  const formats = getModelSupportedFormats(PROVIDER_ID_TO_ALIAS[provider] || provider, model);
  if (formats && !formats.includes(FORMATS.OPENAI_RESPONSES)) {
    return errorResponse(400, "Choose a provider and model with native Responses compaction support.");
  }
  let credentials;
  const previousId = body.previous_response_id;
  const pinned = !!previousId;
  if (pinned) {
    const row = await loadAsyncResource({ key }, "response", body.previous_response_id);
    if (row instanceof Response) return row;
    if (row.provider !== provider) return errorResponse(400, "The previous response belongs to another provider.");
    credentials = await asyncResourceConnection(row);
    if (credentials instanceof Response) return credentials;
    body.previous_response_id = row.upstreamId;
  } else {
    credentials = await getProviderCredentials(provider, null, model);
    if (!credentials) return errorResponse(404, `No active credentials for ${provider}.`);
    if (credentials.allRateLimited) return errorResponse(429, `No ${provider} account is currently available.`);
    if (credentials.authType === "oauth" || credentials.refreshToken) credentials = await checkAndRefreshToken(provider, credentials);
  }
  const unsupported = compactionError(body, provider, model, credentials, settings, true);
  if (unsupported) return errorResponse(400, unsupported);
  let result;
  try {
    const upstream = await compactUpstream(request, provider, model, body, credentials, settings, pinned);
    if (!upstream.ok) {
      await upstream.body?.cancel();
      return errorResponse(upstream.status, `${provider} rejected context compaction (HTTP ${upstream.status}).`, upstreamResponseHeaders(upstream.headers));
    }
    result = await upstream.json();
  } catch (err) {
    if (request.signal.aborted) throw err;
    return errorResponse(502, "The provider did not return a valid compaction response.");
  }
  if (!Array.isArray(result?.output) || !result.output.some(item => item?.type === "compaction" && typeof item.encrypted_content === "string" && item.encrypted_content) ||
      result.error || (result.object && result.object !== "response.compaction")) {
    return errorResponse(502, "The provider did not return compacted output.");
  }
  if (pinned && result.previous_response_id != null) result.previous_response_id = previousId;
  const tokens = extractUsageFromResponse(result) || {};
  await saveRequestUsage({ requestId: crypto.randomUUID(), provider, model, apiKey, tokens,
    connectionId: credentials.connectionId || credentials.id, endpoint: new URL(request.url).pathname });
  return Response.json(result, { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
}
