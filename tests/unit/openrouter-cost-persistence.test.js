import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { calculateCostFromTokens, getPricingForModel } from "../../open-sse/providers/pricing.js";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-openrouter-cost-"));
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

describe("authoritative usage cost persistence", () => {
  it("keeps response-selected cost and source consistent in history and aggregates", async () => {
    const tokens = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cached_tokens: 0 };
    const estimated = calculateCostFromTokens(tokens, getPricingForModel("openrouter", "gpt-4o"));
    const upstreamSmall = 0.00000123;
    const base = Date.now();

    await db.saveRequestUsage({
      provider: "openrouter", model: "gpt-4o", requestId: "upstream-small",
      timestamp: new Date(base).toISOString(), tokens: { ...tokens, cost: upstreamSmall },
    });
    await db.saveRequestUsage({
      provider: "openrouter", model: "gpt-4o", requestId: "upstream-zero",
      timestamp: new Date(base + 1).toISOString(), tokens: { ...tokens, cost: 0 },
    });
    await db.saveRequestUsage({
      provider: "openrouter", model: "gpt-4o", requestId: "malformed-fallback",
      timestamp: new Date(base + 2).toISOString(), tokens: { ...tokens, cost: "not-a-number" },
    });

    const history = await db.getUsageHistory({ provider: "openrouter", model: "gpt-4o" });
    expect(history.map((entry) => ({ cost: entry.cost, source: entry.costSource }))).toEqual([
      { cost: upstreamSmall, source: "upstream" },
      { cost: 0, source: "upstream" },
      { cost: estimated, source: "estimate" },
    ]);
    expect(history[2].tokens).toMatchObject({ cost: estimated, cost_source: "estimate" });
    expect(history[0].costBreakdown).toEqual({ method: "provider_reported", billedCost: upstreamSmall, billedCurrency: "USD", estimatedCost: estimated, estimateMethod: "model_fallback" });
    expect(history[1].costBreakdown).toMatchObject({ billedCost: 0, estimatedCost: estimated });
    expect(history[2].costBreakdown).toMatchObject({ method: "model_fallback", billedCost: null, estimatedCost: estimated });

    const expectedTotal = upstreamSmall + estimated;
    const expectedAverage = expectedTotal / 3;
    for (const period of ["24h", "all"]) {
      const stats = await db.getUsageStats(period);
      expect(stats.totalCost).toBeCloseTo(expectedTotal, 12);
      const model = stats.byModel["gpt-4o (openrouter)"];
      expect(model.cost).toBeCloseTo(expectedTotal, 12);
      expect(model.averageCost).toBeCloseTo(expectedAverage, 12);
      expect(model.costLabel).toBe("mixed");
      expect(model.upstreamRequests).toBe(2);
      expect(model.estimatedRequests).toBe(1);
    }
  });

  it("uses the reported source for response-provided estimates without recomputing", async () => {
    await db.saveRequestUsage({
      provider: "openrouter", model: "gpt-4o", requestId: "selected-estimate",
      timestamp: new Date().toISOString(),
      tokens: { prompt_tokens: 5, completion_tokens: 1, cost: 0.00009, cost_source: "estimate" },
    });
    const history = await db.getUsageHistory({ provider: "openrouter", model: "gpt-4o" });
    const selected = history.find((entry) => entry.tokens.cost_source === "estimate" && entry.tokens.prompt_tokens === 5);
    expect(selected).toMatchObject({ cost: 0.00009, costSource: "estimate" });
  });

  it("keeps foreign charges separate from the USD estimate and distinguishes missing pricing from zero", async () => {
    const { getRequestCostBreakdown } = await import("@/lib/db/repos/usageRepo.js");
    const tokens = { prompt_tokens: 100, completion_tokens: 10, cost: 14, currency: "XNO" };
    const expected = calculateCostFromTokens(tokens, getPricingForModel("example-gateway", "gpt-4o"));
    await db.saveRequestUsage({ provider: "example-gateway", model: "gpt-4o", tokens });
    const [entry] = await db.getUsageHistory({ provider: "example-gateway" });
    expect(entry.cost).toBe(expected);
    expect(entry.costBreakdown).toEqual({ method: "model_fallback", billedCost: 14, billedCurrency: "XNO", estimatedCost: expected, estimateMethod: "model_fallback" });
    expect(await getRequestCostBreakdown("example-gateway", "unpriced-unique-fixture", { prompt_tokens: 10 })).toEqual({
      method: "unavailable", billedCost: null, billedCurrency: null, estimatedCost: null, estimateMethod: "unavailable",
    });
  });
});
