import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { upstream, publicFetch } = vi.hoisted(() => ({ upstream: vi.fn(), publicFetch: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));
vi.mock("@/shared/utils/ssrfGuard.js", async (original) => ({ ...await original(), fetchPublic: publicFetch }));

const root = "https://opencode.ai/inference";
const local = "http://localhost/v1/videos";
const provider = "opencode-zen";
let dir, db, create, poll, download, owner, account;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-zen-video-"));
  vi.stubEnv("DATA_DIR", dir);
  vi.resetModules();
  upstream.mockReset();
  publicFetch.mockReset();
  db = await import("@/lib/db/index.js");
  create = (await import("@/app/api/v1/videos/generations/route.js")).POST;
  poll = (await import("@/app/api/v1/videos/[id]/route.js")).GET;
  download = (await import("@/app/api/v1/videos/[id]/content/route.js")).GET;
  owner = await db.createApiKey("Video owner", "test");
  account = await db.createProviderConnection({ provider, authType: "apikey", name: "Video", apiKey: "console-credential" });
});

afterEach(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const headers = (key, pin) => ({ ...(key && { Authorization: `Bearer ${key}` }), ...(pin && { "x-connection-id": pin }) });
const post = (model, fields = {}, key = owner.key, pin) => create(new Request(`${local}/generations`, {
  method: "POST", headers: { ...headers(key, pin), "Content-Type": "application/json" },
  body: JSON.stringify({ model: `ocz/${model}`, prompt: "a sailboat", ...fields }),
}));
const get = (id, { key = owner.key, pin, content = false, query = "" } = {}) => {
  const url = `${local}/${id}${content ? "/content" : ""}${query}`;
  return (content ? download : poll)(new Request(url, { headers: headers(key, pin) }), { params: Promise.resolve({ id }) });
};
const sentBody = () => JSON.parse(upstream.mock.lastCall[1].body);
const video = (bytes) => new Response(bytes, { headers: { "Content-Type": "video/mp4" } });

it("routes both Grok models and all four OpenRouter models through Console, not the native providers", async () => {
  const image = "https://example.com/input.png";
  for (const model of ["grok-imagine-video-1.5", "grok-imagine-video-1.5-lite", "seedance-2.5", "seedance-2.5-flash", "veo-3.1", "veo-3.1-fast"]) {
    const grok = model.startsWith("grok");
    const native = `job-${upstream.mock.calls.length}`;
    const base = root + (grok ? "/xai/v1/videos" : "/openrouter/api/v1/videos");
    upstream.mockResolvedValueOnce(Response.json(grok ? { request_id: native } : { id: native, status: "pending" }, { status: 202 }));
    const response = await post(model, { image, duration: 6, resolution: "720p", aspect_ratio: "16:9" });
    expect(response.status).toBe(202);
    expect(response.headers.get("x-9router-connection-id")).toBe(account.id);
    const job = await response.json();
    expect(job.id).toMatch(/^video_9r_/);
    expect(job.request_id).toBe(job.id);
    const [url, init] = upstream.mock.lastCall;
    expect(url).toBe(base + (grok ? "/generations" : ""));
    expect(init).toMatchObject({ method: "POST", redirect: "error", noReplay: true, headers: { Authorization: "Bearer console-credential" } });
    expect(sentBody()).toEqual({ model, prompt: "a sailboat", duration: 6, resolution: "720p", aspect_ratio: "16:9",
      ...(grok ? { image: { url: image } } : { frame_images: [{ frame_type: "first_frame", type: "image_url", image_url: { url: image } }] }) });
    upstream.mockResolvedValueOnce(Response.json({ status: grok ? "running" : "in_progress", progress: 17 }));
    expect(await (await get(job.id)).json()).toMatchObject({ id: job.id, status: "in_progress", progress: 17 });
    expect(upstream.mock.lastCall[0]).toBe(`${base}/${native}`);
    expect(upstream.mock.lastCall[1].method).toBe("GET");
  }
  expect(await db.getUsageHistory()).toEqual([]);
});

it("converts Omni frames and durations, ignores user input steps, and settles the actual inclusive token count once", async () => {
  const model = "gemini-omni-1.2-flash";
  const native = "v1_example-1";
  upstream.mockResolvedValueOnce(Response.json({ id: native, status: "in_progress" }));
  const { id } = await (await post(model, { duration: 3, resolution: "720P", aspect_ratio: "16:9", image: "data:image/png;base64,QUJD" })).json();
  expect(upstream.mock.lastCall[0]).toBe(`${root}/google/v1beta/interactions`);
  expect(sentBody()).toEqual({ model, input: [{ type: "image", mime_type: "image/png", data: "QUJD" }, { type: "text", text: "a sailboat" }],
    generation_config: { video_config: { task: "image_to_video" } },
    response_format: { type: "video", duration: "3s", resolution: "720p", aspect_ratio: "16:9" } });
  const data = { id: native, status: "completed", steps: [
    { type: "user_input", content: [{ type: "video", data: "QUJD" }] },
    { type: "model_output", content: [{ type: "text", text: "OK" }, { type: "video", mime_type: "video/mp4", data: "REVG" }] },
  ] };
  upstream.mockResolvedValueOnce(Response.json(data));
  expect(await (await get(id)).json()).toMatchObject({ status: "in_progress" });
  const usage = { total_input_tokens: 44, total_output_tokens: 23168, total_thought_tokens: 1223, cost: 0.29 };
  upstream.mockImplementation(async () => Response.json({ ...data, usage }));
  const responses = await Promise.all([get(id), get(id)]);
  expect(upstream.mock.lastCall[0]).toBe(`${root}/google/v1beta/interactions/${native}`);
  for (const res of responses) expect(await res.json()).toMatchObject({ id, status: "completed", video: { url: "data:video/mp4;base64,REVG" } });
  expect(await db.getApiKeyPeriodUsage(owner.key, "never")).toEqual({ cost: 0.29, tokens: 24435 });
  expect(await db.getUsageHistory()).toMatchObject([{ provider, model, connectionId: account.id, costSource: "upstream",
    tokens: { prompt_tokens: 44, completion_tokens: 24391, reasoning_tokens: 1223 } }]);
});

it("never sends Console credentials to returned URLs, and only releases authenticated content after a settled poll", async () => {
  const native = "gen-vid-01HZX9Q2R7";
  upstream.mockResolvedValueOnce(Response.json({ id: native, status: "pending" }));
  const { id } = await (await post("veo-3.1")).json();
  const other = await db.createApiKey("Other", "test");
  expect((await get(id, { content: true })).status).toBe(404);
  expect((await get(id, { key: other.key })).status).toBe(404);
  expect((await get(id, { pin: "wrong" })).status).toBe(409);
  expect(upstream).toHaveBeenCalledTimes(1);
  upstream.mockResolvedValueOnce(Response.json({ id: native, status: "completed", usage: { cost: 3.2 },
    unsigned_urls: ["https://attacker.invalid/x", "//bad.invalid/other"] }));
  const result = await (await get(id, { pin: account.id })).json();
  const path = `/v1/videos/${id}/content?index=`;
  expect(result).toMatchObject({ video: { url: `${path}0` }, unsigned_urls: [`${path}0`, `${path}1`] });
  expect((await get(id, { content: true, key: other.key })).status).toBe(404);
  expect((await get(id, { content: true, query: "?index=0&index=1" })).status).toBe(400);
  expect((await get(id, { content: true, query: "?index=../other" })).status).toBe(400);
  expect(upstream).toHaveBeenCalledTimes(2);
  upstream.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://cdn.example/media.mp4" } }));
  publicFetch.mockResolvedValueOnce(video("movie bytes"));
  const file = await get(id, { content: true, query: "?index=1", pin: account.id });
  expect(file.headers.get("x-9router-connection-id")).toBe(account.id);
  expect(file.headers.get("content-type")).toBe("video/mp4");
  expect(await file.text()).toBe("movie bytes");
  expect(upstream.mock.lastCall[0]).toBe(`${root}/openrouter/api/v1/videos/${native}/content?index=1`);
  expect(upstream.mock.lastCall[1]).toMatchObject({ redirect: "manual", headers: { Authorization: "Bearer console-credential" } });
  expect(publicFetch.mock.lastCall[0]).toBe("https://cdn.example/media.mp4");
  expect(publicFetch.mock.lastCall[1].headers).toBeUndefined();
  expect(await db.getApiKeyPeriodUsage(owner.key, "never")).toEqual({ cost: 3.2, tokens: 0 });
  await db.updateProviderConnection(account.id, { apiKey: "replaced" });
  expect((await get(id)).status).toBe(409);
  expect((await get(id, { content: true })).status).toBe(409);
  expect(upstream).toHaveBeenCalledTimes(3);
});

it("requires an active local owner and enforces model access and quota opt-in before submitting", async () => {
  const model = "veo-3.1-fast";
  await db.updateSettings({ requireApiKey: false });
  expect((await post(model, {}, null)).status).toBe(401);
  expect((await post("non-video-model")).status).toBe(400);
  await db.updateApiKey(owner.id, { limit: { type: "usd", value: 1, reset: "never" } });
  expect((await post(model)).status).toBe(403);
  await db.updateApiKey(owner.id, { allowAsyncWithQuota: true, access: { restricted: true, allow: [`ocz/${model}`] } });
  expect((await post("veo-3.1")).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
  upstream.mockResolvedValueOnce(Response.json({ id: "job" }));
  const { id } = await (await post(model)).json();
  await db.updateApiKey(owner.id, { access: { restricted: true, allow: ["ocz/veo-3.1"] } });
  expect((await get(id)).status).toBe(403);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it("pins OAuth jobs to the same workspace while allowing the Console token to rotate", async () => {
  const oauth = await db.createProviderConnection({ provider, authType: "oauth", name: "Console", accessToken: "console-old",
    providerSpecificData: { accountId: "user", orgId: "org" } });
  upstream.mockResolvedValueOnce(Response.json({ request_id: "req-1" }));
  const { id } = await (await post("grok-imagine-video-1.5", {}, owner.key, oauth.id)).json();
  await db.updateProviderConnection(oauth.id, { accessToken: "console-new" });
  const clip = { url: "https://vidgen.x.ai/clip.mp4", duration: 6 };
  upstream.mockResolvedValueOnce(Response.json({ status: "done", video: clip, usage: { cost: 0.84 } }));
  expect(await (await get(id)).json()).toMatchObject({ status: "completed", video: clip });
  expect(upstream.mock.lastCall[1].headers.Authorization).toBe("Bearer console-new");
  await db.updateProviderConnection(oauth.id, { providerSpecificData: { accountId: "user", orgId: "different" } });
  expect((await get(id)).status).toBe(409);
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("rejects unsafe upstream job IDs and never replays a possibly billable submission", async () => {
  upstream.mockResolvedValueOnce(Response.json({ id: "../escape?url=https://bad.invalid" }));
  expect((await post("seedance-2.5")).status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect((await get("video_9r_forged", { query: "?provider=xai" })).status).toBe(404);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it("reports an incomplete Omni job with no model video as failed, never as a completed clip", async () => {
  upstream.mockResolvedValueOnce(Response.json({ id: "v1_demo", status: "queued" }));
  const { id } = await (await post("gemini-omni-1.2-flash")).json();
  upstream.mockResolvedValueOnce(Response.json({ id: "v1_demo", status: "incomplete", steps: [], errors: [{ message: "No video" }] }));
  expect(await (await get(id)).json()).toMatchObject({ id, status: "failed", error: { message: "No video" } });
  expect(await db.getUsageHistory()).toMatchObject([{ status: "error", cost: 0 }]);
});
