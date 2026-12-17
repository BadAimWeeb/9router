import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  connection: { id: "nano", provider: "nanogpt", apiKey: "fixture-key", authType: "apikey", isActive: true,
    providerSpecificData: { enabledModels: ["vendor/paid"] } },
  paid: { id: "paid", provider: "nanogpt-payg", apiKey: "paid-key", authType: "apikey", isActive: true },
  auto: true, snapshot: null, network: vi.fn(), update: vi.fn(),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: local.network }));
vi.mock("@/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({
  get: async () => local.snapshot,
  getAll: async () => local.prices,
  set: async (_, value) => { local.snapshot = value; },
}) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({ nanoGptAutoSyncModels: local.auto }) }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/models", () => ({ getProviderConnectionById: async (id) => id === "paid" ? local.paid : local.connection }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "test-machine" }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async () => [local.connection, { ...local.connection, id: "another-key" }, ...(local.includePaid ? [local.paid] : [])],
  getApiKeyByKey: async () => ({ isActive: true, quotaAccess: "anonymized-aggregate" }),
  getProviderConnectionById: async (id) => id === "paid" ? local.paid : local.connection,
  updateProviderConnection: local.update,
  getCombos: async () => [],
  getCustomModels: async () => [{ providerAlias: "nanogpt", id: "vendor/paid" }],
  getModelAliases: async () => ({ shortcut: "nanogpt/vendor/alias-escape" }),
}));

import { getExecutor } from "open-sse/executors/index.js";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { resolveNanoGptModels } from "open-sse/services/nanogptModels.js";
import { parseQuotaData } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import { POST as validate } from "@/app/api/providers/validate/route.js";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { GET as dashboard } from "@/app/api/providers/[id]/models/route.js";
import { buildModelsList } from "@/app/api/v1/models/route.js";
import { buildModelGroups } from "@/shared/utils/selectableModels.js";
import { getPricingForModel } from "@/lib/db/repos/pricingRepo.js";
import { resolveRequestCost } from "@/lib/db/repos/usageRepo.js";

const base = "https://api.nano-gpt.com/api/subscription/v1";
const modelUrl = `${base}/models?detailed=true`;
const keyUrl = "https://api.nano-gpt.com/api/v1/api-keys/current";
const general = "https://api.nano-gpt.com/api/v1";
const paidId = "openai/gpt-6.1-sol";
const balanceUrl = "https://api.nano-gpt.com/api/check-balance";
const id = "z-ai/glm-5.3:thinking";
const resetAt = Date.UTC(2026, 11, 21);
const credentials = { apiKey: "fixture-key", accessToken: "wrong-key" };
const messages = [{ role: "user", content: "hello" }];
const dispatch = (model = id, body = {}, extra = {}) => getExecutor("nanogpt").execute({
  model, credentials, stream: false, body: { model, messages, ...body }, ...extra,
});
const catalog = async (refresh = false) => {
  const req = new Request(`http://localhost/api/providers/nano/models${refresh ? "?refresh=1" : ""}`);
  return (await dashboard(req, { params: Promise.resolve({ id: "nano" }) })).json();
};
const checkKey = async (connection = local.connection) => (await validate(new Request("http://localhost/api/providers/validate", {
  method: "POST", body: JSON.stringify(connection),
}))).json();
let current, usage, rows, paidKey, wallet;

beforeEach(() => {
  vi.clearAllMocks();
  local.auto = true;
  local.prices = {};
  vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
  local.snapshot = null;
  local.includePaid = false;
  for (const cache of Object.values(globalThis._nanoGptCatalog)) cache.snapshot = null;
  paidKey = { status: "active", budget_diagnostics: { effective_billing_mode: "payg_only" } };
  wallet = { usd_balance: "4.50", usd_spendable_balance: "3.75", nano_balance: "1.125", nanoDepositAddress: "private-wallet" };
  current = { status: "active", budget_diagnostics: { effective_billing_mode: "subscription_only" } };
  usage = { active: true, state: "active", limits: { weeklyInputTokens: 60_000_000 },
    weeklyInputTokens: { used: 15_000_000, remaining: 45_000_000, percentUsed: 0.25, resetAt },
    routing: { recommendedMode: "subscription", subscriptionQuotaAvailable: true } };
  rows = [{ id, name: "GLM", context_length: 1_000_000, max_output_tokens: 131072,
    capabilities: { vision: true, reasoning: true, tool_calling: true } }];
  rows[0].pricing = { currency: "USD", unit: "per_million_tokens", prompt: 1, completion: 4 };
  local.network.mockImplementation(async (url, options) => {
    if (url === modelUrl) return rows === null ? new Response(null, { status: 503 }) : Response.json({ data: rows });
    if (url === `${general}/models?detailed=true`) return Response.json({ data: [
      ...rows, { id: "nanogpt/coding-router:max" },
      { id: paidId, pricing: { unit: "per_million_tokens", currency: "USD", prompt: 2, completion: 10,
        cacheReadInputPer1kTokens: 0.0001, cacheWriteInputPer1kTokens: 0.0025,
        firstContextThresholdTokens: 272000, inputPer1kTokensAboveFirstThreshold: 0.004, outputPer1kTokensAboveFirstThreshold: 0.015 } },
    ] });
    if (options.headers.Authorization === "Bearer paid-key") {
      if (url === keyUrl) return Response.json(paidKey);
      if (url === balanceUrl && options.method === "POST") return Response.json(wallet);
      if (url === `${general}/chat/completions`) return Response.json({ choices: [{ message: { content: "paid" } }] });
      throw new Error(`Unexpected paid URL: ${url}`);
    }
    if (options.headers.Authorization !== "Bearer fixture-key") return new Response(null, { status: 401 });
    if (url === keyUrl) return Response.json(current);
    if (url === `${base}/usage`) return Response.json(usage);
    if (url === `${base}/chat/completions`) return Response.json({ choices: [{ message: { content: "ok" } }] });
    throw new Error(`Unexpected URL: ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const cache of Object.values(globalThis._nanoGptCatalog)) cache.snapshot = null;
});

describe("NanoGPT Pro", () => {
  it("validates new and saved keys with read-only diagnostics, not a public catalog or paid ping", async () => {
    expect(await checkKey()).toMatchObject({ valid: true });
    current.budget_diagnostics.effective_billing_mode = null;
    expect(await checkKey()).toMatchObject({ valid: false, error: expect.stringMatching(/Subscription only/) });
    expect(await testSingleConnection("nano")).toMatchObject({ valid: false, error: expect.stringMatching(/Subscription only/) });
    expect(local.update).toHaveBeenCalledWith("nano", expect.objectContaining({ testStatus: "error" }));
    expect(local.network.mock.calls.every(([url, options]) => [keyUrl, `${base}/usage`].includes(url) && options.method === "GET")).toBe(true);
  });

  it("keeps subscription IDs and capabilities across pickers and the gateway without merging custom, alias or connection IDs", async () => {
    rows.push({ id: "a:online" }, { id: "b:fast" }, { id: "media", architecture: { output_modalities: ["image"] } });
    const { models } = await catalog();
    expect(models.map((m) => m.id)).toEqual([id]);
    expect(models[0]).toMatchObject({ isVL: true, isReasoning: true, contextLength: 1_000_000, maxTokens: 131072 });
    const listed = (await buildModelsList(["llm"])).filter((model) => model.owned_by === "nanogpt");
    expect(listed.map((m) => m.id)).toEqual([`nanogpt/${id}`]);
    expect(listed[0]).toMatchObject({ context_length: 1_000_000, max_completion_tokens: 131072, capabilities: { vision: true, tools: true } });
    const groups = buildModelGroups({ connections: [{ ...local.connection, providerSpecificData: {} }], liveModels: { nanogpt: models },
      modelAliases: { paid: "nanogpt/paid" }, customModels: [{ providerAlias: "nanogpt", id: "paid" }], kindFilter: "llm" });
    expect(groups.nanogpt.models.map((model) => model.value)).toEqual([`nanogpt/${id}`]);
    expect(local.network.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  });

  it("refreshes expired lists on use, pins the manual snapshot across reloads and honors revocation", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    await Promise.all([resolveNanoGptModels("nanogpt"), resolveNanoGptModels("nanogpt")]);
    expect(local.network).toHaveBeenCalledTimes(1);
    rows = [{ id: "vendor/new" }];
    now.mockReturnValue(400000);
    local.auto = false;
    globalThis._nanoGptCatalog.nanogpt.snapshot = null;
    expect((await catalog()).models[0].id).toBe(id);
    expect(local.network).toHaveBeenCalledTimes(1);
    expect((await catalog(true)).models[0].id).toBe("vendor/new");
    expect((await dispatch()).response.status).toBe(400);
    local.auto = true;
    now.mockReturnValue(800000);
    rows = [];
    expect((await catalog()).models).toEqual([]);
    expect((await dispatch("vendor/new")).response.status).toBe(400);
  });

  it("fails closed when a subscription list cannot be refreshed", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    await catalog();
    now.mockReturnValue(400000);
    rows = null;
    expect((await dispatch()).response.status).toBe(503);
    expect(local.network.mock.calls.every(([url]) => url === modelUrl)).toBe(true);
  });

  it("checks the routed model and key on each dispatch, including nested vendor IDs and thinking suffixes", async () => {
    const tool = { type: "function", function: { name: "lookup", parameters: { type: "object", properties: { cache_control: { type: "string" } } } } };
    const { response } = await dispatch(`${id}(high)`, {
      model: "vendor/paid", billing_mode: "paygo", provider: "paid", memory: true, web_search: { enabled: true },
      models: ["vendor/paid"], tools: [{ ...tool, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral" } }] }],
    }, { providerOverrides: { headers: { "X-Billing-Mode": "paygo", "X-Provider": "other", Authorization: "Bearer wrong-key" } } });
    expect(response.status).toBe(200);
    const [url, options] = local.network.mock.calls.at(-1);
    expect(url).toBe(`${base}/chat/completions`);
    expect(options.headers).toEqual({ Authorization: "Bearer fixture-key", "Content-Type": "application/json" });
    expect(JSON.parse(options.body)).toEqual({ model: id, messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }], stream: false, tools: [tool], include_usage: true });
    current.budget_diagnostics.effective_billing_mode = "payg_only";
    expect((await dispatch()).response.status).toBe(403);
    for (const model of ["vendor/paid", `${id}:fast`, `${id}:online`, `${id}:memory`]) {
      expect((await dispatch(model, { model: id })).response.status).toBe(400);
    }
    expect(local.network.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
  });

  it.each([undefined, { include_usage: false }])("requests usage on streams despite client options (%j)", async (stream_options) => {
    const { response } = await dispatch(id, { stream_options }, { stream: true });
    expect(response.status).toBe(200);
    const [url, options] = local.network.mock.calls.at(-1);
    expect(url).toBe(`${base}/chat/completions`);
    expect(JSON.parse(options.body)).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it("does not sum shared NanoGPT subscription quotas across keys or report a negative allowance", async () => {
    const { GET } = await import("@/app/api/quota/route.js");
    usage.weeklyInputTokens.used = 62_000_000;
    const request = new Request("http://localhost/api/quota", { headers: { Authorization: "Bearer local" } });
    const result = await (await GET(request)).json();
    expect(result.aggregated).toEqual([]);
    expect(result.connections).toHaveLength(2);
    expect(result.connections[0].quotas.Weekly).toMatchObject({ total: 60_000_000, remaining: 0, remainingPercentage: 0 });
  });

  it("does not dispatch when subscription status, model access or routing disallows it", async () => {
    usage.active = false;
    expect((await dispatch()).response.status).toBe(403);
    usage.active = true;
    current.allowedModelsMode = "custom";
    current.allowedModels = {};
    expect((await dispatch()).response.status).toBe(403);
    current.allowedModels[id] = true;
    usage.routing.recommendedMode = "paygo";
    expect((await dispatch()).response.status).toBe(503);
    expect(local.network.mock.calls.some(([, options]) => options.method === "POST")).toBe(false);
  });

  it("shows provider-weighted weekly units and UTC reset, not raw chat counts or the billing-period date", async () => {
    const data = await getUsageForProvider(local.connection);
    expect(parseQuotaData("nanogpt", data)).toMatchObject([{ name: "Weekly", used: 15_000_000, total: 60_000_000,
      remainingPercentage: 75, unit: "input-token units", resetAt: "2026-12-21T00:00:00.000Z" }]);
    usage.weeklyInputTokens.used = 60_000_010;
    expect((await getUsageForProvider(local.connection)).quotas.Weekly).toMatchObject({ used: 60_000_010, remaining: 0, remainingPercentage: 0 });
    expect((await dispatch()).response.status).toBe(429);
    usage.weeklyInputTokens = { degraded: true, used: null };
    expect((await getUsageForProvider(local.connection)).message).toMatch(/unavailable/);
    expect((await dispatch()).response.status).toBe(503);
    expect(local.network.mock.calls.some(([, options]) => options.method === "POST")).toBe(false);
  });
});

describe("NanoGPT Pay-As-You-Go", () => {
  const pay = (model, credentials = local.paid) => getExecutor("nanogpt-payg").execute({
    model, credentials, stream: false,
    body: { model: "other", messages, billingMode: "subscription", billing_mode: "subscription", models: ["other"] },
    providerOverrides: { headers: { "X-Billing-Mode": "subscription", Authorization: "Bearer fixture-key" } },
  });

  it("publishes included and paid models separately, preserving catalog suffixes, pricing and Pro sync settings", async () => {
    local.includePaid = true;
    local.auto = false;
    const response = await dashboard(new Request("http://localhost/api/providers/paid/models"), { params: { id: "paid" } });
    expect((await response.json()).models.map((m) => m.id)).toEqual([id, "nanogpt/coding-router:max", paidId]);
    expect(local.network.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
    expect((await catalog()).models).toEqual([]);
    await catalog(true);
    const listed = (await buildModelsList(["llm"])).filter((m) => m.owned_by.startsWith("nanogpt"));
    expect(listed.map((m) => m.id)).toEqual([`nanogpt/${id}`, `nanogpt-payg/${id}`, "nanogpt-payg/nanogpt/coding-router:max", `nanogpt-payg/${paidId}`]);
    expect(listed.at(-1).pricing).toMatchObject({ prompt: "0.000002", completion: "0.00001" });
    expect(Number(listed.at(-1).pricing.input_cache_read)).toBeCloseTo(1e-7, 12);
    expect(await getPricingForModel("nanogpt-payg", paidId)).toMatchObject({ input: 2, output: 10, cached: 0.1, cache_creation: 2.5,
      long_context: { threshold: 272000, input: 4, output: 15 } });
    expect(await getPricingForModel("nanogpt", paidId)).toMatchObject({ input: 2, output: 10 });
    local.prices["nanogpt-payg"] = { [id]: { input: 3, output: 6 } };
    expect(await getPricingForModel("nanogpt", id)).toEqual({ input: 3, output: 6 });
    local.prices.nanogpt = { [id]: { input: 0, output: 0 } };
    expect(await getPricingForModel("nanogpt", id)).toEqual({ input: 0, output: 0 });
  });

  it("uses cached-token catalog rates for Pro regardless of the reported charge", async () => {
    const model = "minimax/minimax-m4";
    rows = [{ id: model, name: "MiniMax M4", pricing: { currency: "USD", unit: "per_million_tokens",
      prompt: 0.8, completion: 3.1, cacheReadInputPer1kTokens: 0.00005 } }];
    const listed = (await buildModelsList(["llm"])).find(m => m.id === `nanogpt/${model}`);
    expect(Number(listed.pricing.prompt)).toBeCloseTo(0.0000008, 12);
    const tokens = { prompt_tokens: 1000, cached_tokens: 400, completion_tokens: 200 };
    const result = await resolveRequestCost("nanogpt", model, tokens);
    expect(result.costSource).toBe("estimate");
    expect(result.cost).toBeCloseTo(0.00112, 10);
    const { getRequestCostBreakdown } = await import("@/lib/db/repos/usageRepo.js");
    for (const billedCost of [0, 0.075]) {
      const usage = { ...tokens, cost: billedCost, currency: "USD" };
      const breakdown = await getRequestCostBreakdown("nanogpt", model, usage);
      expect(breakdown).toMatchObject({ method: "provider_catalog", billedCost, billedCurrency: "USD" });
      expect(breakdown.estimatedCost).toBeCloseTo(0.00112, 10);
      expect(await resolveRequestCost("nanogpt-payg", model, usage)).toEqual({
        cost: billedCost, costSource: "upstream", costMethod: "provider_reported",
      });
    }
    expect(local.network.mock.calls.every(([url]) => url === modelUrl)).toBe(true);
  });

  it("matches a renamed model by its unique PAYG name without admitting a paid ID", async () => {
    local.auto = false;
    local.snapshot = { models: [{ id: "vendor/pro-route", name: "Example Text" }] };
    rows = [{ id: "vendor/standard", name: "Example-Text", pricing: { currency: "USD", unit: "per_million_tokens", prompt: 1, completion: 4 } }];
    await resolveNanoGptModels("nanogpt");
    expect(await getPricingForModel("nanogpt", "vendor/pro-route")).toEqual({ input: 1, output: 4 });
    expect((await dispatch("vendor/standard")).response.status).toBe(400);
    rows.push({ ...rows[0], id: "other/conflicting" });
    await resolveNanoGptModels("nanogpt-payg", { forceRefresh: true });
    expect(await getPricingForModel("nanogpt", "vendor/pro-route")).toBeNull();
    expect(await getPricingForModel("nanogpt", "minimax/minimax-m4:thinking")).toMatchObject({ input: 0.8, output: 3.1, cached: 0.05 });
  });

  it.each(["payg_only", null])("forces billing_mode: paygo on paid-only and included chats (key mode %s)", async (mode) => {
    paidKey.budget_diagnostics.effective_billing_mode = mode;
    expect(await checkKey(local.paid)).toMatchObject({ valid: true });
    expect(await testSingleConnection("paid")).toMatchObject({ valid: true });
    for (const model of [paidId, id, "nanogpt/coding-router:max"]) {
      expect((await pay(model)).response.status).toBe(200);
      const [url, options] = local.network.mock.calls.at(-1);
      expect(url).toBe(`${general}/chat/completions`);
      expect(options.headers.Authorization).toBe("Bearer paid-key");
      expect(JSON.parse(options.body)).toEqual({ model, messages, stream: false, billing_mode: "paygo", include_usage: true });
    }
    expect(local.network.mock.calls.some(([url]) => url.includes("/subscription/"))).toBe(false);
  });

  it("never switches billing paths when a model or key belongs to the other mode", async () => {
    expect((await pay(id, credentials)).response.status).toBe(403);
    expect((await dispatch(paidId)).response.status).toBe(400);
    paidKey.budget_diagnostics.effective_billing_mode = "subscription_only";
    expect(await checkKey(local.paid)).toMatchObject({ valid: false, error: expect.stringMatching(/NanoGPT Pro/) });
    expect((await pay(paidId)).response.status).toBe(403);
    expect(local.network.mock.calls.some(([, options]) => options.method === "POST")).toBe(false);
  });

  it("does not retry or fall back to Pro after a balance rejection", async () => {
    const original = local.network.getMockImplementation();
    local.network.mockImplementation((url, options) => url === `${general}/chat/completions`
      ? Response.json({ error: { code: "insufficient_balance" } }, { status: 402 }) : original(url, options));
    const { response } = await pay(id);
    expect(response.status).toBe(402);
    expect((await response.json()).error.code).toBe("insufficient_balance");
    expect(local.network.mock.calls.filter(([, opts]) => opts.method === "POST")).toHaveLength(1);
    expect(local.network.mock.calls.some(([url]) => url.includes("/subscription/"))).toBe(false);
  });

  it("reports separate balances and known USD budgets, never wallet addresses or imaginary spendable funds", async () => {
    paidKey.budget_diagnostics.budgets = [
      { source: "api_key_daily", currency: "USD", limit: 10, spent: 3.5, status: "available", resets_at: "2026-12-21T00:00:00Z" },
      { source: "team_monthly", currency: "USD", limit: 123, spent: 80, status: "redacted" },
    ];
    const data = await getUsageForProvider(local.paid, null, { force: true });
    expect(parseQuotaData("nanogpt-payg", data)).toMatchObject([
      { name: "Spendable USD", total: 3.75, isCreditBalance: true, currency: "USD" },
      { name: "Nano balance", total: 1.125, isCreditBalance: true, currency: "NANO" },
      { name: "API key daily", total: 10, used: 3.5, unit: "USD", resetAt: "2026-12-21T00:00:00.000Z" },
    ]);
    expect(JSON.stringify(data)).not.toContain("private-wallet");
    expect(await getUsageForProvider(local.paid)).toEqual(data);
    expect(local.network.mock.calls.filter(([url]) => url === balanceUrl)).toHaveLength(1);
    wallet.usd_spendable_balance = null;
    const fallback = await getUsageForProvider(local.paid, null, { force: true });
    expect(fallback.quotas["USD balance"].total).toBe(4.5);
    expect(fallback.quotas["Spendable USD"]).toBeUndefined();
  });
});
