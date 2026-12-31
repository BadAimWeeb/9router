import { dashboardRequest } from "../auth/dashboardRequest.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Exercise the real key store, admission resolver, settings and both routes.
// Stop at provider I/O: no real credentials, refreshes or external requests.
const io = vi.hoisted(() => ({ usage: vi.fn(), refresh: vi.fn(), connections: vi.fn() }));
vi.mock("open-sse/services/usage.js", () => ({ getUsageForProvider: io.usage }));
vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({ refreshAndUpdateCredentials: io.refresh }));
vi.mock("@/lib/localDb", async importOriginal => ({ ...await importOriginal(), getProviderConnections: io.connections }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "quota-tests" }));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-upstream-test-"));
const groupId = "d13fcb75-661d-48b7-a1c9-85485b2b9c1b";
const account = (provider, suffix) => ({
  id: `private-${suffix}`, name: `Account ${suffix}`, email: `${suffix}@example.org`, provider,
  authType: "oauth", accessToken: "upstream-secret", providerSpecificData: { accountId: "private-account" },
});
const connections = [account("codex", "one"), account("codex", "two"), account("claude", "three"), account("github", "four")];
const resetAt = "2030-02-04T00:00:00.000Z";
const usage = c => ({ plan: "Pro", message: `debug ${c.email} ${c.accessToken}`,
  quotas: { weekly: { used: 2, total: 8, unit: "requests", resetAt, debug: c.email } } });
let db, current, upstream, kimi, lite, updateKey, createKey, access, key;
beforeAll(async () => {
  vi.stubEnv("DATA_DIR", dir);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  access = await import("@/sse/services/keyAccess.js");
  current = (await import("@/app/api/v1/key/route.js")).GET;
  upstream = (await import("@/app/api/quota/route.js")).GET;
  kimi = (await import("@/app/api/v1/usages/route.js")).GET;
  lite = (await import("@/app/api/key/info/route.js")).GET;
  updateKey = (await import("@/app/api/keys/[id]/route.js")).PUT;
  createKey = (await import("@/app/api/keys/route.js")).POST;
  await db.updateSettings({ quotaVisibility: { codex: { hidden: ["weekly"] }, github: { hidden: ["secret-model"] } },
    keyModelGroups: [{ id: groupId, name: "Assigned", allow: ["TEAM", "@group/unknown"] }] });
  await db.setModelAlias("tool", "cx/gpt-5");
  await db.createCombo({ name: "Team", models: ["tool", "claude/sonnet"] });
});
beforeEach(async () => {
  vi.clearAllMocks();
  io.usage.mockImplementation(usage);
  io.refresh.mockImplementation(connection => ({ connection }));
  io.connections.mockResolvedValue(connections);
  key = await db.createApiKey("Private key", "test", { limit: { type: "usd", value: 15, reset: "never" } });
});
afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function request(path = "api/v1/key", token = key.key) {
  return new Request(`http://localhost/${path}?force=1&mode=full&quotaProviders=github`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}
const update = body => updateKey(dashboardRequest(`http://localhost/api/keys/${key.id}`, {
  method: "PUT", body: JSON.stringify(body),
}), { params: Promise.resolve({ id: key.id }) });
const read = async () => (await (await current(request())).json()).data;

it("never grants provider access via URL parameters, local-only formats, or malformed stored modes", async () => {
  for (const mode of ["none", "bad-backup"]) {
    const adapter = await (await import("@/lib/db/driver.js")).getAdapter();
    adapter.run("UPDATE apiKeys SET quotaAccess = ? WHERE id = ?", [mode, key.id]);
    expect(await read()).not.toHaveProperty("upstream_quotas");
    expect((await upstream(request("api/quota"))).status).toBe(403);
  }
  await update({ quotaAccess: "full", localQuotaAccess: false });
  expect(await (await kimi(request("v1/usages"))).json()).toEqual({ limits: [
    { name: "Base budget (USD)", detail: { limit: 15, used: 0, remaining: 15, resetTime: null } },
  ] });
  expect(await (await lite(request("key/info"))).json()).toEqual({ info: {
    spend: 0, max_budget: 15, budget_duration: null, budget_reset_at: null, expires: null,
  } });
  expect(io.connections).not.toHaveBeenCalled();
});

it("rejects missing, unknown, expired and inactive credentials before any provider work", async () => {
  for (const route of [current, kimi, lite]) expect((await route(request("v1/key", null))).status).toBe(401);
  for (const route of [current, upstream, kimi, lite]) expect((await route(request("v1/key", "unknown"))).status).toBe(401);
  for (const change of [{ expiresAt: "2000-01-01" }, { expiresAt: null, isActive: false }]) {
    await update({ ...change, quotaAccess: "full" });
    for (const route of [current, upstream, kimi, lite]) expect((await route(request())).status).toBe(401);
  }
  expect(io.connections).not.toHaveBeenCalled();
});

it("applies group, combo and alias scopes before fetching; hides identities in successes and failures on both routes", async () => {
  await update({ quotaAccess: "anonymized-account", access: { restricted: true, allow: [`@group/${groupId}`] } });
  io.usage.mockImplementation(c => {
    if (c.provider === "claude") throw new Error(`${c.email} ${c.accessToken}`);
    return usage(c);
  });
  const data = await read();
  expect(data).toMatchObject({ limit: 15, usage: 0, local_quotas: [{ remaining: 15 }] });
  const result = data.upstream_quotas;
  expect(result).toMatchObject({ mode: "anonymized-account", aggregated: [],
    connections: [1, 2].map(() => ({ provider: "codex", id: expect.stringMatching(/^conn-/), email: null,
      quotas: { weekly: { total: 8, remaining: 6, resetAt } } })),
    errors: [{ provider: "claude", connectionId: expect.stringMatching(/^conn-/), error: "unavailable" }],
  });
  expect(result.connections[0].name).toBe(result.connections[0].id);
  expect(result.connections[0].id).not.toBe(result.connections[1].id);
  const separate = await (await upstream(request("api/quota"))).json();
  expect(separate.connections.map(c => c.id)).toEqual(result.connections.map(c => c.id));
  expect(separate.errors).toEqual(result.errors);
  for (const view of [result, separate]) {
    expect(JSON.stringify(view)).not.toMatch(/private-|Account |example\.org|upstream-secret|github|quotaVisibility|secret-model/);
  }
  expect(io.refresh.mock.calls.some(([c]) => c.provider === "github")).toBe(false);
  expect(io.usage.mock.calls.every(([c, , opts]) => c.provider !== "github" && opts.force)).toBe(true);
});

it("sums compatible accounts, keeps anonymous singletons and respects provider wildcards", async () => {
  await update({ quotaAccess: "anonymized-aggregate", access: { restricted: true, allow: ["cx/*", "claude/model"] } });
  const { upstream_quotas: result } = await read();
  expect(result.aggregated).toMatchObject([{ provider: "codex", connections: 2, quotas: { weekly: { used: 4, total: 16, unit: "requests" } } }]);
  expect(result.connections).toMatchObject([{ provider: "claude", name: expect.stringMatching(/^conn-/) }]);
  expect(JSON.stringify(result)).not.toMatch(/private-|Account |example\.org|upstream-secret|github/);
});

it.each([
  ["codex", "session", "weekly", "spark_session", "spark_weekly"],
  ["claude", "session (5h)", "weekly (7d)", null, "weekly sonnet (7d)"],
])("counts only usable five-hour capacity for %s in aggregate mode", async (provider, session, weekly, separateSession, separateWeekly) => {
  const hourReset = "2030-02-01T05:00:00.000Z";
  const window = (used, resetAt) => ({ used, total: 100, resetAt });
  const blocked = account(provider, "blocked");
  io.connections.mockResolvedValue([blocked, account(provider, "available"), account("github", "unrelated")]);
  io.usage.mockImplementation(c => ({ quotas: {
    [session]: window(20, hourReset),
    [weekly]: window(c.id === "private-available" ? 60 : 100, resetAt),
    [separateWeekly]: window(40, resetAt),
    ...(separateSession && { [separateSession]: window(10, hourReset) }),
  } }));

  await update({ quotaAccess: "anonymized-aggregate" });
  const result = await (await upstream(request("api/quota"))).json();
  expect(result.aggregated).toMatchObject([{ provider, quotas: {
    [session]: { used: 120, total: 200 },
    [weekly]: { used: 160, total: 200, resetAt },
    ...(separateSession && { [separateSession]: { used: 20, total: 200, resetAt: hourReset } }),
  } }]);
  expect(result.aggregated[0].quotas[session]).not.toHaveProperty("resetAt");
  expect(result.connections[0].quotas[session]).toMatchObject({ used: 20, remainingPercentage: 80 });

  io.connections.mockResolvedValue([blocked]);
  expect((await read()).upstream_quotas.connections[0].quotas[session]).toMatchObject({
    used: 100, remainingPercentage: 0, exhausted: true, resetAt,
  });
  for (const quotaAccess of ["full", "anonymized-account"]) {
    await update({ quotaAccess });
    expect((await read()).upstream_quotas.connections[0].quotas[session]).toMatchObject({
      used: 20, remainingPercentage: 80, resetAt: hourReset,
    });
  }
});

it("gates Antigravity model quotas by weekly pool without fabricating five-hour quotas", async () => {
  const window = (used, at = resetAt) => ({ used, total: 1000, resetAt: at });
  io.connections.mockResolvedValue([account("antigravity", "first"), account("antigravity", "second")]);
  io.usage.mockImplementation(c => ({ quotas: {
    gemini_weekly: window(1000),
    ...(c.id !== "private-first" && { gemini_argon_weekly: window(100) }),
    claude_gpt_weekly: window(100),
    "gemini-4-neon": window(50, "2030-02-01T05:00:00.000Z"),
    "gemini-4-argon-high": window(50),
    "claude-opus-5-5": window(50),
    "gemini-3.1-flash-image": window(50),
  } }));
  await update({ quotaAccess: "anonymized-aggregate", quotaProviders: ["antigravity"] });
  const mixed = (await read()).upstream_quotas.connections;
  expect(mixed[0].quotas["gemini-4-argon-high"]).toMatchObject({ used: 1000, resetAt, remainingPercentage: 0 });
  expect(mixed[1].quotas["gemini-4-argon-high"]).toMatchObject({ used: 50 });
  io.connections.mockResolvedValue([account("antigravity", "second"), account("antigravity", "third")]);
  const [{ quotas }] = (await read()).upstream_quotas.aggregated;
  expect(Object.keys(quotas).some(key => key.endsWith("_session"))).toBe(false);
  expect(quotas).toMatchObject({
    gemini_weekly: { used: 2000 },
    "gemini-4-neon": { used: 2000, resetAt, nextReplenishment: { at: resetAt, amount: 2000 } },
    "gemini-4-argon-high": { used: 100 },
    "claude-opus-5-5": { used: 100 },
    "gemini-3.1-flash-image": { used: 100 },
  });
});

it.each([
  ["opencode-go", "Rolling", "Weekly"],
  ["clinepass", "Session (5h)", "Weekly (7d)"],
  ["commandcode", "Session (5h)", "Weekly"],
])("excludes %s capacity blocked by weekly or monthly exhaustion", async (provider, shortKey, weeklyKey) => {
  const hourReset = "2030-02-01T05:00:00.000Z";
  const monthReset = "2030-03-01T00:00:00.000Z";
  io.connections.mockResolvedValue([account(provider, "monthly"), account(provider, "weekly")]);
  io.usage.mockImplementation(c => {
    const monthly = c.id === "private-monthly";
    return {
      ...(provider === "commandcode" && monthly && { monthlyAllowance: { exhausted: true, resetAt: monthReset } }),
      quotas: {
        [shortKey]: { used: 20, total: 100, resetAt: hourReset },
        [weeklyKey]: { used: monthly ? 50 : 100, total: 100, resetAt },
        ...(provider === "commandcode"
          ? { Credits: { used: 95, total: 100, resetAt: monthReset } }
          : { Monthly: { used: monthly ? 100 : 70, total: 100, resetAt: monthReset } }),
      },
    };
  });
  await update({ quotaAccess: "anonymized-aggregate", quotaProviders: [provider] });
  const [{ quotas }] = (await read()).upstream_quotas.aggregated;
  expect(quotas[shortKey]).toEqual({ used: 200, total: 200, nextReplenishment: { at: resetAt, amount: 100 } });
  expect(quotas[weeklyKey]).toEqual({ used: 200, total: 200, nextReplenishment: { at: resetAt, amount: 100 } });
  if (provider === "commandcode") expect(quotas.Credits.used).toBe(190);
  else expect(quotas.Monthly.used).toBe(170);
});

it("reports the first actual gain, summing simultaneous progressive replenishments", async () => {
  const early = "2030-02-01T05:00:00.000Z";
  const later = "2030-02-07T00:00:00.000Z";
  const windows = [[0, early, 2], [30, resetAt, 2], [25, resetAt, 3], [70, later, 4],
    [40, null, 2], [85, "2000-01-01T00:00:00.000Z", 2], [50, early, null]];
  io.connections.mockResolvedValue(windows.map((_, index) => account("synthetic", index)));
  io.usage.mockImplementation(c => {
    const [used, at, nextReplenishAmount] = windows[Number(c.id.slice("private-".length))];
    return { quotas: { Weekly: { used, total: 100, resetAt: at, nextReplenishAmount } } };
  });
  await update({ quotaAccess: "anonymized-aggregate", quotaProviders: ["synthetic"] });
  const [{ quotas }] = (await read()).upstream_quotas.aggregated;
  expect(quotas.Weekly).toEqual({ used: 300, total: 700, nextReplenishment: { at: resetAt, amount: 5 } });
});

it("does not promise a refill before every blocker clears or before the original window recovers", async () => {
  const short = { used: 75, total: 100, resetAt: "2030-02-07T00:00:00.000Z" };
  const monthly = { used: 100, total: 100, resetAt };
  io.connections.mockResolvedValue([account("opencode-go", "early-month")]);
  io.usage.mockResolvedValue({ quotas: { Rolling: short, Weekly: { ...monthly, resetAt: null }, Monthly: monthly } });
  await update({ quotaAccess: "anonymized-aggregate", quotaProviders: ["opencode-go"] });
  const projected = async () => (await read()).upstream_quotas.connections[0].quotas.Rolling;
  const unknown = await projected();
  expect(unknown).toMatchObject({ used: 100, remaining: 0, resetAt: null });
  expect(unknown).not.toHaveProperty("nextReplenishment");
  io.usage.mockResolvedValue({ quotas: { Rolling: short, Monthly: monthly } });
  expect(await projected()).toMatchObject({ nextReplenishment: { at: resetAt, amount: 25 } });
  io.usage.mockResolvedValue({ quotas: { Rolling: { ...short, used: 100 }, Monthly: monthly } });
  expect(await projected()).toMatchObject({ nextReplenishment: { at: short.resetAt, amount: 100 } });
});

it("keeps Inference Pass usage separate when several keys may share the same allowance", async () => {
  io.connections.mockResolvedValue(["a", "b"].map(id => ({ ...account("inference-net", id), authType: "apikey" })));
  io.usage.mockResolvedValue({ quotas: { weekly: { used: 75, total: 100, unit: "%" } } });
  await update({ quotaAccess: "anonymized-aggregate", quotaProviders: ["inference-net"] });
  const { upstream_quotas: result } = await read();
  expect(result.aggregated).toEqual([]);
  expect(result.connections.map(row => row.quotas.weekly.remaining)).toEqual([25, 25]);
});

it("keeps Token Harbor allowance per connection and preserves explicit exhaustion at rounded 100%", async () => {
  io.connections.mockResolvedValue(["a", "b"].map(id => ({ ...account("tokenharbor", id), authType: "apikey" })));
  io.usage.mockImplementation(c => {
    const exhausted = c.id === "private-b";
    return { quotas: { pass: { used: exhausted ? 99 : 100, total: 100, unit: "%", resetAt, exhausted } } };
  });
  await update({ quotaAccess: "anonymized-aggregate", quotaProviders: ["tokenharbor"] });
  const { upstream_quotas: result } = await read();
  expect(result.aggregated).toEqual([]);
  expect(result.connections.map(row => row.quotas.pass)).toMatchObject([
    { used: 100, total: 100, unit: "%", resetAt, exhausted: false, remaining: 0 },
    { used: 99, total: 100, unit: "%", resetAt, exhausted: true, remaining: 0, remainingPercentage: 0 },
  ]);
});

it("separates explicit quota providers from inference permission, including empty lists, reset and malformed data", async () => {
  const restricted = { restricted: true, allow: ["claude/sonnet"] };
  await update({ quotaAccess: "full", quotaProviders: ["cx"], access: restricted });
  const ctx = await access.buildKeyAccessContext(await db.getApiKeyById(key.id));
  expect((await access.enforceKeyAccess(ctx, "cx/gpt-5")).status).toBe(403);
  expect(await access.enforceKeyAccess(ctx, "claude/sonnet")).toBeNull();
  for (const result of [(await read()).upstream_quotas, await (await upstream(request("api/quota"))).json()]) {
    expect(result.connections.map(c => c.id)).toEqual(["private-one", "private-two"]);
    expect(result.connections[0]).toMatchObject({ name: "Account one", email: "one@example.org", plan: "Pro" });
    expect(result.quotaVisibility).toEqual({ codex: { hidden: ["weekly"] } });
    expect(JSON.stringify(result)).not.toMatch(/github|claude|secret-model|upstream-secret|private-account/);
  }
  expect(io.refresh.mock.calls.every(([c]) => c.provider === "codex")).toBe(true);
  for (const quotaProviders of [true, "codex", [""], ["cx/gpt-5"], [{}], ["*"]]) {
    expect((await update({ quotaProviders })).status).toBe(400);
  }
  expect((await db.getApiKeyById(key.id)).quotaProviders).toEqual(["cx"]);
  await update({ quotaProviders: null });
  expect((await read()).upstream_quotas.connections.map(c => c.provider)).toEqual(["claude"]);
  await update({ quotaProviders: [], access: { restricted: false, allow: [] } });
  io.refresh.mockClear();
  expect((await read()).upstream_quotas).toEqual({ mode: "full", connections: [], aggregated: [], errors: [], quotaVisibility: {} });
  const adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  adapter.run("UPDATE apiKeys SET quotaProviders = 'invalid-json' WHERE id = ?", [key.id]);
  expect((await read()).upstream_quotas.connections).toEqual([]);
  expect(io.refresh).not.toHaveBeenCalled();
});

it("creates scoped keys atomically and never grants upstream access from a local flag or list alone", async () => {
  const post = changes => createKey(dashboardRequest("http://localhost/api/keys", {
    method: "POST", body: JSON.stringify({ name: "Created", localQuotaAccess: false, ...changes }),
  }));
  expect((await post({ quotaAccess: "full", quotaProviders: [null] })).status).toBe(400);
  key = await (await post({ quotaProviders: ["codex"] })).json();
  expect(await read()).not.toHaveProperty("upstream_quotas");
  key = await (await post({ quotaAccess: "full", quotaProviders: ["claude"] })).json();
  expect((await read()).upstream_quotas.connections.map(c => c.provider)).toEqual(["claude"]);
});

it("keeps local balances on a global upstream failure and never reflects the exception", async () => {
  await update({ quotaAccess: "full" });
  io.connections.mockRejectedValue(new Error("secret backend failure"));
  const result = await read();
  expect(result).toMatchObject({ limit: 15, usage: 0, upstream_quotas: { mode: "full", error: "unavailable" } });
  const standalone = await upstream(request("api/quota"));
  expect(standalone.status).toBe(500);
  expect(JSON.stringify([result, await standalone.json()])).not.toContain("secret backend failure");
});
