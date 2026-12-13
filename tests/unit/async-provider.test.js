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