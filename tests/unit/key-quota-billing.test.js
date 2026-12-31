import { dashboardRequest } from "../auth/dashboardRequest.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-key-quota-"));
let db, sets, engine, access, asyncApi, keys;
beforeAll(async () => {
  vi.stubEnv("DATA_DIR", dir);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  sets = await import("@/lib/db/repos/quotaSetsRepo.js");
  engine = await import("@/lib/db/repos/quotaUsageRepo.js");
  access = await import("@/sse/services/keyAccess.js");
  asyncApi = await import("@/sse/services/asyncProvider.js");
  keys = await import("@/app/api/keys/route.js");
});
afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const usd = { type: "usd", value: 10, reset: "never" };
const quota = { ...usd, name: "Shared", weight: 0, scope: [] };
async function configure(quotas, rates = [], limit = null, baseWeight = 0) {
  const a = await db.createApiKey("A", "test", { limit });
  const b = await db.createApiKey("B", "test", { limit });
  const { set, error } = await sets.saveQuotaSet({ name: "Team", baseWeight, quotas, rates, synthetic: { input: 2, output: 4 } }, "create");
  expect(error).toBeUndefined();
  expect(await sets.assignQuotaSet({ keyIds: [a.id, b.id], quotaSetIds: [set.id] })).toEqual({ ok: true });
  return { a: await db.getApiKeyById(a.id), b: await db.getApiKeyById(b.id), set };
}
const usage = async (key, now) => (await engine.getQuotaSummary(key, now)).quotaStatuses.map(q => q.status.used);
const send = (key, model, tokens, overrides = {}) => db.saveRequestUsage({
  requestId: randomUUID(), apiKey: key.key, provider: "openai", model, tokens, ...overrides,
});
const gate = async (key, model) => access.enforceKeyAccess(await access.buildKeyAccessContext(key), model);

it("rotates once, revokes the old bearer, and charges late completions to the same budget", async () => {
  const { POST } = await import("@/app/api/keys/[id]/rotate/route.js");
  const { GET } = await import("@/app/api/v1/key/route.js");
  const { a, b } = await configure([quota], [{ mode: "fixed", value: 2, scope: [] }], { ...usd, mode: "hard", value: 4 });
  const original = await db.updateApiKey(a.id, { note: "production", access: { restricted: true, allow: ["openai/*"] } });
  const url = `http://localhost/api/keys/${a.id}/rotate`;
  const list = async () => (await (await keys.GET(dashboardRequest("http://localhost/api/keys"))).json()).keys;
  const version = (await list()).find(k => k.id === a.id).version;
  const init = { method: "POST", body: JSON.stringify({ version }) };
  const ctx = { params: Promise.resolve({ id: a.id }) };
  const balance = key => GET(new Request("http://localhost/api/v1/key", { headers: { "x-api-key": key } }));
  await send(a, "rotation", { cost: 5 });
  const unauthorized = new Request(url, { ...init, headers: { "x-api-key": a.key, "x-9r-cli-token": "invalid" } });
  expect((await POST(unauthorized, ctx)).status).toBe(401);
  expect(unauthorized.bodyUsed).toBe(false);
  expect((await POST(dashboardRequest(url, { method: "POST", body: "{}" }), ctx)).status).toBe(400);
  expect((await POST(dashboardRequest(url, init), { params: { id: "absent" } })).status).toBe(404);
  const results = await Promise.all([1, 2].map(() => POST(dashboardRequest(url, init), ctx)));
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const response = results.find(r => r.ok);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const rotated = await response.json();
  expect(rotated.key).not.toBe(a.key);
  expect(rotated.version).not.toBe(version);
  expect(await db.validateApiKey(a.key)).toBe(false);
  expect(await db.validateApiKey(rotated.key)).toBe(true);
  expect((await balance(a.key)).status).toBe(401);
  const current = await db.getApiKeyById(a.id);
  expect(current).toEqual({ ...original, key: rotated.key });
  expect(await usage(current)).toEqual([2]);
  expect((await (await balance(rotated.key)).json()).data.limit_remaining).toBe(2);
  await send(a, "rotation", { cost: 5 });
  expect(await usage(current)).toEqual([4]);
  expect((await gate(current, "openai/rotation")).status).toBe(429);
  expect(await usage(b)).toEqual([0]);
  expect((await db.getKeyUsage("all", a.id))[0].requests).toBe(2);
  for (const period of ["24h", "all"]) {
    const stats = await db.getUsageStats(period);
    expect(Object.values(stats.byApiKey).filter(row => row.rawModel === "rotation")).toMatchObject([{ requests: 2, keyName: "A" }]);
    expect(JSON.stringify(stats)).not.toContain(rotated.key);
    expect(JSON.stringify(stats)).not.toContain(a.key);
    expect((await db.getUsageStats(period, a.id)).totalRequests).toBe(2);
  }
});

it("keeps paused keys paused and carries pre-rotation legacy history across multiple rotations", async () => {
  const { rotateApiKey } = await import("@/lib/db/repos/apiKeysRepo.js");
  const { keyVersion } = await import("@/shared/utils/apiKey.js");
  const key = await db.createApiKey("Legacy", "test", { limit: usd });
  await db.updateApiKey(key.id, { isActive: false });
  const adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  adapter.run("INSERT INTO usageHistory(timestamp, apiKey, cost) VALUES (?, ?, ?)", [new Date().toISOString(), key.key, 3]);
  const first = await rotateApiKey(key.id, keyVersion(key.key));
  const second = await rotateApiKey(key.id, first.version);
  expect(await db.getApiKeyByKey(first.key)).toBeNull();
  expect(await db.validateApiKey(second.key)).toBe(false);
  expect((await db.getApiKeyById(key.id)).isActive).toBe(false);
  expect((await db.getApiKeyPeriodUsage(second.key, "never")).cost).toBe(3);
});

it("enforces a key-wide hard cap across weighted fallback, prior spend and overlapping fixed-price rules", async () => {
  const { GET } = await import("@/app/api/v1/key/route.js");
  const { a, b } = await configure([{ ...quota, weight: 10, value: 2 }, { ...quota, weight: 1 }],
    [{ mode: "fixed", value: 2, scope: [] }], usd, 100);
  await send(a, "first", { cost: 33 });
  const key = await db.updateApiKey(a.id, { limit: { ...usd, mode: "hard", value: 6 } });
  const snapshot = async () => (await (await GET(new Request("http://localhost/api/v1/key", { headers: { "x-api-key": key.key } }))).json()).data;
  expect((await snapshot()).limit_remaining).toBe(4);
  await send(key, "second", { cost: 50 });
  expect(await usage(key)).toEqual([2, 0]);
  expect((await snapshot()).effective_budget).toMatchObject({ scope: "key_limit", remaining_usd: 2 });
  await send(key, "third", { cost: 25 });
  expect(await usage(key)).toEqual([2, 2]);
  expect((await gate(key, "openai/any")).status).toBe(429);
  expect(await gate(b, "openai/any")).toBeNull();
  expect(await snapshot()).toMatchObject({ usage: 6, limit_remaining: 0, effective_budget: { scope: "key_limit", spend_usd: 6 } });
  const list = await (await keys.GET(dashboardRequest("http://localhost/api/keys"))).json();
  expect(list.keys.find(k => k.id === a.id).limitStatus).toMatchObject({ used: 6, blocked: true });
});

it("charges matching personal and reusable caps alongside the selected tier, not as reserves", async () => {
  const { changeKeyModelGroup } = await import("@/lib/db/repos/keyModelGroupsRepo.js");
  const { group } = await changeKeyModelGroup("create", { name: "Cap scope", allow: ["cx/*"] });
  const cap = { ...quota, mode: "hard", name: "All", value: 5 };
  const { a, b } = await configure([{ ...quota, weight: 50, value: 1 }, { ...quota, weight: 20 }, cap]);
  expect(await sets.assignQuotaSet({ keyIds: [a.id], personalQuotaSet: {
    name: "Scoped", rates: [], synthetic: { input: 0, output: 0 },
    quotas: [{ ...cap, name: "Codex", scope: [`@group/${group.id}`], type: "tokens", value: 4, reset: "daily" }],
  } })).toEqual({ ok: true });
  const key = await db.getApiKeyById(a.id);
  const now = new Date();
  const event = { timestamp: now.toISOString(), requestId: randomUUID(), provider: "codex" };
  for (let i = 0; i < 2; i++) await send(key, "special", { cost: 1, prompt_tokens: 4 }, event);
  expect(await usage(key, now)).toEqual([1, 0, 4, 1]);
  const blocked = await gate(key, "cx/special");
  expect(blocked.status).toBe(429);
  expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(await gate(key, "openai/other")).toBeNull();
  expect(await gate(b, "cx/special")).toBeNull();
  await send(key, "other", { cost: 4, completion_tokens: 3 });
  expect(await usage(key, now)).toEqual([1, 4, 4, 5]);
  expect((await gate(key, "openai/other")).status).toBe(429);
  expect(await usage(key, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))).toEqual([1, 4, 0, 5]);
});

it("does not let hard caps fund exhausted tiers or let opt-in async jobs bypass a matching cap", async () => {
  const { a } = await configure([{ ...quota, weight: 1, value: 1 },
    { ...quota, name: "Special", mode: "hard", scope: ["openai/special"], value: 2 }]);
  const key = await db.updateApiKey(a.id, { allowAsyncWithQuota: true });
  const request = new Request("http://localhost/api/v1/key", { headers: { "x-api-key": key.key } });
  const auth = await asyncApi.authenticateAsync(request);
  await send(key, "special", { cost: 1 });
  expect((await gate(key, "openai/special")).status).toBe(429);
  expect(await asyncApi.authorizeAsyncSubmission(auth, "openai", "special")).toBeNull();
  await send(key, "special", { cost: 1 });
  expect((await asyncApi.authorizeAsyncSubmission(auth, "openai", "special")).status).toBe(429);
  expect(await asyncApi.authorizeAsyncSubmission(auth, "openai", "other")).toBeNull();
  const { GET } = await import("@/app/api/v1/key/route.js");
  const { data } = await (await GET(request)).json();
  expect(data.effective_budget).toBeNull();
  const row = data.local_quotas.find(q => q.mode === "hard");
  expect(row).toMatchObject({ conditional: true, used: 2, blocked: true });
  expect(JSON.stringify(data)).not.toContain("openai/special");
  const { label } = await import("../../integrations/9router-usage/quotas.js");
  expect(label(row)).toBe("Special · conditional cap");
});

it("blocks a standalone hard token limit for sync and async, without charging failed attempts", async () => {
  const { POST } = keys;
  const created = await POST(dashboardRequest("http://localhost/api/keys", { method: "POST", body: JSON.stringify({
    name: "Global", limit: { ...usd, type: "tokens", mode: "hard" },
  }) }));
  expect(created.status).toBe(201);
  const key = await db.updateApiKey((await created.json()).id, { allowAsyncWithQuota: true });
  await send(key, "m", { prompt_tokens: 100 }, { status: "failed" });
  expect(await gate(key, "openai/m")).toBeNull();
  await send(key, "m", { prompt_tokens: 6, completion_tokens: 4 });
  expect((await gate(key, "openai/m")).status).toBe(429);
  const auth = await asyncApi.authenticateAsync(new Request("http://localhost/v1/responses", { headers: { "x-api-key": key.key } }));
  expect((await asyncApi.authorizeAsyncSubmission(auth, "openai", "m")).status).toBe(429);
});

it("charges all matching quotas once per invocation, honors groups, and isolates keys and original provider spend", async () => {
  const { changeKeyModelGroup } = await import("@/lib/db/repos/keyModelGroupsRepo.js");
  const { group } = await changeKeyModelGroup("create", { name: "Models", allow: ["cx/*"] });
  const scope = [`@group/${group.id}`];
  const { a, b, set } = await configure([quota, { ...quota, name: "Group", type: "tokens", scope }],
    [{ mode: "multiplier", scope, value: 2 }], usd);
  const event = { provider: "codex", connectionId: randomUUID(), timestamp: new Date().toISOString(), requestId: randomUUID() };
  for (let i = 0; i < 2; i++) await send(a, "special", { prompt_tokens: 7, completion_tokens: 3, cost: 2 }, event);
  expect(await usage(a)).toEqual([4, 10]);
  expect(await usage(b)).toEqual([0, 0]);
  expect(await db.getApiKeyPeriodUsage(a.key, "never")).toEqual({ cost: 4, tokens: 10 });
  const history = await db.getUsageHistory({ provider: "codex" });
  expect(history.filter(row => row.connectionId === event.connectionId).map(row => row.cost)).toEqual([2]);
  expect((await gate(a, "cx/special")).status).toBe(429);
  expect(await gate(a, "openai/unrelated")).toBeNull();
  expect(await gate(b, "codex/special")).toBeNull();
  const result = await sets.saveQuotaSet({ ...set, quotas: [{ ...set.quotas[1], value: 20 }, set.quotas[0]] }, "update");
  expect(result.error).toBeUndefined();
  expect(await usage(a)).toEqual([10, 4]);
  expect(await gate(a, "cx/special")).toBeNull();
  const list = await (await keys.GET(dashboardRequest("http://localhost/api/keys"))).json();
  const saved = list.keys.find(k => k.id === a.id);
  expect(saved.quotaSetNames).toEqual(["Team"]);
  expect(saved.quotaStatuses[0].status.used).toBe(10);
});

it("keeps separate balances spendable after base exhaustion, and never bills failed attempts", async () => {
  const scope = ["openai/reserved"];
  const { a } = await configure([quota, { ...quota, scope, weight: 10, stopOnExhaustion: true, value: 2 }],
    [{ scope, mode: "fixed", value: 2 }], usd);
  await send(a, "ordinary", { cost: 10 });
  expect((await gate(a, "openai/ordinary")).status).toBe(429);
  expect(await gate(a, "openai/reserved")).toBeNull();
  await send(a, "reserved", {}, { status: "error" });
  expect(await usage(a)).toEqual([0, 10]);
  await send(a, "reserved", {});
  expect(await usage(a)).toEqual([2, 10]);
  expect((await db.getApiKeyPeriodUsage(a.key, "never")).cost).toBe(10);
  expect((await gate(a, "openai/reserved")).status).toBe(429);
});

it("uses ordered fallback balances before overlap, resets by day, and rejects an exhausted last resort", async () => {
  const fallback = { ...quota, weight: 10, value: 1, reset: "daily" };
  const { a } = await configure([fallback, { ...fallback, weight: 20 }, quota], [], usd);
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  for (const cost of [1, 1, 5]) await send(a, "model", { cost }, { timestamp: now.toISOString() });
  expect(await usage(a, now)).toEqual([1, 1, 5]);
  expect(await usage(a, tomorrow)).toEqual([0, 0, 5]);
  expect((await db.getApiKeyPeriodUsage(a.key, "never")).cost).toBe(5);
  const { b } = await configure([fallback]);
  await send(b, "model", { cost: 1 });
  const denied = await gate(b, "openai/model");
  expect(denied.status).toBe(429);
  expect(Number(denied.headers.get("retry-after"))).toBeGreaterThan(0);
});

it("exposes only the caller's local balances, even when exhausted or forced to refresh", async () => {
  const { GET } = await import("@/app/api/v1/key/route.js");
  const { a, b } = await configure([
    { ...quota, name: "Reserve", weight: 1 },
    { ...quota, name: "Daily", weight: 50, type: "tokens", reset: "daily", scope: ["openai/special"] },
  ], [], usd, 20);
  const read = key => GET(new Request(`http://localhost/api/v1/key?force=1&keyId=${b.id}`, {
    headers: { Authorization: `Bearer ${key.key}` },
  }));
  await db.updateApiKey(a.id, { note: "admin only" });
  await send(a, "special", { prompt_tokens: 13, cost: 1 });
  await send(a, "other", { cost: 10 });
  await send(b, "other", { cost: 7 });
  const response = await read(a);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const { data } = await response.json();
  expect(data).not.toHaveProperty("upstream_quotas");
  expect(data).toMatchObject({
    expires_at: null, limit: 10, limit_reset: null, limit_remaining: 0, usage: 11, effective_budget: null,
    budgets: [
      { scope: "key_limit", limit_usd: 10, spend_usd: 10, remaining_usd: 0 },
      { scope: "api_key", limit_usd: 10, spend_usd: 0, remaining_usd: 10 },
    ],
    local_quotas: [
      { name: "Daily", type: "tokens", weight: 50, total: 10, used: 13, remaining: 0, blocked: true, reset_interval: "daily", resets_at: expect.any(String) },
      { scope: "key_limit", type: "usd", weight: 20, total: 10, used: 10, remaining: 0, blocked: true, reset_interval: null, resets_at: null },
      { name: "Reserve", type: "usd", weight: 1, total: 10, used: 0, remaining: 10, blocked: false },
    ],
  });
  for (const secret of [a.key, a.id, b.key, b.id, "admin only", "openai/special", "connections"]) expect(JSON.stringify(data)).not.toContain(secret);
  expect((await (await read(b)).json()).data).toMatchObject({ usage: 7, limit_remaining: 3 });
  await db.updateApiKey(a.id, { isActive: false });
  await db.updateApiKey(b.id, { expiresAt: "2000-01-01T00:00:00.000Z" });
  expect((await read(a)).status).toBe(401);
  expect((await read(b)).status).toBe(401);
});

it("keeps local visibility local for a key without limits", async () => {
  const { GET } = await import("@/app/api/v1/key/route.js");
  const key = await db.createApiKey("No limit", "test");
  const result = await GET(new Request("http://localhost/api/v1/key", { headers: { "x-api-key": key.key } }));
  expect((await result.json()).data).toMatchObject({ limit: null, limit_remaining: null, usage: 0, budgets: [], local_quotas: [] });
});

it("always returns local balances and restores upstream scope independently of legacy local flags", async () => {
  const { GET } = await import("@/app/api/v1/key/route.js");
  const { GET: upstream } = await import("@/app/api/quota/route.js");
  const { PUT } = await import("@/app/api/keys/[id]/route.js");
  const key = await db.createApiKey("Independent", "test");
  const request = path => new Request(`http://localhost/${path}`, { headers: { Authorization: `Bearer ${key.key}` } });
  const update = body => PUT(dashboardRequest(`http://localhost/api/keys/${key.id}`, { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: key.id }) });
  const local = () => GET(request("api/v1/key"));
  const remote = () => upstream(request("api/quota"));
  expect((await GET(new Request("http://localhost/api/v1/key"))).status).toBe(401);
  expect(key).not.toHaveProperty("localQuotaAccess");
  expect((await local()).status).toBe(200);
  expect((await remote()).status).toBe(403);
  expect((await update({ quotaAccess: "local" })).status).toBe(400);
  const updated = await update({ localQuotaAccess: false, quotaAccess: "anonymized-account", quotaProviders: ["Codex", "codex"] });
  expect((await updated.json()).key).not.toHaveProperty("localQuotaAccess");
  const backup = await db.exportDb();
  const saved = backup.apiKeys.find(k => k.id === key.id);
  expect(saved).toMatchObject({ quotaAccess: "anonymized-account", quotaProviders: ["codex"] });
  expect(saved).not.toHaveProperty("localQuotaAccess");
  saved.localQuotaAccess = false;
  await db.importDb(backup);
  expect(await db.getApiKeyById(key.id)).toMatchObject({ quotaProviders: ["codex"] });
  const upstreamOnly = await (await remote()).json();
  expect(upstreamOnly).toMatchObject({ mode: "anonymized-account", connections: [] });
  expect(await (await local()).json()).toMatchObject({ data: { local_quotas: [], upstream_quotas: upstreamOnly } });
  await update({ quotaAccess: "none" });
  expect((await (await local()).json()).data).not.toHaveProperty("upstream_quotas");
  expect((await remote()).status).toBe(403);
  saved.quotaProviders = "all";
  await expect(db.importDb(backup)).rejects.toThrow(/quotaProviders/);
  expect((await db.getApiKeyById(key.id)).quotaAccess).toBe("none");
});

it("counts locally priced overlapping charges once and identifies the next active USD tier", async () => {
  const { GET } = await import("@/app/api/v1/key/route.js");
  const { a } = await configure([{ ...quota, weight: 50, value: 2 }, { ...quota, weight: 50 }],
    [{ mode: "fixed", value: 2, scope: [] }], usd);
  const read = async () => (await (await GET(new Request("http://localhost/v1/key", { headers: { "x-api-key": a.key } }))).json()).data;
  expect((await read()).effective_budget).toMatchObject({ scope: "api_key", remaining_usd: 2 });
  await send(a, "model", { cost: 20 });
  expect(await read()).toMatchObject({ usage: 2, usage_daily: 2, usage_weekly: 2, usage_monthly: 2,
    limit_remaining: 10, effective_budget: { scope: "key_limit", remaining_usd: 10 } });
  await send(a, "model", { cost: 20 });
  expect(await read()).toMatchObject({ usage: 4, limit_remaining: 8 });
});

it("uses UTC day, Monday and month windows and never translates a token limit into USD", async () => {
  const { GET } = await import("@/app/api/v1/key/route.js");
  const key = await db.createApiKey("Windows", "test", { limit: { type: "tokens", value: 50, reset: "never" } });
  const amounts = [["2026-04-30", 1], ["2026-05-03", 2], ["2026-05-04", 4], ["2026-05-05", 8]];
  for (const [date, cost] of amounts) await send(key, "model", { cost, prompt_tokens: 2 }, { timestamp: `${date}T00:00:00.000Z` });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-05-05T01:00:00Z"));
    const result = await GET(new Request("http://localhost/v1/key", { headers: { "x-api-key": key.key } }));
    expect((await result.json()).data).toMatchObject({ limit: null, limit_remaining: null, budgets: [], effective_budget: null,
      usage: 15, usage_daily: 8, usage_weekly: 12, usage_monthly: 14, local_quotas: [{ type: "tokens", remaining: 42 }] });
  } finally {
    vi.useRealTimers();
  }
});

it("returns Kimi rows in charging order without leaking another key or manufacturing a weekly limit", async () => {
  const { GET } = await import("@/app/api/v1/usages/route.js");
  const { a, b } = await configure([
    { ...quota, name: "Reserve", weight: 1 },
    { ...quota, name: "Priority", type: "tokens", weight: 50, reset: "daily" },
  ], [], usd, 20);
  const read = () => GET(new Request(`http://localhost/v1/usages?key=${b.key}`, { headers: { Authorization: `Bearer ${a.key}` } }));
  await send(a, "special", { cost: 1, prompt_tokens: 12 });
  const response = await read();
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({ limits: [
    { name: "Priority (tokens)", detail: { used: 12, limit: 10, remaining: 0, resetTime: expect.any(String) } },
    { name: "Base budget (USD)", detail: { used: 0, limit: 10, remaining: 10, resetTime: null } },
    { name: "Reserve (USD)", detail: { used: 0, limit: 10, remaining: 10, resetTime: null } },
  ] });
  await db.updateApiKey(a.id, { isActive: false });
  expect((await read()).status).toBe(401);
});

it("reports global hard caps without treating a conditional balance as a key-wide fallback", async () => {
  const { GET: lite } = await import("@/app/api/key/info/route.js");
  const { GET: kimi } = await import("@/app/api/v1/usages/route.js");
  const { a } = await configure([
    { ...quota, name: "Daily", mode: "hard", value: 5 },
    { ...quota, name: "Special", mode: "hard", scope: ["openai/special"], value: 1 },
  ]);
  const request = path => new Request(`http://localhost/${path}`, { headers: { "x-api-key": a.key } });
  await send(a, "special", { cost: 1 });
  expect((await gate(a, "openai/special")).status).toBe(429);
  expect(await gate(a, "openai/other")).toBeNull();
  expect(await (await lite(request("key/info"))).json()).toMatchObject({ info: { spend: 1, max_budget: 5 } });
  expect(await (await kimi(request("v1/usages"))).json()).toMatchObject({ limits: [
    { name: "Daily · global cap (USD)", detail: { remaining: 4 } },
    { name: "Special · conditional cap (USD)", detail: { remaining: 0 } },
  ] });
  await send(a, "other", { cost: 4 });
  expect((await gate(a, "openai/other")).status).toBe(429);
});

it("reports spend rather than a synthetic cap for an unlimited Kimi key", async () => {
  const { GET } = await import("@/app/api/v1/usages/route.js");
  const key = await db.createApiKey("Uncapped", "test");
  await send(key, "model", { cost: 2 });
  const response = await GET(new Request("http://localhost/v1/usages", { headers: { Authorization: `Bearer ${key.key}` } }));
  expect(await response.json()).toEqual({ totalQuota: { name: "Spend (USD)", used: 2 } });
});

it("keeps plugin IDs stable on reorder and private across linked keys", async () => {
  const { GET } = await import("@/app/api/v1/key/route.js");
  const { a, b, set } = await configure([quota, { ...quota, weight: 5 }]);
  const read = async key => {
    const res = await GET(new Request("http://localhost/v1/key", { headers: { Authorization: `Bearer ${key.key}` } }));
    return (await res.json()).data.local_quotas.map(q => q.id);
  };
  const original = await read(a);
  expect(original[0]).not.toBe(original[1]);
  expect(original[0]).not.toBe(set.quotas[1].id);
  expect((await read(b))[0]).not.toBe(original[0]);
  await sets.saveQuotaSet({ ...set, quotas: [{ ...set.quotas[0], name: "Renamed", weight: 10 }, set.quotas[1]] }, "update");
  expect(await read(a)).toEqual(original.reverse());
});

it("falls back to LiteLLM only when the detailed route is absent, not when permission is denied", async () => {
  const { readBalances } = await import("../../integrations/9router-usage/quotas.js");
  const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ info: { spend: 3, max_budget: 9 } }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const base = "https://example.org/router/api/v1/";
  expect(await readBalances(base, "local", request)).toMatchObject([{ type: "usd", used: 3, total: 9 }]);
  expect(request.mock.calls[1][0]).toBe("https://example.org/router/key/info");
  await expect(readBalances(base, "local", request)).rejects.toThrow("HTTP 403");
  expect(request).toHaveBeenCalledTimes(3);
});

it("reports the active local USD tier to LiteLLM, ignoring requested key overrides", async () => {
  const { GET } = await import("@/app/api/key/info/route.js");
  const { a, b } = await configure([
    { ...quota, weight: 10, value: 8 }, { ...quota, weight: 10, value: 4, reset: "weekly" },
  ], [], { ...usd, reset: "monthly" });
  const read = () => GET(new Request(`http://localhost/key/info?key=${b.key}`, { headers: { Authorization: `Bearer ${a.key}` } }));
  expect((await GET(new Request("http://localhost/key/info"))).status).toBe(401);
  await db.updateApiKey(a.id, { quotaAccess: "full" });
  await send(a, "model", { cost: 1 });
  const first = await read();
  expect(first.headers.get("cache-control")).toContain("no-store");
  expect(await first.json()).toEqual({ info: { max_budget: 4, spend: 1, budget_duration: "7d", budget_reset_at: expect.any(String), expires: null } });
  await send(a, "model", { cost: 3 });
  expect(await (await read()).json()).toMatchObject({ info: { max_budget: 10, spend: 0, budget_duration: "1mo" } });
  await send(a, "model", { cost: 11 });
  expect(await (await read()).json()).toMatchObject({ info: { max_budget: 10, spend: 11 } });
  await db.updateApiKey(a.id, { isActive: false });
  expect((await read()).status).toBe(401);
});

it("does not present token limits or model-specific balances as global dollar caps", async () => {
  const { GET } = await import("@/app/api/key/info/route.js");
  const { a } = await configure([{ ...quota, scope: ["openai/special"] }], [], { ...usd, type: "tokens" });
  await send(a, "special", { cost: 2, prompt_tokens: 1 });
  const response = await GET(new Request("http://localhost/api/key/info", { headers: { "x-api-key": a.key } }));
  expect(await response.json()).toEqual({ info: { spend: 2, max_budget: null, budget_duration: null, budget_reset_at: null, expires: null } });
});

it("charges equal weights together, skips the entire depleted tier, then uses the base before a reserve", async () => {
  const { a } = await configure([
    { ...quota, weight: 1, value: 4 },
    { ...quota, weight: 50, value: 2, scope: ["openai/special"] },
    { ...quota, weight: 50, type: "tokens", value: 100 },
  ], [], { ...usd, value: 3 }, 20);
  const base = async () => (await db.getApiKeyPeriodUsage(a.key, "never")).cost;
  await send(a, "special", { cost: 2, prompt_tokens: 7 });
  expect(await usage(a)).toEqual([2, 7, 0]);
  expect(await base()).toBe(0);
  await send(a, "other", { cost: 1, prompt_tokens: 5 });
  expect(await usage(a)).toEqual([2, 12, 0]);
  expect(await gate(a, "openai/special")).toBeNull();
  await send(a, "special", { cost: 3, prompt_tokens: 5 });
  expect(await base()).toBe(3);
  expect(await usage(a)).toEqual([2, 12, 0]);
  expect(await gate(a, "openai/special")).toBeNull();
  await send(a, "special", { cost: 4, prompt_tokens: 6 });
  expect(await usage(a)).toEqual([2, 12, 4]);
  expect(await base()).toBe(3);
  expect((await gate(a, "openai/special")).status).toBe(429);
  expect(await gate(a, "openai/other")).toBeNull();
});

it("moves the base to the first tier and preserves balances when a weight changes", async () => {
  const { a, set } = await configure([{ ...quota, weight: 1 }, { ...quota, weight: 50 }], [], { ...usd, value: 1 }, 50);
  await send(a, "model", { cost: 1 });
  expect(await usage(a)).toEqual([1, 0]);
  await send(a, "model", { cost: 2 });
  expect(await usage(a)).toEqual([1, 2]);
  const edited = await sets.saveQuotaSet({ ...set, quotas: set.quotas.map(q => ({ ...q, weight: 100 })) }, "update");
  expect(edited.error).toBeUndefined();
  await send(a, "model", { cost: 3 });
  expect(await usage(a)).toEqual([5, 4]);
  expect((await db.getApiKeyPeriodUsage(a.key, "never")).cost).toBe(1);
});

it("honors an exhausted hard stop even when lower tiers are unused", async () => {
  const { a } = await configure([{ ...quota, weight: 10, stopOnExhaustion: true, value: 1 }, quota], [], usd);
  await send(a, "model", { cost: 1 });
  expect((await gate(a, "openai/model")).status).toBe(429);
  expect(await usage(a)).toEqual([1, 0]);
});

it("uses synthetic prices only when missing, preserves explicit zero, and applies the first matching rate", async () => {
  const { a } = await configure([quota], [
    { mode: "perMillion", scope: ["openai/special"], input: 1, output: 5 },
    { mode: "multiplier", scope: [], value: 2 },
  ]);
  const tokens = { prompt_tokens: 1000000, completion_tokens: 500000 };
  await send(a, "unknown-model-907", tokens);
  expect(await usage(a)).toEqual([8]);
  await send(a, "unknown-model-907", { ...tokens, cost: 0 });
  expect(await usage(a)).toEqual([8]);
  await db.updatePricing({ openai: { "explicit-free": { input: 0, output: 0 } } });
  await send(a, "explicit-free", tokens);
  expect(await usage(a)).toEqual([8]);
  await send(a, "special", { ...tokens, cost: 100 });
  expect(await usage(a)).toEqual([11.5]);
  expect((await gate(a, "openai/special")).status).toBe(429);
});

it("allows async only by explicit opt-in for a quota set, retaining access controls and sync limits after backup restore", async () => {
  const { a } = await configure([{ ...quota, value: 1 }]);
  await send(a, "allowed", { cost: 1 });
  const req = new Request("http://localhost/v1/responses", { headers: { "x-api-key": a.key } });
  const submit = async model => asyncApi.authorizeAsyncSubmission(await asyncApi.authenticateAsync(req), "openai", model);
  expect((await submit("allowed")).status).toBe(403);
  const { PUT } = await import("@/app/api/keys/[id]/route.js");
  const update = value => PUT(dashboardRequest("http://localhost/api/keys/" + a.id, { method: "PUT", body: JSON.stringify({
    allowAsyncWithQuota: value, access: { restricted: true, allow: ["openai/allowed"] },
  }) }), { params: Promise.resolve({ id: a.id }) });
  expect((await update("true")).status).toBe(400);
  expect((await update(true)).status).toBe(200);
  await db.importDb(await db.exportDb());
  expect(await submit("allowed")).toBeNull();
  expect((await submit("not-allowed")).status).toBe(403);
  expect((await gate(await db.getApiKeyById(a.id), "openai/allowed")).status).toBe(429);
});

it("charges matching weights across templates once, using ordered rates and retaining spent balances after relinking", async () => {
  const fixed = value => ({ mode: "fixed", value, scope: [] });
  const { a, b, set } = await configure([{ ...quota, weight: 10, value: 5 }], [fixed(2)], usd);
  const { set: more } = await sets.saveQuotaSet({ name: "Additional", baseWeight: 10,
    quotas: [{ ...quota, weight: 10 }, { ...quota, weight: 1, value: 3, stopOnExhaustion: true }],
    rates: [fixed(3)], synthetic: { input: 0, output: 0 } }, "create");
  const assign = async quotaSetIds => {
    expect(await sets.assignQuotaSet({ keyIds: [a.id], quotaSetIds })).toEqual({ ok: true });
    return db.getApiKeyById(a.id);
  };
  const linked = await assign([set.id, more.id]);
  await send(linked, "model", { cost: 50 });
  expect(await usage(linked)).toEqual([2, 2, 0]);
  expect((await db.getApiKeyPeriodUsage(a.key, "never")).cost).toBe(0);
  const reordered = await assign([more.id, set.id]);
  await send(reordered, "model", { cost: 50 });
  expect(await usage(reordered)).toEqual([5, 5, 0]);
  expect((await db.getApiKeyPeriodUsage(a.key, "never")).cost).toBe(3);
  await send(reordered, "model", { cost: 50 });
  expect(await usage(reordered)).toEqual([5, 5, 3]);
  expect((await gate(reordered, "openai/model")).status).toBe(429);
  expect(await usage(await assign([more.id]))).toEqual([5, 3]);
  expect(await usage(await assign([set.id, more.id]))).toEqual([5, 5, 3]);
  expect(await usage(b)).toEqual([0]);
});

it("applies personal rates before templates and retains per-key quota IDs when edited without templates", async () => {
  const { a, set } = await configure([quota], [{ mode: "fixed", value: 2, scope: [] }]);
  const save = async changes => {
    expect(await sets.assignQuotaSet({ keyIds: [a.id], ...changes })).toEqual({ ok: true });
    return db.getApiKeyById(a.id);
  };
  const scoped = ["openai/special"];
  let key = await save({ personalQuotaSet: { name: "Private", synthetic: { input: 1, output: 1 },
    quotas: [{ ...quota, value: 4 }, { ...quota, type: "tokens", scope: scoped }],
    rates: [{ mode: "fixed", value: 1, scope: scoped }] } });
  await send(key, "special", { prompt_tokens: 4, cost: 20 });
  await send(key, "other", { cost: 20 });
  expect(await usage(key)).toEqual([3, 4, 3]);
  expect((await engine.getQuotaSummary(key)).quotaStatuses.map(q => q.setId)).toEqual([key.personalQuotaSet.id, key.personalQuotaSet.id, set.id]);
  key = await save({ quotaSetIds: [], personalQuotaSet: { ...key.personalQuotaSet, name: "Renamed" } });
  await send(key, "special", { prompt_tokens: 2 });
  expect(await usage(key)).toEqual([4, 6]);
  expect((await gate(key, "openai/special")).status).toBe(429);
  const req = new Request("http://localhost/v1/responses", { headers: { "x-api-key": key.key } });
  expect((await asyncApi.authorizeAsyncSubmission(await asyncApi.authenticateAsync(req), "openai", "special")).status).toBe(403);
  expect(await gate(await save({ personalQuotaSet: null }), "openai/special")).toBeNull();
});
