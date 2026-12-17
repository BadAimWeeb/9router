import { deepRelayUpstreamId } from "../../config/connectionModelCatalog.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

export default {
  buildRequest({ config, action, requestId, job, token, credentials, idempotencyKey }) {
    if (!job) return { error: "DeepRelay video requires an owned job" };
    const download = job.contentIndex != null;
    const headers = { Authorization: `Bearer ${token}`, Accept: download ? "video/mp4" : "application/json" };
    const fetch = (url, init) => proxyAwareFetch(url, { ...init, redirect: "error" }, credentials.providerSpecificData);

    if (requestId) {
      const suffix = download ? "/content" : "";
      return { url: `${config.baseUrl}/${encodeURIComponent(job.upstreamId)}${suffix}`, method: "GET", headers, fetch };
    }
    if (action !== "generations") return { error: "DeepRelay supports video generations only" };

    const { prompt, seconds, duration, size, input_reference, last_frame } = job.body;
    if (typeof prompt !== "string" || !prompt.trim()) return { error: "A video prompt is required" };
    const durationSeconds = seconds ?? (duration != null ? Number(duration) : undefined);
    if (durationSeconds !== undefined && (!Number.isSafeInteger(durationSeconds) || durationSeconds < 1)) {
      return { error: "Video duration must be a positive integer in seconds" };
    }
    if (last_frame != null && input_reference == null) return { error: "last_frame requires input_reference" };
    headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    return {
      url: config.baseUrl, method: "POST", headers, fetch,
      body: JSON.stringify({ model: deepRelayUpstreamId(job.model), prompt, seconds: durationSeconds, size, input_reference, last_frame }),
    };
  },

  async parseResponse(upstream, { job, requestId }) {
    if (job.contentIndex != null) {
      return new Response(upstream.body, { status: upstream.status, headers: {
        "Content-Type": upstream.headers.get("Content-Type") || "video/mp4",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "private, no-store",
      } });
    }

    const data = await upstream.json();
    if (typeof data.id !== "string" || !/^[-\w]+$/.test(data.id)) throw new Error("Missing or invalid video job ID");
    const id = requestId ? job.id : await job.register(data.id);
    const billed = Number.isSafeInteger(data.cost_cents) && data.cost_cents >= 0;
    if (requestId && (data.status === "completed" || (data.status === "expired" && billed))) {
      await job.settle({ status: "completed", usage: billed ? { cost: data.cost_cents / 100, cost_source: "upstream" } : undefined });
    } else if (requestId && ["failed", "cancelled", "expired"].includes(data.status)) {
      await job.settle({ status: data.status });
    }
    const { cost_cents: _cost, ...result } = data;
    return {
      ...result, id, request_id: id, model: `dr/${job.model}`,
      ...(requestId && data.status === "completed" && { video: { url: `/v1/videos/${encodeURIComponent(id)}/content?index=0` } }),
    };
  },
};
