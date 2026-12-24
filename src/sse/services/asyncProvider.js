import { hasQuotaBalances } from "@/lib/db/repos/quotaSetsRepo.js";
import { createHash } from "node:crypto";
import { getApiKeyByKey, getProviderConnectionById } from "@/lib/db/index.js";
import { insertAsyncResource, readAsyncResource, readAsyncResources, removeAsyncResource } from "@/lib/db/repos/asyncResourcesRepo.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { isOpenAICompatibleProvider } from "@/shared/constants/providers";
import { hasQuotaRules, isKeyExpired } from "@/shared/utils/keyLimits.js";
import { errorResponse } from "open-sse/utils/error.js";
import { resolveOpenAICompatibleApiType } from "open-sse/services/provider.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { getProviderCredentials } from "./auth.js";
import { buildKeyAccessContext, enforceKeyAccessResolved, enforceModelBudget, extractClientApiKey } from "./keyAccess.js";

const ROOTS = new Map([
  ["deeprelay", "https://api.deeprelay.ai/v1"],
  ["openai", "https://api.openai.com/v1"],
  ["openrouter", "https://openrouter.ai/api/v1"],
  ["sail", "https://api.sailresearch.com/v1"],
  ["inference-net", "https://batch.inference.net/v1"],
  ["nanogpt-payg", "https://api.nano-gpt.com/api/v1"],
]);
const CORS = { "Access-Control-Allow-Origin": "*" };

export function asyncError(status, message) {
  return errorResponse(status, message, { "Cache-Control": "no-store", "x-should-retry": "false", "Access-Control-Expose-Headers": "x-should-retry" });
}

export function asyncJson(data, status = 200) {
  return Response.json(data, { status, headers: { ...CORS, "Cache-Control": "no-store" } });
}

export function asyncOptions(methods) {
  return new Response(null, { status: 204, headers: {
    ...CORS,
    "Access-Control-Allow-Methods": Array.isArray(methods) ? methods.join(", ") : methods,
    "Access-Control-Allow-Headers": "Authorization, *",
  } });
}

export async function authenticateAsync(request) {
  const key = await getApiKeyByKey(extractClientApiKey(request));
  if (!key?.isActive || isKeyExpired(key)) return asyncError(401, "An active 9Router API key is required.");
  // Reading or canceling an existing job never depends on today's budget.
  return { key, access: await buildKeyAccessContext({ ...key, limit: null, quotaSetIds: [], personalQuotaSet: null }) };
}

export async function authorizeAsyncSubmission(auth, provider, model = null) {
  if (!ROOTS.has(provider) && !isOpenAICompatibleProvider(provider)) return asyncError(400, "This asynchronous operation requires a supported API-key provider.");
  return authorizeAsyncModel(auth, provider, model);
}

export async function authorizeAsyncModel(auth, provider, model) {
  if (!auth.key.allowAsyncWithQuota) {
    // Batch model discovery checks many targets with the same auth context.
    if (hasQuotaRules(auth.key)) auth.setCapped ??= await hasQuotaBalances(auth.key);
    if (auth.key.limit || auth.setCapped) return asyncError(403, "API keys with a spending or token limit cannot submit asynchronous jobs.");
  }
  if (model === null) return null;
  const denied = await enforceKeyAccessResolved(auth.access, null, provider, model, { quiet: true });
  if (denied) return denied;
  // Opt-in permits overdrawing weighted budgets, not bypassing hard caps.
  if (auth.key.allowAsyncWithQuota && (auth.key.limit?.mode === "hard" || hasQuotaRules(auth.key))) {
    return enforceModelBudget(auth.key, provider, model, { capsOnly: true });
  }
  return null;
}

export async function selectAsyncConnection(auth, provider, model = null) {
  const denied = await authorizeAsyncSubmission(auth, provider, model);
  if (denied) return denied;
  const selected = await getProviderCredentials(provider, null, model, { authType: "apikey", quiet: true });
  if (selected?.allRateLimited) return asyncError(429, `No ${provider} account is currently available.`);
  if (!selected?.apiKey) return asyncError(503, `No active ${provider} API-key connection is configured.`);
  return { ...selected, id: selected.connectionId, provider };
}

export function projectHeaders({ provider, providerSpecificData }) {
  if (provider !== "openai") return {};
  const { organization, project } = providerSpecificData || {};
  return {
    ...(organization && { "OpenAI-Organization": organization }),
    ...(project && { "OpenAI-Project": project }),
  };
}

export function compatibleResponsesRoot(connection) {
  if (!isOpenAICompatibleProvider(connection.provider) || resolveOpenAICompatibleApiType(connection.provider, connection) !== "responses") return null;
  const baseUrl = connection.providerSpecificData?.baseUrl;
  if (typeof baseUrl !== "string" || !URL.canParse(baseUrl)) return null;
  const url = new URL(baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  return url.href.replace(/\/+$/, "");
}

function credentialDigest(connection) {
  const scope = [connection.apiKey, projectHeaders(connection)];
  // Console access tokens rotate. Pin the workspace and user, not an expiring token.
  if (connection.provider === "opencode-zen" && connection.authType === "oauth") {
    const { accountId, orgId } = connection.providerSpecificData || {};
    scope.push("oauth", accountId, orgId);
  }
  if (connection.provider === "vertex") {
    const { projectId, location } = connection.providerSpecificData || {};
    scope.push("vertex", connection.authType, connection.projectId, projectId, location,
      connection.authType === "oauth" ? connection.refreshToken || connection.accessToken : null);
  }
  if (isOpenAICompatibleProvider(connection.provider)) scope.push(compatibleResponsesRoot(connection));
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

export async function asyncResourceConnection(resource) {
  const connection = await getProviderConnectionById(resource.connectionId);
  const videoOAuth = resource.kind === "video" && ["opencode-zen", "vertex"].includes(resource.provider) && connection?.authType === "oauth";
  const usable = videoOAuth ? connection.accessToken || connection.refreshToken : connection?.authType === "apikey" && connection.apiKey;
  if (!connection?.isActive || connection.provider !== resource.provider || !usable || credentialDigest(connection) !== resource.credentialDigest) {
    return asyncError(409, "The upstream connection for this resource is no longer available with its original credentials.");
  }
  return connection;
}

export async function loadAsyncResource(auth, kind, id) {
  return await readAsyncResource(auth.key.id, kind, id) || asyncError(404, "Resource not found.");
}

export function saveAsyncResource(auth, kind, connection, upstreamId, metadata = {}) {
  return insertAsyncResource({ keyId: auth.key.id, kind, provider: connection.provider, connectionId: connection.id,
    credentialDigest: credentialDigest(connection), upstreamId, metadata });
}

export function listAsyncResources(auth, kind) {
  return readAsyncResources(auth.key.id, kind);
}

export function deleteAsyncResource(auth, kind, id) {
  return removeAsyncResource(auth.key.id, kind, id);
}

export async function requestAsyncUpstream(request, connection, path, { method = "GET", body, headers } = {}) {
  if (typeof path !== "string" || !path.startsWith("/")) return asyncError(400, "Unsupported asynchronous endpoint.");
  const fixedRoot = ROOTS.get(connection.provider);
  const root = fixedRoot ?? compatibleResponsesRoot(connection);
  if (!root || !URL.canParse(root + path)) return asyncError(400, "Unsupported asynchronous endpoint.");
  const url = new URL(root + path);
  const scope = fixedRoot ? root + "/" : root + "/responses";
  const target = fixedRoot ? url.href : url.origin + url.pathname;
  if (fixedRoot ? !target.startsWith(scope) : target !== scope && !target.startsWith(scope + "/")) {
    return asyncError(400, "Unsupported asynchronous endpoint.");
  }
  try {
    const upstreamHeaders = new Headers({ Authorization: `Bearer ${connection.apiKey}`, ...projectHeaders(connection) });
    const suppliedHeaders = new Headers(headers);
    for (const name of ["accept", "content-type"]) {
      const value = suppliedHeaders.get(name);
      if (value) upstreamHeaders.set(name, value);
    }
    if (body != null && !(body instanceof FormData) && typeof body !== "string" && !(body instanceof Uint8Array) && !(body instanceof ReadableStream)) {
      body = JSON.stringify(body);
      upstreamHeaders.set("Content-Type", "application/json");
    }
    const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData);
    const response = await proxyAwareFetch(url.href, {
      method, headers: upstreamHeaders, body, signal: request.signal, redirect: "error", noReplay: true,
      ...(body instanceof ReadableStream && { duplex: "half" }),
    }, proxy);
    if (response.ok) return response;
    const status = response.status;
    await response.body?.cancel();
    return asyncError(status >= 400 && status <= 599 ? status : 502, `The upstream provider rejected the asynchronous request (${status}).`);
  } catch {
    return asyncError(502, "The upstream asynchronous request could not be completed.");
  }
}
