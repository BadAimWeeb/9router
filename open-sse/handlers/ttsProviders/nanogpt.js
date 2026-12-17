// NanoGPT Pay-As-You-Go speech synthesis (OpenAI-compatible /api/v1/audio/speech).
// Pro does not offer audio; only nanogpt-payg is registered for TTS.
import { Buffer } from "node:buffer";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

const PROVIDER = "nanogpt-payg";
const FORMATS = ["mp3", "opus", "aac", "flac", "wav", "pcm"];

function fail(message, status) {
  throw Object.assign(new Error(message), { status });
}

async function readError(response) {
  const text = await response.text().catch(() => "");
  try {
    const data = JSON.parse(text);
    return data?.error?.message || data?.message || text || `NanoGPT speech synthesis failed (HTTP ${response.status}).`;
  } catch {
    return text || `NanoGPT speech synthesis failed (HTTP ${response.status}).`;
  }
}

function perThousandChars(entry) {
  const pricing = entry?.listedPricing;
  if (pricing?.currency !== "USD" || !Number.isFinite(pricing.per_thousand_chars) || pricing.per_thousand_chars < 0) return null;
  return pricing.per_thousand_chars;
}

export default {
  supportsUpstreamFormat: true,
  supportsRawPcm: true,
  async synthesize(text, model, credentials, responseFormat, { options = {}, voice, upstreamFormat, onUsage, signal, proxyOptions } = {}) {
    const apiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";
    if (!apiKey) fail("NanoGPT API key required.", 401);

    const [{ resolveNanoGptMediaModels, nanoGptMediaModel }, { validateNanoGptKey }] = await Promise.all([
      import("../../services/nanogptModels.js"),
      import("../../services/usage/nanogpt.js"),
    ]);

    let catalog;
    try {
      catalog = await resolveNanoGptMediaModels(PROVIDER, "tts", { proxyOptions });
    } catch {
      fail("Could not verify NanoGPT speech model availability. No speech request was sent.", 503);
    }

    // Accept either the catalog id or the "<id>/<voice>" convention.
    let entry = catalog.models.find((item) => item.id === model);
    let suffixVoice = "";
    if (!entry && typeof model === "string" && model.includes("/")) {
      const cut = model.lastIndexOf("/");
      const candidate = model.slice(0, cut);
      const found = catalog.models.find((item) => item.id === candidate);
      if (found) {
        entry = found;
        suffixVoice = model.slice(cut + 1);
      }
    }
    if (!entry) fail("Model is not in the NanoGPT Pay-As-You-Go speech catalog.", 400);

    await validateNanoGptKey(PROVIDER, apiKey, proxyOptions, { model: entry.id, signal });

    const format = responseFormat === "json" ? "mp3" : (upstreamFormat || responseFormat || "mp3");
    if (!FORMATS.includes(format)) fail(`Unsupported NanoGPT speech response_format: ${format}`, 400);

    const chosenVoice = (typeof voice === "string" && voice.trim())
      || suffixVoice
      || (Array.isArray(entry.voices) ? entry.voices[0] : undefined);

    const request = {
      model: entry.id,
      input: text,
      response_format: format,
      // Balance billing is always explicit for PAYG media.
      billing_mode: "paygo",
    };
    if (chosenVoice) request.voice = chosenVoice;
    if (typeof options.speed === "number" && Number.isFinite(options.speed) && options.speed > 0) request.speed = options.speed;
    if (typeof options.instructions === "string" && options.instructions.trim()) request.instructions = options.instructions;

    const response = await proxyAwareFetch(PROVIDER_MEDIA[PROVIDER].ttsConfig.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "audio/*, application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(request),
      redirect: "error",
      signal,
    }, proxyOptions);
    if (!response.ok) fail(await readError(response), response.status);

    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) fail("NanoGPT returned empty audio.", 502);

    const price = perThousandChars(nanoGptMediaModel(PROVIDER, "tts", entry.id) || entry);
    if (price !== null) {
      onUsage?.({ cost: price * [...String(text)].length / 1000, cost_source: "estimate" });
    }

    return { base64: audio.toString("base64"), format };
  },
};
