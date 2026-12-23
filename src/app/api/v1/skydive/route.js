import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { getProviderConnectionById } from "@/lib/db/repos/connectionsRepo.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { buildKeyAccessContext, enforceKeyAccessResolved } from "@/sse/services/keyAccess.js";
import { checkAndRefreshToken } from "@/sse/services/tokenRefresh.js";
import { hasQuotaRules } from "@/shared/utils/keyLimits.js";
import { codexHttpFetch } from "open-sse/handlers/codexStt.js";
import { readBounded } from "open-sse/handlers/codexSttAudio.js";
import { errorResponse, parseRateLimitResetMs } from "open-sse/utils/error.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPSTREAM = "https://chatgpt.com/realtime/sd";
const MAX_SIGNAL_BYTES = 128 * 1024;
const MAX_SDP_BYTES = 64 * 1024;
const MAX_IN_FLIGHT = 4;
const MIN_INTERVAL_MS = 3000;
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const proxyEnv = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"];
const acceptsSdp = value => typeof value === "string" && /^v=0\r?\n/.test(value) && Buffer.byteLength(value) <= MAX_SDP_BYTES;
const object = value => value && typeof value === "object" && !Array.isArray(value);
const upstreamAccountId = ({ workspaceId, chatgptAccountId, accountId } = {}) => workspaceId || chatgptAccountId || accountId;
const hasProxy = proxy => proxy.source === "error" || proxy.strictProxy || proxy.connectionProxyEnabled ||
  proxy.connectionProxyUrl || proxy.vercelRelayUrl || proxy.proxyPoolId;

let config;
let assignments;
const busy = new Set();
const nextStart = new Map();

function configuredAccounts(raw) {
  if (raw === config) return assignments;
  config = raw;
  nextStart.clear();
  try {
    const data = JSON.parse(raw);
    if (!object(data)) throw new Error();
    const entries = Object.entries(data);
    if (!entries.length || !entries.every(([key, account]) => idPattern.test(key) && typeof account === "string" && idPattern.test(account))) throw new Error();
    assignments = new Map(entries);
  } catch { assignments = null; }
  return assignments;
}

function error(status, message, retryAfter) {
  return errorResponse(status, message, { "Cache-Control": "no-store", "x-should-retry": "false",
    ...(retryAfter && { "Retry-After": retryAfter }) });
}

export async function POST(request) {
  const raw = process.env.NINEROUTER_SKYDIVE_ACCOUNTS;
  if (!raw) return error(404, "Skydive signaling is disabled.");
  // Do not accept credentials from URLs, cookies, or forwarded headers.
  const authorization = request.headers.get("authorization");
  const clientKey = authorization?.startsWith("Bearer ") ? authorization.slice(7) : request.headers.get("x-api-key");
  if (!clientKey) return error(401, "A 9Router API key is required.");
  const key = await getApiKeyByKey(clientKey);
  if (!key?.isActive) return error(401, "Invalid 9Router API key.");
  if (key.limit || hasQuotaRules(key)) return error(403, "Skydive signaling cannot meter usage. Use an explicitly assigned key without 9Router usage budgets.");
  const denied = await enforceKeyAccessResolved(await buildKeyAccessContext(key), "cx/skydive", "codex", "skydive");
  if (denied) {
    denied.headers.set("Cache-Control", "no-store");
    return denied;
  }

  const accounts = configuredAccounts(raw);
  if (!accounts) return error(503, "Skydive account assignments are misconfigured.");
  const connectionId = accounts.get(key.id);
  if (!connectionId) return error(403, "This API key has no Skydive account assignment.");
  if (proxyEnv.some(name => process.env[name]?.trim()) || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    return error(503, "Skydive requires a direct upstream connection with TLS verification.");
  }
  if (busy.size >= MAX_IN_FLIGHT || busy.has(connectionId)) return error(429, "Skydive signaling is busy.", "3");
  const remaining = (nextStart.get(connectionId) ?? 0) - Date.now();
  if (remaining > 0) return error(429, "Wait before starting another Skydive session.", String(Math.ceil(remaining / 1000)));
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return error(415, "Skydive signaling requires application/json.");
  }
  if (Number(request.headers.get("content-length")) > MAX_SIGNAL_BYTES) return error(413, "Skydive offer exceeds the size limit.");

  busy.add(connectionId);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20000)]);
  try {
    let bytes;
    try {
      bytes = await readBounded(request.body, MAX_SIGNAL_BYTES, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    } catch (cause) {
      if (cause.status === 413) return error(413, "Skydive offer exceeds the size limit.");
      return error(cause.status === 400 ? 400 : 408, "Could not read the Skydive offer.");
    }
    let offer;
    try { offer = JSON.parse(bytes.toString("utf8")); } catch { return error(400, "Invalid Skydive offer JSON."); }
    if (offer?.session?.type !== "skydive" || !object(offer.session.computer) || offer.transport?.type !== "webrtc" ||
        !acceptsSdp(offer.transport.sdp) || !Number.isInteger(offer.transport.dcid) || offer.transport.dcid < 0 || offer.transport.dcid > 65534) {
      return error(400, "A Skydive WebRTC offer with a valid SDP and data-channel ID is required.");
    }

    const connection = await getProviderConnectionById(connectionId);
    if (!connection?.isActive || connection.provider !== "codex" || connection.authType !== "oauth") {
      return error(503, "The assigned Codex OAuth account is unavailable.");
    }
    const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData);
    if (hasProxy(proxy)) {
      return error(503, "The assigned Codex account requires a proxy, which Skydive signaling does not support.");
    }
    const creds = await checkAndRefreshToken("codex", connection);
    const accountId = upstreamAccountId(creds.providerSpecificData);
    if (typeof creds.accessToken !== "string" || !/^[\x21-\x7e]+$/.test(creds.accessToken) ||
        typeof accountId !== "string" || !/^[\x21-\x7e]{1,256}$/.test(accountId)) {
      return error(503, "The assigned Codex account has no usable credentials.");
    }
    signal.throwIfAborted();
    const current = await getProviderConnectionById(connectionId);
    if (!current?.isActive || current.provider !== "codex" || current.authType !== "oauth" || current.accessToken !== creds.accessToken ||
        upstreamAccountId(current.providerSpecificData) !== accountId ||
        hasProxy(await resolveConnectionProxyConfig(current.providerSpecificData))) {
      return error(503, "The assigned Codex account changed during signaling setup.");
    }
    signal.throwIfAborted();
    const body = JSON.stringify({ session: offer.session, transport: offer.transport });
    nextStart.set(connectionId, Date.now() + MIN_INTERVAL_MS);
    // Fixed HTTPS origin, no redirects, no client-identification spoofing, and no cross-account retries.
    const upstream = await codexHttpFetch(UPSTREAM, { body, signal, headers: {
      Authorization: `Bearer ${creds.accessToken}`, "ChatGPT-Account-Id": accountId,
      "User-Agent": "9Router", "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)),
    } });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      const status = upstream.status;
      const now = Date.now();
      if (status === 429) {
        const reset = parseRateLimitResetMs(upstream.headers, now);
        nextStart.set(connectionId, Math.max(now + MIN_INTERVAL_MS, reset ?? 0));
      }
      return error([400, 401, 403, 429].includes(status) ? status : 502,
        status === 403 ? "OpenAI denied Skydive access for the assigned account." : "OpenAI did not accept the Skydive offer.",
        status === 429 ? String(Math.max(1, Math.ceil((nextStart.get(connectionId) - now) / 1000))) : undefined);
    }
    const answer = await readBounded(upstream.body, MAX_SIGNAL_BYTES, signal, 502);
    const parsed = JSON.parse(answer.toString("utf8"));
    if (!acceptsSdp(parsed?.transport?.sdp)) return error(502, "OpenAI returned an invalid Skydive answer.");
    return new Response(answer, { status: upstream.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return signal.aborted ? error(504, "Skydive signaling timed out.") : error(502, "Skydive signaling failed.");
  } finally { busy.delete(connectionId); }
}
