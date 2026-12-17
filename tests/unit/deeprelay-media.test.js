import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  network: vi.fn(),
  saveUsage: vi.fn(),
  resources: new Map(),
  receipts: new Set(),
  connection: { id: "deeprelay-connection", provider: "deeprelay", isActive: true, authType: "apikey", apiKey: "upstream-key" },
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fixture.network }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({}),
  getProviderConnectionById: async () => fixture.connection,
  getComboByName: async () => null,
  getModelAliases: async () => ({}),
  getProviderNodes: async () => [],
}));
vi.mock("@/lib/db/index.js", () => ({
  getApiKeyByKey: async key => ["owner", "other"].includes(key) ? { id: key, key, isActive: true } : null,
  getProviderConnectionById: async () => fixture.connection,
}));
vi.mock("@/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({ get: async () => null, getAll: async () => ({}) }) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({}) }));
vi.mock("@/lib/db/repos/asyncResourcesRepo.js", () => ({
  insertAsyncResource: async row => {
    const id = "video_9r_local";
    const resource = { ...row, id };
    fixture.resources.set(`${row.keyId}:${id}`, resource);
    return resource;
  },
  readAsyncResource: async (key, _kind, id) => fixture.resources.get(`${key}:${id}`),
  hasAsyncUsageReceipt: async id => fixture.receipts.has(id),
}));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: fixture.saveUsage }));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: async () => ({ ...fixture.connection, connectionId: fixture.connection.id }),
  clearAccountError: async () => {},
  markAccountUnavailable: async () => ({ shouldFallback: false }),
  extractApiKey: request => request.headers.get("Authorization")?.slice(7),
  isValidApiKey: async () => true,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials,
  updateProviderCredentials: async () => {},
}));

import { handleImageGenerationCore } from "open-sse/handlers/imageGenerationCore.js";
import { handleEmbeddingsCore } from "open-sse/handlers/embeddingsCore.js";
import { POST as createVideo } from "@/app/api/v1/videos/generations/route.js";
import { GET as pollVideo } from "@/app/api/v1/videos/[id]/route.js";
import { GET as downloadVideo } from "@/app/api/v1/videos/[id]/content/route.js";

const root = "https://api.deeprelay.ai/v1";
const local = "http://localhost/v1/videos";
const localId = "video_9r_local";
const metadata = { params: Promise.resolve({ id: localId }) };
const request = (url, key = "owner") => new Request(url, { headers: { Authorization: `Bearer ${key}` } });
const submit = (body, key = "owner") => createVideo(new Request(`${local}/generations`, {
  method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": "clip-1" },
  body: JSON.stringify(body),
}));

beforeEach(() => {
  fixture.network.mockReset();
  fixture.saveUsage.mockReset();
  fixture.saveUsage.mockImplementation(async ({ asyncReceipt }) => { if (asyncReceipt) fixture.receipts.add(asyncReceipt); });
  fixture.resources.clear();
  fixture.receipts.clear();
  vi.stubGlobal("fetch", fixture.network);
});
afterEach(() => vi.unstubAllGlobals());

it("generates base64 images using only the DeepRelay request fields", async () => {
  const image = { created: 1, data: [{ b64_json: "aW1hZ2U=" }], usage: { image_count: 1 } };
  fixture.network.mockResolvedValueOnce(Response.json(image));
  const result = await handleImageGenerationCore({
    modelInfo: { provider: "deeprelay", model: "seedream-5.5" }, credentials: fixture.connection,
    body: { prompt: "An origami boat", size: "1024x1024", response_format: "b64_json", quality: "high" },
  });
  const [url, init] = fixture.network.mock.lastCall;
  expect(url).toBe(`${root}/images/generations`);
  expect(init.headers.Authorization).toBe("Bearer upstream-key");
  expect(JSON.parse(init.body)).toEqual({ model: "deeprelay/seedream-5.5", prompt: "An origami boat", size: "1024x1024", response_format: "b64_json" });
  expect(await result.response.json()).toEqual(image);
});

it("embeds multiple inputs without doubling the upstream namespace", async () => {
  const embeddings = { object: "list", data: [{ index: 0, embedding: [0.1] }, { index: 1, embedding: [0.2] }], usage: { prompt_tokens: 4, total_tokens: 4 } };
  fixture.network.mockResolvedValueOnce(Response.json(embeddings));
  const result = await handleEmbeddingsCore({
    modelInfo: { provider: "deeprelay", model: "deeprelay/qwen3-embedding-8b" }, credentials: fixture.connection,
    body: { input: ["first", "second"], dimensions: 1 },
  });
  const [url, init] = fixture.network.mock.lastCall;
  expect(url).toBe(`${root}/embeddings`);
  expect(JSON.parse(init.body)).toEqual({ model: "deeprelay/qwen3-embedding-8b", input: ["first", "second"], encoding_format: "float", dimensions: 1 });
  expect(await result.response.json()).toEqual(embeddings);
  expect(result.usage.prompt_tokens).toBe(4);
});

it("creates, settles and streams a video only for its submitting key", async () => {
  fixture.network
    .mockResolvedValueOnce(Response.json({ id: "vid_upstream", status: "queued" }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ id: "vid_upstream", status: "completed", cost_cents: 49 }))
    .mockResolvedValueOnce(new Response(Uint8Array.of(0, 255, 16), { headers: { "Content-Type": "video/mp4" } }));
  const created = await submit({ model: "dr/seedance-2.0", prompt: "A boat sailing", duration: "5", input_reference: "https://example.com/boat.png" });
  expect(created.status).toBe(202);
  expect(await created.json()).toMatchObject({ id: localId, request_id: localId, status: "queued", model: "dr/seedance-2.0" });
  const [url, init] = fixture.network.mock.calls[0];
  expect(url).toBe(`${root}/videos`);
  expect(init.headers["Idempotency-Key"]).not.toBe("clip-1");
  expect(JSON.parse(init.body)).toEqual({ model: "deeprelay/seedance-2.0", prompt: "A boat sailing", seconds: 5, input_reference: "https://example.com/boat.png" });

  expect((await pollVideo(request(`${local}/${localId}`, "other"), metadata)).status).toBe(404);
  expect((await downloadVideo(request(`${local}/${localId}/content`), metadata)).status).toBe(404);
  expect(fixture.network).toHaveBeenCalledTimes(1);
  expect(fixture.saveUsage).not.toHaveBeenCalled();

  const polled = await pollVideo(request(`${local}/${localId}`), metadata);
  expect(await polled.json()).toEqual({
    id: localId, request_id: localId, status: "completed", model: "dr/seedance-2.0",
    video: { url: `/v1/videos/${localId}/content?index=0` },
  });
  expect(fixture.network.mock.calls[1][0]).toBe(`${root}/videos/vid_upstream`);
  expect(fixture.saveUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    apiKey: "owner", connectionId: fixture.connection.id, asyncReceipt: localId, tokens: expect.objectContaining({ cost: 0.49, cost_source: "upstream" }),
  }));
  const content = await downloadVideo(request(`${local}/${localId}/content`), metadata);
  expect(content.headers.get("Content-Type")).toBe("video/mp4");
  expect([...new Uint8Array(await content.arrayBuffer())]).toEqual([0, 255, 16]);
  expect(fixture.network.mock.calls[2][0]).toBe(`${root}/videos/vid_upstream/content`);
  expect(fixture.network.mock.calls[2][1].headers.Authorization).toBe("Bearer upstream-key");
});

it("does not submit invalid DeepRelay video requests to the provider", async () => {
  const model = "dr/seedance-2.0";
  expect((await submit({ model, prompt: "a boat" }, "unknown")).status).toBe(401);
  expect((await submit({ model, prompt: "a boat", last_frame: "https://example.com/last.png" })).status).toBe(400);
  expect((await submit({ model, prompt: "a boat", seconds: 0 })).status).toBe(400);
  expect(fixture.network).not.toHaveBeenCalled();
});
