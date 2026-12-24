import { randomUUID } from "node:crypto";
import { asyncError, asyncJson, saveAsyncResource } from "../services/asyncProvider.js";
import { storeGeneratedVideo } from "../services/hostedVideoFiles.js";
import { getVideoConfig, sanitizeSecrets } from "open-sse/handlers/videoCore.js";

const STATES = new Map([
  ["queued", "queued"], ["pending", "queued"], ["processing", "in_progress"], ["in_progress", "in_progress"],
  ["running", "in_progress"], ["completed", "completed"], ["done", "completed"], ["succeeded", "completed"],
  ["failed", "failed"], ["canceled", "cancelled"], ["cancelled", "cancelled"], ["expired", "expired"],
]);

function videoJob(data, credentials, defaultStatus) {
  if (!data || typeof data !== "object") return null;
  const status = STATES.get(data.status ?? defaultStatus);
  if (!status) return null;
  const error = typeof data.error === "string" ? data.error : data.error?.message;
  return { status, ...(data.video && { video: data.video }), ...(Array.isArray(data.videos) && { videos: data.videos }),
    ...(Array.isArray(data.unsigned_urls) && { unsigned_urls: data.unsigned_urls }),
    ...(data.usage && typeof data.usage === "object" && { usage: data.usage }),
    ...(typeof error === "string" && { error: sanitizeSecrets(error, credentials) }) };
}

export async function registerRunnerVideo(response, owner, provider, model, credentials, signal) {
  const data = await response.json().catch(() => null);
  const result = videoJob(data, credentials, "pending");
  if (!result) return asyncError(502, "Invalid video job response.");
  if (getVideoConfig(provider)?.executorDriven) {
    if (result.status !== "completed") return asyncError(502, "Invalid video generation result.");
    const id = await storeGeneratedVideo(owner.key.id, provider, model, result.video?.url, signal);
    return id instanceof Response ? id : asyncJson({ id, status: "completed", video: { url: `/v1/videos/${id}/content?index=0` }, usage: result.usage }, response.status);
  }
  const nativeId = data.request_id ?? data.id;
  // A Pollinations cache hit returns a validated media URL but no job ID.
  const completed = provider === "pollinations" && nativeId == null && result.status === "completed" && result.video?.url;
  if (!completed && (typeof nativeId !== "string" || nativeId.length > 1024 || !/^[\w.-]+$/.test(nativeId) || /^[.]+$/.test(nativeId))) {
    return asyncError(502, "Invalid upstream video job ID.");
  }
  try {
    const metadata = { model, runner: true, ...(completed && { completed: { status: "completed", video: { url: completed } } }) };
    const row = await saveAsyncResource(owner, "video", { ...credentials, provider, id: credentials.connectionId }, nativeId ?? randomUUID(), metadata);
    if (row.metadata.model !== model || !row.metadata.runner) return asyncError(502, "Mismatched video job.");
    return asyncJson({ ...result, id: row.id }, response.status);
  } catch {
    return asyncError(502, "Unable to record the accepted video job. Do not automatically resubmit.");
  }
}

export async function normalizeRunnerVideoPoll(response, row, credentials) {
  const data = await response.json().catch(() => null);
  const nativeId = data?.request_id ?? data?.id;
  if (nativeId != null && nativeId !== row.upstreamId) return asyncError(502, "Mismatched upstream video job ID.");
  const result = videoJob(data, credentials);
  return result ? asyncJson({ ...result, id: row.id }, response.status) : asyncError(502, "Invalid video job response.");
}
