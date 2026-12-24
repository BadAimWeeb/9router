import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as rerank, OPTIONS } from "@/app/api/v1/rerank/route.js";
import { POST as parse } from "@/app/api/v1/parse/route.js";
import { PUT as extract, OPTIONS as extractionOptions } from "@/app/api/v1/parse/process/route.js";
import { GET as models } from "@/app/api/v1/models/[...model]/route.js";
import { GET as info } from "@/app/api/v1/models/info/route.js";
import { clearOpenRouterCatalog } from "open-sse/services/openrouterCatalog.js";
import { clearCohereCatalog } from "open-sse/services/cohereModels.js";
import { getProvidersByKind } from "@/shared/constants/providers.js";

const fx = vi.hoisted(() => ({ fetch: vi.fn(), credentials: vi.fn(), unavailable: vi.fn(), usage: vi.fn(), connections: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fx.fetch }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: request => request.headers.get("authorization")?.slice(7),
  isValidApiKey: async key => ["router", "restricted"].includes(key),
  getProviderCredentials: fx.credentials, clearAccountError: vi.fn(), markAccountUnavailable: fx.unavailable,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: true }),
  getModelAliases: async () => ({ "ocr-alias": "mistral/mistral-ocr-latest" }), getComboByName: async () => null,
  getCombos: async () => [], getCustomModels: async () => [], getProviderConnections: fx.connections,
}));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({}) }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/db/repos/pricingRepo.js", () => ({ getUserPricing: async () => ({}) }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: async key => key === "restricted" ? { key, access: { restricted: true, allow: ["nvidia/nemotron-3.5-rerank-8b"] } } : null,
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: fx.usage }));

const proxy = { connectionProxyUrl: "http://proxy.example:8080", strictProxy: true };
const primary = { apiKey: "upstream-key", connectionId: "main", providerSpecificData: proxy };
const nvidiaId = "nvidia/nemotron-3.5-rerank-8b";
const png = "data:image/png;base64,eA==";
const query = "apples";
const documents = ["Bananas", "Green apples"];
const cohereRerank = { model: "cohere/rerank-v5.0-pro", query, documents };
const cohereParse = { model: "cohere/parse-v5.1", document: { type: "image_url", image_url: png } };
const pdfUrl = "https://example.com/report.pdf";
const pdf = { type: "document_url", document_url: pdfUrl };
const auth = key => ({ Authorization: `Bearer ${key}` });
const request = (kind, data, key = "router", signal, headers = {}) => new Request(`http://localhost/v1/${kind}`, {
  method: "POST", headers: { ...(key && auth(key)), ...(data instanceof FormData ? {} : { "Content-Type": "application/json" }), ...headers },
  body: data instanceof FormData ? data : JSON.stringify(data), signal,
});
const upstreamBody = () => JSON.parse(fx.fetch.mock.calls.at(-1)[1].body);
const list = async (kind, key = "router") => (await (await models(new Request(`http://localhost/v1/models/${kind}`, { headers: auth(key) }),
  { params: Promise.resolve({ model: [kind] }) })).json()).data;

beforeEach(() => {
  vi.resetAllMocks();
  clearOpenRouterCatalog();
  clearCohereCatalog();
  fx.credentials.mockResolvedValue(primary);
  fx.connections.mockResolvedValue([]);
});

describe("POST /v1/rerank", () => {
  it("translates Cohere text objects, preserves spans and records real search units", async () => {
    const spans = [{ start: 0, end: 5, score: 0.9 }];
    fx.fetch.mockResolvedValue(Response.json({ id: "rr1", results: [{ index: 1, relevance_score: 0.92, relevant_spans: spans }], meta: { billed_units: { search_units: 1 } } }));
    const response = await rerank(request("rerank", { ...cohereRerank, documents: [documents[0], { text: documents[1] }], top_n: 1, relevant_spans: { mode: "enabled" } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(fx.fetch).toHaveBeenCalledWith("https://api.cohere.com/v2/rerank", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer upstream-key" }), noReplay: true, redirect: "error",
    }), proxy);
    expect(upstreamBody()).toEqual({ model: "rerank-v5.0-pro", query, documents, top_n: 1, relevant_spans: { mode: "enabled" } });
    expect(await response.json()).toMatchObject({ model: cohereRerank.model, results: [{ index: 1, relevance_score: 0.92, document: { text: documents[1] }, relevant_spans: spans }] });
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "/v1/rerank", tokens: { search_units: 1 } }));
  });

  it("honors the native runner's return_documents flag without losing rank or usage", async () => {
    const usage = { total_tokens: 14, cost: 0.001 };
    fx.fetch.mockResolvedValue(Response.json({ results: [{ index: 1, relevance_score: 0.92 }], usage }));
    const response = await rerank(request("omp-runners/rerank", { ...cohereRerank, top_n: 1, return_documents: false }));
    const result = await response.json();
    expect(response.status).toBe(200);
    expect(result.usage).toEqual(usage);
    expect(result.results).toEqual([{ index: 1, relevance_score: 0.92 }]);
    expect(upstreamBody()).toMatchObject({ documents, top_n: 1 });
  });

  it("passes OpenRouter multimodal documents and preferences and records a billed zero", async () => {
    const document = { text: "A fruit", image: png };
    fx.fetch.mockResolvedValue(Response.json({ results: [{ index: 1, relevance_score: 0.91, document }], usage: { total_tokens: 27, cost: 0 } }));
    const response = await rerank(request("rerank", { ...cohereRerank, model: "openrouter/nvidia/nemotron-3.5-rerank-8b[nvidia]", documents: [documents[0], document], provider: { zdr: true }, top_n: 1 }));
    expect(fx.fetch.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/rerank");
    expect(upstreamBody()).toEqual({ model: "nvidia/nemotron-3.5-rerank-8b", query, documents: [documents[0], document], top_n: 1, provider: { zdr: true, only: ["nvidia"] } });
    expect((await response.json()).results[0].document).toEqual(document);
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ tokens: { cost: 0, cost_source: "upstream", prompt_tokens: 27 } }));
  });

  it("uses NVIDIA's per-model endpoint, keeps negative logits and applies top_n locally", async () => {
    fx.fetch.mockResolvedValue(Response.json({ rankings: [{ index: 1, logit: -1.2 }, { index: 0, logit: -4.9 }], usage: { prompt_tokens: 11, total_tokens: 11 } }));
    const response = await rerank(request("rerank", { model: nvidiaId, query, documents, top_n: 1, truncate: "END" }, "restricted"));
    expect(fx.fetch.mock.calls[0][0]).toBe(`https://ai.api.nvidia.com/v1/retrieval/${nvidiaId}/reranking`);
    expect(upstreamBody()).toEqual({ model: nvidiaId, query: { text: query }, passages: documents.map(text => ({ text })), truncate: "END" });
    expect(await response.json()).toMatchObject({ model: nvidiaId, score_type: "logit", results: [{ index: 1, relevance_score: -1.2, document: { text: documents[1] } }] });
  });

  it.each([
    ["Cohere image", { documents: [{ image: png }] }],
    ["NVIDIA remote image", { model: nvidiaId, documents: [{ image: "https://example.com/image.png" }] }],
    ["NVIDIA too many passages", { model: nvidiaId, documents: Array(513).fill("text") }],
    ["NVIDIA custom endpoint path", { model: "nvidia/../../other-provider" }],
    ["NVIDIA unknown model", { model: "nvidia/llama-3.3" }],
    ["chat model", { model: "cohere/command-a-03-2025" }],
    ["missing documents", { documents: [] }],
    ["invalid image value", { documents: [{ text: "a", image: { toString: null } }] }],
    ["top_n zero", { top_n: 0 }],
    ["stream requested", { stream: true }],
  ])("rejects %s before credentials or an upstream call", async (_label, extra) => {
    expect((await rerank(request("rerank", { ...cohereRerank, ...extra }))).status).toBe(400);
    expect(fx.credentials).not.toHaveBeenCalled();
    expect(fx.fetch).not.toHaveBeenCalled();
  });

  it("does not return a success for invalid upstream result indices", async () => {
    fx.fetch.mockResolvedValue(Response.json({ results: [{ index: 3, relevance_score: 0.98 }] }));
    expect((await rerank(request("rerank", cohereRerank))).status).toBe(502);
  });
});

describe("POST /v1/parse", () => {
  it("normalizes Cohere markdown, images, truncation and metered pages", async () => {
    const image = { id: "logo", description: "Company logo" };
    fx.fetch.mockResolvedValue(Response.json({ id: "parsed", pages: [{ index: 0, type: "markdown", markdown: { content: "# Header", images: [image] } }],
      meta: { billed_units: { pages: 1 } }, finish_reason: "MAX_TOKENS" }));
    const response = await parse(request("parse", cohereParse));
    expect(fx.fetch.mock.calls[0][0]).toBe("https://api.cohere.com/v2/parse");
    expect(upstreamBody()).toEqual({ model: "parse-v5.1", document: cohereParse.document, output_format: "markdown" });
    expect(await response.json()).toEqual({ id: "parsed", model: cohereParse.model, provider: "cohere", pages: [{ index: 0, markdown: "# Header", images: [image] }], finish_reason: "max_tokens", usage: { pages: 1 } });
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "/v1/parse", tokens: { pages: 1 } }));
  });

  it("forwards Cohere block parsing and preserves nested block payloads", async () => {
    const block = { type: "text", text: { content: "Extracted" } };
    fx.fetch.mockResolvedValue(Response.json({ id: "parsed", pages: [{ index: 0, type: "blocks", blocks: [block] }] }));
    const response = await parse(request("parse", { ...cohereParse, output_format: "blocks" }));
    expect(upstreamBody().output_format).toBe("blocks");
    expect((await response.json()).pages).toEqual([{ index: 0, blocks: [block] }]);
  });

  it("converts multipart bytes for an aliased Mistral model and preserves source indices", async () => {
    const form = new FormData();
    form.set("model", "ocr-alias");
    form.set("pages", "[5,1]");
    form.set("output_format", "blocks");
    form.set("file", new Blob(["%PDF"], { type: "application/pdf" }), "report.pdf");
    const pages = [{ index: 5, markdown: "# Sixth page", blocks: [{ type: "title", content: "Sixth page" }] }, { index: 1, markdown: "# Second page" }];
    fx.fetch.mockResolvedValue(Response.json({ pages, usage_info: { pages_processed: 2 } }));
    const response = await parse(request("parse", form));
    expect(fx.fetch.mock.calls[0][0]).toBe("https://api.mistral.ai/v1/ocr");
    expect(upstreamBody()).toEqual({ model: "mistral-ocr-latest", document: { type: "document_url", document_url: "data:application/pdf;base64,JVBERg==" }, pages: [5, 1], include_blocks: true });
    expect(await response.json()).toMatchObject({ model: "mistral/mistral-ocr-latest", pages, usage: { pages: 2 } });
  });

  it("uses native Firecrawl uploads and converts page numbers without duplicating Markdown", async () => {
    const form = new FormData();
    form.set("model", "firecrawl/parse");
    form.set("file", new Blob(["%PDF"], { type: "application/pdf" }), "report.pdf");
    fx.fetch.mockResolvedValue(Response.json({ success: true, data: { markdown: "# Full", pages: [{ pageNumber: 1, markdown: "# First" }, { pageNumber: 2, markdown: "# Second" }], metadata: { numPages: 2, totalPages: 4 } } }));
    const response = await parse(request("parse", form));
    const [url, upstream] = fx.fetch.mock.calls[0];
    expect(url).toBe("https://api.firecrawl.dev/v2/parse");
    expect(upstream.headers).not.toHaveProperty("Content-Type");
    expect(upstream.body.get("file").name).toBe("report.pdf");
    expect(await upstream.body.get("file").text()).toBe("%PDF");
    expect(JSON.parse(upstream.body.get("options"))).toEqual({ formats: ["markdown"], parsers: [{ type: "pdf", pages: true }] });
    expect(await response.json()).toEqual({ model: "firecrawl/parse", provider: "firecrawl", pages: [{ index: 0, markdown: "# First" }, { index: 1, markdown: "# Second" }], metadata: { numPages: 2, totalPages: 4 }, finish_reason: "truncated", usage: { pages: 2 } });
  });

  it("sends public document URLs to Firecrawl without downloading them and does not fabricate pages", async () => {
    fx.fetch.mockResolvedValue(Response.json({ success: true, data: { markdown: "# Only text" } }));
    const response = await parse(request("parse", { model: "firecrawl/parse", document: pdf }));
    expect(fx.fetch).toHaveBeenCalledTimes(1);
    expect(fx.fetch.mock.calls[0][0]).toBe("https://api.firecrawl.dev/v2/scrape");
    expect(upstreamBody().url).toBe(pdfUrl);
    expect(await response.json()).toEqual({ model: "firecrawl/parse", provider: "firecrawl", markdown: "# Only text" });
  });

  it.each([
    ["Cohere PDF", { document: pdf }],
    ["Cohere page selection", { pages: [0] }],
    ["Firecrawl blocks", { model: "firecrawl/parse", document: pdf, output_format: "blocks" }],
    ["Firecrawl data URL", { model: "firecrawl/parse", document: { type: "document_url", document_url: "data:application/pdf;base64,eA==" } }],
    ["unsupported parse model", { model: "cohere/rerank-v5.0-pro" }],
    ["Mistral negative page index", { model: "mistral/mistral-ocr-latest", document: pdf, pages: [-1] }],
    ["local file URL", { document: { type: "image_url", image_url: "file:///etc/passwd" } }],
  ])("rejects %s without using a credential", async (_label, extra) => {
    expect((await parse(request("parse", { ...cohereParse, ...extra }))).status).toBe(400);
    expect(fx.credentials).not.toHaveBeenCalled();
  });

  it("rejects oversized and missing multipart uploads before routing", async () => {
    expect((await parse(request("parse", cohereParse, "router", undefined, { "Content-Length": String(70 * 1024 ** 2) }))).status).toBe(413);
    const form = new FormData();
    form.set("model", "firecrawl/parse");
    form.set("file", "not a binary upload");
    expect((await parse(request("parse", form))).status).toBe(400);
    expect(fx.credentials).not.toHaveBeenCalled();
  });
});

describe("document gateway integration", () => {
  it("checks authentication and model access before choosing accounts", async () => {
    expect((await rerank(request("rerank", cohereRerank, ""))).status).toBe(401);
    expect((await parse(request("parse", cohereParse, "bad"))).status).toBe(401);
    expect((await parse(request("parse", cohereParse, "restricted"))).status).toBe(403);
    expect(fx.credentials).not.toHaveBeenCalled();
    expect(OPTIONS().headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
  });

  it("uses another account after a rate limit but never replays an ambiguous failure", async () => {
    fx.credentials.mockImplementation(async (_provider, excluded) => excluded.has("main") ? { ...primary, connectionId: "fallback", apiKey: "backup-key" } : primary);
    fx.unavailable.mockResolvedValue({ shouldFallback: true });
    fx.fetch.mockResolvedValueOnce(Response.json({ message: "Limited" }, { status: 429, headers: { "Retry-After": "12" } }))
      .mockResolvedValueOnce(Response.json({ results: [{ index: 1, relevance_score: 0.9 }] }));
    expect((await rerank(request("rerank", cohereRerank))).status).toBe(200);
    expect(fx.unavailable).toHaveBeenCalledWith("main", 429, "Upstream HTTP 429", "cohere", "rerank-v5.0-pro", expect.any(Number));
    expect(fx.fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer backup-key");
    expect(fx.usage.mock.calls.map(([entry]) => entry.status)).toEqual(["429", "success"]);
    fx.fetch.mockReset().mockRejectedValue(new TypeError("socket closed"));
    expect((await parse(request("parse", cohereParse))).status).toBe(502);
    expect(fx.fetch).toHaveBeenCalledTimes(1);
  });

  it("passes cancellation through without selecting a second account", async () => {
    const controller = new AbortController();
    fx.fetch.mockImplementation(async (_url, { signal }) => {
      controller.abort();
      signal.throwIfAborted();
    });
    expect((await parse(request("parse", cohereParse, "router", controller.signal))).status).toBe(499);
    expect(fx.credentials).toHaveBeenCalledTimes(1);
    expect(fx.unavailable).not.toHaveBeenCalled();
  });

  it("discovers native and OpenRouter models only in their typed endpoint catalogs", async () => {
    expect(getProvidersByKind("parse").map(provider => provider.id).sort()).toEqual(["cohere", "firecrawl", "mistral"]);
    fx.connections.mockResolvedValue(["nvidia", "mistral", "cohere", "openrouter", "firecrawl"].map(provider => ({ id: provider, provider, isActive: true, apiKey: "test" })));
    fx.fetch.mockResolvedValue(Response.json({ models: [{ name: "rerank-v5.0-pro", endpoints: ["rerank"] }, { name: "parse-v5.1", endpoints: ["parse"] }] }));
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async url => Response.json({ data: String(url).endsWith("/rerank/models")
      ? [{ id: "cohere/rerank-v3.5", name: "Cohere Rerank" }] : [] }));
    try {
      const ranks = await list("rerank");
      expect(ranks.map(model => model.id)).toEqual(expect.arrayContaining([nvidiaId, "cohere/rerank-v5.0-pro", "openrouter/cohere/rerank-v3.5"]));
      expect(ranks.every(model => model.kind === "rerank" && model.endpoint === "/v1/rerank")).toBe(true);
      expect((await list("rerank", "restricted")).map(model => model.id)).toEqual([nvidiaId]);
      expect((await list("parse")).map(model => model.id)).toEqual(expect.arrayContaining([cohereParse.model, "mistral/mistral-ocr-latest", "firecrawl/parse"]));
      const metadata = await info(new Request("http://localhost/v1/models/info?kind=rerank&id=openrouter/cohere/rerank-v3.5", { headers: auth("router") }));
      expect(await metadata.json()).toMatchObject({ id: "openrouter/cohere/rerank-v3.5", endpoint: "/v1/rerank" });
    } finally {
      fetch.mockRestore();
    }
  });
});

describe("Open WebUI external content extraction", () => {
  const upload = (model, bytes = "%PDF", key = "router", mime = "application/pdf") => new Request("http://localhost/v1/parse/process", {
    method: "PUT", body: bytes, headers: { ...auth(key), "Content-Type": mime, "X-Filename": "id_Rapport%20%C3%A9t%C3%A9.pdf",
      ...(model && { "X-9Router-Model": model }) },
  });

  it("accepts raw uploads and emits indexable objects only for non-blank pages", async () => {
    const model = "mistral/mistral-ocr-latest";
    fx.fetch.mockResolvedValue(Response.json({ pages: [{ index: 0, markdown: "# First" }, { index: 1, markdown: " " },
      { index: 2, markdown: "# Third" }], usage_info: { pages_processed: 3 } }));
    const response = await extract(upload(model));
    expect(response.status).toBe(200);
    expect(upstreamBody().document).toEqual({ type: "document_url", document_url: "data:application/pdf;base64,JVBERg==" });
    expect(await response.json()).toEqual([
      { page_content: "# First", metadata: { page: 1, source: "id_Rapport \u00e9t\u00e9.pdf", content_type: "application/pdf", model } },
      { page_content: "# Third", metadata: { page: 3, source: "id_Rapport \u00e9t\u00e9.pdf", content_type: "application/pdf", model } },
    ]);
    expect(fx.usage).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "/v1/parse/process", tokens: { pages: 3 } }));
    expect(extractionOptions().headers.get("access-control-allow-methods")).toBe("PUT, OPTIONS");
  });

  it("keeps the filename for Firecrawl multipart and emits whole-document text", async () => {
    fx.fetch.mockResolvedValue(Response.json({ success: true, data: { markdown: "# Whole document" } }));
    const response = await extract(upload("firecrawl/parse"));
    const file = fx.fetch.mock.calls[0][1].body.get("file");
    expect(file.name).toBe("id_Rapport \u00e9t\u00e9.pdf");
    expect(await file.text()).toBe("%PDF");
    expect(await response.json()).toEqual([{ page_content: "# Whole document", metadata: {
      source: file.name, content_type: "application/pdf", model: "firecrawl/parse",
    } }]);
  });

  it("enforces the model key and rejects empty uploads, unsupported files and non-indexable output", async () => {
    const model = "mistral/mistral-ocr-latest";
    expect((await extract(upload(undefined))).status).toBe(400);
    expect((await extract(upload(model, "", "router"))).status).toBe(400);
    expect((await extract(upload(model, "%PDF", "restricted"))).status).toBe(403);
    expect((await extract(upload("cohere/parse-v5.1"))).status).toBe(400);
    expect(fx.credentials).not.toHaveBeenCalled();
    fx.fetch.mockResolvedValue(Response.json({ pages: [{ index: 0, markdown: " " }] }));
    const response = await extract(upload(model));
    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toMatch(/no indexable text/);
  });
});
