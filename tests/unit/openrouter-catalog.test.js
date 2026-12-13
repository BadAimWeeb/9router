import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearOpenRouterCatalog, resolveOpenRouterCatalog, resolveOpenRouterBatchCatalog } from "../../open-sse/services/openrouterCatalog.js";
import { readOpenRouterPricing, openRouterPricingForListing, effectiveOpenRouterInputPrice } from "../../src/shared/utils/openrouterPricing.js";
import { readOpenRouterContextWindow } from "../../open-sse/services/modelContext.js";

beforeEach(() => clearOpenRouterCatalog());
afterEach(() => {
  clearOpenRouterCatalog();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function catalogResponse(models) {
  return Response.json({ data: models });
}

describe("OpenRouter catalog cache", () => {
  it("coalesces concurrent requests and reuses the successful catalog", async () => {
    let release;
    const upstream = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    vi.stubGlobal("fetch", upstream);
    const first = resolveOpenRouterCatalog();
    const second = resolveOpenRouterCatalog();
    release(catalogResponse([{ id: "one" }]));
    await expect(first).resolves.toEqual([{ id: "one" }]);
    await expect(second).resolves.toEqual([{ id: "one" }]);
    await expect(resolveOpenRouterCatalog()).resolves.toEqual([{ id: "one" }]);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("keeps Batch variants out of the regular model pool and shares discovery", async () => {
    const regular = { id: "author/model" };
    const batch = { id: "author/model:batch" };
    const fetch = vi.fn(async () => catalogResponse([regular, batch]));
    vi.stubGlobal("fetch", fetch);
    await expect(Promise.all([resolveOpenRouterCatalog(), resolveOpenRouterBatchCatalog()])).resolves.toEqual([[regular], [batch]]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refreshes after expiry and serves the last good value on refresh failure", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const upstream = vi.fn()
      .mockResolvedValueOnce(catalogResponse([{ id: "old" }]))
      .mockResolvedValueOnce(new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", upstream);
    await expect(resolveOpenRouterCatalog()).resolves.toEqual([{ id: "old" }]);
    now.mockReturnValue(1000 + 5 * 60 * 1000 + 1);
    await expect(resolveOpenRouterCatalog()).resolves.toEqual([{ id: "old" }]);
    await expect(resolveOpenRouterCatalog()).resolves.toEqual([{ id: "old" }]);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("does not turn a cold failure into an empty successful catalog", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    await expect(resolveOpenRouterCatalog()).rejects.toThrow("503");
  });
});

describe("OpenRouter model metadata", () => {
  it("prefers top-provider context and falls back to model context", () => {
    expect(readOpenRouterContextWindow({ context_length: 200000, top_provider: { context_length: 128000 } })).toBe(128000);
    expect(readOpenRouterContextWindow({ context_length: 200000, top_provider: null })).toBe(200000);
  });

  it("normalizes zero, malformed and listed prices without losing precision", () => {
    expect(readOpenRouterPricing({ prompt: "0", completion: "0.0000025", input_cache_read: "bad" })).toEqual({
      input: 0,
      output: 2.5,
      cached: null,
      cacheCreation: null,
      reasoning: null,
    });
    expect(openRouterPricingForListing({ prompt: "0", completion: "0.0000025", input_cache_read: -1 })).toEqual({
      prompt: "0",
      completion: "0.0000025",
    });
  });

  it("weights only input rates by the observed raw input token mix", () => {
    const price = readOpenRouterPricing({ prompt: "0.000002", completion: "0.000099", input_cache_read: "0", input_cache_write: "0.000004" });
    expect(effectiveOpenRouterInputPrice(price, { promptTokens: 100, cachedTokens: 60, cacheCreationTokens: 10 })).toBe(1);
    expect(effectiveOpenRouterInputPrice(price, { promptTokens: 100 })).toBe(2);
    expect(effectiveOpenRouterInputPrice(price)).toBeNull();
  });
});
