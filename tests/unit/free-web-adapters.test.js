import { beforeEach, expect, it, vi } from "vitest";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";
import { handleSearchCore } from "open-sse/handlers/search/index.js";
import { handleFetchCore } from "open-sse/handlers/fetch/index.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { probeWebKey } from "open-sse/services/webKeyProbe.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
const url = "https://example.com/article";
const credentials = { apiKey: "server-key" };
const search = (id, extra = {}, auth = credentials) => handleSearchCore({
  provider: AI_PROVIDERS[id], providerConfig: AI_PROVIDERS[id].searchConfig, credentials: auth,
  body: { query: "test site:example.com", ...extra },
});
const page = (id, extra = {}) => handleFetchCore({
  provider: id, providerConfig: AI_PROVIDERS[id].fetchConfig, credentials,
  url: `${url}#skip`, maxCharacters: 5, ...extra,
});
beforeEach(() => proxyAwareFetch.mockReset());

it.each(["firecrawl-free", "firecrawl"])("%s preserves billing mode and news result ranks", async id => {
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ success: true, creditsUsed: 2, data: { news: [
    { title: "First", url }, { title: "News", url, description: "Excerpt" },
  ] } }));
  const result = await search(id, { search_type: "news", max_results: 1, offset: 1, provider_options: { baseUrl: "https://untrusted.example" } });
  expect(result.data).toMatchObject({ results: [{ title: "News", snippet: "Excerpt", citation: { provider: id, rank: 2 } }], usage: { provider_credits_used: 2 } });
  const [target, init] = proxyAwareFetch.mock.calls[0];
  expect(target).toBe("https://api.firecrawl.dev/v2/search");
  expect(JSON.parse(init.body)).toEqual({ query: "test site:example.com", sources: ["news"], limit: 2 });
  expect(new Headers(init.headers).get("authorization")).toBe(id === "firecrawl" ? "Bearer server-key" : null);
});

it("uses only the configured Jina key for search, not an anonymous fallback", async () => {
  expect((await search("jina-reader", {}, null)).status).toBe(401);
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ code: 200, data: [{ url, title: "Hit", description: "Text" }] }));
  const response = await search("jina-reader");
  expect(response.data.results).toMatchObject([{ title: "Hit", snippet: "Text", url }]);
  expect(proxyAwareFetch).toHaveBeenCalledOnce();
  const [target, init] = proxyAwareFetch.mock.calls[0];
  expect(target).toBe("https://s.jina.ai/");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer server-key");
});

it.each(["firecrawl-free", "jina-reader-free"])("%s fetch strips fragments, never sends keys, and bounds content", async id => {
  const html = "<div>Hello</div>";
  const json = id === "firecrawl-free" ? { success: true, data: { html } } : { code: 200, data: { content: html } };
  proxyAwareFetch.mockResolvedValueOnce(Response.json(json));
  expect((await page(id, { format: "html" })).data).toMatchObject({ content: { text: "<div>", length: 5, format: "html" }, usage: { fetch_cost_usd: 0 } });
  const [, init] = proxyAwareFetch.mock.calls[0];
  expect(JSON.parse(init.body).url).toBe(url);
  expect(init).toMatchObject({ redirect: "error", noReplay: true });
  expect(new Headers(init.headers).has("authorization")).toBe(false);
  expect((await page(id, { url: "http://127.0.0.1/private" })).status).toBe(400);
  expect(proxyAwareFetch).toHaveBeenCalledOnce();
});

it.each(["exa-mcp", "keenable", "firecrawl-free", "hackernews", "duckduckgo", "startpage"])("%s propagates rate limits without replay or leaking bodies", async id => {
  proxyAwareFetch.mockImplementation(async () => new Response("secret", { status: 429, headers: { "retry-after": "31" } }));
  const { response } = await search(id);
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("31");
  expect(await response.text()).not.toContain("secret");
  expect(proxyAwareFetch).toHaveBeenCalledTimes(id === "hackernews" ? 2 : 1);
  for (const [, init] of proxyAwareFetch.mock.calls) expect(JSON.stringify(init)).not.toContain("server-key");
});

it.each(["keenable-api", "sofya", "firecrawl", "jina-reader"])("%s tests keys without issuing a paid query", async id => {
  const check = vi.fn().mockResolvedValueOnce(Response.json({ credits: 0 })).mockResolvedValueOnce(new Response(null, { status: 401 }));
  const config = AI_PROVIDERS[id].searchConfig;
  expect((await probeWebKey(config, credentials.apiKey, check)).valid).toBe(true);
  expect((await probeWebKey(config, "wrong", check)).valid).toBe(false);
  const [endpoint, init] = check.mock.calls[0];
  expect(endpoint).not.toBe(config.baseUrl);
  expect(init.method).toBe("GET");
  expect(new Headers(init.headers).get(id === "keenable-api" ? "x-api-key" : "authorization")).toBe(id === "keenable-api" ? "server-key" : "Bearer server-key");
});
