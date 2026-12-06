import { describe, expect, it, vi } from "vitest";
import { setCatalogSource } from "../../open-sse/providers/capabilities.js";

const db = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getCombos: vi.fn(),
  getCustomModels: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
}));

vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => ({})),
}));

const { buildModelsList } = await import("../../src/app/api/v1/models/route.js");

const syncedLimits = { contextWindow: 180000, maxOutput: 16000 };

async function modelsWithCombo(providerId, modelId, combos) {
  db.getProviderConnections.mockResolvedValue([{
    id: 1,
    provider: providerId,
    isActive: true,
    providerSpecificData: { enabledModels: [modelId] },
  }]);
  db.getCombos.mockResolvedValue(combos);
  setCatalogSource({
    getModalities: () => null,
    getLimits: (provider, model) =>
      provider === providerId && model === modelId ? syncedLimits : null,
  });
  try {
    return await buildModelsList(["llm"]);
  } finally {
    setCatalogSource(null);
  }
}

describe("/v1/models combo limits", () => {
  it("lists conservative rates for nested combos and omits unknown or cyclic rates", async () => {
    db.getProviderConnections.mockResolvedValue([{
      id: 1, provider: "openai", isActive: true,
      providerSpecificData: { enabledModels: ["gpt-4o", "gpt-4o-mini", "unpriced-test-model"] },
    }]);
    db.getCombos.mockResolvedValue([
      { name: "inner", models: ["openai/gpt-4o-mini"] },
      { name: "outer", models: ["inner", "openai/gpt-4o(high)"] },
      { name: "unknown", models: ["inner", "openai/unpriced-test-model"] },
      { name: "cycle", models: ["inner", "cycle"] },
    ]);
    const models = await buildModelsList(["llm"]);
    const byId = Object.fromEntries(models.map((model) => [model.id, model]));
    expect(byId.inner.pricing).toMatchObject({ prompt: "1.5e-7", completion: "6e-7" });
    expect(byId.outer.pricing).toMatchObject({ prompt: "0.0000025", completion: "0.00001" });
    expect(byId.unknown).not.toHaveProperty("pricing");
    expect(byId.cycle).not.toHaveProperty("pricing");
  });

  it("publishes the base Codex rate for an extended-context model", async () => {
    const models = await modelsWithCombo("codex", "gpt-6.1-terra-1m", []);
    expect(models.find(({ id }) => id.endsWith("/gpt-6.1-terra-1m"))?.pricing).toMatchObject({
      prompt: "0.000001", completion: "0.000005",
    });
    expect(Number(models.find(({ id }) => id.endsWith("/gpt-6.1-terra-1m"))?.pricing.input_cache_read)).toBeCloseTo(5e-8, 14);
  });

  it("uses the catalog gateway prefix for custom connection models", async () => {
    const modelId = "glm-5-3-flash";
    db.getProviderConnections.mockResolvedValue([{
      id: 1,
      provider: "openai-compatible-custom-node",
      isActive: true,
      providerSpecificData: { prefix: "kenari", enabledModels: [modelId] },
    }]);
    db.getCombos.mockResolvedValue([]);
    setCatalogSource({
      getModalities: () => null,
      getLimits: (provider, model) => provider === "kenari" && model === modelId ? syncedLimits : null,
    });
    try {
      const models = await buildModelsList(["llm"]);
      expect(models.find((model) => model.id === `kenari/${modelId}`)).toMatchObject({
        context_length: 180000, max_completion_tokens: 16000,
      });
    } finally {
      setCatalogSource(null);
    }
  });

  it("advertises selectable reasoning levels only for supported models", async () => {
    const models = await modelsWithCombo("grok-cli", "grok-4.5", []);
    const model = models.find((entry) => entry.id.endsWith("/grok-4.5"));
    expect(model.supported_reasoning_efforts).toEqual(["low", "medium", "high", "xhigh"]);
    expect(model.supported_reasoning_levels.map((level) => level.effort)).toEqual(model.supported_reasoning_efforts);

    const unsupported = await modelsWithCombo("grok-cli", "grok-build", []);
    expect(unsupported.find((entry) => entry.id.endsWith("/grok-build"))).not.toHaveProperty("supported_reasoning_levels");
  });

  it.each([
    ["ocg", "opencode-go", "mimo-v2.5"],
    ["xmtp", "xiaomi-tokenplan", "mimo-v2.5"],
    ["ps", "poolside", "custom-model"],
    ["ds", "deepseek", "deepseek-chat"],
  ])("uses the real provider for a %s UI-alias seat", async (uiAlias, providerId, modelId) => {
    const combo = { name: "ui-alias-combo", models: [`${uiAlias}/${modelId}`] };
    const models = await modelsWithCombo(providerId, modelId, [combo]);
    const published = models.find((model) => model.id === combo.name);

    expect(published).toMatchObject({
      context_length: 180000,
      max_completion_tokens: 16000,
      capabilities: { contextWindow: 180000, maxOutput: 16000 },
    });
  });

  it("carries provider-scoped limits through a nested combo", async () => {
    const models = await modelsWithCombo("opencode-go", "mimo-v2.5", [
      { name: "inner-combo", models: ["ocg/mimo-v2.5"] },
      { name: "outer-combo", models: ["inner-combo"] },
    ]);
    const outer = models.find((model) => model.id === "outer-combo");

    expect(outer).toMatchObject({
      context_length: 180000,
      max_completion_tokens: 16000,
      capabilities: { contextWindow: 180000, maxOutput: 16000 },
    });
  });

  it("publishes Devin CLI's 200k limit for a dv combo seat", async () => {
    const models = await modelsWithCombo("devin-cli", "gpt-5.5-high", [
      { name: "devin-combo", models: ["dv/gpt-5.5-high"] },
    ]);
    const combo = models.find((model) => model.id === "devin-combo");

    expect(combo).toMatchObject({
      context_length: 200000,
      capabilities: { contextWindow: 200000 },
    });
  });
});
