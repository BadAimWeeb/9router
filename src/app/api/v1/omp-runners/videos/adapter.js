import { Buffer } from "node:buffer";
import { DEEPRELAY_VIDEO, loadOwnedVideoJob, NANO_VIDEO } from "@/sse/handlers/zenVideoJobs.js";
import { handleVideoCreate, handleVideoGet } from "@/sse/handlers/videoGeneration.js";
import { asyncError, asyncJson, authenticateAsync } from "@/sse/services/asyncProvider.js";
import { getModelInfo } from "@/sse/services/model.js";
import { findGeneratedVideo } from "@/sse/services/hostedVideoFiles.js";
import { enforceKeyAccessResolved } from "@/sse/services/keyAccess.js";
import { supportsOmpVideoModel, toGeneration } from "./input.js";

const ROUTE = "/v1/omp-runners/videos";
const OWNED_ID = /^video_9r_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const STATES = new Map([
  ["queued", "queued"], ["pending", "queued"], ["processing", "in_progress"], ["in_progress", "in_progress"],
  ["running", "in_progress"], ["completed", "completed"], ["failed", "failed"], ["canceled", "cancelled"],
  ["cancelled", "cancelled"], ["expired", "expired"],
]);

export { supportsOmpVideoModel };

function internalRequest(request, body, index) {
  const url = new URL(request.url);
  url.search = "";
  if (index !== undefined) url.searchParams.set("index", index);
  const headers = new Headers();
  for (const name of ["authorization", "x-api-key", "x-goog-api-key", "idempotency-key"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(url, { headers, method: request.method, body, signal: request.signal });
}

const CDN_ORIGINS = new Map([["xai", "https://vidgen.x.ai"], ["pollinations", "https://media.pollinations.ai"]]);
const NANO_ORIGINS = ["https://api.nano-gpt.com", "https://nano-gpt.com"];
const INLINE_MEDIA = /^data:(video\/(?:mp4|webm|quicktime));base64,/;
const localContent = (id, index) => `${ROUTE}/${id}/content${index ? `?index=${index}` : ""}`;

function contentUrl(value, id, provider) {
  if (typeof value !== "string") return null;
  const native = `/v1/videos/${id}/content?index=`;
  if (value.startsWith(native)) {
    const index = value.slice(native.length);
    return /^(0|[1-9]\d*)$/.test(index) ? `${ROUTE}/${id}/content?index=${index}` : null;
  }
  if (value.startsWith("data:video/")) return `${ROUTE}/${id}/content`;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  const origin = CDN_ORIGINS.get(provider);
  return url.protocol === "https:" && !url.username && !url.password && (!origin || origin === url.origin) ? value : null;
}

function outputUrls(data, id, provider) {
  if (provider === "openrouter") {
    const count = Array.isArray(data.unsigned_urls) ? data.unsigned_urls.length : 0;
    return Array.from({ length: count }, (_, index) => localContent(id, index));
  }
  if (Array.isArray(data.unsigned_urls)) return data.unsigned_urls.map(url => contentUrl(url, id, provider)).filter(Boolean);
  const videos = Array.isArray(data.videos) ? data.videos : [data.video];
  return videos.flatMap((video, index) => {
    const url = video?.b64_json ? localContent(id, index) : contentUrl(video?.url, id, provider);
    return url ? [url] : [];
  });
}

async function normalizeJob(response, { requestedId, provider } = {}) {
  if (!response.ok) return response;
  const data = await response.json().catch(() => null);
  const id = data?.id ?? data?.request_id;
  const status = STATES.get(data?.status);
  if (typeof id !== "string" || !OWNED_ID.test(id) || (requestedId && id !== requestedId) || !status) {
    return asyncError(502, "Invalid video job response.");
  }
  const result = { id, status, polling_url: `${ROUTE}/${id}` };
  const error = typeof data.error === "string" ? data.error : data.error?.message;
  if (typeof error === "string") result.error = error;
  if (data.usage && typeof data.usage === "object" && !Array.isArray(data.usage)) result.usage = data.usage;
  if (status === "completed") {
    const urls = outputUrls(data, id, provider);
    if (urls.length) result.unsigned_urls = urls;
  }
  return asyncJson(result, response.status);
}

export async function submitOmpVideo(request) {
  const safeRequest = internalRequest(request);
  const auth = await authenticateAsync(safeRequest);
  if (auth instanceof Response) return auth;
  const body = await request.json().catch(() => null);
  if (typeof body?.model !== "string" || !body.model.trim()) return asyncError(400, "A video model is required.");
  const { provider, model } = await getModelInfo(body.model);
  if (!supportsOmpVideoModel(provider, model)) return asyncError(400, "The selected model does not support video generation.");
  const payload = toGeneration(body, provider, model);
  if (payload instanceof Response) return payload;
  return normalizeJob(await handleVideoCreate(internalRequest(request, JSON.stringify(payload)), "generations", { runner: true }), { provider });
}

export async function pollOmpVideo(request, id) {
  if (!OWNED_ID.test(id)) return asyncError(404, "Video job not found.");
  const safeRequest = internalRequest(request);
  const { generated, resource } = await locateJob(safeRequest, id);
  if (resource instanceof Response) return resource;
  if (generated) return normalizeJob(asyncJson(completedJob(id)), { requestedId: id, provider: generated.provider });
  return normalizeJob(await handleVideoGet(safeRequest, id, { resource }), { requestedId: id, provider: resource.provider });
}

export async function downloadOmpVideo(request, id) {
  if (!OWNED_ID.test(id)) return asyncError(404, "Video job not found.");
  const indexes = new URL(request.url).searchParams.getAll("index");
  const index = Number(indexes[0] ?? 0);
  if (indexes.length > 1 || (indexes.length && !/^(0|[1-9]\d*)$/.test(indexes[0])) || !Number.isSafeInteger(index)) {
    return asyncError(400, "Invalid video content request.");
  }
  const safeRequest = internalRequest(request, undefined, indexes[0]);
  const { generated, resource } = await locateJob(safeRequest, id);
  if (resource instanceof Response) return resource;
  if (generated) return index ? asyncError(400, "Invalid video content index.") : generated.download();
  if (resource.provider === DEEPRELAY_VIDEO || resource.provider === "openrouter" || resource.job.family === "openrouter") {
    const response = await handleVideoGet(safeRequest, id, { content: true });
    // Do not expose the upstream account identifier to the runner.
    if (response.headers.has("x-9router-connection-id")) {
      response.headers.delete("x-9router-connection-id");
      response.headers.delete("Access-Control-Expose-Headers");
    }
    return response;
  }
  const { provider } = resource;
  const cdn = CDN_ORIGINS.get(provider) || (resource.job.family === "xai" ? CDN_ORIGINS.get("xai") : null);
  if (provider !== "vertex" && index) return asyncError(400, "Invalid video content index.");
  const response = await handleVideoGet(safeRequest, id, { resource });
  if (!response.ok) return response;
  const data = await response.json().catch(() => null);
  if (data?.status !== "completed") return asyncError(404, "Video content is unavailable.");
  const video = data.videos?.[index] ?? (index === 0 ? data.video : null);
  const match = typeof video?.url === "string" && INLINE_MEDIA.exec(video.url);
  if (match) return inlineContent(match[1], video.url.slice(match[0].length));
  if (video?.b64_json) return inlineContent(video.mime_type, video.b64_json);
  if (cdn && allowedMediaUrl(video?.url, cdn)) return fetchVideoContent(request, video.url);
  if (provider === NANO_VIDEO && NANO_ORIGINS.some(origin => allowedMediaUrl(video?.url, origin, "/api/generate-video/content")) &&
      new URL(video.url).searchParams.has("sig")) return fetchVideoContent(request, video.url);
  return asyncError(404, "No downloadable video content is available for this job.");
}

function completedJob(id) {
  return { id, status: "completed", video: { url: `/v1/videos/${id}/content?index=0` } };
}

async function locateJob(request, id) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return { resource: auth };
  const generated = findGeneratedVideo(auth.key.id, id);
  if (generated) {
    const denied = await enforceKeyAccessResolved(auth.access, null, generated.provider, generated.model, { quiet: true });
    return denied ? { resource: denied } : { generated };
  }
  return { resource: await loadOwnedVideoJob(request, id, false, auth) };
}

function inlineContent(type, encoded) {
  if (!/^video\/(?:mp4|webm|quicktime)$/.test(type) || typeof encoded !== "string" ||
      !encoded.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) {
    return asyncError(502, "Invalid inline video content.");
  }
  const bytes = Buffer.from(encoded, "base64");
  return new Response(bytes, { headers: { "Content-Type": type, "Content-Length": String(bytes.length),
    "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

function allowedMediaUrl(value, origin, path) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === origin && !url.username && !url.password && (!path || url.pathname === path);
}

async function fetchVideoContent(request, url) {
  // Only fixed provider CDN origins are admitted above. Never forward credentials or redirects.
  let response;
  try { response = await fetch(url, { redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]) }); }
  catch { return asyncError(502, "Could not fetch the generated video."); }
  const type = response.headers.get("content-type")?.split(";", 1)[0];
  if (!response.ok || !response.body || (!type?.startsWith("video/") && type !== "application/octet-stream")) {
    await response.body?.cancel();
    return asyncError(response.status === 404 ? 404 : 502, "Generated video content is unavailable.");
  }
  return new Response(response.body, { headers: { "Content-Type": type, "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
