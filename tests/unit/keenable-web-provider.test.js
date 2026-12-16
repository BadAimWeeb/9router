import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPage, search } from "../../open-sse/handlers/web/keenable.js";
import { requestWeb } from "../../open-sse/handlers/web/request.js";
import keenable from "../../open-sse/providers/registry/keenable.js";
import keyed from "../../open-sse/providers/registry/keenable-api.js";

vi.mock("../../open-sse/handlers/web/request.js", () => ({ requestWeb: vi.fn() }));

const url = "https://example.com/article";
const published_at = "2026-10-01T00:00:00Z";
const query = "news site:example.com";
const reply = results => requestWeb.mockResolvedValueOnce({ success: true, data: { results } });

beforeEach(() => requestWeb.mockReset());

describe("Keenable search and page fetch", () => {
  it("uses the anonymous endpoint even when a token is present and paginates distinct web URLs", async () => {
    reply([
      { url: "javascript:alert(1)" }, { url: "https://secret@example.com/" },
      { url: "https://example.com" }, { url: "https://example.com/" },
      { url, title: "  An article ", snippet: "Some\n  news", published_at },
      { url: "https://example.com/other" },
    ]);
    const result = await search({ query, providerConfig: keenable.searchConfig, apiKey: "never-send", offset: 1, maxResults: 1 });
    expect(result.data.results).toEqual([{ url, title: "An article", snippet: "Some news", published_at }]);
    const [endpoint, init] = requestWeb.mock.calls[0];
    expect(endpoint).toBe("https://api.keenable.ai/v1/search/public");
    expect(init.headers["X-Keenable-Title"]).toBe("9Router");
    expect(JSON.stringify(init)).not.toContain("never-send");
    expect(JSON.parse(init.body)).toEqual({ query, max_results: 2 });
  });

  it("never downgrades absent or exhausted API credentials to public access", async () => {
    const providerConfig = keyed.searchConfig;
    expect((await search({ query, providerConfig })).status).toBe(401);
    const exhausted = { success: false, status: 402, error: "Out of credits" };
    requestWeb.mockResolvedValueOnce(exhausted);
    expect(await search({ query, providerConfig, apiKey: "example-key" })).toEqual(exhausted);
    expect(requestWeb).toHaveBeenCalledOnce();
    const [endpoint, init] = requestWeb.mock.calls[0];
    expect(endpoint).toBe("https://api.keenable.ai/v1/search");
    expect(init.headers["X-API-Key"]).toBe("example-key");
    expect(init.headers).not.toHaveProperty("X-Keenable-Title");
  });

  it("distinguishes empty searches from malformed results and does not request an impossible page", async () => {
    const params = { query, providerConfig: keenable.searchConfig };
    expect((await search({ ...params, maxResults: 2, offset: 49 })).status).toBe(400);
    expect(requestWeb).not.toHaveBeenCalled();
    reply([]);
    reply([{}]);
    reply({});
    expect((await search(params)).data.results).toEqual([]);
    expect((await search(params)).status).toBe(502);
    expect((await search(params)).status).toBe(502);
  });

  it.each([[keenable, "/public"], [keyed, ""]])("reads bounded Markdown from $id", async (provider, suffix) => {
    reply([{ url, content: "# Article", title: "Article", published_at }]);
    const page = await fetchPage({ url, providerConfig: provider.fetchConfig, apiKey: "example-key", maxCharacters: 5 });
    expect(page.data).toEqual({ title: "Article", text: "# Art", published_at });
    const [endpoint, init] = requestWeb.mock.calls[0];
    expect(endpoint).toBe(`https://api.keenable.ai/v1/fetch${suffix}`);
    expect(init.headers["X-API-Key"]).toBe(provider === keyed ? "example-key" : undefined);
    expect(JSON.parse(init.body)).toEqual({ urls: [url], content: { max_chars: 5 } });
  });

  it("reports page-level failures in a successful HTTP response without exposing the error body", async () => {
    reply([{ url, error: { status: 422, code: "target_paywalled", message: "sensitive" } }]);
    const page = await fetchPage({ url, providerConfig: keenable.fetchConfig });
    expect(page).toMatchObject({ success: false, status: 422 });
    expect(page.error).not.toContain("sensitive");
  });
});
