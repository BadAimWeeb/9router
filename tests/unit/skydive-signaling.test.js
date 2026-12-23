import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ key: vi.fn(), connection: vi.fn(), refresh: vi.fn(), proxy: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: mocks.key, getApiKeyPeriodUsage: vi.fn(async () => ({ tokens: 0 })) }));
vi.mock("@/lib/db/repos/connectionsRepo.js", () => ({ getProviderConnectionById: mocks.connection }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/sse/services/model.js", () => ({ getModelInfo: async model => ({ provider: "codex", model: model.split("/")[1] }), getComboModels: async () => null }));
vi.mock("@/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: mocks.proxy }));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: mocks.refresh }));
vi.mock("open-sse/handlers/codexStt.js", () => ({ codexHttpFetch: mocks.send }));

const { POST } = await import("@/app/api/v1/skydive/route.js");
const raw = JSON.stringify({ a: "account-a", b: "account-b" });
const offer = { session: { type: "skydive", computer: { platform: "macos" }, context: "Test screen" },
  transport: { type: "webrtc", dcid: 0, sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n" } };
const answer = { session: { id: "session-1" }, transport: { type: "webrtc", sdp: "v=0\r\ns=answer\r\n" } };
const record = (id, extra) => ({ id, isActive: true, ...extra });
const connection = id => ({ id, isActive: true, provider: "codex", authType: "oauth", accessToken: `${id}-token`,
  providerSpecificData: { chatgptAccountId: `${id}-workspace` } });
function request(body = offer, key = "a", headers = {}) {
  return new Request("http://localhost/v1/skydive?key=a", { method: "POST", headers: { "content-type": "application/json",
    ...(key && { authorization: `Bearer ${key}` }), ...headers }, body: JSON.stringify(body) });
}

let fixture = 0;
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(1760000000000);
  vi.stubEnv("NINEROUTER_SKYDIVE_ACCOUNTS", JSON.stringify({ ...JSON.parse(raw), fixture: `fixture-${++fixture}` }));
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) vi.stubEnv(name, "");
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "1");
  mocks.key.mockImplementation(async id => record(id));
  mocks.connection.mockImplementation(async id => connection(id));
  mocks.refresh.mockImplementation(async (_provider, value) => value);
  mocks.proxy.mockResolvedValue({ source: "none" });
  mocks.send.mockImplementation(async () => Response.json(answer, { status: 201 }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("requires opt-in, valid headers, and an explicit assignment even on loopback", async () => {
  vi.stubEnv("NINEROUTER_SKYDIVE_ACCOUNTS", "");
  expect((await POST(request())).status).toBe(404);
  vi.stubEnv("NINEROUTER_SKYDIVE_ACCOUNTS", "[]");
  expect((await POST(request())).status).toBe(503);
  vi.stubEnv("NINEROUTER_SKYDIVE_ACCOUNTS", raw);
  expect((await POST(request(offer, null))).status).toBe(401);
  expect((await POST(request(offer, "unassigned"))).status).toBe(403);
  mocks.key.mockResolvedValueOnce(record("a", { isActive: false }));
  expect((await POST(request())).status).toBe(401);
  expect(mocks.connection).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it("honors model restrictions, expiry, and usage-budget settings", async () => {
  mocks.key.mockResolvedValueOnce(record("a", { access: { restricted: true, allow: ["cx/gpt-live-1-codex"] } }));
  expect((await POST(request())).status).toBe(403);
  mocks.key.mockResolvedValueOnce(record("a", { expiresAt: "2000-01-01T00:00:00Z" }));
  expect((await POST(request())).status).toBe(401);
  for (const config of [{ limit: { type: "tokens", value: 100, reset: "never" } }, { quotaSetIds: ["weighted"] }]) {
    mocks.key.mockResolvedValueOnce(record("a", config));
    expect((await POST(request())).status).toBe(403);
  }
  expect(mocks.connection).not.toHaveBeenCalled();
  mocks.key.mockResolvedValueOnce(record("a", { access: { restricted: true, allow: ["cx/skydive"] } }));
  expect((await POST(request())).status).toBe(201);
});

it("pins two keys to distinct accounts and never forwards client credentials", async () => {
  // Rotate fixture connection IDs to keep the admission counters isolated from other cases.
  vi.stubEnv("NINEROUTER_SKYDIVE_ACCOUNTS", JSON.stringify({ a: "first", b: "second" }));
  const [first, second] = await Promise.all([POST(request(offer, "a", {
    "chatgpt-account-id": "caller-id", "cookie": "caller-session", "oai-client-version": "caller-version",
  })), POST(request(offer, null, { "x-api-key": "b" }))]);
  for (const response of [first, second]) {
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(answer);
  }
  expect(mocks.send).toHaveBeenCalledTimes(2);
  for (const [url, init] of mocks.send.mock.calls) {
    expect(url).toBe("https://chatgpt.com/realtime/sd");
    expect(JSON.parse(init.body)).toEqual(offer);
    expect(Object.keys(init.headers).sort()).toEqual(["Authorization", "ChatGPT-Account-Id", "Content-Length", "Content-Type", "User-Agent"]);
  }
  expect(mocks.send.mock.calls.map(([, init]) => [init.headers.Authorization, init.headers["ChatGPT-Account-Id"]]).sort()).toEqual([
    ["Bearer first-token", "first-workspace"], ["Bearer second-token", "second-workspace"],
  ]);
});

it("does not retry a denial on a different account or pass upstream error details through", async () => {
  mocks.send.mockResolvedValueOnce(Response.json({ secret: "internal detail" }, { status: 403 }));
  const response = await POST(request());
  expect(response.status).toBe(403);
  expect(await response.text()).not.toContain("internal detail");
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(mocks.connection.mock.calls.every(([id]) => id === "account-a")).toBe(true);
});

it("enforces shared signaling admission per assigned account and honors Retry-After", async () => {
  vi.stubEnv("NINEROUTER_SKYDIVE_ACCOUNTS", JSON.stringify({ a: "shared", b: "shared" }));
  let entered, finish;
  const started = new Promise(resolve => { entered = resolve; });
  mocks.send.mockImplementationOnce(() => { entered(); return new Promise(resolve => { finish = resolve; }); });
  const pending = POST(request());
  await started;
  try { expect((await POST(request(offer, "b"))).status).toBe(429); }
  finally { finish(new Response(null, { status: 429, headers: { "Retry-After": "30" } })); }
  expect((await pending).headers.get("retry-after")).toBe("30");
  const blocked = await POST(request(offer, "b"));
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("retry-after")).toBe("30");
  expect(mocks.send).toHaveBeenCalledTimes(1);
});

it("rejects oversized or malformed signaling and accounts requiring proxies", async () => {
  expect((await POST(request({ ...offer, session: { ...offer.session, context: "x".repeat(131072) } }))).status).toBe(413);
  for (const transport of [{ type: "webrtc", dcid: 0, sdp: "invalid" }, { ...offer.transport, dcid: -1 }]) {
    expect((await POST(request({ ...offer, transport }))).status).toBe(400);
  }
  expect((await POST(request(offer, "a", { "content-type": "text/plain" }))).status).toBe(415);
  vi.stubEnv("HTTPS_PROXY", "http://proxy.invalid");
  expect((await POST(request())).status).toBe(503);
  vi.stubEnv("HTTPS_PROXY", "");
  mocks.proxy.mockResolvedValue({ strictProxy: true });
  expect((await POST(request())).status).toBe(503);
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it("rejects unexpected upstream answers and redirects", async () => {
  mocks.send.mockResolvedValueOnce(Response.json({ transport: { sdp: "invalid" } }, { status: 201 }));
  expect((await POST(request())).status).toBe(502);
  mocks.send.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: "https://other.invalid" } }));
  expect((await POST(request(offer, "b"))).status).toBe(502);
  expect(mocks.send).toHaveBeenCalledTimes(2);
});
