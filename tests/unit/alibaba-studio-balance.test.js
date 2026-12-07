import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";

const { billingFetch } = vi.hoisted(() => ({ billingFetch: vi.fn() }));
vi.mock("undici", async (original) => ({ ...await original(), fetch: billingFetch }));

vi.mock("@/lib/alibabaModels.js", () => ({ resolveAlibabaModels: async () => ({ models: [{ id: "qwen4-max" }] }) }));
const billingHost = "business.ap-southeast-1.aliyuncs.com";
const credentials = { accessKeyId: "LTAI5syntheticReadOnly", accessKeySecret: "synthetic-billing-secret", securityToken: "fixture-sts/+=" };
const balance = { currency: "USD", availableAmount: "-0.12", cashAmount: "0.00" };
const balancePayload = () => Response.json({ Success: true, Data: { Currency: "USD", AvailableAmount: "-0.12", AvailableCashAmount: "0.00", CreditAmount: "9.00" } });
const startConnection = (db, name, provider = "alims-intl", providerSpecificData) => db.createProviderConnection({ provider, name, authType: "apikey", apiKey: "sk-fixture-inference", providerSpecificData });
const context = (id) => ({ params: { connectionId: id } });
const settingsRequest = (id, method, body, origin = "https://dashboard.test") => new Request(`https://dashboard.test/api/oauth/alibaba-billing/${id}`, {
  method, headers: { origin, host: "dashboard.test", "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const usageRequest = (id, token, query = "") => new NextRequest(`https://dashboard.test/api/usage/${id}${query}`, { headers: token ? { Cookie: `auth_token=${token}` } : { Authorization: "Bearer sk-inference" } });
const quotaPayload = () => Response.json({ data: { DataV2: { data: { data: { freeTierQuotas: [{ model: "qwen4-max", quotaStatus: "VALID", quotaInitTotal: 100, quotaTotal: 25 }] } } } } });

let directory, db, adapter, billing, usage, quotaRepo, balanceRepo, tracker, dashboardToken;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "9router-studio-balance-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("JWT_SECRET", "billing-test-secret-not-for-production");
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  billing = await import("@/app/api/oauth/alibaba-billing/[connectionId]/route.js");
  usage = await import("@/app/api/usage/[connectionId]/route.js");
  tracker = await import("@/app/api/providers/client/route.js");
  quotaRepo = await import("@/lib/db/repos/alibabaQuotaSessionsRepo.js");
  balanceRepo = await import("@/lib/db/repos/alibabaBalanceRepo.js");
  dashboardToken = await (await import("@/lib/auth/dashboardSession.js")).createDashboardAuthToken();
});
afterEach(() => { vi.unstubAllGlobals(); billingFetch.mockReset(); });
afterAll(async () => {
  adapter?.close();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it("signs only the fixed read-only operation, stores the grant encrypted and never exposes secrets", async () => {
  const { id } = await startConnection(db, "Billing setup");
  const upstream = vi.fn(async (url, options) => {
    expect(url).toBe(`https://${billingHost}/`);
    expect(options).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    const headers = options.headers;
    expect(headers["x-acs-action"]).toBe("QueryAccountBalance");
    expect(headers["x-acs-security-token"]).toBe(credentials.securityToken);
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    const signed = "host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-security-token;x-acs-signature-nonce;x-acs-version";
    const canonical = `POST\n/\n\n${signed.split(";").map((name) => `${name}:${headers[name]}\n`).join("")}\n${signed}\n${hash("")}`;
    const signature = createHmac("sha256", credentials.accessKeySecret).update(`ACS3-HMAC-SHA256\n${hash(canonical)}`).digest("hex");
    expect(headers.authorization).toBe(`ACS3-HMAC-SHA256 Credential=${credentials.accessKeyId},SignedHeaders=${signed},Signature=${signature}`);
    expect(JSON.stringify(headers)).not.toContain(credentials.accessKeySecret);
    return balancePayload();
  });
  billingFetch.mockImplementation(upstream);
  expect((await billing.PUT(settingsRequest(id, "PUT", credentials, "https://foreign.test"), context(id))).status).toBe(403);
  expect((await billing.PUT(settingsRequest(id, "PUT", { ...credentials, site: "attacker.test" }), context(id))).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
  const saved = await billing.PUT(settingsRequest(id, "PUT", credentials), context(id));
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ configured: true });
  expect(await (await billing.GET(settingsRequest(id, "GET"), context(id))).json()).toEqual({ configured: true });
  const sealed = await balanceRepo.getAlibabaBillingGrant(id);
  expect(Buffer.from(sealed, "base64").includes(credentials.accessKeySecret)).toBe(false);
  expect(JSON.stringify(await db.exportDb())).not.toMatch(new RegExp(`${credentials.accessKeyId}|${credentials.accessKeySecret}`));
  await expect(balanceRepo.openAlibabaBillingGrant("another-connection", sealed)).rejects.toThrow();
  const response = await usage.GET(usageRequest(id, dashboardToken), context(id));
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ balance });
  upstream.mockClear();
  expect(await (await usage.GET(usageRequest(id), context(id))).json()).not.toHaveProperty("balance");
  expect(upstream).not.toHaveBeenCalled();
  expect(await (await billing.DELETE(settingsRequest(id, "DELETE"), context(id))).json()).toEqual({ configured: false });
  expect(await (await usage.GET(usageRequest(id, dashboardToken), context(id))).json()).not.toHaveProperty("balance");
  expect(upstream).not.toHaveBeenCalled();
});

it("keeps console quota and signed billing independent in both failure directions", async () => {
  const studio = await startConnection(db, "Studio quota and balance");
  const tokenPlan = await startConnection(db, "Token Plan", "alitp-intl");
  await quotaRepo.saveAlibabaQuotaSession(studio, "fixture-console-token");
  await balanceRepo.saveAlibabaBillingGrant(studio.id, { ...credentials, site: "international" });
  const upstream = vi.fn(async (url, options) => {
    if (new URL(url).host === billingHost) {
      expect(options.headers.authorization).toMatch(/^ACS3-HMAC-SHA256 /);
      return new Response("billing forbidden", { status: 403 });
    }
    expect(new URL(url).host).toBe("bailian-singapore-cs.alibabacloud.com");
    expect(options.headers.Authorization).toBe("Bearer fixture-console-token");
    expect(options.headers["x-acs-security-token"]).toBeUndefined();
    return quotaPayload();
  });
  vi.stubGlobal("fetch", upstream);
  billingFetch.mockImplementation(upstream);
  const fetchUsage = async () => (await usage.GET(usageRequest(studio.id, dashboardToken, "?force=1"), context(studio.id))).json();
  const partial = await fetchUsage();
  expect(partial).toMatchObject({ quotas: { "qwen4-max": { used: 75, total: 100 } }, balanceMessage: expect.stringContaining("unavailable") });
  expect(partial).not.toHaveProperty("balance");
  expect(upstream).toHaveBeenCalledTimes(2);
  expect(await quotaRepo.getAlibabaQuotaSession(studio)).toBeTruthy();
  upstream.mockImplementation(async (url) => new URL(url).host === billingHost ? balancePayload() : new Response(null, { status: 401 }));
  expect(await fetchUsage()).toMatchObject({ balance, message: expect.stringContaining("expired") });
  expect(await quotaRepo.getAlibabaQuotaSession(studio)).toBeUndefined();
  expect((await billing.PUT(settingsRequest(tokenPlan.id, "PUT", credentials), context(tokenPlan.id))).status).toBe(404);
});

it("shows balance-only regional connections and deletes grants with the connection", async () => {
  const regional = await startConnection(db, "Frankfurt billing", "alims-intl", { region: "eu-central-1", workspaceId: "llm-europe" });
  const other = await startConnection(db, "Frankfurt unconfigured", "alims-intl", regional.providerSpecificData);
  billingFetch.mockImplementation(async (url, { headers }) => {
    expect(url).toBe("https://business.aliyuncs.com/");
    expect(headers["x-acs-security-token"]).toBeUndefined();
    return Response.json({ Success: true, Data: { Currency: "CNY", AvailableCashAmount: "18.25" } });
  });
  const keyPair = { accessKeyId: credentials.accessKeyId, accessKeySecret: credentials.accessKeySecret, site: "china" };
  expect((await billing.PUT(settingsRequest(regional.id, "PUT", keyPair), context(regional.id))).status).toBe(200);
  const { connections } = await (await tracker.GET(new Request("https://dashboard.test/api/providers/client?provider=alims-intl"))).json();
  expect(connections.map(({ id }) => id)).toContain(regional.id);
  expect(connections.map(({ id }) => id)).not.toContain(other.id);
  expect(await (await usage.GET(usageRequest(regional.id, dashboardToken), context(regional.id))).json()).toMatchObject({ balance: { currency: "CNY", cashAmount: "18.25" }, message: expect.stringContaining("not available") });
  await db.deleteProviderConnection(regional.id);
  expect(await balanceRepo.getAlibabaBillingGrant(regional.id)).toBeUndefined();
});
