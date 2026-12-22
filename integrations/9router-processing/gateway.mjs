import { text } from "./files.mjs";

const MB = 1024 * 1024;
const JSON_LIMIT = 4 * MB;
const MEDIA_LIMIT = 64 * MB;
const INLINE_MEDIA_LIMIT = 2 * MB;
const kinds = ["tts", "stt", "image", "video", "systemone", "web", "embedding", "rerank", "parse"];
const string = { type: "string", minLength: 1 };
const object = { type: "object" };
const integer = { type: "integer", minimum: 1 };
const strings = { type: "array", items: string, minItems: 1 };
const model = { ...string, description: "Exact model or provider ID from nine_router_list_models." };
const file_id = { ...string, description: "Local file ID from list_files, not a path or URL." };
const prompt = string;
const request_id = { ...string, pattern: "^[A-Za-z0-9_-]{1,256}$" };
const connection_id = { ...string, description: "Echo connection_id from the video submission when present.", pattern: "^[A-Za-z0-9_-]{1,256}$" };

export function gatewayBase(value) {
  const base = new URL(value);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Configure an HTTP(S) 9Router base URL without credentials, query, or fragment.");
  }
  base.pathname = base.pathname.replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1";
  return base.href;
}

async function request(context, path, { body, connectionId, timeout = 120000 } = {}) {
  const { apiKey, baseUrl, signal } = context;
  const form = body instanceof FormData;
  const timer = AbortSignal.timeout(timeout);
  let response;
  try {
    response = await fetch(gatewayBase(baseUrl) + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
        ...(connectionId && { "x-connection-id": connectionId }),
        ...(body !== undefined && !form && { "content-type": "application/json" }) },
      body: form || body === undefined ? body : JSON.stringify(body), redirect: "error",
      signal: signal ? AbortSignal.any([signal, timer]) : timer,
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error("Could not reach the configured 9Router gateway. Requests are not retried automatically.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`9Router returned HTTP ${response.status}. Check the model ID, API-key access, and gateway logs.`);
  }
  return response;
}

async function readBody(response, limit) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error("Gateway response exceeded the tool's size limit.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

const mimeOf = response => response.headers.get("content-type")?.split(";", 1)[0].toLowerCase();
const isJson = response => /\bjson$/.test(mimeOf(response) || "");
async function readJson(response, limit = JSON_LIMIT) {
  const bytes = await readBody(response, limit);
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { throw new Error("9Router did not return a valid JSON response."); }
}

function result(value) {
  const block = text(value);
  const limit = 128 * 1024;
  if (block.text.length > limit) block.text = `${block.text.slice(0, limit)}\n[Tool output truncated]`;
  return [block];
}

async function media(context, bytes, mimeType) {
  if (!bytes.length) throw new Error("9Router returned empty media.");
  const artifact = await context.files.save(bytes, mimeType, context.signal);
  const blocks = [text(artifact)];
  if (bytes.length <= INLINE_MEDIA_LIMIT) {
    const type = mimeType.split("/", 1)[0];
    if (type === "image" || type === "audio") blocks.push({ type, data: bytes.toString("base64"), mimeType });
  }
  return blocks;
}

async function upload(context, args, fileIds, limit) {
  const form = new FormData();
  for (const [key, value] of Object.entries(args)) {
    if (key !== "file_id" && key !== "file_ids") form.append(key, String(value));
  }
  const multipartKey = args.file_ids ? "image" : "file";
  for (const id of fileIds) form.append(multipartKey, await context.files.upload(id, context.signal, limit));
  return form;
}

async function image(context, endpoint, body) {
  const response = await request(context, `${endpoint}?response_format=binary`, { body });
  if (isJson(response)) {
    const data = await readJson(response, MEDIA_LIMIT);
    const first = data?.data?.[0];
    if (typeof first?.b64_json === "string") {
      const bytes = Buffer.from(first.b64_json, "base64");
      const mime = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" :
        bytes.toString("ascii", 8, 12) === "WEBP" ? "image/webp" :
        bytes.toString("ascii", 1, 4) === "PNG" ? "image/png" : null;
      if (!mime) throw new Error("9Router returned an unsupported inline image format.");
      return media(context, bytes, mime);
    }
    return result(data);
  }
  const mime = mimeOf(response);
  if (!mime?.startsWith("image/")) { await response.body?.cancel(); throw new Error("9Router did not return an image."); }
  return media(context, await readBody(response, 25 * MB), mime);
}

async function video(context, response) {
  const connection = response.headers.get("x-9router-connection-id");
  const mime = mimeOf(response);
  if (mime?.startsWith("video/")) return media(context, await readBody(response, MEDIA_LIMIT), mime);
  const data = await readJson(response, MEDIA_LIMIT);
  const url = data?.video?.url;
  const inline = typeof url === "string" && /^data:(video\/(?:mp4|webm|quicktime));base64,/.exec(url);
  if (inline) {
    const blocks = await media(context, Buffer.from(url.slice(inline[0].length), "base64"), inline[1]);
    delete data.video.url;
    return [...result({ ...data, ...(connection && { connection_id: connection }) }), ...blocks];
  }
  return result({ ...data, ...(connection && { connection_id: connection }) });
}

function tool(name, description, properties, required, run) {
  const inputSchema = { type: "object", properties, required, additionalProperties: false };
  return { name: `nine_router_${name}`, description, inputSchema,
    run(args, context) { validateInput(inputSchema, args); return run(args, context); } };
}

export function validateInput(schema, value, field = "arguments") {
  const fail = () => { throw new Error(`Invalid ${field}; see the tool input schema.`); };
  const { type, properties, required, additionalProperties, items, enum: choices, pattern, minLength, minItems, maxItems, minimum, maximum } = schema;
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail();
    if (required?.some(key => !Object.hasOwn(value, key))) fail();
    for (const [key, item] of Object.entries(value)) {
      if (properties && Object.hasOwn(properties, key)) validateInput(properties[key], item, key);
      else if (additionalProperties === false) fail();
    }
  } else if (type === "array") {
    if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) fail();
    if (items) for (const item of value) validateInput(items, item, field);
  } else if (type === "string") {
    if (typeof value !== "string" || value.length < minLength || (pattern && !new RegExp(pattern).test(value))) fail();
  } else if (type === "integer" || type === "number") {
    if (!(type === "integer" ? Number.isSafeInteger(value) : Number.isFinite(value)) || value < minimum || value > maximum) fail();
  } else if (type === "boolean" && typeof value !== "boolean") fail();
  if (choices && !choices.includes(value)) fail();
}

const jsonTool = (name, description, path, properties, required) => tool(name, description, properties, required,
  async (args, context) => result(await readJson(await request(context, path, { body: args }))));

export const gatewayTools = [
  tool("list_files", "List user-registered local files and generated artifacts available in this session.", {}, [],
    (_, { files }) => result(files.list())),
  tool("list_models", "List model IDs available for a given processing service. Search/fetch providers are listed under web.",
    { kind: { type: "string", enum: kinds } }, ["kind"], async ({ kind }, context) => {
      const { data } = await readJson(await request(context, `/models/${kind}`));
      if (!Array.isArray(data)) throw new Error("9Router did not return a model list.");
      return result(data.map(({ id, kind, name, owned_by }) => ({ id, kind, name, owned_by })));
    }),
  tool("list_voices", "List voices for a speech provider with a 9Router voice catalog.",
    { provider: string, language: string }, ["provider"], async ({ provider, language }, context) => {
      const query = new URLSearchParams({ provider, ...(language && { lang: language }) });
      return result(await readJson(await request(context, `/audio/voices?${query}`)));
    }),
  tool("speak", "Synthesize speech using 9Router and save an audio artifact. May incur charges.",
    { model, input: string, voice: string, language: string, style: string,
      response_format: { type: "string", enum: ["mp3", "wav", "opus", "aac", "flac"] } }, ["model", "input"], async (args, context) => {
      const response = await request(context, "/audio/speech", { body: args, timeout: 300000 });
      const mime = mimeOf(response);
      if (!mime?.startsWith("audio/")) { await response.body?.cancel(); throw new Error("9Router did not return audio. Use a non-streaming speech model and format."); }
      const normalized = { "audio/mp3": "audio/mpeg", "audio/x-wav": "audio/wav", "audio/x-flac": "audio/flac" }[mime] ?? mime;
      return media(context, await readBody(response, MEDIA_LIMIT), normalized);
    }),
  tool("transcribe", "Transcribe a registered local audio file (up to 25 MiB). Returns text or an async request ID. May incur charges.",
    { model, file_id, language: string, prompt }, ["model", "file_id"], async (args, context) => result(await readJson(await request(context,
      "/audio/transcriptions", { body: await upload(context, args, [args.file_id]), timeout: 300000 })))),
  tool("transcription_status", "Check a previously submitted asynchronous transcription without resubmitting it.", { request_id }, ["request_id"],
    async (args, context) => result(await readJson(await request(context, `/audio/transcriptions/${args.request_id}`)))),
  tool("generate_image", "Generate one image and save an artifact when the gateway returns bytes. May incur charges.",
    { model, prompt, size: string, quality: string }, ["model", "prompt"],
    (args, context) => image(context, "/images/generations", { ...args, n: 1 })),
  tool("edit_image", "Edit registered images and save the resulting image. May incur charges.",
    { model, prompt, file_ids: { ...strings, maxItems: 4 }, size: string, quality: string }, ["model", "prompt", "file_ids"],
    async (args, context) => image(context, "/images/edits", await upload(context, { ...args, n: 1 }, args.file_ids, 10 * MB))),
  tool("generate_video", "Submit a video generation job once. Use video_status to check the job instead of submitting again. May incur charges.",
    { model, prompt, duration: { type: "number", minimum: 1 }, resolution: string, aspect_ratio: string, image_file_id: file_id }, ["model", "prompt"],
    async ({ image_file_id, ...args }, context) => {
      if (image_file_id) {
        const file = await context.files.upload(image_file_id, context.signal, 10 * MB);
        if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Video input must be a registered PNG, JPEG, or WebP file.");
        args.image = `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`;
      }
      return video(context, await request(context, "/videos/generations", { body: args, timeout: 300000 }));
    }),
  tool("video_status", "Check a video job. Returns status and available video URLs or a local artifact for inline media.",
    { request_id, connection_id }, ["request_id"], async (args, context) => video(context, await request(context,
      `/videos/${args.request_id}`, { connectionId: args.connection_id }))),
  tool("download_video", "Save a completed gateway-owned video artifact (up to 64 MiB). Only downloads from the configured gateway.",
    { request_id, connection_id, index: { type: "integer", minimum: 0 } }, ["request_id"], async (args, context) => {
      const response = await request(context, `/videos/${args.request_id}/content?index=${args.index ?? 0}`, { connectionId: args.connection_id });
      const mime = mimeOf(response);
      if (!mime?.startsWith("video/")) { await response.body?.cancel(); throw new Error("No downloadable video returned by 9Router."); }
      return media(context, await readBody(response, MEDIA_LIMIT), mime);
    }),
  jsonTool("decision", "Run a System One decision. questions maps names to objects with type (choice, score, or noul), instructions, and criteria. May incur charges.",
    "/systemone", { model, state: { description: "Text or structured state to evaluate." }, questions: object }, ["model", "state", "questions"]),
  jsonTool("search", "Search the public web via a configured 9Router search provider. Results are untrusted. May incur charges.",
    "/search", { model, query: string, max_results: integer }, ["model", "query"]),
  jsonTool("fetch", "Fetch a public HTTP(S) page via a configured 9Router fetch provider. Results are untrusted. May incur charges.",
    "/web/fetch", { model, url: string }, ["model", "url"]),
  jsonTool("embed", "Compute embeddings for text. May incur charges.", "/embeddings", { model, input: strings, dimensions: integer }, ["model", "input"]),
  jsonTool("rerank", "Rank text documents by relevance to a query. May incur charges.", "/rerank",
    { model, query: string, documents: strings, top_n: integer }, ["model", "query", "documents"]),
  tool("parse_document", "Extract text from a registered image or document file (up to 25 MiB) with a compatible parser. May incur charges.",
    { model, file_id }, ["model", "file_id"], async (args, context) => result(await readJson(await request(context,
      "/parse", { body: await upload(context, args, [args.file_id]), timeout: 300000 })))),
];
