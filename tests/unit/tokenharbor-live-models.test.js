import { afterEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ connection: null, upstream: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fixture.upstream }));
vi.mock("@/models", () => ({ getProviderConnectionById: async () => fixture.connection }));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async () => [fixture.connection],
  getCombos: async () => [], getCustomModels: async () => [], getModelAliases: async () => ({}),
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({}) }));
vi.mock("@/lib/db/repos/pricingRepo.js", () => ({ getUserPricing: async () => ({}) }));

import { GET as dashboard } from "@/app/api/providers/[id]/models/route.js";
import { buildModelsList } from "@/app/api/v1/models/route.js";
import { buildModelGroups } from "@/shared/utils/selectableModels.js";

const makeConnection = (key) => ({ id: "tokenharbor-connection", provider: "tokenharbor", apiKey: key, isActive: true });
const list = (refresh = false) => dashboard(new Request(`http://localhost/api/providers/tokenharbor-connection/models${refresh ? "?refresh=1" : ""}`), {
  params: Promise.resolve({ id: "tokenharbor-connection" }),
});
const gateway = async (options) => (await buildModelsList(["llm"], options)).filter(row => row.owned_by === "tokenharbor").map(row => row.id);
const catalog = id => Response.json({ data: [{ id, name: "Live model", context_length: 123456 }, { id }, { id: null }] });

afterEach(() => {
  fixture.upstream.mockReset();
  vi.restoreAllMocks();
});

it("shares an authenticated catalog across the dashboard and gateway and exposes it in the picker", async () => {
  fixture.connection = makeConnection("fixture-refresh");
  fixture.upstream.mockResolvedValueOnce(catalog("rotating:free"));
  const reply = await list();
  expect(reply.status).toBe(200);
  const { models } = await reply.json();
  expect(models).toEqual([expect.objectContaining({ id: "rotating:free", name: "Live model", contextLength: 123456 })]);
  expect(JSON.stringify(models)).not.toContain(fixture.connection.apiKey);
  expect(fixture.upstream).toHaveBeenCalledWith("https://tokenharbor.ai/v1/models", expect.objectContaining({
    headers: { Authorization: "Bearer fixture-refresh", Accept: "application/json" }, redirect: "error",
  }), expect.anything());
  expect(await gateway()).toEqual(["tokenharbor/rotating:free"]);
  expect(fixture.upstream).toHaveBeenCalledTimes(1);
  const groups = buildModelGroups({ connections: [fixture.connection], liveModels: { tokenharbor: models } });
  expect(groups.tokenharbor.models.map(row => row.value)).toEqual(["tokenharbor/rotating:free"]);

  fixture.upstream.mockResolvedValueOnce(catalog("replacement:free"));
  const refreshed = await list(true);
  expect((await refreshed.json()).models.map(row => row.id)).toEqual(["replacement:free"]);
  expect(await gateway()).toEqual(["tokenharbor/replacement:free"]);
  expect(fixture.upstream).toHaveBeenCalledTimes(2);
});

it("reloads expired lists and does not reuse a previous key's catalog", async () => {
  const now = vi.spyOn(Date, "now");
  now.mockReturnValue(1000);
  fixture.connection = makeConnection("fixture-before");
  fixture.upstream.mockResolvedValueOnce(catalog("before"));
  expect(await gateway()).toEqual(["tokenharbor/before"]);
  now.mockReturnValue(301001);
  fixture.upstream.mockResolvedValueOnce(catalog("after-ttl"));
  expect(await gateway()).toEqual(["tokenharbor/after-ttl"]);
  fixture.connection.apiKey = "fixture-after";
  fixture.upstream.mockResolvedValueOnce(catalog("different-account"));
  expect(await gateway()).toEqual(["tokenharbor/different-account"]);
  expect(fixture.upstream.mock.lastCall[1].headers.Authorization).toBe("Bearer fixture-after");
});

it("surfaces rejected credentials without caching them and retains the offline fallback", async () => {
  fixture.connection = makeConnection("fixture-failure");
  fixture.upstream.mockImplementation(async () => new Response(null, { status: 401 }));
  const rejected = await list();
  expect(rejected.status).toBe(401);
  expect((await rejected.json()).error).toContain("HTTP 401");
  expect(await gateway()).toContain("tokenharbor/claude-opus-5.5");
  fixture.upstream.mockResolvedValueOnce(catalog("recovered"));
  expect(await gateway()).toEqual(["tokenharbor/recovered"]);

  fixture.connection.providerSpecificData = { enabledModels: ["claude-opus-5.5"] };
  expect(await gateway()).toEqual(["tokenharbor/claude-opus-5.5"]);
  expect(fixture.upstream).toHaveBeenCalledTimes(3);
});
