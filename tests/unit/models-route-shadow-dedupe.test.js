// A custom-model row created before a model existed in the registry (dashboard
// "add custom model") stores thin caps — {vision, reasoning}, no contextWindow —
// under the UI alias (`ocg|claude-haiku-5-5|llm`). Once the registry gains the
// model, /api/models lists the real entry (fullModel opencode-go/…) AND the
// custom shadow (fullModel ocg/…), both with routedModel ocg/claude-haiku-5-5.
// The client's useModelCaps builds byFull[routedModel] last-write-wins, so the
// shadow (resolved via the alias `ocg`, which misses the provider-scoped 1M
// entry and falls back to *claude*haiku* → 200k/64k) overwrote the real 1M/128k
// caps and dragged every combo containing the seat down to 200k.
//
// Two behaviors pinned here (drive the route handler with mocked repos):
// 1. a custom row whose providerAlias/id collides with a listed routedModel is
//    dropped (read-time filter; the kv row itself is untouched);
// 2. surviving custom rows resolve caps through the provider id, not the alias.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/models", () => ({
  getModelAliases: vi.fn(async () => ({})),
  addCustomModel: vi.fn(),
  updateCustomModelDisplayName: vi.fn(),
  deleteCustomModel: vi.fn(),
  setModelAlias: vi.fn(),
  getCustomModels: vi.fn(async () => []),
  getModelDisplayNames: vi.fn(async () => ({})),
}));
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => ({})),
}));

import { GET } from "@/app/api/models/route.js";
import { POST } from "@/app/api/models/custom/route.js";
import { addCustomModel, getCustomModels } from "@/models";

function jsonRes(obj) {
  return { json: async () => obj };
}

// The registry list comes from AI_MODELS (static import) — real registry, so
// opencode-go/claude-haiku-5-5 is listed and any ocg/ custom shadow collides.
async function fetchModels() {
  const res = await GET();
  const body = await res.json();
  return body.models || [];
}

beforeEach(() => {
  vi.mocked(getCustomModels).mockClear();
});

describe("/api/models — custom-model shadow dedupe", () => {
  it("excludes dedicated models even when old chat suggestions were saved under either provider key", async () => {
    const ids = ["jev-1.14", "gemini-decision-1", "gpt-6-luna-decision", "text-embedding-3-small"];
    vi.mocked(getCustomModels).mockResolvedValueOnce(ids.map((id, i) => ({
      providerAlias: i % 2 ? "ocg" : "opencode-go", id, type: "llm",
    })));
    const models = await fetchModels();
    expect(models.some((m) => m.routedModel === "ocg/claude-haiku-5-5")).toBe(true);
    expect(models.filter((m) => ["ocg", "opencode-go"].includes(m.provider) && ids.includes(m.model))).toEqual([]);
  });

  it("rejects a manual chat shadow but accepts registration in its dedicated kind", async () => {
    const save = (type) => POST({ json: async () => ({ providerAlias: "ocg", id: "gemini-decision-1", type }) });
    expect((await save("llm")).status).toBe(400);
    expect(addCustomModel).not.toHaveBeenCalled();
    expect((await save("systemone")).status).toBe(200);
    expect(addCustomModel).toHaveBeenCalledWith(expect.objectContaining({ type: "systemone", id: "gemini-decision-1" }));
  });

  it("drops the ocg/claude-haiku-5-5 shadow and keeps the 1M registry entry", async () => {
    vi.mocked(getCustomModels).mockResolvedValueOnce([
      { providerAlias: "ocg", id: "claude-haiku-5-5", type: "llm", name: "claude-haiku-5-5", caps: { vision: true, reasoning: true } },
    ]);

    const models = await fetchModels();
    const routed = models.filter((m) => m.routedModel === "ocg/claude-haiku-5-5" || m.fullModel === "opencode-go/claude-haiku-5-5");

    expect(routed).toHaveLength(1);
    expect(routed[0].fullModel).toBe("opencode-go/claude-haiku-5-5");
    expect(routed[0].caps.contextWindow).toBe(1000000);
    expect(routed[0].caps.maxOutput).toBe(128000);
  });

  it("keeps non-colliding custom rows and resolves their caps by provider id", async () => {
    vi.mocked(getCustomModels).mockResolvedValueOnce([
      // does not collide: registry has no such id under a routed alias
      { providerAlias: "cmc", id: "some-totally-custom-model", type: "llm", name: "x", caps: {} },
    ]);

    const models = await fetchModels();
    const kept = models.find((m) => m.fullModel === "cmc/some-totally-custom-model");
    expect(kept).toBeDefined();
    // `cmc` maps to commandcode; the commandcode branch (1M/200k for unlisted
    // models, matching the gateway's actual cap) must fire — an alias lookup
    // would miss it entirely and fall to the 200k context floor.
    expect(kept.caps.contextWindow).toBe(1000000);
    expect(kept.caps.maxOutput).toBe(200000);
  });
});
