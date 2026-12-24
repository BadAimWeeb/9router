import { afterEach, beforeEach, expect, it, vi } from "vitest";
import processingExtension from "../../integrations/9router-processing/omp.mjs";
import unifiedExtension, { createNineRouterOmpExtension } from "../../integrations/omp.js";

const endpoint = "https://router.example/gateway/v1";
const model = { id: "image/example", kind: "image", name: "Example", owned_by: "image" };
const listArgs = { kind: "image" };

beforeEach(() => {
  vi.stubEnv("NINEROUTER_PROCESSING_FILES", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function setup({ key = "gateway-key", reservedProvider, native = false, register = processingExtension, providerId = "9router" } = {}) {
  const tools = new Map();
  const registry = {
    getProviderBaseUrl: vi.fn(provider => provider === providerId ? `${endpoint}/` : undefined),
    getApiKeyForProvider: vi.fn(async provider => provider === providerId ? key : undefined),
    hasProvider: vi.fn(provider => provider === reservedProvider),
  };
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const context = {
    modelRegistry: registry,
    model: { provider: "another-provider", baseUrl: "https://other.example/v1" },
  };
  const storage = { close: vi.fn() };
  const providers = new Map();
  const extension = {
    registerTool: tool => tools.set(tool.name, tool),
    registerCommand: vi.fn(),
    on: vi.fn(),
    registerProvider: (name, options) => providers.set(name, options),
    logger: { warn: vi.fn() },
    pi: native ? {
      ModelRegistry: class { constructor() { return registry; } },
      discoverAuthStorage: async () => storage,
    } : undefined,
  };
  const start = () => register(extension);
  if (!native) start();
  return {
    tools,
    registry,
    request,
    start, providers, storage, logger: extension.logger,
    execute: (name, args, signal) => tools.get(`nine_router_${name}`).execute("call", args, signal, undefined, context),
  };
}

it("discovers models at the configured gateway regardless of the active chat provider", async () => {
  const { execute, registry, request } = setup();
  const signal = new AbortController().signal;
  request.mockResolvedValueOnce(Response.json({ data: [model] }));

  const result = await execute("list_models", listArgs, signal);

  expect(JSON.parse(result.content[0].text)).toEqual([model]);
  expect(registry.getApiKeyForProvider).toHaveBeenCalledWith("9router", undefined, { baseUrl: endpoint, signal });
  expect(request).toHaveBeenCalledExactlyOnceWith(`${endpoint}/models/image`, expect.objectContaining({
    method: "GET", headers: { Authorization: "Bearer gateway-key" }, redirect: "error",
  }));
});

it("does not send omp's keyless sentinel as a bearer", async () => {
  const { execute, request } = setup({ key: "N/A" });
  request.mockResolvedValueOnce(Response.json({ data: [model] }));

  const result = await execute("list_models", listArgs);

  expect(JSON.parse(result.content[0].text)).toEqual([model]);
  expect(new Headers(request.mock.calls[0][1].headers).has("authorization")).toBe(false);
});

it("never sends a resolved key after the registry's endpoint changes", async () => {
  const { execute, registry, request } = setup();
  registry.getApiKeyForProvider.mockImplementationOnce(async () => {
    registry.getProviderBaseUrl.mockReturnValue("https://other.example/v1");
    return "gateway-key";
  });

  const result = await execute("list_models", listArgs);

  expect(result).toEqual({ isError: true, content: [expect.objectContaining({
    text: expect.stringContaining("gateway changed"),
  })] });
  expect(request).not.toHaveBeenCalled();
});

it("reports auth errors without exposing credential command output", async () => {
  const { execute, registry, request } = setup();
  registry.getApiKeyForProvider.mockRejectedValueOnce(new Error("credential command output: gateway-key"));

  const result = await execute("list_models", listArgs);

  expect(result).toEqual({ isError: true, content: [expect.objectContaining({
    text: expect.stringContaining("resolve the configured 9router credential"),
  })] });
  expect(result.content[0].text).not.toContain("gateway-key");
  expect(request).not.toHaveBeenCalled();
});

it("marks gateway failures as errors without echoing upstream response bodies", async () => {
  const { execute, request } = setup();
  request.mockResolvedValueOnce(new Response("private upstream error", { status: 403 }));

  const result = await execute("list_models", listArgs);

  expect(result).toEqual({ isError: true, content: [expect.objectContaining({
    text: expect.stringContaining("HTTP 403"),
  })] });
  expect(result.content[0].text).not.toContain("private upstream error");
});

it("cancels an in-flight gateway request without exposing the abort reason", async () => {
  const { execute, request } = setup();
  const controller = new AbortController();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  request.mockImplementationOnce((_url, { signal }) => new Promise((_, reject) => {
    started(signal);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));

  const pending = execute("list_models", listArgs, controller.signal);
  const requestSignal = await ready;
  controller.abort(new Error("private abort reason"));

  expect(requestSignal.aborted).toBe(true);
  await expect(pending).resolves.toEqual({
    isError: true, content: [{ type: "text", text: "9Router processing cancelled." }],
  });
});

it("leaves speech and image generation and editing to omp's native integrations", () => {
  const { tools } = setup();
  expect([...tools.keys()]).not.toContain("nine_router_speak");
  expect([...tools.keys()]).not.toContain("nine_router_generate_image");
  expect([...tools.keys()]).not.toContain("nine_router_edit_image");
  for (const name of ["decision", "search"]) expect(tools.has(`nine_router_${name}`)).toBe(false);
  expect(tools.has("nine_router_transcribe")).toBe(true);
  expect(tools.has("nine_router_generate_video")).toBe(true);
});

it("fetches through the configured gateway without Firecrawl environment variables", async () => {
  for (const name of ["FIRECRAWL_BASE_URL", "FIRECRAWL_API_URL", "FIRECRAWL_API_KEY"]) vi.stubEnv(name, undefined);
  const { execute, request } = setup();
  const args = { model: "jina/fetch", url: "https://example.org/article" };
  const page = { content: "Example article" };
  request.mockResolvedValueOnce(Response.json(page));

  const result = await execute("fetch", args);

  expect(JSON.parse(result.content[0].text)).toEqual(page);
  expect(request).toHaveBeenCalledExactlyOnceWith(`${endpoint}/web/fetch`, expect.objectContaining({
    method: "POST", body: JSON.stringify(args), redirect: "error",
    headers: expect.objectContaining({ Authorization: "Bearer gateway-key" }),
  }));
});

it.each([["9router", unifiedExtension], ["my-router", createNineRouterOmpExtension({ provider: "my-router" })]])(
  "loads usage, runners, and fetch through the same entry for %s", async (providerId, register) => {
    const { start, providers, execute, registry, request } = setup({ native: true, register, providerId });
    request.mockImplementation(async url => Response.json({ data: [{ id: url.endsWith("omp-video") ? "vendor/video" : "vendor/rerank" }] }));
    await start();
    expect(providers.get(providerId).usage.fetchUsage).toBeTypeOf("function");
    expect(providers.get(`${providerId}-video`).models[0].id).toBe("vendor/video");
    expect(providers.get(`${providerId}-rerank`).models[0].id).toBe("vendor/rerank");
    if (providerId !== "9router") expect(providers.has("9router")).toBe(false);
    request.mockResolvedValueOnce(Response.json({ content: "Example page" }));
    const result = await execute("fetch", { model: "jina/fetch", url: "https://example.org" });
    expect(JSON.parse(result.content[0].text)).toEqual({ content: "Example page" });
    expect(registry.getApiKeyForProvider.mock.calls.map(([id]) => id)).toEqual([providerId, providerId]);
  },
);

it("registers only gateway-discovered native models while loading the extension factory", async () => {
  const { start, providers, registry, request, storage } = setup({ native: true });
  request.mockImplementation(async url => Response.json({ data: url.endsWith("/omp-video") ? [
    { id: "upstream/new-video", name: "New video", baseUrl: "https://untrusted.example", headers: { test: "no" } },
    { id: "upstream/new-video", name: "Duplicate" }, null,
  ] : [{ id: "upstream/new-rerank" }] }));

  await start();

  expect(registry.getApiKeyForProvider).toHaveBeenCalledExactlyOnceWith("9router", undefined,
    { baseUrl: endpoint, signal: expect.any(AbortSignal) });
  expect(request.mock.calls.map(([url]) => url).sort()).toEqual([
    `${endpoint}/models/omp-video`, `${endpoint}/models/rerank`,
  ]);
  for (const [, options] of request.mock.calls) {
    expect(options).toMatchObject({ method: "GET", redirect: "error", headers: { Authorization: "Bearer gateway-key" } });
  }
  expect(Object.fromEntries(providers)).toEqual({
    "9router-video": { baseUrl: `${endpoint}/omp-runners`, apiKey: "gateway-key", models: [
      { id: "upstream/new-video", name: "New video", kind: "video", api: "openrouter-video", input: ["text"] },
    ] },
    "9router-rerank": { baseUrl: `${endpoint}/omp-runners`, apiKey: "gateway-key", models: [
      { id: "upstream/new-rerank", name: "upstream/new-rerank", kind: "rerank", api: "openrouter-rerank", input: ["text"] },
    ] },
  });
  expect(storage.close).toHaveBeenCalledOnce();
});

it("retains keyless reranking without discovering video jobs that require ownership", async () => {
  const { start, providers, request } = setup({ native: true, key: "N/A" });
  request.mockResolvedValueOnce(Response.json({ data: [{ id: "test/reranker" }] }));

  await start();

  expect(request).toHaveBeenCalledExactlyOnceWith(`${endpoint}/models/rerank`, expect.objectContaining({ headers: {} }));
  expect([...providers.keys()]).toEqual(["9router-rerank"]);
  expect(providers.get("9router-rerank").apiKey).toBe("N/A");
});

it("does not replace an existing user provider when initializing discovery", async () => {
  const { start, providers, request } = setup({ native: true, reservedProvider: "9router-rerank" });
  request.mockResolvedValueOnce(Response.json({ data: [{ id: "test/video" }] }));

  await start();

  expect(request).toHaveBeenCalledExactlyOnceWith(`${endpoint}/models/omp-video`, expect.anything());
  expect([...providers.keys()]).toEqual(["9router-video"]);
});

it("isolates a failed native catalog from the other provider and sanitizes diagnostics", async () => {
  const { start, providers, request, logger } = setup({ native: true });
  request.mockRejectedValueOnce(new Error("leaked secret from fetch"));
  request.mockResolvedValueOnce(Response.json({ data: [{ id: "test/reranker" }] }));

  await start();

  expect([...providers.keys()]).toEqual(["9router-rerank"]);
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith("Could not load the 9Router video model catalog.");
});

it("uses a sole discovered reranker without changing the caller's arguments", async () => {
  const { execute, request, tools } = setup();
  const args = { query: "query", documents: ["document"] };
  request.mockResolvedValueOnce(Response.json({ data: [{ id: "test/reranker" }] }));
  request.mockResolvedValueOnce(Response.json({ results: [{ index: 0, relevance_score: 0.8 }] }));

  const result = await execute("rerank", args);

  expect(tools.get("nine_router_rerank").parameters.required).not.toContain("model");
  expect(result.isError).toBeUndefined();
  expect(request.mock.calls[1][0]).toBe(`${endpoint}/rerank`);
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ ...args, model: "test/reranker" });
  expect(args).not.toHaveProperty("model");
});

it("does not bill for video generation when several models exist and none was selected", async () => {
  const { execute, request } = setup();
  request.mockResolvedValueOnce(Response.json({ data: [{ id: "test/video" }, { id: "test/other-video" }] }));

  const result = await execute("generate_video", { prompt: "panorama" });

  expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("Specify a video model") }] });
  expect(request).toHaveBeenCalledExactlyOnceWith(`${endpoint}/models/video`, expect.objectContaining({ method: "GET" }));
});
