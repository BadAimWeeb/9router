import { afterEach, beforeEach, expect, it, vi } from "vitest";
import processingExtension from "../../integrations/9router-processing/omp.mjs";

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

function setup({ key = "gateway-key" } = {}) {
  const tools = new Map();
  processingExtension({ registerTool: tool => tools.set(tool.name, tool) });
  const registry = {
    getProviderBaseUrl: vi.fn(provider => provider === "9router" ? `${endpoint}/` : undefined),
    getApiKeyForProvider: vi.fn(async provider => provider === "9router" ? key : undefined),
  };
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const context = {
    modelRegistry: registry,
    model: { provider: "another-provider", baseUrl: "https://other.example/v1" },
  };
  return {
    tools,
    registry,
    request,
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
  expect(tools.has("nine_router_transcribe")).toBe(true);
  expect(tools.has("nine_router_generate_video")).toBe(true);
});
