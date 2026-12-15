import dns from "node:dns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as search } from "@/app/api/v1/search/route.js";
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
  validateApiKey: async key => ["allowed", "denied"].includes(key),
  getCombos: async () => [], getComboByName: async () => null,
  getModelAliases: async () => ({}), getCustomModels: async () => [],
  getProviderConnections: fx.connections,
}));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/db/repos/pricingRepo.js", () => ({ getUserPricing: async () => ({}) }));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: async key => ({ key, quotaSetIds: ["web"], access: { restricted: true, allow: key === "allowed" ? ["parallel"] : [] } }),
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
  fx.connections.mockResolvedValue([]);
  fx.pool.mockResolvedValue({ id: "office", proxyUrl: "http://office.example:8080", isActive: true, strictProxy: true });
  fx.budget.mockResolvedValue({});
  vi.spyOn(dns.promises, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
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
    expect(await metadata("search")).toMatchObject({ endpoint: "/v1/search", searchTypes: ["web"], maxResults: 10 });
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
