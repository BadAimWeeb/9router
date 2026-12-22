import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFiles } from "../../integrations/9router-processing/files.mjs";
import { videoTools } from "../../integrations/9router-processing/video.mjs";

const metadata = videoTools.find(tool => tool.name === "video_metadata");
const segment = videoTools.find(tool => tool.name === "video_read_segment");
const interval = { file_id: "clip", start_seconds: 0.25, end_seconds: 1.25, frame_count: 3 };
const probeMissing = spawnSync("ffprobe", ["-version"], { timeout: 2000 }).error?.code === "ENOENT";
const encoderMissing = spawnSync("ffmpeg", ["-version"], { timeout: 2000 }).error?.code === "ENOENT";

let directory;
let context;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "9router-video-"));
  const clip = join(directory, "-local; clip.mkv");
  const playlist = join(directory, "playlist.mp4");
  const manifest = join(directory, "files.json");
  if (!probeMissing && !encoderMissing) {
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=10:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=2", "-c:v", "mpeg4",
      "-threads", "1", "-c:a", "pcm_s16le", clip,
    ], { timeout: 5000, windowsHide: true });
  } else {
    await writeFile(clip, "not a video");
  }
  await writeFile(playlist, `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${clip}\n#EXTINF:2,\nhttp://127.0.0.1:9/segment.ts\n#EXT-X-ENDLIST\n`);
  await writeFile(manifest, JSON.stringify({ clip: basename(clip), playlist: basename(playlist) }));
  context = { files: await createFiles({ manifest }) };
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("local video tool restrictions", () => {
  it("rejects unregistered paths and file URLs", async () => {
    await expect(metadata.run({ file_id: join(directory, "-local; clip.mkv") }, context)).rejects.toThrow(/registered files/i);
    await expect(metadata.run({ file_id: "https://127.0.0.1:9/clip.mp4" }, context)).rejects.toThrow(/registered files/i);
  });

  it.each([
    [{ start_seconds: -1 }, /interval/],
    [{ end_seconds: 16 }, /interval/],
    [{ end_seconds: 0.25 }, /interval/],
    [{ end_seconds: Infinity }, /interval/],
    [{ frame_count: 7 }, /frame_count/],
    [{ include_audio: "true" }, /include_audio/],
  ])("rejects out-of-bounds segment options %j", async (overrides, message) => {
    await expect(segment.run({ ...interval, ...overrides }, context)).rejects.toThrow(message);
  });

  it("returns a safe error when the caller cancels", async () => {
    const controller = new AbortController();
    controller.abort(new Error("private caller diagnostics"));
    await expect(segment.run(interval, { ...context, signal: controller.signal })).rejects.toThrow(/^Video processing was cancelled\.$/);
  });

  it.skipIf(probeMissing)("rejects disguised playlists without revealing paths or upstream URLs", async () => {
    await expect(metadata.run({ file_id: "playlist" }, context)).rejects.toThrow(
      /^ffprobe could not process the registered video\. The file may be invalid or unsupported\.$/,
    );
  });

  it.runIf(probeMissing)("safely reports that FFprobe is unavailable", async () => {
    await expect(metadata.run({ file_id: "clip" }, context)).rejects.toThrow(/^ffprobe is not installed or is not on PATH\.$/);
  });
});

describe.skipIf(probeMissing || encoderMissing)("generated local video", () => {
  it("probes the registered relative manifest path", async () => {
    const [info] = await metadata.run({ file_id: "clip" }, context);
    expect(info.type).toBe("text");
    expect(JSON.parse(info.text)).toEqual({
      format: "matroska,webm",
      duration_seconds: 2,
      video: { codec: "mpeg4", width: 640, height: 360 },
      audio: { codec: "pcm_s16le", channels: 1, sample_rate: 16000 },
    });
  });

  it("returns timestamped and scaled images plus a bounded playable WAV", async () => {
    const result = await segment.run({ ...interval, include_audio: true }, context);
    const images = result.filter(block => block.type === "image");
    expect(images).toHaveLength(3);
    let lastTimestamp = interval.start_seconds - 0.001;
    for (const image of images) {
      expect(image.mimeType).toBe("image/png");
      const png = Buffer.from(image.data, "base64");
      expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 288]);
      const timestamp = result[result.indexOf(image) - 1].text.match(/^Frame at (\d+\.\d+) seconds\.$/);
      expect(timestamp).not.toBeNull();
      const seconds = Number(timestamp[1]);
      expect(seconds).toBeGreaterThan(lastTimestamp);
      expect(seconds).toBeLessThan(interval.end_seconds);
      lastTimestamp = seconds;
    }
    const audio = result.find(block => block.type === "audio");
    expect(audio.mimeType).toBe("audio/wav");
    expect(result[result.indexOf(audio) - 1].text).toContain("0.250 to 1.250");
    const wav = Buffer.from(audio.data, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    expect(wav.length - 44).toBeGreaterThanOrEqual(30000);
    expect(wav.length - 44).toBeLessThanOrEqual(32000);
  });

  it("rejects a segment starting beyond the end of the video", async () => {
    await expect(segment.run({ ...interval, start_seconds: 2, end_seconds: 3 }, context)).rejects.toThrow(/end of the file/);
  });
});
