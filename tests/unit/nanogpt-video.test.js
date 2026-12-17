import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  network: vi.fn(),
  fetch: vi.fn(),
  auth: {
    getProviderCredentials: vi.fn(),
    markAccountUnavailable: vi.fn(async () => ({ shouldFallback: true, cooldownMs: 0 })),
    clearAccountError: vi.fn(async () => {}),
    extractApiKey: vi.fn(() => null),
    isValidApiKey: vi.fn(async () => true),
  },
  token: {
    checkAndRefreshToken: vi.fn(async (_p, creds) => creds),
    updateProviderCredentials: vi.fn(async () => {}),
  },
  usage: { saveRequestUsage: vi.fn(async () => {}) },
  connection: { id: "conn-nano", provider: "nanogpt-payg", isActive: true, authType: "apikey", apiKey: "nano-key" },
  resources: new Map(),
}));

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: local.network }));
vi.mock("@/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({ get: async () => null, getAll: async () => ({}), set: async () => {} }) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({}) }));
vi.mock("@/sse/services/auth.js", () => local.auth);
vi.mock("@/sse/services/tokenRefresh.js", () => local.token);
vi.mock("@/lib/usageDb.js", () => local.usage);
vi.mock("@/lib/db/index.js", () => ({
  getApiKeyByKey: async key => ["owner", "other"].includes(key) ? { id: key, key, isActive: true } : null,
  getProviderConnectionById: async id => id === local.connection.id ? local.connection : null,
}));
vi.mock("@/lib/db/repos/asyncResourcesRepo.js", () => ({
  insertAsyncResource: async row => {
    const id = "video_9r_fixture";
    local.resources.set(`${row.keyId}:${id}`, { id, ...row });
    return local.resources.get(`${row.keyId}:${id}`);
  },
  readAsyncResource: async (keyId, _kind, id) => local.resources.get(`${keyId}:${id}`),
}));
vi.mock("@/sse/utils/logger.js", () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false }),
  getProviderConnectionById: async (id) => (id === local.connection.id ? local.connection : null),
  getProviderConnections: async () => [local.connection],
  getComboByName: async () => null,
  getModelAliases: async () => ({}),
  getProviderNodes: async () => [],
}));

import { handleVideoProxyCore, getVideoConfig } from "open-sse/handlers/videoCore.js";
import { getVideoAdapter } from "open-sse/handlers/videoProviders/index.js";
import { handleVideoCreate, handleVideoGet } from "@/sse/handlers/videoGeneration.js";

const API = "https://api.nano-gpt.com/api";
const CATALOG = `${API}/v1/video-models?detailed=true`;
const VALIDATE = `${API}/v1/api-keys/current`;
const SUBMIT = `${API}/generate-video`;
const STATUS = `${API}/video/status`;
const MODELS = [{ id: "veo2-video", name: "Veo 2", category: "video", architecture: { output_modalities: ["video"] } }];

let keyState, created, submits, statusPayload, polls;

beforeEach(() => {
  local.resources.clear();
  globalThis._nanoGptMediaCatalog?.clear();
  for (const cache of Object.values(globalThis._nanoGptCatalog || {})) cache.snapshot = null;
  keyState = { status: "active", budget_diagnostics: { effective_billing_mode: "payg_only" } };
  created = {
    runId: "vid_abc123", id: "vid_abc123", status: "pending", model: "veo2-video",
    cost: 0.35, paymentSource: "USD", remainingBalance: 99.25, prechargeLabel: "hold",
  };
  statusPayload = { id: "vid_abc123", status: "completed", videoUrl: "https://cdn.example/v.mp4" };
  submits = [];
  polls = [];
  local.network.mockReset();
  local.fetch.mockReset();
  local.auth.getProviderCredentials.mockReset();
  local.auth.markAccountUnavailable.mockClear();
  local.auth.clearAccountError.mockClear();
  local.usage.saveRequestUsage.mockClear();
  local.token.checkAndRefreshToken.mockClear();
  local.network.mockImplementation(async (url, init) => {
    if (url === CATALOG) return Response.json({ data: MODELS });
    if (url === VALIDATE) return Response.json(keyState);
    return local.fetch(url, init);
  });
  local.fetch.mockImplementation(async (url, init = {}) => {
    if (url === SUBMIT) {
      submits.push({ url, init, body: JSON.parse(init.body) });
      return Response.json(created, { status: 202 });
    }
    if (url.startsWith(STATUS)) {
      polls.push({ url, init });
      return Response.json(statusPayload);
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });
});

afterEach(() => vi.unstubAllGlobals());

const coreCreate = (body, credentials = { apiKey: "nano-key" }) => {
  const usage = [];
  const promise = handleVideoProxyCore({
    provider: "nanogpt-payg", action: "generations", rawBody: JSON.stringify(body),
    contentType: "application/json", credentials,
    onUsage: (value) => usage.push(value),
  }).then((result) => ({ result, usage }));
  return promise;
};

describe("NanoGPT PAYG video adapter", () => {
  it("bills paygo, whitelists generation fields, validates first, hides account fields, and captures cost once", async () => {
    const { result, usage } = await coreCreate({
      model: "veo2-video", prompt: "a paper boat", duration: "8", aspect_ratio: "16:9",
      negative_prompt: "blur", seed: 7, referenceImages: ["https://example.com/a.png"],
      billing_mode: "subscription", provider: { only: ["x"] }, models: ["other"],
      remainingBalance: 1, paymentSource: "XNO",
    });

    expect(result.success).toBe(true);
    expect(result.response.status).toBe(202);
    expect(submits).toHaveLength(1);
    expect(submits[0].init.method).toBe("POST");
    expect(submits[0].init.headers.Authorization).toBe("Bearer nano-key");
    expect(submits[0].init.headers["Content-Type"]).toBe("application/json");
    expect(submits[0].body).toEqual({
      model: "veo2-video", prompt: "a paper boat", duration: "8", aspect_ratio: "16:9",
      negative_prompt: "blur", seed: 7, referenceImages: ["https://example.com/a.png"],
      billing_mode: "paygo",
    });
    const body = await result.response.json();
    expect(body).toEqual({ id: "vid_abc123", request_id: "vid_abc123", status: "pending", model: "veo2-video" });
    expect(JSON.stringify(body)).not.toMatch(/paymentSource|remainingBalance|prechargeLabel|cost/);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ cost: 0.35, cost_source: "upstream" });
  });

  it("does not persist a wallet-denominated cost (e.g. XNO) as USD", async () => {
    created = { ...created, cost: 0.35, paymentSource: "XNO" };
    const { result, usage } = await coreCreate({ model: "veo2-video", prompt: "a paper boat" });
    expect(result.success).toBe(true);
    expect(usage).toEqual([]);
    const body = await result.response.json();
    expect(JSON.stringify(body)).not.toMatch(/paymentSource|remainingBalance|prechargeLabel|cost|XNO/);
  });

  it("rejects a subscription-only key before dispatch", async () => {
    keyState = { status: "active", budget_diagnostics: { effective_billing_mode: "subscription_only" } };
    const { result } = await coreCreate({ model: "veo2-video", prompt: "a paper boat" });
    expect(result.success).toBe(false);
    expect(result.status).toBe(403);
    expect(local.fetch).not.toHaveBeenCalled();
  });

  it("rejects models outside the video catalog and providers without video support before dispatch", async () => {
    const missing = await coreCreate({ model: "not-listed", prompt: "x" });
    expect(missing.result.status).toBe(400);
    expect(local.fetch).not.toHaveBeenCalled();

    expect(getVideoConfig("nanogpt")).toBeNull();
    expect(getVideoAdapter("nanogpt")).toBeNull();
    const pro = await handleVideoProxyCore({
      provider: "nanogpt", action: "generations", rawBody: JSON.stringify({ model: "veo2-video", prompt: "x" }),
      contentType: "application/json", credentials: { apiKey: "pro-key" },
    });
    expect(pro.success).toBe(false);
    expect(pro.status).toBe(400);
    expect(local.fetch).not.toHaveBeenCalled();
  });

  it("polls the unified status URL with the same key and parses both status shapes and video URLs", async () => {
    const poll = async (payload) => {
      statusPayload = payload;
      local.fetch.mockClear();
      const result = await handleVideoProxyCore({
        provider: "nanogpt-payg", requestId: "vid_abc123", credentials: { apiKey: "nano-key" },
      });
      expect(result.success).toBe(true);
      expect(local.fetch).toHaveBeenCalledTimes(1);
      const [url, init] = local.fetch.mock.calls[0];
      expect(url).toBe(`${STATUS}?requestId=vid_abc123`);
      expect(init.method).toBe("GET");
      expect(init.headers.Authorization).toBe("Bearer nano-key");
      return result.response.json();
    };

    expect(await poll({ requestId: "vid_abc123", data: { status: "IN_QUEUE" } })).toMatchObject({ status: "pending" });
    expect(await poll({ requestId: "vid_abc123", data: { status: "IN_PROGRESS" } })).toMatchObject({ status: "in_progress" });
    expect(await poll({ requestId: "vid_abc123", data: { status: "COMPLETED", output: { video: { url: "https://cdn.example/out.mp4" } } } }))
      .toMatchObject({ status: "completed", video: { url: "https://cdn.example/out.mp4" } });
    expect(await poll({ status: "queued" })).toMatchObject({ status: "pending" });
    expect(await poll({ status: "processing" })).toMatchObject({ status: "in_progress" });
    expect(await poll({ status: "unknown" })).toMatchObject({ status: "in_progress" });
    expect(await poll({ status: "completed", videoUrl: "https://cdn.example/top.mp4" }))
      .toMatchObject({ status: "completed", video: { url: "https://cdn.example/top.mp4" } });
    expect(await poll({ status: "failed", error: "NSFW" })).toMatchObject({ status: "failed", error: "NSFW" });
    expect(await poll({ data: { status: "CANCELED" } })).toMatchObject({ status: "cancelled" });
    expect(await poll({ status: "cancelled" })).toMatchObject({ status: "cancelled" });
  });

  it("rejects unsafe job ids before calling status", async () => {
    const result = await handleVideoProxyCore({
      provider: "nanogpt-payg", requestId: "../escape?x=1", credentials: { apiKey: "nano-key" },
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(local.fetch).not.toHaveBeenCalled();
  });
});

describe("NanoGPT video handler dispatch", () => {
  const createRequest = (body) => new Request("http://localhost/v1/videos/generations", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer owner" }, body: JSON.stringify(body),
  });
  const credentials = () => ({
    connectionId: "conn-nano", provider: "nanogpt-payg", apiKey: "nano-key", authType: "apikey",
  });

  it("uses the creating connection for polling and records reported cost once", async () => {
    local.auth.getProviderCredentials.mockResolvedValueOnce(credentials());
    statusPayload = { id: "vid_abc123", status: "completed", videoUrl: "https://cdn.example/v.mp4" };
    const response = await handleVideoCreate(createRequest({ model: "nanogpt-payg/veo2-video", prompt: "a heron" }), "generations");
    expect(response.status).toBe(202);
    expect(response.headers.get("x-9router-connection-id")).toBe("conn-nano");
    const { id } = await response.json();
    expect(id).toMatch(/^video_9r_/);
    expect(local.usage.saveRequestUsage).not.toHaveBeenCalled();

    local.fetch.mockClear();
    const request = (key, pin) => new Request(`http://localhost/v1/videos/${id}`, {
      headers: { Authorization: `Bearer ${key}`, ...(pin && { "x-connection-id": pin }) },
    });
    expect((await handleVideoGet(request("other"), id)).status).toBe(404);
    expect((await handleVideoGet(request("owner", "conn-other"), id)).status).toBe(409);
    expect(local.fetch).not.toHaveBeenCalled();
    const poll = await handleVideoGet(request("owner"), id);
    expect(await poll.json()).toMatchObject({ id, status: "completed", video: { url: "https://cdn.example/v.mp4" } });
    expect(local.fetch.mock.calls[0][0]).toBe(`${STATUS}?requestId=vid_abc123`);
    expect(local.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer nano-key");
    expect(local.usage.saveRequestUsage).toHaveBeenCalledTimes(1);
    expect(local.usage.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: "owner", provider: "nanogpt-payg", model: "veo2-video", connectionId: "conn-nano", asyncReceipt: id,
      tokens: expect.objectContaining({ cost: 0.35, cost_source: "upstream" }),
    }));
  });

  it("returns 403 for a Pro model and for a subscription-only PAYG key without dispatching", async () => {
    const pro = await handleVideoCreate(createRequest({ model: "nanogpt/veo2-video", prompt: "x" }), "generations");
    expect(pro.status).toBe(400);
    expect(local.auth.getProviderCredentials).not.toHaveBeenCalled();
    expect(local.fetch).not.toHaveBeenCalled();

    keyState = { status: "active", budget_diagnostics: { effective_billing_mode: "subscription_only" } };
    local.auth.getProviderCredentials.mockResolvedValueOnce(credentials());
    const guard = await handleVideoCreate(createRequest({ model: "nanogpt-payg/veo2-video", prompt: "x" }), "generations");
    expect(guard.status).toBe(403);
    expect(local.fetch).not.toHaveBeenCalled();
  });

  it("refuses to poll a raw provider job ID", async () => {
    const response = await handleVideoGet(new Request("http://localhost/v1/videos/vid_abc123?provider=nanogpt-payg", {
      headers: { Authorization: "Bearer owner" },
    }), "vid_abc123");
    expect(response.status).toBe(404);
    expect(local.fetch).not.toHaveBeenCalled();
  });
});
