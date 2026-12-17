// NanoGPT Pay-As-You-Go async video jobs.
//
// POST /api/generate-video (unversioned) -> 202 { runId, id, status, cost, ... }
// GET  /api/video/status?requestId=...  -> data.status uppercase or top-level lowercase.
// Only Pay-As-You-Go is registered: Pro's subscription base has no video routes.
import { resolveNanoGptMediaModels } from "../../services/nanogptModels.js";
import { validateNanoGptKey } from "../../services/usage/nanogpt.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

const PROVIDER = "nanogpt-payg";
const JOB_ID = /^[A-Za-z0-9._:-]{1,256}$/;

// Ordinary generation fields only. NanoGPT also accepts provider selection
// and billing overrides that must never come from a client.
const FIELDS = [
  "prompt", "negative_prompt", "script", "storyConfig", "duration", "seconds",
  "aspect_ratio", "resolution", "size", "mode", "seed", "generateAudio",
  "enhancePrompt", "pro_mode", "imageUrl", "imageDataUrl", "image",
  "referenceImages", "referenceVideos", "audioUrl", "audioDataUrl",
  "videoUrl", "videoDataUrl", "video", "swapImage", "targetVideo",
];

const PENDING = new Set(["IN_QUEUE", "QUEUED", "PENDING", "WAITING", "STARTING"]);
const RUNNING = new Set(["IN_PROGRESS", "PROCESSING", "GENERATING", "DELIVERING", "RUNNING", "UNKNOWN"]);
const COMPLETE = new Set(["COMPLETED", "SUCCEEDED", "SUCCESS", "DONE"]);
const FAILED = new Set(["FAILED", "ERROR", "ERRORED"]);
const CANCELED = new Set(["CANCELED", "CANCELLED"]);

const planError = (error, status = 400) => ({ error, status });

function parseJsonBody(rawBody, contentType) {
  if (contentType && !contentType.includes("application/json")) {
    return { error: "NanoGPT video requires an application/json body" };
  }
  try {
    const text = typeof rawBody === "string" ? rawBody : Buffer.from(rawBody || "").toString("utf8");
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("not an object");
    return { body };
  } catch {
    return { error: "Invalid JSON body" };
  }
}

// `cost` is denominated in the payment source (e.g. XNO, USD). Persist a
// charge only when NanoGPT reports it in USD, never a wallet-denominated value.
function costUsage(data) {
  const cost = data?.cost;
  if (!Number.isFinite(cost) || cost < 0) return null;
  const usd = [data.paymentSource, data.currency, data.costCurrency, data.cost_currency]
    .some((value) => typeof value === "string" && value.trim().toUpperCase() === "USD");
  return usd ? { prompt_tokens: 0, completion_tokens: 0, cost, cost_source: "upstream" } : null;
}

function parseCreation(data) {
  if (!data || typeof data !== "object") throw new Error("Invalid NanoGPT video response");
  const id = typeof data.runId === "string" && data.runId ? data.runId : data.id;
  if (typeof id !== "string" || !JOB_ID.test(id)) throw new Error("Invalid NanoGPT video job id");
  const result = { id, request_id: id, status: "pending" };
  if (typeof data.model === "string" && data.model) result.model = data.model;
  const usage = costUsage(data);
  if (usage) result.usage = usage;
  return result;
}

function parseStatus(data, requestId) {
  if (!data || typeof data !== "object") throw new Error("Invalid NanoGPT video status response");
  const nested = data.data && typeof data.data === "object" ? data.data : {};
  const raw = typeof nested.status === "string" ? nested.status : data.status;
  const state = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  const base = { id: requestId, request_id: requestId };
  const progress = Number.isFinite(nested.progress) ? nested.progress : Number.isFinite(data.progress) ? data.progress : undefined;
  if (progress !== undefined) base.progress = progress;

  if (PENDING.has(state)) return { ...base, status: "pending" };
  if (RUNNING.has(state)) return { ...base, status: "in_progress" };
  if (FAILED.has(state)) {
    const error = nested.error ?? data.error ?? nested.userFriendlyError ?? data.message;
    return { ...base, status: "failed", ...(error !== undefined ? { error } : {}) };
  }
  if (CANCELED.has(state)) {
    const error = nested.error ?? data.error;
    return { ...base, status: "cancelled", ...(error !== undefined ? { error } : {}) };
  }
  if (COMPLETE.has(state)) {
    const url = nested.output?.video?.url ?? data.videoUrl ?? nested.videoUrl;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      throw new Error("NanoGPT completed video has no valid URL");
    }
    const video = { url };
    return { ...base, status: "completed", video, videos: [video] };
  }
  throw new Error("Unrecognized NanoGPT video job status");
}

function publicBody(body) {
  if (!body || typeof body !== "object") return body;
  const out = {};
  for (const field of ["id", "request_id", "status", "model", "progress", "video", "videos", "error"]) {
    if (body[field] !== undefined) out[field] = body[field];
  }
  return out;
}

export default {
  async buildRequest({ config, action, requestId, job, rawBody, contentType, credentials, signal }) {
    const apiKey = credentials?.apiKey?.trim();
    if (!apiKey) return planError("NanoGPT video requires an API key", 401);
    const headers = {
      Accept: "application/json",
      ...(config.headers || {}),
      Authorization: `Bearer ${apiKey}`,
    };
    const proxyOptions = credentials.providerSpecificData;
    const fetch = (url, init) => proxyAwareFetch(url, { ...init, redirect: "error", noReplay: true }, proxyOptions);

    if (requestId) {
      const upstreamId = job?.upstreamId ?? requestId;
      if (!JOB_ID.test(upstreamId)) return planError("Invalid NanoGPT video job id");
      const url = new URL(config.statusUrl);
      url.searchParams.set("requestId", upstreamId);
      return { method: "GET", url: url.href, headers, fetch };
    }

    if (action !== "generations") {
      return planError("NanoGPT video supports generations only");
    }
    if (contentType && !contentType.includes("application/json")) return planError("NanoGPT video requires an application/json body");
    const parsed = job ? { body: job.body } : parseJsonBody(rawBody, contentType);
    if (parsed.error) return planError(parsed.error);
    const body = parsed.body;
    if (typeof body.model !== "string" || !body.model.trim()) {
      return planError("NanoGPT video requires a model");
    }
    const model = body.model.trim();

    let catalog;
    try {
      catalog = await resolveNanoGptMediaModels(PROVIDER, "video", { proxyOptions });
    } catch {
      return planError("Could not verify NanoGPT video model availability. No video request was sent.", 503);
    }
    if (!catalog.models.some((entry) => entry.id === model)) {
      return planError("Model is not in the NanoGPT Pay-As-You-Go video catalog.", 400);
    }
    try {
      await validateNanoGptKey(PROVIDER, apiKey, proxyOptions, { model, signal });
    } catch (error) {
      if (error?.status) return planError(error.message, error.status);
      return planError("Could not verify NanoGPT billing or model availability. No video request was sent.", 503);
    }

    const request = { model };
    for (const field of FIELDS) {
      if (body[field] !== undefined) request[field] = body[field];
    }
    request.billing_mode = "paygo";

    const baseUrl = config.baseUrl;
    if (typeof baseUrl !== "string" || !URL.canParse(baseUrl)) {
      return planError("NanoGPT video generation URL is not configured", 503);
    }
    return {
      method: "POST",
      url: baseUrl,
      headers: { ...headers, "Content-Type": "application/json" },
      fetch,
      body: JSON.stringify(request),
    };
  },

  async parseResponse(response, { requestId, job }) {
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error("Invalid NanoGPT video response");
    }
    if (!data || typeof data !== "object") throw new Error("Invalid NanoGPT video response");
    if (!requestId) {
      const result = parseCreation(data);
      if (!job) return result;
      const id = await job.register(result.id, result.usage);
      return { id, request_id: id, status: result.status, model: job.model };
    }
    const result = parseStatus(data, requestId);
    if (job && ["completed", "failed", "cancelled"].includes(result.status)) {
      await job.settle({ ...result, usage: costUsage({ ...data, ...data.data }) });
    }
    return result;
  },

  // Drop account fields (paymentSource, remainingBalance, prechargeLabel) and
  // internal cost/usage; the reported cost is recorded once on creation.
  transformResponse: publicBody,
};
