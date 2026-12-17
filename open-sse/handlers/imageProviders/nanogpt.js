// NanoGPT image generation (OpenAI-compatible /api/v1/images/generations).
// Pro and Pay-As-You-Go share the route; billing follows the key's policy, so
// both are checked before dispatch, like chat (see executors/nanogpt.js).
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { resolveNanoGptImageModels, nanoGptImagePrice } from "../../services/nanogptModels.js";
import { validateNanoGptKey } from "../../services/usage/nanogpt.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";

// Ordinary generation fields only. NanoGPT also accepts paid extensions
// (provider selection, billing overrides) that must never come from a client.
const FIELDS = ["prompt", "size", "response_format", "quality", "output_format", "output_compression", "background", "seed", "user"];

function fail(message, status) {
  throw Object.assign(new Error(message), { status });
}

export default function createNanoGptImageAdapter(provider) {
  const paid = provider === "nanogpt-payg";
  return {
    useExecutor: true,
    async executeViaExecutor(model, body, credentials) {
      const apiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";
      if (!apiKey) fail("NanoGPT API key required.", 401);
      const n = body.n ?? 1;
      if (!Number.isSafeInteger(n) || n < 1) fail("n must be a positive integer.", 400);
      const proxyOptions = credentials.providerSpecificData;

      let catalog;
      try {
        catalog = await resolveNanoGptImageModels(provider, { proxyOptions });
      } catch {
        fail("Could not verify NanoGPT image model availability. No image request was sent.", 503);
      }
      if (!catalog.models.some((entry) => entry.id === model)) {
        fail(`Model is not in the NanoGPT ${paid ? "Pay-As-You-Go" : "Pro subscription"} image catalog.`, 400);
      }
      await validateNanoGptKey(provider, apiKey, proxyOptions, { media: "image", model, count: n });

      const request = { model, n };
      for (const field of FIELDS) {
        if (body[field] !== undefined) request[field] = body[field];
      }
      // The general route can otherwise draw on the subscription first.
      if (paid) request.billing_mode = "paygo";

      const response = await proxyAwareFetch(PROVIDER_MEDIA[provider].imageConfig.baseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(request),
        redirect: "error",
        noReplay: true,
      }, proxyOptions);
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        fail(data?.error?.message || data?.message || `NanoGPT image generation failed (HTTP ${response.status}).`, response.status);
      }
      if (!Array.isArray(data?.data) || !data.data.length) fail("NanoGPT returned no images.", 502);

      const listed = nanoGptImagePrice(provider, model, request.size);
      const cost = Number.isFinite(data.cost) && data.cost >= 0 && (data.cost === 0 || data.paymentSource === "USD")
        ? { cost: data.cost, cost_source: "upstream" }
        : listed !== null ? { cost: listed * data.data.length, cost_source: "estimate" } : {};
      return {
        created: Number.isFinite(data.created) && data.created > 0 ? data.created : Math.floor(Date.now() / 1000),
        data: data.data,
        usage: { prompt_tokens: 0, completion_tokens: 0, ...cost },
      };
    },
    // Drop account fields (remainingBalance, paymentSource) and internal usage.
    normalize: (responseBody) => ({ created: responseBody.created, data: responseBody.data }),
  };
}
