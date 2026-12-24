import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { upstream } = vi.hoisted(() => ({ upstream: vi.fn() }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));

const { generateMedia } = vi.hoisted(() => ({ generateMedia: vi.fn() }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({ generateMedia }) }));

const route = "/v1/omp-runners/videos";
const origin = "http://localhost";
const prompt = "A paper boat";
const clip = new Uint8Array([0, 255, 65, 129]);
const inline = Buffer.from(clip).toString("base64");
const xaiRoot = "https://api.x.ai/v1/videos";
const orRoot = "https://openrouter.ai/api/v1/videos";
const vertexModel = "veo-3.1-generate-preview";
const vertexModelPath = `projects/video-project/locations/us-central1/publishers/google/models/${vertexModel}`;
const vertexRoot = `https://aiplatform.googleapis.com/v1/${vertexModelPath}`;
const operation = `${vertexModelPath}/operations/operation-1`;
const pollinationsRoot = "https://gen.pollinations.ai";
const pollinationsJob = "a".repeat(64);
const pollinationsModel = "publisher/video";
const pollinationsCreate = `${pollinationsRoot}/video/A%20paper%20boat?model=publisher%2Fvideo`;
const pollinationsMedia = "https://media.pollinations.ai/video-test";
const xaiMedia = "https://vidgen.x.ai/video-test.mp4";
const orMedia = "https://video-files.example/unsigned.mp4";
const pollinationsClip = () => new Response(clip, { headers: {
  "Content-Type": "video/mp4", Link: `<${pollinationsMedia}>; rel="enclosure"`,
} });
const auth = (key) => ({ Authorization: `Bearer ${key}` });
let dir, db, submit, poll, download, owner, stranger;

async function loadRoutes() {
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  submit = (await import("@/app/api/v1/omp-runners/videos/route.js")).POST;
  poll = (await import("@/app/api/v1/omp-runners/videos/[id]/route.js")).GET;
  download = (await import("@/app/api/v1/omp-runners/videos/[id]/content/route.js")).GET;
}

function closeDb() {
  globalThis._dbAdapter?.instance?.close();
  globalThis._dbAdapter = undefined;
}

const hostedState = Symbol.for("9router.hostedVideoFiles");

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-omp-video-providers-"));
  vi.stubEnv("DATA_DIR", dir);
  delete globalThis[hostedState];
  for (const name of ["_dbAdapter", "__routerModelSync", "_pendingRequests", "_lastErrorProvider", "_statsEmitter",
    "_pendingGroups", "_recentRing", "_connectionMapCache", "_statsEmitTimers"]) vi.stubGlobal(name, undefined);
  upstream.mockReset();
  upstream.mockImplementation(async (url) => { throw new Error(`Unexpected upstream fetch: ${url}`); });
  vi.stubGlobal("fetch", upstream);
  await loadRoutes();
  owner = await db.createApiKey("Video owner", "test");
  stranger = await db.createApiKey("Other API client", "test");
});

afterEach(() => {
  closeDb();
  clearTimeout(globalThis._statsEmitTimers?.pending);
  clearTimeout(globalThis._statsEmitTimers?.update);
  for (const record of globalThis[hostedState]?.files.values() ?? []) clearTimeout(record.timer);
  delete globalThis[hostedState];
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function addAccount(provider, token, { name = "Original", priority = 2 } = {}) {
  const credential = provider === "vertex" ? {
    authType: "oauth", accessToken: token, providerSpecificData: { projectId: "video-project" },
  } : { authType: "apikey", apiKey: token };
  return db.createProviderConnection({ provider, name, priority, ...credential });
}

async function create(model) {
  const response = await submit(new Request(`${origin}${route}`, {
    method: "POST", headers: { ...auth(owner.key), "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt }),
  }));
  const job = await response.json();
  expect(response.ok, JSON.stringify(job)).toBe(true);
  expect(response.headers.get("x-9router-connection-id")).toBeNull();
  expect(job.id).toMatch(/^video_9r_/);
  expect(job.polling_url).toBe(`${route}/${job.id}`);
  return job;
}

function get(id, { key = owner.key, contentUrl, alternate } = {}) {
  const url = contentUrl || `${route}/${id}${alternate ? "?provider=deeprelay" : ""}`;
  const headers = { ...auth(key), ...(alternate && { "x-connection-id": alternate.id, "x-9router-connection-id": alternate.id }) };
  return (contentUrl ? download : poll)(new Request(new URL(url, origin), { headers }), { params: Promise.resolve({ id }) });
}

const calls = () => upstream.mock.calls.map(([url, init]) => [
  String(url), init?.method || "GET", new Headers(init?.headers).get("Authorization"),
]);

it.each([
  {
    provider: "xai", model: "grok-imagine-video", nativeId: "xai-job-1",
    createUrl: `${xaiRoot}/generations`, created: { request_id: "xai-job-1" },
    pollUrl: `${xaiRoot}/xai-job-1`, completed: { status: "done", video: { url: xaiMedia } },
    media: xaiMedia,
  },
  {
    provider: "openrouter", model: "google/veo-3.1", nativeId: "or-job-1",
    createUrl: orRoot, created: { id: "or-job-1", status: "queued" },
    pollUrl: `${orRoot}/or-job-1`, completed: { id: "or-job-1", status: "completed", unsigned_urls: [orMedia] },
    media: orMedia,
  },
  {
    provider: "vertex", model: vertexModel, nativeId: Buffer.from(operation).toString("base64url"),
    createUrl: `${vertexRoot}:predictLongRunning`, created: { name: operation },
    pollUrl: `${vertexRoot}:fetchPredictOperation`, pollMethod: "POST",
    completed: { name: operation, done: true, response: { videos: [{ bytesBase64Encoded: inline, mimeType: "video/mp4" }] } },
  },
  {
    provider: "pollinations", model: pollinationsModel, nativeId: pollinationsJob,
    createUrl: pollinationsCreate, createMethod: "GET", created: { id: pollinationsJob, status: "pending" },
    pollUrl: `${pollinationsRoot}/v1/jobs/${pollinationsJob}`,
    completed: { id: pollinationsJob, status: "succeeded", result_url: "https://untrusted.example/result" },
    media: pollinationsMedia,
  },
])("persists $provider job ownership and polls with the submitting account", async ({
  provider, model, nativeId, createUrl, createMethod = "POST", created, pollUrl, pollMethod = "GET", completed, media,
}) => {
  const token = `sk_${provider}_original`;
  const original = await addAccount(provider, token);
  upstream.mockResolvedValueOnce(Response.json(created, { status: 202 }));
  const { id, status } = await create(`${provider}/${model}`);
  expect(status).toBe("queued");
  expect(calls()).toEqual([[createUrl, createMethod, `Bearer ${token}`]]);

  // Reopen the on-disk database and reload handlers so a process-local map cannot satisfy the test.
  closeDb();
  await loadRoutes();
  const alternate = await addAccount(provider, `sk_${provider}_other`, { name: "Alternate", priority: 1 });
  expect((await get(id, { key: stranger.key, alternate })).status).toBe(404);
  expect((await get(nativeId, { alternate })).status).toBe(404);
  await db.updateProviderConnection(original.id, { isActive: false });
  expect((await get(id, { alternate })).status).toBe(409);
  expect(upstream).toHaveBeenCalledTimes(1);
  await db.updateProviderConnection(original.id, { isActive: true });

  upstream.mockResolvedValueOnce(Response.json(completed));
  if (provider === "pollinations") upstream.mockResolvedValueOnce(pollinationsClip());
  const finished = await get(id, { alternate });
  const result = await finished.json();
  expect(finished.ok, JSON.stringify(result)).toBe(true);
  expect(result).toMatchObject({ id, status: "completed", polling_url: `${route}/${id}` });
  const expected = [[createUrl, createMethod, `Bearer ${token}`], [pollUrl, pollMethod, `Bearer ${token}`]];
  if (provider === "pollinations") expected.push([`${pollUrl}/result`, "GET", `Bearer ${token}`]);
  expect(calls()).toEqual(expected);

  if (provider === "xai" || provider === "pollinations") expect(result.unsigned_urls).toEqual([media]);
  if (provider === "vertex") {
    expect(JSON.parse(upstream.mock.calls[1][1].body)).toEqual({ operationName: operation });
    expect(JSON.stringify(result)).not.toContain(inline);
  } else if (provider === "openrouter") {
    expect(JSON.stringify(result)).not.toContain(orMedia);
  }
  let contentUrl = `${route}/${id}/content`;
  if (provider === "vertex" || provider === "openrouter") {
    expect(result.unsigned_urls).toHaveLength(1);
    [contentUrl] = result.unsigned_urls;
    expect(contentUrl).toMatch(new RegExp(`^${route}/${id}/content(?:\\?index=0)?$`));
  }
  expect((await get(id, { key: stranger.key, contentUrl })).status).toBe(404);
  expect(calls()).toEqual(expected);
  const clipResponse = () => new Response(clip, { headers: { "Content-Type": "video/mp4" } });
  upstream.mockImplementation(async (value) => {
    const url = String(value);
    if (provider !== "openrouter" && url === pollUrl) return Response.json(completed);
    if (provider === "pollinations" && url === `${pollUrl}/result`) return pollinationsClip();
    if (media && provider !== "openrouter" && url === media) return clipResponse();
    if (provider === "openrouter" && [`${pollUrl}/content`, `${pollUrl}/content?index=0`].includes(url)) return clipResponse();
    throw new Error(`Unexpected content fetch: ${url}`);
  });
  const file = await get(id, { alternate, contentUrl });
  expect(file.status).toBe(200);
  expect(file.headers.get("content-type")).toBe("video/mp4");
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(clip);
  if (provider === "vertex") {
    for (const call of calls().slice(expected.length)) expect(call).toEqual(expected[1]);
  } else {
    const contentCalls = calls().slice(expected.length);
    if (provider !== "openrouter") {
      // A provider may re-poll its own job but must never authenticate a CDN fetch.
      expect(contentCalls.at(-1)).toEqual([media, "GET", null]);
      if (contentCalls.length > 1) expect(contentCalls.slice(0, -1)).toEqual(expected.slice(1));
    } else {
      expect(contentCalls).toHaveLength(1);
      const [[destination, method, authorization]] = contentCalls;
      expect([`${pollUrl}/content`, `${pollUrl}/content?index=0`]).toContain(destination);
      expect([method, authorization]).toEqual(["GET", `Bearer ${token}`]);
    }
  }
});

it("persists a synchronous Pollinations cache hit without inventing an upstream job ID", async () => {
  await addAccount("pollinations", "sk_pollinations_original");
  upstream.mockResolvedValueOnce(pollinationsClip());
  const result = await create(`pollinations/${pollinationsModel}`);
  expect(result).toMatchObject({ status: "completed", unsigned_urls: [pollinationsMedia] });

  closeDb();
  await loadRoutes();
  expect((await get(result.id, { key: stranger.key })).status).toBe(404);
  expect(await (await get(result.id)).json()).toEqual(result);
  expect(calls()).toEqual([[pollinationsCreate, "GET", "Bearer sk_pollinations_original"]]);
});

it("does not fetch a Pollinations result for a different job ID in the poll reply", async () => {
  const token = "sk_pollinations_original";
  await addAccount("pollinations", token);
  upstream.mockResolvedValueOnce(Response.json({ id: pollinationsJob, status: "pending" }, { status: 202 }));
  const { id } = await create(`pollinations/${pollinationsModel}`);

  upstream.mockResolvedValueOnce(Response.json({ id: "b".repeat(64), status: "succeeded" }));
  expect((await get(id)).status).toBe(502);
  expect(calls()).toEqual([
    [pollinationsCreate, "GET", `Bearer ${token}`],
    [`${pollinationsRoot}/v1/jobs/${pollinationsJob}`, "GET", `Bearer ${token}`],
  ]);
});

it.each([
  ["grok-web", "grok-video"], ["muse-web", "muse-video"], ["uc-web", "default"], ["veoaifree-web", "veo"],
])("stores %s synchronous video for only the submitting key", async (provider, model) => {
  if (provider !== "veoaifree-web") await addAccount(provider, "executor-credential");
  generateMedia.mockReset().mockResolvedValueOnce([{ b64: inline, mime: "video/mp4" }]);
  const job = await create(`${provider}/${model}`);
  expect(job.status).toBe("completed");
  expect(await (await get(job.id)).json()).toEqual(job);
  const [contentUrl] = job.unsigned_urls;
  expect((await get(job.id, { key: stranger.key, contentUrl })).status).toBe(404);
  const content = await get(job.id, { contentUrl });
  expect(content.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await content.arrayBuffer())).toEqual(clip);
  expect(generateMedia).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "video", model, prompt }));
  expect(upstream).not.toHaveBeenCalled();
});
