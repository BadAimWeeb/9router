import { isInlineVideoAudio, isInlineVideoFrame } from "../services/responsesVideoRead.js";
import { OPENAI_BLOCK, RESPONSES_EVENT, RESPONSES_ITEM, RESPONSES_STATUS, ROLE } from "../translator/schema/index.js";
import { isVideoReadTool, VIDEO_READ } from "../translator/schema/videoRead.js";
import { isOpenAIResponsesTerminalEvent } from "../utils/responsesStreamHelpers.js";

const METADATA = "_9router_video_metadata";
const READ = "_9router_video_read";
const FUNCTION = OPENAI_BLOCK.FUNCTION;
const ALLOWED_TOOLS = "allowed_tools";
const ARGUMENTS_DONE = "response.function_call_arguments.done";
const ENCRYPTED_REASONING = "reasoning.encrypted_content";
const IN_PROGRESS = "in_progress";
const { COMPLETED, INCOMPLETE, FAILED } = RESPONSES_STATUS;
const VIDEO_TOOL = { type: VIDEO_READ.TOOL, execution: VIDEO_READ.CLIENT };
const BAD_VIDEO_RESULT = "The client did not provide a valid video result.";
const BAD_VIDEO_CALL = { type: "server_error", code: "invalid_video_call", message: "Codex returned an invalid client video call." };
const VIDEO_ID = { type: "string", description: "The exact video_id from the client video reference." };
const NUMBER = { type: "number" };
const INTEGER = { type: "integer" };

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isId = value => typeof value === "string" && value.length > 0;
const isSeconds = value => Number.isFinite(value) && value >= 0;
const isPositive = value => Number.isFinite(value) && value > 0;
const isDimension = value => Number.isSafeInteger(value) && value > 0;
const isOffset = value => Number.isSafeInteger(value) && value >= 0;
const isReserved = name => name === METADATA || name === READ;

function objectSchema(properties, required = Object.keys(properties)) {
  return { type: "object", properties, required, additionalProperties: false };
}

function videoTools() {
  const size = { width: INTEGER, height: INTEGER };
  return [{
    type: FUNCTION,
    name: METADATA,
    description: "Get duration, display dimensions, source FPS, and audio availability for a client video reference.",
    parameters: objectSchema({ video_id: VIDEO_ID }),
  }, {
    type: FUNCTION,
    name: READ,
    description: "Ask the client for sampled video frames, a clipped audio segment, or both. Use source-relative seconds and an exclusive end. For frames, specify FPS and optionally crop in source pixels before resizing.",
    strict: false,
    parameters: objectSchema({
      video_id: VIDEO_ID,
      start_seconds: NUMBER,
      end_seconds: NUMBER,
      modalities: { type: "array", items: { type: "string", enum: ["frames", "audio"] } },
      frames: objectSchema({ fps: NUMBER, size: objectSchema(size), crop: objectSchema({ ...size, x: INTEGER, y: INTEGER }) }, ["fps"]),
      compression: NUMBER,
    }, ["video_id", "start_seconds", "end_seconds", "modalities"]),
  }];
}

function toolName(tool) {
  const name = tool?.name ?? tool?.function?.name;
  return typeof name === "string" ? name.trim() : null;
}

function choiceFunctions() {
  return [METADATA, READ].map(name => ({ type: FUNCTION, name }));
}

function encodeToolChoice(choice) {
  if (isVideoReadTool(choice)) return { type: ALLOWED_TOOLS, mode: "required", tools: choiceFunctions() };
  if (choice?.type === ALLOWED_TOOLS && Array.isArray(choice.tools)) {
    return { ...choice, tools: choice.tools.flatMap(tool => isVideoReadTool(tool) ? choiceFunctions() : [tool]) };
  }
  return choice;
}

function encodeTools(tools) {
  return tools.flatMap(tool => isVideoReadTool(tool) ? videoTools() : [tool]);
}

function callArguments(item, isRead) {
  const args = { video_id: item.video_id };
  if (isRead) {
    for (const field of ["start_seconds", "end_seconds", "modalities", "frames", "compression"]) {
      if (item[field] != null) args[field] = item[field];
    }
  }
  return args;
}

function encodeVideoResult(item) {
  const { output } = item;
  if (typeof output === "string") return output;
  if (!isObject(output)) return BAD_VIDEO_RESULT;
  if (item.type === VIDEO_READ.METADATA_OUTPUT) {
    const { duration_seconds, width, height, source_fps, has_audio } = output;
    return JSON.stringify({ duration_seconds, width, height, source_fps, has_audio });
  }

  const content = [];
  let lastTimestamp = -1;
  if (output.frames != null) {
    if (!Array.isArray(output.frames)) return BAD_VIDEO_RESULT;
    for (const frame of output.frames) {
      const { timestamp_seconds, image_url } = frame || {};
      if (!isSeconds(timestamp_seconds) || timestamp_seconds <= lastTimestamp || !isInlineVideoFrame(image_url)) return BAD_VIDEO_RESULT;
      lastTimestamp = timestamp_seconds;
      content.push({ type: RESPONSES_ITEM.INPUT_TEXT, text: `Video frame at ${timestamp_seconds} seconds:` },
        { type: RESPONSES_ITEM.INPUT_IMAGE, image_url });
    }
  }
  if (output.audio != null) {
    const { start_seconds, audio_url } = output.audio;
    if (!isSeconds(start_seconds) || !isInlineVideoAudio(audio_url)) return BAD_VIDEO_RESULT;
    content.push({ type: RESPONSES_ITEM.INPUT_TEXT, text: `Video audio starting at ${start_seconds} seconds:` },
      { type: OPENAI_BLOCK.INPUT_AUDIO, audio_url });
  }
  return content.length ? content : BAD_VIDEO_RESULT;
}

function encodeVideoInput(input, videoIds) {
  const result = [];
  let media;
  function flushMedia() {
    if (!media) return;
    result.push({ type: RESPONSES_ITEM.MESSAGE, role: ROLE.USER, content: media });
    media = undefined;
  }

  for (const item of input) {
    // Keep sibling results adjacent before inserting the media message for Codex.
    if (!item?.type?.endsWith?.("_output")) flushMedia();
    const { id, call_id, status } = item || {};
    if (item?.type === VIDEO_READ.METADATA_CALL || item?.type === VIDEO_READ.READ_CALL) {
      const read = item.type === VIDEO_READ.READ_CALL;
      result.push({ type: RESPONSES_ITEM.FUNCTION_CALL, id, call_id, status, name: read ? READ : METADATA,
        arguments: JSON.stringify(callArguments(item, read)) });
    } else if (item?.type === VIDEO_READ.METADATA_OUTPUT || item?.type === VIDEO_READ.READ_OUTPUT) {
      let output = encodeVideoResult(item);
      if (Array.isArray(output)) {
        (media ??= []).push({ type: RESPONSES_ITEM.INPUT_TEXT, text: `Video samples for call ${JSON.stringify(call_id)}:` });
        for (const part of output) media.push(part);
        output = "The client supplied the video samples in the following user media message.";
      }
      result.push({ type: RESPONSES_ITEM.FUNCTION_CALL_OUTPUT, id, call_id, output });
    } else if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools)
      && item.tools.some(isVideoReadTool)) {
      result.push({ ...item, tools: encodeTools(item.tools) });
    } else if (Array.isArray(item?.content) && item.content.some(part => part?.type === VIDEO_READ.REFERENCE)) {
      result.push({ ...item, content: item.content.map(part => {
        if (part?.type !== VIDEO_READ.REFERENCE) return part;
        videoIds.add(part.video_id);
        return { type: RESPONSES_ITEM.INPUT_TEXT, text: `Client video reference: ${JSON.stringify({ video_id: part.video_id })}` };
      }) });
    } else {
      result.push(item);
    }
  }
  flushMedia();
  return result;
}

export function encodeCodexVideoRead(body) {
  const videoIds = new Set();
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const input = Array.isArray(body.input) ? body.input : [];
  if (tools.some(tool => isReserved(toolName(tool))) || isReserved(toolName(body.tool_choice))
    || (Array.isArray(body.tool_choice?.tools) && body.tool_choice.tools.some(tool => isReserved(toolName(tool))))
    || input.some(item => (!item?.namespace && isReserved(toolName(item)))
      || (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && item.tools?.some?.(tool => isReserved(toolName(tool)))))) {
    return { error: "A client tool uses a name reserved for Codex video_read." };
  }

  const include = Array.isArray(body.include) ? body.include : [];
  return { videoIds, body: {
    ...body,
    include: include.includes(ENCRYPTED_REASONING) ? include : [...include, ENCRYPTED_REASONING],
    tool_choice: encodeToolChoice(body.tool_choice),
    ...(tools.length && { tools: encodeTools(tools) }),
    ...(Array.isArray(body.input) && { input: encodeVideoInput(input, videoIds) }),
  } };
}

function decodeCall(item, videoIds, fallbackArguments) {
  let args;
  try { args = JSON.parse(item.arguments || fallbackArguments); }
  catch { return null; }
  if (!isObject(args) || !isId(args.video_id) || !videoIds.has(args.video_id) || !isId(item.id) || !isId(item.call_id)) return null;
  if (item.status != null && item.status !== COMPLETED && item.status !== INCOMPLETE) return null;
  const native = { id: item.id, call_id: item.call_id, execution: VIDEO_READ.CLIENT, video_id: args.video_id };
  if (item.name === METADATA) {
    if (item.status === INCOMPLETE) return null;
    return { ...native, type: VIDEO_READ.METADATA_CALL };
  }
  const { start_seconds, end_seconds, modalities, frames, compression } = args;
  if (!isSeconds(start_seconds) || !isSeconds(end_seconds) || end_seconds <= start_seconds
    || !Array.isArray(modalities) || !modalities.length || new Set(modalities).size !== modalities.length
    || modalities.some(mode => mode !== "frames" && mode !== "audio")
    || (compression != null && (!isSeconds(compression) || compression > 1))) return null;

  const result = { ...native, type: VIDEO_READ.READ_CALL, status: item.status === INCOMPLETE ? INCOMPLETE : COMPLETED,
    start_seconds, end_seconds, modalities };
  if (modalities.includes("frames")) {
    if (!isObject(frames) || !isPositive(frames.fps)) return null;
    result.frames = { fps: frames.fps };
    for (const key of ["size", "crop"]) {
      if (frames[key] == null) continue;
      const { width, height, x, y } = frames[key];
      if (!isDimension(width) || !isDimension(height)) return null;
      if (key === "crop" && (!isOffset(x) || !isOffset(y))) return null;
      result.frames[key] = key === "crop" ? { width, height, x, y } : { width, height };
    }
  } else if (frames != null) {
    return null;
  }
  if (compression != null) result.compression = compression;
  return result;
}

function isBridgeCall(item) {
  return item?.type === RESPONSES_ITEM.FUNCTION_CALL && !item.namespace && isReserved(item.name);
}

function decodeTools(tools, nativeTool = VIDEO_TOOL) {
  const isBridge = tool => tool?.type === FUNCTION && !tool.namespace && isReserved(tool.name);
  const first = tools.findIndex(isBridge);
  if (first === -1) return tools;
  return [...tools.slice(0, first), nativeTool, ...tools.slice(first + 1).filter(tool => !isBridge(tool))];
}

function decodeToolChoice(choice) {
  if (choice?.type === FUNCTION && !choice.namespace && isReserved(choice.name)) return { type: VIDEO_READ.TOOL };
  if (choice?.type !== ALLOWED_TOOLS || !Array.isArray(choice.tools)) return choice;
  const tools = decodeTools(choice.tools, { type: VIDEO_READ.TOOL });
  if (tools === choice.tools) return choice;
  return choice.mode === "required" && tools.length === 1 ? { type: VIDEO_READ.TOOL } : { ...choice, tools };
}

function decodeAdditionalTools(item) {
  if (item?.type !== RESPONSES_ITEM.ADDITIONAL_TOOLS || !Array.isArray(item.tools)) return item;
  const tools = decodeTools(item.tools);
  return tools === item.tools ? item : { ...item, tools };
}

// Keep a trailing CR until the next chunk so a split CRLF is never a frame boundary.
export function splitSseFrames(state, decoded) {
  state.pending += decoded;
  const tailCr = state.pending.endsWith("\r") ? "\r" : "";
  const body = tailCr ? state.pending.slice(0, -1) : state.pending;
  const parts = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n\n");
  state.pending = parts.pop() + tailCr;
  return parts;
}

function parseFrame(frame) {
  const lines = frame.split("\n");
  const dataLines = lines.filter(line => line.startsWith("data:"));
  let data;
  if (dataLines.length) {
    try { data = JSON.parse(dataLines.map(line => line.slice(5).trimStart()).join("\n")); }
    catch { /* comments, [DONE] and non-JSON frames remain unchanged */ }
  }
  return { frame, lines, data, type: lines.find(line => line.startsWith("event:"))?.slice(6).trim() || data?.type };
}

function rewriteFrame(entry, data, type = entry.type) {
  const lines = entry.lines.filter(line => !line.startsWith("data:") && (type === entry.type || !line.startsWith("event:")));
  if (type !== entry.type) lines.unshift(`event: ${type}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return lines.join("\n");
}

export function decodeCodexVideoReadResponse(response, videoIds) {
  const contentType = response?.headers.get("content-type");
  if (!response?.ok || !response.body || (contentType && !contentType.includes("text/event-stream"))) return response;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const split = { pending: "" };
  const calls = new Map();
  const callsById = new Map();
  const doneItems = new Map();
  let queue = [];
  let queueStart = 0;
  let responseId;
  let sequence = -1;
  let terminal = false;

  function resolveCall(call, item) {
    call.item = decodeCall({ ...call.original, ...item, status: item.status }, videoIds, call.argumentsDone || call.deltas);
  }

  function finishInvalidStream() {
    if (terminal) return;
    let invalid = false;
    for (const call of calls.values()) {
      if (call.item === undefined) call.item = null;
      if (call.item === null) invalid = true;
    }
    if (invalid) {
      const type = RESPONSES_EVENT.FAILED;
      const data = { type, sequence_number: sequence + 1, response: { id: responseId, object: "response", status: FAILED, error: BAD_VIDEO_CALL } };
      collect(parseFrame(`event: ${type}\ndata: ${JSON.stringify(data)}`));
    }
  }

  function collect(entry) {
    const { data, type } = entry;
    if (!data && entry.lines.some(line => /^data:\s*\[DONE\]\s*$/.test(line))) finishInvalidStream();
    if (data?.response?.id) responseId = data.response.id;
    if (Number.isInteger(data?.sequence_number)) sequence = Math.max(sequence, data.sequence_number);
    const index = data?.output_index;
    const item = data?.item;
    if ((type === RESPONSES_EVENT.OUTPUT_ITEM_ADDED || type === RESPONSES_EVENT.OUTPUT_ITEM_DONE) && isBridgeCall(item)) {
      const call = calls.get(index) || { original: item, deltas: "" };
      calls.set(index, call);
      if (item.id) callsById.set(item.id, call);
      if (type === RESPONSES_EVENT.OUTPUT_ITEM_DONE) resolveCall(call, item);
      entry.call = call;
    }
    if (type === RESPONSES_EVENT.OUTPUT_ITEM_DONE && item) doneItems.set(index, item);
    if (type === RESPONSES_EVENT.FUNCTION_CALL_ARGUMENTS_DELTA || type === ARGUMENTS_DONE) {
      const call = callsById.get(data?.item_id) || calls.get(index);
      if (call) {
        if (type === ARGUMENTS_DONE) call.argumentsDone = data.arguments;
        else if (typeof data.delta === "string") call.deltas += data.delta;
        return;
      }
      if (isReserved(data?.name) && !data.namespace) return;
    }
    if (isOpenAIResponsesTerminalEvent(type, data)) {
      terminal = true;
      if (Array.isArray(data?.response?.output)) {
        data.response.output.forEach((item, i) => {
          if (!isBridgeCall(item)) return;
          const call = calls.get(i) || { original: item };
          if (call.item === undefined) resolveCall(call, item);
          calls.set(i, call);
        });
      }
      for (const call of calls.values()) {
        if (call.item === undefined) call.item = null;
        if (call.item === null && (type === RESPONSES_EVENT.COMPLETED || data?.response?.status === COMPLETED)) entry.invalid = true;
      }
    }
    queue.push(entry);
  }

  function render(entry) {
    let { data } = entry;
    const { call, type } = entry;
    if (call) {
      if (!call.item) return null;
      const item = type === RESPONSES_EVENT.OUTPUT_ITEM_ADDED && call.item.type === VIDEO_READ.READ_CALL
        ? { ...call.item, status: IN_PROGRESS } : call.item;
      data = { ...data, item };
    } else if (data?.item) {
      const item = decodeAdditionalTools(data.item);
      if (item !== data.item) data = { ...data, item };
    }
    if (Number.isInteger(data?.output_index)) {
      let index = data.output_index;
      for (const [i, call] of calls) if (i < data.output_index && call.item === null) index--;
      if (index !== data.output_index) data = { ...data, output_index: index };
    }
    if (isObject(data?.response)) {
      const raw = data.response;
      const result = { ...raw };
      if (Array.isArray(raw.tools)) result.tools = decodeTools(raw.tools);
      if (raw.tool_choice) result.tool_choice = decodeToolChoice(raw.tool_choice);
      let output = Array.isArray(raw.output) ? raw.output.entries() : null;
      if (!raw.output?.length && doneItems.size > 0 && isOpenAIResponsesTerminalEvent(type, data)) {
        output = [...doneItems].sort(([a], [b]) => a - b);
      }
      if (output) {
        result.output = [];
        for (const [i, item] of output) {
          if (!isBridgeCall(item)) {
            result.output.push(decodeAdditionalTools(item));
          } else {
            const call = calls.get(i);
            const native = call && call.original.id === item.id && call.item !== undefined ? call.item : decodeCall(item, videoIds);
            if (native) result.output.push(native);
          }
        }
      }
      if (entry.invalid) {
        result.status = FAILED;
        result.error = BAD_VIDEO_CALL;
        data = { ...data, type: RESPONSES_EVENT.FAILED, response: result };
        return rewriteFrame(entry, data, RESPONSES_EVENT.FAILED);
      }
      data = { ...data, response: result };
    }
    return data === entry.data ? entry.frame : rewriteFrame(entry, data);
  }

  function drain(controller) {
    while (queueStart < queue.length) {
      const entry = queue[queueStart];
      // Hold the added event (and any events behind it) until we can emit a valid native item.
      if (entry.call && entry.call.item === undefined) break;
      queueStart++;
      const frame = render(entry);
      if (frame != null) controller.enqueue(encoder.encode(`${frame}\n\n`));
    }
    if (queueStart === queue.length) {
      queue = [];
      queueStart = 0;
    }
  }

  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      for (const frame of splitSseFrames(split, decoder.decode(chunk, { stream: true }))) {
        if (frame) collect(parseFrame(frame));
      }
      drain(controller);
    },
    flush(controller) {
      const tail = split.pending + decoder.decode();
      if (tail.trim()) collect(parseFrame(tail));
      finishInvalidStream();
      drain(controller);
    },
  }));
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(stream, { status: response.status, statusText: response.statusText, headers });
}
