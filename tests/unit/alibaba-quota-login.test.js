import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

vi.mock("../../src/lib/alibabaModels.js", () => ({ resolveAlibabaModels: async () => ({ models: [{ id: "qwen4-max" }] }) }));
const browser = vi.hoisted(() => ({ start: vi.fn(), get: vi.fn(), close: vi.fn() }));
vi.mock("open-sse/services/webLogin.js", () => ({
  startBrowserLoginSession: browser.start, getBrowserLoginSession: browser.get, closeBrowserLoginSession: browser.close,
}));

const localFetch = globalThis.fetch;
const connections = [];
let directory, db, repo, adapter, login, quota;
beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "9router-alibaba-quota-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.resetModules();
  login = await import("../../src/lib/alibabaQuotaLogin.js");
  quota = await import("../../src/lib/alibabaQuota.js");
  db = await import("../../src/lib/db/index.js");
  repo = await import("../../src/lib/db/repos/alibabaQuotaSessionsRepo.js");
  adapter = await (await import("../../src/lib/db/driver.js")).getAdapter();
});
afterAll(async () => {
  adapter?.close();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});
afterEach(async () => {
  for (const { id } of connections.splice(0)) {
    login.cancelAlibabaQuotaLogin(id);
    await quota.disconnectAlibabaQuota(id);
    await db.deleteProviderConnection(id);
  }
  vi.unstubAllGlobals();
});

function gateway(data) {
  return Response.json({ data: { DataV2: { data: { data } } } });
}

async function start(provider) {
  const connection = await db.createProviderConnection({ name: `quota-test-${provider}`, provider, authType: "apikey", apiKey: "inference-test-key" });
  connections.push(connection);
  const signIn = new URL(await login.beginAlibabaQuotaLogin(connection));
  expect(signIn.pathname).toBe("/console-login");
  expect(signIn.searchParams.has("needapikey")).toBe(false);
  const callback = new URL(`http://${signIn.searchParams.get("notice")}`);
  expect(callback.hostname).toBe("127.0.0.1");
  return { connection, signIn, callback };
}

it.each([
  ["alitp-intl", "ap-southeast-1", { per1MonthPercentage: 0.25, per1MonthResetTime: 1798761600000 }, "1-month quota", 25, 100, "%"],
  ["alicode", "cn-beijing", { codingPlanInstanceInfos: [{ status: "VALID", codingPlanQuotaInfo: { per5HourUsedQuota: 3, per5HourTotalQuota: 10, per5HourQuotaNextRefreshTime: 1798761600 } }] }, "5-hour quota", 3, 10, "requests"],
  ["alicode-intl", "ap-southeast-1", { codingPlanInstanceInfos: [{ status: "VALID", codingPlanQuotaInfo: { perWeekUsedQuota: 0, perWeekTotalQuota: 25, perWeekQuotaNextRefreshTime: 1798761600000 } }] }, "Weekly quota", 0, 25, "requests"],
  ["alims-intl", "ap-southeast-1", { freeTierQuotas: [{ model: "qwen4-max", quotaStatus: "VALID", quotaInitTotal: 100, quotaTotal: 0, quotaValidityPeriod: 1798761600000 }] }, "qwen4-max", 100, 100, "tokens"],
])("connects %s on loopback and reads only reported quotas", async (provider, region, payload, label, used, total, unit) => {
  const { connection, signIn, callback } = await start(provider);
  const upstream = vi.fn().mockResolvedValueOnce(gateway(payload)).mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", upstream);
  const invalid = new URL(callback);
  invalid.searchParams.set("state", "different-state");
  expect((await localFetch(invalid)).status).toBe(400);
  expect((await localFetch(callback, { headers: { Origin: "https://unrelated.test" } })).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
  const response = await localFetch(callback, {
    method: "POST", headers: { Origin: signIn.origin }, body: new URLSearchParams({ access_token: "console-test-token" }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("access-control-allow-origin")).toBe(signIn.origin);
  expect(login.getAlibabaQuotaLoginStatus(connection.id)).toBe("connected");
  expect(await quota.getAlibabaQuota(connection)).toMatchObject({ quotas: { [label]: { used, total, unit, resetAt: "2027-01-01T00:00:00.000Z" } } });
  expect(upstream).toHaveBeenCalledTimes(1);
  const [url, options] = upstream.mock.calls[0];
  expect(new URL(url).hostname).toBe(region === "cn-beijing" ? "bailian-cs.console.aliyun.com" : "bailian-singapore-cs.alibabacloud.com");
  expect(options.headers.Authorization).toBe("Bearer console-test-token");
  expect(options.redirect).toBe("error");
  expect(options.body.get("region")).toBe(region);
  if (provider === "alims-intl") expect(JSON.parse(options.body.get("params")).Data.queryFreeTierQuotaRequest.models).toEqual(["qwen4-max"]);
  expect(await quota.getAlibabaQuota(connection, { force: true })).toEqual({ message: expect.stringContaining("expired") });
  expect(await quota.hasAlibabaQuotaSession(connection)).toBe(false);
});

it.each([
  [false, () => {}, "did not send a usable console session"],
  [true, () => new Response(null, { status: 401 }), "rejected the console session"],
  [true, () => new Response("private-upstream-data", { status: 403 }), "HTTP 403"],
  [true, () => new Response("private-upstream-data"), "non-JSON quota response"],
  [true, () => Response.json({ data: { success: false, message: "private-upstream-data" } }), "did not return an authorized quota response"],
  [true, () => Promise.reject(new Error("private-upstream-data")), "could not reach the Alibaba quota endpoint"],
])("reports the quota login failure safely: token=%s, %s, %s", async (withToken, reply, message) => {
  const { connection, callback } = await start("alitp-intl");
  const upstream = vi.fn(reply);
  vi.stubGlobal("fetch", upstream);
  const response = await localFetch(callback, {
    method: "POST", body: new URLSearchParams(withToken ? { access_token: "private-console-token" } : {}),
  });
  expect(response.status).toBe(400);
  const status = login.getManagedAlibabaQuotaLogin(connection.id);
  expect(status).toMatchObject({ status: "failed", error: expect.stringContaining(message) });
  expect(await response.text()).toBe(status.error);
  expect(status.error).not.toMatch(/private-(upstream-data|console-token)/);
  expect(upstream).toHaveBeenCalledTimes(Number(withToken));
  expect(await quota.hasAlibabaQuotaSession(connection)).toBe(false);
});

it("does not save a session if the operator cancels while quota authorization is pending", async () => {
  const { connection, callback } = await start("alitp-intl");
  let complete;
  const upstream = vi.fn(() => new Promise((resolve) => { complete = resolve; }));
  vi.stubGlobal("fetch", upstream);
  const request = localFetch(callback, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accessToken: "console-test-token" }),
  });
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
  login.cancelAlibabaQuotaLogin(connection.id);
  complete(gateway({ per1MonthPercentage: 0 }));
  expect((await request).status).toBe(400);
  expect(await quota.hasAlibabaQuotaSession(connection)).toBe(false);
});

it("reopens the encrypted session without the process cache and removes it on disconnect", async () => {
  const { connection, callback } = await start("alitp-intl");
  const token = "restart-only-console-token";
  const upstream = vi.fn(async () => gateway({ per1MonthPercentage: 0.25 }));
  vi.stubGlobal("fetch", upstream);
  expect((await localFetch(callback, { method: "POST", body: new URLSearchParams({ access_token: token }) })).status).toBe(200);
  const sealed = await repo.getAlibabaQuotaSession(connection);
  expect(Buffer.from(sealed, "base64").includes(token)).toBe(false);
  expect(await readFile(path.join(directory, "alibaba-quota.key"))).toHaveLength(32);
  if (process.platform !== "win32") expect((await stat(path.join(directory, "alibaba-quota.key"))).mode & 0o777).toBe(0o600);
  expect(JSON.stringify(await db.exportDb())).not.toContain(sealed);
  await expect(repo.decryptAlibabaQuotaToken({ ...connection, id: "another-connection" }, sealed)).rejects.toThrow();
  adapter.close();
  delete globalThis._dbAdapter;
  delete globalThis._alibabaQuotaSessions;
  vi.resetModules();
  adapter = await (await import("../../src/lib/db/driver.js")).getAdapter();
  db = await import("../../src/lib/db/index.js");
  repo = await import("../../src/lib/db/repos/alibabaQuotaSessionsRepo.js");
  quota = await import("../../src/lib/alibabaQuota.js");
  login = await import("../../src/lib/alibabaQuotaLogin.js");
  expect(await quota.hasAlibabaQuotaSession(connection)).toBe(true);
  expect(await quota.getAlibabaQuota(connection)).toMatchObject({ quotas: { "1-month quota": { used: 25 } } });
  expect(upstream.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${token}`);
  await quota.disconnectAlibabaQuota(connection.id);
  expect(await quota.hasAlibabaQuotaSession(connection)).toBe(false);
  expect(await quota.getAlibabaQuota(connection)).not.toHaveProperty("quotas");
});

it("drops saved console sessions when the provider connection is removed", async () => {
  const { connection, callback } = await start("alitp-intl");
  vi.stubGlobal("fetch", async () => gateway({ per1MonthPercentage: 0 }));
  expect((await localFetch(callback, { method: "POST", body: new URLSearchParams({ access_token: "delete-console-token" }) })).status).toBe(200);
  await db.deleteProviderConnection(connection.id);
  expect(await quota.hasAlibabaQuotaSession(connection)).toBe(false);
});

it("keeps the callback on the server and exposes only the viewer to the dashboard", async () => {
  const { connection } = await start("alitp-intl");
  login.cancelAlibabaQuotaLogin(connection.id);
  const viewer = { token: "viewer-capability" };
  browser.start.mockResolvedValue({ id: "embedded" });
  browser.get.mockReturnValue({ status: "running", viewer });
  const route = await import("../../src/app/api/oauth/alibaba-quota/[connectionId]/route.js");
  const context = { params: { connectionId: connection.id } };
  const request = (method, origin, cancel = false) => new Request(`https://dashboard.test/api/oauth/alibaba-quota/${connection.id}${cancel ? "?cancel=1" : ""}`, {
    method, headers: { origin, host: "dashboard.test" }, ...(method === "POST" ? { body: JSON.stringify({ profile: "work" }) } : {}),
  });
  browser.start.mockClear();
  expect((await route.POST(request("POST", "https://foreign.test"), context)).status).toBe(403);
  expect(browser.start).not.toHaveBeenCalled();
  const started = await route.POST(request("POST", "https://dashboard.test"), context);
  expect(started.status).toBe(202);
  expect(await started.json()).toEqual({ status: "pending", viewer });
  const [profile, url] = browser.start.mock.calls[0];
  expect(profile).toBe("work");
  const callback = new URL(`http://${new URL(url).searchParams.get("notice")}`);
  expect(callback.hostname).toBe("127.0.0.1");
  expect((await route.DELETE(request("DELETE", "https://foreign.test", true), context)).status).toBe(403);
  expect((await route.DELETE(request("DELETE", "https://dashboard.test", true), context)).status).toBe(200);
  expect(browser.close).toHaveBeenCalledWith("embedded");
  await expect(localFetch(callback)).rejects.toThrow();
});

it("keeps the viewer attached while verifying and times out an unresponsive authorization", async () => {
  const { connection } = await start("alitp-intl");
  login.cancelAlibabaQuotaLogin(connection.id);
  const viewer = { token: "verification-viewer" };
  browser.start.mockClear().mockResolvedValue({ id: "embedded" });
  browser.get.mockReturnValue({ status: "running", viewer });
  await login.startManagedAlibabaQuotaLogin(connection, "work");
  const callback = new URL(`http://${new URL(browser.start.mock.calls[0][1]).searchParams.get("notice")}`);
  let finish;
  let sent;
  const called = new Promise((resolve) => { sent = resolve; });
  vi.stubGlobal("fetch", () => new Promise((resolve) => { finish = resolve; sent(); }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const response = localFetch(callback, { method: "POST", body: new URLSearchParams({ access_token: "timeout-test-token" }) });
    await called;
    expect(login.getManagedAlibabaQuotaLogin(connection.id)).toEqual({ status: "verifying", viewer });
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await response).status).toBe(504);
    expect(login.getManagedAlibabaQuotaLogin(connection.id)).toMatchObject({ status: "failed", error: expect.stringContaining("timed out") });
    finish(gateway({ per1MonthPercentage: 0 }));
    expect(await quota.hasAlibabaQuotaSession(connection)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])("only saves a validated standard Studio key (standard=%s)", async (standard) => {
  const route = await import("../../src/app/api/oauth/alibaba-studio/[attemptId]/route.js");
  const attemptId = standard ? "e078ee6e-9846-473c-8dc0-2ad457ae5001" : "e078ee6e-9846-473c-8dc0-2ad457ae5002";
  const id = `studio-onboarding:${attemptId}`;
  connections.push({ id });
  const context = { params: { attemptId } };
  const url = `https://dashboard.test/api/oauth/alibaba-studio/${attemptId}`;
  const key = standard ? "sk-synthetic-studio-key" : "sk-sp-synthetic-plan-key";
  browser.start.mockClear().mockResolvedValue({ id: "embedded" });
  browser.get.mockReturnValue({ status: "running", viewer: { token: "studio-viewer" } });
  const upstream = vi.fn(async (url, options) => {
    if (new URL(url).hostname === "dashscope-intl.aliyuncs.com") {
      expect(options.headers.Authorization).toBe(`Bearer ${key}`);
      return Response.json({ data: [{ id: "qwen-plus" }] });
    }
    expect(options.headers.Authorization).toBe("Bearer studio-console-token");
    return gateway({ freeTierQuotas: [] });
  });
  vi.stubGlobal("fetch", upstream);
  const before = await db.getProviderConnections({ provider: "alims-intl" });
  const started = await route.POST(new Request(url, { method: "POST", headers: { origin: "https://dashboard.test", host: "dashboard.test" }, body: "{}" }), context);
  expect(started.status).toBe(202);
  const signIn = new URL(browser.start.mock.calls[0][1]);
  expect(signIn.searchParams.get("needapikey")).toBe("true");
  const callback = await localFetch(`http://${signIn.searchParams.get("notice")}`, {
    method: "POST", headers: { Origin: signIn.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ data: { apiKey: key, accessToken: "studio-console-token" }, baseUrl: "https://ignore.test" }),
  });
  expect(callback.status).toBe(standard ? 200 : 400);
  const status = await (await route.GET(new Request(url), context)).json();
  expect(status.status).toBe(standard ? "connected" : "failed");
  expect(JSON.stringify(status)).not.toContain(key);
  const added = (await db.getProviderConnections({ provider: "alims-intl" })).filter(({ id }) => !before.some((row) => row.id === id));
  if (standard) {
    expect(added).toMatchObject([{ apiKey: key, authType: "apikey" }]);
    connections.push(added[0]);
    expect(status).toMatchObject({ added: true, connected: true });
  } else {
    expect(status.error).toContain("add a separate Singapore Model Studio pay-as-you-go key");
    expect(added).toEqual([]);
    expect(upstream).not.toHaveBeenCalled();
  }
});

it.each([["alitp-intl", "alims-intl"], ["alims-intl", "alitp-intl"]])("reuses %s console authorization for %s without sharing inference keys", async (from, to) => {
  const route = await import("../../src/app/api/oauth/alibaba-quota/[connectionId]/route.js");
  const create = async (provider) => {
    const connection = await db.createProviderConnection({ provider, authType: "apikey", name: "Same account", apiKey: `inference-${provider}` });
    connections.push(connection);
    return connection;
  };
  const source = await create(from);
  const target = await create(to);
  const other = await create("alicode-intl");
  const context = { params: { connectionId: target.id } };
  const url = `https://dashboard.test/api/oauth/alibaba-quota/${target.id}`;
  const post = (id, origin = "https://dashboard.test") => route.POST(new Request(url, {
    method: "POST", headers: { origin, host: "dashboard.test" }, body: JSON.stringify({ reuseFrom: id }),
  }), context);
  const status = async () => (await route.GET(new Request(url), context)).json();
  const token = "same-account-console-token";
  const report = vi.fn(async (url, options) => {
    expect(options.headers.Authorization).toBe(`Bearer ${token}`);
    const api = new URL(url).searchParams.get("api");
    if (api.endsWith("queryFreeTierQuota")) return gateway({ freeTierQuotas: [{ model: "qwen4-max", quotaStatus: "VALID", quotaInitTotal: 100, quotaTotal: 75 }] });
    expect(api).toContain("/tokenplan/personal/api/v2/usage");
    return gateway({ per1MonthPercentage: 0.5 });
  });
  vi.stubGlobal("fetch", report);
  await quota.connectAlibabaQuota(source, token, () => true);
  expect(await status()).toMatchObject({ connected: false, reusable: [{ id: source.id, provider: from, name: "Same account" }] });
  expect(JSON.stringify(await status())).not.toMatch(/same-account-console-token|inference-/);
  expect((await post(source.id, "https://foreign.test")).status).toBe(403);
  expect((await post(other.id)).status).toBe(400);
  expect(report).toHaveBeenCalledTimes(1);
  report.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await post(source.id)).status).toBe(422);
  expect(await quota.hasAlibabaQuotaSession(target)).toBe(false);
  report.mockImplementationOnce(async (...args) => {
    await quota.disconnectAlibabaQuota(source.id);
    return report(...args);
  });
  expect((await post(source.id)).status).toBe(409);
  expect(await quota.hasAlibabaQuotaSession(target)).toBe(false);
  await quota.connectAlibabaQuota(source, token, () => true);
  expect((await post(source.id)).status).toBe(200);
  expect(await status()).toMatchObject({ connected: true });
  expect((await post(source.id)).status).toBe(409);
  expect((await db.getProviderConnectionById(target.id)).apiKey).toBe(`inference-${to}`);
  expect((await db.getProviderConnectionById(source.id)).apiKey).toBe(`inference-${from}`);
  await quota.disconnectAlibabaQuota(source.id);
  expect(await quota.hasAlibabaQuotaSession(source)).toBe(false);
  expect(await quota.getAlibabaQuota(target, { force: true })).toMatchObject(to === "alims-intl"
    ? { plan: "Model Studio free tier", quotas: { "qwen4-max": { used: 25 } } }
    : { plan: "Token Plan Personal", quotas: { "1-month quota": { used: 50 } } });
});
