import { describe, expect, it, vi } from "vitest";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";

const fsMock = vi.hoisted(() => ({
  store: null,
  readFile: vi.fn(async () => {
    if (fsMock.store === null) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return fsMock.store;
  }),
  writeFile: vi.fn(async (_p, content) => { fsMock.store = content; }),
  mkdir: vi.fn(async () => {}),
  access: vi.fn(async () => {}),
}));

vi.mock("fs/promises", () => ({ default: fsMock, ...fsMock }));
vi.mock("../../src/app/api/cli-tools/resolveApiKey.js", () => ({
  resolveCliApiKey: vi.fn(async () => "test-key"),
}));

const { POST } = await import("../../src/app/api/cli-tools/opencode-settings/route.js");

const post = (body) => POST({ json: async () => body });
const written = () => JSON.parse(fsMock.store).provider["9router"].models;

describe("opencode-settings POST effort variants", () => {
  it("writes variants from the levels 9Router offers for the model", async () => {
    fsMock.store = null;
    await post({ baseUrl: "http://localhost:20128", models: ["cc/claude-haiku-5-5"] });
    const levels = getThinkingLevels("claude", "claude-haiku-5-5");
    expect(Object.keys(written()["cc/claude-haiku-5-5"].variants)).toEqual(levels);
    expect(written()["cc/claude-haiku-5-5"].variants.high).toEqual({ reasoningEffort: "high" });
  });

  it("keeps variants the user already customized", async () => {
    const custom = { low: { reasoningEffort: "low" } };
    fsMock.store = JSON.stringify({
      provider: { "9router": { npm: "@ai-sdk/openai-compatible", options: {}, models: { "cc/claude-haiku-5-5": { name: "x", variants: custom } } } },
    });
    await post({ baseUrl: "http://localhost:20128", models: ["cc/claude-haiku-5-5"] });
    expect(written()["cc/claude-haiku-5-5"].variants).toEqual(custom);
  });
});

describe("opencode-settings POST model selection", () => {
  const oldModel = "cx/gpt-5.2";
  const retainedModel = "cc/claude-haiku-5-5";
  const newModel = "cx/gpt-5.3-codex";
  const variants = { low: { reasoningEffort: "custom-low" } };
  const baseUrl = "http://localhost:20128";

  const seed = () => {
    fsMock.store = JSON.stringify({
      model: `9router/${oldModel}`,
      provider: { "9router": { options: { timeout: 180000 }, models: { [oldModel]: {}, [retainedModel]: { variants } } } },
    });
  };

  it("replaces the selection without losing configured options or retained variants", async () => {
    seed();
    const response = await post({ baseUrl, models: [retainedModel, newModel], activeModel: newModel, replaceModels: true });
    expect(response.ok).toBe(true);
    const config = JSON.parse(fsMock.store);
    expect(Object.keys(written()).sort()).toEqual([retainedModel, newModel].sort());
    expect(written()[retainedModel].variants).toEqual(variants);
    expect(config.provider["9router"].options.timeout).toBe(180000);
    expect(config.model).toBe(`9router/${newModel}`);
  });

  it("continues to merge models for callers that do not opt in", async () => {
    seed();
    await post({ baseUrl, models: [newModel] });
    expect(Object.keys(written()).sort()).toEqual([oldModel, retainedModel, newModel].sort());
  });
});
