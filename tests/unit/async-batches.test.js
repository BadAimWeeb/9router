import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getApiKeyByKey: vi.fn(),
  getProviderConnectionById: vi.fn(),
  getProviderConnections: vi.fn(),
  resolveOpenRouterBatchCatalog: vi.fn(),
  getProviderCredentials: vi.fn(),
  proxyAwareFetch: vi.fn(),
  getComboByName: vi.fn(),
  getModelAliases: vi.fn(),
  insert: vi.fn(),
  read: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("../../src/lib/db/index.js", () => ({
  getApiKeyByKey: mocks.getApiKeyByKey,
  getProviderConnectionById: mocks.getProviderConnectionById,
  getProviderConnections: mocks.getProviderConnections,
  getComboByName: mocks.getComboByName,
}));
vi.mock("../../src/lib/localDb.js", () => ({
  getModelAliases: mocks.getModelAliases,
  getComboByName: mocks.getComboByName,
  getProviderNodes: vi.fn(async () => []),
  getProviderConnections: vi.fn(async () => []),
}));
vi.mock("../../src/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: mocks.getApiKeyByKey, getApiKeyPeriodUsage: vi.fn() }));
vi.mock("../../src/lib/db/repos/combosRepo.js", () => ({ getCombos: vi.fn(async () => [{ name: "combo" }]) }));
vi.mock("../../src/lib/db/repos/keyModelGroupsRepo.js", () => ({ getKeyModelGroups: vi.fn(async () => []) }));
vi.mock("../../src/lib/db/repos/asyncResourcesRepo.js", () => ({
  insertAsyncResource: mocks.insert,
  readAsyncResource: mocks.read,
  readAsyncResources: mocks.list,
  removeAsyncResource: mocks.remove,
}));
vi.mock("../../src/sse/services/auth.js", () => ({ getProviderCredentials: mocks.getProviderCredentials }));
vi.mock("../../src/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: vi.fn(async () => ({})) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: mocks.proxyAwareFetch }));
vi.mock("../../open-sse/services/openrouterCatalog.js", () => ({ resolveOpenRouterBatchCatalog: mocks.resolveOpenRouterBatchCatalog }));

import { GET as listBatches, POST as submit } from "../../src/app/api/v1/batches/route.js";
import { GET as batchModels } from "../../src/app/api/v1/batches/models/route.js";
import { GET as getBatch, DELETE as deleteBatch } from "../../src/app/api/v1/batches/[id]/route.js";
import { POST as cancelBatch } from "../../src/app/api/v1/batches/[id]/cancel/route.js";
import { GET as results, OPTIONS as resultsOptions } from "../../src/app/api/v1/batches/[id]/results/route.js";
import { GET as listFiles, POST as upload } from "../../src/app/api/v1/files/route.js";
import { GET as getFile, DELETE as deleteFile } from "../../src/app/api/v1/files/[id]/route.js";
import { GET as content } from "../../src/app/api/v1/files/[id]/content/route.js";

const OPENAI = "https://api.openai.com/v1";
const OPENROUTER = "https://openrouter.ai/api/v1";
const ENDPOINT = "/v1/responses";
const NATIVE_MODEL = "gpt-6.3-astra";
const ROUTER_MODEL = "anthropic/claude-haiku-5.5";
const accounts = {
  "account-a": { id: "account-a", provider: "openai", authType: "apikey", isActive: true, apiKey: "openai-synthetic-a", providerSpecificData: { project: "project-a" } },
  "account-b": { id: "account-b", provider: "openai", authType: "apikey", isActive: true, apiKey: "openai-synthetic-b", providerSpecificData: {} },
  "account-c": { id: "account-c", provider: "openrouter", authType: "apikey", isActive: true, apiKey: "openrouter-synthetic-c", providerSpecificData: {} },
};

let rows;
let client;
let selectedOpenAI;
const key = (id, fields = {}) => ({ id, isActive: true, ...fields });
const restrict = (...allow) => { client = key("alice", { access: { restricted: true, allow } }); };
const context = (id) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.resetAllMocks();
  rows = [];
  client = key("alice");
  selectedOpenAI = "account-a";
  mocks.getApiKeyByKey.mockImplementation(async (token) => token === "alice" ? client : token === "bob" ? key("bob") : null);
  mocks.getComboByName.mockImplementation(async (name) => name === "combo" ? { name, models: [`openai/${NATIVE_MODEL}`] } : null);
  mocks.getModelAliases.mockResolvedValue({ astra: `openai/${NATIVE_MODEL}`, routerAlias: `openrouter/${ROUTER_MODEL}`, otherAlias: "codex/gpt-5" });
  mocks.getProviderConnectionById.mockImplementation(async (id) => accounts[id]);
  mocks.getProviderConnections.mockResolvedValue([accounts["account-c"]]);
  mocks.getProviderCredentials.mockImplementation(async (provider) => {
    const account = accounts[provider === "openai" ? selectedOpenAI : "account-c"];
    return { ...account, connectionId: account.id };
  });
  mocks.insert.mockImplementation(async (info) => {
    const existing = rows.find((row) => ["keyId", "kind", "connectionId", "credentialDigest", "upstreamId"].every((name) => row[name] === info[name]));
    if (existing) return existing;
    const prefix = info.kind === "batch" ? "batch_9r_" : "file-9r-";
    const row = { ...info, id: prefix + (rows.length + 1), createdAt: 100 + rows.length };
    rows.push(row);
    return row;
  });
  mocks.read.mockImplementation(async (keyId, kind, id) => rows.find((row) => row.keyId === keyId && row.kind === kind && row.id === id));
  mocks.list.mockImplementation(async (keyId, kind) => rows.filter((row) => row.keyId === keyId && row.kind === kind).reverse());
  mocks.remove.mockImplementation(async (keyId, kind, id) => {
    rows = rows.filter((row) => row.keyId !== keyId || row.kind !== kind || row.id !== id);
  });
});

function request(path, method = "GET", payload, token = "alice", extraHeaders = {}) {
  const body = payload === undefined || payload instanceof FormData ? payload : JSON.stringify(payload);
  return new Request(`http://localhost/v1${path}`, {
    method, body, headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(typeof body === "string" ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    },
  });
}

function row(model = NATIVE_MODEL, fields = {}) {
  return { custom_id: "row-one", method: "POST", url: ENDPOINT, body: { model, input: "synthetic prompt" }, ...fields };
}

function uploadRequest(payload, token, headers) {
  const data = new FormData();
  data.set("purpose", "batch");
  data.set("file", new Blob([typeof payload === "string" ? payload : payload.map((entry) => JSON.stringify(entry)).join("\n") + "\n"]), "requests.jsonl");
  return request("/files", "POST", data, token, headers);
}

function inline(overrides = {}) {
  return { model: ROUTER_MODEL, endpoint: ENDPOINT, requests: [{ custom_id: "row-one", body: { input: "synthetic prompt" } }], ...overrides };
}

function openaiSubmit(id, overrides = {}) {
  return { input_file_id: id, endpoint: ENDPOINT, completion_window: "24h", ...overrides };
}

async function uploadInput(payload = [row()]) {
  mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "file-input", object: "file", purpose: "batch", created_at: 20 }));
  const response = await upload(uploadRequest(payload));
  expect(response.status).toBe(200);
  return response.json();
}

async function submitInline(token = "alice", nativeId = "batch-router") {
  mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: nativeId, object: "batch", status: "validating", created_at: 20, results: null }, { status: 202 }));
  const response = await submit(request("/batches", "POST", inline(), token));
  expect(response.status).toBe(202);
  return response.json();
}

function expectCall(index, url, method, credential) {
  const [target, upstream] = mocks.proxyAwareFetch.mock.calls[index];
  expect(target).toBe(url);
  expect(upstream.method).toBe(method);
  expect(upstream.headers.get("authorization")).toBe(`Bearer ${credential}`);
  return upstream;
}

describe("Batch models", () => {
  it("lists available eligible base models only and applies key access to both providers", async () => {
    restrict(`openai/${NATIVE_MODEL}`, `openrouter/${ROUTER_MODEL}`);
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ data: [{ id: NATIVE_MODEL }, { id: "gpt-realtime" }, { id: "gpt-5.4" }] }));
    mocks.resolveOpenRouterBatchCatalog.mockResolvedValue([ROUTER_MODEL, "vendor/blocked", "vendor/no-batch-route"].map((id) => ({
      id: `${id}:batch`, endpoints: id === "vendor/no-batch-route" ? [] : ["/api/v1/batches"], architecture: { output_modalities: ["text"] },
    })));
    const response = await batchModels(request("/batches/models"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ unavailable: [], data: [
      { provider: "openai", id: NATIVE_MODEL, endpoints: [ENDPOINT, "/v1/chat/completions"] },
      { provider: "openrouter", id: ROUTER_MODEL, endpoints: [ENDPOINT, "/v1/chat/completions", "/v1/messages"] },
    ] });
  });

  it("retains a healthy catalog when the other provider cannot load", async () => {
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ data: [{ id: NATIVE_MODEL }, { id: "gpt-realtime" }] }));
    mocks.resolveOpenRouterBatchCatalog.mockRejectedValueOnce(new Error("synthetic failure"));
    const response = await batchModels(request("/batches/models"));
    expect(await response.json()).toMatchObject({ unavailable: ["openrouter"], data: [{ provider: "openai", id: NATIVE_MODEL }] });
  });
});

describe("OpenAI JSONL batches", () => {
  it("rejects a file that does not match the dashboard's selected model and endpoint before uploading", async () => {
    const form = await uploadRequest([row()]).formData();
    form.set("model", "gpt-5.4");
    form.set("endpoint", ENDPOINT);
    expect((await upload(request("/files", "POST", form))).status).toBe(400);
    expect(mocks.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("normalizes aliases and pins submit, cancel, poll, output/error files, and file deletion to the upload credentials", async () => {
    restrict(`openai/${NATIVE_MODEL}`);
    const file = await uploadInput([row("astra"), row(`openai/${NATIVE_MODEL}`, { custom_id: "row-two" })]);
    const uploadCall = expectCall(0, `${OPENAI}/files`, "POST", "openai-synthetic-a");
    expect(uploadCall.headers.get("openai-project")).toBe("project-a");
    const normalized = await uploadCall.body.get("file").text();
    expect(normalized.trim().split("\n").map((line) => JSON.parse(line).body.model)).toEqual([NATIVE_MODEL, NATIVE_MODEL]);
    expect(rows[0].metadata).toEqual({ endpoint: ENDPOINT, model: NATIVE_MODEL });

    selectedOpenAI = "account-b";
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "batch-openai", object: "batch", status: "validating", input_file_id: "file-input" }));
    const created = await submit(request("/batches", "POST", openaiSubmit(file.id, { metadata: { description: "synthetic metadata" } }), "alice", { "openai-project": "untrusted-project" }));
    expect(created.status).toBe(200);
    const batch = await created.json();
    expect(batch).toMatchObject({ input_file_id: file.id, status: "validating" });
    const submitCall = expectCall(1, `${OPENAI}/batches`, "POST", "openai-synthetic-a");
    expect(submitCall.headers.get("openai-project")).toBe("project-a");
    expect(JSON.parse(submitCall.body)).toEqual(openaiSubmit("file-input", { metadata: { description: "synthetic metadata" } }));
    expect(rows[1].metadata).toEqual({ inputFileId: file.id });

    client.limit = { type: "tokens", value: 100, reset: "never" };
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "batch-openai", status: "cancelling" }));
    expect(await (await cancelBatch(request(`/batches/${batch.id}/cancel`, "POST"), context(batch.id))).json()).toMatchObject({ id: batch.id, status: "cancelling" });
    expectCall(2, `${OPENAI}/batches/batch-openai/cancel`, "POST", "openai-synthetic-a");

    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "batch-openai", status: "cancelled", output_file_id: "file-output", error_file_id: "file-errors" }));
    const final = await (await getBatch(request(`/batches/${batch.id}`), context(batch.id))).json();
    expectCall(3, `${OPENAI}/batches/batch-openai`, "GET", "openai-synthetic-a");
    expect(final.output_file_id).not.toBe("file-output");
    expect(final.error_file_id).not.toBe("file-errors");
    expect(final.output_file_id).not.toBe(final.error_file_id);
    expect(rows.slice(-2).map((item) => item.metadata)).toEqual([{}, {}]);

    const unknown = await content(request(`/files/${final.output_file_id}/content`, "GET", undefined, "bob"), context(final.output_file_id));
    expect(unknown.status).toBe(404);
    const untracked = await getFile(request("/files/file-output"), context("file-output"));
    expect(untracked.status).toBe(404);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(4);

    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "file-errors", object: "file", purpose: "batch_output" }));
    expect(await (await getFile(request(`/files/${final.error_file_id}`), context(final.error_file_id))).json()).toMatchObject({ id: final.error_file_id, purpose: "batch_output" });
    expectCall(4, `${OPENAI}/files/file-errors`, "GET", "openai-synthetic-a");
    mocks.proxyAwareFetch.mockResolvedValueOnce(new Response('{"custom_id":"row-one"}\n'));
    const downloaded = await content(request(`/files/${final.output_file_id}/content`), context(final.output_file_id));
    expect(downloaded.headers.get("content-disposition")).toBe("attachment");
    expect(downloaded.headers.get("access-control-expose-headers")).toContain("Content-Disposition");
    expect(await downloaded.text()).toBe('{"custom_id":"row-one"}\n');
    expectCall(5, `${OPENAI}/files/file-output/content`, "GET", "openai-synthetic-a");
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "file-output", object: "file", deleted: true }));
    expect(await (await deleteFile(request(`/files/${final.output_file_id}`, "DELETE"), context(final.output_file_id))).json()).toMatchObject({ id: final.output_file_id, deleted: true });
    expectCall(6, `${OPENAI}/files/file-output`, "DELETE", "openai-synthetic-a");
    expect((await content(request(`/files/${final.output_file_id}/content`), context(final.output_file_id))).status).toBe(404);
    expect((await deleteBatch(request(`/batches/${batch.id}`, "DELETE"), context(batch.id))).status).toBe(405);
    expect((await results(request(`/batches/${batch.id}/results`), context(batch.id))).status).toBe(405);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(7);
  });

  it("rechecks the uploaded target instead of re-resolving a changed alias at submit", async () => {
    restrict("astra");
    const file = await uploadInput([row("astra")]);
    mocks.getModelAliases.mockResolvedValue({ astra: "openai/gpt-4o" });
    expect((await submit(request("/batches", "POST", openaiSubmit(file.id)))).status).toBe(403);
    restrict(`openai/${NATIVE_MODEL}`);
    expect((await submit(request("/batches", "POST", openaiSubmit("file-untracked")))).status).toBe(404);
    expect((await submit(request("/batches", "POST", openaiSubmit(file.id), "bob"))).status).toBe(404);
    expect((await submit(request("/batches", "POST", openaiSubmit(file.id, { endpoint: "/v1/embeddings" })))).status).toBe(400);
    mocks.getProviderConnectionById.mockResolvedValueOnce({ ...accounts["account-a"], apiKey: "rotated-synthetic-key" });
    expect((await submit(request("/batches", "POST", openaiSubmit(file.id)))).status).toBe(409);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a malformed JSONL line", '{"custom_id":'],
    ["mixed models", [row(), row("gpt-4o", { custom_id: "row-two" })]],
    ["a model for another provider", [row("otherAlias")]],
    ["a combo", [row("combo")]],
    ["an arbitrary URL", [row(NATIVE_MODEL, { url: "https://example.com/v1/responses" })]],
    ["duplicate custom IDs", [row(), row()]],
    ["a shared account's raw file ID", [row(NATIVE_MODEL, { body: { model: NATIVE_MODEL, input: [{ type: "input_file", file_id: "file-other-user" }] } })]],
    ["an externally fetched image", [row(NATIVE_MODEL, { body: { model: NATIVE_MODEL, input: [{ type: "input_image", image_url: "https://example.com/image.jpg" }] } })]],
  ])("rejects %s without uploading", async (_label, input) => {
    expect((await upload(uploadRequest(input))).status).toBe(400);
    expect(mocks.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("requires a valid key, enforces the request size limit and denies restricted models before contacting OpenAI", async () => {
    expect((await upload(uploadRequest([row()], null))).status).toBe(401);
    expect((await upload(uploadRequest([row()], "alice", { "content-length": String(128 * 1024 * 1024) }))).status).toBe(413);
    restrict("openai/gpt-4o");
    expect((await upload(uploadRequest([row("astra")]))).status).toBe(403);
    expect(mocks.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("bounds a lengthless multipart stream before the parser consumes excess bytes", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent++ === 0) {
          controller.enqueue(new TextEncoder().encode('--batch-boundary\r\nContent-Disposition: form-data; name="file"; filename="requests.jsonl"\r\n\r\n'));
        } else if (sent < 100) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const streamed = new Request("http://localhost/v1/files", {
      method: "POST", body, duplex: "half",
      headers: { authorization: "Bearer alice", "content-type": "multipart/form-data; boundary=batch-boundary" },
    });
    expect((await upload(streamed)).status).toBe(413);
    expect(sent).toBeLessThan(100);
    expect(mocks.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("allows plain image generation prompt text and scopes the file list to the local owner", async () => {
    const input = await uploadInput([row("gpt-image-1", { url: "/v1/images/generations", body: { model: "gpt-image-1", prompt: "synthetic prompt" } })]);
    const listed = await listFiles(request("/files?purpose=batch", "GET", undefined, "bob"));
    expect(await listed.json()).toEqual({ object: "list", data: [], first_id: null, last_id: null, has_more: false });
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "file-input", object: "file", purpose: "batch" }));
    const ownList = await listFiles(request("/files?purpose=batch&order=asc"));
    expect(await ownList.json()).toMatchObject({ data: [{ id: input.id, purpose: "batch" }], last_id: input.id });
    expectCall(1, `${OPENAI}/files/file-input`, "GET", "openai-synthetic-a");
  });
});

describe("OpenRouter inline batches", () => {
  it("uses native request ordering and shapes, retains inline and paginated results, and forwards native cancellation/deletion", async () => {
    restrict(`openrouter/${ROUTER_MODEL}`);
    const provider = { only: ["anthropic"], allow_fallbacks: false };
    const body = inline({
      model: "routerAlias",
      provider,
      requests: [
        { custom_id: "row-one", body: { model: `openrouter/${ROUTER_MODEL}`, input: "synthetic prompt" } },
        { custom_id: "row-two", body: { input: [{ type: "input_image", image_url: "https://example.com/image.jpg" }] } },
      ],
      completion_window: "24h",
    });
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "batch-router", object: "batch", status: "validating", results: null }, { status: 202 }));
    const created = await submit(request("/batches", "POST", body));
    expect(created.status).toBe(202);
    const { id } = await created.json();
    expect(id).not.toBe("batch-router");
    const sent = JSON.parse(expectCall(0, `${OPENROUTER}/batches`, "POST", "openrouter-synthetic-c").body);
    expect(Object.keys(sent).at(-1)).toBe("requests");
    expect(sent).toEqual({ ...body, model: ROUTER_MODEL, requests: [{ ...body.requests[0], body: { ...body.requests[0].body, model: ROUTER_MODEL } }, body.requests[1]] });
    expect(rows[0].metadata).toEqual({});

    const item = { custom_id: "row-one", response: { body: { output_text: "synthetic answer" } } };
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "batch-router", status: "completed", results: [item] }));
    expect(await (await getBatch(request(`/batches/${id}`), context(id))).json()).toMatchObject({ id, results: [item] });
    expectCall(1, `${OPENROUTER}/batches/batch-router`, "GET", "openrouter-synthetic-c");

    const page = { object: "list", data: [item], next_cursor: "next+token", has_more: true };
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json(page));
    expect(await (await results(request(`/batches/${id}/results?limit=1&cursor=previous%2Btoken&api_key=ignored`), context(id))).json()).toEqual(page);
    expectCall(2, `${OPENROUTER}/batches/batch-router/results?limit=1&cursor=previous%2Btoken`, "GET", "openrouter-synthetic-c");
    expect((await results(request(`/batches/${id}/results?limit=1001`), context(id))).status).toBe(400);
    expect((await results(request(`/batches/${id}/results`, "GET", undefined, "bob"), context(id))).status).toBe(404);

    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "batch-router", status: "in_progress" }));
    expect(await (await cancelBatch(request(`/batches/${id}/cancel`, "POST"), context(id))).json()).toMatchObject({ id, status: "in_progress" });
    expectCall(3, `${OPENROUTER}/batches/batch-router/cancel`, "POST", "openrouter-synthetic-c");
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ id: "batch-router", object: "batch", deletion: { openrouter: "deleted" } }));
    expect(await (await deleteBatch(request(`/batches/${id}`, "DELETE"), context(id))).json()).toMatchObject({ id, deletion: { openrouter: "deleted" } });
    expectCall(4, `${OPENROUTER}/batches/batch-router`, "DELETE", "openrouter-synthetic-c");
    expect((await getBatch(request(`/batches/${id}`), context(id))).status).toBe(404);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    { callback_url: "https://example.com/webhook" },
    { input: { uri: "gs://someone-elses-bucket/secret" } },
    { endpoint: "https://example.com/v1/responses" },
    { model: "constructor/example-model" },
    { model: "openrouter/auto" },
    { endpoint: "/v1/audio/transcriptions", model: "mistralai/voxtral-mini-2602", requests: [{ custom_id: "a", body: { input_audio: { url: "http://169.254.169.254/synthetic" } } }] },
    { model: `${ROUTER_MODEL}:batch` },
    { requests: [{ custom_id: "a", body: { model: "openai/gpt-4o", input: "no" } }] },
    { requests: [{ custom_id: "a", url: "/v1/chat/completions", body: { input: "no" } }] },
    { requests: [{ custom_id: "a", body: { models: ["openai/gpt-4o"], input: "no" } }] },
    { requests: [{ custom_id: "a", body: { input: [{ type: "input_image", image_url: "https://127.0.0.1/image.jpg" }] } }] },
  ])("rejects incompatible or untrusted input: %o", async (overrides) => {
    expect((await submit(request("/batches", "POST", inline(overrides)))).status).toBe(400);
    expect(mocks.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("rejects expired, capped, or model-restricted keys before sending a batch", async () => {
    client.expiresAt = "2000-01-01T00:00:00.000Z";
    expect((await submit(request("/batches", "POST", inline()))).status).toBe(401);
    client = key("alice", { limit: { type: "usd", value: 1, reset: "never" } });
    expect((await submit(request("/batches", "POST", inline()))).status).toBe(403);
    restrict("openrouter/openai/gpt-4o");
    expect((await submit(request("/batches", "POST", inline()))).status).toBe(403);
    expect(mocks.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("lists owner-only metadata with a local cursor and filters without using the upstream workspace list", async () => {
    const earlier = await submitInline("alice", "batch-earlier");
    const newer = await submitInline("alice", "batch-newer");
    const unrelated = await submitInline("bob", "batch-other-owner");
    mocks.proxyAwareFetch.mockImplementation(async (url) => {
      const id = url.split("/").at(-1);
      if (!["batch-earlier", "batch-newer"].includes(id)) throw new Error("Unexpected list target");
      return Response.json({ id, object: "batch", status: "completed", created_at: 20, results: [{ custom_id: "row-one" }] });
    });
    const first = await listBatches(request("/batches?provider=openrouter&status=completed&limit=1"));
    expect(await first.json()).toMatchObject({ data: [{ id: newer.id, results: null }], last_id: newer.id, has_more: true });
    const second = await listBatches(request(`/batches?provider=openrouter&status=completed&limit=1&after=${newer.id}`));
    expect(await second.json()).toMatchObject({ data: [{ id: earlier.id, results: null }], last_id: earlier.id, has_more: false });
    expect((await listBatches(request(`/batches?after=${unrelated.id}`))).status).toBe(400);
    expect(mocks.proxyAwareFetch.mock.calls.slice(3).map(([url]) => url)).toEqual([
      `${OPENROUTER}/batches/batch-newer`, `${OPENROUTER}/batches/batch-earlier`, `${OPENROUTER}/batches/batch-earlier`,
    ]);
  });

  it("omits jobs with revoked credentials from lists instead of accessing them through another connection", async () => {
    const batch = await submitInline();
    mocks.getProviderConnectionById.mockResolvedValue({ ...accounts["account-c"], apiKey: "rotated-synthetic-key" });
    const listed = await listBatches(request("/batches"));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ data: [], has_more: false });
    expect((await getBatch(request(`/batches/${batch.id}`), context(batch.id))).status).toBe(409);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("does not replay an ambiguous billable upstream failure or expose its body", async () => {
    mocks.proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: { message: "synthetic secret from upstream" } }, { status: 502 }));
    const response = await submit(request("/batches", "POST", inline()));
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("synthetic secret");
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([]);
  });

  it("exposes browser preflight for results without touching upstream", () => {
    const preflight = resultsOptions();
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("GET");
    expect(mocks.proxyAwareFetch).not.toHaveBeenCalled();
  });
});
