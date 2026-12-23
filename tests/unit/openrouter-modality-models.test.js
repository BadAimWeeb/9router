import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readOpenRouterCapabilities } from "../../open-sse/services/openrouterCapabilities.js";
import { clearProviderModelListCache, withModelCapabilities } from "../../src/lib/modelCatalog/discovery.js";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-openrouter-modalities-"));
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

describe("OpenRouter catalog modalities", () => {
  it("derives vision, reasoning and STT kind from catalog metadata", () => {
    expect(readOpenRouterCapabilities({
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning", "include_reasoning"],
    })).toEqual({ vision: true, reasoning: true, kind: "llm" });
    expect(readOpenRouterCapabilities({
      architecture: { input_modalities: ["text", "audio"], output_modalities: ["text"] },
      supported_parameters: ["include_reasoning"],
    })).toEqual({ vision: false, reasoning: false, kind: "llm" });
    expect(readOpenRouterCapabilities({
      architecture: { input_modalities: ["audio"], output_modalities: ["transcription"] },
      supported_parameters: ["include_reasoning"],
    })).toEqual({ vision: false, reasoning: false, kind: "stt" });
  });

  it("normalizes name, vision and reasoning without heuristic defaults", () => {
    const [model] = withModelCapabilities("openrouter", [{
      id: "vendor/custom-vision",
      display_name: "Readable Vision Model",
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["reasoning"],
    }]);
    expect(model).toMatchObject({ name: "Readable Vision Model", isVL: true, isReasoning: true, kind: "llm" });
  });
});

describe("dedicated non-chat discovery", () => {
  it("uses dedicated STT and rerank catalogs without mixing them into chat", async () => {
    const route = await import("@/app/api/providers/[id]/models/route.js");
    clearProviderModelListCache();
    const connection = { id: "or-transcription", provider: "openrouter", apiKey: "test", updatedAt: "1" };
    const connectionSpy = vi.spyOn(db, "getProviderConnectionById").mockResolvedValue(connection);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => Response.json({
      data: String(url).includes("/audio/transcriptions/models") ? [{ id: "vendor/transcriber", name: "Readable Transcriber" }]
        : String(url).includes("/rerank/models") ? [{ id: "vendor/ranker", name: "Readable Reranker" }]
          : [{ id: "vendor/chat", name: "Chat Model" }, { id: "vendor/ranker", endpoints: ["/api/v1/rerank"] }],
    }));
    try {
      const params = Promise.resolve({ id: connection.id });
      const general = await (await route.GET(new Request(`http://localhost/api/providers/${connection.id}/models`), { params })).json();
      const stt = await (await route.GET(new Request(`http://localhost/api/providers/${connection.id}/models?kind=stt`), { params })).json();
      const rerank = await (await route.GET(new Request(`http://localhost/api/providers/${connection.id}/models?kind=rerank`), { params })).json();
      expect(general.models.map((model) => model.id)).toEqual(["vendor/chat"]);
      expect(stt.models).toEqual([
        expect.objectContaining({ id: "vendor/transcriber", name: "Readable Transcriber", kind: "stt" }),
      ]);
      expect(rerank.models).toEqual([expect.objectContaining({ id: "vendor/ranker", name: "Readable Reranker", kind: "rerank" })]);
      expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
        "https://openrouter.ai/api/v1/models?output_modalities=all",
        "https://openrouter.ai/api/v1/audio/transcriptions/models",
        "https://openrouter.ai/api/v1/rerank/models",
      ]);
    } finally {
      connectionSpy.mockRestore();
      fetchSpy.mockRestore();
      const { clearOpenRouterCatalog } = await import("open-sse/services/openrouterCatalog.js");
      clearOpenRouterCatalog();
    }
  });
});

describe("selected model metadata persistence", () => {
  it("saves fetched names and vision/reasoning toggles on LLM rows", async () => {
    const route = await import("@/app/api/models/custom/route.js");
    const [model] = withModelCapabilities("openrouter", [{
      id: "vendor/custom-vision",
      name: "Readable Vision Model",
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["reasoning"],
    }]);
    const response = await route.POST(new Request("http://localhost/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerAlias: "openrouter",
        id: model.id,
        type: "llm",
        name: model.name,
        caps: { vision: model.isVL, reasoning: model.isReasoning },
      }),
    }));
    expect(response.status).toBe(200);
    expect((await db.getCustomModels()).find((row) => row.id === model.id)).toMatchObject({
      type: "llm",
      name: "Readable Vision Model",
      caps: { vision: true, reasoning: true },
    });
  });

  it("keeps the fetched name on an STT row without requiring LLM caps", async () => {
    const route = await import("@/app/api/models/custom/route.js");
    const stt = {
      id: "vendor/transcriber",
      name: "Readable Transcriber",
      architecture: { input_modalities: ["audio"], output_modalities: ["transcription"] },
    };
    const response = await route.POST(new Request("http://localhost/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerAlias: "openrouter", id: stt.id, type: "stt", name: stt.name, transport: "openrouter-transcription" }),
    }));
    expect(response.status).toBe(200);
    expect((await db.getCustomModels()).find((row) => row.id === stt.id)).toMatchObject({ type: "stt", name: "Readable Transcriber", transport: "openrouter-transcription" });
  });
});
