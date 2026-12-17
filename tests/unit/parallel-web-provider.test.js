import dns from "node:dns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as search } from "@/app/api/v1/search/route.js";
import { POST as pathSearch } from "@/app/api/v1/search/[...model]/route.js";
import { POST as decide } from "@/app/api/v1/systemone/route.js";
import { resolveSmartChoice } from "@/sse/services/systemoneRouter.js";
import { validateSystemonePayload } from "open-sse/handlers/systemoneCore.js";
import { POST as fetchPage } from "@/app/api/v1/web/fetch/route.js";
import { POST as loader } from "@/app/api/v1/web/fetch/[...model]/route.js";
import { GET as models } from "@/app/api/v1/models/[...model]/route.js";
import { GET as info } from "@/app/api/v1/models/info/route.js";
import { buildModelGroups } from "@/shared/utils/selectableModels.js";
import { getProvidersByKind } from "@/shared/constants/providers.js";
import { handleSearchCore } from "open-sse/handlers/search/index.js";
import parallel from "open-sse/providers/registry/parallel.js";

const fx = vi.hoisted(() => ({
  fetch: vi.fn(), usage: vi.fn(), budget: vi.fn(), pool: vi.fn(), connections: vi.fn(),
}));
vi.mock("undici", () => ({
  fetch: fx.fetch,
  ProxyAgent: class { constructor({ uri }) { this.uri = uri; } },
}));
vi.mock("@/models", () => ({ getProxyPoolById: fx.pool }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: true, providerStrategies: { parallel: { proxyPoolId: "office" } } }),
  validateApiKey: async key => ["allowed", "denied", "decisions", "paid"].includes(key),
  getCombos: async () => [], getComboByName: async () => null,
  getModelAliases: async () => ({}), getCustomModels: async () => [],
  getProviderConnections: fx.connections,
  getProviderConnectionById: async id => (await fx.connections()).find(connection => connection.id === id),
}));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/db/repos/pricingRepo.js", () => ({ getUserPricing: async () => ({}) }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: async key => ({ key, quotaSetIds: ["web"], access: { restricted: true,
    allow: key === "paid" ? ["parallel-api"] : key === "allowed" ? ["parallel"] : key === "decisions" ? ["parallel/decisions-fast"] : [] } }),
}));
vi.mock("@/lib/db/repos/quotaUsageRepo.js", () => ({ checkModelBudget: fx.budget }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: fx.usage }));

const url = "https://example.com/article";
const page = { url, title: "Article", publish_date: "2026-10-01", excerpts: ["First", "Second"], full_content: "# Article\nFull page" };
const message = result => ({ jsonrpc: "2.0", id: 1, result });
const structured = data => Response.json(message({ structuredContent: data, content: [{ type: "text", text: "status" }] }));
const headers = key => ({ authorization: `Bearer ${key}`, "content-type": "application/json" });
const post = (path, body, key = "allowed", signal) => new Request(`http://localhost/v1/${path}`, {
  method: "POST", headers: headers(key), body: JSON.stringify(body), signal,
});
const query = (extra = {}, key, signal) => search(post("search", { model: "parallel/search", query: "  Example   article ", ...extra }, key, signal));
const extract = (extra = {}, key, signal) => fetchPage(post("web/fetch", { provider: "parallel", url, ...extra }, key, signal));

beforeEach(() => {
  vi.clearAllMocks();
  fx.fetch.mockReset();
  fx.connections.mockResolvedValue([]);
  fx.pool.mockResolvedValue({ id: "office", proxyUrl: "http://office.example:8080", isActive: true, strictProxy: true });
  fx.budget.mockResolvedValue({});
  vi.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Parallel specialized searches", () => {
  const image = { title: "Photo", source_page_url: url, image_url: "https://example.com/p.jpg", width: 800, height: 600 };
  const paid = options => query({ model: "parallel-api/search", ...options }, "paid");
  const connect = () => fx.connections.mockResolvedValue([{ id: "billing", provider: "parallel-api", authType: "apikey",
    isActive: true, apiKey: "server-secret", providerSpecificData: { proxyPoolId: "office" } }]);

  it.each(["turbo", "fast", "basic", "advanced"])("sends %s as an authenticated web override and accounts for reported cost", async mode => {
    connect();
    fx.fetch.mockResolvedValueOnce(Response.json(message({ structuredContent: { results: [page] },
      _meta: { "parallel/usage": [{ name: "web", count: 1, cost_usd: 0.002 }, { name: "extra", count: 1, cost_usd: 0.004 }] } })));
    const response = await paid({ mode, provider_options: { apiKey: "client", baseUrl: "https://other.invalid" } });
    expect(await response.json()).toMatchObject({ mode, results: [{ citation: { provider: "parallel-api" } }], usage: { search_cost_usd: 0.006 } });
    const [endpoint, init] = fx.fetch.mock.calls[0];
    expect(endpoint).toBe("https://mcp.parallel.ai/mcp");
    expect(init.headers.Authorization).toBe("Bearer server-secret");
    expect(JSON.parse(init.headers["x-parallel-mcp-config"])).toEqual({ web_search: { override: { mode } } });
    expect(JSON.parse(init.body).params.arguments).toEqual({ objective: "Example article", search_queries: ["Example article"] });
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ connectionId: "billing", tokens: { cost: 0.006, cost_source: "upstream" } }));
  });

  it("never upgrades anonymous access or downgrades a missing paid connection", async () => {
    expect((await paid({ mode: "advanced" })).status).toBe(400);
    connect();
    expect((await query({ model: "parallel-api" })).status).toBe(403);
    expect((await query({ mode: "turbo" })).status).toBe(400);
    expect((await query({ search_type: "images", mode: "advanced" })).status).toBe(400);
    expect((await paid({ search_type: "images", mode: "basic" })).status).toBe(400);
    expect((await paid({ mode: "unknown" })).status).toBe(400);
    expect(fx.fetch).not.toHaveBeenCalled();
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it("retains direct image and page URLs, dimensions and original rank on the path-bound API", async () => {
    fx.fetch.mockResolvedValueOnce(structured({ results: [{ ...image, title: "First" }, image] }));
    const response = await pathSearch(post("search/parallel", { query: "London museum", search_type: "images", offset: 1, count: 1 }),
      { params: Promise.resolve({ model: ["parallel"] }) });
    expect(await response.json()).toMatchObject({ mode: "fast", results: [{ url, title: "Photo", position: 2,
      metadata: { image_url: image.image_url, width: 800, height: 600, source_type: "image" } }] });
    const init = fx.fetch.mock.calls[0][1];
    expect(init.headers.Authorization).toBeUndefined();
    expect(JSON.parse(init.body).params).toMatchObject({ name: "image_search", arguments: { mode: "fast", search_queries: ["London museum"] } });
  });

  it("sends advanced image mode as a tool argument, estimating only if usage is absent", async () => {
    connect();
    fx.fetch.mockResolvedValueOnce(structured({ results: [{ ...image, width: null, height: null }] }));
    const response = await paid({ search_type: "images", mode: "advanced" });
    expect(await response.json()).toMatchObject({ usage: { search_cost_usd: 0.005, cost_source: "estimate" } });
    expect(JSON.parse(fx.fetch.mock.calls[0][1].body).params.arguments.mode).toBe("advanced");
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ tokens: { cost: 0.005, cost_source: "estimate" } }));
  });

  it("returns vertical schemas and preserves typed records and citations without requiring a synthetic query", async () => {
    const id = "places.search";
    const verticals = [
      { id, description: "Places", input_schema: { type: "object", required: ["query", "location"] }, price_per_call_usd: { fast: 0 } },
      { id: "other.lookup", description: "Other", input_schema: null, price_per_call_usd: { default: 0 } },
    ];
    const args = { query: "museums", location: { near: "London", country_code: "GB" }, mode: "fast" };
    const content = { results: [{ name: "Museum", distance_km: 1.2, opening_hours: { monday: [] } }] };
    fx.fetch.mockResolvedValueOnce(structured({ verticals })).mockResolvedValueOnce(structured({ id, content: JSON.stringify(content), citations: [{ url }] }));
    expect(await (await query({ search_type: "verticals" })).json()).toMatchObject({ verticals });
    const response = await query({ search_type: "vertical", vertical_id: id, arguments: args, query: undefined });
    expect(await response.json()).toMatchObject({ vertical_id: id, content, citations: [{ url }] });
    const calls = fx.fetch.mock.calls.map(([, init]) => JSON.parse(init.body).params);
    expect(calls[0]).toMatchObject({ name: "find_verticals", arguments: { objective: "Example article" } });
    expect(calls[1].name).toBe("search_vertical");
    expect(calls[1].arguments).toEqual({ id, arguments: args });
    expect(fx.usage).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid typed inputs and scrubs vertical errors before returning them", async () => {
    const vertical = { search_type: "vertical", vertical_id: "places.search" };
    for (const options of [{ arguments: [] }, { vertical_id: "web_search" }, { mode: "fast" }, { arguments: { mode: "advanced" } }]) {
      expect((await query({ ...vertical, ...options })).status).toBe(400);
    }
    expect((await query({ ...vertical }, "denied")).status).toBe(403);
    expect(fx.fetch).not.toHaveBeenCalled();
    fx.fetch.mockResolvedValueOnce(Response.json(message({ isError: true, content: [{ type: "text", text: "Invalid arguments for places.search: sensitive" }] })));
    const response = await query(vertical);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("sensitive");
    fx.fetch.mockResolvedValueOnce(structured({ results: [{ ...image, image_url: "javascript:invalid" }] }));
    expect((await query({ search_type: "images" })).status).toBe(502);
    expect(fx.usage).not.toHaveBeenCalled();
  });
});

describe("Parallel anonymous web tools", () => {
  it("lists both virtual models for permitted keys on a fresh install, not in chat", async () => {
    const list = async key => {
      const response = await models(new Request("http://localhost/v1/models/web", { headers: headers(key) }),
        { params: Promise.resolve({ model: ["web"] }) });
      return (await response.json()).data;
    };
    expect((await list("allowed")).map(entry => entry.id)).toEqual(["parallel/search", "parallel/fetch"]);
    expect(await list("denied")).toEqual([]);
    for (const kind of ["webSearch", "webFetch"]) {
      expect(getProvidersByKind(kind).find(p => p.id === "parallel")?.noAuth).toBe(true);
      expect(buildModelGroups({ connections: [], kindFilter: kind }).parallel.models[0].value).toBe("parallel");
    }
    expect(buildModelGroups({ connections: [] }).parallel).toBeUndefined();
    const metadata = async suffix => (await info(new Request(`http://localhost/v1/models/info?id=parallel/${suffix}`))).json();
    expect(await metadata("search")).toMatchObject({ endpoint: "/v1/search", searchTypes: ["web", "images", "verticals", "vertical"],
      modes: { web: ["fast"], images: ["fast"] }, maxResults: 10 });
    expect(await metadata("fetch")).toMatchObject({ endpoint: "/v1/web/fetch", formats: ["markdown"] });
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("maps search through the selected proxy, limits locally, and keeps router credentials private", async () => {
    fx.fetch.mockResolvedValueOnce(structured({ results: [{ ...page, title: "Earlier" }, page, page] }));
    const response = await query({ max_results: 1, offset: 1, provider_options: { baseUrl: "https://other.invalid", apiKey: "paid" } });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ provider: "parallel", query: "Example article", usage: { queries_used: 1, search_cost_usd: 0 },
      metrics: { total_results_available: 3 }, results: [{ url, title: "Article", snippet: "First\n\nSecond", published_at: page.publish_date,
        position: 2, citation: { provider: "parallel", rank: 2 } }] });
    const [endpoint, init] = fx.fetch.mock.calls[0];
    expect(endpoint).toBe("https://mcp.parallel.ai/mcp");
    expect(init).toMatchObject({ method: "POST", noReplay: true, redirect: "error", dispatcher: { uri: "http://office.example:8080" } });
    const wire = JSON.parse(init.body);
    expect(wire).toMatchObject({ jsonrpc: "2.0", method: "tools/call", params: { name: "web_search" } });
    expect(wire.params.arguments).toEqual({ objective: "Example article", search_queries: ["Example article"] });
    const sent = new Headers(init.headers);
    expect(sent.get("accept")).toBe("application/json, text/event-stream");
    expect(sent.get("mcp-protocol-version")).toBe(wire.params._meta["io.modelcontextprotocol/protocolVersion"]);
    expect(sent.get("mcp-name")).toBe("web_search");
    for (const name of ["authorization", "x-api-key", "x-parallel-mcp-config", "cookie"]) expect(sent.has(name)).toBe(false);
    expect(fx.fetch).toHaveBeenCalledTimes(1);
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ provider: "parallel", model: "search", apiKey: "allowed" }));
  });

  it("reads chunked SSE through the matching id and closes the stream without waiting for EOF", async () => {
    const cancel = vi.fn();
    const data = JSON.stringify(message({ content: [
      { type: "text", text: "Status: complete" },
      { type: "text", text: JSON.stringify({ results: [{ ...page, full_content: "café article" }], errors: [] }) },
    ] }));
    const bytes = new TextEncoder().encode(`: ping\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: {"id":9,"result":{}}\n\nevent: message\r\ndata: ${data.replace(',"result":', ',\r\ndata: "result":')}\r\n\r\n`);
    fx.fetch.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3)); }, cancel,
    }), { headers: { "content-type": "text/event-stream; charset=utf-8" } }));
    const response = await extract({ provider: "parallel/fetch", url: `${url}#private`, max_characters: 4 });
    expect(await response.json()).toMatchObject({ provider: "parallel", title: "Article", content: { format: "markdown", text: "café", length: 4 },
      metadata: { published_at: page.publish_date }, usage: { fetch_cost_usd: 0 } });
    const init = fx.fetch.mock.calls[0][1];
    expect(init.dispatcher.uri).toBe("http://office.example:8080");
    expect(JSON.parse(init.body).params.arguments).toEqual({ urls: [url], full_content: true });
    expect(init.headers["Mcp-Name"]).toBe("web_fetch");
    expect(cancel).toHaveBeenCalledOnce();
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ provider: "parallel", model: "fetch", apiKey: "allowed" }));
  });

  it("allows an empty search and handles extract excerpts when full content is unavailable", async () => {
    fx.fetch.mockResolvedValueOnce(structured({ results: [] })).mockResolvedValueOnce(structured({ results: [{ ...page, full_content: null }] }));
    expect((await (await query({ model: "parallel" })).json()).results).toEqual([]);
    expect((await (await extract()).json()).content.text).toBe("First\n\nSecond");
  });

  it.each([query, extract])("keeps router authentication and restricted-key checks ahead of anonymous calls", async run => {
    expect((await run({}, "invalid")).status).toBe(401);
    expect((await run({}, "denied")).status).toBe(403);
    fx.budget.mockResolvedValueOnce({ blocked: { limit: { type: "tokens", value: 1 } } });
    expect((await run()).status).toBe(429);
    expect(fx.pool).not.toHaveBeenCalled();
    expect(fx.fetch).not.toHaveBeenCalled();
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it.each([query, extract])("surfaces a rate limit without replay, raw upstream text or a usage charge", async run => {
    fx.fetch.mockResolvedValueOnce(new Response("sensitive page", { status: 429, headers: { "Retry-After": "65" } }));
    const response = await run();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("65");
    expect((await response.json()).error.message).toMatch(/anonymous rate limit/);
    expect(fx.fetch).toHaveBeenCalledTimes(1);
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it.each([
    [{ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "sensitive" } }, 400],
    [message({ isError: true, content: [{ type: "text", text: "sensitive: rate limited" }] }), 429],
    [message({ isError: true, content: [{ type: "text", text: "sensitive" }] }), 502],
    [message({ content: [{ type: "text", text: "sensitive" }] }), 502],
    [message({ structuredContent: { results: [{}] } }), 502],
    [{ ...message({ structuredContent: { results: [] } }), id: 2 }, 502],
  ])("rejects a failed or malformed tool response %#", async (rpc, status) => {
    fx.fetch.mockResolvedValueOnce(Response.json(rpc));
    const response = await query();
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("sensitive");
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it("does not replay through another route or disclose credentials after a proxy failure", async () => {
    fx.pool.mockResolvedValueOnce({ id: "office", proxyUrl: "http://office.example:8080", isActive: true, strictProxy: false });
    fx.fetch.mockRejectedValueOnce(new Error("proxy failed: sensitive"));
    const response = await query();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("sensitive");
    expect(fx.fetch).toHaveBeenCalledOnce();
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it("routes a configured relay to the fixed Parallel MCP path", async () => {
    fx.pool.mockResolvedValueOnce({ id: "office", type: "cloudflare", proxyUrl: "https://relay.example", isActive: true });
    fx.fetch.mockResolvedValueOnce(structured({ results: [page] }));
    expect((await extract()).status).toBe(200);
    expect(fx.fetch).toHaveBeenCalledWith("https://relay.example", expect.objectContaining({
      headers: expect.objectContaining({ "x-relay-target": "https://mcp.parallel.ai", "x-relay-path": "/mcp" }),
    }));
  });

  it("bounds the response even when Content-Length is missing", async () => {
    const cancel = vi.fn();
    const chunk = new Uint8Array(128 * 1024);
    fx.fetch.mockResolvedValueOnce(new Response(new ReadableStream({
      pull(controller) { controller.enqueue(chunk); }, cancel,
    }), { headers: { "content-type": "application/json" } }));
    const response = await extract();
    expect(response.status).toBe(502);
    expect((await response.json()).error.message).toContain("too large");
    expect(cancel).toHaveBeenCalledOnce();
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it("does not return a target's error page as extracted content", async () => {
    fx.fetch.mockResolvedValueOnce(structured({ results: [], errors: [{ url, error_type: "fetch_error", http_status_code: 404, content: "sensitive" }] }));
    const response = await extract();
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("sensitive");
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it("rejects unsafe targets, unsupported formats and malformed limits before sending upstream", async () => {
    for (const input of [{ url: "file:///etc/passwd" }, { url: "http://127.0.0.1/" }, { url: "https://user:pass@example.com/" },
      { format: "html" }, { max_characters: -1 }]) expect((await extract(input)).status).toBe(400);
    dns.promises.lookup.mockResolvedValueOnce([{ address: "10.1.0.1", family: 4 }]);
    expect((await extract()).status).toBe(400);
    for (const input of [{ search_type: "news" }, { offset: -1 }, { max_results: 0 }, { max_results: 2.5 }, { domain_filter: ["test"] }]) {
      expect((await query(input)).status).toBe(400);
    }
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("propagates client cancellation from the path-bound loader and stops before the second URL", async () => {
    const controller = new AbortController();
    fx.fetch.mockImplementationOnce(async (_, init) => {
      controller.abort();
      init.signal.throwIfAborted();
    });
    const response = await loader(post("web/fetch/parallel", { urls: [url, url], provider: "tavily" }, "allowed", controller.signal),
      { params: Promise.resolve({ model: ["parallel"] }) });
    expect(response.status).toBe(499);
    expect(fx.fetch).toHaveBeenCalledOnce();
    expect(fx.usage).not.toHaveBeenCalled();
  });

  it("times out during the response body, not just while waiting for headers", async () => {
    vi.useFakeTimers();
    fx.fetch.mockImplementationOnce(async (_, { signal }) => new Response(new ReadableStream({
      start(controller) { signal.addEventListener("abort", () => controller.error(signal.reason)); },
    }), { headers: { "content-type": "text/event-stream" } }));
    const result = handleSearchCore({ body: { query: "example" }, provider: parallel, providerConfig: parallel.searchConfig,
      proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "http://office.example:8080" } });
    await vi.advanceTimersByTimeAsync(parallel.searchConfig.timeoutMs);
    expect(await result).toMatchObject({ success: false, status: 504 });
  });
});

describe("Parallel Decisions", () => {
  const model = "parallel/decisions-fast";
  const predicate = { type: "noul", instructions: "Is this reserved?" };
  const body = { model, state: { domain: "example.com" }, questions: { reserved: predicate } };
  const run = (extra = {}, key = "decisions", signal) => decide(post("systemone", { ...body, ...extra }, key, signal));

  it("lists the built-in model only for permitted System One callers with or without connections", async () => {
    const list = async key => (await (await models(new Request("http://localhost/v1/models/systemone", { headers: headers(key) }),
      { params: Promise.resolve({ model: ["systemone"] }) })).json()).data;
    const expected = [{ id: model, name: "Decisions Fast", capabilities: { search: true, citations: true, tools: false } }];
    expect(await list("decisions")).toMatchObject(expected);
    fx.connections.mockResolvedValue([{ id: "local", provider: "ollama-local", isActive: true }]);
    expect(await list("decisions")).toMatchObject(expected);
    expect(await list("denied")).toEqual([]);
    expect(buildModelGroups({ connections: [], kindFilter: "systemone" }).parallel.models[0].value).toBe(model);
    expect((await run({}, "invalid")).status).toBe(401);
    expect((await run({}, "denied")).status).toBe(403);
    fx.budget.mockResolvedValueOnce({ blocked: { limit: { type: "tokens", value: 1 } } });
    expect((await run()).status).toBe(429);
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("preserves probabilities, fractional scores, refusals and shared citations without forwarding credentials", async () => {
    const questions = { ...body.questions, owner: { type: "choice", instructions: "Who?", criteria: { a: "IANA", b: "Other" } },
      fit: { type: "score", instructions: "How suitable?", criteria: ["Poor", "Good"] }, declined: predicate };
    const advanced_settings = { location: "us", after_date: "2025-01-01", include_excerpts: true };
    const data = { mode: "fast", decision_id: "decisions_1", usage: { input_tokens: 35, output_tokens: 0 },
      citations: [{ url, excerpts: ["IANA"] }], answers: {
        reserved: { type: "noul", noul: 0 }, owner: { type: "choice", choice: "a", probabilities: { a: 0.91, b: 0.09 } },
        fit: { type: "score", score: 0.7, probabilities: { 0: 0.3, 1: 0.7 }, legend: { 0: "Poor", 1: "Good" } },
        declined: { type: "refusal" },
      } };
    fx.fetch.mockResolvedValueOnce(structured(data));
    const response = await run({ questions, advanced_settings, apiKey: "private", mode: "fast" });
    expect(await response.json()).toEqual({ ...data, model: "decisions-fast" });
    const [endpoint, init] = fx.fetch.mock.calls[0];
    expect(endpoint).toBe("https://mcp.parallel.ai/mcp");
    expect(init.dispatcher.uri).toBe("http://office.example:8080");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(JSON.parse(init.body).params.arguments).toEqual({ state: body.state, questions, advanced_settings });
    expect(JSON.parse(init.body).params.name).toBe("web_decisions");
    expect(fx.usage.mock.calls[0][0]).toMatchObject({ provider: "parallel", model: "decisions-fast", status: "success",
      tokens: { prompt_tokens: 35, completion_tokens: 0, cost: 0 } });
  });

  it("supports smart routing with slash IDs and missing hints via MCP text blocks", async () => {
    const route = { type: "choice", choice: "a/one", probabilities: { "a/one": 1, "b/two": 0 }, confidence: 0.9 };
    fx.fetch.mockResolvedValueOnce(Response.json(message({ content: [{ type: "text", text: JSON.stringify({ answers: { route } }) }] })));
    const result = await resolveSmartChoice({ body: { messages: [{ role: "user", content: "write code" }] },
      routerModel: model, models: ["a/one", "b/two"], modelHints: { "b/two": "fast" } });
    expect(result).toMatchObject({ choice: "a/one", confidence: 0.9 });
    expect(JSON.parse(fx.fetch.mock.calls[0][1].body).params.arguments.questions.route.criteria).toEqual({ "a/one": "a/one", "b/two": "fast" });
  });

  it("accepts boundary counts and rejects invalid maps and settings before dispatch", async () => {
    const map = (count, value) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`q${n}`, value]));
    const choice = n => ({ type: "choice", instructions: "Pick", criteria: map(n, "candidate") });
    const score = n => ({ type: "score", instructions: "Rate", criteria: Array(n).fill("level") });
    const validate = questions => validateSystemonePayload({ ...body, questions }, "parallel", "decisions-fast");
    expect(validate(map(100, predicate))).toBeNull();
    expect(validate({ a: choice(255), b: score(10), c: { ...predicate, criteria: { true: "yes", false: "no" } } })).toBeNull();
    for (const questions of [{}, map(101, predicate), { "bad name": predicate }, { a: choice(1) }, { a: choice(256) },
      { a: score(1) }, { a: score(11) }, { a: { ...predicate, criteria: { true: "yes" } } }, { a: { type: "text" } }]) {
      expect((await run({ questions })).status).toBe(400);
    }
    for (const extra of [{ model: "parallel/search" }, { mode: "pro" }, { fields: {} }, { advanced_settings: { after_date: "2026-02-30" } }]) {
      expect((await run(extra)).status).toBe(400);
    }
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("rejects invalid answers and does not retry a throttled anonymous tool", async () => {
    fx.fetch.mockResolvedValueOnce(structured({ answers: {} }))
      .mockResolvedValueOnce(structured({ answers: { reserved: { type: "noul", noul: 2 } } }))
      .mockResolvedValueOnce(new Response("private", { status: 429, headers: { "Retry-After": "90" } }));
    expect((await run()).status).toBe(502);
    expect((await run()).status).toBe(502);
    const response = await run();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("90");
    expect(fx.fetch).toHaveBeenCalledTimes(3);
  });
});
