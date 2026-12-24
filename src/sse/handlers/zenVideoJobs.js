import { asyncError, asyncResourceConnection, authenticateAsync, authorizeAsyncModel, loadAsyncResource, saveAsyncResource } from "../services/asyncProvider.js";
import { enforceKeyAccessResolved } from "../services/keyAccess.js";
import { hasAsyncUsageReceipt } from "@/lib/db/repos/asyncResourcesRepo.js";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { canonicalizeUsage } from "open-sse/utils/usageTracking.js";
import { videoConfig } from "open-sse/providers/zenVideo.js";
import { normalizeRunnerVideoPoll } from "./runnerVideoJobs.js";

export const ZEN = "opencode-zen";
export const NANO_VIDEO = "nanogpt-payg";
export const DEEPRELAY_VIDEO = "deeprelay";

export async function authorizeZenVideo(request, action, model) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  if (action !== "generations" || !Object.hasOwn(videoConfig.families, model)) {
    return asyncError(400, "Use a supported OpenCode video model on /v1/videos/generations.");
  }
  return await authorizeAsyncModel(auth, ZEN, model) || auth;
}

export function newZenVideoJob(auth, credentials, body) {
  const { model } = body;
  return {
    model, body,
    async register(upstreamId) {
      const connection = { ...credentials, provider: ZEN, id: credentials.connectionId };
      const row = await saveAsyncResource(auth, "video", connection, upstreamId, { model });
      if (row.metadata.model !== model) throw new Error("Mismatched OpenCode video model");
      return row.id;
    },
  };
}

export function newNanoVideoJob(auth, credentials, body) {
  const { model } = body;
  return {
    body, model,
    async register(upstreamId, usage) {
      const connection = { ...credentials, provider: NANO_VIDEO, id: credentials.connectionId };
      const row = await saveAsyncResource(auth, "video", connection, upstreamId, { model, usage });
      return row.id;
    },
  };
}

export function newDeepRelayVideoJob(auth, credentials, body) {
  const { model } = body;
  return {
    body, model,
    async register(upstreamId) {
      const connection = { ...credentials, provider: DEEPRELAY_VIDEO, id: credentials.connectionId };
      const row = await saveAsyncResource(auth, "video", connection, upstreamId, { model });
      return row.id;
    },
  };
}

function billedTokens(usage) {
  // Omni excludes thoughts from total_output_tokens. The Console-level
  // usage.opencode.tokens block is always zero for video jobs.
  if (usage?.total_output_tokens != null) {
    return canonicalizeUsage({
      input_tokens: usage.total_input_tokens,
      output_tokens: usage.total_output_tokens + (usage.total_thought_tokens ?? 0),
      reasoning_tokens: usage.total_thought_tokens,
      cached_tokens: usage.total_cached_tokens,
      cost: usage.cost,
    });
  }
  return canonicalizeUsage(usage) || {};
}

export async function loadOwnedVideoJob(request, id, content, auth = null) {
  auth ??= await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const row = await loadAsyncResource(auth, "video", id);
  if (row instanceof Response) return row;
  const { model } = row.metadata;
  const { provider } = row;
  const isDeepRelay = provider === DEEPRELAY_VIDEO;
  const family = provider === ZEN ? videoConfig.families[model] : undefined;
  const runner = row.metadata.runner === true;
  if (!runner && !isDeepRelay && provider !== NANO_VIDEO && !family) return asyncError(404, "Video job not found.");
  const denied = await enforceKeyAccessResolved(auth.access, null, provider, model, { quiet: true });
  if (denied) return denied;
  const pin = request.headers.get("x-connection-id");
  if (pin && pin !== row.connectionId) return asyncError(409, "Video job belongs to another connection.");
  let contentIndex;
  if (content) {
    const indexes = new URL(request.url).searchParams.getAll("index");
    const index = indexes[0] ?? "0";
    if ((runner ? provider !== "openrouter" : isDeepRelay ? index !== "0" : family !== "openrouter") || indexes.length > 1 || !/^(0|[1-9]\d*)$/.test(index) || !Number.isSafeInteger(Number(index))) {
      return asyncError(400, "Invalid video content request.");
    }
    // A direct download must not bypass the poll that settles the owner's bill.
    if (!runner && !await hasAsyncUsageReceipt(id)) return asyncError(404, "Poll the video job until it completes before downloading.");
    contentIndex = Number(index);
  }
  const connection = await asyncResourceConnection(row);
  if (connection instanceof Response) return connection;
  const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData);
  const credentials = { ...connection, connectionId: row.connectionId, providerSpecificData: { ...connection.providerSpecificData, ...proxy } };
  const job = {
    id, model, family, upstreamId: row.upstreamId, contentIndex,
    ...(runner && { runner, completed: row.metadata.completed && { ...row.metadata.completed, id },
      normalizePoll: response => normalizeRunnerVideoPoll(response, row, credentials) }),
    async settle(result) {
      const success = result.status === "completed";
      await saveRequestUsage({
        apiKey: auth.key.key, provider, model, connectionId: row.connectionId, endpoint: "/v1/videos/generations",
        tokens: success ? billedTokens(result.usage ?? row.metadata.usage) : {}, status: success ? "success" : "error",
        requestId: `async:${id}`, asyncReceipt: success ? id : `${id}:failed`,
      });
    },
  };
  return { provider, credentials, job };
}
