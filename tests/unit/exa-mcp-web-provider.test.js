import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPage, search } from "../../open-sse/handlers/web/exa-mcp.js";
import { requestWeb } from "../../open-sse/handlers/web/request.js";

vi.mock("../../open-sse/handlers/web/request.js", () => ({ requestWeb: vi.fn() }));

function reply(result) {
  requestWeb.mockResolvedValueOnce({ success: true, data: { jsonrpc: "2.0", id: 1, result } });
}

function content(...texts) {
  return { content: texts.map(text => ({ type: "text", text })) };
}

beforeEach(() => requestWeb.mockReset());

describe("anonymous Exa MCP", () => {
  it("parses hosted highlights and older Text blocks without mixing page content into metadata", async () => {
    reply(content([
      "Title: First\nURL: https://example.org/1\nPublished: N/A\nAuthor: N/A\nHighlights:\nFirst hit",
      "Title: Second\nURL: https://example.org/2\nPublished: 2026-09-27T00:00:00.000Z\nAuthor: N/A\nHighlights:\nSecond hit\n\nTitle: Part two\nMore info",
      "Title: Third\nURL: https://example.org/3\nPublished: N/A\nHighlights:\nThird hit",
    ].join("\n\n---\n\n").replaceAll("\n", "\r\n"),
    "Title: Fourth\nAuthor: Writer\nPublished Date: 2024-03-01\nURL: https://example.org/4\nText: Fourth hit",
    "Title: Fifth\nURL: https://example.org/5\nText: truncated"));
    const { data } = await search({ query: "example", offset: 1, maxResults: 3, apiKey: "never-forward" });
    expect(data.results).toEqual([
      { title: "Second", url: "https://example.org/2", published_at: "2026-09-27T00:00:00.000Z", snippet: "Second hit\n\nTitle: Part two\nMore info" },
      { title: "Third", url: "https://example.org/3", snippet: "Third hit" },
      { title: "Fourth", url: "https://example.org/4", published_at: "2024-03-01", snippet: "Fourth hit" },
    ]);
    const [url, init] = requestWeb.mock.calls[0];
    expect(url).toBe("https://mcp.exa.ai/mcp");
    expect(JSON.stringify(init)).not.toContain("never-forward");
    expect(JSON.parse(init.body).params).toEqual({
      name: "web_search_exa",
      arguments: { query: "example", numResults: 4, objective: expect.stringMatching(/\S/) },
    });
  });

  it("prefers structured results and skips invalid links before pagination", async () => {
    reply({ ...content("No results found."), structuredContent: { results: [
      { url: "javascript:alert(1)" },
      { url: "https://example.org/", highlights: ["A", "B"], text: "full page" },
    ] } });
    expect((await search({ query: "example" })).data.results).toEqual([
      { title: "https://example.org/", url: "https://example.org/", snippet: "A B" },
    ]);
  });

  it("distinguishes an embedded empty result from a bad response and a free-tier limit", async () => {
    reply(content('{"results":[]}'));
    reply(content("Unexpected format"));
    reply({ isError: true, ...content("Free rate limit reached") });
    const params = { query: "example" };
    expect((await search(params)).data.results).toEqual([]);
    expect(await search(params)).toMatchObject({ success: false, status: 502 });
    expect(await search(params)).toMatchObject({ success: false, status: 429 });
    expect(requestWeb).toHaveBeenCalledTimes(3);
  });

  it("removes the fetch envelope but preserves markdown, with no continuation or keyed fallback", async () => {
    const url = "https://example.org/";
    reply(content(`# Example Domain\nURL: ${url}\n\n# Heading\n\nBody text`));
    const result = await fetchPage({ url, maxCharacters: 15, apiKey: "never-forward" });
    expect(result.data).toEqual({ title: "Example Domain", text: "# Heading\n\nBody" });
    expect(requestWeb).toHaveBeenCalledTimes(1);
    const [endpoint, init] = requestWeb.mock.calls[0];
    expect(endpoint).toBe("https://mcp.exa.ai/mcp");
    expect(JSON.stringify(init)).not.toContain("never-forward");
    expect(JSON.parse(init.body).params).toEqual({ name: "web_fetch_exa", arguments: { urls: [url], maxCharacters: 15 } });
  });
});
