// NanoGPT embeddings (OpenAI-compatible /api/v1/embeddings).
// Embeddings never draw on a Pro subscription: all 21 catalog models are
// balance-billed, so only NanoGPT Pay-As-You-Go dispatches here. Pro rejects
// before any catalog, account or inference request.
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { nanoGptMediaModel, resolveNanoGptMediaModels } from "../../services/nanogptModels.js";
import { validateNanoGptKey } from "../../services/usage/nanogpt.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

const MAX_INPUTS = 2048;
const FORMATS = new Set(["float", "base64"]);

function fail(message, status) {
  throw Object.assign(new Error(message), { status });
}

async function readJson(response) {
  try {
    return JSON.parse(await response.text());
  } catch {
    return null;
  }
}

function embeddingRate(listed) {
  if (listed?.currency !== "USD") return null;
  if (listed.unit !== undefined && listed.unit !== "per_million_tokens") return null;
  return Number.isFinite(listed.per_million_tokens) && listed.per_million_tokens >= 0
    ? listed.per_million_tokens : null;
}

function tokenCount(usage) {
  const value = usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.total_tokens;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export default function createNanoGptEmbeddingAdapter(provider) {
  const paid = provider === "nanogpt-payg";
  return {
    useExecutor: true,
    validate(model, body) {
      const fields = {};
      if (typeof model !== "string" || !model.trim()) fields.model = "Embedding model is required";
      const input = body?.input;
      const validInput = typeof input === "string" ||
        (Array.isArray(input) && input.length > 0 && input.length <= MAX_INPUTS && input.every((item) => typeof item === "string"));
      if (!validInput) fields.input = `input must be a string or an array of 1 to ${MAX_INPUTS} strings`;
      if (body?.encoding_format !== undefined && !FORMATS.has(body.encoding_format)) {
        fields.encoding_format = "Use float or base64";
      }
      if (body?.dimensions !== undefined && (!Number.isSafeInteger(body.dimensions) || body.dimensions <= 0)) {
        fields.dimensions = "Expected a positive integer";
      }
      if (body?.stream) fields.stream = "Embeddings do not stream";
      return Object.keys(fields).length ? fields : null;
    },
    async executeViaExecutor(model, body, credentials, _log, signal) {
      if (!paid) fail("NanoGPT Pro does not support embeddings. Use NanoGPT Pay-As-You-Go, which bills your balance.", 400);
      const apiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";
      if (!apiKey) fail("NanoGPT API key required.", 401);
      const proxy = credentials?.providerSpecificData || null;

      let catalog;
      try {
        catalog = await resolveNanoGptMediaModels(provider, "embedding", { proxyOptions: proxy });
      } catch {
        fail("Could not verify NanoGPT embedding model availability. No embedding request was sent.", 503);
      }
      const entry = catalog.models.find((item) => item.id === model);
      if (!entry) fail("Model is not in the NanoGPT Pay-As-You-Go embedding catalog.", 400);
      if (body.dimensions !== undefined && entry.supportsDimensions === false) {
        fail(`Model ${model} does not support dimensions.`, 400);
      }
      await validateNanoGptKey(provider, apiKey, proxy, { model, signal });

      // Ordinary OpenAI-compatible fields only. Compute the save/estimate flags
      // ourselves; client provider selection and billing overrides never pass.
      const request = {
        model,
        input: body.input,
        encoding_format: body.encoding_format || "float",
      };
      if (body.dimensions !== undefined) request.dimensions = body.dimensions;
      if (paid) request.billing_mode = "paygo";

      let response;
      try {
        const timeout = AbortSignal.timeout(60_000);
        response = await proxyAwareFetch(PROVIDER_MEDIA[provider].embeddingConfig.baseUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(request),
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        }, proxy);
      } catch (error) {
        if (signal?.aborted) throw error;
        fail("NanoGPT embedding request failed.", 502);
      }
      const data = await readJson(response);
      if (!response.ok) {
        fail(data?.error?.message || data?.message || `NanoGPT embeddings failed (HTTP ${response.status}).`, response.status);
      }
      if (!Array.isArray(data?.data)) fail("NanoGPT returned an invalid embeddings response.", 502);
      return data;
    },
    normalize(responseBody, model) {
      if (!Array.isArray(responseBody?.data)) throw new Error("missing embedding data");
      const tokens = tokenCount(responseBody.usage);
      const usage = {};
      if (tokens !== null) {
        usage.prompt_tokens = tokens;
        usage.total_tokens = tokens;
        const rate = embeddingRate(nanoGptMediaModel(provider, "embedding", model)?.listedPricing);
        if (rate !== null) {
          usage.cost = tokens * rate / 1_000_000;
          usage.cost_source = "estimate";
        }
      }
      return {
        object: "list",
        data: responseBody.data,
        model: typeof responseBody.model === "string" ? responseBody.model : model,
        ...(Object.keys(usage).length ? { usage } : {}),
      };
    },
  };
}
