import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  pro: { id: "nano", provider: "nanogpt", apiKey: "pro-key", authType: "apikey", isActive: true },
  paid: { id: "paid", provider: "nanogpt-payg", apiKey: "paid-key", authType: "apikey", isActive: true },
  network: vi.fn(),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: local.network }));
vi.mock("@/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({ get: async () => null, getAll: async () => ({}), set: async () => {} }) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({ nanoGptAutoSyncModels: true }) }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/models", () => ({ getProviderConnectionById: async (id) => id === "paid" ? local.paid : local.pro }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "test-machine" }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async () => [local.pro, local.paid],
  getApiKeyByKey: async () => ({ isActive: true }),
  getProviderConnectionById: async (id) => id === "paid" ? local.paid : local.pro,
  updateProviderConnection: vi.fn(),
  getCombos: async () => [],
  getCustomModels: async () => [],
  getModelAliases: async () => ({}),
}));

import { handleImageGenerationCore } from "open-sse/handlers/imageGenerationCore.js";
import { getNanoGptUsage } from "open-sse/services/usage/nanogpt.js";
import { buildModelsList } from "@/app/api/v1/models/route.js";
import { GET as dashboard } from "@/app/api/providers/[id]/models/route.js";
import { GET as modelInfo } from "@/app/api/v1/models/info/route.js";

const api = "https://api.nano-gpt.com/api/v1";
const sub = "https://api.nano-gpt.com/api/subscription/v1";
const image = (id, price) => ({ id, name: id.toUpperCase(), category: "image", architecture: { output_modalities: ["image"] },
  pricing: { per_image: { "1024*1024": price }, currency: "USD" } });
const proImages = [image("hidream", 0.0153)];
const editOnly = image("edit-only", 0.05);
editOnly.architecture.input_modalities = ["image"];
const paidImages = [...proImages, image("flux-pro", 0.05), editOnly];
let proKey, paidKey, usage, generated, generations;

beforeEach(() => {
  globalThis._nanoGptMediaCatalog?.clear();
  for (const cache of Object.values(globalThis._nanoGptCatalog || {})) cache.snapshot = null;
  proKey = { status: "active", budget_diagnostics: { effective_billing_mode: "subscription_only" } };
  paidKey = { status: "active", budget_diagnostics: { effective_billing_mode: "payg_only" } };
  usage = { active: true, state: "active", limits: { weeklyInputTokens: 60_000_000, dailyImages: 100 },
    weeklyInputTokens: { used: 0, remaining: 60_000_000, percentUsed: 0, resetAt: Date.UTC(2026, 11, 21) },
    dailyImages: { used: 40, remaining: 60, percentUsed: 0.4, resetAt: Date.UTC(2026, 11, 18) } };
  generated = { created: 1, data: [{ b64_json: "aW1n" }], cost: 0.05, paymentSource: "USD", remainingBalance: 12.34 };
  generations = [];
  const respond = async (url, options = {}) => {
    const auth = options.headers?.Authorization;
    if (url === `${sub}/image-models`) return Response.json({ data: proImages });
    if (url === `${api}/image-models`) return Response.json({ data: paidImages });
    if (url.endsWith("/models?detailed=true")) return Response.json({ data: [{ id: "chat-model" }] });
    if (url === `${api}/api-keys/current`) return Response.json(auth === "Bearer pro-key" ? proKey : paidKey);
    if (url === `${sub}/usage`) return Response.json(usage);
    if (url === `${api}/images/generations`) {
      generations.push({ auth, body: JSON.parse(options.body) });
      return Response.json(generated);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  local.network.mockImplementation(respond);
});
afterEach(() => vi.clearAllMocks());

const generate = async (provider, model, body = {}) => {
  const costs = [];
  const result = await handleImageGenerationCore({
    body: { prompt: "a heron", size: "1024x1024", ...body },
    modelInfo: { provider, model },
    credentials: { apiKey: provider === "nanogpt" ? "pro-key" : "paid-key" },
    onUsage: (value) => costs.push(value),
  });
  return { result, costs, body: await result.response.json() };
};

describe("NanoGPT image generation", () => {
  it("bills PAYG explicitly, strips client extensions and account fields, and records the reported cost", async () => {
    const { result, costs, body } = await generate("nanogpt-payg", "flux-pro", {
      n: 1, provider: { only: ["x"] }, billing_mode: "subscription", models: ["other"],
    });
    expect(result.success).toBe(true);
    expect(generations).toEqual([{ auth: "Bearer paid-key",
      body: { model: "flux-pro", n: 1, prompt: "a heron", size: "1024x1024", billing_mode: "paygo" } }]);
    expect(body).toEqual({ created: 1, data: [{ b64_json: "aW1n" }] });
    expect(costs[0]).toMatchObject({ cost: 0.05, cost_source: "upstream" });
  });

  it("limits Pro to subscription image models without sending a request", async () => {
    const { result } = await generate("nanogpt", "flux-pro");
    expect(result.status).toBe(400);
    expect(generations).toHaveLength(0);
  });

  it("does not dispatch edit-only models through text-to-image", async () => {
    expect((await generate("nanogpt-payg", "edit-only")).result.status).toBe(400);
    expect(generations).toHaveLength(0);
  });

  it("uses Pro's daily image allowance, not balance, and estimates cost from the listed price", async () => {
    delete generated.cost;
    usage.weeklyInputTokens = { degraded: true };
    const { result, costs } = await generate("nanogpt", "hidream", { n: 2 });
    expect(result.success).toBe(true);
    expect(generations[0].body).toEqual({ model: "hidream", n: 2, prompt: "a heron", size: "1024x1024" });
    expect(costs[0]).toMatchObject({ cost: 0.0153, cost_source: "estimate" });

    usage.dailyImages = { used: 99, remaining: 1, percentUsed: 0.99, resetAt: Date.UTC(2026, 11, 18) };
    expect((await generate("nanogpt", "hidream", { n: 2 })).result.status).toBe(429);
    usage.limits.dailyImages = null;
    expect((await generate("nanogpt", "hidream")).result.status).toBe(403);
    expect(generations).toHaveLength(1);
  });

  it("rejects a Pro key that can spend balance and a PAYG key restricted to the subscription", async () => {
    proKey.budget_diagnostics.effective_billing_mode = "subscription_first";
    expect((await generate("nanogpt", "hidream")).result.status).toBe(403);
    paidKey.budget_diagnostics.effective_billing_mode = "subscription_only";
    expect((await generate("nanogpt-payg", "flux-pro")).result.status).toBe(403);
    expect(generations).toHaveLength(0);
  });

  it("shows the daily image allowance in Pro quotas", async () => {
    const { quotas } = await getNanoGptUsage("pro-key");
    expect(quotas["Daily images"]).toMatchObject({ used: 40, total: 100, remaining: 60, unit: "images" });
  });

  it("lists image models only for image requests and per provider catalog", async () => {
    const images = (await buildModelsList(["image"])).map((model) => model.id);
    expect(images).toEqual(expect.arrayContaining(["nanogpt/hidream", "nanogpt-payg/hidream", "nanogpt-payg/flux-pro"]));
    expect(images).not.toContain("nanogpt/flux-pro");
    expect(images).not.toContain("nanogpt-payg/edit-only");
    const chat = (await buildModelsList(["llm"])).map((model) => model.id);
    expect(chat.some((id) => id.endsWith("/hidream"))).toBe(false);
    const request = new Request("http://localhost/api/providers/nano/models?kind=image");
    const listed = await (await dashboard(request, { params: Promise.resolve({ id: "nano" }) })).json();
    expect(listed.models).toEqual([{ id: "hidream", name: "HIDREAM", kind: "image", type: "image", params: ["n", "size", "response_format"] }]);
    const detail = await modelInfo(new Request("http://localhost/v1/models/info?id=nanogpt/hidream&kind=image"));
    expect(await detail.json()).toMatchObject({ id: "nanogpt/hidream", kind: "image", endpoint: "/v1/images/generations" });
    const notOffered = new Request("http://localhost/api/providers/nano/models?kind=embedding");
    expect(await (await dashboard(notOffered, { params: Promise.resolve({ id: "nano" }) })).json()).toMatchObject({ models: [] });
  });
});
