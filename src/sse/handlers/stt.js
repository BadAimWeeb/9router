import {
  extractApiKey, isValidApiKey,
  getProviderCredentials, markAccountUnavailable, clearAccountError,
} from "../services/auth.js";
import { getSettings, getCustomModels } from "@/lib/localDb";
import { getModelInfo } from "../services/model.js";
import { getKeyAccessContext, enforceKeyAccessResolved } from "../services/keyAccess.js";
import { handleSttCore, pollNanoGptTranscription } from "open-sse/handlers/sttCore.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import * as log from "../utils/logger.js";
import { checkAndRefreshToken } from "../services/tokenRefresh.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { runSpeechInference } from "./speechUsage.js";
import { asyncError, asyncJson, authenticateAsync, asyncResourceConnection, loadAsyncResource, saveAsyncResource } from "../services/asyncProvider.js";

const NANO_STT = "nanogpt-payg";

// Providers requiring credentials for STT
const CREDENTIALED_PROVIDERS = new Set(
  Object.entries(AI_PROVIDERS)
    .filter(([, p]) => p.serviceKinds?.includes("stt") && !p.noAuth && p.sttConfig?.authType !== "none")
    .map(([id]) => id)
);

// Custom-model transport marker: models registered through
// /api/models/custom may pin a specialized STT transport (e.g.
// "gemini-live"). The engine dispatches on the marker itself, so the app
// layer only resolves it — same getModelInfo-style provider+model pairing,
// restricted to type "stt" records.
async function resolveCustomModelTransport(provider, model) {
  try {
    const customModels = await getCustomModels();
    const hit = customModels.find((c) => c && c.type === "stt"
      && c.providerAlias === provider && c.id === model
      && typeof c.transport === "string" && c.transport.trim());
    return hit ? hit.transport.trim() : null;
  } catch {
    return null; // DB unreadable → built-in registry marker still applies
  }
}

export async function handleStt(request) {
  let formData;
  try {
    formData = await request.formData();
  } catch {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid multipart form data");
  }

  const modelStr = formData.get("model");
  log.request("POST", `/v1/audio/transcriptions | ${modelStr}`);

  const settings = await getSettings();
  const apiKey = extractApiKey(request);
  const usageContext = { apiKey, endpoint: new URL(request.url).pathname };
  if (settings.requireApiKey) {
    if (!apiKey) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    const valid = await isValidApiKey(apiKey);
    if (!valid) return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
  }

  if (typeof modelStr !== "string" || !modelStr) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  if (!formData.get("file")) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing required field: file");

  const modelInfo = await getModelInfo(modelStr);
  if (!modelInfo.provider) return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");

  const { provider, model } = modelInfo;
  if (provider === "codex" && model !== "transcribe") return errorResponse(400, "Use model cx/transcribe for Codex STT");

  // Per-key access control: checked before any credential lookup.
  const keyAccessDenied = await enforceKeyAccessResolved(await getKeyAccessContext(request), modelStr, provider, model);
  if (keyAccessDenied) return keyAccessDenied;
  const owner = provider === NANO_STT ? await authenticateAsync(request) : null;
  if (owner instanceof Response) return owner;

  log.info("ROUTING", `Provider: ${provider}, Model: ${model}`);

  const isZen = provider === "opencode-zen";
  const modelTransport = isZen ? null : await resolveCustomModelTransport(provider, model);

  // noAuth providers
  if (!CREDENTIALED_PROVIDERS.has(provider)) {
    const result = await runSpeechInference(handleSttCore, { provider, model, formData, sttConfig: AI_PROVIDERS[provider]?.sttConfig, transport: modelTransport, signal: request.signal }, usageContext);
    if (result.success) return result.response;
    return errorResponse(result.status || HTTP_STATUS.BAD_GATEWAY, result.error || "STT failed");
  }

  // Credentialed — fallback loop
  const excludeConnectionIds = new Set();
  const isXai = provider === "xai";
  let lastError = null;
  let lastStatus = null;

  while (true) {
    let credentials = isXai
      ? await getProviderCredentials(provider, excludeConnectionIds, model, { authType: "apikey" })
      : await getProviderCredentials(provider, excludeConnectionIds, model);

    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const msg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || Number(credentials.lastErrorCode) || HTTP_STATUS.SERVICE_UNAVAILABLE;
        return unavailableResponse(status, `[${provider}/${model}] ${msg}`, credentials.retryAfter, credentials.retryAfterHuman);
      }
      if (excludeConnectionIds.size === 0) return errorResponse(HTTP_STATUS.BAD_REQUEST, `No credentials for provider: ${provider}`);
      return errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable");
    }

    log.info("AUTH", `\x1b[32mUsing ${provider} account: ${credentials.connectionName}\x1b[0m`);

    let result;
    try {
      const isCodex = provider === "codex";
      const canRefresh = isCodex || (isZen && credentials.refreshToken);
      if (canRefresh) credentials = await checkAndRefreshToken(provider, credentials);
      const proxyOptions = (isCodex || isXai || isZen || provider === "openrouter" || provider === "nanogpt-payg")
        ? await resolveConnectionProxyConfig(credentials._connection?.providerSpecificData || credentials.providerSpecificData)
        : undefined;
      const args = { provider, model, formData, credentials, sttConfig: AI_PROVIDERS[provider]?.sttConfig, transport: modelTransport, signal: request.signal, proxyOptions };
      if (owner) args.registerPending = async (upstreamId, metadata) => {
        const connection = { ...credentials, id: credentials.connectionId, provider };
        return (await saveAsyncResource(owner, "transcription", connection, upstreamId, metadata)).id;
      };
      result = await runSpeechInference(handleSttCore, args, usageContext);
      if (canRefresh && result.status === 401 && credentials.refreshToken && !request.signal.aborted) {
        const previous = credentials.accessToken;
        credentials = await checkAndRefreshToken(provider, credentials, { force: true });
        if (credentials.accessToken !== previous) result = await runSpeechInference(handleSttCore, { ...args, credentials }, usageContext);
      }
      if (result.success) {
        if (isCodex || isZen) await clearAccountError(credentials.connectionId, credentials, model);
        return result.response;
      }
    } catch {
      return errorResponse(HTTP_STATUS.BAD_GATEWAY, "STT credential or transport failure");
    }

    // A failed upload response or poll can follow a charged NanoGPT job. Do not
    // submit the audio again on another account.
    if (provider === "nanogpt-payg") return result.response;

    if (request.signal.aborted) return errorResponse(504, "Transcription cancelled");
    // Bad audio / unsupported parameters are client errors, not broken accounts.
    if ((provider === "codex" || provider === "openrouter") && [400, 413, 504].includes(result.status)) {
      return result.response || errorResponse(result.status, result.error);
    }

    if ((isXai || isZen) && [400, 413, 415, 422, 504].includes(result.status)) {
      return result.response || errorResponse(result.status, result.error);
    }

    const { shouldFallback } = await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model);
    if (shouldFallback) {
      excludeConnectionIds.add(credentials.connectionId);
      lastError = result.error;
      lastStatus = result.status;
      continue;
    }
    return result.response || errorResponse(result.status, result.error);
  }
}

export async function handleSttStatus(request, id) {
  const owner = await authenticateAsync(request);
  if (owner instanceof Response) return owner;
  const row = await loadAsyncResource(owner, "transcription", id);
  if (row instanceof Response) return row;
  if (row.provider !== NANO_STT) return asyncError(404, "Transcription not found.");
  const { model, language, listedPricing } = row.metadata;
  const denied = await enforceKeyAccessResolved(owner.access, null, row.provider, model, { quiet: true });
  if (denied) return denied;
  const connection = await asyncResourceConnection(row);
  if (connection instanceof Response) return connection;
  const proxyOptions = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  const result = await runSpeechInference(async args => {
    const poll = await pollNanoGptTranscription(args);
    if (poll.response.status !== 202) return poll;
    return { success: true, usagePending: true, response: asyncJson({ status: "pending", run_id: id, request_id: id }, 202) };
  }, {
    provider: row.provider, model, language, entry: { listedPricing }, runId: row.upstreamId,
    sttConfig: AI_PROVIDERS[row.provider].sttConfig, proxyOptions,
    credentials: { ...connection, connectionId: row.connectionId }, signal: request.signal,
  }, { apiKey: owner.key.key, endpoint: "/v1/audio/transcriptions", asyncReceipt: id });
  return result.response;
}
