import { afterEach, describe, expect, it, vi } from "vitest";
import { handleSystemoneCore } from "../../open-sse/handlers/systemoneCore.js";
import { handleEmbeddingsCore } from "../../open-sse/handlers/embeddingsCore.js";
import { getCustomModels, getProviderConnections } from "@/lib/localDb";

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: vi.fn(async () => [{ provider: "opencode-go", isActive: true }]),
  getCombos: vi.fn(async () => []),
  getCustomModels: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: vi.fn(async () => ({})) }));

const { buildModelsList } = await import("../../src/app/api/v1/models/route.js");
const decisions = ["jev-1.14", "gemini-decision-1", "gpt-6-luna-decision"];
const embeddings = ["text-embedding-3-small", "qwen3-embedding-8b", "gemini-embedding-2"];

afterEach(() => vi.unstubAllGlobals());

describe("OpenCode Go System One", () => {
  it("keeps all Go decision and embedding models in their own catalogs, even after stale chat imports", async () => {
    const ids = async kind => (await buildModelsList([kind], { skipDynamicFetch: true }))
      .filter(entry => entry.owned_by === "ocg").map(entry => entry.id);
    const typed = [...decisions, ...embeddings];
    const stale = typed.map(id => ({ providerAlias: "ocg", id, type: "llm" }));
    getCustomModels.mockResolvedValueOnce(stale);
    const chat = await ids("llm");
    expect(chat).toContain("ocg/gpt-6-luna");
    for (const id of typed) expect(chat).not.toContain(`ocg/${id}`);
    expect(await ids("systemone")).toEqual(decisions.map(id => `ocg/${id}`));
    expect(await ids("embedding")).toEqual(embeddings.map(id => `ocg/${id}`));
    getProviderConnections.mockResolvedValueOnce([]);
    getCustomModels.mockResolvedValueOnce(stale);
    expect(await ids("llm")).toEqual([]);
  });

  it.each(embeddings)("uses the Go embedding endpoint and bearer credentials for %s", async model => {
    const reply = { object: "list", model, data: [{ index: 0, object: "embedding", embedding: [0.1, 0.9] }], usage: { prompt_tokens: 2, total_tokens: 2 } };
    const send = vi.fn(async () => Response.json(reply));
    vi.stubGlobal("fetch", send);
    const result = await handleEmbeddingsCore({ modelInfo: { provider: "opencode-go", model },
      body: { input: "test" }, credentials: { accessToken: "go-token" } });
    const [url, init] = send.mock.lastCall;
    expect(url).toBe("https://opencode.ai/inference/go/openai/v1/embeddings");
    expect(init.headers.Authorization).toBe("Bearer go-token");
    expect(JSON.parse(init.body)).toMatchObject({ model, input: "test" });
    expect(await result.response.json()).toEqual(reply);
    expect(result.usage).toEqual(reply.usage);
  });

  it.each(decisions)("posts %s with Go bearer auth and returns decision data and usage", async model => {
    const request = {
      model: `ocg/${model}`,
      state: "Example",
      questions: { match: { type: "noul", instructions: "Does the example match?" } },
    };
    const reply = {
      answers: { match: { type: "noul", noul: 0.9 } },
      usage: { input_tokens: 23, output_tokens: 4, opencode: { billing_source: "allowance" } },
    };
    const fetchMock = vi.fn(async () => Response.json(reply));
    vi.stubGlobal("fetch", fetchMock);

    const result = await handleSystemoneCore({
      body: request,
      modelInfo: { provider: "opencode-go", model },
      credentials: { apiKey: "go-test-key" },
    });

    expect(result.success).toBe(true);
    const [url, init] = fetchMock.mock.lastCall;
    expect(url).toBe("https://opencode.ai/inference/go/systemone/v1/systemone");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer go-test-key");
    expect(init.headers["x-opencode-session"]).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({ ...request, model });
    expect(await result.response.json()).toEqual(reply);
    expect(result.usage).toEqual({ ...reply.usage, prompt_tokens: 23, completion_tokens: 4 });
  });
});

describe("OpenCode Zen dedicated catalogs", () => {
  const supported = {
    tts: ["grok-voice-tts-1.0", "sonic-3", "kokoro-82m", "gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "voxtral-tts-3"],
    stt: ["gpt-transcribe", "grok-voice-transcribe-2.0", "gemini-transcribe-1", "voxtral-mini-transcribe-3", "voxtral-small-transcribe-3", "whisper-large-v3", "whisper-large-v3-turbo"],
    video: ["seedance-2.5", "seedance-2.5-flash", "veo-3.1", "veo-3.1-fast", "gemini-omni-1.2-flash", "grok-imagine-video-1.5", "grok-imagine-video-1.5-lite"],
    systemone: decisions,
    embedding: embeddings,
  };
  it("keeps paid Zen audio and video out of Go and never advertises them for chat", async () => {
    const { GET } = await import("@/app/api/v1/models/[...model]/route.js");
    const { GET: gemini } = await import("@/app/api/v1beta/models/route.js");
    const active = [{ provider: "opencode-go", isActive: true }, { provider: "opencode-zen", isActive: true }];
    const typed = Object.values(supported).flat();
    getProviderConnections.mockResolvedValueOnce(active);
    getCustomModels.mockResolvedValueOnce(typed.map(id => ({ providerAlias: "ocz", type: "llm", id })));
    const chat = (await buildModelsList(["llm"])).map(m => m.id);
    const native = (await (await gemini()).json()).models.map(m => m.name);
    expect(chat).toContain("ocz/gpt-5.4");
    for (const [kind, ids] of Object.entries(supported)) {
      getProviderConnections.mockResolvedValueOnce(active);
      const res = await GET(new Request(`http://localhost/v1/models/${kind}`), { params: { model: [kind] } });
      const listed = (await res.json()).data.map(m => m.id);
      for (const id of ids) {
        expect(listed).toContain(`ocz/${id}`);
        expect(chat).not.toContain(`ocz/${id}`);
        expect(native).not.toContain(`models/ocz/${id}`);
        if (["video", "tts", "stt"].includes(kind)) expect(listed).not.toContain(`ocg/${id}`);
      }
    }
  });

  it("sends embeddings and decisions to the Console PAYG endpoints, not Go", async () => {
    const send = vi.fn(async () => Response.json({ usage: { input_tokens: 12, cost: 0.001 } }));
    vi.stubGlobal("fetch", send);
    const credentials = { apiKey: "zen-key" };
    await handleEmbeddingsCore({ body: { input: "a" }, modelInfo: { provider: "opencode-zen", model: "text-embedding-3-large" }, credentials });
    await handleSystemoneCore({ body: { state: "a", questions: {} }, modelInfo: { provider: "opencode-zen", model: "gemini-decision-1" }, credentials });
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "https://opencode.ai/inference/openai/v1/embeddings", "https://opencode.ai/inference/systemone/v1/systemone",
    ]);
    for (const [, init] of send.mock.calls) expect(init.headers.Authorization).toBe("Bearer zen-key");
  });
});
