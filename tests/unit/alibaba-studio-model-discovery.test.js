import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connectionStore = vi.hoisted(() => ({ getProviderConnectionById: vi.fn() }));
vi.mock("@/models", () => connectionStore);

const { GET, clearProviderModelListCache } = await import("@/app/api/providers/[id]/models/route.js");

const connection = {
  id: "alibaba-studio",
  provider: "alims-intl",
  apiKey: "test-key",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

async function fetchModels(payload) {
  connectionStore.getProviderConnectionById.mockResolvedValue(connection);
  const upstream = vi.fn(async () => Response.json(payload));
  vi.stubGlobal("fetch", upstream);
  const response = await GET(new Request("http://localhost/api/providers/alibaba-studio/models"), {
    params: Promise.resolve({ id: connection.id }),
  });
  expect(response.status).toBe(200);
  return { body: await response.json(), upstream };
}

beforeEach(() => {
  clearProviderModelListCache();
  connectionStore.getProviderConnectionById.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Alibaba Studio model discovery", () => {
  it("reads the compatible-mode data envelope", async () => {
    const { body } = await fetchModels({ data: [{ id: "qwen-plus", context_length: 131072 }] });
    expect(body.models[0]).toMatchObject({ id: "qwen-plus", detectedContextLength: 131072 });
  });

  it("reads Studio output.models and nested model_info context", async () => {
    const { body } = await fetchModels({
      output: { models: [{ model: "qwen3-max", display_name: "Qwen3 Max", model_info: { context_window: 262144 } }] },
    });
    expect(body.models[0]).toMatchObject({ model: "qwen3-max", display_name: "Qwen3 Max", detectedContextLength: 262144 });
  });
});
