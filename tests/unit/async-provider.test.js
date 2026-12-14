import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { upstream } = vi.hoisted(() => ({ upstream: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));

let tempDir, db, api;
const request = (key) => new Request("http://localhost/v1/responses", { headers: key ? { Authorization: `Bearer ${key}` } : {} });

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-async-test-"));
  vi.stubEnv("DATA_DIR", tempDir);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  api = await import("@/sse/services/asyncProvider.js");
  upstream.mockReset();
});

afterEach(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  fs.rmSync(tempDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it("binds objects to their local key and original upstream credential", async () => {
  const a = await db.createApiKey("A", "test");
  const b = await db.createApiKey("B", "test");
  const connection = await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "Test", apiKey: "synthetic-original" });
  const owner = await api.authenticateAsync(request(a.key));
  const other = await api.authenticateAsync(request(b.key));
  const row = await api.saveAsyncResource(owner, "response", connection, "resp_upstream", { model: "gpt-6.3-astra" });
  expect((await api.saveAsyncResource(owner, "response", connection, "resp_upstream")).id).toBe(row.id);
  expect(await api.listAsyncResources(other, "response")).toEqual([]);
  expect((await api.loadAsyncResource(other, "response", row.id)).status).toBe(404);
  expect((await api.loadAsyncResource(owner, "batch", row.id)).status).toBe(404);
  expect((await api.asyncResourceConnection(row)).id).toBe(connection.id);
  await db.updateProviderConnection(connection.id, { apiKey: "synthetic-replacement" });
  expect((await api.asyncResourceConnection(row)).status).toBe(409);
  await db.deleteApiKey(a.id);
  expect(await api.listAsyncResources(owner, "response")).toEqual([]);
  expect((await api.authenticateAsync(request(a.key))).status).toBe(401);
});

it("blocks capped submissions without preventing access to an existing object", async () => {
  const key = await db.createApiKey("Capped", "test");
  const connection = await db.createProviderConnection({ provider: "openrouter", authType: "apikey", name: "Test", apiKey: "synthetic" });
  const row = await api.saveAsyncResource(await api.authenticateAsync(request(key.key)), "batch", connection, "batch_upstream");
  await db.updateApiKey(key.id, { limit: { type: "tokens", value: 10, reset: "never" } });
  const auth = await api.authenticateAsync(request(key.key));
  expect((await api.authorizeAsyncSubmission(auth, "openrouter", "openai/gpt-6.3-astra")).status).toBe(403);
  expect((await api.loadAsyncResource(auth, "batch", row.id)).id).toBe(row.id);
  await db.updateApiKey(key.id, { allowAsyncWithQuota: true, access: { restricted: true, allow: ["openrouter/openai/gpt-6.3-astra"] } });
  const optedIn = await api.authenticateAsync(request(key.key));
  expect(await api.authorizeAsyncSubmission(optedIn, "openrouter", "openai/gpt-6.3-astra")).toBeNull();
  expect((await api.authorizeAsyncSubmission(optedIn, "openrouter", "other-model")).status).toBe(403);
  await db.updateApiKey(key.id, { allowAsyncWithQuota: false });
  expect((await api.authorizeAsyncSubmission(await api.authenticateAsync(request(key.key)), "openrouter")).status).toBe(403);
});

it("settles background usage once on return, even across later JSON polls and stream replays", async () => {
  const { handleAsyncResponse } = await import("@/sse/handlers/asyncResponses.js");
  const key = await db.createApiKey("Background", "test", { limit: { type: "tokens", value: 5, reset: "never" } });
  await db.updateApiKey(key.id, { allowAsyncWithQuota: true });
  const connection = await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "Test", apiKey: "synthetic" });
  const auth = await api.authenticateAsync(request(key.key));
  const row = await api.saveAsyncResource(auth, "response", connection, "resp_native", { model: "gpt-4o" });
  const poll = () => handleAsyncResponse(request(key.key), row.id, "GET");
  const used = () => db.getApiKeyPeriodUsage(key.key, "never");
  const result = { id: "resp_native", object: "response", status: "in_progress", usage: { input_tokens: 5, output_tokens: 4, cost: 0.3 } };
  upstream.mockResolvedValueOnce(Response.json(result));
  expect((await poll()).status).toBe(200);
  expect(await used()).toEqual({ cost: 0, tokens: 0 });
  result.status = "completed";
  upstream.mockResolvedValueOnce(new Response(`data: ${JSON.stringify({ type: "response.completed", response: result })}\n\n`, { headers: { "Content-Type": "text/event-stream" } }));
  const stream = new Request("http://localhost/v1/responses/id?stream=true", { headers: request(key.key).headers });
  expect(await (await handleAsyncResponse(stream, row.id, "GET")).text()).toContain(row.id);
  expect(await used()).toEqual({ cost: 0.3, tokens: 9 });
  upstream.mockImplementation(async () => Response.json(result));
  await Promise.all([poll(), poll()]);
  expect(await used()).toEqual({ cost: 0.3, tokens: 9 });
});

it("settles completed JSON only once on concurrent retrievals, even after opting out", async () => {
  const { handleAsyncResponse } = await import("@/sse/handlers/asyncResponses.js");
  const key = await db.createApiKey("Polling", "test", { limit: { type: "usd", value: 1, reset: "never" } });
  const connection = await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "Test", apiKey: "synthetic" });
  const row = await api.saveAsyncResource(await api.authenticateAsync(request(key.key)), "response", connection, "resp_json", { model: "gpt-4o" });
  const poll = () => handleAsyncResponse(request(key.key), row.id, "GET");
  upstream.mockImplementation(async () => Response.json({ id: "resp_json", object: "response", status: "completed", usage: { input_tokens: 2, output_tokens: 4, cost: 2 } }));
  const responses = await Promise.all([poll(), poll()]);
  expect(responses.map(r => r.status)).toEqual([200, 200]);
  expect(await db.getApiKeyPeriodUsage(key.key, "never")).toEqual({ cost: 2, tokens: 6 });
});

it.each(["openai", "openrouter"])("debits returned %s batch rows once, skipping failed rows and repeated pages", async provider => {
  const { handleBatchResource } = await import("@/sse/handlers/asyncBatches.js");
  const { saveQuotaSet, assignQuotaSet } = await import("@/lib/db/repos/quotaSetsRepo.js");
  const { getQuotaSummary } = await import("@/lib/db/repos/quotaUsageRepo.js");
  const key = await db.createApiKey("Batch", "test");
  const scope = [`${provider}/model`];
  const { set } = await saveQuotaSet({ name: "Model budget", synthetic: { input: 2, output: 3 },
    quotas: [{ name: "Per row", scope, weight: 10, reset: "never", type: "usd", value: 1 }],
    rates: [{ mode: "fixed", scope, value: 1 }] }, "create");
  await assignQuotaSet({ keyIds: [key.id], quotaSetIds: [set.id] });
  const updated = await db.updateApiKey(key.id, { allowAsyncWithQuota: true });
  const connection = await db.createProviderConnection({ provider, authType: "apikey", name: "Test", apiKey: "synthetic" });
  const auth = await api.authenticateAsync(request(key.key));
  const row = await api.saveAsyncResource(auth, "batch", connection, "batch_native", { model: `${provider}/model` });
  const used = async () => (await getQuotaSummary(updated)).quotaStatuses[0].status.used;
  expect(await used()).toBe(0);
  const rows = ["a", "b"].map(custom_id => ({ custom_id, response: { status_code: 200, body: { usage: { cost: 0.1 } } } }));
  rows.push({ custom_id: "failed", error: { message: "failed" } });
  upstream.mockImplementation(async url => {
    if (provider === "openrouter") return Response.json({ data: rows, next_cursor: null, has_more: false });
    if (url.endsWith("/content")) return new Response(rows.map(r => JSON.stringify(r)).join("\n"));
    return Response.json({ id: "batch_native", status: "completed", output_file_id: "file-demo" });
  });
  for (let i = 0; i < 2; i++) {
    const result = await handleBatchResource(request(key.key), row.id, "results");
    expect(result.status).toBe(200);
    expect(await used()).toBe(2);
  }
});

it("uses the fixed provider endpoint once and never returns failed upstream content", async () => {
  upstream.mockResolvedValue(new Response('{"error":{"message":"synthetic private input"}}', { status: 400 }));
  const connection = { provider: "openai", apiKey: "synthetic-upstream-key", providerSpecificData: { project: "proj_test" } };
  const result = await api.requestAsyncUpstream(request("synthetic-local-key"), connection, "/responses", { method: "POST", body: { input: "synthetic private input" } });
  expect(result.status).toBe(400);
  expect(await result.text()).not.toContain("synthetic private input");
  expect(upstream).toHaveBeenCalledTimes(1);
  const [url, options] = upstream.mock.calls[0];
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(options.headers.get("authorization")).toBe("Bearer synthetic-upstream-key");
  expect(options.headers.get("OpenAI-Project")).toBe("proj_test");
  expect(options).toMatchObject({ noReplay: true, redirect: "error" });
  expect((await api.requestAsyncUpstream(request(), connection, "/../other")).status).toBe(400);
  expect(upstream).toHaveBeenCalledTimes(1);
});


it("only sends compatible credentials to the configured Responses subtree", async () => {
  const connection = { provider: "openai-compatible-responses-test", apiKey: "synthetic", providerSpecificData: {
    baseUrl: "https://compatible.example/v1", apiType: "responses",
  } };
  for (const endpoint of ["/batches", "/responses/../files", "/responses-other"]) {
    expect((await api.requestAsyncUpstream(request(), connection, endpoint)).status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
});