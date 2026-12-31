import { dashboardRequest } from "../auth/dashboardRequest.js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { upstream } = vi.hoisted(() => ({ upstream: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", async (original) => ({ ...await original(), proxyAwareFetch: upstream }));
vi.mock("open-sse/services/pollinationsModels.js", () => ({ resolvePollinationsModels: async () => ({ models: [] }) }));

const studio = "alims-intl";
const singapore = "ap-southeast-1";
const frankfurt = "eu-central-1";
const sgHost = "dashscope-intl.aliyuncs.com";
const deHost = "llm-europe.eu-central-1.maas.aliyuncs.com";
const key = (region) => `sk-fixture-${region}`;
const regionData = { region: frankfurt, workspaceId: "llm-europe" };
const request = (path, body, method = "POST") => dashboardRequest(`http://localhost${path}`, {
  method, headers: { "Content-Type": "application/json", Origin: "http://localhost", Host: "localhost" }, body: JSON.stringify(body),
});

let directory, db, adapter, validate, create, edit, testSaved, catalog, listing, chat, quota, onboarding, quotaRoute, quotaRepo;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "9router-studio-regions-"));
  vi.stubEnv("DATA_DIR", directory);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  await db.updateSettings({ requireApiKey: false });
  ({ POST: validate } = await import("@/app/api/providers/validate/route.js"));
  ({ POST: create } = await import("@/app/api/providers/route.js"));
  ({ PUT: edit } = await import("@/app/api/providers/[id]/route.js"));
  ({ testSingleConnection: testSaved } = await import("@/app/api/providers/[id]/test/testUtils.js"));
  ({ GET: catalog } = await import("@/app/api/providers/[id]/models/route.js"));
  ({ GET: listing } = await import("@/app/api/v1/models/route.js"));
  ({ POST: chat } = await import("@/app/api/v1/chat/completions/route.js"));
  quota = await import("@/lib/alibabaQuota.js");
  quotaRepo = await import("@/lib/db/repos/alibabaQuotaSessionsRepo.js");
  quotaRoute = await import("@/app/api/oauth/alibaba-quota/[connectionId]/route.js");
  ({ POST: onboarding } = await import("@/app/api/oauth/alibaba-studio/[attemptId]/route.js"));
});
afterAll(async () => {
  adapter?.close();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});
beforeEach(async () => {
  for (const provider of [studio, "alitp-intl"]) await db.deleteProviderConnectionsByProvider(provider);
  upstream.mockReset();
});

const check = (provider, apiKey, providerSpecificData) => validate(request("/api/providers/validate", { provider, apiKey, providerSpecificData }));
const ask = (model) => chat(request("/v1/chat/completions", { model, stream: false, messages: [{ role: "user", content: "Hello" }] }));
const getCatalog = (id) => catalog(new Request(`http://localhost/api/providers/${id}/models?refresh=1`), { params: { id } });
function complete(model) {
  return Response.json({ id: "test-reply", object: "chat.completion", model, choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }] });
}

it("keeps an existing Singapore connection's key probe, discovery and inference unchanged", async () => {
  const connection = await db.createProviderConnection({ provider: studio, authType: "apikey", name: "Legacy", apiKey: key("legacy") });
  upstream.mockImplementation(async (url, options) => {
    expect(new URL(url).host).toBe(sgHost);
    expect(options.headers.Authorization).toBe(`Bearer ${key("legacy")}`);
    if (options.method === "POST") return complete(JSON.parse(options.body).model);
    expect(new URL(url).pathname).toBe("/compatible-mode/v1/models");
    return Response.json({ data: [{ id: "qwen-legacy" }] });
  });
  expect(await (await check(studio, connection.apiKey)).json()).toMatchObject({ valid: true });
  expect(await testSaved(connection.id)).toMatchObject({ valid: true });
  expect(await (await getCatalog(connection.id)).json()).toMatchObject({ models: [{ id: "qwen-legacy" }] });
  expect((await ask(`${studio}/qwen-legacy`)).status).toBe(200);
  expect(upstream.mock.calls.at(-1)[0]).toBe(`https://${sgHost}/compatible-mode/v1/chat/completions`);
});

it("uses Frankfurt's workspace endpoint for validation, paginated discovery and chat", async () => {
  const apiKey = key(frankfurt);
  const added = await create(request("/api/providers", { provider: studio, name: "Frankfurt", apiKey, providerSpecificData: regionData }));
  expect(added.status).toBe(201);
  const { connection } = await added.json();
  expect(connection.providerSpecificData).toMatchObject(regionData);
  upstream.mockImplementation(async (url, options) => {
    const endpoint = new URL(url);
    expect(endpoint.host).toBe(deHost);
    expect(options.redirect).toBe("error");
    expect(options.headers.Authorization).toBe(`Bearer ${apiKey}`);
    if (options.method === "POST") {
      expect(JSON.parse(options.body).model).toBe("qwen-berlin");
      return complete("qwen-berlin");
    }
    expect(endpoint.pathname).toBe("/api/v1/models");
    return Response.json({ success: true, output: { total: 2, page_size: 1, models: [{ model: endpoint.searchParams.has("page_no") ? "qwen-berlin" : "qwen-frankfurt" }] } });
  });
  expect(await (await check(studio, apiKey, regionData)).json()).toMatchObject({ valid: true });
  expect(await testSaved(connection.id)).toMatchObject({ valid: true });
  expect((await (await getCatalog(connection.id)).json()).models.map(({ id }) => id)).toEqual(["qwen-frankfurt", "qwen-berlin"]);
  expect((await ask(`${studio}/${frankfurt}/qwen-berlin`)).status).toBe(200);
  expect(upstream.mock.calls.at(-1)[0]).toBe(`https://${deHost}/compatible-mode/v1/chat/completions`);
  upstream.mockClear();
  expect((await ask(`${studio}/qwen-berlin`)).status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
});

it("lists mixed-region models separately and does not send a failed regional request to Singapore", async () => {
  await db.createProviderConnection({ provider: studio, authType: "apikey", name: "Singapore", apiKey: key("mixed-sg"), priority: 1 });
  await db.createProviderConnection({ provider: studio, authType: "apikey", name: "Frankfurt", apiKey: key("mixed-de"), priority: 2, providerSpecificData: regionData });
  await db.setModelAlias("frankfurt-qwen", `${studio}/${frankfurt}/qwen-shared`);
  upstream.mockImplementation(async (url, options) => {
    const isSingapore = new URL(url).host === sgHost;
    expect(options.headers.Authorization).toBe(`Bearer ${key(isSingapore ? "mixed-sg" : "mixed-de")}`);
    if (options.method === "POST") return isSingapore ? complete("qwen-shared") : Response.json({ error: { message: "rate limit" } }, { status: 429 });
    return isSingapore ? Response.json({ data: [{ id: "qwen-shared", context_length: 16000 }] })
      : Response.json({ output: { models: [{ model: "qwen-shared", model_info: { context_window: 32000 } }] } });
  });
  const response = await listing(new Request("http://localhost/v1/models"));
  const { data } = await response.json();
  expect(data.filter(({ owned_by }) => owned_by === studio)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: `${studio}/qwen-shared`, region: singapore, context_length: 16000 }),
    expect.objectContaining({ id: `${studio}/${frankfurt}/qwen-shared`, region: frankfurt, context_length: 32000 }),
  ]));
  expect(data.filter(({ owned_by }) => owned_by === studio)).toHaveLength(2);
  expect((await ask(`${studio}/qwen-shared`)).status).toBe(200);
  upstream.mockClear();
  expect((await ask("frankfurt-qwen")).status).toBe(429);
  expect(upstream).toHaveBeenCalled();
  expect(new Set(upstream.mock.calls.map(([url]) => new URL(url).host))).toEqual(new Set([deHost]));
});

it("rejects invalid regions and host-shaped workspaces or a key for the other billing plan before sending credentials", async () => {
  for (const [provider, apiKey, data] of [
    [studio, key("bad"), { region: "eu-west-1" }], [studio, key("bad"), { region: frankfurt }],
    [studio, key("bad"), { region: frankfurt, workspaceId: "external.test/path" }],
    [studio, "sk-sp-token-plan", {}], ["alitp-intl", key("studio"), {}],
  ]) {
    expect((await check(provider, apiKey, data)).status).toBe(400);
    expect((await create(request("/api/providers", { provider, apiKey, name: "Invalid", providerSpecificData: data }))).status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
});

it("gates console flows and revokes a saved Studio grant when changing away from Singapore", async () => {
  const connection = await db.createProviderConnection({ provider: studio, authType: "apikey", name: "Move", apiKey: key("move-sg") });
  await quotaRepo.saveAlibabaQuotaSession(connection, "fixture-console-token");
  const path = `/api/providers/${connection.id}`;
  const params = { id: connection.id };
  expect((await edit(request(path, { providerSpecificData: regionData }, "PUT"), { params })).status).toBe(400);
  expect(await quota.hasAlibabaQuotaSession(connection)).toBe(true);
  expect((await edit(request(path, { apiKey: key("move-de"), providerSpecificData: regionData }, "PUT"), { params })).status).toBe(200);
  const moved = await db.getProviderConnectionById(connection.id);
  expect(await quotaRepo.getAlibabaQuotaSession(moved)).toBeUndefined();
  expect(await quota.getAlibabaQuota(moved)).toEqual({ message: expect.stringContaining("not available") });
  expect((await quotaRoute.POST(request(`/api/oauth/alibaba-quota/${moved.id}`, {}), { params: { connectionId: moved.id } })).status).toBe(400);
  expect((await onboarding(request("/api/oauth/alibaba-studio/attempt", { ...regionData }), { params: { attemptId: "e078ee6e-9846-473c-8dc0-2ad457ae5003" } })).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});
