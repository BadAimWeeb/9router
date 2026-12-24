import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { parseYAML } from "confbox/yaml";
import { createRequire } from "node:module";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { getCompactionCapability } from "open-sse/providers/compaction.js";
import { ompCompactionConfig, ompProviderConfig, piModelOverride } from "../../integrations/9router-usage/compaction.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "9router-discovery-"));
const baseUrl = "http://localhost:20127/v1";
const keyHeaders = key => ({ Authorization: `Bearer ${key}` });
const request = (body, key) => new Request(`${baseUrl}/models`, { method: "POST", body: JSON.stringify(body), headers: keyHeaders(key) });
const read = file => fs.readFileSync(path.join(home, file), "utf8");
const readOmp = () => parseYAML(read(".omp/agent/models.yml"));
const readPi = () => JSON.parse(read(".pi/agent/models.json")).providers["9router"].models;
const loadOmp = () => import("@/app/api/cli-tools/omp-settings/route.js");
const loadPi = () => import("@/app/api/cli-tools/pi-settings/route.js");
let db, admin, list, lookup, key, custom;
const catalog = async () => (await (await list.GET(new Request(`${baseUrl}/models`, { headers: keyHeaders(key) }))).json()).data;
const lookupCaps = async id => {
  const response = await lookup.GET(new Request(`${baseUrl}/models/${id}`, { headers: keyHeaders(key) }), { params: { model: id.split("/") } });
  return (await response.json()).capabilities?.compaction;
};
const change = (provider, model, enabled) => admin.PATCH(request({ provider, model, enabled }, key));

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", home);
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  list = await import("@/app/api/v1/models/route.js");
  lookup = await import("@/app/api/v1/models/[...model]/route.js");
  admin = await import("@/app/api/models/compaction/route.js");
  const connect = (provider, enabledModels, data = {}) => db.createProviderConnection({
    provider, name: provider, apiKey: "fake", authType: "apikey", providerSpecificData: { enabledModels, ...data },
  });
  await connect("openai", ["gpt-5.4", "gpt-4o"]);
  await connect("codex", ["gpt-6.2-sol-1m", "gpt-6.2-sol", "speech", "transcribe", "gpt-image-2"]);
  await connect("anthropic", ["claude-sonnet-4-6"]);
  custom = await db.createProviderNode({ id: "openai-compatible-chat-legacy", type: "openai-compatible", name: "Local", prefix: "custom", apiType: "responses", baseUrl: "https://example.org/v1" });
  await connect(custom.id, ["team/model"], { prefix: custom.prefix, apiType: custom.apiType });
  await db.createCombo({ name: "mix", models: ["openai/gpt-5.4", "cx/gpt-6.2-sol"] });
  const owner = await db.createApiKey("Select", "test");
  key = owner.key;
  await db.updateApiKey(owner.id, { announce1mVariants: true, access: { restricted: true, allow: [
    "openai/gpt-5.4", "cx/gpt-6.2-sol-1m", "anthropic/claude-sonnet-4-6", "custom/team/model", "mix",
  ] } });
});
afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("retains key visibility, aliases and nested ids, without giving combos a compaction lane", async () => {
  const models = await catalog();
  const caps = id => models.find(m => m.id === id)?.capabilities.compaction;
  expect(caps("cx/gpt-6.2-sol[1m]")).toMatchObject({ trigger: true, streaming: true, automatic: false, endpoint: "/v1/responses/compact" });
  expect(caps("openai/gpt-5.4")).toMatchObject({ trigger: true, automatic: true });
  expect(caps("mix")).toMatchObject({ supported: false, endpoint: null });
  expect(caps("custom/team/model")).toMatchObject({ supported: false, endpoint: null });
  expect(caps("anthropic/claude-sonnet-4-6")).toMatchObject({ protocol: "anthropic-messages", endpoint: "/v1/messages" });
  expect(caps("openai/gpt-4o")).toBeUndefined();
  expect(await lookupCaps("openai/gpt-4o")).toBeUndefined();
  expect(await lookupCaps("custom/team/model")).toEqual(caps("custom/team/model"));
});

it("validates overrides, scopes them to the canonical provider and resets one at a time", async () => {
  for (const args of [["openai", "", true], ["openai", "gpt-4o", "false"], ["combo", "mix", true], ["openai", "gpt-image-2", true], ["openai-compatible-responses-missing", "m", true]]) {
    expect((await change(...args)).status).toBe(400);
  }
  expect((await change("openai", "gpt-4o", true)).status).toBe(200);
  expect((await change(custom.id, "team/model", false)).status).toBe(200);
  expect(await lookupCaps("custom/team/model")).toMatchObject({ supported: false });
  expect((await change(custom.id, "team/model", true)).status).toBe(200);
  expect(await lookupCaps("custom/team/model")).toMatchObject({ supported: true, trigger: false, endpoint: "/v1/responses/compact" });
  const { GET } = await import("@/app/api/models/route.js");
  const models = (await (await GET()).json()).models;
  expect(models.find(m => m.fullModel === "openai/gpt-4o").caps.compaction.supported).toBe(true);
  await change(custom.id, "team/model", null);
  expect(await lookupCaps("custom/team/model")).toMatchObject({ supported: false });
  expect(await (await admin.GET()).json()).toEqual({ overrides: { "openai/gpt-4o": true } });
  await change("openai", "gpt-4o", null);
});

it("generates adapters only for eligible models and never takes a credential destination from the catalog", () => {
  const row = (provider, id) => ({ id, capabilities: { compaction: getCompactionCapability(provider, id) } });
  const unsafe = { id: "redirect", capabilities: { compaction: { supported: true, protocol: "openai-responses", endpoint: "https://elsewhere.test/" } } };
  const rows = [row("openrouter", "openai/gpt-5.4"), row("xai", "grok-4.7"), row("anthropic", "claude-opus-5"), unsafe];
  const out = ompCompactionConfig(rows, baseUrl);
  expect(Object.keys(out.modelOverrides)).toEqual(["grok-4.7"]);
  expect(out.modelOverrides["grok-4.7"].remoteCompaction).toMatchObject({ endpoint: `${baseUrl}/responses/compact`, v2StreamingEnabled: false });
  expect(out.models[0]).toMatchObject({ api: "anthropic-messages", baseUrl: "http://localhost:20127", compat: { supportsServerCompaction: true } });
  expect(piModelOverride(unsafe)).toEqual({});
  const managed = ompProviderConfig(rows, baseUrl, key, { modelOverrides: { other: { name: "Keep" } } });
  expect(ompProviderConfig([], baseUrl, key, managed).modelOverrides).toEqual({ other: { name: "Keep" } });
});

it("applies and refreshes key-filtered omp and Pi files, leaving unrelated providers intact", async () => {
  const omp = await loadOmp();
  const pi = await loadPi();
  const dir = path.join(home, ".omp/agent");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "models.yml"), "providers:\n  other:\n    api: openai-completions\n  9router:\n    modelOverrides:\n      mine:\n        name: Custom\n");
  const roleConfig = "modelRoles:\n  speech: other/current-speech\n  image: other/current-image\n";
  fs.writeFileSync(path.join(dir, "config.yml"), roleConfig);
  const apply = async () => {
    for (const route of [omp, pi]) {
      const response = await route.POST(request({ baseUrl, apiKey: key, models: [] }, key));
      expect(response.status, JSON.stringify(await response.json())).toBe(200);
    }
  };
  await apply();
  const profile = readOmp().providers["9router"];
  expect(profile.modelOverrides["cx/gpt-6.2-sol[1m]"].remoteCompaction.v2StreamingEnabled).toBe(true);
  expect(profile.modelOverrides.mine.name).toBe("Custom");
  expect(profile.models[0].api).toBe("anthropic-messages");
  expect(readOmp().providers["9router-media"]).toEqual({ baseUrl: `${baseUrl}/omp-media/v1`, apiKey: key,
    api: "openai-completions", authHeader: true, discovery: { type: "openai-models-list" } });
  expect(readOmp().providers["9router-judge"]).toEqual({ baseUrl: `${baseUrl}/omp-judge/v1`, apiKey: key,
    api: "openrouter-decisions", authHeader: true, discovery: { type: "openai-models-list" } });
  expect(read(".omp/agent/config.yml")).toBe(roleConfig);
  expect(readPi().find(m => m.id === "openai/gpt-5.4").api).toBe("openai-responses");
  expect(readPi().some(m => m.id === "openai/gpt-4o" || m.remoteCompaction)).toBe(false);
  await change("openai", "gpt-5.4", false);
  await apply();
  expect(readOmp().providers["9router"].modelOverrides["openai/gpt-5.4"]).toBeUndefined();
  expect(readPi().find(m => m.id === "openai/gpt-5.4").api).toBeUndefined();
  await change("openai", "gpt-5.4", null);
  await omp.DELETE();
  expect(readOmp().providers).toEqual({ other: { api: "openai-completions" } });
  expect(read(".omp/agent/config.yml")).toBe(roleConfig);
});

it("uses the same model adapters in 9router connect", async () => {
  const { TOOLS } = createRequire(import.meta.url)("../../cli/src/cli/commands/connectTools.js");
  const models = new Map((await catalog()).map(row => [row.id, row]));
  for (const tool of TOOLS.filter(tool => ["pi", "omp"].includes(tool.id))) {
    await tool.apply({ baseUrl, apiKey: key, catalog: models, model: "openai/gpt-5.4" });
  }
  expect(readOmp().providers["9router"].modelOverrides["openai/gpt-5.4"].remoteCompaction.enabled).toBe(true);
  expect(readOmp().providers["9router-media"].discovery.type).toBe("openai-models-list");
  expect(readOmp().providers["9router-media"]).not.toHaveProperty("models");
  expect(readPi()[0].api).toBe("openai-responses");
});

it("discovers only key-visible media with native runner metadata, separate from chat discovery", async () => {
  const owner = await db.createApiKey("Media discovery", "test");
  const getMedia = async () => (await (await lookup.GET(new Request(`${baseUrl}/omp-media/v1/models`, {
    headers: keyHeaders(owner.key),
  }), { params: { model: ["omp-media"] } })).json()).data;
  const expected = { "cx/speech": "speech", "cx/transcribe": "transcription", "cx/gpt-image-2": "image" };
  const allow = ids => db.updateApiKey(owner.id, { access: { restricted: true, allow: ids } });
  await allow(Object.keys(expected));
  const rows = await getMedia();
  expect(Object.fromEntries(rows.map(row => [row.id, row.output_modalities]))).toEqual(
    Object.fromEntries(Object.entries(expected).map(([id, modality]) => [id, [modality]])));
  await allow(["cx/transcribe"]);
  expect((await getMedia()).map(row => row.id)).toEqual(["cx/transcribe"]);
  const chat = await list.GET(new Request(`${baseUrl}/models`, { headers: keyHeaders(owner.key) }));
  expect((await chat.json()).data.some(row => row.id in expected)).toBe(false);
});

it("rewrites discovery and native inference to the existing v1 endpoints", async () => {
  const { default: nextConfig } = await import("../../next.config.mjs");
  const { unstable_getResponseFromNextConfig } = await import("next/experimental/testing/server");
  const routes = { models: "models/omp-media", "audio/speech": "audio/speech", "audio/transcriptions": "audio/transcriptions",
    "images/generations": "images/generations", "images/edits": "images/edits", embeddings: "embeddings" };
  for (const [path, target] of Object.entries(routes)) {
    const response = await unstable_getResponseFromNextConfig({ nextConfig, url: `${baseUrl}/omp-media/v1/${path}` });
    expect(new URL(response.headers.get("x-middleware-rewrite")).pathname).toBe(`/api/v1/${target}`);
  }
  for (const [path, target] of [["models", "models/omp-judge"], ["decisions", "decisions"]]) {
    const response = await unstable_getResponseFromNextConfig({ nextConfig, url: `${baseUrl}/omp-judge/v1/${path}` });
    expect(new URL(response.headers.get("x-middleware-rewrite")).pathname).toBe(`/api/v1/${target}`);
  }
  for (const [path, target] of [["rerank", "rerank"], ["videos", "omp-runners/videos"],
    ["videos/job/content", "omp-runners/videos/job/content"]]) {
    const response = await unstable_getResponseFromNextConfig({ nextConfig, url: `${baseUrl}/omp-runners/${path}` });
    expect(new URL(response.headers.get("x-middleware-rewrite")).pathname).toBe(`/api/v1/${target}`);
  }
});

it("lists embeddings as media and only question-based decision models as judges", async () => {
  await db.createProviderConnection({ provider: "cloudflare-ai", name: "cf", apiKey: "fake", authType: "apikey",
    providerSpecificData: { accountId: "acct", enabledModels: ["@cf/cloudflare/clef", "@cf/cloudflare/clairic"] } });
  await db.createProviderConnection({ provider: "voyage-ai", name: "embeddings", apiKey: "fake", authType: "apikey",
    providerSpecificData: { enabledModels: ["voyage-3-large"] } });
  const owner = await db.createApiKey("Judge discovery", "test");
  const get = async slug => (await (await lookup.GET(new Request(`${baseUrl}/${slug}/v1/models`, {
    headers: keyHeaders(owner.key),
  }), { params: { model: [slug] } })).json()).data;
  const judges = (await get("omp-judge")).map(row => row.id);
  expect(judges.some(id => id.endsWith("/clef"))).toBe(true);
  expect(judges.some(id => id.endsWith("/clairic"))).toBe(false);
  const embedding = (await get("omp-media")).filter(row => row.output_modalities[0] === "embedding");
  expect(embedding.map(row => row.id)).toEqual(expect.arrayContaining([expect.stringMatching(/\/voyage-3-large$/)]));
});

it("advertises allowed video models across native and executor providers", async () => {
  await db.createProviderConnection({ provider: "opencode-zen", name: "video", apiKey: "fake", authType: "apikey",
    providerSpecificData: { enabledModels: ["veo-3.1", "veo-3.1-fast"] } });
  await db.createProviderConnection({ provider: "xai", name: "xAI video", apiKey: "fake", authType: "apikey" });
  await db.createProviderConnection({ provider: "veoaifree-web", name: "Free video", authType: "none" });
  const owner = await db.createApiKey("Video discovery", "test");
  await db.updateApiKey(owner.id, { access: { restricted: true, allow: ["ocz/veo-3.1", "xai/grok-imagine-video", "veoaifree-web/veo"] } });
  const response = await lookup.GET(new Request(`${baseUrl}/models/omp-video`, { headers: keyHeaders(owner.key) }),
    { params: { model: ["omp-video"] } });
  expect(response.status).toBe(200);
  expect((await response.json()).data.map(row => row.id).sort()).toEqual(["ocz/veo-3.1", "veo-free/veo", "xai/grok-imagine-video"]);
});

it("rewrites the Antigravity client model to the pinned Astra endpoint", async () => {
  const { default: nextConfig } = await import("../../next.config.mjs");
  const { unstable_getResponseFromNextConfig } = await import("next/experimental/testing/server");
  const clientModel = "gemini-3.1-flash-lite:streamGenerateContent";
  const response = await unstable_getResponseFromNextConfig({ nextConfig,
    url: `http://localhost/gemini-astra/cx/gpt-6.3-astra/v1beta/models/${clientModel}?alt=sse` });
  expect(new URL(response.headers.get("x-middleware-rewrite")).pathname)
    .toBe(`/api/v1beta/astra/cx/gpt-6.3-astra/models/${clientModel}`);
});

it.each(["/v1/skydive", "/realtime/sd"])("rewrites %s to the signaling handler", async pathname => {
  const { default: nextConfig } = await import("../../next.config.mjs");
  const { unstable_getResponseFromNextConfig } = await import("next/experimental/testing/server");
  const response = await unstable_getResponseFromNextConfig({ nextConfig, url: `http://localhost${pathname}` });
  expect(new URL(response.headers.get("x-middleware-rewrite")).pathname).toBe("/api/v1/skydive");
});
