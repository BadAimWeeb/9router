import { randomUUID } from "node:crypto";
import { decodeHostedVideoCall, hostedVideoDecoderAvailable } from "../../../integrations/9router-processing/video.mjs";
import { VIDEO_READ, isVideoReadTool } from "open-sse/translator/schema/videoRead.js";
import { clientVideoReadError } from "open-sse/services/responsesVideoRead.js";
import { hostedVideoEnabled, hostedVideoOwner, withHostedVideoFile } from "../services/hostedVideoFiles.js";
import { asyncError, asyncJson } from "../services/asyncProvider.js";

const MAX_ROUNDS = 8;
const MAX_CALLS = 12;
const MAX_FILES = 4;
const MAX_REPLAY_BYTES = 24 * 1024 * 1024;
const DEADLINE_MS = 180_000;
const MAX_ACTIVE = 2;
let active = 0;

const serverVideoTool = tool => isVideoReadTool(tool) && tool.execution === VIDEO_READ.SERVER;
const videoCall = item => item?.type === VIDEO_READ.METADATA_CALL || item?.type === VIDEO_READ.READ_CALL;
const videoResult = item => item?.type === VIDEO_READ.METADATA_OUTPUT || item?.type === VIDEO_READ.READ_OUTPUT;

export const hostedVideoAvailable = () => hostedVideoEnabled() && hostedVideoDecoderAvailable();

export function usesHostedVideo(body) {
  return (Array.isArray(body.tools) && body.tools.some(serverVideoTool)) || serverVideoTool(body.tool_choice) ||
    (Array.isArray(body.input) && body.input.some(item => Array.isArray(item?.content) &&
      item.content.some(part => part?.type === VIDEO_READ.REFERENCE && part.execution === VIDEO_READ.SERVER)));
}

const clientTool = tool => serverVideoTool(tool) ? { ...tool, execution: VIDEO_READ.CLIENT } : tool;

function prepare(body, files) {
  const videoTools = Array.isArray(body.tools) ? body.tools.filter(isVideoReadTool) : [];
  if (videoTools.length !== 1 || !serverVideoTool(videoTools[0]) || !Array.isArray(body.input)) return;
  const input = [];
  for (const item of body.input) {
    // Hosted traces are informational. Start each request with references to the originals,
    // not caller-supplied decode results from a previous hosted response.
    if (videoCall(item) || videoResult(item)) {
      if (item.execution !== VIDEO_READ.SERVER) return;
      continue;
    }
    if (Array.isArray(item?.tools) && item.tools.some(isVideoReadTool)) return;
    if (!Array.isArray(item?.content)) { input.push(item); continue; }
    const content = [];
    for (const part of item.content) {
      if (part?.type !== VIDEO_READ.REFERENCE) { content.push(part); continue; }
      if (item.role !== "user" || part.execution !== VIDEO_READ.SERVER || typeof part.file_id !== "string" ||
          !part.file_id || part.file_id.length > 128 || part.video_id != null) return;
      if (!files.has(part.file_id)) files.set(part.file_id, `video-${files.size + 1}`);
      content.push({ type: VIDEO_READ.REFERENCE, execution: VIDEO_READ.CLIENT, video_id: files.get(part.file_id) });
    }
    input.push({ ...item, content });
  }
  if (!files.size || files.size > MAX_FILES) return;
  const choice = body.tool_choice;
  const tool_choice = Array.isArray(choice?.tools) ? { ...choice, tools: choice.tools.map(clientTool) } : clientTool(choice);
  return { ...body, input, tools: body.tools.map(clientTool), tool_choice, stream: false };
}

function addUsage(total, usage) {
  if (!usage || typeof usage !== "object") return;
  for (const [key, value] of Object.entries(usage)) {
    if (typeof value === "number" && Number.isFinite(value)) total[key] = (total[key] ?? 0) + value;
    else if (value && typeof value === "object" && !Array.isArray(value)) addUsage(total[key] ??= Object.create(null), value);
  }
}

const fail = (status, message) => ({ error: asyncError(status, message), message });

export async function handleHostedVideo(request, body, dispatch, render = asyncJson) {
  if (!hostedVideoEnabled()) return asyncError(404, "Hosted video is disabled on this gateway.");
  const owner = await hostedVideoOwner(request);
  if (typeof owner !== "string") return owner;
  if (!hostedVideoDecoderAvailable()) return asyncError(503, "Hosted video requires FFmpeg and FFprobe on the gateway.");
  const files = new Map();
  const prepared = prepare(body, files);
  if (!prepared) return asyncError(400, "Hosted video requires one server video_read tool and one to four uploaded video files in user messages. Do not mix hosted and client video.");
  const invalid = clientVideoReadError(prepared);
  if (invalid) return asyncError(400, invalid.replace("Client video", "Hosted video"));
  if (active >= MAX_ACTIVE) return asyncError(429, "The gateway is already processing the maximum number of hosted video requests.");
  active++;

  const cancel = new AbortController();
  const signal = AbortSignal.any([request.signal, cancel.signal, AbortSignal.timeout(DEADLINE_MS)]);
  const upstreamRequest = new Request(request.url, { headers: request.headers, method: "POST", signal });
  const raw = { endpoint: new URL(request.url).pathname, headers: Object.fromEntries(request.headers), body };
  // Keep the original request in logs, not the decoded media we add to replay.
  const output = [];
  const usage = Object.create(null);
  const inputs = [...prepared.input];
  const paths = new Map();
  const ids = new Map([...files].map(([file, id]) => [id, file]));
  const seen = new Set();
  let last;
  let base;
  let replayBytes = 0;
  const emitOutput = async (item, emit) => {
    const output_index = output.length;
    output.push(item);
    await emit?.("response.output_item.added", { output_index, item: item.type === "message" ? { ...item, content: [], status: "in_progress" } : item });
    if (emit && item.type === "message" && Array.isArray(item.content)) {
      for (const [content_index, part] of item.content.entries()) {
        const address = { output_index, content_index, item_id: item.id };
        const field = part.type === "output_text" ? "text" : part.type === "refusal" ? "refusal" : null;
        if (!field || typeof part[field] !== "string") continue;
        await emit("response.content_part.added", { ...address, part: { ...part, [field]: "" } });
        await emit(`response.${part.type}.delta`, { ...address, delta: part[field], ...(field === "text" && { logprobs: [] }) });
        await emit(`response.${part.type}.done`, { ...address, [field]: part[field], ...(field === "text" && { logprobs: [] }) });
        await emit("response.content_part.done", { ...address, part });
      }
    }
    await emit?.("response.output_item.done", { output_index, item });
  };

  async function round() {
    signal.throwIfAborted();
    const response = await dispatch(upstreamRequest, raw, { ...prepared, input: inputs, ...(last && { tool_choice: "auto" }) });
    if (signal.aborted) {
      await response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
    }
    if (!response.ok) return { error: response, message: `Upstream Responses request failed (HTTP ${response.status}).` };
    last = await response.json();
    signal.throwIfAborted();
    if (!Array.isArray(last?.output)) return fail(502, "Upstream did not return a Responses output array.");
    if (last.status === "failed") return fail(502, "Upstream could not complete the hosted video request.");
    base ??= { ...last, id: `resp_${randomUUID().replaceAll("-", "")}`, model: body.model,
      tools: body.tools, tool_choice: body.tool_choice ?? "auto", store: false, background: false };
    addUsage(usage, last.usage);
    return { ok: true };
  }

  const snapshot = (status, extra) => ({ ...base, status, output, usage: Object.keys(usage).length ? usage : null,
    error: null, incomplete_details: null, ...extra });

  async function finish(emit) {
    for (let i = 0; i < MAX_ROUNDS; i++) {
      const calls = last.output.filter(videoCall);
      for (const item of last.output) {
        if (videoCall(item)) {
          const { video_id, ...fields } = item;
          await emitOutput({ ...fields, execution: VIDEO_READ.SERVER, file_id: ids.get(video_id) }, emit);
        } else if (item?.type === "reasoning" && !body.include?.includes("reasoning.encrypted_content")) {
          const { encrypted_content, ...rest } = item;
          await emitOutput(rest, emit);
        } else await emitOutput(item, emit);
      }
      if (!calls.length || last.status === "incomplete") {
        return { data: snapshot(last.status === "incomplete" ? "incomplete" : "completed", { incomplete_details: last.incomplete_details ?? null }) };
      }
      if (i + 1 === MAX_ROUNDS || seen.size + calls.length > MAX_CALLS) return fail(422, "Hosted video exceeded the read limit. Ask about a shorter interval.");
      inputs.push(...last.output);
      for (const call of calls) {
        signal.throwIfAborted();
        if (!paths.has(call.video_id) || typeof call.call_id !== "string" || !call.call_id || seen.has(call.call_id)) {
          return fail(502, "Upstream requested an unknown video or repeated a hosted call ID.");
        }
        seen.add(call.call_id);
        const decoded = await decodeHostedVideoCall(paths.get(call.video_id), call, signal);
        signal.throwIfAborted();
        const metadata = call.type === VIDEO_READ.METADATA_CALL;
        const result = { type: metadata ? VIDEO_READ.METADATA_OUTPUT : VIDEO_READ.READ_OUTPUT,
          execution: VIDEO_READ.CLIENT, call_id: call.call_id, ...(!metadata && { status: "completed" }), output: decoded };
        replayBytes += Buffer.byteLength(JSON.stringify(result));
        if (replayBytes > MAX_REPLAY_BYTES) return fail(422, "Hosted video exceeded the sampled media budget. Ask about a shorter interval.");
        inputs.push(result);
        await emitOutput({ ...result, id: `vout_${randomUUID().replaceAll("-", "")}`, execution: VIDEO_READ.SERVER }, emit);
      }
      const next = await round();
      if (next.error) return next;
    }
  }

  async function lease(index, operation) {
    if (index === files.size) return operation();
    const [file, id] = [...files][index];
    return withHostedVideoFile(owner, file, path => {
      paths.set(id, path);
      return lease(index + 1, operation);
    });
  }

  const unexpected = () => signal.aborted ? fail(504, "Hosted video processing timed out or was cancelled.") :
    fail(502, "Hosted video processing failed.");

  // Keep leases alive through streaming completion, including after HTTP headers are sent.
  let reply;
  const ready = new Promise(resolve => { reply = resolve; });
  void lease(0, async () => {
    const first = await round();
    if (first.error) { reply(first.error); return; }
    if (body.stream !== true) {
      const result = await finish();
      reply(result.error || render(result.data));
      return;
    }
    const encoder = new TextEncoder();
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();
    writer.closed.catch(() => cancel.abort());
    reply(new Response(stream.readable, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*", "X-Accel-Buffering": "no" } }));
    let sequence_number = 0;
    const onAbort = () => { void writer.abort().catch(() => {}); };
    signal.addEventListener("abort", onAbort, { once: true });
    const emit = (type, data) => writer.write(encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence_number++, ...data })}\n\n`));
    try {
      const started = { ...snapshot("in_progress"), output: [], usage: null };
      await emit("response.created", { response: started });
      await emit("response.in_progress", { response: started });
      const result = await finish(emit).catch(unexpected);
      if (result.error) {
        await result.error.body?.cancel();
        await emit("response.failed", { response: snapshot("failed", { error: { code: "server_error", message: result.message } }) });
      } else await emit(`response.${result.data.status}`, { response: result.data });
      await writer.close();
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }).catch(() => {
    reply(paths.size < files.size ? asyncError(404, "Hosted video file not found.") : unexpected().error);
  }).finally(() => { active--; });
  return ready;
}
