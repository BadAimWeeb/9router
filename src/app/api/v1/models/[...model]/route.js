import { buildModelsList } from "../route.js";
import { getKeyAccessContext, filterModelsListForKey } from "@/sse/services/keyAccess.js";
import { getModelInfo } from "@/sse/services/model.js";
import { getModelMeta } from "open-sse/config/providerModels.js";
import { supportsOmpVideoModel } from "../../omp-runners/videos/adapter.js";
import { authenticateAsync } from "@/sse/services/asyncProvider.js";

// URL slug → service kind(s). `web` covers both webSearch and webFetch.
const KIND_SLUG_MAP = {
  "image": ["image"],
  "tts": ["tts"],
  "stt": ["stt"],
  "realtime": ["realtime"],
  "systemone": ["systemone"],
  "async": ["async"],
  "video": ["video"],
  "embedding": ["embedding"],
  "rerank": ["rerank"],
  "parse": ["parse"],
  "image-to-text": ["imageToText"],
  "web": ["webSearch", "webFetch"],
};

// Dedicated runner metadata understood by omp's OpenAI model-list discovery.
const OMP_MEDIA_OUTPUTS = new Map([["image", "image"], ["tts", "speech"], ["stt", "transcription"], ["embedding", "embedding"]]);

// omp judges send System One `questions`; extraction models need `fields` instead.
async function ompJudges(rows) {
  const targets = await Promise.all(rows.map(row => getModelInfo(row.id)));
  return rows.filter((_, i) => getModelMeta(targets[i].provider, targets[i].model)?.payloadShape !== "fields");
}

const LLM_KIND = "llm";

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
  });
}

function json(data, options = {}) {
  return Response.json(data, {
    ...options,
    headers: {
      "Access-Control-Allow-Origin": "*",
      ...options.headers,
    },
  });
}

/**
 * GET /v1/models/{kind} - OpenAI-compatible models list filtered by capability.
 * GET /v1/models/{provider}/{model} - OpenAI-compatible single model lookup.
 * Supported kinds: image, video, tts, stt, realtime, systemone, embedding, rerank, parse, image-to-text, web.
 */
export async function GET(request, { params }) {
  try {
    const { model } = await params;
    const path = Array.isArray(model) ? model : [model];
    const identifier = path.filter(Boolean).join("/");
    const ompMedia = identifier === "omp-media";
    const ompJudge = identifier === "omp-judge";
    const ompVideo = identifier === "omp-video";
    const kind = ompJudge ? "systemone" : ompVideo ? "video" : identifier;
    const kindFilter = path.length === 1 ? (ompMedia ? [...OMP_MEDIA_OUTPUTS.keys()] : KIND_SLUG_MAP[kind]) : null;
    if (ompVideo && kindFilter) {
      const auth = await authenticateAsync(request);
      if (auth instanceof Response) return auth;
    }
    const keyAccess = await getKeyAccessContext(request);

    if (kindFilter) {
      const data = await filterModelsListForKey(keyAccess, await buildModelsList(kindFilter, { includeKind: ompMedia }));
      if (ompMedia) return json({ object: "list", data: data.flatMap(model => {
        const output = OMP_MEDIA_OUTPUTS.get(model.kind);
        return output ? [{ ...model, output_modalities: [output] }] : [];
      }) });
      if (ompJudge) return json({ object: "list", data: await ompJudges(data) });
      if (ompVideo) {
        const targets = await Promise.all(data.map(row => getModelInfo(row.id)));
        return json({ object: "list", data: data.filter((_, i) => supportsOmpVideoModel(targets[i].provider, targets[i].model)) });
      }
      return json({ object: "list", data });
    }

    // Match the same LLM catalog exposed by GET /v1/models. A catch-all
    // parameter is required because provider-prefixed IDs contain a slash.
    const models = await filterModelsListForKey(keyAccess, await buildModelsList([LLM_KIND]));
    const matchedModel = models.find((candidate) => candidate.id === identifier);

    if (!matchedModel) {
      return json(
        {
          error: {
            message: `The model '${identifier}' does not exist or you do not have access to it.`,
            type: "invalid_request_error",
            code: "model_not_found",
          },
        },
        { status: 404 },
      );
    }

    return json(matchedModel);
  } catch (error) {
    console.log("Error fetching model:", error);
    return json(
      { error: { message: error.message, type: "server_error" } },
      { status: 500 },
    );
  }
}
