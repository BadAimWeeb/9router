import { randomUUID } from "node:crypto";
import { saveRequestUsage } from "@/lib/usageDb.js";
import { extractUsageCost } from "open-sse/utils/usageTracking.js";
import { parseSSELine } from "open-sse/utils/streamHelpers.js";

// Speech and transcription SSE carry usage on the terminal event. Forward the
// original bytes with backpressure; settle once on EOF, cancellation or error.
function meterAudioEvents(response, onUsage, save) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let complete = false;
  let settlement;
  const finish = () => settlement ??= save(complete);
  function observe(line) {
    if (!line.startsWith("data:") || !line.includes(".done")) return;
    const event = parseSSELine(line);
    if (event?.type !== "speech.audio.done" && event?.type !== "transcript.text.done") return;
    onUsage(event.usage);
    complete = true;
  }
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          observe(pending + decoder.decode());
          await finish();
          controller.close();
          return;
        }
        const lines = (pending + decoder.decode(value, { stream: true })).split("\n");
        pending = lines.pop();
        for (const line of lines) observe(line);
        controller.enqueue(value);
      } catch (error) {
        await finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      await Promise.all([reader.cancel(reason), finish()]);
    },
  });
  return new Response(body, { headers: response.headers });
}

// One row per routed core invocation, including account/credential retries.
export async function runSpeechInference(core, options, { apiKey, endpoint, asyncReceipt }) {
  const startedAt = Date.now();
  const requestId = randomUUID();
  const tokens = {};
  const onUsage = (usage) => {
    if (!usage || usage.estimated === true) return;
    if (usage.cost !== undefined) {
      const cost = extractUsageCost(usage);
      if (usage.opencode?.estimated !== true) Object.assign(tokens, cost);
    }
    for (const key of ["prompt_tokens", "completion_tokens", "input_tokens", "output_tokens", "total_tokens", "cached_tokens", "reasoning_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) {
      if (Number.isSafeInteger(usage[key]) && usage[key] >= 0) tokens[key] = usage[key];
    }
    for (const key of ["prompt_tokens_details", "completion_tokens_details", "input_tokens_details", "output_tokens_details"]) {
      // OpenAI transcription names this field input_token_details (singular).
      const details = usage[key] ?? (key === "input_tokens_details" ? usage.input_token_details : undefined);
      if (!details || typeof details !== "object") continue;
      const counts = {};
      for (const field of ["text_tokens", "audio_tokens", "cached_tokens", "reasoning_tokens", "cache_creation_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"]) {
        if (Number.isSafeInteger(details[field]) && details[field] >= 0) counts[field] = details[field];
      }
      if (Object.keys(counts).length) tokens[key] = counts;
    }
  };
  const save = (success) => saveRequestUsage({
    provider: options.provider,
    model: options.model,
    connectionId: options.credentials?.connectionId || undefined,
    apiKey: apiKey || undefined,
    endpoint,
    requestId: asyncReceipt ? `async:${asyncReceipt}` : requestId,
    ...(asyncReceipt && { asyncReceipt }),
    timestamp: new Date(startedAt).toISOString(),
    latencyMs: Date.now() - startedAt,
    tokens,
    status: success ? "success" : "error",
  }).catch(() => {});
  let result;
  let deferred = false;
  try {
    result = await core({ ...options, onUsage });
    onUsage(result.usage);
    if (options.provider === "opencode-zen" && result.success && result.response.headers.get("content-type")?.startsWith("text/event-stream")) {
      result.response = meterAudioEvents(result.response, onUsage, save);
      deferred = true;
    }
    return result;
  } finally {
    if (!deferred && !result?.usagePending && (!asyncReceipt || result?.success)) await save(result?.success);
  }
}
