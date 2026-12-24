import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { upstream } = vi.hoisted(() => ({ upstream: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));

const route = "/v1/omp-runners/videos";
const base = `http://localhost${route}`;
const consoleBase = "https://opencode.ai/inference/openrouter/api/v1/videos";
const defaultModel = "ocz/veo-3.1";
let dir, db, submit, poll, download, owner, account;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-omp-video-"));
  vi.stubEnv("DATA_DIR", dir);
  vi.resetModules();
  upstream.mockReset();
  db = await import("@/lib/db/index.js");
  submit = (await import("@/app/api/v1/omp-runners/videos/route.js")).POST;
  poll = (await import("@/app/api/v1/omp-runners/videos/[id]/route.js")).GET;
  download = (await import("@/app/api/v1/omp-runners/videos/[id]/content/route.js")).GET;
  owner = await db.createApiKey("Video owner", "test");
  account = await db.createProviderConnection({ provider: "opencode-zen", authType: "apikey", name: "Video", apiKey: "console-credential" });
});

afterEach(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const auth = (key) => key ? { Authorization: `Bearer ${key}` } : {};
const post = (body = {}, { key = owner.key, headers } = {}) => submit(new Request(`${base}?provider=xai`, {
  method: "POST", headers: { ...auth(key), "Content-Type": "application/json", ...headers },
  body: JSON.stringify({ model: defaultModel, prompt: "A paper boat", ...body }),
}));
const get = (id, { key = owner.key, headers, content = false, query = "" } = {}) => (content ? download : poll)(
  new Request(`${base}/${id}${content ? "/content" : ""}${query}`, { headers: { ...auth(key), ...headers } }),
  { params: Promise.resolve({ id }) },
);
const frame = (url, frame_type = "first_frame") => ({ type: "image_url", image_url: { url }, frame_type });

it("translates omp frames and ordered references, then polls and streams owner-bound video", async () => {
  const frame_images = [frame("https://example.com/first.png"), frame("https://example.com/last.png", "last_frame")];
  const input_references = [
    { type: "video_url", video_url: { url: "https://example.com/example.mp4" } },
    { type: "image_url", image_url: { url: "https://example.com/reference.png" } },
  ];
  upstream.mockResolvedValueOnce(Response.json({ id: "native-id", status: "pending" }, { status: 202 }));
  const created = await post({ duration: 5, generate_audio: false, frame_images, input_references }, {
    headers: { "x-connection-id": "caller-account", "x-9router-connection-id": "caller-account", "idempotency-key": "replay" },
  });
  expect(created.status).toBe(202);
  expect(created.headers.get("x-9router-connection-id")).toBeNull();
  const { id, ...job } = await created.json();
  expect(id).toMatch(/^video_9r_/);
  expect(job).toEqual({ status: "queued", polling_url: `${route}/${id}` });
  expect(upstream.mock.lastCall[0]).toBe(consoleBase);
  expect(upstream.mock.lastCall[1].headers).toMatchObject({ Authorization: "Bearer console-credential" });
  expect(upstream.mock.lastCall[1].headers["Idempotency-Key"]).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.parse(upstream.mock.lastCall[1].body)).toEqual({
    model: "veo-3.1", prompt: "A paper boat", duration: 5, generate_audio: false, frame_images, input_references,
  });

  const stranger = await db.createApiKey("Not the owner", "test");
  expect((await get(id, { key: stranger.key })).status).toBe(404);
  expect((await get(id, { content: true, key: stranger.key })).status).toBe(404);
  expect((await get(id, { content: true })).status).toBe(404);
  expect((await get("native-id", { headers: { "x-connection-id": account.id } })).status).toBe(404);
  expect(upstream).toHaveBeenCalledTimes(1);

  upstream.mockResolvedValueOnce(Response.json({ id: "native-id", status: "completed", usage: { cost: 1 },
    unsigned_urls: ["https://cdn.example/one.mp4", "https://cdn.example/two.mp4"] }));
  const finished = await get(id, { query: "?provider=xai", headers: { "x-connection-id": "wrong" } });
  expect(upstream.mock.lastCall[0]).toBe(`${consoleBase}/native-id`);
  expect(await finished.json()).toEqual({ id, status: "completed", polling_url: `${route}/${id}`, usage: { cost: 1 },
    unsigned_urls: [0, 1].map((index) => `${route}/${id}/content?index=${index}`) });

  upstream.mockResolvedValueOnce(new Response("movie bytes", { headers: { "Content-Type": "video/mp4" } }));
  const file = await get(id, { content: true, query: "?provider=xai&index=1", headers: { "x-connection-id": "wrong" } });
  expect(upstream.mock.lastCall[0]).toBe(`${consoleBase}/native-id/content?index=1`);
  expect(file.headers.get("x-9router-connection-id")).toBeNull();
  expect(file.headers.get("content-type")).toBe("video/mp4");
  expect(await file.text()).toBe("movie bytes");
  await db.updateProviderConnection(account.id, { apiKey: "replacement" });
  expect((await get(id)).status).toBe(409);
  expect(upstream).toHaveBeenCalledTimes(3);
});

it("fails before billing for unauthenticated, unsupported, and nonrepresentable submissions", async () => {
  expect((await post({}, { key: null })).status).toBe(401);
  for (const body of [
    { model: "openai/gpt-5" }, { model: "ocz/unknown" },
    { previous_job_id: "somebody-elses-job" }, { provider: { options: { account: "other" } } },
    { callback_url: "https://example.com/notify" },
    { frame_images: [frame("https://example.com/a.png"), frame("https://example.com/b.png")] },
    { model: "ocz/grok-imagine-video-1.5", frame_images: [frame("https://example.com/a.png", "last_frame")] },
  ]) expect((await post(body)).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});

it("maps frames to DeepRelay's first and last inputs and normalizes provider errors", async () => {
  await db.createProviderConnection({ provider: "deeprelay", authType: "apikey", name: "DeepRelay", apiKey: "relay-key" });
  upstream.mockResolvedValueOnce(Response.json({ id: "relay-id", status: "queued" }));
  const made = await post({ model: "dr/seedance-2.0", duration: 5, frame_images: [
    frame("https://example.com/start.png"), frame("https://example.com/end.png", "last_frame"),
  ] });
  expect(made.status).toBe(200);
  expect(JSON.parse(upstream.mock.lastCall[1].body)).toEqual({ model: "deeprelay/seedance-2.0", prompt: "A paper boat",
    seconds: 5, input_reference: "https://example.com/start.png", last_frame: "https://example.com/end.png" });
  const { id } = await made.json();
  upstream.mockResolvedValueOnce(Response.json({ id: "relay-id", status: "failed", error: { message: "Generation failed" } }));
  expect(await (await get(id)).json()).toEqual({ id, status: "failed", polling_url: `${route}/${id}`, error: "Generation failed" });
});

it("serves settled Omni output as bytes without asking the client to download an external URL", async () => {
  upstream.mockResolvedValueOnce(Response.json({ id: "omni-id", status: "in_progress" }));
  const { id } = await (await post({ model: "ocz/gemini-omni-1.2-flash", frame_images: [frame("data:image/png;base64,QUJD")] })).json();
  expect(JSON.parse(upstream.mock.lastCall[1].body).input).toEqual([
    { type: "image", mime_type: "image/png", data: "QUJD" }, { type: "text", text: "A paper boat" },
  ]);
  const output = { id: "omni-id", status: "completed", usage: { cost: 0.25 }, steps: [
    { type: "model_output", content: [{ type: "video", mime_type: "video/mp4", data: "REVG" }] },
  ] };
  upstream.mockResolvedValueOnce(Response.json(output)).mockResolvedValueOnce(Response.json(output));
  expect(await (await get(id)).json()).toMatchObject({ status: "completed", unsigned_urls: [`${route}/${id}/content`] });
  const content = await get(id, { content: true });
  expect(content.headers.get("content-type")).toBe("video/mp4");
  expect(await content.text()).toBe("DEF");
  expect(upstream.mock.lastCall[0]).toBe("https://opencode.ai/inference/google/v1beta/interactions/omni-id");
});
