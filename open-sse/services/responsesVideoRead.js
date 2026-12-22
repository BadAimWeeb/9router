import { RESPONSES_ITEM } from "../translator/schema/blocks.js";
import { isVideoReadTool, VIDEO_READ } from "../translator/schema/videoRead.js";

const FRAME_URL = /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}(?![\s\S])/i;
const AUDIO_URL = /^data:audio\/(?:wav|x-wav|m4a|x-m4a|mp4);base64,[A-Za-z0-9+/]+={0,2}(?![\s\S])/i;
const validVideoId = value => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 64;
const inline = (value, pattern) => typeof value === "string" && (value.length - value.indexOf(",") - 1) % 4 === 0 && pattern.test(value);
export const isInlineVideoFrame = value => inline(value, FRAME_URL);
export const isInlineVideoAudio = value => inline(value, AUDIO_URL);
const time = value => Number.isFinite(value) && value >= 0;
const dimension = value => Number.isSafeInteger(value) && value > 0;
const hasHostedTool = tools => Array.isArray(tools) && tools.some(tool =>
  isVideoReadTool(tool) && tool.execution !== VIDEO_READ.CLIENT);
const hasHostedChoice = choice => isVideoReadTool(choice) && choice.execution != null && choice.execution !== VIDEO_READ.CLIENT;

function validOutput(item) {
  if (item.execution !== VIDEO_READ.CLIENT || typeof item.call_id !== "string" || !item.call_id) return false;
  const { output } = item;
  if (item.type === VIDEO_READ.READ_OUTPUT && item.status !== "completed") return false;
  if (typeof output === "string") return true;
  if (!output || typeof output !== "object" || Array.isArray(output)) return false;
  if (item.type === VIDEO_READ.METADATA_OUTPUT) {
    return time(output.duration_seconds) && dimension(output.width) && dimension(output.height) &&
      (output.source_fps == null || time(output.source_fps)) && typeof output.has_audio === "boolean";
  }
  let previous = -1;
  if (output.frames != null && (!Array.isArray(output.frames) || output.frames.some(frame => {
    if (!time(frame?.timestamp_seconds) || frame.timestamp_seconds <= previous || !isInlineVideoFrame(frame.image_url)) return true;
    previous = frame.timestamp_seconds;
    return false;
  }))) return false;
  if (output.audio != null && (!time(output.audio.start_seconds) || !isInlineVideoAudio(output.audio.audio_url))) return false;
  return Boolean(output.frames?.length || output.audio);
}

export function clientVideoReadError(body) {
  if ((body.store != null && body.store !== false) || (body.background != null && body.background !== false) ||
      body.background_options != null || body.previous_response_id != null || body.conversation != null || body.prompt != null) {
    return "Client video reads require stateless Responses. Replay inline history with store: false.";
  }
  if (body.include != null && (!Array.isArray(body.include) || body.include.some(value => typeof value !== "string"))) {
    return "Client video reads require an array of include fields when provided.";
  }
  if (hasHostedTool(body.tools) || hasHostedChoice(body.tool_choice) ||
      (Array.isArray(body.tool_choice?.tools) && body.tool_choice.tools.some(hasHostedChoice))) {
    return "Only client execution is supported for video_read.";
  }
  if (!Array.isArray(body.input)) return "Client video reads require an inline Responses input array.";
  for (const item of body.input) {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && hasHostedTool(item.tools)) {
      return "Only client execution is supported for video_read.";
    }
    if (item?.type === VIDEO_READ.METADATA_CALL || item?.type === VIDEO_READ.READ_CALL) {
      if ((item.execution != null && item.execution !== VIDEO_READ.CLIENT) || item.file_id != null || !validVideoId(item.video_id)) {
        return "Replay client video calls with a video_id, not a hosted file reference.";
      }
    }
    if ((item?.type === VIDEO_READ.METADATA_OUTPUT || item?.type === VIDEO_READ.READ_OUTPUT) && !validOutput(item)) {
      return "Return client video results with matching call IDs and inline video metadata, frames, audio, or a diagnostic.";
    }
    if (item?.type === VIDEO_READ.REFERENCE) return "Put video references in a user message's content.";
    if (!Array.isArray(item?.content)) continue;
    for (const part of item.content) {
      if (part?.type === VIDEO_READ.REFERENCE &&
          (item.role !== "user" || part.execution !== VIDEO_READ.CLIENT || part.file_id != null || !validVideoId(part.video_id))) {
        return "Use a user input_video_reference with execution: client and a video_id, not a hosted file.";
      }
    }
  }
  return null;
}
