import { describe, expect, it } from "vitest";
import { supportsOmpVideoModel, toGeneration } from "@/app/api/v1/omp-runners/videos/input.js";

const prompt = "A paper boat";
const start = "https://example.com/start.png";
const end = "https://example.com/end.png";
const video = "https://example.com/motion.mp4";
const audio = "https://example.com/sound.mp3";
const inline = "data:image/png;base64,AA==";
const ref = (kind, url) => ({ type: `${kind}_url`, [`${kind}_url`]: { url } });
const frame = (url, frame_type = "first_frame") => ({ ...ref("image", url), frame_type });
const convert = (provider, fields = {}, model = "vendor/video") => toGeneration({ prompt, ...fields }, provider, model);

it.each([
  ["xai", "grok-imagine-video"],
  ["openrouter", "google/veo-3.1"],
  ["pollinations", "video"],
  ["vertex", "veo-3.0-generate-001"],
  ["grok-web", "grok-video"],
  ["muse-web", "muse-video"],
  ["uc-web", "default"],
  ["veoaifree-web", "veo"],
  ["deeprelay", "seedance-2.0"],
  ["nanogpt-payg", "vendor/new-catalog-entry"],
  ["opencode-zen", "gemini-omni-1.2-flash"],
])("accepts text-only submissions for %s without injecting optional values", (provider, model) => {
  expect(supportsOmpVideoModel(provider, model)).toBe(true);
  expect(convert(provider, {}, model)).toEqual({ model: `${provider}/${model}`, prompt });
});

it("excludes video-labelled targets with no transport and unknown Zen families", () => {
  expect(supportsOmpVideoModel("runwayml", "gen4_turbo")).toBe(false);
  expect(supportsOmpVideoModel("opencode-zen", "toString")).toBe(false);
});

it("maps an xAI first frame separately from guidance images", () => {
  expect(convert("xai", { seconds: "5", generate_audio: false, frame_images: [frame(start)] })).toEqual({
    model: "xai/vendor/video", prompt, duration: 5, generate_audio: false, image: { url: start },
  });
  expect(convert("xai", { input_references: [ref("image", end), ref("image", inline)] })).toEqual({
    model: "xai/vendor/video", prompt, reference_images: [{ url: end }, { url: inline }],
  });
});

it.each([["openrouter", "google/veo-3.1"], ["opencode-zen", "veo-3.1"]])(
  "preserves the order and media type of %s inputs", (provider, model) => {
    const frame_images = [frame(end, "last_frame"), frame(start)];
    const input_references = [ref("video", video), ref("image", inline), ref("audio", audio)];
    const fields = { frame_images, input_references, size: "1280x720", seed: 0, generate_audio: false };
    expect(convert(provider, fields, model)).toEqual({ model: `${provider}/${model}`, prompt, ...fields });
  }
);

it("groups Pollinations references and maps size without sending the unsupported size key", () => {
  const input_references = [ref("audio", audio), ref("image", end), ref("video", video)];
  expect(convert("pollinations", { frame_images: [frame(start)], input_references, size: "1280x720", generate_audio: false })).toEqual({
    model: "pollinations/vendor/video", prompt, image: start, reference_images: [end], reference_videos: [video],
    reference_audios: [audio], width: 1280, height: 720, generate_audio: false,
  });
});

it("maps NanoGPT media and audio controls without conflating the first frame and image guidance", () => {
  const input_references = [ref("audio", audio), ref("image", end), ref("video", video)];
  expect(convert("nanogpt-payg", { frame_images: [frame(inline)], input_references, generate_audio: false })).toEqual({
    model: "nanogpt-payg/vendor/video", prompt, imageDataUrl: inline, referenceImages: [end], referenceVideos: [video],
    audioUrl: audio, generateAudio: false,
  });
});

it("keeps DeepRelay's end frame and Vertex's native generation options", () => {
  expect(convert("deeprelay", { frame_images: [frame(start), frame(end, "last_frame")] })).toEqual({
    model: "deeprelay/vendor/video", prompt, input_reference: start, last_frame: end,
  });
  expect(convert("vertex", { frame_images: [frame(inline)], n: 2, duration: "5", seed: 0, negative_prompt: "fog" })).toEqual({
    model: "vertex/vendor/video", prompt, image: inline, n: 2, duration: 5, seed: 0, negative_prompt: "fog",
  });
});

it("translates browser aspect ratios to executor size and attaches only inline images", () => {
  expect(convert("muse-web", { aspect_ratio: "9:16", seconds: 5, input_references: [ref("image", inline)] })).toEqual({
    model: "muse-web/vendor/video", prompt, size: "9:16", duration: 5, images: [inline],
  });
  expect(convert("uc-web", { resolution: "720p", frame_images: [frame(inline)] }, "default")).toEqual({
    model: "uc-web/default", prompt, resolution: "720p", image: inline,
  });
});

const expectRejection = async (result, message) => {
  expect(result).toBeInstanceOf(Response);
  expect(result.status).toBe(400);
  expect((await result.json()).error.message).toMatch(message);
};

it("rejects a UC resolution the executor would silently replace", async () => {
  await expectRejection(convert("uc-web", { resolution: "1080p" }, "default"), /resolution/);
});

describe("unrepresentable or unsafe inputs", () => {
  it.each([
    ["vertex", { storage_uri: "gs://unowned/results" }, /storage_uri/],
    ["grok-web", { resolution: "720p" }, /resolution/],
    ["veoaifree-web", { duration: 5 }, /duration/],
    ["uc-web", { aspect_ratio: "16:9" }, /aspect_ratio/],
    ["muse-web", { frame_images: [frame(start)] }, /inline/],
    ["xai", { frame_images: [frame(end, "last_frame")] }, /references/],
    ["pollinations", { frame_images: [frame(inline)] }, /public HTTP/],
    ["pollinations", { input_references: [ref("image", `${start}|${end}`)] }, /separator/],
    ["openrouter", { duration: 5, seconds: 6 }, /must match/],
    ["openrouter", { callback_url: start }, /callback_url/],
    ["openrouter", { previous_job_id: "other-job" }, /previous_job_id/],
    ["openrouter", { provider: { order: ["upstream"] } }, /provider/],
    ["openrouter", { frame_images: [frame(start), frame(end)] }, /duplicate/],
    ["openrouter", { input_references: [{ ...ref("image", start), extra: "drop me" }] }, /Invalid video input reference/],
  ])("rejects %s inputs it cannot represent", async (provider, fields, reason) => {
    await expectRejection(convert(provider, fields), reason);
  });

  it.each([
    "file:///tmp/image.png", "gs://unowned/secret.png", "http://127.1/image.png", "http://localhost./image.png",
    "http://[::ffff:7f00:1]/image.png", "https://user:secret@example.com/image.png",
    "data:image/png,content", "data:video/mp4;base64,AA==", "data:image/svg+xml;base64,AA==",
  ])("rejects invalid or unsafe frame URL %s", async (url) => {
    await expectRejection(convert("openrouter", { frame_images: [frame(url)] }), /Invalid or duplicate video frame/);
  });
});
