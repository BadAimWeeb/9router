import { beforeEach, describe, expect, it, vi } from "vitest";
import sofya from "../../open-sse/providers/registry/sofya.js";
import { fetchPage, search } from "../../open-sse/handlers/web/sofya.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const url = "https://example.org/news";
const query = { providerConfig: sofya.searchConfig, query: "release", apiKey: "test-key" };
const page = { providerConfig: sofya.fetchConfig, url, apiKey: "test-key" };

beforeEach(() => proxyAwareFetch.mockReset());

describe("Sofya API", () => {
  it("uses only the one-credit search depth and paginates usable results", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ results: [
      { url: "javascript:alert(1)" },
      { url: "https://example.org" },
      { url, title: "News", description: "Summary", content: "Page text", published_date: "2026-11-21" },
      { url: `${url}/2`, content: "Fallback" },
    ] }));
    const result = await search({ ...query, searchType: "news", offset: 1, maxResults: 2 });
    expect(result.data.results).toEqual([
      { url, title: "News", snippet: "Summary", published_at: "2026-11-21" },
      { url: `${url}/2`, title: `${url}/2`, snippet: "Fallback" },
    ]);
    const [endpoint, init] = proxyAwareFetch.mock.calls[0];
    expect(endpoint).toBe("https://sofya.co/v1/search");
    expect(init.headers.Authorization).toBe("Bearer test-key");
    expect(JSON.parse(init.body)).toEqual({ query: "release", topic: "news", search_depth: "snippets", max_results: 3 });
  });

  it("uses fetch, not prompt extraction, and preserves Markdown and the publication date", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ results: [
      { url, success: true, title: "News", content: "# News\n\nBody", published_time: "2026-11-21T10:00:00Z" },
    ] }));
    const result = await fetchPage({ ...page, maxCharacters: 6 });
    expect(result.data).toEqual({ title: "News", text: "# News", published_at: "2026-11-21T10:00:00Z" });
    const [endpoint, init] = proxyAwareFetch.mock.calls[0];
    expect(endpoint).toBe("https://sofya.co/v1/fetch");
    expect(JSON.parse(init.body)).toEqual({ urls: [url] });
  });

  it("does not expose upstream error text or return failed pages as content", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ results: [
      { success: false, error: "secret details", reason: "blocked_by_robots", content: "Not the page" },
    ] }));
    expect(await fetchPage(page)).toEqual({ success: false, status: 502, error: "Sofya could not fetch this page: blocked_by_robots" });
  });

  it("does not spend credits on invalid requests or retry an exhausted account", async () => {
    expect(await search({ ...query, query: "a".repeat(2049) })).toMatchObject({ success: false, status: 400 });
    expect(await fetchPage({ ...page, apiKey: null })).toMatchObject({ success: false, status: 401 });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: "insufficient_credits" }, { status: 402 }));
    expect(await search(query)).toMatchObject({ success: false, status: 402 });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });
});
