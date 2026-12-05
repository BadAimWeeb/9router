const IMAGE_BLOCK_TYPES = new Set(["image", "image_url", "input_image"]);

export function hasEnabledTools(body) {
  const source = body?.request && typeof body.request === "object" ? { ...body.request, ...body } : body;
  const toolChoice = source?.tool_choice;
  if (toolChoice === "none" || toolChoice?.type === "none") return false;
  const functionCallingMode = source?.toolConfig?.functionCallingConfig?.mode
    || source?.tool_config?.function_calling_config?.mode;
  if (typeof functionCallingMode === "string" && functionCallingMode.toUpperCase() === "NONE") return false;
  if (Array.isArray(source?.tools) && source.tools.length > 0) return true;
  return Array.isArray(source?.input) && source.input.some((item) =>
    item?.type === "additional_tools" && Array.isArray(item.tools) && item.tools.length > 0
  );
}

function contentHasImages(value) {
  if (typeof value === "string") return value.includes("data:image/");
  if (Array.isArray(value)) return value.some(contentHasImages);
  if (!value || typeof value !== "object") return false;
  if (IMAGE_BLOCK_TYPES.has(value.type) || value.image_url || value.image) return true;
  if (Array.isArray(value.images) && value.images.length > 0) return true;
  const media = value.inline_data || value.inlineData || value.file_data || value.fileData;
  if (typeof media?.mime_type === "string" && media.mime_type.startsWith("image/")) return true;
  if (typeof media?.mimeType === "string" && media.mimeType.startsWith("image/")) return true;
  const attachments = value.experimental_attachments || value.attachments;
  if (Array.isArray(attachments) && attachments.some((attachment) =>
    (typeof attachment?.contentType === "string" && attachment.contentType.startsWith("image/"))
    || (typeof attachment?.mediaType === "string" && attachment.mediaType.startsWith("image/"))
    || contentHasImages(attachment)
  )) return true;
  return contentHasImages(value.content) || contentHasImages(value.parts);
}

export function conversationHasImages(body) {
  if (!body || typeof body !== "object") return false;
  return contentHasImages(body.messages)
    || contentHasImages(body.input)
    || contentHasImages(body.contents)
    || contentHasImages(body.request?.contents);
}

export function requiresVisionWithTools(body) {
  return hasEnabledTools(body) && conversationHasImages(body);
}

export function mixedModalityErrorMessage(provider, model, upstreamProvider) {
  const route = `${provider}/${model}${upstreamProvider ? `[${upstreamProvider}]` : ""}`;
  return `Route ${route} does not reliably support images with enabled tools. Disable tools by removing them or setting tool_choice to "none", or switch to a route that supports both.`;
}
