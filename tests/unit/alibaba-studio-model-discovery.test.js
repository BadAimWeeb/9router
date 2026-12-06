import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connectionStore = vi.hoisted(() => ({ getProviderConnectionById: vi.fn() }));
vi.mock("@/models", () => connectionStore);
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => fetch(...args) }));

const { GET, clearProviderModelListCache } = await import("@/app/api/providers/[id]/models/route.js");

const connection = {
  id: "alibaba-studio",
  provider: "alims-intl",
  apiKey: "test-key",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

let testKey = 0;

async function fetchModels(payload) {
  connectionStore.getProviderConnectionById.mockResolvedValue({ ...connection, apiKey: `${connection.apiKey}-${++testKey}` });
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

it.each([
  ["alicode", "https://coding.dashscope.aliyuncs.com/v1/models"],
  ["alicode-intl", "https://coding-intl.dashscope.aliyuncs.com/v1/models"],
  ["alims-intl", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models"],
  ["alitp-intl", "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/models"],
])("refreshes %s on demand and preserves the last live catalog on failure", async (provider, url) => {
  const apiKey = `test-${provider}`;
  connectionStore.getProviderConnectionById.mockResolvedValue({ ...connection, provider, apiKey });
  const upstream = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: "qwen-current" }, { id: "text-embedding-v4" }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "qwen-next", context_length: 64000 }] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", upstream);
  const request = async (refresh = "") => (await GET(new Request(`http://localhost/api/providers/test/models${refresh}`), {
    params: { id: connection.id },
  })).json();
  expect((await request()).models.map(({ id }) => id)).toEqual(["qwen-current"]);
  expect((await request()).models.map(({ id }) => id)).toEqual(["qwen-current"]);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0]).toMatchObject([url, { headers: { Authorization: `Bearer ${apiKey}` }, redirect: "error" }, expect.anything()]);
  expect((await request("?refresh=1")).models[0]).toMatchObject({ id: "qwen-next", detectedContextLength: 64000 });
  expect(await request("?refresh=1")).toMatchObject({ models: [{ id: "qwen-next" }], warning: expect.any(String) });
});
