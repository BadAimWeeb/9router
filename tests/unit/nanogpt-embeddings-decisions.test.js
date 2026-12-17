import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  network: vi.fn(),
}));

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: local.network }));
vi.mock("@/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({
  get: async () => null,
  getAll: async () => ({}),
  set: async () => {},
}) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({ nanoGptAutoSyncModels: true }) }));

import { handleEmbeddingsCore } from "../../open-sse/handlers/embeddingsCore.js";
import { handleSystemoneCore, validateSystemonePayload } from "../../open-sse/handlers/systemoneCore.js";

const api = "https://api.nano-gpt.com/api/v1";
const sub = "https://api.nano-gpt.com/api/subscription/v1";
const keyUrl = `${api}/api-keys/current`;

const embeddingRows = [
  { id: "text-embedding-3-small", name: "Text Embedding 3 Small", dimensions: 1536,
    supports_dimensions: true, pricing: { per_million_tokens: 0.02, currency: "USD" } },
  { id: "cohere/embed-5-pro", name: "Embed 5 Pro", dimensions: 2048,
    supports_dimensions: false, pricing: { per_million_tokens: 0.15, currency: "USD" } },
];
const proDecisionRows = [{
  id: "typesafe/jev-1.13", name: "JEV 1.13",
  architecture: { output_modalities: ["decisions"] },
  pricing: { prompt: 0.02, completion: 0, currency: "USD", unit: "per_million_tokens" },
}];
const paidDecisionRows = [
  ...proDecisionRows,
  { id: "inception/mercury-decide", name: "Mercury Decide",
    architecture: { output_modalities: ["decisions"] },
    pricing: { prompt: 0.02, completion: 0, currency: "USD", unit: "per_million_tokens" } },
];

const choiceScoreNoul = {
  route: {
    type: "choice", instructions: "Which team?",
    criteria: { billing: "Billing", technical: "Technical", sales: "Sales" },
  },
  urgency: {
    type: "score", instructions: "How urgent?",
    criteria: ["none", "days", "1 business day", "immediate"],
  },
  needs_human_review: {
    type: "noul", instructions: "Need human review?",
    criteria: { true: "Yes", false: "No" },
  },
};

let proKey, paidKey, weekly, embeddingReply, decisionReply, embeddingCalls, decisionCalls;

function respond(url, options = {}) {
  const auth = options.headers?.Authorization;
  if (url === `${api}/embedding-models`) return Response.json({ data: embeddingRows });
  if (url === `${api}/decision-models?detailed=true`) return Response.json({ data: paidDecisionRows });
  if (url === `${sub}/models?detailed=true&output_modalities=decisions`) return Response.json({ data: proDecisionRows });
  if (url === keyUrl) return Response.json(auth === "Bearer pro-key" ? proKey : paidKey);
  if (url === `${sub}/usage`) return Response.json(weekly);
  if (url === `${api}/embeddings`) {
    embeddingCalls.push({ auth, body: JSON.parse(options.body) });
    return Response.json(embeddingReply);
  }
  if (url === `${api}/decisions`) {
    decisionCalls.push({ auth, body: JSON.parse(options.body) });
    return Response.json(decisionReply);
  }
  throw new Error(`Unexpected URL: ${url}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis._nanoGptMediaCatalog?.clear();
  for (const cache of Object.values(globalThis._nanoGptCatalog || {})) cache.snapshot = null;
  proKey = { status: "active", budget_diagnostics: { effective_billing_mode: "subscription_only" } };
  paidKey = { status: "active", budget_diagnostics: { effective_billing_mode: "payg_only" } };
  weekly = {
    active: true, state: "active",
    limits: { weeklyInputTokens: 60_000_000 },
    weeklyInputTokens: { used: 1_000, remaining: 59_999_000, resetAt: Date.UTC(2026, 11, 21) },
    routing: { recommendedMode: "subscription", subscriptionQuotaAvailable: true },
  };
  embeddingReply = {
    object: "list",
    data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
    model: "text-embedding-3-small",
    usage: { prompt_tokens: 100, total_tokens: 100 },
  };
  decisionReply = {
    id: "decision_1",
    model: "typesafe/jev-1.13",
    answers: {
      route: { type: "choice", choice: "billing", confidence: 0.97, probabilities: { billing: 0.97, technical: 0.02, sales: 0.01 } },
      urgency: { type: "score", score: 2.63, confidence: 0.81, legend: { 0: "none" }, probabilities: { 0: 0.01 } },
      needs_human_review: { type: "noul", noul: 0.84 },
    },
    usage: { input_tokens: 126, output_tokens: 8, cost: 0.000005292 },
    remainingBalance: 12.34,
    paymentSource: "USD",
  };
  embeddingCalls = [];
  decisionCalls = [];
  local.network.mockImplementation(respond);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function embed(provider, model, body = {}, credentials) {
  const result = await handleEmbeddingsCore({
    body: { model: `${provider}/${model}`, input: "hello", ...body },
    modelInfo: { provider, model },
    credentials: credentials || { apiKey: provider === "nanogpt-payg" ? "paid-key" : "pro-key" },
  });
  return { result, body: await result.response.json(), usage: result.usage };
}

async function decide(provider, model, body = {}, credentials) {
  const result = await handleSystemoneCore({
    body: { model: `${provider}/${model}`, state: "ticket", questions: choiceScoreNoul, ...body },
    modelInfo: { provider, model },
    credentials: credentials || { apiKey: provider === "nanogpt-payg" ? "paid-key" : "pro-key" },
  });
  return { result, body: await result.response.json(), usage: result.usage };
}

describe("NanoGPT embeddings", () => {
  it("bills PAYG explicitly, sends supported options only, and estimates cost from listed pricing", async () => {
    const { result, body, usage } = await embed("nanogpt-payg", "text-embedding-3-small", {
      input: ["a", "b"], encoding_format: "base64", dimensions: 512,
      billing_mode: "subscription", provider: { only: ["x"] }, user: "client-user", extra: true,
    });
    expect(result.success).toBe(true);
    expect(embeddingCalls).toEqual([{
      auth: "Bearer paid-key",
      body: { model: "text-embedding-3-small", input: ["a", "b"], encoding_format: "base64", dimensions: 512, billing_mode: "paygo" },
    }]);
    expect(usage).toMatchObject({
      prompt_tokens: 100, total_tokens: 100,
      cost: 100 * 0.02 / 1_000_000, cost_source: "estimate",
    });
    expect(body).toMatchObject({
      object: "list", model: "text-embedding-3-small",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
    });
  });

  it("rejects dimensions when the catalog says the model does not support them", async () => {
    const { result } = await embed("nanogpt-payg", "cohere/embed-5-pro", { dimensions: 1024 });
    expect(result.status).toBe(400);
    expect(embeddingCalls).toHaveLength(0);
  });

  it("rejects unsupported options and input shapes before dispatching", async () => {
    expect((await embed("nanogpt-payg", "text-embedding-3-small", { encoding_format: "int8" })).result.status).toBe(400);
    expect((await embed("nanogpt-payg", "text-embedding-3-small", { stream: true })).result.status).toBe(400);
    expect((await embed("nanogpt-payg", "text-embedding-3-small", { input: [] })).result.status).toBe(400);
    expect((await embed("nanogpt-payg", "text-embedding-3-small", { input: Array(2049).fill("x") })).result.status).toBe(400);
    expect(embeddingCalls).toHaveLength(0);
  });

  it("rejects any Pro embedding without contacting NanoGPT", async () => {
    const { result } = await embed("nanogpt", "text-embedding-3-small");
    expect(result.status).toBe(400);
    expect(local.network).not.toHaveBeenCalled();
    expect(embeddingCalls).toHaveLength(0);
  });

  it("rejects an unavailable model and a Subscription-only PAYG key without dispatching", async () => {
    expect((await embed("nanogpt-payg", "missing-model")).result.status).toBe(400);
    paidKey.budget_diagnostics.effective_billing_mode = "subscription_only";
    expect((await embed("nanogpt-payg", "text-embedding-3-small")).result.status).toBe(403);
    expect(embeddingCalls).toHaveLength(0);
  });
});

describe("NanoGPT decisions", () => {
  it("keeps native choice/score/noul answers, forces include_usage, and bills PAYG explicitly", async () => {
    const { result, body, usage } = await decide("nanogpt-payg", "typesafe/jev-1.13", {
      state: { ticket: "T-1" }, session_id: "sess-1", user: "u-1", include_usage: false,
      billing_mode: "subscription", provider: { only: ["x"] }, trace: { id: "t" },
    });
    expect(result.success).toBe(true);
    expect(decisionCalls).toEqual([{
      auth: "Bearer paid-key",
      body: {
        model: "typesafe/jev-1.13", state: { ticket: "T-1" }, questions: choiceScoreNoul,
        include_usage: true, session_id: "sess-1", user: "u-1", billing_mode: "paygo",
      },
    }]);
    expect(body.answers).toEqual(decisionReply.answers);
    expect(body.usage).toEqual(decisionReply.usage);
    expect(body.remainingBalance).toBeUndefined();
    expect(body.paymentSource).toBeUndefined();
    expect(usage).toMatchObject({
      input_tokens: 126, output_tokens: 8, prompt_tokens: 126, completion_tokens: 8,
      cost: 0.000005292, cost_source: "upstream",
    });
  });

  it("estimates decision cost from listed pricing when upstream omits usage.cost, marked as estimate", async () => {
    delete decisionReply.usage.cost;
    const { result, usage } = await decide("nanogpt-payg", "typesafe/jev-1.13");
    expect(result.success).toBe(true);
    expect(usage).toMatchObject({
      input_tokens: 126,
      cost: 126 * 0.02 / 1_000_000,
      cost_source: "estimate",
      estimated: true,
    });
  });

  it("uses Pro's subscription catalog and weekly quota, without a PAYG billing override", async () => {
    const { result, usage } = await decide("nanogpt", "typesafe/jev-1.13", { billing_mode: "paygo" });
    expect(result.success).toBe(true);
    expect(decisionCalls[0]).toMatchObject({
      auth: "Bearer pro-key",
      body: { model: "typesafe/jev-1.13", include_usage: true },
    });
    expect(decisionCalls[0].body.billing_mode).toBeUndefined();
    expect(usage).toMatchObject({ cost: 0.000005292, cost_source: "upstream" });

    weekly.weeklyInputTokens = { used: 60_000_000, remaining: 0, resetAt: Date.UTC(2026, 11, 21) };
    expect((await decide("nanogpt", "typesafe/jev-1.13")).result.status).toBe(429);
    expect(decisionCalls).toHaveLength(1);
  });

  it("rejects Pro models outside the subscription catalog and PAYG keys on Pro", async () => {
    expect((await decide("nanogpt", "inception/mercury-decide")).result.status).toBe(400);
    expect((await decide("nanogpt", "typesafe/jev-1.13", {}, { apiKey: "paid-key" })).result.status).toBe(403);
    expect(decisionCalls).toHaveLength(0);
  });

  it("rejects a Subscription-only key on PAYG decisions without dispatching", async () => {
    paidKey.budget_diagnostics.effective_billing_mode = "subscription_only";
    expect((await decide("nanogpt-payg", "typesafe/jev-1.13")).result.status).toBe(403);
    expect(decisionCalls).toHaveLength(0);
  });

  it("validates System One payload shapes before catalog or account checks", async () => {
    expect(validateSystemonePayload(
      { state: "x", questions: { bad: { type: "extract" } } },
      "nanogpt-payg", "typesafe/jev-1.13"
    )).toMatch(/choice, score or noul/);
    expect(validateSystemonePayload(
      { state: "x", questions: choiceScoreNoul },
      "nanogpt-payg", "typesafe/jev-1.13"
    )).toBeNull();
    const result = await handleSystemoneCore({
      body: { model: "nanogpt-payg/typesafe/jev-1.13", state: "x", questions: {} },
      modelInfo: { provider: "nanogpt-payg", model: "typesafe/jev-1.13" },
      credentials: { apiKey: "paid-key" },
    });
    expect(result.status).toBe(400);
    expect(local.network).not.toHaveBeenCalled();
  });
});
