import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  fetch: vi.fn(), catalog: vi.fn(), connection: vi.fn(), connections: vi.fn(), select: vi.fn(),
  key: vi.fn(), save: vi.fn(), load: vi.fn(), list: vi.fn(), remove: vi.fn(), proxy: vi.fn(),
  nanoModels: vi.fn(), nanoMedia: vi.fn(), validate: vi.fn(), saveUsage: vi.fn(),
}));
vi.mock("../../src/lib/db/index.js", () => ({ getApiKeyByKey: fx.key, getProviderConnectionById: fx.connection, getProviderConnections: fx.connections }));
vi.mock("../../src/lib/localDb.js", () => ({ getModelAliases: async () => ({}), getComboByName: async () => null, getProviderNodes: async () => [], getProviderConnections: async () => [] }));
vi.mock("../../src/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: fx.key, getApiKeyPeriodUsage: vi.fn() }));
vi.mock("../../src/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("../../src/lib/db/repos/keyModelGroupsRepo.js", () => ({ getKeyModelGroups: async () => [] }));
vi.mock("../../src/lib/db/repos/asyncResourcesRepo.js", () => ({ insertAsyncResource: fx.save, readAsyncResource: fx.load, readAsyncResources: fx.list, removeAsyncResource: fx.remove }));
vi.mock("../../src/lib/db/repos/usageRepo.js", () => ({ saveRequestUsage: fx.saveUsage }));
vi.mock("../../src/sse/services/auth.js", () => ({ getProviderCredentials: fx.select }));
vi.mock("../../src/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: fx.proxy }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fx.fetch }));
vi.mock("../../open-sse/services/openrouterCatalog.js", () => ({ resolveOpenRouterBatchCatalog: fx.catalog }));
vi.mock("../../open-sse/services/nanogptModels.js", () => ({ resolveNanoGptModels: fx.nanoModels, resolveNanoGptMediaModels: fx.nanoMedia }));
vi.mock("../../open-sse/services/usage/nanogpt.js", () => ({ validateNanoGptKey: fx.validate }));

import { GET as list, POST as submit } from "../../src/app/api/v1/batches/route.js";
import { GET as models } from "../../src/app/api/v1/batches/models/route.js";
import { GET as retrieve, DELETE as remove } from "../../src/app/api/v1/batches/[id]/route.js";
import { POST as cancel } from "../../src/app/api/v1/batches/[id]/cancel/route.js";
import { GET as results } from "../../src/app/api/v1/batches/[id]/results/route.js";
import { loadBatchModelCatalog } from "../../src/sse/handlers/asyncBatches.js";
import { debitBatchPage } from "../../src/sse/services/asyncUsage.js";

const ROOT = "https://api.nano-gpt.com/api/v1";
const CHAT = "/v1/chat/completions";
const RESPONSES = "/v1/responses";
const EMBEDDINGS = "/v1/embeddings";

const accounts = {
  "nanogpt-payg": { id: "ng", provider: "nanogpt-payg", authType: "apikey", isActive: true, apiKey: "synthetic-ng", providerSpecificData: { note: "test" } },
};
const row = (custom_id, body) => ({ custom_id, body });
const job = (model, requests) => ({ model, requests });
const ctx = (id) => ({ params: Promise.resolve({ id }) });
const native = (id, extra) => Response.json({ id, status: "validating", ...extra });
const request = (path = "/batches", { method = "GET", body, token = "alice", headers = {} } = {}) => new Request(`http://localhost/v1${path}`, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: {
    ...(token && { authorization: `Bearer ${token}` }),
    ...(body !== undefined && { "content-type": "application/json" }),
    ...headers,
  },
});
const post = (input, headers) => submit(request("/batches", { method: "POST", body: input, headers }));
let owner;
let saved;

beforeEach(() => {
  vi.resetAllMocks();
  owner = { id: "alice", isActive: true };
  saved = [];
  fx.key.mockImplementation(async (token) => token === "alice" ? owner : token === "bob" ? { id: "bob", isActive: true } : null);
  fx.connection.mockImplementation(async (id) => Object.values(accounts).find((account) => account.id === id));
  fx.connections.mockImplementation(async ({ provider }) => accounts[provider] ? [accounts[provider]] : []);
  fx.select.mockImplementation(async (provider) => ({ ...accounts[provider], connectionId: accounts[provider].id }));
  fx.proxy.mockResolvedValue({ syntheticProxy: true });
  fx.validate.mockResolvedValue(undefined);
  fx.saveUsage.mockResolvedValue(undefined);
  fx.nanoModels.mockResolvedValue({ models: [
    { id: "openai/gpt-4.1", name: "GPT-4.1", batchEndpoints: [CHAT, RESPONSES] },
    { id: "openai/responses-only", name: "Responses Only", batchEndpoints: [RESPONSES] },
    { id: "chat/only", name: "Chat Only", batchEndpoints: [CHAT] },
    { id: "private/no-batch", name: "No Batch" },
  ] });
  fx.nanoMedia.mockResolvedValue({ models: [
    { id: "text-embedding-3-small", name: "Text Embedding 3 Small", kind: "embedding", batchEndpoints: [EMBEDDINGS], listedPricing: { per_million_tokens: 0.02, currency: "USD" } },
    { id: "text-embedding-3-large", name: "Text Embedding 3 Large", kind: "embedding", batchEndpoints: [EMBEDDINGS], listedPricing: { per_million_tokens: 0.13, currency: "USD" } },
    { id: "text-embedding-ada-002", name: "Text Embedding Ada 002", kind: "embedding", batchEndpoints: [EMBEDDINGS], listedPricing: { per_million_tokens: 0.1, currency: "USD" } },
    { id: "BAAI/bge-m3", name: "BGE M3", kind: "embedding", listedPricing: { per_million_tokens: 0.01, currency: "USD" } },
  ] });
  fx.save.mockImplementation(async (resource) => {
    const entry = { ...resource, id: `batch_9r_${saved.length + 1}`, createdAt: 10 + saved.length };
    saved.push(entry);
    return entry;
  });
  fx.load.mockImplementation(async (ownerId, kind, id) => saved.find((item) => item.keyId === ownerId && item.kind === kind && item.id === id));
  fx.list.mockImplementation(async (ownerId, kind) => saved.filter((item) => item.keyId === ownerId && item.kind === kind).reverse());
  fx.remove.mockImplementation(async (ownerId, kind, id) => { saved = saved.filter((item) => item.keyId !== ownerId || item.kind !== kind || item.id !== id); });
});

afterEach(() => {
  vi.clearAllMocks();
});

async function create(model = "nanogpt-payg/openai/gpt-4.1", requests = [row("a", { input: "synthetic", max_output_tokens: 64 })]) {
  fx.fetch.mockResolvedValueOnce(Response.json({ id: "file_ng", object: "file" })).mockResolvedValueOnce(native("batch_ng"));
  const response = await post(job(model, requests));
  expect(response.status).toBe(202);
  return response.json();
}

describe("NanoGPT PAYG hosted batches", () => {
  it("uploads Responses JSONL to /files then creates a 24h batch without billing overrides", async () => {
    fx.fetch
      .mockResolvedValueOnce(Response.json({ id: "file_resp", object: "file" }))
      .mockResolvedValueOnce(native("batch_resp"));
    const response = await post(
      job("nanogpt-payg/openai/gpt-4.1", [row("response-1", { input: "synthetic", max_output_tokens: 64 })]),
      { "x-billing-mode": "paygo", "x-provider": "openrouter", "x-api-key": "client-override" },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ id: "batch_9r_1", object: "batch", model: "nanogpt-payg/openai/gpt-4.1", status: "validating", created_at: 10, request_counts: null });
    expect(fx.validate).toHaveBeenCalledWith("nanogpt-payg", "synthetic-ng", { syntheticProxy: true }, expect.objectContaining({ model: "openai/gpt-4.1" }));
    expect(fx.validate.mock.invocationCallOrder[0]).toBeLessThan(fx.fetch.mock.invocationCallOrder[0]);
    expect(fx.fetch.mock.calls.map(([url]) => url)).toEqual([`${ROOT}/files`, `${ROOT}/batches`]);
    const upload = fx.fetch.mock.calls[0][1].body;
    expect(upload.get("purpose")).toBe("batch");
    expect(upload.has("expires_after[anchor]")).toBe(false);
    expect(JSON.parse(await upload.get("file").text())).toEqual({
      custom_id: "response-1", method: "POST", url: RESPONSES,
      body: { input: "synthetic", max_output_tokens: 64, store: false, model: "openai/gpt-4.1" },
    });
    expect(JSON.parse(fx.fetch.mock.calls[1][1].body)).toEqual({
      input_file_id: "file_resp", endpoint: RESPONSES, completion_window: "24h",
    });
    for (const [, init] of fx.fetch.mock.calls) {
      expect(init.headers.get("authorization")).toBe("Bearer synthetic-ng");
      expect(init.headers.get("x-billing-mode")).toBeNull();
      expect(init.headers.get("x-provider")).toBeNull();
      expect(init.headers.get("x-api-key")).toBeNull();
    }
    expect(fx.fetch.mock.calls.some(([, init]) => String(init.body).includes("billing_mode"))).toBe(false);
  });

  it("uploads chat rows with a required positive output cap and strips a false stream flag", async () => {
    fx.fetch
      .mockResolvedValueOnce(Response.json({ id: "file_chat", object: "file" }))
      .mockResolvedValueOnce(native("batch_chat"));
    const response = await post(job("nanogpt-payg/chat/only", [
      row("chat-1", { messages: [{ role: "user", content: "Hello" }], max_tokens: 32, stream: false }),
    ]));
    expect(response.status).toBe(202);
    const upload = fx.fetch.mock.calls[0][1].body;
    expect(JSON.parse(await upload.get("file").text())).toEqual({
      custom_id: "chat-1", method: "POST", url: CHAT,
      body: { messages: [{ role: "user", content: "Hello" }], max_tokens: 32, model: "chat/only" },
    });
    expect(JSON.parse(fx.fetch.mock.calls[1][1].body)).toEqual({
      input_file_id: "file_chat", endpoint: CHAT, completion_window: "24h",
    });
  });

  it("uploads embeddings with the supported endpoint and records the 50% listed batch rate", async () => {
    fx.fetch
      .mockResolvedValueOnce(Response.json({ id: "file_embed", object: "file" }))
      .mockResolvedValueOnce(native("batch_embed"));
    const response = await post(job("nanogpt-payg/text-embedding-3-small", [
      row("doc-1", { input: ["First passage.", "Second passage."], dimensions: 512, encoding_format: "base64" }),
    ]));
    expect(response.status).toBe(202);
    const upload = fx.fetch.mock.calls[0][1].body;
    expect(JSON.parse(await upload.get("file").text())).toEqual({
      custom_id: "doc-1", method: "POST", url: EMBEDDINGS,
      body: { input: ["First passage.", "Second passage."], dimensions: 512, encoding_format: "base64", model: "text-embedding-3-small" },
    });
    expect(JSON.parse(fx.fetch.mock.calls[1][1].body)).toEqual({
      input_file_id: "file_embed", endpoint: EMBEDDINGS, completion_window: "24h",
    });
    expect(saved[0].metadata).toEqual({ model: "nanogpt-payg/text-embedding-3-small", endpoint: EMBEDDINGS, embeddingRate: 0.01 });
  });

  it.each([
    ["missing chat cap", job("nanogpt-payg/chat/only", [row("a", { messages: [{ role: "user", content: "x" }] })])],
    ["zero chat cap", job("nanogpt-payg/chat/only", [row("a", { messages: [{ role: "user", content: "x" }], max_tokens: 0 })])],
    ["chat model with Responses-shaped row", job("nanogpt-payg/chat/only", [row("a", { input: "x" })])],
    ["responses model with Chat-shaped row", job("nanogpt-payg/openai/responses-only", [row("a", { messages: [{ role: "user", content: "x" }], max_tokens: 4 })])],
    ["responses cap below 16", job("nanogpt-payg/openai/gpt-4.1", [row("a", { input: "x", max_output_tokens: 15 })])],
    ["responses empty input", job("nanogpt-payg/openai/gpt-4.1", [row("a", { input: "", max_output_tokens: 16 })])],
    ["stream true", job("nanogpt-payg/openai/gpt-4.1", [row("a", { input: "x", max_output_tokens: 16, stream: true })])],
    ["provider selection", job("nanogpt-payg/openai/gpt-4.1", [row("a", { input: "x", max_output_tokens: 16, provider: "openrouter" })])],
    ["nested provider selection", job("nanogpt-payg/openai/gpt-4.1", [row("a", { input: [{ role: "user", content: "x", provider: "openrouter" }], max_output_tokens: 16 })])],
    ["billing override", job("nanogpt-payg/openai/gpt-4.1", [row("a", { input: "x", max_output_tokens: 16, billing_mode: "paygo" })])],
    ["embedding extra field", job("nanogpt-payg/text-embedding-3-small", [row("a", { input: "x", max_tokens: 5 })])],
    ["embedding token array", job("nanogpt-payg/text-embedding-3-small", [row("a", { input: [1, 2, 3] })])],
    ["embedding dimensions on ada", job("nanogpt-payg/text-embedding-ada-002", [row("a", { input: "x", dimensions: 256 })])],
    ["embedding batch-disabled model", job("nanogpt-payg/BAAI/bge-m3", [row("a", { input: "x" })])],
    ["chat model without batch domain", job("nanogpt-payg/private/no-batch", [row("a", { messages: [{ role: "user", content: "x" }], max_tokens: 4 })])],
    ["Pro provider is not offered", job("nanogpt/openai/gpt-4.1", [row("a", { input: "x", max_output_tokens: 16 })])],
  ])("rejects invalid rows before upload: %s", async (_, input) => {
    const response = await post(input);
    expect(response.status).toBe(400);
    expect(fx.fetch).not.toHaveBeenCalled();
    expect(fx.validate).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it("guards PAYG submissions before any file upload", async () => {
    fx.validate.mockRejectedValueOnce(Object.assign(new Error("Subscription only keys cannot spend a balance."), { status: 403 }));
    const response = await post(job("nanogpt-payg/openai/gpt-4.1", [row("a", { input: "x", max_output_tokens: 16 })]));
    expect(response.status).toBe(403);
    expect(fx.fetch).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
    expect(fx.validate).toHaveBeenCalledTimes(1);
  });

  it("polls, cancels, reads output and error files, and deletes through owner-scoped abstractions", async () => {
    const { id } = await create();
    fx.fetch.mockClear();
    expect((await retrieve(request(`/batches/${id}`, { token: "bob" }), ctx(id))).status).toBe(404);
    expect((await results(request(`/batches/${id}/results`, { token: "bob" }), ctx(id))).status).toBe(404);
    expect(fx.fetch).not.toHaveBeenCalled();

    fx.fetch.mockResolvedValueOnce(native("batch_ng", { status: "cancelling" }));
    expect(await (await cancel(request(`/batches/${id}/cancel`, { method: "POST" }), ctx(id))).json()).toMatchObject({ id, status: "cancelling" });
    expect(fx.fetch.mock.calls[0][0]).toBe(`${ROOT}/batches/batch_ng/cancel`);
    expect(fx.fetch.mock.calls[0][1].method).toBe("POST");
    expect(fx.fetch.mock.calls[0][1].headers.get("authorization")).toBe("Bearer synthetic-ng");

    fx.fetch.mockClear();
    fx.fetch
      .mockResolvedValueOnce(native("batch_ng", { status: "completed", output_file_id: "file_out", error_file_id: "file_err" }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: "batch_req_1", custom_id: "ok", response: { status_code: 200, request_id: "native-1", body: { output: "done" } }, error: null,
      }) + "\n"))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: "batch_req_2", custom_id: "bad", response: null, error: { code: "row_failed", message: "failed" },
      }) + "\n"));
    const page = await results(request(`/batches/${id}/results`), ctx(id));
    expect(page.status).toBe(200);
    expect(await page.json()).toEqual({
      object: "list",
      data: [
        { custom_id: "ok", response: { status_code: 200, body: { output: "done" } }, error: null },
        { custom_id: "bad", response: null, error: { code: "row_failed", message: "failed" } },
      ],
      next_cursor: null,
      has_more: false,
    });
    expect(fx.fetch.mock.calls.map(([url]) => url)).toEqual([
      `${ROOT}/batches/batch_ng`, `${ROOT}/files/file_out/content`, `${ROOT}/files/file_err/content`,
    ]);
    expect(fx.saveUsage).not.toHaveBeenCalled();

    fx.fetch.mockResolvedValueOnce(Response.json({
      id: "batch_ng", object: "batch.deleted", deleted: true, upstream_deletion: { status: "deleted" },
    }));
    const removed = await remove(request(`/batches/${id}`, { method: "DELETE" }), ctx(id));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ id, object: "batch.deleted", deleted: true });
    expect(fx.fetch.mock.calls.at(-1)[0]).toBe(`${ROOT}/batches/batch_ng`);
    expect(fx.fetch.mock.calls.at(-1)[1].method).toBe("DELETE");
  });

  it("exposes only PAYG batch models and never Pro", async () => {
    const catalog = await loadBatchModelCatalog(null, "nanogpt-payg");
    expect(catalog).toEqual([
      { id: "nanogpt-payg/openai/gpt-4.1", name: "GPT-4.1", provider: "nanogpt-payg", supportsTextInput: true, supportsChatInput: true, supportsEmbeddingInput: false },
      { id: "nanogpt-payg/openai/responses-only", name: "Responses Only", provider: "nanogpt-payg", supportsTextInput: true, supportsChatInput: false, supportsEmbeddingInput: false },
      { id: "nanogpt-payg/chat/only", name: "Chat Only", provider: "nanogpt-payg", supportsTextInput: false, supportsChatInput: true, supportsEmbeddingInput: false },
      { id: "nanogpt-payg/text-embedding-3-small", name: "Text Embedding 3 Small", provider: "nanogpt-payg", supportsTextInput: false, supportsChatInput: false, supportsEmbeddingInput: true },
      { id: "nanogpt-payg/text-embedding-3-large", name: "Text Embedding 3 Large", provider: "nanogpt-payg", supportsTextInput: false, supportsChatInput: false, supportsEmbeddingInput: true },
      { id: "nanogpt-payg/text-embedding-ada-002", name: "Text Embedding Ada 002", provider: "nanogpt-payg", supportsTextInput: false, supportsChatInput: false, supportsEmbeddingInput: true },
    ]);
    expect(await loadBatchModelCatalog(null, "nanogpt")).toBeNull();
    const response = await models(request("/batches/models"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.every((entry) => entry.provider === "nanogpt-payg" && entry.id.startsWith("nanogpt-payg/"))).toBe(true);
    expect(body.data.some((entry) => entry.id.startsWith("nanogpt/"))).toBe(false);
    expect(body.unavailable).toEqual(["openai", "openrouter", "sail", "inference-net"]);
  });
});

describe("NanoGPT PAYG batch billing provenance", () => {
  const key = { key: "synthetic-local-key", id: "alice" };

  it("prefers raw per-row costs and never applies a generic discount to chat or Responses", async () => {
    const chatRow = { id: "batch_cost", provider: "nanogpt-payg", connectionId: "ng", metadata: { model: "nanogpt-payg/openai/gpt-4.1", endpoint: CHAT } };
    await debitBatchPage(key, chatRow, [
      { custom_id: "usage-cost", response: { status_code: 200, body: { output: "ok", usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, cost: 0.42 } } }, error: null },
      { custom_id: "body-cost", response: { status_code: 200, body: { output: "ok", cost: 0.37, usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } }, error: null },
      { custom_id: "estimated-cross-check", response: { status_code: 200, body: { output: "ok", usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } }, error: null },
      { custom_id: "failed", response: null, error: { message: "failed" } },
    ]);
    const entries = fx.saveUsage.mock.calls.map(([entry]) => entry);
    expect(entries).toHaveLength(3);
    expect(entries[0].tokens).toMatchObject({ cost: 0.42, cost_source: "upstream" });
    expect(entries[1].tokens).toMatchObject({ cost: 0.37, cost_source: "upstream" });
    expect(entries[2].tokens.cost).toBeUndefined();
    expect(entries[2].tokens.cost_source).toBeUndefined();
  });

  it("applies the documented 50% embedding discount as an estimate only without raw cost", async () => {
    const embedRow = {
      id: "batch_embed", provider: "nanogpt-payg", connectionId: "ng",
      metadata: { model: "nanogpt-payg/text-embedding-3-small", endpoint: EMBEDDINGS },
    };
    await debitBatchPage(key, embedRow, [
      { custom_id: "estimated", response: { status_code: 200, body: { object: "list", data: [{ index: 0, embedding: [0.1] }], usage: { prompt_tokens: 1_000_000, total_tokens: 1_000_000 } } }, error: null },
      { custom_id: "raw", response: { status_code: 200, body: { object: "list", data: [{ index: 0, embedding: [0.1] }], usage: { prompt_tokens: 1_000_000, total_tokens: 1_000_000, cost: 0.5 } } }, error: null },
      { custom_id: "failed", response: null, error: { message: "failed" } },
    ]);
    const entries = fx.saveUsage.mock.calls.map(([entry]) => entry);
    expect(entries).toHaveLength(2);
    expect(entries[0].tokens.cost).toBeCloseTo(0.01, 12);
    expect(entries[0].tokens.cost_source).toBe("estimate");
    expect(entries[1].tokens).toMatchObject({ cost: 0.5, cost_source: "upstream" });

    fx.saveUsage.mockClear();
    const largeRow = {
      id: "batch_large", provider: "nanogpt-payg", connectionId: "ng",
      metadata: { model: "nanogpt-payg/openai/text-embedding-3-large", endpoint: EMBEDDINGS, embeddingRate: 0.065 },
    };
    await debitBatchPage(key, largeRow, [
      { custom_id: "large", response: { status_code: 200, body: { object: "list", data: [], usage: { prompt_tokens: 1_000_000, total_tokens: 1_000_000 } } }, error: null },
    ]);
    expect(fx.saveUsage.mock.calls[0][0].tokens.cost).toBeCloseTo(0.065, 12);
    expect(fx.saveUsage.mock.calls[0][0].tokens.cost_source).toBe("estimate");
  });
});
