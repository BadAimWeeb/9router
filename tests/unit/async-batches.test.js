import { beforeEach, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({ fetch: vi.fn(), catalog: vi.fn(), connection: vi.fn(), connections: vi.fn(), select: vi.fn(), key: vi.fn(), save: vi.fn(), load: vi.fn(), list: vi.fn(), remove: vi.fn() }));
vi.mock("../../src/lib/db/index.js", () => ({ getApiKeyByKey: fx.key, getProviderConnectionById: fx.connection, getProviderConnections: fx.connections }));
vi.mock("../../src/lib/localDb.js", () => ({ getModelAliases: async () => ({}), getComboByName: async () => null, getProviderNodes: async () => [], getProviderConnections: async () => [] }));
vi.mock("../../src/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: fx.key, getApiKeyPeriodUsage: vi.fn() }));
vi.mock("../../src/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("../../src/lib/db/repos/keyModelGroupsRepo.js", () => ({ getKeyModelGroups: async () => [] }));
vi.mock("../../src/lib/db/repos/asyncResourcesRepo.js", () => ({ insertAsyncResource: fx.save, readAsyncResource: fx.load, readAsyncResources: fx.list, removeAsyncResource: fx.remove }));
vi.mock("../../src/sse/services/auth.js", () => ({ getProviderCredentials: fx.select }));
vi.mock("../../src/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fx.fetch }));
vi.mock("../../open-sse/services/openrouterCatalog.js", () => ({ resolveOpenRouterBatchCatalog: fx.catalog }));

import { GET as list, POST as submit } from "../../src/app/api/v1/batches/route.js";
import { GET as models } from "../../src/app/api/v1/batches/models/route.js";
import { GET as retrieve, DELETE as remove } from "../../src/app/api/v1/batches/[id]/route.js";
import { POST as cancel } from "../../src/app/api/v1/batches/[id]/cancel/route.js";
import { GET as results, OPTIONS } from "../../src/app/api/v1/batches/[id]/results/route.js";

const OPENAI = "https://api.openai.com/v1";
const ROUTER = "https://openrouter.ai/api/v1";
const ASTRA = "gpt-6.3-astra";
const HAIKU = "anthropic/claude-haiku-5.5";
const OA_MODEL = `openai/${ASTRA}`;
const OR_MODEL = `openrouter/${HAIKU}`;
const accounts = {
  openai: { id: "oa", provider: "openai", authType: "apikey", isActive: true, apiKey: "synthetic-oa", providerSpecificData: { project: "test-project" } },
  openrouter: { id: "or", provider: "openrouter", authType: "apikey", isActive: true, apiKey: "synthetic-or" },
};
const variant = (id, output = "text", active = true) => ({ id: `${id}:batch`, endpoints: active ? ["/api/v1/batches"] : [], architecture: { output_modalities: [output] } });
const row = (custom_id = "one", body = { input: "synthetic" }) => ({ custom_id, body });
const job = (model = OA_MODEL, requests = [row()]) => ({ model, requests });
const key = (id, extras) => ({ id, isActive: true, ...extras });
const ctx = (id) => ({ params: Promise.resolve({ id }) });
const native = (id, extra) => Response.json({ id, status: "validating", ...extra });
const result = (custom_id) => ({ custom_id, response: { status_code: 200, request_id: "native-request", body: { output: "synthetic" } }, error: null });
const request = (path = "/batches", { method = "GET", body, token = "alice" } = {}) => new Request(`http://localhost/v1${path}`, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { "content-type": "application/json" }) },
});
const post = (body, token) => submit(request("/batches", { method: "POST", body, token }));
let owner;
let saved;

beforeEach(() => {
  vi.resetAllMocks();
  owner = key("alice");
  saved = [];
  fx.key.mockImplementation(async (token) => token === "alice" ? owner : token === "bob" ? key("bob") : null);
  fx.connection.mockImplementation(async (id) => Object.values(accounts).find((account) => account.id === id));
  fx.connections.mockImplementation(async ({ provider }) => [accounts[provider]]);
  fx.select.mockImplementation(async (provider) => ({ ...accounts[provider], connectionId: accounts[provider].id }));
  fx.catalog.mockResolvedValue([variant(HAIKU), variant("google/gemini-embedding-2", "embeddings"), variant("vendor/disabled", "text", false)]);
  fx.save.mockImplementation(async (resource) => {
    const entry = { ...resource, id: `batch_9r_${saved.length + 1}`, createdAt: 10 + saved.length };
    saved.push(entry);
    return entry;
  });
  fx.load.mockImplementation(async (ownerId, kind, id) => saved.find((item) => item.keyId === ownerId && item.kind === kind && item.id === id));
  fx.list.mockImplementation(async (ownerId, kind) => saved.filter((item) => item.keyId === ownerId && item.kind === kind).reverse());
  fx.remove.mockImplementation(async (ownerId, kind, id) => { saved = saved.filter((item) => item.keyId !== ownerId || item.kind !== kind || item.id !== id); });
});

async function create(model = OA_MODEL) {
  if (model === OA_MODEL) fx.fetch.mockResolvedValueOnce(native("file-native"));
  fx.fetch.mockResolvedValueOnce(native("batch-native"));
  const response = await post(job(model));
  expect(response.status).toBe(202);
  return response.json();
}

it("offers only eligible, authorized provider-qualified IDs without upstream endpoint choices", async () => {
  owner = key("alice", { access: { restricted: true, allow: [OA_MODEL, OR_MODEL] } });
  fx.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: ASTRA }, { id: "gpt-realtime" }, { id: "gpt-5.4" }] }));
  const response = await models(request("/batches/models"));
  expect(await response.json()).toEqual({ object: "list", unavailable: [], data: [
    { id: OA_MODEL, name: "GPT-6.3 Astra", provider: "openai" },
    { id: OR_MODEL, name: HAIKU, provider: "openrouter" },
  ] });
  expect(fx.fetch.mock.calls[0][0]).toBe(`${OPENAI}/models`);
});

it("keeps the available model pool when the other catalog fails", async () => {
  fx.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: ASTRA }, { id: "gpt-realtime" }] }));
  fx.catalog.mockRejectedValueOnce(new Error("synthetic failure"));
  expect(await (await models(request("/batches/models"))).json()).toEqual({ object: "list", unavailable: ["openrouter"], data: [{ id: OA_MODEL, name: "GPT-6.3 Astra", provider: "openai" }] });
});

it.each([[OA_MODEL, OPENAI], [OR_MODEL, ROUTER]])("maps each input row to one provider row and creates exactly one upstream job for %s", async (model, root) => {
  if (root === OPENAI) fx.fetch.mockResolvedValueOnce(native("file-native"));
  fx.fetch.mockResolvedValueOnce(native("batch-native", { input_file_id: "file-native", results: [{ ignored: true }] }));
  const inputs = [row(), row("two", { input: "second fixture" })];
  const response = await post(job(model, inputs));
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ id: "batch_9r_1", object: "batch", model, status: "validating", created_at: 10, request_counts: null });
  const calls = fx.fetch.mock.calls;
  expect(calls.filter(([url]) => url === `${root}/batches`)).toHaveLength(1);
  if (root === OPENAI) {
    expect(calls.map(([url]) => url)).toEqual([`${root}/files`, `${root}/batches`]);
    const form = calls[0][1].body;
    expect(form.get("purpose")).toBe("batch");
    expect((await form.get("file").text()).trim().split("\n").map(JSON.parse)).toEqual(inputs.map(({ custom_id, body }) => ({ custom_id, method: "POST", url: "/v1/responses", body: { ...body, store: false, model: ASTRA } })));
    expect(JSON.parse(calls[1][1].body)).toEqual({ input_file_id: "file-native", endpoint: "/v1/responses", completion_window: "24h" });
    expect(calls.map(([, init]) => init.headers.get("openai-project"))).toEqual(["test-project", "test-project"]);
  } else {
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0][1].body)).toEqual({ endpoint: "/v1/responses", model: HAIKU, requests: inputs.map(({ custom_id, body }) => ({ custom_id, body: { ...body, store: false } })) });
  }
  expect(saved).toHaveLength(1);
});

it.each([
  { input_file_id: "file-native", endpoint: "/v1/responses" },
  { ...job(), endpoint: "/v1/responses" },
  { ...job(), provider: "openai" },
  job(HAIKU), job(`cx/${ASTRA}`), job(`${OR_MODEL}:batch`), job("openai/gpt-realtime"), job("openrouter/vendor/disabled"),
  job(OA_MODEL, [row(), row()]), job(OA_MODEL, [row("a", { input: "x", model: "other" })]),
  job(OA_MODEL, [row("a", { input: "x", previous_response_id: "foreign" })]),
  job(OA_MODEL, [row("a", { input: "x", tools: [{ type: "mcp", server_url: "https://example.invalid" }] })]),
  job(OA_MODEL, [row("a", { input: "x", stream: true })]),
  job(OA_MODEL, [row(), row("b", { messages: [{ role: "user", content: "x" }] })]),
])("rejects unsupported or unsafe submissions before creating an upstream job: %j", async (input) => {
  expect((await post(input)).status).toBe(400);
  expect(fx.fetch).not.toHaveBeenCalled();
});

it("routes embeddings without receiving an upstream endpoint", async () => {
  fx.fetch.mockResolvedValueOnce(native("batch-native"));
  expect((await post(job("openrouter/google/gemini-embedding-2"))).status).toBe(202);
  expect(JSON.parse(fx.fetch.mock.calls[0][1].body).endpoint).toBe("/v1/embeddings");
});

it("enforces active-key and model access before submitting", async () => {
  expect((await post(job(), "")).status).toBe(401);
  owner = key("alice", { limit: { type: "tokens", value: 10 } });
  expect((await post(job())).status).toBe(403);
  owner = key("alice", { access: { restricted: true, allow: [OR_MODEL] } });
  expect((await post(job())).status).toBe(403);
  expect(fx.fetch).not.toHaveBeenCalled();
});

it("submits a batch with an explicitly opted-in capped key", async () => {
  owner = key("alice", { limit: { type: "tokens", value: 10 }, allowAsyncWithQuota: true });
  fx.fetch.mockResolvedValueOnce(native("batch-native"));
  expect((await post(job(OR_MODEL))).status).toBe(202);
  expect(saved).toHaveLength(1);
});

it("pins cancel and polling to the owner and original upstream connection", async () => {
  const { id } = await create();
  const path = `/batches/${id}`;
  fx.fetch.mockClear();
  expect((await retrieve(request(path, { token: "bob" }), ctx(id))).status).toBe(404);
  expect((await results(request(`${path}/results`, { token: "bob" }), ctx(id))).status).toBe(404);
  expect(fx.fetch).not.toHaveBeenCalled();
  fx.fetch.mockResolvedValueOnce(native("batch-native", { status: "cancelling" }));
  expect(await (await cancel(request(`${path}/cancel`, { method: "POST" }), ctx(id))).json()).toMatchObject({ id, status: "cancelling" });
  expect(fx.fetch.mock.calls[0][0]).toBe(`${OPENAI}/batches/batch-native/cancel`);
  expect(fx.fetch.mock.calls[0][1].headers.get("authorization")).toBe("Bearer synthetic-oa");
  fx.connection.mockResolvedValueOnce({ ...accounts.openai, apiKey: "rotated" });
  expect((await retrieve(request(path), ctx(id))).status).toBe(409);
  expect(fx.fetch).toHaveBeenCalledTimes(1);
});

it("normalizes both providers' results without exposing upstream file or request IDs", async () => {
  const openai = await create();
  const router = await create(OR_MODEL);
  fx.fetch.mockResolvedValueOnce(native("batch-native", { status: "completed", output_file_id: "native-output", error_file_id: null }));
  fx.fetch.mockResolvedValueOnce(new Response(JSON.stringify(result("one")) + "\n"));
  const first = await results(request(`/batches/${openai.id}/results`), ctx(openai.id));
  fx.fetch.mockResolvedValueOnce(Response.json({ data: [result("one")], has_more: false, next_cursor: null }));
  const second = await results(request(`/batches/${router.id}/results`), ctx(router.id));
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  const expected = { object: "list", data: [{ custom_id: "one", response: { status_code: 200, body: { output: "synthetic" } }, error: null }], next_cursor: null, has_more: false };
  expect(await first.json()).toEqual(expected);
  expect(await second.json()).toEqual(expected);
  expect(fx.fetch.mock.calls.some(([url]) => url === `${OPENAI}/files/native-output/content`)).toBe(true);
});

it("pages the owner's normalized job list and removes a deletable job", async () => {
  const first = await create();
  const second = await create(OR_MODEL);
  fx.fetch.mockImplementation(async (_, init) => init.method === "DELETE" ? new Response(null, { status: 204 }) : native("batch-native", { results: [result("hidden")] }));
  expect(await (await list(request("/batches?limit=1"))).json()).toMatchObject({ data: [second], last_id: second.id, has_more: true });
  expect(await (await list(request(`/batches?after=${second.id}`))).json()).toMatchObject({ data: [first], has_more: false });
  expect(await (await list(request("/batches", { token: "bob" }))).json()).toMatchObject({ data: [] });
  expect((await remove(request(`/batches/${first.id}`, { method: "DELETE" }), ctx(first.id))).status).toBe(405);
  expect(await (await remove(request(`/batches/${second.id}`, { method: "DELETE" }), ctx(second.id))).json()).toEqual({ id: second.id, object: "batch.deleted", deleted: true });
});

it("does not replay or expose the upstream body after an ambiguous billable failure", async () => {
  fx.fetch.mockResolvedValueOnce(Response.json({ error: { message: "synthetic secret" } }, { status: 502 }));
  const response = await post(job(OR_MODEL));
  expect(response.status).toBe(502);
  expect(response.headers.get("x-should-retry")).toBe("false");
  expect(await response.text()).not.toContain("synthetic secret");
  expect(fx.fetch).toHaveBeenCalledTimes(1);
  expect(saved).toEqual([]);
});

it("supports browser preflight without touching upstream", () => {
  const response = OPTIONS();
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-methods")).toContain("GET");
  expect(fx.fetch).not.toHaveBeenCalled();
});
