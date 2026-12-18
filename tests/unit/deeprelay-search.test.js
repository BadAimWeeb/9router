import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", async original => ({ ...await original(), proxyAwareFetch: upstream }));
const dir = mkdtempSync(join(tmpdir(), "9router-deeprelay-search-"));
const API = "https://api.deeprelay.ai/v1";
const source = (url, title) => ({ type: "web_search_result", url, title, encrypted_content: "private-opaque-content" });
const docs = source("https://example.org/docs", "Docs");
const news = source("https://example.org/news", "News");
let db, search, webui, models, key, reply;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", dir);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  search = (await import("@/app/api/v1/search/route.js")).POST;
  webui = (await import("@/app/api/v1/search/[...model]/route.js")).POST;
  models = (await import("@/app/api/v1/models/route.js")).buildModelsList;
  await db.updateSettings({ requireApiKey: true });
  key = await db.createApiKey("Search client", "test");
  await db.createProviderConnection({ provider: "deeprelay", authType: "apikey", name: "DeepRelay", apiKey: "upstream-search-key" });
});
afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  reply = () => Response.json({
    content: [
      { type: "server_tool_use", name: "web_search", input: { query: "test query" } },
      { type: "web_search_tool_result", content: [docs, docs, source("javascript:alert(1)", "Unsafe"), news] },
      { type: "thinking", thinking: "Internal" },
      { type: "text", text: "Grounded answer" },
    ],
    usage: { input_tokens: 90, output_tokens: 10, cache_read_input_tokens: 5, deeprelay_cost: 0.0042, server_tool_use: { web_search_requests: 1 } },
  });
  upstream.mockReset().mockImplementation(async url => {
    if (url === `${API}/models`) return Response.json({ data: [
      { id: "deeprelay/deepseek-v4.1-flash", modality: "chat", status: "inactive", web_search: true },
      { id: "deeprelay/no-search", modality: "chat", status: "active", web_search: false },
      { id: "deeprelay/image-only", modality: "image", status: "active", web_search: true },
      { id: "deeprelay/qwen3.8-flash", modality: "chat", status: "active", web_search: true },
    ] });
    if (url === `${API}/messages`) return reply();
    throw new Error(`Unexpected request: ${url}`);
  });
});

function request(body, path = "") {
  return new Request(`http://localhost/v1/search${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

it("advertises dr/search and bills native search on a live catalog model", async () => {
  expect(await models(["webSearch"])).toContainEqual(expect.objectContaining({ id: "dr/search", kind: "webSearch" }));
  const response = await search(request({ model: "dr/search", query: " test   query ", max_results: 2, country: "gb", domain_filter: ["example.org"] }));
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.query).toBe("test query");
  expect(result.results.map(({ url, title, position }) => ({ url, title, position }))).toEqual([
    { url: docs.url, title: docs.title, position: 1 }, { url: news.url, title: news.title, position: 2 },
  ]);
  expect(result.answer).toMatchObject({ text: "Grounded answer", model: "qwen3.8-flash" });
  expect(result.usage).toMatchObject({ queries_used: 1, cost: 0.0042, search_cost_usd: null, llm_tokens: 105 });
  expect(JSON.stringify(result)).not.toContain("private-opaque-content");
  const [url, init] = upstream.mock.lastCall;
  expect(url).toBe(`${API}/messages`);
  expect(init.headers).toMatchObject({ Authorization: "Bearer upstream-search-key", "Anthropic-Version": "2023-06-01" });
  expect(JSON.parse(init.body)).toMatchObject({
    model: "deeprelay/qwen3.8-flash", messages: [{ role: "user", content: "test query" }],
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 1, allowed_domains: ["example.org"], user_location: { type: "approximate", country: "GB" } }],
    tool_choice: { type: "tool", name: "web_search" },
  });
  const history = await db.getUsageHistory({ provider: "deeprelay" });
  expect(history.at(-1)).toMatchObject({ model: "search", endpoint: "/v1/search", tokens: { prompt_tokens: 95, completion_tokens: 10 }, cost: 0.0042 });
});

it("returns Open WebUI links and applies count after deduplication", async () => {
  const response = await webui(request({ query: "test query", count: 1, model: "elsewhere" }, "/dr"), { params: Promise.resolve({ model: ["dr"] }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([{ link: docs.url, title: docs.title, snippet: "" }]);
});

it("surfaces exhausted upstream search quota and preserves a zero wallet charge", async () => {
  reply = () => Response.json({
    content: [
      { type: "web_search_tool_result", content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" } },
      { type: "text", text: "An ungrounded answer" },
    ],
    usage: { input_tokens: 20, output_tokens: 4, cost: 0, server_tool_use: { web_search_requests: 0 } },
  });
  const response = await search(request({ provider: "deeprelay", query: "test query" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ results: [], answer: null, usage: { queries_used: 0, cost: 0 }, errors: [{ code: "max_uses_exceeded" }] });
  const history = await db.getUsageHistory({ provider: "deeprelay" });
  expect(history.at(-1)).toMatchObject({ cost: 0, tokens: { prompt_tokens: 20, completion_tokens: 4 } });
});

it.each([{ max_results: 0 }, { domain_filter: "example.org" }, { country: "GBR" }])("rejects invalid options without calling DeepRelay: %j", async options => {
  const response = await search(request({ provider: "dr", query: "test query", ...options }));
  expect(response.status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});
