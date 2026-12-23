import { RESPONSES_ITEM } from "./blocks.js";

export const VIDEO_READ = Object.freeze({
  TOOL: "video_read",
  REFERENCE: "input_video_reference",
  METADATA_CALL: "video_metadata_call",
  READ_CALL: "video_read_call",
  METADATA_OUTPUT: "video_metadata_call_output",
  READ_OUTPUT: "video_read_call_output",
  CLIENT: "client",
  SERVER: "server",
});

const INPUT_TYPES = new Set([
  VIDEO_READ.REFERENCE, VIDEO_READ.METADATA_CALL, VIDEO_READ.READ_CALL, VIDEO_READ.METADATA_OUTPUT, VIDEO_READ.READ_OUTPUT,
]);

export const isVideoReadTool = tool => tool?.type === VIDEO_READ.TOOL;

export function usesVideoRead(body) {
  return isVideoReadTool(body?.tool_choice) ||
    (Array.isArray(body?.tool_choice?.tools) && body.tool_choice.tools.some(isVideoReadTool)) ||
    (Array.isArray(body?.tools) && body.tools.some(isVideoReadTool)) ||
    (Array.isArray(body?.input) && body.input.some(item => INPUT_TYPES.has(item?.type) ||
      (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools) && item.tools.some(isVideoReadTool)) ||
      (Array.isArray(item?.content) && item.content.some(part => INPUT_TYPES.has(part?.type)))));
}
