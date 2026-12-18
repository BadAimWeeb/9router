import { afterEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ connection: null, upstream: vi.fn(), custom: [] }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fixture.upstream }));
vi.mock("@/models", () => ({
  getProviderConnectionById: async () => fixture.connection,
  addCustomModel: async (row) => { fixture.custom.push(row); return true; },
}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: async () => [fixture.connection],
  getCombos: async () => [], getCustomModels: async () => fixture.custom, getModelAliases: async () => ({}),
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/aliasRepo.js", () => ({ getModelDisplayNames: async () => ({}) }));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({ getSettings: async () => ({}) }));
vi.mock("@/lib/db/repos/pricingRepo.js", () => ({ getUserPricing: async () => ({}) }));

import { GET as dashboard } from "@/app/api/providers/[id]/models/route.js";
import { buildModelsList } from "@/app/api/v1/models/route.js";
import { POST as addModel } from "@/app/api/models/custom/route.js";
import { buildModelGroups } from "@/shared/utils/selectableModels.js";
import { parseModel } from "open-sse/services/model.js";

const makeConnection = (key) => ({ id: "tokenharbor-connection", provider: "tokenharbor", apiKey: key, isActive: true });
const list = (refresh = false) => dashboard(new Request(`http://localhost/api/providers/tokenharbor-connection/models${refresh ? "?refresh=1" : ""}`), {
  params: Promise.resolve({ id: "tokenharbor-connection" }),
});
const gateway = async (options) => (await buildModelsList(["llm"], options)).filter(row => row.owned_by === "tokenharbor").map(row => row.id);
const catalog = id => Response.json({ data: [{ id, name: "Live model", context_length: 123456 }, { id }, { id: null }] });

afterEach(() => {
  fixture.custom = [];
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

it("discovers Token Harbor image outputs only when the live catalog offers them", async () => {
  fixture.connection = makeConnection("fixture-tokenharbor-images");
  const vision = { id: "vision", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } };
  fixture.upstream.mockResolvedValueOnce(Response.json({ data: [vision] }));
  const images = async () => (await buildModelsList(["image"])).filter(row => row.owned_by === "tokenharbor");
  expect(await images()).toEqual([]);
  fixture.upstream.mockResolvedValueOnce(Response.json({ data: [
    vision,
    { id: "future-image", architecture: { output_modalities: ["image"] } },
    { id: "typed-image", type: "image" },
    { id: "retired-image", type: "image", status: "inactive" },
  ] }));
  const { models } = await (await list(true)).json();
  expect(models.filter(model => model.kind === "image").map(model => model.id)).toEqual(["future-image", "typed-image"]);
  expect(await images()).toEqual([
    expect.objectContaining({ id: "tokenharbor/future-image", kind: "image" }),
    expect.objectContaining({ id: "tokenharbor/typed-image", kind: "image" }),
  ]);
  expect(await gateway()).toEqual(["tokenharbor/vision"]);
});

it("publishes active DeepRelay models only in their matching listings and pickers", async () => {
  fixture.connection = { ...makeConnection("fixture-deeprelay"), provider: "deeprelay" };
  fixture.upstream.mockResolvedValueOnce(Response.json({ data: [
    { id: "deeprelay/new-chat", modality: "chat", status: "active", context_length: 123456 },
    { id: "deeprelay/image-gen", modality: "image", status: "active", supported_parameters: ["image", "size"] },
    { id: "deeprelay/vector", category: "embedding", status: "active" },
    { id: "deeprelay/movie", modality: "video", status: "active" },
    { id: "deeprelay/retired-image", modality: "image", status: "inactive" },
    { id: "deeprelay/speech", modality: "tts", status: "active" },
    { id: "deeprelay/retired-chat", modality: "chat", status: "inactive" },
  ] }));
  const response = await list();
  const { models } = await response.json();
  expect(response.status).toBe(200);
  expect(models).toEqual([
    expect.objectContaining({ id: "new-chat", contextLength: 123456 }),
    expect.objectContaining({ id: "image-gen", kind: "image", capabilities: { imageEdit: true } }),
    expect.objectContaining({ id: "vector", kind: "embedding" }),
    expect.objectContaining({ id: "movie", kind: "video" }),
  ]);
  expect(fixture.upstream).toHaveBeenCalledWith("https://api.deeprelay.ai/v1/models", expect.objectContaining({
    headers: { Authorization: "Bearer fixture-deeprelay", Accept: "application/json" }, redirect: "error",
  }), expect.anything());
  const listing = await buildModelsList(["llm"]);
  expect(listing.filter(row => row.owned_by === "dr")).toEqual([expect.objectContaining({ id: "dr/new-chat", context_length: 123456 })]);
  const groups = buildModelGroups({ connections: [fixture.connection], liveModels: { deeprelay: models } });
  expect(groups.deeprelay.models.map(row => row.value)).toEqual(["dr/new-chat"]);
  for (const [kind, id] of [["image", "image-gen"], ["video", "movie"], ["embedding", "vector"]]) {
    const typed = await buildModelsList([kind]);
    expect(typed.filter(row => row.owned_by === "dr")).toEqual([expect.objectContaining({ id: `dr/${id}`, kind })]);
    const picker = buildModelGroups({ connections: [fixture.connection], liveModels: { deeprelay: models }, kindFilter: kind });
    expect(picker.deeprelay.models.map(row => row.value)).toEqual([`dr/${id}`]);
  }
  expect(fixture.upstream).toHaveBeenCalledTimes(1);
});

it.each(["custom-chat", "deeprelay/custom-chat", "dr/custom-chat"])("stores DeepRelay model %s as a bare ID", async (id) => {
  const response = await addModel(new Request("http://localhost/api/models/custom", {
    method: "POST", body: JSON.stringify({ providerAlias: "dr", id, type: "llm" }),
  }));
  expect(response.status).toBe(200);
  expect(fixture.custom).toEqual([expect.objectContaining({ providerAlias: "dr", id: "custom-chat" })]);
});

it.each([
  ["agnes", "agnes", "https://apihub.agnes-ai.com/v1/models", { id: "agnes-preview" }],
  ["bai", "bai", "https://api.b.ai/v1/models", { id: "provider/new-model" }],
  ["bazaarlink", "bzl", "https://bazaarlink.ai/api/v1/models", { id: "auto:free" }],
  ["dahl", "dahl", "https://inference.dahl.global/v1/models", { id: "vendor/new-model" }],
  ["llm7", "llm7", "https://api.llm7.io/v1/models", { id: "new-model", model_type: "chat", context_window: { tokens: 32000 } }],
  ["opendesign-go", "odg", "https://amr-link.open-design.ai/v1/models", { id: "new-model" }],
  ["perplexity-agent", "pa", "https://api.perplexity.ai/v1/models", { id: "vendor/new-model" }],
  ["synthetic", "syn", "https://api.synthetic.new/openai/v1/models", { id: "hf:vendor/new-model" }],
  ["tokenrouter", "tokenrouter", "https://api.tokenrouter.com/v1/models", { id: "vendor/new-model" }],
  ["venice", "venice", "https://api.venice.ai/api/v1/models", { id: "new-model", type: "text" }],
  ["vercel-ai-gateway", "vercel", "https://ai-gateway.vercel.sh/v1/models", { id: "vendor/new-model", type: "language" }],
])("loads %s through its saved connection and keeps upstream vendor IDs intact", async (provider, alias, url, chat) => {
  const token = `fixture-${provider}`;
  fixture.connection = { ...makeConnection(token), provider };
  if (provider === "opendesign-go") {
    delete fixture.connection.apiKey;
    fixture.connection.accessToken = token;
  }
  fixture.upstream.mockResolvedValueOnce(Response.json({ data: [chat, { id: "not-chat", type: "image", model_type: "image" }] }));
  const reply = await list();
  expect(reply.status).toBe(200);
  const { models } = await reply.json();
  expect(models.map(row => row.id)).toContain(chat.id);
  expect(models.map(row => row.id)).not.toContain("not-chat");
  expect(fixture.upstream).toHaveBeenCalledWith(url, expect.objectContaining({
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  }), expect.anything());
  const shown = (await buildModelsList(["llm"])).find(row => row.owned_by === alias);
  expect(shown?.id).toBe(`${alias}/${chat.id}`);
  expect(parseModel(shown.id)).toMatchObject({ provider, model: chat.id });
  if (provider === "llm7") expect(shown.context_length).toBe(32000);
  if (provider === "venice") expect((await buildModelsList(["image"])).some(row => row.id === "venice/venice-sd35")).toBe(true);
});
