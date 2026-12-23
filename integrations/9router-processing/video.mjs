import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { text } from "./files.mjs";

const MAX_SECONDS = 15;
const MAX_OFFSET = 86400;
const MAX_FRAMES = 6;
const MAX_DIMENSION = 512;
const MAX_SOURCE_PIXELS = 16 * 1024 * 1024;
const MAX_FRAME_BYTES = 900 * 1024;
const OPERATION_TIMEOUT = 15_000;
const AUDIO_RATE = 16_000;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const FORMATS = "mov,matroska,webm,avi,mpeg,mpegts,flv,ogg";
const INPUT_OPTIONS = [
  "-max_alloc", "67108864", "-format_whitelist", FORMATS,
  "-probesize", "4000000", "-analyzeduration", "2000000", "-max_streams", "32",
  "-max_pixels", String(MAX_SOURCE_PIXELS), "-threads", "1",
];
const FILE_PROPERTIES = { file_id: { type: "string", description: "Registered video file ID from list_files." } };
const DECODER_ENV = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
const decoderInputs = new Map();

class VideoDecodeError extends Error {}

function decoderInput(command) {
  if (!decoderInputs.has(command)) {
    const { stdout, status, error } = spawnSync(command, ["-protocols"], {
      env: DECODER_ENV, encoding: "utf8", timeout: 1500, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true,
    });
    const protocols = status === 0 ? stdout.split(/\r?\nOutput:/, 1)[0].trim().split(/\s+/) : [];
    // Prefer a seekable descriptor, with a disk-backed seek wrapper on older FFmpeg releases.
    decoderInputs.set(command, protocols.includes("fd")
      ? { options: ["-protocol_whitelist", "fd"], url: "fd:" }
      : protocols.includes("cache") && protocols.includes("pipe")
        ? { options: ["-protocol_whitelist", "cache,pipe", "-read_ahead_limit", "-1"], url: "cache:pipe:0" }
        : { error: error?.code === "ENOENT" ? `${command} is not installed or is not on PATH.` : `${command} does not provide a supported video input protocol.` });
  }
  return decoderInputs.get(command);
}

export function hostedVideoDecoderAvailable() {
  return !decoderInput("ffprobe").error && !decoderInput("ffmpeg").error;
}

function checkSignal(signal) {
  if (signal.aborted) throw new VideoDecodeError("Video processing was cancelled.");
}

function operationSignal(signal) {
  const deadline = AbortSignal.timeout(OPERATION_TIMEOUT);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function run(command, path, buildArgs, signal, byteLimit, captureTimeline = false) {
  checkSignal(signal);
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new VideoDecodeError("The registered video must resolve to an absolute local path.");
  }
  const { options, url, error } = decoderInput(command);
  if (error) throw new VideoDecodeError(error);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    .catch(() => { throw new VideoDecodeError("Cannot open the registered video."); });
  try {
    const stat = await file.stat().catch(() => { throw new VideoDecodeError("Cannot inspect the registered video."); });
    if (!stat.isFile()) throw new VideoDecodeError("The registered video must be a regular file.");
    checkSignal(signal);
    // Only inherit the opened video. Neither the file protocol nor network protocols are allowed.
    return await new Promise((resolve, reject) => {
      const input = [...INPUT_OPTIONS, ...options, "-i", url];
      const child = spawn(command, buildArgs(input), {
        env: DECODER_ENV, stdio: [file.fd, "pipe", "ignore", ...(captureTimeline ? ["pipe"] : [])], windowsHide: true,
      });
      const stdout = [];
      const timeline = [];
      let bytes = 0;
      let timelineBytes = 0;
      let failure;
      function stop(message) {
        if (failure) return;
        failure = new VideoDecodeError(message);
        child.kill("SIGKILL");
      }
      const abort = () => stop("Video processing was cancelled or timed out.");
      signal.addEventListener("abort", abort, { once: true });
      child.stdout.on("data", chunk => {
        if (failure) return;
        bytes += chunk.length;
        if (bytes > byteLimit) stop("Video output exceeded its byte limit.");
        else stdout.push(chunk);
      });
      child.stdio[3]?.on("data", chunk => {
        if (failure) return;
        timelineBytes += chunk.length;
        if (timelineBytes > 4096) stop("Video timestamps exceeded their byte limit.");
        else timeline.push(chunk);
      });
      child.on("error", error => {
        failure ??= new VideoDecodeError(error.code === "ENOENT"
          ? `${command} is not installed or is not on PATH.`
          : `Could not run ${command}.`);
      });
      child.once("close", code => {
        signal.removeEventListener("abort", abort);
        if (failure) reject(failure);
        else if (code !== 0) reject(new VideoDecodeError(`${command} could not process the registered video. The file may be invalid or unsupported.`));
        else resolve({ data: Buffer.concat(stdout, bytes), timeline: captureTimeline && Buffer.concat(timeline, timelineBytes).toString("ascii") });
      });
    });
  } finally {
    await file.close();
  }
}

async function probe(path, signal) {
  const { data } = await run("ffprobe", path, input => [
    "-v", "error", ...input,
    "-show_entries", "format=format_name,duration:stream=index,codec_type,codec_name,width,height,channels,sample_rate,avg_frame_rate,r_frame_rate:stream_disposition=attached_pic:stream_side_data=rotation",
    "-of", "json",
  ], signal, 128 * 1024);
  let metadata;
  try { metadata = JSON.parse(data); }
  catch { throw new VideoDecodeError("ffprobe returned invalid video metadata."); }
  const streams = metadata.streams ?? [];
  const video = streams.find(stream => stream.codec_type === "video" && stream.disposition?.attached_pic !== 1);
  if (!video) throw new VideoDecodeError("The registered file does not contain a video stream.");
  const audio = streams.find(stream => stream.codec_type === "audio");
  const format = metadata.format?.format_name;
  const duration = Number(metadata.format?.duration);
  return { format, duration: Number.isFinite(duration) && duration > 0 ? duration : null, video, audio };
}

async function withVideo(fileId, context, processVideo) {
  if (typeof fileId !== "string" || !fileId) throw new Error("file_id must be a registered file ID.");
  const signal = operationSignal(context.signal);
  checkSignal(signal);
  const path = await context.files.get(fileId);
  checkSignal(signal);
  const metadata = await probe(path, signal);
  return processVideo(path, metadata, signal);
}

function validateInterval(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 0.000001 || end > MAX_OFFSET || end - start > MAX_SECONDS) {
    throw new VideoDecodeError(`Choose a positive video interval of at most ${MAX_SECONDS} seconds within the first ${MAX_OFFSET} seconds.`);
  }
}

function segmentOptions({ start_seconds: start, end_seconds: end, frame_count: frameCount = 4, include_audio: includeAudio = false }) {
  validateInterval(start, end);
  if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > MAX_FRAMES) {
    throw new Error(`frame_count must be an integer from 1 to ${MAX_FRAMES}.`);
  }
  if (typeof includeAudio !== "boolean") throw new Error("include_audio must be a boolean.");
  return { start, end, frameCount, includeAudio };
}

function frameImages(data, limit) {
  const frames = [];
  let offset = 0;
  while (offset < data.length && frames.length < limit) {
    const start = offset;
    let complete = false;
    if (!data.subarray(offset, offset + 8).equals(PNG_SIGNATURE)) break;
    offset += 8;
    // PNG chunks are length-prefixed; IEND cannot be confused with bytes in compressed pixels.
    while (offset + 12 <= data.length) {
      const length = data.readUInt32BE(offset);
      const next = offset + length + 12;
      if (next > data.length || next - start > MAX_FRAME_BYTES) break;
      const end = length === 0 && data.toString("ascii", offset + 4, offset + 8) === "IEND";
      offset = next;
      if (end) {
        frames.push(data.subarray(start, offset));
        complete = true;
        break;
      }
    }
    if (!complete) throw new VideoDecodeError("ffmpeg returned invalid video frame data.");
  }
  if (offset !== data.length) throw new VideoDecodeError("ffmpeg returned invalid video frame data.");
  return frames;
}

function wav(data) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(AUDIO_RATE, 24);
  header.writeUInt32LE(AUDIO_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function displayDimensions(video) {
  const { width, height } = video;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || width * height > MAX_SOURCE_PIXELS) {
    throw new VideoDecodeError("The video source dimensions are unavailable or exceed the decoding limit.");
  }
  const rotation = video.side_data_list?.find(side => Number.isFinite(side.rotation))?.rotation ?? 0;
  const quarterTurn = Math.abs(Math.abs(rotation % 180) - 90) < 1;
  return quarterTurn ? { width: height, height: width } : { width, height };
}

function videoTimebase(value) {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const rate = match ? Number(match[1]) / Number(match[2]) : 0;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function clipInterval({ duration }, start, end) {
  if (duration !== null && start >= duration) throw new VideoDecodeError("The video interval starts after the end of the file.");
  const stop = duration === null ? end : Math.min(end, duration);
  return { start, stop, length: stop - start };
}

function decodeOptions(input, metadata, { start, length }) {
  return ["-nostdin", "-hide_banner", "-nostats", "-loglevel", "error", "-filter_threads", "1",
    // Never follow alternate MOV data references, even through the descriptor protocols.
    ...(metadata.format?.startsWith("mov,") ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-ss", start.toFixed(6), "-t", length.toFixed(6), ...input, "-t", length.toFixed(6)];
}

async function decodeFrames(path, metadata, signal, interval, { count, fps, crop, size }) {
  const filter = [
    `select='gte(t,0)*lt(t,${interval.length})*(isnan(prev_selected_t)+gt(floor(t*${fps}),floor(prev_selected_t*${fps})))'`,
    ...(crop ? [`crop=w='if(gte(iw,${crop.x + crop.width}),${crop.width},0)':h='if(gte(ih,${crop.y + crop.height}),${crop.height},0)':x=${crop.x}:y=${crop.y}:exact=1`] : []),
    size ? `scale=${size.width}:${size.height}` :
      `scale=w='min(${MAX_DIMENSION},iw)':h='min(${MAX_DIMENSION},ih)':force_original_aspect_ratio=decrease`,
  ].join(",");
  const { data, timeline } = await run("ffmpeg", path, input => [
    ...decodeOptions(input, metadata, interval), "-map", `0:${metadata.video.index}`,
    "-vf", filter, "-frames:v", String(count), "-fps_mode", "passthrough", "-enc_time_base", "1:1000000",
    "-pix_fmt", "rgb24", "-c:v", "png", "-threads", "1", "-f", "tee",
    "[f=image2pipe]pipe:1|[f=framecrc]pipe:3",
  ], signal, count * MAX_FRAME_BYTES, true);
  const frames = frameImages(data, count);
  if (!frames.length) throw new VideoDecodeError("No video frames were found in the requested interval.");
  // Timestamp packets come from the muxer, not from logs that can include arbitrary file metadata.
  const timebase = videoTimebase(/^#tb 0: (\d+\/\d+)$/m.exec(timeline)?.[1]);
  const pts = Array.from(timeline.matchAll(/^0,\s*-?\d+,\s*(-?\d+),/gm), match => Number(match[1]));
  if (timebase === null || pts.length !== frames.length) throw new VideoDecodeError("ffmpeg did not return timestamps for the video frames.");
  let previous = -1;
  return frames.map((frame, i) => {
    const timestamp = interval.start + pts[i] * timebase;
    if (!Number.isFinite(timestamp) || timestamp < interval.start || timestamp >= interval.stop || timestamp <= previous) {
      throw new VideoDecodeError("ffmpeg returned invalid timestamps for the video frames.");
    }
    previous = timestamp;
    return { timestamp, frame };
  });
}

async function decodeAudio(path, metadata, signal, interval) {
  const { data } = await run("ffmpeg", path, input => [
    ...decodeOptions(input, metadata, interval), "-map", `0:${metadata.audio.index}`, "-ac", "1",
    "-af", `aresample=${AUDIO_RATE}:async=1:first_pts=0`, "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
  ], signal, MAX_SECONDS * AUDIO_RATE * 2);
  return data.length ? wav(data) : null;
}

async function readSegment(path, metadata, signal, { start, end, frameCount, includeAudio }) {
  const interval = clipInterval(metadata, start, end);
  displayDimensions(metadata.video);
  const frames = await decodeFrames(path, metadata, signal, interval, { fps: frameCount / interval.length, count: frameCount });
  const label = `${start.toFixed(3)} to ${interval.stop.toFixed(3)}`;
  const result = [text(`Video interval: ${label} seconds.`)];
  for (const { timestamp, frame } of frames) {
    result.push(text(`Frame at ${timestamp.toFixed(3)} seconds.`));
    result.push({ type: "image", mimeType: "image/png", data: frame.toString("base64") });
  }
  if (includeAudio) {
    if (!metadata.audio) return [...result, text("The registered video has no audio stream.")];
    const audio = await decodeAudio(path, metadata, signal, interval);
    if (!audio) return [...result, text("No audio samples were found in the requested interval.")];
    result.push(text(`Audio from the ${label} second interval.`));
    result.push({ type: "audio", mimeType: "audio/wav", data: audio.toString("base64") });
  }
  return result;
}

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const nonnegativeInt = value => Number.isSafeInteger(value) && value >= 0;

function validateFrameOptions(options = {}) {
  if (!isObject(options)) throw new VideoDecodeError("Frame options must be an object.");
  const { fps, crop, size } = options;
  if (fps !== undefined && (!Number.isFinite(fps) || fps <= 0)) {
    throw new VideoDecodeError("Frame FPS must be a positive finite number.");
  }
  if (crop !== undefined && (!isObject(crop) || !nonnegativeInt(crop.x) || !nonnegativeInt(crop.y) ||
      !positiveInt(crop.width) || !positiveInt(crop.height))) {
    throw new VideoDecodeError("Frame crop must have nonnegative integer offsets and positive integer dimensions.");
  }
  if (size !== undefined && (!isObject(size) || !positiveInt(size.width) || !positiveInt(size.height) ||
      size.width > MAX_DIMENSION || size.height > MAX_DIMENSION)) {
    throw new VideoDecodeError(`Frame output width and height must be integers from 1 to ${MAX_DIMENSION}.`);
  }
  return { fps, crop, size };
}

export async function decodeHostedVideoCall(path, call, signal) {
  signal = operationSignal(signal);
  try {
    checkSignal(signal);
    if (call?.type === "video_metadata_call") {
      const { duration, video, audio } = await probe(path, signal);
      if (duration === null) throw new VideoDecodeError("The video duration is unavailable.");
      return { duration_seconds: duration, ...displayDimensions(video),
        source_fps: videoTimebase(video.avg_frame_rate) ?? videoTimebase(video.r_frame_rate), has_audio: Boolean(audio) };
    }
    if (call?.type !== "video_read_call") throw new VideoDecodeError("Unsupported hosted video call.");
    const { start_seconds: start, end_seconds: end, modalities } = call;
    validateInterval(start, end);
    if (!Array.isArray(modalities) || !modalities.length || modalities.some(value => value !== "frames" && value !== "audio")) {
      throw new VideoDecodeError("Choose frames, audio, or both as the video modalities.");
    }
    const frames = modalities.includes("frames") ? validateFrameOptions(call.frames) : null;
    const includeAudio = modalities.includes("audio");
    const metadata = await probe(path, signal);
    const interval = clipInterval(metadata, start, end);
    if (!frames && includeAudio && !metadata.audio) throw new VideoDecodeError("The registered video has no audio stream.");
    const output = {};
    if (frames) {
      const { width, height } = displayDimensions(metadata.video);
      const { crop, size } = frames;
      if (crop && (crop.x > width - crop.width || crop.y > height - crop.height)) {
        throw new VideoDecodeError("Frame crop extends outside the video dimensions.");
      }
      const defaultCount = Math.min(MAX_FRAMES, Math.ceil(interval.length));
      const fps = frames.fps ?? Math.min(1, defaultCount / interval.length);
      const count = frames.fps === undefined ? defaultCount : Math.max(1, Math.ceil(interval.length * fps));
      if (count > MAX_FRAMES) throw new VideoDecodeError(`Choose a lower FPS or a shorter interval: at most ${MAX_FRAMES} frames can be returned.`);
      const decoded = await decodeFrames(path, metadata, signal, interval, { count, fps, crop, size });
      output.frames = decoded.map(({ timestamp, frame }) => ({ timestamp_seconds: timestamp, image_url: `data:image/png;base64,${frame.toString("base64")}` }));
    }
    if (includeAudio && metadata.audio) {
      const audio = await decodeAudio(path, metadata, signal, interval);
      if (audio) output.audio = { start_seconds: start, audio_url: `data:audio/wav;base64,${audio.toString("base64")}` };
      else if (!output.frames) throw new VideoDecodeError("No audio samples were found in the requested interval.");
    }
    return output;
  } catch (error) {
    if (error instanceof VideoDecodeError) return error.message;
    throw error;
  }
}

export const videoTools = [
  {
    name: "video_metadata",
    description: "Read the duration, format, dimensions, and codecs of a registered local video with FFprobe.",
    inputSchema: { type: "object", properties: FILE_PROPERTIES, required: ["file_id"], additionalProperties: false },
    async run({ file_id }, context) {
      return withVideo(file_id, context, (_input, { format, duration, video, audio }) => [text({
        format,
        duration_seconds: duration,
        video: { codec: video.codec_name, width: video.width, height: video.height },
        audio: audio ? { codec: audio.codec_name, channels: audio.channels, sample_rate: Number(audio.sample_rate) || null } : null,
      })]);
    },
  },
  {
    name: "video_read_segment",
    description: `Sample up to ${MAX_FRAMES} timestamped frames and optionally include mono WAV audio from a registered local video interval of up to ${MAX_SECONDS} seconds.`,
    inputSchema: {
      type: "object",
      properties: {
        ...FILE_PROPERTIES,
        start_seconds: { type: "number", minimum: 0, maximum: MAX_OFFSET },
        end_seconds: { type: "number", exclusiveMinimum: 0, maximum: MAX_OFFSET },
        frame_count: { type: "integer", minimum: 1, maximum: MAX_FRAMES, default: 4 },
        include_audio: { type: "boolean", default: false },
      },
      required: ["file_id", "start_seconds", "end_seconds"],
      additionalProperties: false,
    },
    async run(args, context) {
      const options = segmentOptions(args);
      return withVideo(args.file_id, context, (input, metadata, signal) => readSegment(input, metadata, signal, options));
    },
  },
];
