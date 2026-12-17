import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { calculateCostFromTokens } from "../../open-sse/providers/pricing.js";

vi.mock("open-sse/services/openrouterCatalog.js", () => ({
  resolveOpenRouterCatalog: vi.fn(async () => [{
    id: "vendor/listed",
    pricing: { prompt: "0.000002", completion: "0.000004", input_cache_read: "0", input_cache_write: "0" },
  }]),
}));

const fetchPricing = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchPricing }));

function tokenHarborPage(model, input, output, detail = "") {
  const specs = [["Input tokens", input], ["Output tokens", output]].map(([name, price]) => ({
    name, price, priceCurrency: "USD", referenceQuantity: { value: 1_000_000 },
  }));
  const product = { "@type": "Product", url: `https://tokenharbor.ai/models/${model}`, offers: { priceSpecification: specs } };
  return new Response(`<script type="application/ld+json">${JSON.stringify({ "@graph": [product] })}</script>${detail}`);
}

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-live-pricing-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("OpenRouter live pricing fallback", () => {
  it("synthesizes costs from the cached listing and preserves explicit zero rates", async () => {
    const pricing = await db.getPricingForModel("openrouter", "vendor/listed");
    expect(pricing).toMatchObject({ input: 2, output: 4, cached: 0, cache_creation: 0 });
    const cost = calculateCostFromTokens({
      prompt_tokens: 100,
      completion_tokens: 10,
      cached_tokens: 20,
      cache_creation_input_tokens: 30,
      reasoning_tokens: 0,
    }, pricing);
    expect(cost).toBeCloseTo((50 * 2 + 10 * 4) / 1_000_000, 12);
  });

  it("keeps exact user pricing ahead of the live listing", async () => {
    await db.updatePricing({ openrouter: { "vendor/listed": { input: 9, output: 11 } } });
    await expect(db.getPricingForModel("openrouter", "vendor/listed")).resolves.toMatchObject({ input: 9, output: 11 });
    await db.resetPricing("openrouter", "vendor/listed");
  });
});

describe("Token Harbor exact model rates", () => {
  it("uses the provider's base, cache and context tier rates before generic model prices", async () => {
    fetchPricing.mockReset().mockResolvedValueOnce(tokenHarborPage("gpt-4o", 8, 40, [
      '<span>Cache hit</span><span>$0.20 / 1M tokens</span>',
      '<span>Cache write</span><span>$10.00 / 1M tokens</span>',
      '<span>1-hour cache write</span><span>$16.00 / 1M tokens</span>',
      '<p>32K-256K tokens: $16.00 in \u00b7 $60.00 out \u00b7 $0.80 cache hit \u00b7 $20.00 cache write</p>',
      '<p>Over 256K tokens: $24.00 in \u00b7 $90.00 out \u00b7 $1.20 cache hit \u00b7 $30.00 cache write</p>',
    ].join("")));
    const tokens = { prompt_tokens: 1000, completion_tokens: 25, cached_tokens: 200, cache_creation_input_tokens: 30, cache_creation_1h_input_tokens: 10 };
    for (const [prompt_tokens, cache_creation_1h_input_tokens, expected] of [[1000, 10, 7560], [32000, 0, 510580], [256001, 0, 6141894]]) {
      const result = await db.resolveRequestCost("tokenharbor", "gpt-4o", { ...tokens, prompt_tokens, cache_creation_1h_input_tokens });
      expect(result.costSource).toBe("estimate");
      expect(result.cost).toBeCloseTo(expected / 1_000_000, 10);
    }
    expect(fetchPricing).toHaveBeenCalledTimes(1);
    expect(fetchPricing).toHaveBeenCalledWith("https://tokenharbor.ai/models/gpt-4o", expect.objectContaining({ headers: { Accept: "text/html" }, redirect: "error" }));
  });

  it("does not apply another model's page rates, and preserves the known free route", async () => {
    fetchPricing.mockReset().mockResolvedValueOnce(tokenHarborPage("gpt-4o", 99, 99));
    const tokens = { prompt_tokens: 1000, completion_tokens: 10, cached_tokens: 0 };
    const result = await db.resolveRequestCost("tokenharbor", "gpt-4o-mini", tokens);
    expect(result.cost).toBeGreaterThan(0);
    expect(result.cost).toBeLessThan(0.099);
    expect(await db.resolveRequestCost("tokenharbor", "gpt-4o-mini:free", tokens)).toEqual({ cost: 0, costSource: "estimate", costMethod: "free_model" });
    expect(fetchPricing).toHaveBeenCalledTimes(1);
  });
});
