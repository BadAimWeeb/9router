import { beforeEach, describe, expect, it, vi } from "vitest";
import { search } from "../../open-sse/handlers/web/hackernews.js";
import { requestWeb } from "../../open-sse/handlers/web/request.js";
import hackernews from "../../open-sse/providers/registry/hackernews.js";

vi.mock("../../open-sse/handlers/web/request.js", () => ({ requestWeb: vi.fn() }));

const params = { query: "site:news.ycombinator.com \"Rust 1.0\" -python", providerConfig: hackernews.searchConfig };
const item = id => `https://news.ycombinator.com/item?id=${id}`;
const reply = hits => requestWeb.mockResolvedValueOnce({ success: true, data: { hits } });

beforeEach(() => requestWeb.mockReset());

describe("Hacker News via Algolia", () => {
  it("scopes advanced search to HN and cites discussions instead of external links", async () => {
    const created_at = "2026-10-01T09:00:00Z";
    reply([
      { objectID: "1&url=bad", title: "not an item" },
      { objectID: "1", title: "Release", author: "pg", url: "https://example.com/release", points: 20, num_comments: 2, created_at },
      { objectID: "2", title: "Ask HN", url: "javascript:alert(1)", story_text: "I&#x27;m curious.<p>Why <i>now</i>?" },
    ]);
    reply([{ objectID: "3", author: "alice", story_title: "Release", comment_text: 'Read <a href="javascript:bad">this</a> &amp; that.' }]);
    const response = await search({ ...params, maxResults: 3, apiKey: "never-send" });
    expect(response.data.results).toEqual([
      { title: "Release", url: item(1), snippet: "20 points, 2 comments, by pg — https://example.com/release", published_at: created_at },
      { title: "Ask HN", url: item(2), snippet: "0 points, 0 comments — I'm curious. Why now?" },
      { title: "Comment by alice on: Release", url: item(3), snippet: "Read this & that." },
    ]);
    expect(requestWeb).toHaveBeenCalledTimes(2);
    for (const [index, [endpoint, init]] of requestWeb.mock.calls.entries()) {
      const url = new URL(endpoint);
      expect(url.origin + url.pathname).toBe("https://hn.algolia.com/api/v1/search");
      expect(Object.fromEntries(url.searchParams)).toEqual({ query: '"Rust 1.0" -python', advancedSyntax: "true", hitsPerPage: "3", tags: index ? "comment" : "story" });
      expect(init).toEqual({ method: "GET", headers: { Accept: "application/json" } });
    }
  });

  it("fills remaining slots with comments without repeating earlier hits on the next page", async () => {
    const page = async offset => {
      reply([{ objectID: "10", title: "Only story" }]);
      reply([11, 12, 13, 14, 15].map(id => ({ objectID: String(id), comment_text: "A comment" })));
      const response = await search({ ...params, offset, maxResults: 3 });
      return response.data.results.map(row => row.url);
    };
    expect(await page(0)).toEqual([item(10), item(11), item(12)]);
    expect(await page(3)).toEqual([item(13), item(14), item(15)]);
  });

  it("lists stories only for a site-only query", async () => {
    reply([{ objectID: "22", title: "Post" }]);
    const response = await search({ ...params, query: "site:news.ycombinator.com" });
    expect(response.data.results[0].url).toBe(item(22));
    expect(requestWeb).toHaveBeenCalledOnce();
    expect(new URL(requestWeb.mock.calls[0][0]).searchParams.get("query")).toBe("");
  });

  it("does not mask malformed or throttled responses as empty or partial searches", async () => {
    reply([]);
    reply([]);
    expect((await search(params)).data.results).toEqual([]);
    reply([{ objectID: "5" }]);
    reply([{}]);
    expect((await search(params)).status).toBe(502);
    const throttled = { success: false, status: 429, retryAfter: "30", error: "Too many requests" };
    requestWeb.mockResolvedValueOnce(throttled);
    reply([]);
    expect(await search(params)).toEqual(throttled);
  });
});
