import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTransport } from "open-sse/services/provider.js";
import { DefaultExecutor } from "open-sse/executors/default.js";
import { getPricingForModel, calculateCostFromTokens } from "open-sse/providers/pricing.js";
import { canonicalizeUsage } from "open-sse/utils/usageTracking.js";
import { sailTierError } from "open-sse/config/sail.js";
import { handleSystemoneCore } from "open-sse/handlers/systemoneCore.js";
import { buildModelsList } from "@/app/api/v1/models/route.js";
import { GET as info } from "@/app/api/v1/models/info/route.js";
import { getModelInfo } from "@/sse/services/model.js";
import { handleSystemone } from "@/sse/handlers/systemone.js";
import { handleEmbeddings } from "@/sse/handlers/embeddings.js";
import { handleEmbeddingsCore } from "open-sse/handlers/embeddingsCore.js";
import { validateSystemoneNode } from "@/app/api/provider-nodes/systemone.js";

const fixture = vi.hoisted(() => ({
  node: { type: "custom-systemone", id: "custom-systemone-sample", prefix: "scorer", baseUrl: "https://example.org/api/v2" },
  save: vi.fn(),
  inference: { provider: "inference-net" },
}));
vi.mock("@/models", () => ({ getProviderNodes: async () => [fixture.node] }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}), getProviderNodes: async ({ type }) => type === fixture.node.type ? [fixture.node] : [],
  getCombos: async () => [], getModelAliases: async () => ({}),
  getCustomModels: async () => [
    { providerAlias: fixture.node.id, type: "systemone", id: "rank", upstreamModelId: "team/rank-v2" },
    { providerAlias: "inference-net", type: "systemone", id: "team/classifier" },
    { providerAlias: "inference-net", type: "embedding", id: "catalog", upstreamModelId: "team/vectors" },
  ],
  getProviderConnections: async () => [
    { provider: "sail" }, fixture.inference, { provider: fixture.node.id, providerSpecificData: fixture.node },
  ],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/pricingRepo.js", () => ({
  getUserPricing: async () => ({}),
  getPricingForModel: async (provider, model) => getPricingForModel(provider, model),
}));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({}) }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: fixture.save }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: () => null,
  getProviderCredentials: async () => ({ apiKey: "upstream", connectionId: "account", providerSpecificData: fixture.node }),
  clearAccountError: vi.fn(),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: async (_, value) => value }));
vi.mock("open-sse/services/pollinationsModels.js", () => ({ resolvePollinationsModels: async () => null }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("open-sse/utils/proxyFetch.js", async importOriginal => ({
  ...await importOriginal(), proxyAwareFetch: (url, options) => fetch(url, options),
}));

afterEach(() => { delete fixture.inference.apiKey; vi.unstubAllGlobals(); vi.clearAllMocks(); });
const model = "zai-org/GLM-5.3";
const flex = "Qwen/Qwen3.6-35B-A3B";

describe("native hosted inference", () => {
  it.each([["sail", "api.sailresearch.com"], ["inference-net", "api.inference.net"]])("selects the requested endpoint and auth scheme for %s", (provider, host) => {
    const executor = new DefaultExecutor(provider);
    for (const [format, path] of [["openai", "chat/completions"], ["claude", "messages"], ["openai-responses", "responses"]]) {
      const credentials = { apiKey: "key", runtimeTransport: resolveTransport(provider, format) };
      const url = executor.buildUrl(model, false, 0, credentials);
      expect(url).toBe(`https://${host}/v1/${path}`);
      const headers = new Headers(executor.buildHeaders(credentials, false, url, model));
      if (format === "claude") expect(headers.get("x-api-key")).toBe("key");
      else expect(headers.get("authorization")).toBe("Bearer key");
      if (format !== "openai-responses" && provider === "sail") {
        const body = executor.transformRequest(model, { messages: [], max_tokens: 23, service_tier: "balanced" }, false, credentials);
        expect(body.service_tier).toBe("balanced");
        expect(body[format === "claude" ? "max_tokens" : "max_completion_tokens"]).toBe(23);
        expect(body[format === "claude" ? "max_completion_tokens" : "max_tokens"]).toBeUndefined();
      }
    }
  });

  it("advertises supported foreground and background tiers without leaking typed models into chat", async () => {
    const chat = await buildModelsList(["llm"]);
    expect(chat.find(m => m.id === `sail/${model}`)).toMatchObject({ service_tiers: ["asap", "balanced"], background_service_tiers: ["balanced", "flex"] });
    expect(chat.find(m => m.id === "inference-net/ergo-1.0")).toMatchObject({ context_length: 1048576, max_completion_tokens: 131072 });
    for (const id of [`sail/${flex}`, "scorer/rank", "inference-net/team/classifier"]) expect(chat.some(m => m.id === id)).toBe(false);
    const asyncList = await buildModelsList(["async"]);
    expect(asyncList.find(m => m.id === `sail/${model}`)).toMatchObject({ endpoint: "/v1/responses", background: true, service_tiers: ["balanced", "flex"] });
    expect(asyncList.find(m => m.id === `sail/${flex}`)).toMatchObject({ service_tiers: ["flex"] });
    const decisions = await buildModelsList(["systemone"]);
    expect(decisions.map(m => m.id)).toEqual(expect.arrayContaining(["scorer/rank", "inference-net/team/classifier"]));
    const response = await info(new Request(`http://local/v1/models/info?id=sail/${model}&kind=async`));
    expect(await response.json()).toMatchObject({ endpoint: "/v1/responses", background: true, service_tiers: ["balanced", "flex"] });
  });

  it("uses the documented Inference.net batch discount only when the provider omits cost", async () => {
    const { resolveRequestCost } = await import("@/lib/db/repos/usageRepo.js");
    const tokens = { prompt_tokens: 1000000, service_tier: "batch" };
    const estimate = await resolveRequestCost("inference-net", "ergo-1.0", tokens);
    expect(estimate.cost).toBeCloseTo(0.675);
    expect(estimate.costSource).toBe("estimate");
    expect(await resolveRequestCost("inference-net", "ergo-1.0", { ...tokens, cost: 0.5 }))
      .toEqual({ cost: 0.5, costSource: "upstream", costMethod: "provider_reported" });
  });

  it("rejects Flex on foreground requests and computes different prices for each tier", () => {
    expect(sailTierError(flex, {}, false)).toContain("background");
    expect(sailTierError(model, { service_tier: "flex" }, false)).toContain("background");
    const pricing = getPricingForModel("sail", "deepseek-ai/DeepSeek-V4.1-Flash-1214");
    for (const [service_tier, rate] of [["asap", 0.09], ["balanced", 0.07], ["flex", 0.05]]) {
      expect(sailTierError(model, { service_tier }, service_tier === "flex")).toBeNull();
      expect(calculateCostFromTokens(canonicalizeUsage({ input_tokens: 1000000, service_tier }), pricing)).toBeCloseTo(rate);
    }
  });
});

describe("System One", () => {
  it("reserves provider aliases, validates API roots and routes the saved selector through the user prefix", async () => {
    expect(await validateSystemoneNode("new", "https://example.org/api/v2/systemone/")).toEqual({ baseUrl: fixture.node.baseUrl });
    for (const prefix of ["sailresearch", "inference-net", "scorer", "x/y"]) expect((await validateSystemoneNode(prefix, fixture.node.baseUrl)).error).toBeTruthy();
    expect((await validateSystemoneNode("new", "https://key:secret@host/v1")).error).toBeTruthy();
    const fetch = vi.fn(async () => Response.json({ answers: { useful: { value: true } }, usage: { input_tokens: 9, output_tokens: 0 } }));
    vi.stubGlobal("fetch", fetch);
    const request = { model: "scorer/rank", state: { issue: "refund" }, questions: { useful: { type: "noul" } } };
    const response = await handleSystemone(new Request("http://localhost/v1/systemone", { method: "POST", body: JSON.stringify(request) }));
    expect((await response.json()).answers.useful.value).toBe(true);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://example.org/api/v2/systemone");
    expect(options.headers.Authorization).toBe("Bearer upstream");
    expect(JSON.parse(options.body)).toEqual({ ...request, model: "team/rank-v2" });
    expect(fixture.save).toHaveBeenCalledWith(expect.objectContaining({ provider: fixture.node.id, model: "rank", tokens: expect.objectContaining({ prompt_tokens: 9 }) }));
  });

  it("sends Inference.net decision IDs only to its decision endpoint and refuses chat IDs", async () => {
    const fetch = vi.fn(async () => Response.json({ answers: { score: { value: 4 } } }));
    vi.stubGlobal("fetch", fetch);
    const credentials = { apiKey: "project" };
    const body = { state: "example", questions: { score: { type: "score" } } };
    const modelInfo = await getModelInfo("inference.net/team/classifier");
    for (const invalid of [{ ...body, questions: {} }, { ...body, questions: { foo: { type: "invalid" } } }]) {
      expect((await handleSystemoneCore({ body: invalid, credentials, modelInfo })).status).toBe(400);
    }
    expect((await handleSystemoneCore({ body, credentials, modelInfo: { provider: "inference-net", model: "ergo-1.0" } })).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    const result = await handleSystemoneCore({ body, credentials, modelInfo });
    expect(result.success).toBe(true);
    expect(fetch.mock.calls[0][0]).toBe("https://api.inference.net/v1/systemone");
    expect(JSON.parse(fetch.mock.calls[0][1].body).model).toBe("team/classifier");
  });
});

describe("Inference.net media", () => {
  const request = (path, body) => new Request(`http://local/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
  const image = url => ({ role: "user", content: [{ type: "image_url", image_url: { url } }] });
  const modelInfo = { provider: "inference-net", model: "team/vectors" };
  const credentials = { apiKey: "project" };

  it("separates account catalogs and manual registrations from chat, retaining nested namespaces", async () => {
    const fetch = vi.fn(async () => Response.json({ data: [
      { id: "inference-net/schematron-v2-small", supported_endpoints: ["chat"] },
      { id: "team/classify", supported_endpoints: ["systemone"] },
      { id: "team/vector", supported_endpoints: ["embeddings"] },
    ] }));
    vi.stubGlobal("fetch", fetch);
    fixture.inference.apiKey = "team-key";
    const ids = async kind => (await buildModelsList([kind])).filter(m => m.owned_by === "inference-net").map(m => m.id);
    expect(await ids("llm")).toEqual(["inference-net/inference-net/schematron-v2-small"]);
    expect(await ids("embedding")).toEqual(expect.arrayContaining(["inference-net/team/vector", "inference-net/catalog"]));
    expect(await ids("systemone")).toEqual(expect.arrayContaining(["inference-net/team/classify", "inference-net/team/classifier"]));
    const response = await info(new Request("http://local/v1/models/info?id=inference-net/team/vector"));
    expect(await response.json()).toMatchObject({ kind: "embedding", endpoint: "/v1/embeddings" });
    expect(fetch).toHaveBeenCalledWith("https://api.inference.net/v1/models", expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer team-key" }) }));
  });

  it("forwards images and vector options, preserves the generation ID and bills input only", async () => {
    const data = { object: "list", data: [{ index: 0, object: "embedding", embedding: "AACAPw==" }], usage: { prompt_tokens: 14, total_tokens: 14 } };
    const fetch = vi.fn(async () => Response.json(data, { headers: { "x-inference-id": "gen" } }));
    vi.stubGlobal("fetch", fetch);
    const body = { model: "inference.net/catalog", input: [image("https://example.org/img.png")], encoding_format: "base64", dimensions: 1, user: "reader" };
    const response = await handleEmbeddings(request("embeddings", body));
    expect(await response.json()).toEqual(data);
    expect(response.headers.get("x-inference-id")).toBe("gen");
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://api.inference.net/v1/embeddings");
    expect(options.headers.Authorization).toBe("Bearer upstream");
    expect(JSON.parse(options.body)).toEqual({ ...body, model: "team/vectors" });
    expect(fixture.save).toHaveBeenCalledWith(expect.objectContaining({ model: "catalog", tokens: { prompt_tokens: 14, total_tokens: 14, completion_tokens: 0 } }));
  });

  it("accepts text, token and data URI inputs without coercion", async () => {
    const fetch = vi.fn(async () => Response.json({ data: [{ embedding: [1] }] }));
    vi.stubGlobal("fetch", fetch);
    for (const input of ["word", ["a", "b"], [1, 0], [[1], [2]], [image("data:image/jpeg;base64,YQ==")]]) {
      const result = await handleEmbeddingsCore({ body: { input }, credentials, modelInfo });
      expect(result.success).toBe(true);
      expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ model: modelInfo.model, input, encoding_format: "float" });
    }
  });

  it("rejects malformed inputs, chat models and crossed media selectors before sending anything", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const input of [[], [1, "x"], [[-1]], [image("http://example.org/img")], Array(51).fill(image("https://example.org/img"))]) {
      const result = await handleEmbeddingsCore({ body: { input, dimensions: 1.5, encoding_format: "int" }, credentials, modelInfo });
      expect(result.status).toBe(400);
      expect((await result.response.json()).error.fields).toMatchObject({ input: expect.any(String), dimensions: expect.any(String), encoding_format: expect.any(String) });
    }
    for (const model of ["ergo-1.0", "team/classifier"]) {
      expect((await handleEmbeddings(request("embeddings", { model: `inference-net/${model}`, input: "text" }))).status).toBe(400);
    }
    const body = { model: "inference-net/catalog", state: "state", questions: { test: { type: "score" } } };
    expect((await handleSystemone(request("systemone", body))).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves decision extensions, answer shapes, generation ID and zero output usage", async () => {
    const body = { model: "inference-net/team/classifier", state: { message: "Return requested" }, extra: true, questions: {
      refund: { type: "noul" }, team: { type: "choice", criteria: ["sales", "billing"] },
      priority: { type: "score", instructions: "Rate urgency", criteria: { high: 5 }, custom: 1 },
    } };
    const data = { model: "team/classifier", answers: { refund: true, team: "sales", priority: { value: 2 } }, usage: { input_tokens: 7, output_tokens: 0 } };
    const fetch = vi.fn(async () => Response.json(data, { headers: { "x-inference-id": "decision" } }));
    vi.stubGlobal("fetch", fetch);
    const response = await handleSystemone(request("systemone", body));
    expect(await response.json()).toEqual(data);
    expect(response.headers.get("x-inference-id")).toBe("decision");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ ...body, model: data.model });
    expect(fixture.save).toHaveBeenCalledWith(expect.objectContaining({ tokens: expect.objectContaining({ prompt_tokens: 7, completion_tokens: 0 }) }));
  });

  it("relays actionable upstream image errors with request IDs and retry timing", async () => {
    const error = { message: "Image unavailable", type: "image_fetch_unavailable", request_id: "req" };
    vi.stubGlobal("fetch", async () => Response.json({ error }, { status: 503, headers: { "x-request-id": "req", "retry-after": "5" } }));
    const result = await handleEmbeddingsCore({ body: { input: [image("https://example.org/img")] }, credentials, modelInfo });
    expect(result.status).toBe(503);
    expect(await result.response.json()).toEqual({ error });
    expect(result.response.headers.get("x-request-id")).toBe("req");
    expect(result.response.headers.get("retry-after")).toBe("5");
  });
});
