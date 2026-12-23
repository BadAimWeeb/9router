import { readFile, rm } from "node:fs/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { DATA_DIR } from "@/lib/dataDir.js";
import { POST } from "../../src/app/api/v1/files/route.js";
import { DELETE } from "../../src/app/api/v1/files/[id]/route.js";
import { withHostedVideoFile, withStagedHostedVideos } from "../../src/sse/services/hostedVideoFiles.js";

vi.mock("@/lib/dataDir.js", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return { DATA_DIR: await mkdtemp(join(tmpdir(), "9router-hosted-video-expiry-")) };
});

vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: async (key) => key === "test-key" ? { id: "expiry-test-owner", isActive: true } : null,
  getApiKeyPeriodUsage: vi.fn(),
}));

const BASE_URL = "http://localhost/v1/files";
const HEADERS = { Authorization: "Bearer test-key" };

beforeAll(() => vi.stubEnv("NINEROUTER_HOSTED_VIDEO", "1"));
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(DATA_DIR, { recursive: true, force: true });
});

function upload(seconds) {
  const body = new FormData();
  body.set("file", new Blob([new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112])], { type: "video/mp4" }), "clip.mp4");
  body.set("purpose", "user_data");
  if (seconds !== undefined) {
    body.set("expires_after[anchor]", "created_at");
    body.set("expires_after[seconds]", String(seconds));
  }
  return POST(new Request(BASE_URL, { method: "POST", headers: HEADERS, body }));
}

it.each([
  ["omitted", undefined, 86_400],
  ["one hour", 3600, 3600],
  ["two hours", 7200, 7200],
  ["one day", 86_400, 86_400],
])("stores the advertised expiration for %s", async (_name, seconds, expectedTtl) => {
  const response = await upload(seconds);
  expect(response.status).toBe(200);
  const file = await response.json();
  try {
    expect(file.expires_at - file.created_at).toBe(expectedTtl);
  } finally {
    await DELETE(new Request(`${BASE_URL}/${file.id}`, { method: "DELETE", headers: HEADERS }), {
      params: Promise.resolve({ id: file.id }),
    });
  }
});

it.each([3599, 86_401])("rejects an explicit expiration of %d seconds", async (seconds) => {
  expect((await upload(seconds)).status).toBe(400);
});

it("stages the exact video bytes in order and removes them before propagating operation errors", async () => {
  const owner = "staging-test-owner";
  const videos = [Buffer.alloc(50_001, 0xa9), Buffer.from([0x01, 0x02])];
  const paths = [];
  const failure = new Error("operation failed");

  await expect(withStagedHostedVideos(owner, videos.map((video) => video.toString("base64")), undefined, async (ids) => {
    for (const [index, id] of ids.entries()) {
      await withHostedVideoFile(owner, id, async (path) => {
        paths.push(path);
        expect(await readFile(path)).toEqual(videos[index]);
      });
    }
    expect(paths).toHaveLength(videos.length);
    throw failure;
  })).rejects.toBe(failure);

  for (const path of paths) await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("counts staged videos against the same owner quota as public uploads", async () => {
  const owner = "expiry-test-owner";
  const uploaded = await (await upload()).json();
  const videos = Array(4).fill("AQ==");
  const operation = vi.fn();
  try {
    const response = await withStagedHostedVideos(owner, videos, undefined, operation);
    expect(response.status).toBe(429);
    expect(operation).not.toHaveBeenCalled();

    const result = await withStagedHostedVideos(owner, videos.slice(0, 3), undefined, async () => (await upload()).status);
    expect(result).toBe(429);
  } finally {
    await DELETE(new Request(`${BASE_URL}/${uploaded.id}`, { method: "DELETE", headers: HEADERS }), {
      params: Promise.resolve({ id: uploaded.id }),
    });
  }
});
