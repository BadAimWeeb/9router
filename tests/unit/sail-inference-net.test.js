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
import { validateSystemoneNode } from "@/app/api/provider-nodes/systemone.js";

const fixture = vi.hoisted(() => ({
  node: { type: "custom-systemone", id: "custom-systemone-sample", prefix: "scorer", baseUrl: "https://example.org/api/v2" },
  save: vi.fn(),
}));
vi.mock("@/models", () => ({ getProviderNodes: async () => [fixture.node] }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}), getProviderNodes: async ({ type }) => type === fixture.node.type ? [fixture.node] : [],
  getCombos: async () => [], getModelAliases: async () => ({}),
  getCustomModels: async () => [
    { providerAlias: fixture.node.id, type: "systemone", id: "rank", upstreamModelId: "team/rank-v2" },
    { providerAlias: "inference-net", type: "systemone", id: "team/classifier" },
  ],
  getProviderConnections: async () => [
    { provider: "sail" }, { provider: "inference-net" }, { provider: fixture.node.id, providerSpecificData: fixture.node },
  ],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/pricingRepo.js", () => ({ getUserPricing: async () => ({}) }));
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

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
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
