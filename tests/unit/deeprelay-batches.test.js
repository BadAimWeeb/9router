import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const wire = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: wire }));
const dir = mkdtempSync(join(tmpdir(), "9router-deeprelay-batches-"));
const root = "https://api.deeprelay.ai/v1";
const model = "deeprelay/deepseek-v4.1-flash";
const chat = "/v1/chat/completions";
const messages = "/v1/messages";
const responses = "/v1/responses";
const turn = [{ role: "user", content: "A small test" }];
let db, jobs, models, retrieve, cancel, results, owner, other, nativeJob;
let sequence = 0;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", dir);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  jobs = await import("@/app/api/v1/batches/route.js");
  models = (await import("@/app/api/v1/batches/models/route.js")).GET;
  retrieve = (await import("@/app/api/v1/batches/[id]/route.js")).GET;
  cancel = (await import("@/app/api/v1/batches/[id]/cancel/route.js")).POST;
  results = (await import("@/app/api/v1/batches/[id]/results/route.js")).GET;
  owner = await db.createApiKey("Owner", "test");
  other = await db.createApiKey("Other", "test");
  await db.createProviderConnection({ provider: "deeprelay", authType: "apikey", name: "DeepRelay", apiKey: "batch-upstream-key" });
});
afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  nativeJob = null;
  wire.mockReset().mockImplementation(async (url, init) => {
    if (url === `${root}/models`) return Response.json({ data: [
      { id: model, name: "DeepSeek Flash", modality: "chat", status: "active", pricing: { batch: { eligible: true } } },
      { id: "deeprelay/no-batch", modality: "chat", status: "active", pricing: { batch: { eligible: false } } },
      { id: "deeprelay/retired", modality: "chat", status: "inactive", pricing: { batch: { eligible: true } } },
    ] });
    if (url === `${root}/files` && init.method === "POST") return Response.json({ id: "file_batch_input" });
    if (url === `${root}/batches` && init.method === "POST") {
      nativeJob = { id: `batch_upstream_${++sequence}`, status: "in_progress", created_at: 1795000000, input_file_id: "file_batch_input",
        deeprelay: { scheduled_for: 1795001000, pause_reason: "peak_window", estimated_cost: { microcents: 11000 }, limits: { files: 123 } } };
      return Response.json(nativeJob);
    }
    if (url === `${root}/batches/${nativeJob?.id}`) return Response.json(nativeJob);
    if (url === `${root}/batches/${nativeJob?.id}/cancel` && init.method === "POST") {
      nativeJob = { ...nativeJob, status: "cancelled", output_file_id: "file_batch_output", error_file_id: "file_batch_errors" };
      return Response.json(nativeJob);
    }
    if (url === `${root}/files/file_batch_output/content`) return new Response(JSON.stringify({
      custom_id: "row:1", response: { status_code: 200, body: { content: [{ type: "text", text: "Done" }],
        usage: { input_tokens: 5, output_tokens: 3, deeprelay_cost: 0.000123 } } }, error: null,
    }) + "\n");
    if (url === `${root}/files/file_batch_errors/content`) return new Response(JSON.stringify({
      custom_id: "row:2", error: { code: "batch_cancelled" }, response: null,
    }) + "\n");
    throw new Error(`Unexpected request: ${url}`);
  });
});

function request(path = "", { body, method = body ? "POST" : "GET", key = owner.key } = {}) {
  return new Request(`http://localhost/v1/batches${path}`, {
    method, headers: { Authorization: `Bearer ${key}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
}
const params = id => ({ params: Promise.resolve({ id }) });
const row = (body, custom_id = "row:1") => ({ custom_id, body });
const submit = (requests, extra) => jobs.POST(request("", { body: { model, requests, ...extra } }));
const posts = () => wire.mock.calls.filter(([, options]) => options.method === "POST");

it("lists only live batch-eligible models and serves private Messages jobs and file results", async () => {
  const catalog = await (await models(request("/models"))).json();
  expect(catalog.data.filter(entry => entry.provider === "deeprelay")).toEqual([
    { id: model, name: "DeepSeek Flash", provider: "deeprelay", endpoints: [responses, chat, messages] },
  ]);

  const body = { messages: turn, max_tokens: 32 };
  const posted = await submit([row(body), row(body, "row:2")], { model: "dr/deepseek-v4.1-flash", endpoint: messages });
  expect(posted.status).toBe(202);
  const created = await posted.json();
  const { id } = created;
  expect(id).toMatch(/^batch_9r_/);
  expect(created).toMatchObject({ model, status: "in_progress", deeprelay: { pause_reason: "peak_window", estimated_cost: { microcents: 11000 } } });
  expect(created).not.toHaveProperty("input_file_id");
  expect(created.deeprelay).not.toHaveProperty("limits");
  const [[uploadUrl, upload], [batchUrl, batch]] = posts();
  expect([uploadUrl, batchUrl]).toEqual([`${root}/files`, `${root}/batches`]);
  expect(upload.headers.get("authorization")).toBe("Bearer batch-upstream-key");
  expect(upload.body.get("purpose")).toBe("batch");
  const lines = (await upload.body.get("file").text()).trimEnd().split("\n").map(JSON.parse);
  expect(lines).toEqual(["row:1", "row:2"].map(custom_id => ({ custom_id, method: "POST", url: messages, body: { ...body, model } })));
  expect(JSON.parse(batch.body)).toEqual({ input_file_id: "file_batch_input", endpoint: messages, completion_window: "24h" });

  const callCount = wire.mock.calls.length;
  expect((await retrieve(request(`/${id}`, { key: other.key }), params(id))).status).toBe(404);
  expect((await results(request(`/${id}/results`, { key: other.key }), params(id))).status).toBe(404);
  expect((await cancel(request(`/${id}/cancel`, { method: "POST", key: other.key }), params(id))).status).toBe(404);
  expect(wire).toHaveBeenCalledTimes(callCount);
  expect(await (await jobs.GET(request())).json()).toMatchObject({ data: [created] });
  expect((await results(request(`/${id}/results`), params(id))).status).toBe(409);

  expect(await (await cancel(request(`/${id}/cancel`, { method: "POST" }), params(id))).json()).toMatchObject({ id, status: "cancelled" });
  const first = await (await results(request(`/${id}/results?limit=1`), params(id))).json();
  expect(first).toMatchObject({ data: [{ custom_id: "row:1", response: { status_code: 200 } }], next_cursor: "1" });
  const second = await (await results(request(`/${id}/results?limit=1&cursor=1`), params(id))).json();
  expect(second).toMatchObject({ data: [{ custom_id: "row:2", error: { code: "batch_cancelled" } }], next_cursor: null });
  await results(request(`/${id}/results?limit=1`), params(id));
  const history = await db.getUsageHistory({ provider: "deeprelay" });
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({ endpoint: "/v1/batches", model: "deepseek-v4.1-flash", cost: 0.000123, tokens: { prompt_tokens: 5, completion_tokens: 3 } });
});

it.each([[chat, { messages: turn }], [responses, { input: "Hello", max_output_tokens: 128 }]])("infers the %s batch format", async (endpoint, body) => {
  expect((await submit([row(body)])).status).toBe(202);
  const [[, upload], [, create]] = posts();
  expect(JSON.parse(await upload.body.get("file").text())).toEqual({
    custom_id: "row:1", method: "POST", url: endpoint,
    body: { ...body, model, ...(endpoint === responses && { store: false }) },
  });
  expect(JSON.parse(create.body).endpoint).toBe(endpoint);
});

it.each([
  [[row({ input: "Hi" })], { model: "deeprelay/no-batch" }],
  [[row({ input: "Hi" })], { endpoint: "/v1/embeddings" }],
  [[row({ messages: turn }), row({ input: "Hi" }, "other")], {}],
  [[row({ input: "Hi", tools: [{ type: "web_search" }] })], {}],
  [[row({ messages: turn, tools: [{ type: "web_search_20250305" }] })], { endpoint: messages }],
  [[row({ messages: turn, stream: true })], {}],
  [[row({ input: "Hi" }, "invalid id")], {}],
])("rejects unsupported models and rows before uploading (%j, %j)", async (rows, options) => {
  const result = await submit(rows, options);
  expect(result.status).toBe(400);
  expect(posts()).toEqual([]);
});
