import { debitAsyncResponse } from "../services/asyncUsage.js";
import { createHash } from "node:crypto";
import { assertPublicUrl } from "@/shared/utils/ssrfGuard.js";
import { isOpenAICompatibleProvider } from "@/shared/constants/providers";
import { resolveOpenAICompatibleApiType } from "open-sse/services/provider.js";
import { getModelMeta, getModelUpstreamId } from "open-sse/config/providerModels.js";
import { sailTierError } from "open-sse/config/sail.js";
import { usesResponsesCompaction } from "open-sse/services/responsesCompaction.js";
import { getSettings } from "@/lib/db/repos/settingsRepo.js";
import { compactionError } from "../services/compactionPolicy.js";
import {
  asyncError, asyncJson, asyncResourceConnection, authenticateAsync, authorizeAsyncSubmission,
  deleteAsyncResource, listAsyncResources, loadAsyncResource, requestAsyncUpstream, saveAsyncResource, selectAsyncConnection,
} from "../services/asyncProvider.js";
import { getModelInfo } from "../services/model.js";
import { ASTRA_PERSISTENT_MODEL, hasAstraPersistence, validateAstraPersistence, validateCodexAstraPersistence } from "open-sse/services/astraPersistence.js";

const PROVIDER = "openai";
const KIND = "response";
const LOCAL_ID_PREFIX = "resp_9r_";
const DISCOUNTED_MODELS = new Set([ASTRA_PERSISTENT_MODEL, "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"]);
const CREATE_FIELDS = new Set([
  "background", "background_options", "context_management", "conversation", "image", "include", "input", "instructions",
  "max_output_tokens", "max_tool_calls", "metadata", "model", "moderation", "parallel_tool_calls", "previous_response_id",
  "prompt", "prompt_cache_key", "prompt_cache_options", "prompt_cache_retention", "reasoning", "safety_identifier",
  "service_tier", "store", "stream", "stream_options", "temperature", "text", "tool_choice", "tools", "top_logprobs",
  "top_p", "truncation", "user",
]);
const INCLUDABLE = new Set([
  "file_search_call.results", "web_search_call.results", "web_search_call.action.sources",
  "message.input_image.image_url", "computer_call_output.output.image_url", "code_interpreter_call.outputs",
  "reasoning.encrypted_content", "message.output_text.logprobs",
]);
const STREAM_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
};
const INVALID_UPSTREAM = "The upstream provider returned an invalid response.";
const RESPONSE_STATUS = new Set(["queued", "in_progress", "completed", "failed", "cancelled", "incomplete"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isLocalId = (value) => typeof value === "string" && value.startsWith(LOCAL_ID_PREFIX);
const isNativeId = (value, provider) => typeof value === "string" && !isLocalId(value) &&
  (provider === "sail" || isOpenAICompatibleProvider(provider) ? /^[A-Za-z0-9_-]+$/ : /^resp_[A-Za-z0-9_-]+$/).test(value);
const hasOnly = (value, fields) => isObject(value) && Object.keys(value).every((key) => fields.includes(key));

function isMediaUrl(value, type) {
  if (typeof value !== "string") return false;
  if (value.startsWith("data:")) {
    const comma = value.indexOf(",", 5);
    if (comma < 0 || comma > 95) return false;
    const prefix = value.slice(5, comma);
    return prefix.endsWith(";base64") && (!type || prefix.startsWith(`${type}/`));
  }
  if (type === "audio") return false;
  try {
    const url = new URL(value);
    assertPublicUrl(url);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Requests share an upstream project. Permit inline content, not input items that
// resolve account-owned files, stored prompt/item IDs, or other users' state.
function isInlineContent(item) {
  switch (item?.type) {
    case "input_text":
      return hasOnly(item, ["type", "text", "prompt_cache_breakpoint"]) && typeof item.text === "string";
    case "input_image":
      return hasOnly(item, ["type", "image_url", "detail"]) && isMediaUrl(item.image_url, "image");
    case "input_audio":
      return hasOnly(item, ["type", "audio_url"]) && isMediaUrl(item.audio_url, "audio");
    case "input_file":
      return hasOnly(item, ["type", "file_data", "file_url", "filename", "detail"]) &&
        ((typeof item.file_data === "string" && item.file_url == null) ||
          (item.file_data == null && isMediaUrl(item.file_url)));
    default:
      return false;
  }
}

function isInlineInput(item) {
  if (!isObject(item)) return false;
  if (item.type === "compaction") {
    return hasOnly(item, ["type", "id", "encrypted_content", "status"]) && typeof item.encrypted_content === "string" && !!item.encrypted_content;
  }
  if (item.type === "compaction_trigger") return hasOnly(item, ["type"]);
  if (item.type === "message" || item.type === undefined) {
    return hasOnly(item, ["type", "role", "content", "phase", "status"]) &&
      ["user", "assistant", "system", "developer"].includes(item.role) &&
      (typeof item.content === "string" || (Array.isArray(item.content) && item.content.every(isInlineContent)));
  }
  if (item.type === "function_call") {
    return hasOnly(item, ["type", "call_id", "name", "arguments", "status"]) &&
      [item.call_id, item.name, item.arguments].every((value) => typeof value === "string");
  }
  if (item.type === "function_call_output") {
    return hasOnly(item, ["type", "call_id", "output", "status"]) && typeof item.call_id === "string" &&
      (typeof item.output === "string" || (Array.isArray(item.output) && item.output.every(isInlineContent)));
  }
  return isInlineContent(item);
}

function isSafeTool(tool, choice = false) {
  switch (tool?.type) {
    case "function":
      return hasOnly(tool, choice ? ["type", "name"] : ["type", "name", "description", "parameters", "strict", "defer_loading"]) &&
        typeof tool.name === "string";
    case "clock":
      return hasOnly(tool, ["type"]);
    case "web_search":
    case "web_search_preview":
    case "web_search_preview_2025_03_11":
      return hasOnly(tool, choice ? ["type"] : ["type", "filters", "search_context_size", "user_location", "external_web_access"]);
    default:
      return false;
  }
}

function validateData(body) {
  if (body.conversation != null || body.prompt != null) {
    return "Stored OpenAI conversations and prompts are not supported by this endpoint.";
  }
  if (Object.keys(body).some((field) => !CREATE_FIELDS.has(field))) {
    return "Unsupported native Responses request field.";
  }
  if (body.prompt_cache_options != null && !hasOnly(body.prompt_cache_options, ["mode", "prewarm", "ttl"])) {
    return "Stored OpenAI prompt cache response references are not supported by this endpoint.";
  }
  if (body.include != null && (!Array.isArray(body.include) || !body.include.every((value) => INCLUDABLE.has(value)))) {
    return "include must be an array of supported response fields.";
  }
  if (body.input !== undefined && typeof body.input !== "string" &&
      !(Array.isArray(body.input) && body.input.every(isInlineInput))) {
    return "Use inline text or media inputs and inline function calls; references to stored OpenAI items are not supported.";
  }
  if (body.tools !== undefined && (!Array.isArray(body.tools) || !body.tools.every((tool) => isSafeTool(tool)))) {
    return "Only function, clock, and web search tools are supported by this endpoint.";
  }
  if (body.tool_choice != null && !["auto", "none", "required"].includes(body.tool_choice) &&
      !isSafeTool(body.tool_choice, true) && !(hasOnly(body.tool_choice, ["type", "mode", "tools"]) &&
        body.tool_choice.type === "allowed_tools" && Array.isArray(body.tool_choice.tools) &&
        body.tool_choice.tools.every((tool) => isSafeTool(tool, true)))) {
    return "tool_choice must select a supported tool or mode.";
  }
  return null;
}

function parseBackgroundOptions(body, provider, model, auth) {
  if (!Object.hasOwn(body, "background_options")) return null;
  const options = body.background_options;
  if (body.background !== true || !hasOnly(options, ["completion_window", "continuation_id"])) {
    return "background_options requires background: true and supports only completion_window and continuation_id.";
  }
  const window = options.completion_window;
  if (Object.hasOwn(options, "completion_window") && (typeof window !== "string" || !window.trim())) {
    return "background_options.completion_window must be a non-empty string.";
  }
  if (provider === PROVIDER && window !== undefined && !["soonest", "2h", "8h"].includes(window)) {
    return 'background_options.completion_window must be "soonest", "2h", or "8h".';
  }
  if (provider === PROVIDER && (window === "2h" || window === "8h")) {
    if (!DISCOUNTED_MODELS.has(model)) return "This OpenAI model does not support discounted background completion windows.";
    if (body.stream === true || (body.service_tier != null && !["default", "auto"].includes(body.service_tier))) {
      return "Discounted completion windows require non-streaming Standard processing (service_tier: default or auto).";
    }
  }
  if (Object.hasOwn(options, "continuation_id")) {
    if (typeof options.continuation_id !== "string" || options.continuation_id.length === 0) {
      return "background_options.continuation_id must be a non-empty string.";
    }
    // OpenAI uses this as a priority group in the shared upstream project.
    options.continuation_id = createHash("sha256").update(JSON.stringify([auth.key.id, options.continuation_id])).digest("hex");
  }
  return null;
}

function isNativeResponse(result, provider) {
  return result?.object === "response" && isNativeId(result.id, provider) && RESPONSE_STATUS.has(result.status);
}

function rewriteResponse(result, row) {
  // Only validated, locally owned responses are eligible for settlement.
  if (!isNativeResponse(result, row.provider) || result.id !== row.upstreamId) return false;
  result.id = row.id;
  if (result.previous_response_id != null) result.previous_response_id = row.metadata.previousId ?? null;
  if (isObject(result.background_options)) delete result.background_options.continuation_id;
  if (result.error != null) result.error = { code: "server_error", message: "The upstream response failed." };
  return true;
}

async function upstreamJson(upstream) {
  try {
    return await upstream.json();
  } catch {
    return null;
  }
}

// Split on SSE line boundaries, including CRLF split across network chunks.
// A full event (not a fetch chunk) is the unit of JSON parsing and rewriting.
async function* readEventLines(reader) {
  const decoder = new TextDecoder();
  let pending = "";
  let skipLf = false;
  while (true) {
    const { value, done } = await reader.read();
    const text = decoder.decode(value, { stream: !done });
    if (text.length > 0) {
      let start = skipLf && text.startsWith("\n") ? 1 : 0;
      skipLf = false;
      for (let end = start; end < text.length; end++) {
        const ch = text.charCodeAt(end);
        if (ch !== 10 && ch !== 13) continue;
        yield pending + text.slice(start, end);
        pending = "";
        if (ch === 13) {
          if (text.charCodeAt(end + 1) === 10) end++;
          else if (end + 1 === text.length) skipLf = true;
        }
        start = end + 1;
      }
      pending += text.slice(start);
    }
    if (done) return;
  }
}

const STREAM_ERROR = 'event: error\ndata: {"type":"error","code":"server_error","message":"The upstream response stream failed."}\n\n';

async function* rewriteEvents(reader, identify, row, provider, key) {
  let type = "";
  let id = "";
  let retry = "";
  let comment = false;
  let data = [];
  for await (const line of readEventLines(reader)) {
    if (line) {
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") data.push(value);
      else if (field === "event") type = value;
      else if (field === "id" && !value.includes("\0")) id = value;
      else if (field === "retry" && /^\d+$/.test(value)) retry = `retry: ${value}\n`;
      else if (colon === 0) comment = true;
      continue;
    }

    if (data.length === 0) {
      if (comment || retry) yield `${comment ? ":\n" : ""}${retry}\n`;
    } else {
      let payload = data.join("\n");
      if (payload !== "[DONE]") {
        const event = JSON.parse(payload);
        if (!isObject(event)) throw new Error(INVALID_UPSTREAM);
        if (event.type === "error" || type === "error") {
          yield STREAM_ERROR;
          return;
        }
        if (event.response != null) {
          if (!row) {
            if (!isNativeResponse(event.response, provider)) {
              throw new Error(INVALID_UPSTREAM);
            }
            row = await identify(event.response.id);
          }
          if (!rewriteResponse(event.response, row)) throw new Error(INVALID_UPSTREAM);
          await debitAsyncResponse(key, row, event.response);
        }
        if (!row) throw new Error(INVALID_UPSTREAM);
        if (event.response_id != null) {
          if (event.response_id !== row.upstreamId) throw new Error(INVALID_UPSTREAM);
          event.response_id = row.id;
        }
        payload = JSON.stringify(event);
      } else if (!row) {
        throw new Error(INVALID_UPSTREAM);
      }
      const cursor = id && (id === row.upstreamId ? row.id : /^\d+$/.test(id) ? id : "");
      yield `${type ? `event: ${type}\n` : ""}${cursor ? `id: ${cursor}\n` : ""}${retry}data: ${payload}\n\n`;
    }
    type = id = retry = "";
    comment = false;
    data = [];
  }
  if (!row) throw new Error(INVALID_UPSTREAM);
}

function streamResponse(upstream, identify, row, provider, key) {
  const reader = upstream.body.getReader();
  const events = rewriteEvents(reader, identify, row, provider, key);
  const encoder = new TextEncoder();
  const abort = () => reader.cancel().catch(() => {});
  let canceled = false;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await events.next();
        if (canceled) return;
        if (!done) {
          controller.enqueue(encoder.encode(value));
          return;
        }
      } catch {
        if (canceled) return;
        controller.enqueue(encoder.encode(STREAM_ERROR));
      }
      controller.close();
      await abort();
    },
    async cancel() {
      canceled = true;
      await abort();
      await events.return();
    },
  });
  return new Response(stream, { status: upstream.status, headers: STREAM_HEADERS });
}

async function deliverResponse(key, upstream, stream, identify, row, provider = row?.provider) {
  if (!upstream.ok) return upstream;
  if (stream) {
    if (upstream.body && /^text\/event-stream(?:\s*;|$)/i.test(upstream.headers.get("content-type") || "")) {
      return streamResponse(upstream, identify, row, provider, key);
    }
    await upstream.body?.cancel();
    return asyncError(502, INVALID_UPSTREAM);
  }
  const result = await upstreamJson(upstream);
  if (!row) {
    if (!isNativeResponse(result, provider)) return asyncError(502, INVALID_UPSTREAM);
    try {
      row = await identify(result.id);
    } catch {
      return asyncError(502, "The response could not be registered with the gateway.");
    }
  }
  if (!rewriteResponse(result, row)) return asyncError(502, INVALID_UPSTREAM);
  await debitAsyncResponse(key, row, result);
  return asyncJson(result, upstream.status);
}

// Returning null leaves the regular Responses handler in charge.
export async function maybeCreateAsyncResponse(request, body) {
  const persistent = hasAstraPersistence(body);
  // Explicit Codex targets use the ordinary OAuth route and key checks.
  // Bare public Astra keeps its existing routing.
  const requestedModel = typeof body.model === "string" ? body.model.trim() : null;
  if (persistent && requestedModel && !DISCOUNTED_MODELS.has(requestedModel)) {
    const requested = await getModelInfo(requestedModel);
    if (requested?.provider === "codex") {
      const invalid = validateCodexAstraPersistence(body, getModelUpstreamId("cx", requested.model)) || validateData(body);
      return invalid ? asyncError(400, invalid) : null;
    }
  }
  const continuation = isLocalId(body.previous_response_id);
  const optionsSet = Object.hasOwn(body, "background_options");
  if (body.background !== true && !persistent && !continuation) {
    return optionsSet ? asyncError(400, "background_options requires background: true.") : null;
  }

  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  if (body.background != null && typeof body.background !== "boolean") return asyncError(400, "background must be a boolean.");
  if (body.stream != null && typeof body.stream !== "boolean") return asyncError(400, "stream must be a boolean.");
  if (body.previous_response_id != null && !continuation) return asyncError(400, "previous_response_id must identify an owned 9Router response.");
  const invalidData = validateData(body);
  if (invalidData) return asyncError(400, invalidData);

  const previous = continuation ? await loadAsyncResource(auth, KIND, body.previous_response_id) : null;
  if (previous instanceof Response) return previous;
  if (body.model !== undefined && (typeof body.model !== "string" || !body.model.trim())) {
    return asyncError(400, "A Responses model is required.");
  }
  const requested = body.model?.trim();
  if (!requested && !previous) return asyncError(400, "A Responses model is required.");
  // Bare models documented for the public background API may normally resolve to Codex.
  const { provider, model } = !requested
    ? { provider: previous.provider, model: previous.metadata.model }
    : DISCOUNTED_MODELS.has(requested)
      ? { provider: PROVIDER, model: requested }
      : await getModelInfo(requested);
  const compatible = isOpenAICompatibleProvider(provider);
  if ((!compatible && provider !== PROVIDER && provider !== "sail") || !model) return asyncError(400, "This operation requires OpenAI, Sail or an OpenAI-compatible Responses provider.");
  if (provider === "sail") {
    const invalid = sailTierError(model, body, true);
    if (invalid) return asyncError(400, invalid);
    if (getModelMeta(provider, model)?.kind === "async") body.service_tier = "flex";
  }
  if (previous && previous.provider !== provider) return asyncError(400, "The previous response belongs to a different provider.");
  if (persistent) {
    if (provider !== PROVIDER) return asyncError(400, "Astra persistent reasoning requires the public OpenAI API.");
    const invalidPersistence = validateAstraPersistence(body, model);
    if (invalidPersistence) return asyncError(400, invalidPersistence);
    if (!Object.hasOwn(body, "background")) body.background = true;
  }
  const invalidOptions = parseBackgroundOptions(body, provider, model, auth);
  if (invalidOptions) return asyncError(400, invalidOptions);
  const group = body.background_options?.continuation_id;
  const groupRecord = group && (await listAsyncResources(auth, KIND)).find((item) =>
    item.provider === provider && item.metadata.group === group && item.metadata.model === model);
  if (previous && groupRecord && (previous.connectionId !== groupRecord.connectionId ||
      previous.credentialDigest !== groupRecord.credentialDigest)) {
    return asyncError(409, "The previous response and background continuation group use different upstream connections.");
  }

  const pinned = previous || groupRecord;
  let connection;
  if (pinned) {
    const denied = await authorizeAsyncSubmission(auth, provider, model);
    if (denied) return denied;
    connection = await asyncResourceConnection(pinned);
  } else {
    connection = await selectAsyncConnection(auth, provider, model);
  }
  if (connection instanceof Response) return connection;
  if (usesResponsesCompaction(body)) {
    const invalid = compactionError(body, provider, model, connection, await getSettings());
    if (invalid) return asyncError(400, invalid);
  }
  if (compatible) {
    if (resolveOpenAICompatibleApiType(provider, connection) !== "responses") {
      return asyncError(400, "Configure the OpenAI-compatible provider to use the Responses API.");
    }
    const defaultTier = connection.providerSpecificData?.customBody?.service_tier;
    if (body.background === true && !Object.hasOwn(body, "service_tier") && typeof defaultTier === "string" && defaultTier.trim()) {
      body.service_tier = defaultTier;
    }
  }
  body.model = model;
  if (previous) body.previous_response_id = previous.upstreamId;

  const stream = body.stream === true;
  const upstream = await requestAsyncUpstream(request, connection, "/responses", {
    method: "POST", body, headers: { accept: stream ? "text/event-stream" : "application/json" },
  });
  const identify = (id) => saveAsyncResource(auth, KIND, connection, id, {
    model, ...(previous && { previousId: previous.id }), ...(group && { group }),
    ...(provider === "sail" && { serviceTier: body.service_tier }),
  });
  return deliverResponse(auth.key, upstream, stream, identify, null, provider);
}

function parseRetrieveQuery(request) {
  const query = new URLSearchParams();
  for (const [name, value] of new URL(request.url).searchParams) {
    if (name === "key") continue;
    if (name === "include" || name === "include[]") {
      if (!INCLUDABLE.has(value)) return asyncError(400, "Invalid include value.");
      query.append("include[]", value);
      continue;
    }
    if (query.has(name)) return asyncError(400, "Retrieval query options must not be repeated.");
    if (name === "stream" || name === "include_obfuscation") {
      if (value !== "true" && value !== "false") return asyncError(400, "Stream query options must be true or false.");
    } else if (name === "starting_after") {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return asyncError(400, "starting_after must be a non-negative integer.");
    } else {
      return asyncError(400, "Unsupported retrieval query option.");
    }
    query.set(name, value);
  }
  if (query.get("stream") !== "true" && (query.has("starting_after") || query.has("include_obfuscation"))) {
    return asyncError(400, "starting_after and include_obfuscation require stream=true.");
  }
  return query;
}

export async function handleAsyncResponse(request, id, method) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const row = await loadAsyncResource(auth, KIND, id);
  if (row instanceof Response) return row;
  if (row.provider === "sail" && (method !== "GET" || new URL(request.url).search)) {
    return asyncError(400, "Sail supports polling by ID only, without query options, cancellation or deletion.");
  }
  const connection = await asyncResourceConnection(row);
  if (connection instanceof Response) return connection;

  let path = `/responses/${encodeURIComponent(row.upstreamId)}`;
  let stream = false;
  if (method === "GET") {
    const query = parseRetrieveQuery(request);
    if (query instanceof Response) return query;
    stream = query.get("stream") === "true";
    if (query.size) path += `?${query}`;
  } else if (method === "POST") {
    path += "/cancel";
  }
  const upstream = await requestAsyncUpstream(request, connection, path, {
    method, headers: { accept: stream ? "text/event-stream" : "application/json" },
  });
  if (method !== "DELETE" || !upstream.ok) return deliverResponse(auth.key, upstream, stream, null, row);

  const result = await upstreamJson(upstream);
  if (result?.id !== row.upstreamId || result.object !== "response.deleted" || result.deleted !== true) {
    return asyncError(502, INVALID_UPSTREAM);
  }
  await deleteAsyncResource(auth, KIND, row.id);
  return asyncJson({ id: row.id, object: "response.deleted", deleted: true }, upstream.status);
}
