import { getModelUpstreamId, PROVIDER_ID_TO_ALIAS } from "../config/providerModels.js";
import { stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";
import { FORMATS } from "../translator/formats.js";
import { VIDEO_READ } from "../translator/schema/videoRead.js";

const ASTRA = "gpt-6.3-astra";
const CLIENT_VIDEO_READ = Object.freeze({
  protocol: FORMATS.OPENAI_RESPONSES,
  endpoint: "/v1/responses",
  execution: Object.freeze([VIDEO_READ.CLIENT]),
});

export function modelVideoRead(provider, model) {
  if ((provider !== "openai" && provider !== "codex") || !model) return;
  const upstreamModel = getModelUpstreamId(PROVIDER_ID_TO_ALIAS[provider] || provider, stripThinkingSuffix(model));
  if (upstreamModel === ASTRA) return CLIENT_VIDEO_READ;
}
