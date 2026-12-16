import { getModelMeta } from "./providerModels.js";

export function sailTierInfo(model, background = false) {
  const tiers = model.serviceTiers.filter(tier => background ? tier !== "asap" : tier !== "flex");
  return background
    ? { service_tiers: tiers, endpoint: "/v1/responses", background: true }
    : { service_tiers: tiers, background_service_tiers: model.serviceTiers.filter(tier => tier !== "asap") };
}

export function sailTierError(model, body, background) {
  const tier = body.service_tier;
  const meta = getModelMeta("sail", model);
  if (background) {
    if (body.stream) return "Sail background responses cannot stream. Poll the response ID instead.";
    if (body.previous_response_id || body.background_options) return "Sail does not support stored continuations or background_options.";
    if (tier != null && tier !== "flex" && tier !== "balanced") return "Sail background service_tier must be balanced or flex.";
  } else {
    if (tier === "flex" || meta?.kind === "async") return "Sail Flex requires POST /v1/responses with background: true.";
    if (tier != null && tier !== "asap" && tier !== "balanced") return "Sail foreground service_tier must be asap or balanced.";
    if (tier === "asap" && usesCustomTools(body)) return "Sail custom tools require balanced or background flex.";
  }
  if (tier && meta && !meta.serviceTiers.includes(tier)) return `This Sail model supports ${meta.serviceTiers.join(", ")} only.`;
  return null;
}

function usesCustomTools(body) {
  return Array.isArray(body?.tools) && body.tools.some(tool => tool?.type === "custom");
}

export function sailForegroundTier(body) {
  return body?.service_tier ?? (usesCustomTools(body) ? "balanced" : "asap");
}
