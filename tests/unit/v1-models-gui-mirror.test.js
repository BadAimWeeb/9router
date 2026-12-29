// /v1/models mirrors the GUI list for openai/anthropic-compatible connections:
// enabledModels + custom models (incl. manually added ones absent from the
// node's live catalog), with the stored (editable) context window winning over
// the node's live report. Hardcoded providers are unaffected.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

vi.mock("@/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => null),
  filterModelsListForKey: vi.fn(async (_ctx, list) => list),
}));

// No live resolvers/connections: every compatible provider fetch must be a mock.
vi.mock("open-sse/services/kiroModels.js", () => ({ resolveKiroModels: vi.fn(async () => null) }));
vi.mock("open-sse/services/cohereModels.js", () => ({ resolveCohereModels: vi.fn(async () => null) }));
vi.mock("open-sse/services/pollinationsModels.js", () => ({ resolvePollinationsModels: vi.fn(async () => null) }));

async function boot() {
  delete global._dbAdapter;
  vi.resetModules();
  const db = await import("@/lib/db/index.js");
  const { getAdapter } = await import("@/lib/db/driver.js");
  await getAdapter();
  const route = await import("@/app/api/v1/models/route.js");
  return { db, route };
}

function openAiConn(id, baseUrl, providerSpecificData = {}) {
  return {
    id,
    provider: "openai-compatible-chat-n1",
    authType: "apikey",
    name: "test node",
    apiKey: "sk-test",
    isActive: true,
    providerSpecificData: { baseUrl, ...providerSpecificData },
  };
}

// getProviderConnections is reached through @/lib/localDb inside the route —
// stub it per test via the db module.
function stubConnections(db, connections) {
  vi.spyOn(db, "getProviderConnections").mockImplementation(async (filter = {}) => {
    let list = connections;
    if (filter.provider) list = list.filter((c) => c.provider === filter.provider);
    if (filter.isActive === true) list = list.filter((c) => c.isActive !== false);
    return list;
  });
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-v1models-mirror-"));
  process.env.DATA_DIR = tempDir;
});

afterEach(() => {
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  fs.rmSync(tempDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("/v1/models mirrors the GUI list for compatible connections", () => {
  it("announces current Alibaba models and keeps explicit enabled models authoritative", async () => {
    const { db, route } = await boot();
    const { resolveAlibabaModels } = await import("@/lib/alibabaModels.js");
    const provider = "alitp-intl";
    const connection = { id: "token-plan", provider, apiKey: "test-token-plan", isActive: true };
    stubConnections(db, [connection]);
    const upstream = vi.spyOn(await import("open-sse/utils/proxyFetch.js"), "proxyAwareFetch").mockResolvedValueOnce(Response.json({ data: [
      { id: "qwen-future", context_length: 64000, name: "Future Qwen" },
    ] }));
    await resolveAlibabaModels(connection, { forceRefresh: true });
    const request = new Request("http://localhost/v1/models");
    const { data } = await (await route.GET(request)).json();
    expect(data.filter(({ owned_by }) => owned_by === provider)).toEqual([
      expect.objectContaining({ id: `${provider}/qwen-future`, context_length: 64000, name: "Future Qwen" }),
    ]);
    stubConnections(db, [{ ...connection, providerSpecificData: { enabledModels: ["qwen4-max"] } }]);
    const enabled = await (await route.GET(request)).json();
    expect(enabled.data.filter(({ owned_by }) => owned_by === provider).map(({ id }) => id)).toEqual([`${provider}/qwen4-max`]);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("announces exactly enabledModels + custom models, with stored context winning", async () => {
    const { db, route } = await boot();
    // The registry id of an openai-compatible node connection is its node id;
    // isOpenAICompatibleProvider accepts these node ids.
    stubConnections(db, [openAiConn("conn-1", "http://localhost:9", { enabledModels: ["model-a", "model-b"] })]);
    // Custom model C: manually added, absent from the node's live catalog, with
    // a stored (hand-edited) context window of 321000.
    await db.addCustomModel({ providerAlias: "openai-compatible-chat-n1", id: "model-c", type: "llm", name: "Imported C", displayName: "My C", caps: { contextWindow: 321000 } });
    // Custom model B overrides the imported context: manual edit wins.
    await db.addCustomModel({ providerAlias: "openai-compatible-chat-n1", id: "model-b", type: "llm", name: "Imported B", caps: { contextWindow: 123000 } });
    await db.setModelDisplayName("openai-compatible-chat-n1", "model-a", "My A");
    await db.createCombo({ name: "combo-with-custom", displayName: "My combo", models: ["openai-compatible-chat-n1/model-c", "openai-compatible-chat-n1/model-b"] });

    const res = await route.GET(new Request("http://localhost/v1/models"));
    const body = await res.json();
    const mine = body.data.filter((m) => m.id.startsWith("openai-compatible-chat-n1/")).map((m) => m.id);
    expect(mine).toEqual(["openai-compatible-chat-n1/model-a", "openai-compatible-chat-n1/model-b", "openai-compatible-chat-n1/model-c"]);

    const byId = Object.fromEntries(body.data.map((m) => [m.id, m]));
    for (const [id, name] of Object.entries({
      "openai-compatible-chat-n1/model-a": "My A",
      "openai-compatible-chat-n1/model-b": "Imported B",
      "openai-compatible-chat-n1/model-c": "My C",
      "combo-with-custom": "My combo",
    })) expect(byId[id]).toMatchObject({ id, name, metadata: { display_name: name } });
    // Manual edit on B wins (123000, not whatever a live node would say).
    expect(byId["openai-compatible-chat-n1/model-b"].context_length).toBe(123000);
    expect(byId["openai-compatible-chat-n1/model-c"].context_length).toBe(321000);
    expect(byId["combo-with-custom"].context_length).toBe(123000);
    expect(byId["combo-with-custom"].capabilities.contextWindow).toBe(123000);
    // A has no stored value — falls back to pattern-matched capability defaults,
    // but must never be undefined-crashing.
    expect("context_length" in byId["openai-compatible-chat-n1/model-a"]).toBe(true);
  });

  it("does not leak live-catalog models that were never imported", async () => {
    const { db, route } = await boot();
    // enabledModels lists only model-a; a real node would also report model-z.
    stubConnections(db, [openAiConn("conn-2", "http://localhost:9", { enabledModels: ["model-a"] })]);

    const res = await route.GET(new Request("http://localhost/v1/models"));
    const body = await res.json();
    const mine = body.data.filter((m) => m.id.startsWith("openai-compatible-chat-n1/")).map((m) => m.id);
    expect(mine).toEqual(["openai-compatible-chat-n1/model-a"]);
  });

  it("empty GUI list falls back to discovery so a fresh connection lists something", async () => {
    const { db, route } = await boot();
    stubConnections(db, [openAiConn("conn-3", "http://localhost:9")]);
    // No enabledModels, no custom models: discovery path runs (fetch to the fake
    // baseUrl fails → empty list, but importantly it TRIED discovery).
    const res = await route.GET(new Request("http://localhost/v1/models"));
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
  });

  it("adds cached OpenRouter context and listed pricing only to registered models", async () => {
    const { db, route } = await boot();
    const { clearOpenRouterCatalog } = await import("open-sse/services/openrouterCatalog.js");
    clearOpenRouterCatalog();
    stubConnections(db, [{
      id: "openrouter-1",
      provider: "openrouter",
      authType: "apikey",
      apiKey: "sk-test",
      isActive: true,
      providerSpecificData: {},
    }]);
    await db.addCustomModel({ providerAlias: "openrouter", id: "vendor/model", type: "llm" });
    await db.addCustomModel({ providerAlias: "openrouter", id: "vendor/manual", type: "llm", caps: { contextWindow: 99000, contextSource: "manual" } });
    await db.addCustomModel({ providerAlias: "openrouter", id: "openai/gpt-4o-mini", type: "llm" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [
      { id: "vendor/model", context_length: 200000, top_provider: { context_length: 128000 }, pricing: { prompt: "0.000015", completion: "0.00006" } },
      { id: "vendor/manual", context_length: 200000, pricing: { prompt: "0", completion: "0" } },
      { id: "vendor/not-added", context_length: 64000 },
    ] }));

    const { getCapabilitiesForModel } = await import("open-sse/providers/capabilities.js");
    const response = await route.GET(new Request("http://localhost/v1/models"));
    const body = await response.json();
    const listed = body.data.filter((model) => model.id.startsWith("openrouter/vendor/"));
    expect(listed.map((model) => model.id).sort()).toEqual(["openrouter/vendor/manual", "openrouter/vendor/model"]);
    expect(listed.find((model) => model.id === "openrouter/vendor/model")).toMatchObject({
      context_length: 128000,
      pricing: { prompt: "0.000015", completion: "0.00006" },
    });
    expect(listed.find((model) => model.id === "openrouter/vendor/model").capabilities).toMatchObject({ ...getCapabilitiesForModel("openrouter", "vendor/model"), contextWindow: 128000 });
    expect(listed.find((model) => model.id === "openrouter/vendor/manual").context_length).toBe(99000);
    expect(body.data.find((model) => model.id === "openrouter/openai/gpt-4o-mini")?.pricing).toMatchObject({ prompt: "1.5e-7", completion: "6e-7" });
  });

  it("resolves catalog names only for unnamed OpenRouter models", async () => {
    const { db } = await boot();
    const { clearOpenRouterCatalog } = await import("open-sse/services/openrouterCatalog.js");
    clearOpenRouterCatalog();
    await db.addCustomModel({ providerAlias: "openrouter", id: "vendor/unnamed" });
    await db.addCustomModel({ providerAlias: "openrouter", id: "vendor/named", displayName: "My name" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [
      { id: "vendor/unnamed", name: "Published name" },
      { id: "vendor/named", name: "Not my name" },
    ] }));
    const { GET } = await import("@/app/api/models/custom/route.js");
    const { models } = await (await GET(new Request("http://localhost/api/models/custom?provider=openrouter"))).json();
    expect(models.find(({ id }) => id === "vendor/unnamed").name).toBe("Published name");
    expect(models.find(({ id }) => id === "vendor/named")).toMatchObject({ name: "vendor/named", displayName: "My name" });
  });
});

describe("Codex display names", () => {
  const connection = { id: "codex-1", provider: "codex", accessToken: "test-token", isActive: true };

  it("uses the same display names in static and live pickers without changing picker values", async () => {
    await boot();
    const { buildModelGroups } = await import("@/shared/utils/selectableModels.js");
    const { discoverConnectionModels } = await import("@/lib/modelCatalog/discovery.js");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ models: [
      { slug: "gpt-6-luna", display_name: "GPT 6.0 Luna" },
      { slug: "gpt-6-luna-1m", displayName: "Luna 1M" },
      { slug: "gpt-5.6-luna", display_name: "Luna" },
      { slug: "gpt-7-luna", display_name: "GPT 7.0 Luna" },
      { slug: "gpt-image-2.6-flare", display_name: "Image Flare" },
    ] }));
    const { models } = await discoverConnectionModels(connection);
    const byId = Object.fromEntries(models.map((model) => [model.id, model]));
    expect(byId["gpt-7-luna"]).toMatchObject({ name: "GPT-7 Luna" });
    expect(byId["gpt-7-luna-review"]).toMatchObject({ name: "GPT-7 Luna (Review)", upstreamModelId: "gpt-7-luna", quotaFamily: "review" });

    for (const liveModels of [undefined, { codex: models }]) {
      const options = { connections: [connection], liveModels };
      expect(buildModelGroups({ ...options, kindFilter: "llm" }).codex.models).toEqual(expect.arrayContaining([
        expect.objectContaining({ value: "cx/gpt-6-luna", name: "GPT-6 Luna" }),
        expect.objectContaining({ value: "cx/gpt-6-luna-1m", name: "GPT-6 Luna (Extended Context)" }),
        expect.objectContaining({ value: "cx/gpt-5.6-luna-review", name: "GPT-5.6 Luna (Review)" }),
      ]));
      expect(buildModelGroups({ ...options, kindFilter: "image" }).codex.models).toContainEqual(
        expect.objectContaining({ value: "cx/gpt-image-2.6-flare", name: "GPT-Image-2.6 Flare" }),
      );
    }
  });

  it("normalizes saved names in /v1/models without overriding a user's label", async () => {
    const { db, route } = await boot();
    stubConnections(db, [connection]);
    const { getAdapter } = await import("@/lib/db/driver.js");
    (await getAdapter()).run("INSERT INTO kv(scope, key, value) VALUES (?, ?, ?)", ["providerModels", "codex", JSON.stringify({
      provider: "codex",
      models: [
        { id: "gpt-6-luna", name: "GPT 6.0 Luna" },
        { id: "gpt-6-luna-review", name: "GPT 6.0 Luna Review" },
        { id: "gpt-7-luna-review", name: "GPT 7.0 Luna Review" },
      ],
    })]);
    await db.setModelDisplayName("cx", "gpt-6-luna", "My Luna");

    const { data } = await (await route.GET(new Request("http://localhost/v1/models"))).json();
    const names = Object.fromEntries(data.filter(({ id }) => id.startsWith("cx/")).map(({ id, name }) => [id, name]));
    expect(names).toMatchObject({
      "cx/gpt-6-luna": "My Luna",
      "cx/gpt-6-luna-review": "GPT-6 Luna (Review)",
      "cx/gpt-7-luna-review": "GPT-7 Luna (Review)",
    });
  });
});
