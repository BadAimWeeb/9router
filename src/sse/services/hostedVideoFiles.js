import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DATA_DIR } from "@/lib/dataDir.js";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { isKeyExpired } from "@/shared/utils/keyLimits.js";
import { errorResponse } from "open-sse/utils/error.js";
import { extractClientApiKey } from "./keyAccess.js";

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 64 * 1024;
const MAX_STORED_BYTES = 128 * 1024 * 1024;
const MAX_FILES = 32;
const MAX_OWNER_FILES = 4;
const MAX_UPLOADS = 2;
const UPLOAD_TIMEOUT_MS = 30_000;
const MIN_TTL_SECONDS = 3600;
const MAX_TTL_SECONDS = 86_400;
const STAGED_TTL_MS = 5 * 60 * 1000;
const GENERATED_TTL_MS = 60 * 60 * 1000;
const GENERATED_VIDEO = /^data:(video\/(?:mp4|webm|quicktime));base64,([A-Za-z0-9+/]+={0,2})$/;
const BASE64_CHUNK_CHARS = 64 * 1024;
const UPLOAD_BUSY = "Too many video uploads in progress.";
const STORAGE_FULL = "Hosted video storage is full. Delete an uploaded file or wait for it to expire.";
const STORAGE_UNAVAILABLE = "Hosted video storage is unavailable.";
const CLEANUP_RETRY_MS = 60_000;
const NOT_FOUND = "Hosted video file not found";
const HEADERS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
const INSTANCE_NAME = /^instance-(\d+)-(\d+)-[A-Za-z0-9]{6}$/;
const INSTANCE_START = String(Math.trunc(performance.timeOrigin));
const STORAGE_ROOT = path.resolve(DATA_DIR, "hosted-video");

// The gateway's route bundles must share the same leases and upload reservations.
const state = globalThis[Symbol.for("9router.hostedVideoFiles")] ??= {
  directory: null,
  uploads: 0,
  files: new Map(),
};

export function hostedVideoEnabled() {
  return process.env.NINEROUTER_HOSTED_VIDEO === "1";
}

export async function hostedVideoOwner(request) {
  if (!hostedVideoEnabled()) return errorResponse(404, NOT_FOUND, HEADERS);
  const key = await getApiKeyByKey(extractClientApiKey(request));
  if (!key?.isActive || isKeyExpired(key)) {
    return errorResponse(401, "An active 9Router API key is required.", HEADERS);
  }
  return key.id;
}

function pidIsLive(pid, start) {
  // Containers commonly restart the gateway with the same PID.
  if (pid === process.pid && start !== INSTANCE_START) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

async function claimDirectory() {
  await mkdir(STORAGE_ROOT, { recursive: true, mode: 0o700 });
  const root = await lstat(STORAGE_ROOT);
  if (!root.isDirectory() || (process.getuid && (root.uid !== process.getuid() || (root.mode & 0o077)))) {
    throw new Error("Hosted video storage directory is not private");
  }

  // Claim before scanning so two gateway processes cannot both begin writing.
  const directory = await mkdtemp(path.join(STORAGE_ROOT, `instance-${process.pid}-${INSTANCE_START}-`));
  try {
    for (const name of await readdir(STORAGE_ROOT)) {
      if (name === path.basename(directory)) continue;
      const other = INSTANCE_NAME.exec(name);
      if (!other) continue;
      if (pidIsLive(Number(other[1]), other[2])) throw new Error("Hosted video storage is in use");
      await rm(path.join(STORAGE_ROOT, name), { recursive: true, force: true });
    }
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

function storageDirectory() {
  return state.directory ??= claimDirectory().catch((error) => {
    state.directory = null;
    throw error;
  });
}

function clean(record) {
  if (record.writing || record.leases) return;
  return record.cleaning ??= removeFile(record);
}

async function removeFile(record) {
  try {
    await unlink(record.path);
  } catch (error) {
    if (error.code !== "ENOENT") {
      record.cleaning = null;
      record.timer = setTimeout(() => void clean(record), CLEANUP_RETRY_MS);
      record.timer.unref();
      return;
    }
  }
  state.files.delete(record.id);
}

function retire(record) {
  if (record.retired) return record.cleaning;
  record.retired = true;
  clearTimeout(record.timer);
  return clean(record);
}

function availableFile(owner, id) {
  const record = state.files.get(id);
  if (!record || record.owner !== owner || record.retired || record.writing) return null;
  if (Date.now() < record.expiresAt && performance.now() < record.deadline) return record;
  void retire(record);
  return null;
}

export async function withHostedVideoFile(owner, id, operation) {
  const file = hostedVideoEnabled() && availableFile(owner, id);
  const record = file && !file.generated && file;
  if (!record) throw new Error(NOT_FOUND);
  record.leases++;
  try {
    return await operation(record.path);
  } finally {
    record.leases--;
    if (record.retired) void clean(record);
  }
}

function metadata(record) {
  return {
    id: record.id,
    object: "file",
    bytes: record.bytes,
    created_at: Math.floor(record.createdAt / 1000),
    expires_at: Math.floor(record.expiresAt / 1000),
    filename: record.filename,
    purpose: "user_data",
  };
}

async function readUpload(request) {
  const type = request.headers.get("content-type");
  if (!request.body || !/^multipart\/form-data\s*(?:;|$)/i.test(type || "")) {
    return errorResponse(400, "Expected a multipart video upload.", HEADERS);
  }
  const length = request.headers.get("content-length");
  if (length !== null && !/^\d+$/.test(length)) {
    return errorResponse(400, "Invalid content length.", HEADERS);
  }
  if (Number(length) > MAX_REQUEST_BYTES) {
    return errorResponse(413, "Video upload exceeds the size limit.", HEADERS);
  }

  let received = 0;
  const deadline = AbortSignal.timeout(UPLOAD_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, deadline]);
  const cappedBody = request.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > MAX_REQUEST_BYTES) throw new RangeError("Multipart limit exceeded");
      controller.enqueue(chunk);
    },
  }), { signal });

  let form;
  try {
    form = await new Response(cappedBody, { headers: { "Content-Type": type } }).formData();
  } catch {
    if (received > MAX_REQUEST_BYTES) return errorResponse(413, "Video upload exceeds the size limit.", HEADERS);
    if (deadline.aborted) return errorResponse(408, "Video upload timed out.", HEADERS);
    return errorResponse(400, "Invalid multipart video upload.", HEADERS);
  }
  const fields = new Set();
  for (const name of form.keys()) {
    if (fields.has(name) || !["file", "purpose", "expires_after[anchor]", "expires_after[seconds]"].includes(name)) {
      return errorResponse(400, "Unexpected or duplicate multipart field.", HEADERS);
    }
    fields.add(name);
  }

  const file = form.get("file");
  if (form.get("purpose") !== "user_data" || !file || typeof file === "string" || file.size === 0 ||
      !/^(?:video\/[^;\s]+|application\/octet-stream)$/i.test(file.type)) {
    return errorResponse(400, "Provide exactly one video file and purpose=user_data.", HEADERS);
  }
  if (file.size > MAX_FILE_BYTES) return errorResponse(413, "Video upload exceeds the size limit.", HEADERS);

  const anchor = form.get("expires_after[anchor]");
  const seconds = form.get("expires_after[seconds]");
  let ttlSeconds = MAX_TTL_SECONDS;
  if (anchor !== null || seconds !== null) {
    ttlSeconds = typeof seconds === "string" && /^\d{1,5}$/.test(seconds) ? Number(seconds) : NaN;
    if (anchor !== "created_at" || !Number.isInteger(ttlSeconds) || ttlSeconds < MIN_TTL_SECONDS || ttlSeconds > MAX_TTL_SECONDS) {
      return errorResponse(400, "expires_after must use the created_at anchor and 3600 to 86400 seconds for hosted video.", HEADERS);
    }
  }
  return { file, ttlMs: ttlSeconds * 1000 };
}

export function hostedVideoFileOptions(methods) {
  const headers = {
    ...HEADERS,
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Authorization, *",
  };
  if (!hostedVideoEnabled()) return errorResponse(404, NOT_FOUND, headers);
  return new Response(null, { status: 204, headers });
}

function storageFull(owner, count, bytes) {
  if (state.files.size + count > MAX_FILES) return true;
  let ownerCount = count;
  for (const existing of state.files.values()) {
    bytes += existing.bytes;
    if (existing.owner === owner) ownerCount++;
  }
  return ownerCount > MAX_OWNER_FILES || bytes > MAX_STORED_BYTES;
}

function reserveFile(owner, directory, bytes, filename, ttlMs) {
  const id = `file-${randomUUID()}`;
  const createdAt = Date.now();
  const record = {
    id, owner, createdAt, expiresAt: createdAt + ttlMs, deadline: performance.now() + ttlMs,
    bytes, filename, path: path.join(directory, id),
    writing: true, retired: false, cleaning: null, leases: 0, timer: null,
  };
  state.files.set(id, record);
  return record;
}

async function writeFile(record, stream, signal) {
  await pipeline(stream, createWriteStream(record.path, { flags: "wx", mode: 0o600 }), { signal });
  record.writing = false;
  record.timer = setTimeout(() => void retire(record), Math.max(0, Math.ceil(record.deadline - performance.now())));
  record.timer.unref();
}

function decodedBytes(encoded) {
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  return Math.floor((encoded.length - padding) * 3 / 4);
}

function* decodeChunks(encoded) {
  for (let offset = 0; offset < encoded.length; offset += BASE64_CHUNK_CHARS) {
    yield Buffer.from(encoded.slice(offset, offset + BASE64_CHUNK_CHARS), "base64");
  }
}

export async function withStagedHostedVideos(owner, encodedVideos, signal, operation) {
  if (encodedVideos.length === 0) return operation([]);
  if (state.uploads >= MAX_UPLOADS) return errorResponse(429, UPLOAD_BUSY, HEADERS);

  const records = [];
  try {
    state.uploads++;
    try {
      const deadline = AbortSignal.timeout(STAGED_TTL_MS);
      const stagingSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      stagingSignal.throwIfAborted();
      const directory = await storageDirectory();
      stagingSignal.throwIfAborted();
      const sizes = encodedVideos.map(decodedBytes);
      if (storageFull(owner, sizes.length, sizes.reduce((total, size) => total + size, 0))) {
        return errorResponse(429, STORAGE_FULL, HEADERS);
      }

      // Reserve the whole batch before yielding so concurrent uploads share the same quotas.
      for (const bytes of sizes) records.push(reserveFile(owner, directory, bytes, "video", STAGED_TTL_MS));
      for (let i = 0; i < records.length; i++) {
        await writeFile(records[i], Readable.from(decodeChunks(encodedVideos[i]), { objectMode: false }), stagingSignal);
      }
      stagingSignal.throwIfAborted();
    } catch {
      return errorResponse(503, STORAGE_UNAVAILABLE, HEADERS);
    } finally {
      state.uploads--;
    }
    return await operation(records.map((record) => record.id));
  } finally {
    await Promise.all(records.map((record) => {
      record.writing = false;
      return retire(record);
    }));
  }
}

export async function storeGeneratedVideo(owner, provider, model, url, signal) {
  const match = typeof url === "string" && GENERATED_VIDEO.exec(url);
  if (!match) return errorResponse(502, "Invalid generated video content.", HEADERS);
  const [, mimeType, encoded] = match;
  const bytes = decodedBytes(encoded);
  if (!bytes || bytes > MAX_FILE_BYTES) return errorResponse(502, "Generated video exceeds the storage limit.", HEADERS);
  if (state.uploads >= MAX_UPLOADS) return errorResponse(429, UPLOAD_BUSY, HEADERS);
  let record;
  state.uploads++;
  try {
    const directory = await storageDirectory();
    if (storageFull(owner, 1, bytes)) return errorResponse(429, STORAGE_FULL, HEADERS);
    record = reserveFile(owner, directory, bytes, "video", GENERATED_TTL_MS);
    record.generated = { provider, model, mimeType };
    await writeFile(record, Readable.from(decodeChunks(encoded), { objectMode: false }), signal);
    return record.id.replace("file-", "video_9r_");
  } catch {
    if (record) {
      record.writing = false;
      await retire(record);
    }
    return errorResponse(503, STORAGE_UNAVAILABLE, HEADERS);
  } finally {
    state.uploads--;
  }
}

export function findGeneratedVideo(owner, id) {
  const record = availableFile(owner, id.replace("video_9r_", "file-"));
  if (!record?.generated) return null;
  const { mimeType, provider, model } = record.generated;
  return { provider, model, download() {
    if (availableFile(owner, record.id) !== record) return errorResponse(404, "Video content is unavailable.", HEADERS);
    record.leases++;
    const file = createReadStream(record.path);
    file.once("close", () => {
      record.leases--;
      if (record.retired) void clean(record);
    });
    return new Response(Readable.toWeb(file), { headers: { ...HEADERS, "Content-Type": mimeType,
      "Content-Length": String(record.bytes), "X-Content-Type-Options": "nosniff" } });
  } };
}

export async function uploadHostedVideoFile(request) {
  const owner = await hostedVideoOwner(request);
  if (owner instanceof Response) return owner;
  if (state.uploads >= MAX_UPLOADS) return errorResponse(429, UPLOAD_BUSY, HEADERS);
  state.uploads++;

  let record;
  try {
    const upload = await readUpload(request);
    if (upload instanceof Response) return upload;
    const { file, ttlMs } = upload;
    const directory = await storageDirectory();
    if (storageFull(owner, 1, file.size)) return errorResponse(429, STORAGE_FULL, HEADERS);

    const filename = file.name.split(/[/\\]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 255) || "video";
    record = reserveFile(owner, directory, file.size, filename, ttlMs);
    await writeFile(record, Readable.fromWeb(file.stream()), request.signal);
    return Response.json(metadata(record), { headers: HEADERS });
  } catch {
    if (record) {
      record.writing = false;
      await retire(record);
    }
    return errorResponse(503, STORAGE_UNAVAILABLE, HEADERS);
  } finally {
    state.uploads--;
  }
}

export async function getHostedVideoFile(request, id) {
  const owner = await hostedVideoOwner(request);
  if (owner instanceof Response) return owner;
  const record = availableFile(owner, id);
  return record && !record.generated ? Response.json(metadata(record), { headers: HEADERS }) : errorResponse(404, NOT_FOUND, HEADERS);
}

export async function deleteHostedVideoFile(request, id) {
  const owner = await hostedVideoOwner(request);
  if (owner instanceof Response) return owner;
  const record = availableFile(owner, id);
  if (!record || record.generated) return errorResponse(404, NOT_FOUND, HEADERS);
  await retire(record);
  return Response.json({ id, object: "file", deleted: true }, { headers: HEADERS });
}
