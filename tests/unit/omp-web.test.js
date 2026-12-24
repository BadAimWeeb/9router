import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ search: vi.fn(), fetch: vi.fn(), list: vi.fn(), filter: vi.fn() }));
vi.mock("@/app/api/v1/models/route.js", () => ({ buildModelsList: mocks.list }));
vi.mock("@/sse/handlers/search.js", () => ({ handleSearch: mocks.search }));
vi.mock("@/sse/handlers/fetch.js", () => ({ handleFetch: mocks.fetch }));
vi.mock("@/sse/services/keyAccess.js", () => ({ getKeyAccessContext: async () => null, filterModelsListForKey: mocks.filter }));

const { GET, POST } = await import("@/app/api/v1/omp-web/[...path]/route.js");
const base = "http://localhost/v1/omp-web/";
const headers = { authorization: "Bearer test-key" };
const get = path => GET(new Request(base + path, { headers }), { params: { path: path.split("?")[0].split("/") } });
const post = (path, body) => POST(new Request(base + path, { method: "POST", headers, body: JSON.stringify(body) }), { params: { path: path.split("/") } });
const found = () => Response.json({ provider: "tavily", answer: { text: "Short answer" },
  results: [{ title: "T", url: "https://example.com", snippet: "S", published_at: "2026-12-01" }] });
const sent = mock => Promise.all(mock.mock.calls.map(([request]) => request.clone().json()));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.filter.mockImplementation(async (_ctx, rows) => rows);
  mocks.list.mockResolvedValue([
    { id: "searxng/search", owned_by: "searxng" }, { id: "tavily/search", owned_by: "tavily" }, { id: "my-web", owned_by: "combo" },
  ]);
  // Bodies are single-use; clone so assertions can read what was sent.
  mocks.search.mockImplementation(async () => found());
});

describe("omp web adapter", () => {
  it("serves SearXNG search with the caller's key, preferring combos", async () => {
    const response = await get("search?q=hello&format=json&time_range=month&language=en");
    expect(await response.json()).toMatchObject({ answers: ["Short answer"],
      results: [{ title: "T", url: "https://example.com", content: "S", publishedDate: "2026-12-01", engine: "tavily" }] });
    expect(await sent(mocks.search)).toEqual([{ query: "hello", max_results: 20, time_range: "month", language: "en", model: "my-web" }]);
    expect(mocks.search.mock.calls[0][0].headers.get("authorization")).toBe("Bearer test-key");
  });

  it("falls through to connected services before keyless ones and returns the last failure", async () => {
    mocks.search.mockImplementation(async () => Response.json({ error: "down" }, { status: 503 }));
    expect((await get("search?q=hello")).status).toBe(503);
    expect((await sent(mocks.search)).map(body => body.model)).toEqual(["my-web", "tavily/search", "searxng/search"]);
  });

  it("uses only pinned engines", async () => {
    mocks.search.mockImplementation(async () => Response.json({}, { status: 403 }));
    expect((await get("search?q=hello&engines=tavily/search")).status).toBe(403);
    expect((await sent(mocks.search)).map(body => body.model)).toEqual(["tavily/search"]);
    expect(await (await get("config")).json()).toMatchObject({ engines: expect.arrayContaining([{ name: "tavily/search", shortcut: "tavily" }]) });
  });

  it("reports when the key can see no service", async () => {
    mocks.filter.mockResolvedValue([]);
    expect((await get("search?q=hello")).status).toBe(404);
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("serves Firecrawl scrape and search", async () => {
    mocks.list.mockResolvedValueOnce([{ id: "jina/fetch", owned_by: "jina" }]);
    mocks.fetch.mockImplementation(async () => Response.json({ title: "Page", url: "https://example.com", content: { text: "# Page" } }));
    expect(await (await post("v2/scrape", { url: "https://example.com", formats: ["markdown"] })).json())
      .toMatchObject({ success: true, data: { markdown: "# Page" } });
    expect(await sent(mocks.fetch)).toEqual([{ url: "https://example.com", format: "markdown", model: "jina/fetch" }]);
    expect(await (await post("v2/search", { query: "hello", limit: 100, tbs: "qdr:w" })).json())
      .toEqual({ success: true, data: { web: [{ title: "T", url: "https://example.com", description: "S" }] } });
    expect(await sent(mocks.search)).toEqual([{ query: "hello", max_results: 20, time_range: "week", model: "my-web" }]);
    expect((await post("v2/crawl", {})).status).toBe(404);
  });
});
