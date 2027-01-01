import { dashboardRequest } from "../auth/dashboardRequest.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({ fetch: vi.fn(), settings: {}, discovery: null }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fx.fetch }));
vi.mock("@/lib/db/repos/settingsRepo.js", async (original) => ({
  ...await original(),
  getPasswordSessionVersion: async () => null,
  getSettings: async () => fx.settings,
  updateSettings: async (patch) => Object.assign(fx.settings, typeof patch === "function" ? patch(fx.settings) : patch),
}));
vi.mock("@/lib/db/helpers/kvStore.js", async (original) => ({
  ...await original(),
  makeKv: () => ({ get: async () => null, set: async () => {} }),
  makeExpiringKeys: () => ({ get: async () => null }),
}));
vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: async () => {}, saveRequestDetail: async () => {}, saveRequestUsage: async () => {},
  trackPendingRequest: () => null,
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: async (provider) => ({ apiKey: provider, connectionId: provider }),
  clearAccountError: async () => {}, markAccountUnavailable: async () => ({ shouldFallback: false }),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials,
}));

import { GET, PUT } from "@/app/api/providers/nanogpt-payg/upstream-provider/route.js";
import { PATCH } from "@/app/api/settings/route.js";
import { handleChat } from "@/sse/handlers/chat.js";
import { getExecutor } from "open-sse/executors/index.js";
import { FORMATS } from "open-sse/translator/formats.js";

const origin = "https://api.nano-gpt.com";
const paid = `${origin}/api/v1`;
const pro = `${origin}/api/subscription/v1`;
const id = "z-ai/glm-5.3:thinking";
const otherId = "moonshotai/kimi-k2.6";
const discoveryUrl = `${origin}/api/models/${encodeURIComponent(id)}/providers`;
const messages = [{ role: "user", content: "Hello" }];
const settingsRequest = (model = id, body) => new Request(`http://localhost/api/providers/nanogpt-payg/upstream-provider?${new URLSearchParams({ model })}`,
  body === undefined ? undefined : { method: "PUT", body: JSON.stringify(body) });
const setDefault = (slug) => PUT(settingsRequest(id, { slug }));
const chat = (model) => handleChat(new Request("http://localhost/v1/chat/completions", {
  method: "POST", headers: { "X-Provider": "injected" },
  body: JSON.stringify({ model, messages, stream: false, billing_mode: "subscription", provider: { only: ["injected"] } }),
}));
const lastInference = () => {
  const [url, options] = fx.fetch.mock.calls.filter(([, opts]) => opts.method === "POST").at(-1);
  return { url, headers: options.headers, body: JSON.parse(options.body) };
};

beforeEach(() => {
  fx.settings = { providerOverrides: { "nanogpt-payg": { headers: { "X-Provider": "injected" } } } };
  fx.discovery = { supportsProviderSelection: true, providers: [
    { provider: "parasail", displayName: "Parasail", available: true },
    { provider: "deepinfra", available: true },
    { provider: "offline", available: false },
    { provider: "invalid,slug", available: true },
  ] };
  for (const cache of Object.values(globalThis._nanoGptCatalog)) cache.snapshot = null;
  fx.fetch.mockReset().mockImplementation(async (url, options) => {
    if (url === discoveryUrl) return fx.discovery ? Response.json(fx.discovery) : new Response(null, { status: 503 });
    if ([`${paid}/models?detailed=true`, `${pro}/models?detailed=true`].includes(url)) {
      return Response.json({ data: [id, otherId].map(model => ({ id: model, pricing: { unit: "per_million_tokens", prompt: 1, completion: 2 } })) });
    }
    if (url === `${paid}/api-keys/current`) {
      const mode = options.headers.Authorization === "Bearer nanogpt-payg" ? "payg_only" : "subscription_only";
      return Response.json({ status: "active", budget_diagnostics: { effective_billing_mode: mode } });
    }
    if (url === `${pro}/usage`) return Response.json({ active: true, state: "active",
      limits: { weeklyInputTokens: 10000 }, weeklyInputTokens: { used: 0 },
      routing: { recommendedMode: "subscription", subscriptionQuotaAvailable: true } });
    if ([`${paid}/chat/completions`, `${pro}/chat/completions`, `${paid}/responses`].includes(url)) {
      return Response.json({ id: "response", object: "chat.completion", model: id, choices: [
        { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
      ] });
    }
    throw new Error(`Unexpected upstream request: ${url}`);
  });
});

describe("NanoGPT upstream selection", () => {
  it("discovers public, available providers using the encoded model identity and no credentials", async () => {
    expect(await (await GET(settingsRequest())).json()).toEqual({ slug: null, providers: [
      { slug: "parasail", name: "Parasail" }, { slug: "deepinfra", name: "deepinfra" },
    ] });
    expect(fx.fetch).toHaveBeenCalledWith(discoveryUrl, expect.objectContaining({ redirect: "error" }));
    expect(fx.fetch.mock.calls[0][1]).not.toHaveProperty("headers");
    expect((await GET(settingsRequest("../api-keys/current"))).status).toBe(400);
    expect(fx.fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects unsupported or unavailable pins but can clear an existing default during a discovery outage", async () => {
    expect((await setDefault("offline")).status).toBe(400);
    expect((await setDefault("parasail")).status).toBe(200);
    fx.discovery = { supportsProviderSelection: false };
    expect(await (await GET(settingsRequest())).json()).toEqual({ slug: "parasail", providers: [] });
    expect((await setDefault("deepinfra")).status).toBe(400);
    fx.discovery = null;
    expect((await setDefault("deepinfra")).status).toBe(503);
    expect(await (await GET(settingsRequest())).json()).toMatchObject({ slug: "parasail", providers: [], warning: expect.any(String) });
    expect(await (await setDefault(null)).json()).toEqual({ slug: null });
    expect(await (await GET(settingsRequest())).json()).toMatchObject({ slug: null });
  });

  it("dispatches the saved pin for that model only, honors a request tag, and restores automatic routing when cleared", async () => {
    expect((await setDefault("parasail")).status).toBe(200);
    const patch = await PATCH(dashboardRequest("http://localhost/api/settings", {
      method: "PATCH", body: JSON.stringify({ nanoGptPaygProviderDefaults: { [id]: "injected" } }),
    }));
    expect(patch.status).toBe(200);
    expect((await chat(`nanogpt-payg/${id}(high)`)).status).toBe(200);
    expect(lastInference()).toMatchObject({ url: `${paid}/chat/completions`, body: {
      model: id, billing_mode: "paygo", provider: { only: ["parasail"], allow_fallbacks: false },
    } });
    expect(lastInference().headers).not.toHaveProperty("X-Provider");
    expect((await chat(`nanogpt-payg/${id}[deepinfra]`)).status).toBe(200);
    expect(lastInference().body.provider).toEqual({ only: ["deepinfra"], allow_fallbacks: false });
    expect((await chat(`nanogpt-payg/${otherId}`)).status).toBe(200);
    expect(lastInference().body).not.toHaveProperty("provider");
    expect((await setDefault(null)).status).toBe(200);
    expect((await chat(`nanogpt-payg/${id}`)).status).toBe(200);
    expect(lastInference().body).not.toHaveProperty("provider");
  });

  it("does not send an upstream pin on a subscription request for the same model", async () => {
    expect((await setDefault("parasail")).status).toBe(200);
    expect((await chat(`nanogpt/${id}`)).status).toBe(200);
    expect(lastInference().url).toBe(`${pro}/chat/completions`);
    expect(lastInference().body).not.toHaveProperty("provider");
    expect(lastInference().body).not.toHaveProperty("billing_mode");
    expect((await chat(`nanogpt/${id}[parasail]`)).status).toBe(400);
    expect(fx.fetch.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
  });

  it("keeps the strict pin on the native PAYG Responses transport", async () => {
    const result = await getExecutor("nanogpt-payg").execute({
      model: id, upstreamProvider: "parasail", body: { input: "Hello", provider: "injected" }, stream: false,
      credentials: { apiKey: "nanogpt-payg", runtimeTransport: { format: FORMATS.OPENAI_RESPONSES } },
    });
    expect(result.response.status).toBe(200);
    expect(lastInference()).toMatchObject({ url: `${paid}/responses`, body: {
      model: id, billing_mode: "paygo", provider: { only: ["parasail"], allow_fallbacks: false },
    } });
  });
});
