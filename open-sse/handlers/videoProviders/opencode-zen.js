import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { getValidUsageCost } from "../../utils/usageTracking.js";
import { parseDataUri } from "../../translator/concerns/image.js";
import { fetchPublic } from "../../../src/shared/utils/ssrfGuard.js";

// Console's Videos API accepts its own model IDs and bearer credentials on
// all three paths. It forces background + store itself for Omni interactions.
const nativeId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,1024}$/.test(id);
const videoTypes = new Set(["video/mp4", "video/webm", "video/quicktime"]);

function googleImage(url) {
  const inline = parseDataUri(url);
  if (inline) return { type: "image", mime_type: inline.mimeType, data: inline.base64 };
  const ext = url.split(/[?#]/, 1)[0].match(/\.(png|webp|heic|heif)$/i)?.[1];
  return { type: "image", mime_type: `image/${ext?.toLowerCase() || "jpeg"}`, uri: url };
}

function createBody(body, family) {
  const { image, image_url, seconds, ...data } = body;
  const source = image ?? image_url;
  const url = typeof source === "string" ? source : source?.url;
  if (source != null && (typeof url !== "string" || !/^(?:https?:\/\/|data:image\/[\w.+-]+;base64,)/i.test(url))) {
    return { error: "Expected an image URL or data URI" };
  }
  if (seconds != null && data.duration == null) data.duration = Number(seconds);
  if (data.duration != null && (!Number.isSafeInteger(data.duration) || data.duration <= 0)) {
    return { error: "Video duration must be a positive whole number of seconds" };
  }
  const prompt = typeof data.prompt === "string" && data.prompt.trim();
  if (family === "google") {
    if (data.previous_interaction_id != null) return { error: "Stored interactions are not supported" };
    if (data.input != null && (data.prompt != null || url)) return { error: "Use input or prompt/image, not both" };
    if (!prompt && (!Array.isArray(data.input) || !data.input.length)) return { error: "Omni requires a prompt or input" };
    const input = data.input ?? [...(url ? [googleImage(url)] : []), { type: "text", text: data.prompt }];
    const format = { ...data.response_format, type: "video" };
    if (data.duration != null) format.duration = `${data.duration}s`;
    if (data.resolution) format.resolution = String(data.resolution).toLowerCase();
    if (data.aspect_ratio && data.aspect_ratio !== "auto") format.aspect_ratio = data.aspect_ratio;
    return { model: data.model, input, response_format: format,
      generation_config: data.generation_config ?? (url ? { video_config: { task: "image_to_video" } } : undefined) };
  }
  if (!prompt) return { error: "OpenCode video requires a non-empty prompt" };
  if (url) {
    if (family === "xai") data.image = { url };
    else {
      if (data.frame_images != null) return { error: "Use image or frame_images, not both" };
      data.frame_images = [{ type: "image_url", image_url: { url }, frame_type: "first_frame" }];
    }
  }
  return data;
}

function terminalVideo(data, family, id) {
  if (family === "xai") {
    const url = new URL(data.video?.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid Grok video URL");
    return { video: { url: url.href, duration: data.video.duration, respect_moderation: data.video.respect_moderation } };
  }
  if (family === "openrouter") {
    // Only the output count is relevant. Never fetch an unsigned_url or
    // forward it to a client as an authenticated download target.
    if (!Array.isArray(data.unsigned_urls) || !data.unsigned_urls.length) throw new Error("Missing video outputs");
    const unsigned_urls = data.unsigned_urls.map((_, i) => `/v1/videos/${id}/content?index=${i}`);
    return { unsigned_urls, video: { url: unsigned_urls[0] }, expires_at: data.expires_at };
  }
  for (const step of data.steps || []) {
    if (step.type !== "model_output") continue;
    const item = step.content?.find((part) => part.type === "video" && typeof part.data === "string" && part.data);
    if (!item) continue;
    const mime = item.mime_type || "video/mp4";
    if (!videoTypes.has(mime)) throw new Error("Unexpected Omni video type");
    return { video: { url: `data:${mime};base64,${item.data}`, mime_type: mime } };
  }
  return { status: "failed", error: data.errors?.[0] || { message: "Omni finished without a video" } };
}

function parseJob(data, family, id) {
  const base = { id, request_id: id, progress: data.progress };
  switch (data.status) {
    case "pending": case "queued": return { ...base, status: "pending" };
    case "in_progress": case "running": case "requires_continuation": return { ...base, status: "in_progress" };
    case "failed": case "expired": case "cancelled":
      return { ...base, status: data.status, error: data.error ?? data.errors?.[0] };
    case "done": case "completed": case "incomplete": case "requires_action": case "idle": case "budget_exceeded": {
      const output = terminalVideo(data, family, id);
      // An upstream completion can precede Console's settlement; its content
      // endpoint returns 404 until then. Don't issue a zero-cost receipt.
      if (!output.error && getValidUsageCost(data.usage) === null) return { ...base, status: "in_progress" };
      return { ...base, status: "completed", ...output, usage: data.usage };
    }
    default: throw new Error("Unrecognized video job status");
  }
}

async function fetchVideo(url, init, proxy, download) {
  const response = await proxyAwareFetch(url, { ...init, noReplay: true, redirect: download ? "manual" : "error" }, proxy);
  if (!download || response.status < 300 || response.status >= 400) return response;
  await response.body?.cancel();
  // A signed CDN redirect is public. Do not carry the Console bearer, any
  // router headers, or a client-supplied target into the follow-up request.
  const target = new URL(response.headers.get("location"));
  if (target.protocol !== "https:" || target.username || target.password) throw new Error("Invalid video redirect");
  return fetchPublic(target.href, { signal: init.signal, noReplay: true });
}

export default {
  buildRequest({ config, action, requestId, job, contentType, token, credentials, idempotencyKey }) {
    if (!job || !Object.hasOwn(config.families, job.model)) return { error: "Unknown OpenCode video model" };
    if (!token) return { error: "OpenCode video requires credentials" };
    const family = config.families[job.model];
    const base = `${config.baseUrl}${config.paths[family]}`;
    const download = job.contentIndex != null;
    const headers = { Accept: download ? "video/mp4" : "application/json", Authorization: `Bearer ${token}` };
    const fetch = (url, init) => fetchVideo(url, init, credentials.providerSpecificData, download);
    if (requestId) {
      if (!nativeId(job.upstreamId) || requestId !== job.id) return { error: "Invalid video job id" };
      if (download && (family !== "openrouter" || !Number.isSafeInteger(job.contentIndex) || job.contentIndex < 0)) {
        return { error: "Invalid OpenCode video content request" };
      }
      const path = download ? `/content?index=${job.contentIndex}` : "";
      return { method: "GET", url: `${base}/${job.upstreamId}${path}`, headers, fetch };
    }
    if (action !== "generations") return { error: "OpenCode video supports generations only" };
    if (contentType && !contentType.includes("application/json")) return { error: "OpenCode video requires JSON" };
    const body = createBody(job.body, family);
    if (body.error) return { error: body.error };
    headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    return { method: "POST", url: family === "xai" ? `${base}/generations` : base, headers, body: JSON.stringify(body), fetch };
  },

  async parseResponse(response, { job, requestId }) {
    if (job.contentIndex != null) {
      const type = response.headers.get("content-type")?.split(";")[0];
      if (!videoTypes.has(type) && type !== "application/octet-stream") {
        await response.body?.cancel();
        throw new Error("Unexpected video content type");
      }
      return new Response(response.body, { headers: { "Content-Type": type, "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*" } });
    }
    const data = await response.json();
    const upstreamId = data.request_id ?? data.id;
    if (!requestId) {
      if (!nativeId(upstreamId)) throw new Error("Invalid OpenCode video job id");
      const id = await job.register(upstreamId);
      return { id, request_id: id, status: data.status === "in_progress" ? "in_progress" : "pending" };
    }
    if ((job.family === "google" || upstreamId != null) && upstreamId !== job.upstreamId) throw new Error("Mismatched video job id");
    const result = parseJob(data, job.family, requestId);
    if (result.status !== "pending" && result.status !== "in_progress") await job.settle(result);
    return result;
  },
};
