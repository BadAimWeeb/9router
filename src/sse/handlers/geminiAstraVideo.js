import { handleChat } from "./chat.js";
import { handleHostedVideo, hostedVideoAvailable } from "./hostedVideo.js";
import { hostedVideoOwner, withStagedHostedVideos } from "../services/hostedVideoFiles.js";
import { enforceKeyAccessResolved, extractClientApiKey, getKeyAccessContext } from "../services/keyAccess.js";
import { asyncError, asyncJson } from "../services/asyncProvider.js";
import { encodeDataUri } from "open-sse/translator/concerns/image.js";
import { geminiToOpenAIRequest } from "open-sse/translator/request/gemini-to-openai.js";
import { openaiToOpenAIResponsesRequest } from "open-sse/translator/request/openai-responses.js";
import { RESPONSES_ITEM } from "open-sse/translator/schema/blocks.js";
import { GEMINI_ROLE } from "open-sse/translator/schema/roles.js";
import { VIDEO_READ } from "open-sse/translator/schema/videoRead.js";

const FILE_MARKER_MIME = "application/vnd.9router.hosted-video-reference";

function toResponses(model, body, parts, files) {
  const references = new Map();
  const contents = Array.isArray(body.contents) ? body.contents : [];
  const normalized = { ...body, contents: contents.map(content => ({
    ...content, role: content?.role ?? GEMINI_ROLE.USER,
    parts: Array.isArray(content?.parts) ? content.parts.map(part => {
      const index = parts.get(part);
      if (index === undefined) return part;
      const id = files[index];
      references.set(encodeDataUri(FILE_MARKER_MIME, id), id);
      return { inlineData: { mimeType: FILE_MARKER_MIME, data: id } };
    }) : [],
  })) };
  if (Array.isArray(body.tools)) normalized.tools = body.tools.map(tool => ({ ...tool,
    functionDeclarations: (tool?.functionDeclarations ?? tool?.function_declarations)?.map(fn => ({ ...fn,
      parameters: fn.parameters ?? fn.parametersJsonSchema ?? fn.parameters_json_schema,
    })),
  }));
  const chat = geminiToOpenAIRequest(model, normalized, false);
  const responses = openaiToOpenAIResponsesRequest(model, chat, false);
  // Gemini sampling settings do not apply to Astra's reasoning transport.
  delete responses.temperature;
  delete responses.top_p;
  for (const item of responses.input) {
    if (!Array.isArray(item.content)) continue;
    item.content = item.content.map(part => {
      const file_id = references.get(part.image_url);
      return file_id ? { type: VIDEO_READ.REFERENCE, execution: VIDEO_READ.SERVER, file_id } : part;
    });
  }
  if (parts.size) (responses.tools ??= []).push({ type: VIDEO_READ.TOOL, execution: VIDEO_READ.SERVER });
  responses.stream = false;
  return responses;
}

function toGemini(body) {
  const parts = [];
  for (const item of body.output) {
    if (item.type === RESPONSES_ITEM.MESSAGE) {
      for (const part of item.content ?? []) {
        if (part.type === RESPONSES_ITEM.OUTPUT_TEXT) parts.push({ text: part.text });
        else if (part.type === "refusal") parts.push({ text: part.refusal });
      }
    } else if (item.type === RESPONSES_ITEM.FUNCTION_CALL) {
      const args = JSON.parse(item.arguments);
      parts.push({ functionCall: { id: item.call_id, name: item.name, args } });
    }
  }
  const usage = body.usage;
  return {
    candidates: [{ content: { role: GEMINI_ROLE.MODEL, parts }, index: 0,
      finishReason: body.incomplete_details?.reason === "max_output_tokens" ? "MAX_TOKENS" : "STOP" }],
    modelVersion: body.model,
    responseId: body.id,
    ...(usage && { usageMetadata: { promptTokenCount: usage.input_tokens ?? 0, candidatesTokenCount: usage.output_tokens ?? 0,
      totalTokenCount: usage.total_tokens ?? 0, cachedContentTokenCount: usage.input_tokens_details?.cached_tokens ?? 0,
      thoughtsTokenCount: usage.output_tokens_details?.reasoning_tokens ?? 0 } }),
  };
}

export async function handleGeminiAstraVideo(request, body, model, target, videoParts, stream) {
  let owner;
  if (videoParts.length) {
    owner = await hostedVideoOwner(request);
    if (typeof owner !== "string") return owner;
    if (!hostedVideoAvailable()) return asyncError(503, "Astra video requires FFmpeg and FFprobe on the gateway.");
    const denied = await enforceKeyAccessResolved(await getKeyAccessContext(request), model, target.provider, target.model);
    if (denied) return denied;
    if (videoParts.length > 4) return asyncError(400, "Astra accepts at most four inline videos per request.");
  }
  const parts = new Map();
  const encoded = [];
  for (const part of videoParts) {
    const metadata = part.videoMetadata ?? part.video_metadata;
    if (metadata?.startOffset != null || metadata?.start_offset != null || metadata?.endOffset != null || metadata?.end_offset != null) {
      return asyncError(400, "Astra does not accept Gemini video offsets. Trim the video before sending it.");
    }
    parts.set(part, encoded.length);
    encoded.push((part.inlineData ?? part.inline_data).data);
  }
  const url = new URL("/v1/responses", request.url);
  const headers = new Headers(request.headers);
  // Gemini permits the gateway key in the query; keep it off the internal URL.
  const key = extractClientApiKey(request);
  if (key) headers.set("Authorization", `Bearer ${key}`);
  const internal = new Request(url, { method: "POST", headers, signal: request.signal });
  const render = data => {
    let gemini;
    try { gemini = toGemini(data); }
    catch { return asyncError(502, "Astra returned a malformed response for the Gemini client."); }
    if (!stream) return asyncJson(gemini);
    // Internal read rounds are hidden; send the completed Gemini candidate as an SSE chunk.
    return new Response(`data: ${JSON.stringify(gemini)}\n\n`, { headers: {
      "Content-Type": "text/event-stream", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*",
    } });
  };
  if (!parts.size) {
    const reply = await handleChat(internal, null, toResponses(model, body, parts, []));
    if (!reply.ok) return reply;
    return render(await reply.json());
  }
  return withStagedHostedVideos(owner, encoded, request.signal, ids =>
    handleHostedVideo(internal, toResponses(model, body, parts, ids), handleChat, render));
}
