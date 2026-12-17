import { sailTierInfo } from "open-sse/config/sail.js";
import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { AI_PROVIDERS, ALIAS_TO_ID } from "@/shared/constants/providers";
import { getModelKind } from "@/shared/constants/models";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";

const KIND_ENDPOINT = {
  llm: "/v1/chat/completions",
  image: "/v1/images/generations",
  tts: "/v1/audio/speech",
  stt: "/v1/audio/transcriptions",
  embedding: "/v1/embeddings",
  rerank: "/v1/rerank",
  parse: "/v1/parse",
  systemone: "/v1/systemone",
  video: "/v1/videos/generations",
  imageToText: "/v1/chat/completions",
  webSearch: "/v1/search",
  webFetch: "/v1/web/fetch",
};

const TTS_VOICES_API = new Set(["elevenlabs", "edge-tts", "deepgram", "inworld", "local-device"]);

function buildInfo({ alias, providerId, model, kind, providerInfo }) {
  const out = {
    id: `${alias}/${model.id}`,
    name: model.name || model.id,
    kind,
    owned_by: alias,
    endpoint: KIND_ENDPOINT[kind] || null,
  };
  if (providerId === "sail" && model.serviceTiers) Object.assign(out, sailTierInfo(model, kind === "async"));
  if (model.params) out.params = model.params;
  if (model.capabilities) out.capabilities = model.capabilities;
  if (model.options) out.options = model.options;
  if (model.dimensions) out.dimensions = model.dimensions;
  if (model.contextWindow) out.contextWindow = model.contextWindow;
  if (kind === "tts" && TTS_VOICES_API.has(providerId)) {
    out.voicesUrl = `/v1/audio/voices?provider=${providerId}`;
  }
  if (kind === "webSearch" && providerInfo?.searchConfig) {
    const cfg = providerInfo.searchConfig;
    if (cfg.searchTypes) out.searchTypes = cfg.searchTypes;
    if (cfg.modes) out.modes = cfg.modes;
    if (cfg.maxMaxResults) out.maxResults = cfg.maxMaxResults;
    if (cfg.requiredOptions) out.required = cfg.requiredOptions;
  }
  if (kind === "webFetch" && providerInfo?.fetchConfig?.formats) out.formats = providerInfo.fetchConfig.formats;
  return out;
}

// id format: "{alias}/{modelId}" - alias may also be providerId
// requestedKind: optional, disambiguates duplicate ids across kinds (e.g. gemini-2.5-pro llm vs stt)
function lookup(fullId, requestedKind) {
  if (!fullId || !fullId.includes("/")) return null;
  const slash = fullId.indexOf("/");
  const alias = fullId.slice(0, slash);
  const modelId = fullId.slice(slash + 1);
  const providerId = ALIAS_TO_ID[alias] || alias;
  const providerInfo = AI_PROVIDERS[providerId];

  // PROVIDER_MODELS lookup (by alias key, fallback to providerId)
  const list = PROVIDER_MODELS[alias] || PROVIDER_MODELS[PROVIDER_ID_TO_ALIAS[providerId] || providerId] || [];
  const m = requestedKind
    ? list.find((x) => x.id === modelId && (getModelKind(x, "llm") === requestedKind ||
      (requestedKind === "async" && x.serviceTiers?.includes("flex"))))
    : list.find((x) => x.id === modelId);
  if (m) {
    const kind = requestedKind || getModelKind(m, "llm");
    return buildInfo({ alias, providerId, model: m, kind, providerInfo });
  }

  // Web search/fetch — virtual model id "search" / "fetch"
  if (modelId === "search" && providerInfo?.searchConfig) {
    return buildInfo({
      alias, providerId, kind: "webSearch", providerInfo,
      model: { id: "search", name: `${providerInfo.name} Search`, params: providerInfo.searchConfig.params || ["query", "max_results", "country", "language", "time_range", "domain_filter", "search_type"] },
    });
  }
  if (modelId === "fetch" && providerInfo?.fetchConfig) {
    return buildInfo({
      alias, providerId, kind: "webFetch", providerInfo,
      model: { id: "fetch", name: `${providerInfo.name} Fetch`, params: ["url", "format", "max_characters"] },
    });
  }
  return null;
}

export async function OPTIONS() {
  return new Response(null, {
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" },
  });
}

// GET /v1/models/info?id={alias}/{modelId} — metadata for a single model
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  const kind = searchParams.get("kind");
  if (!id) {
    return Response.json(
      { error: { message: "Missing required query param: id (e.g. ?id=openai/dall-e-3)", type: "invalid_request_error" } },
      { status: 400, headers: { "Access-Control-Allow-Origin": "*" } },
    );
  }
  let info = lookup(id, kind);
  const provider = id.split("/", 1)[0];
  const nano = NANO_GPT_PROVIDERS.includes(provider);
  const documentKind = (kind === "parse" || kind === "rerank") && AI_PROVIDERS[provider]?.serviceKinds?.includes(kind);
  if (!info && (nano || documentKind || (provider === "inference-net" && (!kind || kind === "systemone" || kind === "embedding")))) {
    const { buildModelsList } = await import("../route.js");
    const { getKeyAccessContext, filterModelsListForKey } = await import("@/sse/services/keyAccess.js");
    const kinds = kind ? [kind] : nano ? AI_PROVIDERS[provider].serviceKinds.filter(value => value !== "batch") : ["systemone", "embedding"];
    const models = await buildModelsList(kinds);
    const match = models.find(model => model.id === id);
    if (match) {
      [info] = await filterModelsListForKey(await getKeyAccessContext(request), [match]);
      if (nano && info) info.endpoint = KIND_ENDPOINT[info.kind || "llm"];
    }
  }
  if (!info) {
    return Response.json(
      { error: { message: `Model not found: ${id}`, type: "not_found" } },
      { status: 404, headers: { "Access-Control-Allow-Origin": "*" } },
    );
  }
  return Response.json(info, { headers: { "Access-Control-Allow-Origin": "*" } });
}
