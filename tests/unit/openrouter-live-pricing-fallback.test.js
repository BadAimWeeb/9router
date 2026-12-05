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
