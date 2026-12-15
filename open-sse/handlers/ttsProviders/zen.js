import { Buffer } from "node:buffer";
import { getTtsVoicesForModel } from "../../config/ttsModels.js";
import { ttsConfig } from "../../providers/zenAudio.js";
import { createErrorResult, parseUpstreamError } from "../../utils/error.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

// Zen exposes every speech model through OpenAI Speech, plus a language hint.
// https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/providers/opencode.ts
export default {
  supportsRawPcm: true,
  async synthesize(text, model, credentials, responseFormat, { voice, language, style, options = {}, signal, proxyOptions } = {}) {
    const token = credentials?.apiKey || credentials?.accessToken;
    if (!token) return createErrorResult(401, "OpenCode Zen credentials required");
    const entry = ttsConfig.models.find((m) => m.id === model || model?.startsWith(`${m.id}/`));
    if (!entry) return createErrorResult(400, "Unsupported OpenCode Zen speech model");
    const format = !responseFormat || responseFormat === "json" ? entry.responseFormats[0] : responseFormat;
    if (!entry.responseFormats.includes(format)) {
      return createErrorResult(400, `${entry.id} supports ${entry.responseFormats.join(", ")} audio`);
    }
    const streaming = options.stream_format === "sse";
    if (streaming && responseFormat === "json") return createErrorResult(400, "SSE speech cannot use the JSON audio envelope");
    const voiceId = model.slice(entry.id.length + 1) || voice || options.voice || getTtsVoicesForModel("opencode-zen", entry.id)?.[0]?.id;
    const res = await proxyAwareFetch(ttsConfig.baseUrl, {
      method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: entry.id, input: text, voice: voiceId, response_format: format,
        language: language || undefined, instructions: options.instructions ?? (style || undefined), speed: options.speed,
        stream_format: options.stream_format,
      }),
    }, proxyOptions);
    if (!res.ok) {
      const { statusCode, message, resetsAtMs } = await parseUpstreamError(res);
      return createErrorResult(statusCode, message, resetsAtMs);
    }
    const type = res.headers.get("content-type")?.split(";")[0];
    if (streaming && type === "text/event-stream" && res.body) {
      return { success: true, response: new Response(res.body, { headers: { "Content-Type": type, "Access-Control-Allow-Origin": "*" } }) };
    }
    if (!res.body || (type && !type.startsWith("audio/") && type !== "application/octet-stream")) {
      await res.body?.cancel();
      return createErrorResult(502, "OpenCode Zen did not return audio");
    }
    if (responseFormat === "json") {
      const bytes = await res.arrayBuffer();
      if (!bytes.byteLength) return createErrorResult(502, "OpenCode Zen returned empty audio");
      return { base64: Buffer.from(bytes).toString("base64"), format };
    }
    const contentType = type?.startsWith("audio/") ? type : format === "mp3" ? "audio/mpeg" : `audio/${format}`;
    return {
      success: true,
      response: new Response(res.body, { headers: { "Content-Type": contentType, "Access-Control-Allow-Origin": "*" } }),
    };
  },
};
