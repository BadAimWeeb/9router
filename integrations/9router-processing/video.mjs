import { spawn } from "node:child_process";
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
  "-max_alloc", "67108864", "-protocol_whitelist", "file", "-format_whitelist", FORMATS,
  "-probesize", "4000000", "-analyzeduration", "2000000", "-max_streams", "32",
  "-max_pixels", String(MAX_SOURCE_PIXELS), "-threads", "1",
];
const FILE_PROPERTIES = { file_id: { type: "string", description: "Registered video file ID from list_files." } };

function checkSignal(signal) {
  if (signal.aborted) throw new Error("Video processing was cancelled.");
}

function run(command, args, signal, byteLimit, captureLog = false) {
  checkSignal(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      stdio: ["ignore", "pipe", captureLog ? "pipe" : "ignore"],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let logBytes = 0;
    let failure;
    function stop(message) {
      if (failure) return;
      failure = new Error(message);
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
    child.stderr?.on("data", chunk => {
      if (failure) return;
      logBytes += chunk.length;
      if (logBytes > 256 * 1024) stop("Video decoder diagnostics exceeded their byte limit.");
      else stderr.push(chunk);
    });
    child.on("error", error => {
      failure ??= new Error(error.code === "ENOENT"
        ? `${command} is not installed or is not on PATH.`
        : `Could not run ${command}.`);
    });
    child.once("close", code => {
      signal.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`${command} could not process the registered video. The file may be invalid or unsupported.`));
      else resolve({ data: Buffer.concat(stdout, bytes), log: Buffer.concat(stderr, logBytes).toString("utf8") });
    });
  });
}

async function probe(input, signal) {
  const { data } = await run("ffprobe", [
    "-v", "error", ...INPUT_OPTIONS,
    "-show_entries", "format=format_name,duration:stream=index,codec_type,codec_name,width,height,channels,sample_rate:stream_disposition=attached_pic",
    "-of", "json", "-i", input,
  ], signal, 128 * 1024);
  let metadata;
  try { metadata = JSON.parse(data); }
  catch { throw new Error("ffprobe returned invalid video metadata."); }
  const streams = metadata.streams ?? [];
  const video = streams.find(stream => stream.codec_type === "video" && stream.disposition?.attached_pic !== 1);
  if (!video) throw new Error("The registered file does not contain a video stream.");
  const audio = streams.find(stream => stream.codec_type === "audio");
  const format = metadata.format?.format_name;
  const duration = Number(metadata.format?.duration);
  return { format, duration: Number.isFinite(duration) && duration > 0 ? duration : null, video, audio };
}

async function withVideo(fileId, context, processVideo) {
  if (typeof fileId !== "string" || !fileId) throw new Error("file_id must be a registered file ID.");
  const signal = context.signal
    ? AbortSignal.any([context.signal, AbortSignal.timeout(OPERATION_TIMEOUT)])
    : AbortSignal.timeout(OPERATION_TIMEOUT);
  checkSignal(signal);
  const path = await context.files.get(fileId);
  checkSignal(signal);
  if (!isAbsolute(path)) throw new Error("The registered video must resolve to an absolute local path.");
  // The explicit file protocol and demuxer allowlist exclude URL inputs and playlist formats.
  const input = `file:${path}`;
  const metadata = await probe(input, signal);
  return processVideo(input, metadata, signal);
}

function segmentOptions({ start_seconds: start, end_seconds: end, frame_count: frameCount = 4, include_audio: includeAudio = false }) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > MAX_OFFSET || end - start > MAX_SECONDS) {
    throw new Error(`Choose a positive video interval of at most ${MAX_SECONDS} seconds within the first ${MAX_OFFSET} seconds.`);
  }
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
    if (!complete) throw new Error("ffmpeg returned invalid video frame data.");
  }
  if (offset !== data.length) throw new Error("ffmpeg returned invalid video frame data.");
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

async function readSegment(input, metadata, signal, { start, end, frameCount, includeAudio }) {
  const { video, audio, format, duration } = metadata;
  if (duration !== null && start >= duration) throw new Error("The video interval starts after the end of the file.");
  if (!video.width || !video.height || video.width * video.height > MAX_SOURCE_PIXELS) {
    throw new Error("The video source dimensions are unavailable or exceed the decoding limit.");
  }
  const stop = duration === null ? end : Math.min(end, duration);
  const length = stop - start;
  const decoderOptions = [
    "-nostdin", "-hide_banner", "-nostats", ...INPUT_OPTIONS,
    // MOV demuxers must not follow alternate data references into other local files.
    ...(format?.startsWith("mov,") ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-ss", start.toFixed(6), "-t", length.toFixed(6), "-i", input, "-t", length.toFixed(6),
  ];
  const step = length / frameCount;
  const filter = [
    `select='isnan(prev_selected_t)+gt(floor(t/${step}),floor(prev_selected_t/${step}))'`,
    `scale=w='min(${MAX_DIMENSION},iw)':h='min(${MAX_DIMENSION},ih)':force_original_aspect_ratio=decrease`,
    "showinfo=checksum=0",
  ].join(",");
  const { data, log } = await run("ffmpeg", [
    "-loglevel", "info", ...decoderOptions, "-filter_threads", "1", "-map", `0:${video.index}`,
    "-vf", filter, "-frames:v", String(frameCount), "-fps_mode", "passthrough", "-pix_fmt", "rgb24",
    "-c:v", "png", "-threads", "1", "-f", "image2pipe", "pipe:1",
  ], signal, frameCount * MAX_FRAME_BYTES, true);
  const frames = frameImages(data, frameCount);
  if (!frames.length) throw new Error("No video frames were found in the requested interval.");
  const timestamps = Array.from(log.matchAll(/^\[Parsed_showinfo_\d+ @ [^\]\r\n]+\] n:\s*\d+\s+pts:\s*-?\d+\s+pts_time:(\S+)/gm), match => Number(match[1]));
  if (timestamps.length < frames.length || !timestamps.slice(0, frames.length).every(Number.isFinite)) {
    throw new Error("ffmpeg did not return timestamps for the video frames.");
  }
  const result = [text(`Video interval: ${start.toFixed(3)} to ${stop.toFixed(3)} seconds.`)];
  for (const [i, frame] of frames.entries()) {
    result.push(text(`Frame at ${(start + timestamps[i]).toFixed(3)} seconds.`));
    result.push({ type: "image", mimeType: "image/png", data: frame.toString("base64") });
  }
  if (includeAudio) {
    if (!audio) return [...result, text("The registered video has no audio stream.")];
    const { data: pcm } = await run("ffmpeg", [
      "-loglevel", "error", ...decoderOptions, "-map", `0:${audio.index}`, "-ac", "1",
      "-ar", String(AUDIO_RATE), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
    ], signal, MAX_SECONDS * AUDIO_RATE * 2);
    if (!pcm.length) return [...result, text("No audio samples were found in the requested interval.")];
    result.push(text(`Audio from the ${start.toFixed(3)} to ${stop.toFixed(3)} second interval.`));
    result.push({ type: "audio", mimeType: "audio/wav", data: wav(pcm).toString("base64") });
  }
  return result;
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
