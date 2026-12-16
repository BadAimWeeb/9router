import { beforeEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  fetch: vi.fn(), getCredentials: vi.fn(), regularChat: vi.fn(), insert: vi.fn(),
  rows: new Map(), keys: new Map(), connections: new Map(), nodes: [],
}));

vi.mock("@/lib/db/index.js", () => ({
  getApiKeyByKey: async (key) => fx.keys.get(key),
  getProviderConnectionById: async (id) => fx.connections.get(id),
}));
vi.mock("@/lib/db/repos/asyncResourcesRepo.js", () => ({
  insertAsyncResource: fx.insert,
  readAsyncResource: async (key, kind, id) => {
    const row = fx.rows.get(id);
    return row?.keyId === key && row.kind === kind ? row : null;
  },
  readAsyncResources: async (key, kind) => [...fx.rows.values()].filter((row) => row.keyId === key && row.kind === kind),
  removeAsyncResource: async (key, kind, id) => {
    const row = fx.rows.get(id);
    if (row?.keyId === key && row.kind === kind) fx.rows.delete(id);
  },
}));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async (key) => fx.keys.get(key), getApiKeyPeriodUsage: vi.fn() }));
vi.mock("@/lib/localDb", () => ({
  getModelAliases: async () => ({}),
  getComboByName: async () => null,
  getProviderNodes: async ({ type } = {}) => fx.nodes.filter((node) => !type || node.type === type),
  getProviderConnections: async () => [],
}));
vi.mock("@/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: async () => null }));
vi.mock("@/sse/services/auth.js", () => ({ getProviderCredentials: fx.getCredentials }));
vi.mock("@/sse/handlers/chat.js", () => ({ handleChat: fx.regularChat }));
vi.mock("open-sse/translator/index.js", () => ({ initTranslators: async () => {} }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fx.fetch }));

const { POST: create } = await import("../../src/app/api/v1/responses/route.js");
const { GET: retrieve, DELETE: remove } = await import("../../src/app/api/v1/responses/[id]/route.js");
const { POST: cancel } = await import("../../src/app/api/v1/responses/[id]/cancel/route.js");

const ROOT = "https://api.openai.com/v1/responses";
const LOCAL_ROOT = "http://localhost/v1/responses";
const NATIVE_ID = "resp_upstream_demo";
const PREVIOUS_ID = "resp_9r_previous";
const MODEL = "gpt-4o";
const ASTRA = "gpt-6.3-astra";
const CONNECTION = { id: "account-a", isActive: true, provider: "openai", authType: "apikey", apiKey: "test-upstream-a" };

const post = (body, key = "owner") => new Request(LOCAL_ROOT, {
  method: "POST", headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
  body: JSON.stringify(body),
});
const resource = (id, { method = "GET", key = "owner", query = "" } = {}) => new Request(
  `${LOCAL_ROOT}/${id}${method === "POST" ? "/cancel" : ""}${query}`,
  { method, headers: key ? { Authorization: `Bearer ${key}` } : {} },
);
const ctx = (id) => ({ params: Promise.resolve({ id }) });
const native = (extra) => ({ id: NATIVE_ID, object: "response", status: "queued", ...extra });
const upstreamJson = (extra) => Response.json(native(extra));
const persistent = (extra = {}) => ({
  input: "Plan a synthetic soccer season.", model: ASTRA, tools: [{ type: "clock" }],
  reasoning: { experimental: { persistent: { deadline: "24h" } } }, ...extra,
});
const sentBody = (call = 0) => JSON.parse(fx.fetch.mock.calls[call][1].body);

beforeEach(() => {
  vi.resetAllMocks();
  fx.rows.clear();
  fx.connections.clear();
  fx.connections.set(CONNECTION.id, { ...CONNECTION });
  fx.nodes.length = 0;
  fx.keys.clear();
  fx.keys.set("owner", { id: "key-a", isActive: true });
  fx.keys.set("other", { id: "key-b", isActive: true });
  fx.getCredentials.mockResolvedValue({ connectionId: CONNECTION.id, apiKey: CONNECTION.apiKey });
  fx.fetch.mockImplementation(async () => upstreamJson());
  fx.insert.mockImplementation(async (row) => {
    const id = `resp_9r_${fx.rows.size + 1}`;
    const saved = { ...row, id };
    fx.rows.set(id, saved);
    return saved;
  });
});

async function seedPrevious() {
  const { id } = await (await create(post({ model: MODEL, background: true }))).json();
  const row = fx.rows.get(id);
  fx.rows.delete(id);
  fx.rows.set(PREVIOUS_ID, { ...row, id: PREVIOUS_ID });
  fx.fetch.mockClear();
  fx.getCredentials.mockClear();
}

function fragmentedSSE(text) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (offset < bytes.length) controller.enqueue(bytes.subarray(offset, ++offset));
      else controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

describe("native Responses routing", () => {
  it("passes the parsed body to the ordinary path without a new key", async () => {
    fx.regularChat.mockImplementation(async (_request, _raw, body) => Response.json(body));
    const body = { model: ASTRA, input: "hello", background: false };
    const result = await create(post(body, null));
    expect(await result.json()).toEqual(body);
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("requires an active unexpired local key for native jobs and enforces the resolved model allow list", async () => {
    const job = { model: MODEL, background: true };
    fx.keys.set("disabled", { id: "d", isActive: false });
    fx.keys.set("expired", { id: "e", isActive: true, expiresAt: "2000-01-01T00:00:00Z" });
    fx.keys.set("capped", { id: "c", isActive: true, limit: { type: "tokens", amount: 10 } });
    fx.keys.set("restricted", { id: "r", isActive: true, access: { restricted: true, allow: ["openai/gpt-5"] } });
    expect((await create(post(job, null))).status).toBe(401);
    expect((await create(post(job, "disabled"))).status).toBe(401);
    expect((await create(post(job, "expired"))).status).toBe(401);
    expect((await create(post(job, "capped"))).status).toBe(403);
    expect((await create(post(job, "restricted"))).status).toBe(403);
    expect(fx.getCredentials).not.toHaveBeenCalled();
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("queues a background response with an explicitly opted-in capped key", async () => {
    Object.assign(fx.keys.get("owner"), { limit: { type: "tokens", value: 10 }, allowAsyncWithQuota: true });
    const response = await create(post({ model: ASTRA, background: true, input: "test" }));
    expect(await response.json()).toMatchObject({ status: "queued", id: expect.stringMatching(/^resp_9r_/) });
  });

  it("uses the public OpenAI account and returns only locally addressable response IDs", async () => {
    const result = await create(post({ model: ASTRA, background: true, input: "not retained by the gateway" }));
    const value = await result.json();
    expect(result.status).toBe(200);
    expect(value).toEqual({ id: expect.stringMatching(/^resp_9r_/), object: "response", status: "queued" });
    expect(fx.fetch.mock.calls[0][0]).toBe(ROOT);
    expect(fx.fetch.mock.calls[0][1].headers.get("Authorization")).toBe(`Bearer ${CONNECTION.apiKey}`);
    expect(sentBody()).toMatchObject({ model: ASTRA, background: true });
    expect(fx.rows.get(value.id).metadata).toEqual({ model: ASTRA });
  });

  it.each(["balanced", "flex"])("queues and polls a private Sail %s job on the original connection", async service_tier => {
    fx.connections.get(CONNECTION.id).provider = "sail";
    const id = "8f14539e-2048-4464-a215-a5d72e7b9530";
    fx.fetch.mockResolvedValueOnce(Response.json(native({ id }), { status: 202 }))
      .mockResolvedValueOnce(upstreamJson({ id, status: "completed", output: "Done", service_tier }));
    const response = await create(post({ model: "sail/zai-org/GLM-5.3", input: "Hello", background: true, service_tier }));
    expect(response.status).toBe(202);
    const job = await response.json();
    expect(job.id).toMatch(/^resp_9r_/);
    expect(sentBody()).toMatchObject({ model: "zai-org/GLM-5.3", service_tier, background: true });
    expect(fx.fetch.mock.calls[0][0]).toBe("https://api.sailresearch.com/v1/responses");
    expect((await retrieve(resource(job.id, { key: "other" }), ctx(job.id))).status).toBe(404);
    expect((await cancel(resource(job.id, { method: "POST" }), ctx(job.id))).status).toBe(400);
    const result = await retrieve(resource(job.id), ctx(job.id));
    expect(fx.fetch.mock.calls[1][0]).toBe(`https://api.sailresearch.com/v1/responses/${id}`);
    expect(await result.json()).toMatchObject({ id: job.id, output: "Done", status: "completed", service_tier });
  });

  it("enforces the Sail tier matrix before submitting a job", async () => {
    const job = { model: "sail/Qwen/Qwen3.6-35B-A3B", input: "Hello", background: true };
    for (const extra of [{ service_tier: "balanced" }, { service_tier: "flex", stream: true },
      { model: "sail/zai-org/GLM-5.3", service_tier: "asap" }, { background_options: { completion_window: "2h" } }]) {
      expect((await create(post({ ...job, ...extra }))).status).toBe(400);
    }
    expect(fx.fetch).not.toHaveBeenCalled();
    expect((await create(post(job))).status).toBe(200);
    expect(sentBody()).toMatchObject({ model: "Qwen/Qwen3.6-35B-A3B", service_tier: "flex" });
  });

  it("supports provider-defined tiers and windows, and keeps compatible jobs on the original endpoint", async () => {
    const provider = "openai-compatible-responses-demo";
    const baseUrl = "https://compatible.example/custom/v1/";
    const root = `${baseUrl}responses`;
    const connection = { ...CONNECTION, provider, providerSpecificData: {
      apiType: "responses", baseUrl, customBody: { service_tier: "background-queue", model: "not-authorized" },
    } };
    fx.nodes.push({ id: provider, prefix: "compatible", type: "openai-compatible" });
    fx.connections.set(connection.id, connection);
    fx.getCredentials.mockResolvedValue({ ...connection, connectionId: connection.id });
    const nativeId = "compatible-job-1";
    fx.fetch.mockImplementation(async () => upstreamJson({ id: nativeId }));
    const job = { model: "compatible/team/model", background: true, background_options: { completion_window: "overnight" } };
    const owner = fx.keys.get("owner");
    owner.access = { restricted: true, allow: ["openai/gpt-4o"] };
    expect((await create(post(job))).status).toBe(403);
    expect(fx.fetch).not.toHaveBeenCalled();
    owner.access.allow.push(job.model);

    const response = await create(post(job));
    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect(id).toMatch(/^resp_9r_/);
    expect(fx.fetch.mock.calls[0][0]).toBe(root);
    expect(sentBody()).toEqual({ ...job, model: "team/model", service_tier: "background-queue" });
    await create(post({ ...job, service_tier: "another-queue" }));
    expect(sentBody(1).service_tier).toBe("another-queue");

    expect((await retrieve(resource(id, { key: "other" }), ctx(id))).status).toBe(404);
    expect((await retrieve(resource(id), ctx(id))).status).toBe(200);
    expect(fx.fetch.mock.calls[2][0]).toBe(`${root}/${nativeId}`);
    expect((await create(post({ previous_response_id: id, model: MODEL }))).status).toBe(400);
    expect((await create(post({ previous_response_id: id }))).status).toBe(200);
    expect(sentBody(3)).toEqual({ model: "team/model", previous_response_id: nativeId });

    connection.providerSpecificData.baseUrl = "https://replacement.example/v1";
    expect((await cancel(resource(id, { method: "POST" }), ctx(id))).status).toBe(409);
    expect((await retrieve(resource(id), ctx(id))).status).toBe(409);
    connection.providerSpecificData.apiType = "chat";
    expect((await create(post(job))).status).toBe(400);
    expect(fx.fetch).toHaveBeenCalledTimes(4);
  });

  it("only permits the owner to retrieve, cancel, or delete and pins all operations to the original credentials", async () => {
    await seedPrevious();
    for (const [handler, method] of [[retrieve, "GET"], [cancel, "POST"], [remove, "DELETE"]]) {
      expect((await handler(resource(PREVIOUS_ID, { method, key: "other" }), ctx(PREVIOUS_ID))).status).toBe(404);
    }
    expect((await retrieve(resource(NATIVE_ID), ctx(NATIVE_ID))).status).toBe(404);
    expect(fx.fetch).not.toHaveBeenCalled();
    fx.getCredentials.mockResolvedValue({ connectionId: "different", apiKey: "test-upstream-b" });
    const poll = await retrieve(resource(PREVIOUS_ID, { key: null, query: "?key=owner&include=message.output_text.logprobs&include%5B%5D=reasoning.encrypted_content" }), ctx(PREVIOUS_ID));
    expect(await poll.json()).toMatchObject({ id: PREVIOUS_ID, status: "queued" });
    const [url, options] = fx.fetch.mock.calls[0];
    expect(new URL(url).searchParams.getAll("include[]")).toEqual(["message.output_text.logprobs", "reasoning.encrypted_content"]);
    expect(new URL(url).searchParams.has("key")).toBe(false);
    expect(options.headers.get("Authorization")).toBe(`Bearer ${CONNECTION.apiKey}`);
    fx.fetch.mockResolvedValueOnce(upstreamJson({ status: "cancelled" }));
    expect(await (await cancel(resource(PREVIOUS_ID, { method: "POST" }), ctx(PREVIOUS_ID))).json()).toMatchObject({ id: PREVIOUS_ID, status: "cancelled" });
    expect(fx.fetch.mock.calls[1][0]).toBe(`${ROOT}/${NATIVE_ID}/cancel`);
    expect(fx.fetch.mock.calls[1][1].method).toBe("POST");
    fx.fetch.mockResolvedValueOnce(Response.json({ id: NATIVE_ID, object: "response.deleted", deleted: true }));
    expect(await (await remove(resource(PREVIOUS_ID, { method: "DELETE" }), ctx(PREVIOUS_ID))).json()).toEqual({ id: PREVIOUS_ID, object: "response.deleted", deleted: true });
    expect((await retrieve(resource(PREVIOUS_ID), ctx(PREVIOUS_ID))).status).toBe(404);
    expect(fx.getCredentials).not.toHaveBeenCalled();
  });

  it("lets a capped owner cancel an existing job without allowing new submissions", async () => {
    await seedPrevious();
    fx.keys.get("owner").limit = { type: "tokens", amount: 10 };
    expect((await create(post({ previous_response_id: PREVIOUS_ID }))).status).toBe(403);
    expect(fx.fetch).not.toHaveBeenCalled();
    fx.fetch.mockResolvedValueOnce(upstreamJson({ status: "cancelled" }));
    const response = await cancel(resource(PREVIOUS_ID, { method: "POST" }), ctx(PREVIOUS_ID));
    expect(await response.json()).toMatchObject({ id: PREVIOUS_ID, status: "cancelled" });
  });

  it("blocks access when the saved account is rekeyed", async () => {
    await seedPrevious();
    fx.connections.get(CONNECTION.id).apiKey = "test-upstream-replacement";
    expect((await retrieve(resource(PREVIOUS_ID), ctx(PREVIOUS_ID))).status).toBe(409);
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("authorizes and resolves a local previous response on the same account, even without background", async () => {
    await seedPrevious();
    const next = { previous_response_id: PREVIOUS_ID, input: "Follow-up" };
    expect((await create(post(next, "other"))).status).toBe(404);
    fx.keys.get("owner").access = { restricted: true, allow: ["openai/gpt-5"] };
    expect((await create(post(next))).status).toBe(403);
    fx.keys.get("owner").access.allow.push("openai/gpt-4o");
    expect(fx.fetch).not.toHaveBeenCalled();
    fx.fetch.mockResolvedValueOnce(upstreamJson({ id: "resp_next", status: "completed", previous_response_id: NATIVE_ID }));
    expect(await (await create(post(next))).json()).toMatchObject({ previous_response_id: PREVIOUS_ID, status: "completed" });
    expect(sentBody()).toEqual({ ...next, model: MODEL, previous_response_id: NATIVE_ID });
    expect(fx.getCredentials).not.toHaveBeenCalled();
  });

  it.each([
    { previous_response_id: "resp_someone_else" },
    { conversation: "conv_someone_else" },
    { prompt: { id: "pmpt_someone_else" } },
    { prompt_cache_options: { comparison_response_id: "resp_someone_else" } },
    { input: [{ type: "item_reference", id: "msg_someone_else" }] },
    { input: [{ type: "message", role: "user", content: [{ type: "input_image", file_id: "file-someone-else" }] }] },
    { input: [{ role: "user", content: [{ type: "input_image", image_url: "http://127.0.0.1/private" }] }] },
    { tools: [{ type: "file_search", vector_store_ids: ["vs_someone_else"] }] },
    { tools: [{ type: "mcp", server_url: "https://example.test/mcp" }] },
    { tools: [{ type: "code_interpreter", container: "cntr_someone_else" }] },
    { future_account_resource: "unknown" },
  ])("rejects shared-project resource access: %j", async (fields) => {
    expect((await create(post({ model: MODEL, background: true, ...fields }))).status).toBe(400);
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("does not expose provider error bodies or register invalid successful responses", async () => {
    fx.fetch.mockResolvedValueOnce(new Response("synthetic provider secret", { status: 403 }));
    const failed = await create(post({ model: MODEL, background: true }));
    expect(failed.status).toBe(403);
    expect(await failed.text()).not.toContain("synthetic provider secret");
    fx.fetch.mockResolvedValueOnce(Response.json({ id: NATIVE_ID, object: "response" }));
    expect((await create(post({ model: MODEL, background: true }))).status).toBe(502);
    expect(fx.rows.size).toBe(0);
  });
});

describe("native Responses streaming", () => {
  it("parses byte-split CRLF, UTF-8 and multiline frames and waits for durable IDs before emitting them", async () => {
    let finishSave;
    let markSaving;
    const saving = new Promise((resolve) => { markSaving = resolve; });
    fx.insert.mockImplementationOnce((row) => new Promise((resolve) => {
      finishSave = () => resolve({ ...row, id: "resp_9r_stream" });
      markSaving();
    }));
    fx.fetch.mockResolvedValueOnce(fragmentedSSE(`: heartbeat\r\nevent: response.created\r\nid: ${NATIVE_ID}\r\ndata: {"type":"response.created",\r\ndata: "response":${JSON.stringify(native())}}\r\n\r\nevent: response.output_text.delta\rdata: {"type":"response.output_text.delta","sequence_number":7,"delta":"café"}\r\r`));
    const response = await create(post({ model: MODEL, background: true, stream: true }));
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body.getReader();
    let emitted = false;
    const first = reader.read().then(({ value }) => { emitted = true; return new TextDecoder().decode(value); });
    await saving;
    expect(emitted).toBe(false);
    finishSave();
    const frame = await first;
    expect(frame).toContain('"id":"resp_9r_stream"');
    expect(frame).not.toContain(NATIVE_ID);
    const delta = new TextDecoder().decode((await reader.read()).value);
    expect(delta).toContain('"sequence_number":7,"delta":"café"');
    expect((await reader.read()).done).toBe(true);
    expect(sentBody().stream).toBe(true);
  });

  it("resumes the native stream at a sequence number even when it starts with a delta", async () => {
    await seedPrevious();
    fx.fetch.mockResolvedValueOnce(fragmentedSSE(`data: {"type":"response.output_text.delta","sequence_number":8,"delta":"continued"}\n\ndata: {"type":"response.completed","sequence_number":9,"response":${JSON.stringify(native({ status: "completed" }))}}\n\n`));
    const response = await retrieve(resource(PREVIOUS_ID, { query: "?stream=true&starting_after=7&include_obfuscation=false" }), ctx(PREVIOUS_ID));
    const result = await response.text();
    expect(result).toContain('"sequence_number":8,"delta":"continued"');
    expect(result).toContain(`"id":"${PREVIOUS_ID}"`);
    expect(result).not.toContain(NATIVE_ID);
    expect(fx.fetch.mock.calls[0][0]).toBe(`${ROOT}/${NATIVE_ID}?stream=true&starting_after=7&include_obfuscation=false`);
    expect(fx.fetch.mock.calls[0][1].headers.get("Accept")).toBe("text/event-stream");
  });

  it("rejects invalid resume queries and does not relabel an upstream JSON response as SSE", async () => {
    await seedPrevious();
    for (const query of ["?stream=true&starting_after=-1", "?starting_after=7", "?stream=no", "?include=unknown"]) {
      expect((await retrieve(resource(PREVIOUS_ID, { query }), ctx(PREVIOUS_ID))).status).toBe(400);
    }
    expect(fx.fetch).not.toHaveBeenCalled();
    expect((await retrieve(resource(PREVIOUS_ID, { query: "?stream=true" }), ctx(PREVIOUS_ID))).status).toBe(502);
  });
});

describe("discounted background windows", () => {
  it("preserves the window and selects the same project for a same-key continuation group", async () => {
    const job = { model: "gpt-6.1-terra", background: true, service_tier: "default", background_options: { completion_window: "8h", continuation_id: "job-42" } };
    fx.fetch.mockImplementation(async (_url, options) => Response.json(native({ background_options: JSON.parse(options.body).background_options })));
    const first = await (await create(post(job))).json();
    expect(sentBody()).toMatchObject({ model: "gpt-6.1-terra", service_tier: "default", background_options: { completion_window: "8h" } });
    const group = sentBody().background_options.continuation_id;
    expect(group).not.toBe("job-42");
    expect(first.background_options).toEqual({ completion_window: "8h" });
    fx.getCredentials.mockClear();
    await create(post(job));
    expect(sentBody(1).background_options.continuation_id).toBe(group);
    expect(fx.getCredentials).not.toHaveBeenCalled();
    await create(post(job, "other"));
    expect(sentBody(2).background_options.continuation_id).not.toBe(group);
  });

  it.each([
    { stream: true }, { service_tier: "flex" }, { model: "gpt-4o" }, { background: false },
    { background_options: { completion_window: "24h" } }, { background_options: { unsupported: true } },
  ])("does not silently discard invalid background options: %j", async (option) => {
    const job = { model: ASTRA, background: true, background_options: { completion_window: "2h" }, ...option };
    expect((await create(post(job))).status).toBe(400);
    expect(fx.fetch).not.toHaveBeenCalled();
  });
});

describe("Astra persistent reasoning", () => {
  it("sends the native 24h deadline and clock without adding effort or overriding an explicit foreground request", async () => {
    const first = await create(post(persistent()));
    expect(first.status).toBe(200);
    expect(sentBody()).toEqual(persistent({ background: true }));
    fx.fetch.mockResolvedValueOnce(upstreamJson({ id: "resp_synchronous", status: "completed", output: [] }));
    const explicit = persistent({ model: `openai/${ASTRA}`, background: false });
    const response = await create(post(explicit));
    expect((await response.json()).status).toBe("completed");
    expect(sentBody(1)).toEqual({ ...explicit, model: ASTRA });
  });

  it("routes Codex Astra persistence through the ordinary OAuth handler only", async () => {
    fx.regularChat.mockResolvedValue(new Response(null, { status: 204 }));
    for (const model of [`cx/${ASTRA}`, `codex/${ASTRA}-1m`]) {
      const job = persistent({ model, stream: true });
      expect((await create(post(job))).status).toBe(204);
      expect(fx.regularChat.mock.calls.at(-1)[2]).toEqual(job);
    }
    expect((await create(post(persistent({ model: `cx/${ASTRA}`, background: true })))).status).toBe(400);
    expect((await create(post(persistent({ model: "cx/gpt-6.2-sol" })))).status).toBe(400);
    expect((await create(post(persistent({ model: `cx/${ASTRA}`, conversation: "conv_other" })))).status).toBe(400);
    expect(fx.regularChat).toHaveBeenCalledTimes(2);
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it.each([
    { model: "openai/gpt-6.2-astra" }, { tools: [{ type: "function", name: "clock" }] },
    { reasoning: { effort: "high", experimental: { persistent: { deadline: "24h" } } } },
    { reasoning: { experimental: { persistent: { deadline: "2h" } } } },
    { reasoning: { experimental: { persistent: null } } }, { background: null },
  ])("rejects invalid persistent reasoning requests: %j", async (fields) => {
    expect((await create(post(persistent(fields)))).status).toBe(400);
    expect(fx.fetch).not.toHaveBeenCalled();
  });
});
