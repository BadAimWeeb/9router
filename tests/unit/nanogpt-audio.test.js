import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({ network: vi.fn(), resource: null, saveUsage: vi.fn(async () => {}) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => local.network(...args) }));
vi.mock("@/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({ get: async () => null, getAll: async () => ({}), set: async () => {} }) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({ nanoGptAutoSyncModels: true }) }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/models", () => ({ getProviderConnectionById: async () => null }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "test-machine" }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: local.saveUsage }));
vi.mock("@/lib/db/index.js", () => ({
  getApiKeyByKey: async key => ["owner", "other"].includes(key) ? { id: key, key, isActive: true } : null,
  getProviderConnectionById: async () => ({ id: "account", isActive: true, provider: "nanogpt-payg", authType: "apikey", apiKey: "paid-key" }),
}));
vi.mock("@/lib/db/repos/asyncResourcesRepo.js", () => ({
  insertAsyncResource: async row => (local.resource = { ...row, id: "stt_9r_pending" }),
  readAsyncResource: async (keyId, kind, id) => {
    const row = local.resource;
    return row?.keyId === keyId && row.kind === kind && row.id === id ? row : null;
  },
}));

import { handleTtsCore } from "open-sse/handlers/ttsCore.js";
import { handleSttCore } from "open-sse/handlers/sttCore.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";

const api = "https://api.nano-gpt.com/api/v1";
const TTS_MODEL = "gpt-4o-mini-tts";
const STT_MODEL = "Whisper-Large-V3";
const AUDIO = new Uint8Array([1, 2, 3, 4]);

const ttsCatalog = [{
  id: TTS_MODEL, name: "GPT 4o mini TTS", category: "audio_tts",
  capabilities: { text_to_speech: true },
  supported_parameters: { voices: ["alloy", "nova"] },
  pricing: { per_thousand_chars: 0.01326, currency: "USD" },
}];
const sttCatalog = [{
  id: STT_MODEL, name: "Whisper Large V3", category: "audio_stt",
  capabilities: { speech_to_text: true },
  pricing: { per_minute: 0.000495, currency: "USD" },
}];

let paidKey, calls, sttBehavior, statusResponses;

function jsonBody(options) {
  return typeof options?.body === "string" ? JSON.parse(options.body) : null;
}

function respond(url, options = {}) {
  const auth = options.headers?.Authorization || options.headers?.authorization;
  calls.push({ url, options, auth });
  if (url === `${api}/audio-models?type=tts&detailed=true`) return Response.json({ data: ttsCatalog });
  if (url === `${api}/audio-models?type=stt&detailed=true`) return Response.json({ data: sttCatalog });
  if (url === `${api}/api-keys/current`) return Response.json(paidKey);
  if (url === `${api}/audio/speech`) {
    return new Response(AUDIO, { status: 200, headers: { "Content-Type": "audio/mpeg" } });
  }
  if (url === `${api}/audio/transcriptions`) {
    if (sttBehavior.mode === "async") {
      return Response.json({ status: "pending", run_id: "run-1", request_id: "run-1" }, { status: 202 });
    }
    return Response.json({ text: "hello there", language: "en", duration: 30 });
  }
  if (url === "https://api.nano-gpt.com/api/transcribe/status") {
    if (sttBehavior.statusPending) {
      return new Response(JSON.stringify({ data: { status: "IN_PROGRESS" } }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }
    const next = statusResponses.shift();
    if (!next) throw new Error("Unexpected status poll");
    return typeof next === "function" ? next() : Response.json(next);
  }
  throw new Error(`Unexpected URL: ${url}`);
}

beforeEach(() => {
  local.resource = null;
  local.saveUsage.mockClear();
  globalThis._nanoGptMediaCatalog?.clear();
  for (const cache of Object.values(globalThis._nanoGptCatalog || {})) cache.snapshot = null;
  paidKey = { status: "active", budget_diagnostics: { effective_billing_mode: "payg_only" } };
  calls = [];
  sttBehavior = { mode: "sync" };
  statusResponses = [];
  local.network.mockImplementation(async (url, options) => respond(String(url), options));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("NanoGPT PAYG TTS", () => {
  it("dispatches through the catalog, bills paygo, returns audio and records an estimated cost", async () => {
    const costs = [];
    const result = await handleTtsCore({
      provider: "nanogpt-payg",
      model: TTS_MODEL,
      input: "Hello world",
      credentials: { apiKey: "paid-key" },
      responseFormat: "mp3",
      voice: "nova",
      options: { billing_mode: "subscription", provider: { only: ["x"] }, stream: true },
      onUsage: (usage) => costs.push(usage),
    });

    expect(result.success).toBe(true);
    expect(result.response.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await result.response.arrayBuffer())).toEqual(AUDIO);

    const speech = calls.find((call) => call.url === `${api}/audio/speech`);
    expect(speech.auth).toBe("Bearer paid-key");
    expect(jsonBody(speech.options)).toEqual({
      model: TTS_MODEL, input: "Hello world", voice: "nova", response_format: "mp3", billing_mode: "paygo",
    });
    expect(costs).toEqual([{ cost: 0.01326 * 11 / 1000, cost_source: "estimate" }]);
  });

  it("defaults the voice to the catalog list when the request omits one", async () => {
    const result = await handleTtsCore({
      provider: "nanogpt-payg", model: TTS_MODEL, input: "Hi",
      credentials: { apiKey: "paid-key" }, responseFormat: "mp3",
    });
    expect(result.success).toBe(true);
    const speech = calls.find((call) => call.url === `${api}/audio/speech`);
    expect(jsonBody(speech.options).voice).toBe("alloy");
  });

  it("rejects a subscription-only key before sending any speech request", async () => {
    paidKey.budget_diagnostics.effective_billing_mode = "subscription_only";
    const result = await handleTtsCore({
      provider: "nanogpt-payg", model: TTS_MODEL, input: "Hello",
      credentials: { apiKey: "paid-key" }, responseFormat: "mp3",
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(403);
    expect(calls.some((call) => call.url === `${api}/audio/speech`)).toBe(false);
  });

  it("rejects a model absent from the speech catalog before calling upstream", async () => {
    const result = await handleTtsCore({
      provider: "nanogpt-payg", model: "not-a-tts-model", input: "Hello",
      credentials: { apiKey: "paid-key" }, responseFormat: "mp3",
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(calls.some((call) => call.url === `${api}/audio/speech`)).toBe(false);
  });

  it("does not advertise audio on the Pro provider", () => {
    expect(AI_PROVIDERS.nanogpt?.ttsConfig).toBeUndefined();
    expect(AI_PROVIDERS.nanogpt?.sttConfig).toBeUndefined();
  });
});

function sttForm(extra = {}) {
  const fd = new FormData();
  fd.set("model", STT_MODEL);
  fd.set("language", "en");
  fd.set("file", new File([AUDIO], "sample.wav", { type: "audio/wav" }));
  for (const [key, value] of Object.entries(extra)) fd.set(key, value);
  return fd;
}

describe("NanoGPT PAYG STT", () => {
  it("sends only file/model/language with paygo header and returns text plus an estimated cost", async () => {
    const costs = [];
    const result = await handleSttCore({
      provider: "nanogpt-payg",
      model: STT_MODEL,
      formData: sttForm({ prompt: "must not leak" }),
      credentials: { apiKey: "paid-key" },
      sttConfig: AI_PROVIDERS["nanogpt-payg"].sttConfig,
      onUsage: (usage) => costs.push(usage),
    });

    expect(result.success).toBe(true);
    expect(await result.response.json()).toEqual({ text: "hello there", language: "en", duration: 30 });

    const call = calls.find((item) => item.url === `${api}/audio/transcriptions`);
    expect(call.auth).toBe("Bearer paid-key");
    expect(call.options.headers["X-Billing-Mode"]).toBe("paygo");
    expect(call.options.body.get("model")).toBe(STT_MODEL);
    expect(call.options.body.get("language")).toBe("en");
    expect(call.options.body.get("file")).toBeInstanceOf(File);
    expect(call.options.body.get("prompt")).toBeNull();
    expect(costs).toEqual([{ cost: 0.000495 * 30 / 60, cost_source: "estimate" }]);
  });

  it("polls async transcriptions with {runId} and preserves upstream cost provenance", async () => {
    vi.useFakeTimers();
    sttBehavior.mode = "async";
    statusResponses = [{
      status: "completed",
      transcription: "async text",
      metadata: { model: STT_MODEL, language: "en", actualDuration: 12, cost: 0.01, currency: "USD" },
    }];
    const costs = [];
    const promise = handleSttCore({
      provider: "nanogpt-payg",
      model: STT_MODEL,
      formData: sttForm(),
      credentials: { apiKey: "paid-key" },
      sttConfig: AI_PROVIDERS["nanogpt-payg"].sttConfig,
      onUsage: (usage) => costs.push(usage),
    });
    await vi.advanceTimersByTimeAsync(3_000);
    const result = await promise;

    expect(result.success).toBe(true);
    expect(await result.response.json()).toEqual({ text: "async text", language: "en", duration: 12 });
    const poll = calls.find((call) => call.url === "https://api.nano-gpt.com/api/transcribe/status");
    expect(poll.options.method).toBe("POST");
    expect(jsonBody(poll.options)).toEqual({ runId: "run-1" });
    expect(poll.options.headers["X-Billing-Mode"]).toBe("paygo");
    expect(poll.auth).toBe("Bearer paid-key");
    expect(costs).toEqual([{ cost: 0.01, cost_source: "upstream" }]);
  });

  it("honors Retry-After on 503 status polls and X-Poll-After while pending", async () => {
    vi.useFakeTimers();
    sttBehavior.mode = "async";
    statusResponses = [
      () => new Response("unavailable", { status: 503, headers: { "Retry-After": "4" } }),
      () => new Response(JSON.stringify({ data: { status: "IN_PROGRESS" } }), {
        status: 200, headers: { "Content-Type": "application/json", "X-Poll-After": "5" },
      }),
      () => Response.json({ status: "completed", transcription: "eventually", metadata: { model: STT_MODEL, language: "en" } }),
    ];
    const promise = handleSttCore({
      provider: "nanogpt-payg", model: STT_MODEL, formData: sttForm(),
      credentials: { apiKey: "paid-key" },
      sttConfig: AI_PROVIDERS["nanogpt-payg"].sttConfig,
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls.filter((call) => call.url.endsWith("/api/transcribe/status"))).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(calls.filter((call) => call.url.endsWith("/api/transcribe/status"))).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls.filter((call) => call.url.endsWith("/api/transcribe/status"))).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;
    expect(result.success).toBe(true);
    expect(await result.response.json()).toEqual({ text: "eventually", language: "en" });
  });

  it("returns 202 with run_id when async polling reaches its bound", async () => {
    vi.useFakeTimers();
    sttBehavior.mode = "async";
    sttBehavior.statusPending = true;
    const promise = handleSttCore({
      provider: "nanogpt-payg", model: STT_MODEL, formData: sttForm(),
      credentials: { apiKey: "paid-key" },
      sttConfig: AI_PROVIDERS["nanogpt-payg"].sttConfig,
    });
    await vi.advanceTimersByTimeAsync(140_000);
    const result = await promise;
    expect(result.success).toBe(true);
    expect(result.response.status).toBe(202);
    expect(await result.response.json()).toEqual({ status: "pending", run_id: "run-1", request_id: "run-1" });
    expect(calls.filter((call) => call.url.endsWith("/api/transcribe/status")).length).toBeLessThan(20);
  });

  it("resumes an accepted transcription with the original key and bills the result without uploading again", async () => {
    const { saveAsyncResource } = await import("@/sse/services/asyncProvider.js");
    const { GET } = await import("@/app/api/v1/audio/transcriptions/[id]/route.js");
    vi.useFakeTimers();
    sttBehavior.mode = "async";
    sttBehavior.statusPending = true;
    const submission = handleSttCore({
      provider: "nanogpt-payg", model: STT_MODEL, formData: sttForm(), credentials: { apiKey: "paid-key" },
      sttConfig: AI_PROVIDERS["nanogpt-payg"].sttConfig,
      async registerPending(upstreamId, metadata) {
        return (await saveAsyncResource({ key: { id: "owner" } }, "transcription", {
          id: "account", provider: "nanogpt-payg", apiKey: "paid-key",
        }, upstreamId, metadata)).id;
      },
    });
    await vi.advanceTimersByTimeAsync(120_000);
    const { run_id: id } = await (await submission).response.json();
    expect(id).not.toBe("run-1");
    const get = key => GET(new Request(`http://localhost/v1/audio/transcriptions/${id}`, {
      headers: { Authorization: `Bearer ${key}` },
    }), { params: Promise.resolve({ id }) });
    const pollCount = calls.length;
    expect((await get("other")).status).toBe(404);
    expect(calls).toHaveLength(pollCount);
    sttBehavior.statusPending = false;
    statusResponses = [{ status: "completed", transcription: "resumed", metadata: { cost: 0.01, currency: "USD" } }];
    const poll = get("owner");
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await poll).json()).toMatchObject({ text: "resumed" });
    expect(calls.filter(({ url }) => url === `${api}/audio/transcriptions`)).toHaveLength(1);
    expect(jsonBody(calls.at(-1).options)).toEqual({ runId: "run-1" });
    expect(local.saveUsage).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "owner", connectionId: "account", asyncReceipt: id,
      tokens: expect.objectContaining({ cost: 0.01, cost_source: "upstream" }) }));
  });

  it("rejects a subscription-only key before sending any transcription request", async () => {
    paidKey.budget_diagnostics.effective_billing_mode = "subscription_only";
    const result = await handleSttCore({
      provider: "nanogpt-payg",
      model: STT_MODEL,
      formData: sttForm(),
      credentials: { apiKey: "paid-key" },
      sttConfig: AI_PROVIDERS["nanogpt-payg"].sttConfig,
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(403);
    expect(calls.some((call) => call.url === `${api}/audio/transcriptions`)).toBe(false);
  });

  it("rejects a model absent from the transcription catalog before calling upstream", async () => {
    const result = await handleSttCore({
      provider: "nanogpt-payg",
      model: "not-an-stt-model",
      formData: sttForm(),
      credentials: { apiKey: "paid-key" },
      sttConfig: AI_PROVIDERS["nanogpt-payg"].sttConfig,
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(calls.some((call) => call.url === `${api}/audio/transcriptions`)).toBe(false);
  });
});

describe("NanoGPT TTS voices", () => {
  it("lists catalog voices with the provider-prefixed model and omits Pro", async () => {
    const { GET } = await import("@/app/api/v1/audio/voices/route.js");
    const response = await GET(new Request("http://localhost/v1/audio/voices?provider=nanogpt-payg"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      object: "list",
      data: [
        { id: "alloy", name: "alloy", lang: "", gender: "", model: `nanogpt-payg/${TTS_MODEL}` },
        { id: "nova", name: "nova", lang: "", gender: "", model: `nanogpt-payg/${TTS_MODEL}` },
      ],
    });
  });
});
