import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getImageAdapter } from "../../open-sse/handlers/imageProviders/index.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import { handleImageGeneration } from "../../src/sse/handlers/imageGeneration.js";

const mocks = vi.hoisted(() => ({
  saveRequestUsage: vi.fn(),
  clearAccountError: vi.fn(),
  getComboModels: vi.fn(),
  getApiKeyByKey: vi.fn(),
  checkModelBudget: vi.fn(),
}));

vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials: async () => ({ accessToken: "provider-token", connectionId: "connection-a" }),
  markAccountUnavailable: async () => ({ shouldFallback: false }),
  clearAccountError: mocks.clearAccountError,
  extractApiKey: () => "client-key",
  isValidApiKey: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false }),
}));

vi.mock("../../src/sse/services/model.js", async () => ({
  getModelInfo: (await import("../../open-sse/services/model.js")).getModelInfoCore,
  getComboModels: mocks.getComboModels,
}));

vi.mock("../../src/sse/services/tokenRefresh.js", () => ({
  updateProviderCredentials: vi.fn(),
  checkAndRefreshToken: async (_provider, credentials) => credentials,
}));

vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: mocks.saveRequestUsage }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: mocks.getApiKeyByKey }));
vi.mock("@/lib/db/repos/quotaUsageRepo.js", () => ({ checkModelBudget: mocks.checkModelBudget }));

const endpoint = "/v1/images/generations";
const image = "aW1hZ2U=";
const usageMetadata = { promptTokenCount: 7, candidatesTokenCount: 20, totalTokenCount: 27 };

function generate(model, { stream = false, binary = false, useKey = false } = {}) {
  return handleImageGeneration(new Request(`http://localhost${endpoint}${binary ? "?response_format=binary" : ""}`, {
    method: "POST",
    headers: {
      Accept: stream ? "text/event-stream" : "application/json",
      ...(useKey && { Authorization: "Bearer client-key" }),
    },
    body: JSON.stringify({ model, prompt: "draw a cat" }),
  }));
}

function antigravityResponse(metadata, nested = true, parts = [{ inlineData: { data: image } }]) {
  const payload = { candidates: [{ content: { parts } }], usageMetadata: metadata };
  vi.spyOn(getExecutor("antigravity"), "execute").mockResolvedValueOnce({
    response: Response.json(nested ? { response: payload } : payload),
  });
}

describe("Image usage persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    mocks.saveRequestUsage.mockResolvedValue(undefined);
    mocks.clearAccountError.mockResolvedValue(undefined);
    mocks.getComboModels.mockResolvedValue(null);
    mocks.getApiKeyByKey.mockResolvedValue(null);
    mocks.checkModelBudget.mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([false, true])("persists exact Codex token counts once (stream: %s)", async (stream) => {
    const response = {
      output: [{ type: "image_generation_call", result: image }],
      usage: {
        input_tokens: 321, output_tokens: 654, total_tokens: 975,
        input_tokens_details: { cached_tokens: 111 }, output_tokens_details: { reasoning_tokens: 22 },
      },
    };
    const event = `event: response.completed\ndata: ${JSON.stringify({ response })}\n\n`;
    let upstream;
    fetch.mockResolvedValueOnce(new Response(stream ? new ReadableStream({
      start(controller) { upstream = controller; },
    }) : event));
    const result = await generate("cx/gpt-6-sol-image", { stream });
    if (stream) {
      expect(mocks.saveRequestUsage).not.toHaveBeenCalled();
      upstream.enqueue(new TextEncoder().encode(event));
      upstream.close();
    }
    expect(await result.text()).toContain(image);
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      requestId: expect.any(String), timestamp: expect.any(String), latencyMs: expect.any(Number),
      provider: "codex", model: "gpt-6-sol-image", connectionId: "connection-a", apiKey: "client-key", endpoint,
      tokens: { prompt_tokens: 321, completion_tokens: 654, total_tokens: 975, cached_tokens: 111, reasoning_tokens: 22 },
      status: "success",
    }));
  });

  it("records a completed Codex stream without fabricating usage", async () => {
    fetch.mockResolvedValueOnce(Response.json({ data: [{ b64_json: image }] }));
    const result = await generate("cx/gpt-image-2", { stream: true });
    expect(await result.text()).toContain("event: done");
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tokens: {} }));
  });

  it("does not count a failed stream as a successful response", async () => {
    fetch.mockResolvedValueOnce(new Response('event: response.failed\ndata: {"error":{"message":"failed"}}\n\n'));
    const result = await generate("cx/gpt-6-sol-image", { stream: true });
    expect(await result.text()).toContain("event: error");
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tokens: {}, status: "error",
    }));
    expect(mocks.clearAccountError).not.toHaveBeenCalled();
  });

  it("records an upstream error without persisting its payload", async () => {
    fetch.mockResolvedValueOnce(Response.json({ error: { message: "secret base64 data" } }, { status: 502 }));
    const result = await generate("cx/gpt-image-2");
    expect(result.status).toBe(502);
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tokens: {}, status: "error",
    }));
    expect(JSON.stringify(mocks.saveRequestUsage.mock.calls)).not.toContain("secret base64 data");
  });

  it.each(["upstream", "estimate"])("persists a NanoGPT image charge (%s) without exposing it", async (costSource) => {
    vi.spyOn(getImageAdapter("nanogpt-payg"), "executeViaExecutor").mockResolvedValueOnce({
      created: 1, data: [{ b64_json: image }],
      usage: { cost: 0.05, cost_source: costSource },
    });
    const result = await generate("nanogpt-payg/flux-pro");
    expect(await result.json()).toEqual({ created: 1, data: [{ b64_json: image }] });
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      provider: "nanogpt-payg", tokens: { cost: 0.05, cost_source: costSource }, status: "success",
    }));
  });

  it("does not dispatch another combo member after a completed image stream", async () => {
    mocks.getComboModels.mockResolvedValueOnce(["cx/gpt-image-2", "sdwebui/local"]);
    fetch.mockResolvedValueOnce(Response.json({ data: [{ b64_json: image }] }));
    const result = await generate("image-combo", { stream: true });
    expect(await result.text()).toContain("event: done");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: "codex", status: "success" }));
  });

  it("skips an image combo member whose model budget is exhausted", async () => {
    mocks.getComboModels.mockResolvedValue(["cx/gpt-image-2", "sdwebui/local"]);
    mocks.getApiKeyByKey.mockResolvedValue({ id: "key-1", key: "client-key", quotaSetIds: ["quota-1"] });
    mocks.checkModelBudget.mockImplementation(async (_key, provider) => provider === "codex"
      ? { blocked: { limit: { type: "usd", value: 1, reset: "never" }, used: 1 } }
      : {});
    fetch.mockResolvedValueOnce(Response.json({ images: [image] }));
    const result = await generate("image-combo", { useKey: true });
    expect(await result.json()).toMatchObject({ data: [{ b64_json: image }] });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: "sdwebui", status: "success" }));
  });

  it.each([true, false])("records Antigravity usage without changing the image (nested: %s)", async (nested) => {
    antigravityResponse({ ...usageMetadata, privateField: "do not log" }, nested);
    const result = await generate("ag/gemini-3.1-flash-image", { binary: !nested });
    if (nested) expect((await result.json()).data).toEqual([{ b64_json: image }]);
    else expect(await result.text()).toBe("image");
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      provider: "antigravity", model: "gemini-3.1-flash-image", connectionId: "connection-a", apiKey: "client-key", endpoint,
      tokens: { prompt_tokens: 7, completion_tokens: 20, total_tokens: 27 }, status: "success",
    }));
  });

  it.each([undefined, { promptTokenCount: 7 }, { ...usageMetadata, candidatesTokenCount: -1 }])(
    "counts an Antigravity image once without inventing missing or invalid counters: %j", async (metadata) => {
      antigravityResponse(metadata);
      const result = await generate("ag/gemini-3.1-flash-image");
      expect(result.ok).toBe(true);
      expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        provider: "antigravity", model: "gemini-3.1-flash-image", connectionId: "connection-a", apiKey: "client-key", endpoint,
        tokens: {}, status: "success",
      }));
    },
  );

  it("does not log text-only Antigravity responses as generated images", async () => {
    antigravityResponse(usageMetadata, true, [{ text: "no image" }]);
    await generate("ag/gemini-3.1-flash-image");
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tokens: {}, status: "error",
    }));
  });

  it("counts multiple images from a local provider as one request", async () => {
    fetch.mockResolvedValueOnce(Response.json({ images: [image, image] }));
    const result = await generate("sdwebui/local");
    expect((await result.json()).data).toHaveLength(2);
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      provider: "sdwebui", model: "local", apiKey: "client-key", endpoint, tokens: {}, status: "success",
    }));
  });

  it("keeps provider-reported counts from OpenAI image responses", async () => {
    fetch.mockResolvedValueOnce(Response.json({
      data: [{ url: "https://example.com/image.png" }], usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
    }));
    await generate("openai/gpt-image-1");
    expect(mocks.saveRequestUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tokens: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
    }));
  });
});
