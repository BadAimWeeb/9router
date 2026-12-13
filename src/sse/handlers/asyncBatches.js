import { assertPublicUrl } from "@/shared/utils/ssrfGuard.js";
import { getComboByName, getProviderConnections } from "@/lib/db/index.js";
import { resolveOpenRouterBatchCatalog } from "open-sse/services/openrouterCatalog.js";
import { openAiBatchModels } from "../services/openAiBatchModels.js";
import { resolveModelAlias } from "../services/model.js";
import {
  asyncError,
  asyncJson,
  asyncResourceConnection,
  authenticateAsync,
  authorizeAsyncSubmission,
  deleteAsyncResource,
  listAsyncResources,
  loadAsyncResource,
  requestAsyncUpstream,
  saveAsyncResource,
  selectAsyncConnection,
} from "../services/asyncProvider.js";

const OPENAI = "openai";
const OPENROUTER = "openrouter";
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
const MAX_ROW_BYTES = 32 * 1024 * 1024;
const MAX_ROWS = 50_000;
const OPENAI_ENDPOINTS = new Set([
  "/v1/responses", "/v1/chat/completions", "/v1/embeddings", "/v1/completions",
  "/v1/moderations", "/v1/images/generations", "/v1/images/edits",
]);
const OPENROUTER_ENDPOINTS = new Set([
  "/v1/responses", "/v1/chat/completions", "/v1/embeddings", "/v1/messages",
  "/v1/images/generations", "/v1/audio/transcriptions",
]);
const BATCH_STATUSES = new Set(["validating", "in_progress", "finalizing", "completed", "failed", "expired", "cancelling", "cancelled"]);
const MODEL_SLUG = /^[a-z0-9][a-z0-9_.-]{0,199}$/i;
const ROUTER_SLUG = /^[a-z0-9][a-z0-9_.-]{0,99}\/[a-z0-9][a-z0-9_.-]{0,199}$/i;
const RESERVED_MODEL_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype));
const OPENROUTER_ROUTING_MODELS = new Set(["openrouter/auto", "openrouter/free"]);
const RESOURCE_ID = /^[a-z0-9_-]{1,256}$/i;
const OPENAI_ROW_KEYS = new Set(["custom_id", "method", "url", "body"]);
const ACCOUNT_REFERENCES = new Set([
  "file_id", "file_ids", "vector_store_id", "vector_store_ids", "previous_response_id", "conversation",
  "conversation_id", "container_id", "skill_id", "connector_id", "item_id", "response_id",
]);
const MEDIA_URLS = new Set(["image_url", "file_url", "audio_url", "video_url", "mask_url"]);
const EXTERNAL_TYPES = new Set(["mcp", "item_reference", "file_search", "skill_reference", "code_interpreter", "computer_use_preview"]);
const SCHEMA_KEYS = new Set(["metadata", "parameters", "schema", "input_schema", "json_schema"]);

const TEXT_BATCH_ENDPOINTS = ["/v1/responses", "/v1/chat/completions"];
const ROUTER_BATCH_ENDPOINTS_BY_OUTPUT = new Map([
  ["text", [...TEXT_BATCH_ENDPOINTS, "/v1/messages"]],
  ["embeddings", ["/v1/embeddings"]],
  ["image", ["/v1/images/generations"]],
  ["transcription", ["/v1/audio/transcriptions"]],
]);

async function loadBatchModels(request, auth, provider) {
  let models;
  if (provider === OPENAI) {
    const connection = await selectAsyncConnection(auth, provider);
    if (connection instanceof Response) return null;
    const response = await requestAsyncUpstream(request, connection, "/models");
    if (!response.ok) return null;
    const catalog = await response.json();
    if (!Array.isArray(catalog?.data)) return null;
    const visible = new Set(catalog.data.map((model) => model?.id));
    models = openAiBatchModels.filter(({ id }) => visible.has(id)).map(({ id, name, endpoints = TEXT_BATCH_ENDPOINTS }) => ({ id, name, endpoints }));
  } else {
    const connections = await getProviderConnections({ provider, isActive: true });
    if (!connections.some(({ authType, apiKey }) => authType === "apikey" && apiKey)) return null;
    models = [];
    for (const model of await resolveOpenRouterBatchCatalog()) {
      const id = model.id.slice(0, -":batch".length);
      if (!ROUTER_SLUG.test(id) || !Array.isArray(model.endpoints) || !model.endpoints.includes("/api/v1/batches")) continue;
      const outputs = model.architecture?.output_modalities;
      if (!Array.isArray(outputs)) continue;
      const endpoints = [...new Set(outputs.flatMap((output) => ROUTER_BATCH_ENDPOINTS_BY_OUTPUT.get(output) ?? []))];
      if (endpoints.length) models.push({ id, name: typeof model.name === "string" ? model.name : id, endpoints });
    }
  }
  const allowed = [];
  for (const model of models) {
    if (!(await authorizeAsyncSubmission(auth, provider, model.id))) allowed.push({ ...model, provider });
  }
  return allowed;
}

export async function handleBatchModels(request) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const denied = await authorizeAsyncSubmission(auth, OPENAI);
  if (denied) return denied;
  const providers = [OPENAI, OPENROUTER];
  const catalogs = await Promise.allSettled(providers.map((provider) => loadBatchModels(request, auth, provider)));
  const data = [];
  const unavailable = [];
  for (const [index, catalog] of catalogs.entries()) {
    if (catalog.status === "fulfilled" && catalog.value) data.push(...catalog.value);
    else unavailable.push(providers[index]);
  }
  return asyncJson({ object: "list", data, unavailable });
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validId = (id) => typeof id === "string" && RESOURCE_ID.test(id);
const query = (request) => new URL(request.url).searchParams;
const badRequest = (message) => asyncError(400, message);
const tooLarge = () => asyncError(413, "Batch payload or request row exceeds the gateway size limit.");
const invalidUpstream = () => asyncError(502, "The upstream provider returned an invalid resource.");

// Enforce the actual bytes before the multipart or JSON consumer buffers them.
async function parseBounded(request, format, limit) {
  if (Number(request.headers.get("content-length")) > limit) return tooLarge();
  let bytes = 0;
  let exceeded = false;
  const body = request.body?.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > limit) {
        exceeded = true;
        controller.error(new RangeError("Batch payload too large"));
      } else {
        controller.enqueue(chunk);
      }
    },
  }));
  try {
    const contentType = request.headers.get("content-type");
    const response = new Response(body, { headers: contentType ? { "Content-Type": contentType } : undefined });
    return { value: format === "json" ? await response.json() : await response.formData() };
  } catch {
    return exceeded ? tooLarge() : badRequest(`Invalid ${format === "json" ? "JSON" : "multipart"} batch request.`);
  }
}

function readExpiration(anchor, seconds) {
  const value = typeof seconds === "string" && /^\d+$/.test(seconds) ? Number(seconds) : seconds;
  return anchor === "created_at" && Number.isInteger(value) && value >= 3600 && value <= 2592000
    ? { anchor, seconds: value } : null;
}

// The shape of a native batch fixes the provider. Bare OpenAI ids must not
// inherit chat's Codex fallback, and OpenRouter's author/model is a native slug.
async function resolveBatchModel(provider, requested, cache) {
  if (typeof requested !== "string" || !requested || requested.length > 320 ||
      requested.split("/").some((segment) => RESERVED_MODEL_NAMES.has(segment))) return null;
  if (!cache.has(requested)) {
    let model = null;
    if (requested.includes("/")) {
      const prefixed = requested.startsWith(`${provider}/`);
      model = prefixed && (provider === OPENAI || requested.indexOf("/", provider.length + 1) !== -1)
        ? requested.slice(provider.length + 1) : requested;
    } else if (!(await getComboByName(requested))) {
      const alias = await resolveModelAlias(requested);
      if (!alias) model = requested;
      else if (alias.provider === provider && !alias.upstreamProvider) model = alias.model;
    }
    const valid = provider === OPENAI ? MODEL_SLUG : ROUTER_SLUG;
    cache.set(requested, typeof model === "string" && valid.test(model) &&
      !model.split("/").some((segment) => RESERVED_MODEL_NAMES.has(segment)) &&
      (provider !== OPENROUTER || !OPENROUTER_ROUTING_MODELS.has(model.toLowerCase())) ? model : null);
  }
  return cache.get(requested);
}

function safeMediaUrl(value, provider) {
  const url = typeof value === "string" ? value : value?.url;
  if (typeof url !== "string") return false;
  if (/^data:[^,]{1,100};base64,/i.test(url)) return true;
  if (provider === OPENAI) return false;
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname || parsed.username || parsed.password) return false;
    assertPublicUrl(parsed);
    return true;
  } catch {
    return false;
  }
}

// The configured API account may be shared by several gateway keys. Never let
// a row fetch account-scoped resources by raw upstream id or send hosted tools
// to a client-chosen server. URLs in ordinary prompts and schemas are just data.
function safeInferenceBody(body, provider, endpoint) {
  if (body.stream || body.models != null || body.route != null || body.provider != null || body.preset != null ||
      body.background || body.background_options != null || (endpoint === "/v1/responses" && body.prompt != null)) return false;
  if (provider === OPENROUTER && endpoint === "/v1/audio/transcriptions" && !safeMediaUrl(body.input_audio?.url, provider)) return false;
  const pending = [body];
  while (pending.length) {
    const item = pending.pop();
    if (Array.isArray(item)) {
      for (const child of item) if (child !== null && typeof child === "object") pending.push(child);
      continue;
    }
    if (EXTERNAL_TYPES.has(item.type)) return false;
    for (const name of Object.keys(item)) {
      const value = item[name];
      if (value == null || SCHEMA_KEYS.has(name)) continue;
      if (ACCOUNT_REFERENCES.has(name) || name === "server_url" || name === "callback_url") return false;
      if ((MEDIA_URLS.has(name) || (name === "source" && value.type === "url")) && !safeMediaUrl(value, provider)) return false;
      if (typeof value === "object") pending.push(value);
    }
  }
  return true;
}

function serializeRow(row) {
  try {
    return JSON.stringify(row);
  } catch (error) {
    // JSON.parse can accept nesting deeper than JSON.stringify can re-encode.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function uniqueCustomId(row, seen) {
  if (!isObject(row) || typeof row.custom_id !== "string" || !row.custom_id.trim() || seen.has(row.custom_id)) return false;
  seen.add(row.custom_id);
  return true;
}

async function normalizeJsonl(file) {
  const bytes = Buffer.from(await file.arrayBuffer());
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const seen = new Set();
  const models = new Map();
  const lines = [];
  let outputBytes = 0;
  let endpoint;
  let model;
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(10, start);
    const end = newline === -1 ? bytes.length : newline;
    if (end - start > MAX_ROW_BYTES || seen.size >= MAX_ROWS) return tooLarge();
    let row;
    try {
      row = JSON.parse(decoder.decode(bytes.subarray(start, end)));
    } catch {
      return badRequest("Every line of a batch file must be a UTF-8 JSON object.");
    }
    start = end + 1;
    if (!uniqueCustomId(row, seen) || Object.keys(row).some((key) => !OPENAI_ROW_KEYS.has(key)) ||
        row.method !== "POST" || !OPENAI_ENDPOINTS.has(row.url) || !isObject(row.body)) {
      return badRequest("Every batch file row requires a unique custom_id, POST, a supported endpoint, and a request body.");
    }
    if (!safeInferenceBody(row.body, OPENAI, row.url)) return badRequest("Batch rows cannot stream or reference external or account-scoped resources.");
    const target = await resolveBatchModel(OPENAI, row.body.model, models);
    if (!target || (model !== undefined && target !== model) || (endpoint !== undefined && row.url !== endpoint)) {
      return badRequest("Every batch file row must target the same native OpenAI endpoint and model; model combos are not supported.");
    }
    endpoint = row.url;
    model = target;
    row.body.model = model;
    // Re-serialize the parsed object, never forward ambiguous duplicate keys.
    const serialized = serializeRow(row);
    if (serialized === null) return tooLarge();
    const size = Buffer.byteLength(serialized);
    outputBytes += size + 1;
    if (size > MAX_ROW_BYTES || outputBytes > MAX_BATCH_BYTES) return tooLarge();
    lines.push(serialized, "\n");
  }
  if (!model) return badRequest("The batch file must contain at least one request.");
  return { content: new Blob(lines, { type: "application/jsonl" }), endpoint, model };
}

async function upstreamObject(response, expectedId) {
  if (!response.ok) return response;
  const value = await response.json().catch(() => null);
  if (!isObject(value) || !validId(value.id) || (expectedId !== undefined && value.id !== expectedId)) return invalidUpstream();
  return value;
}

export async function handleBatchFileUpload(request) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const denied = await authorizeAsyncSubmission(auth, OPENAI);
  if (denied) return denied;
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get("content-type") || "")) return badRequest("Upload a multipart JSONL batch file.");
  const parsed = await parseBounded(request, "multipart", MAX_BATCH_BYTES + 1024 * 1024);
  if (parsed instanceof Response) return parsed;
  const form = parsed.value;
  const files = form.getAll("file");
  const purposes = form.getAll("purpose");
  const file = files[0];
  if (purposes.length !== 1 || purposes[0] !== "batch" || files.length !== 1 || typeof file === "string" || !/\.jsonl$/i.test(file.name)) {
    return badRequest('Upload one .jsonl file with purpose "batch".');
  }
  if (file.size > MAX_BATCH_BYTES) return tooLarge();
  const anchors = form.getAll("expires_after[anchor]");
  const seconds = form.getAll("expires_after[seconds]");
  const expiration = readExpiration(anchors[0], seconds[0]);
  if ((anchors.length || seconds.length) && (anchors.length !== 1 || seconds.length !== 1 || !expiration)) {
    return badRequest("Invalid file expiration policy.");
  }
  const normalized = await normalizeJsonl(file);
  if (normalized instanceof Response) return normalized;
  const { content, endpoint, model } = normalized;
  const selectedModels = form.getAll("model");
  const selectedEndpoints = form.getAll("endpoint");
  if (selectedModels.length || selectedEndpoints.length) {
    if (selectedModels.length !== 1 || selectedEndpoints.length !== 1 || selectedModels[0] !== model || selectedEndpoints[0] !== endpoint) {
      return badRequest("Batch file rows must match the selected model and endpoint.");
    }
  }
  const connection = await selectAsyncConnection(auth, OPENAI, model);
  if (connection instanceof Response) return connection;
  const body = new FormData();
  body.set("purpose", "batch");
  body.set("file", content, file.name);
  if (expiration) {
    body.set("expires_after[anchor]", expiration.anchor);
    body.set("expires_after[seconds]", String(expiration.seconds));
  }
  const response = await requestAsyncUpstream(request, connection, "/files", { method: "POST", body });
  const value = await upstreamObject(response);
  if (value instanceof Response) return value;
  const resource = await saveAsyncResource(auth, "file", connection, value.id, { endpoint, model });
  return asyncJson({ ...value, id: resource.id }, response.status);
}

async function rewriteBatch(auth, connection, resource, value) {
  const batch = { ...value, id: resource.id };
  if (resource.provider === OPENAI) {
    batch.input_file_id = resource.metadata.inputFileId;
    for (const key of ["output_file_id", "error_file_id"]) {
      if (value[key] == null) continue;
      if (!validId(value[key])) return invalidUpstream();
      batch[key] = (await saveAsyncResource(auth, "file", connection, value[key])).id;
    }
  }
  return batch;
}

async function submitBatch(request, auth, connection, body, metadata, headers) {
  const response = await requestAsyncUpstream(request, connection, "/batches", { method: "POST", body, headers });
  const value = await upstreamObject(response);
  if (value instanceof Response) return value;
  const resource = await saveAsyncResource(auth, "batch", connection, value.id, metadata);
  const batch = await rewriteBatch(auth, connection, resource, value);
  return batch instanceof Response ? batch : asyncJson(batch, response.status);
}

async function submitOpenAi(request, auth, body) {
  if (!validId(body.input_file_id) || !OPENAI_ENDPOINTS.has(body.endpoint) || body.completion_window !== "24h") {
    return badRequest("An uploaded batch input file, a supported endpoint, and completion_window of 24h are required.");
  }
  const file = await loadAsyncResource(auth, "file", body.input_file_id);
  if (file instanceof Response) return file;
  const { endpoint, model } = file.metadata;
  if (file.provider !== OPENAI || !model || endpoint !== body.endpoint) {
    return badRequest("The file is not a batch input file for the requested endpoint.");
  }
  const denied = await authorizeAsyncSubmission(auth, OPENAI, model);
  if (denied) return denied;
  const connection = await asyncResourceConnection(file);
  if (connection instanceof Response) return connection;
  const payload = { input_file_id: file.upstreamId, endpoint, completion_window: body.completion_window };
  if (body.metadata !== undefined) payload.metadata = body.metadata;
  if (body.output_expires_after !== undefined) {
    const expiration = readExpiration(body.output_expires_after?.anchor, body.output_expires_after?.seconds);
    if (!expiration) return badRequest("Invalid output file expiration policy.");
    payload.output_expires_after = expiration;
  }
  return submitBatch(request, auth, connection, payload, { inputFileId: file.id });
}

function providerPreferences(preferences) {
  if (!isObject(preferences) || Object.keys(preferences).some((key) => key !== "only" && key !== "allow_fallbacks")) return null;
  const { only, allow_fallbacks } = preferences;
  if (only !== undefined && (!Array.isArray(only) || only.some((item) => typeof item !== "string")) ||
      allow_fallbacks !== undefined && typeof allow_fallbacks !== "boolean") return null;
  return { only, allow_fallbacks };
}

async function submitOpenRouter(request, auth, body) {
  const { endpoint, requests, completion_window } = body;
  if (body.callback_url !== undefined) return badRequest("OpenRouter batch callbacks are not supported; poll the batch instead.");
  if (body.input !== undefined || !OPENROUTER_ENDPOINTS.has(endpoint) || !Array.isArray(requests) || !requests.length ||
      (completion_window !== undefined && completion_window !== "24h")) {
    return badRequest("OpenRouter batches require a supported endpoint and inline requests; external batch inputs are not supported.");
  }
  if (requests.length > MAX_ROWS) return tooLarge();
  const models = new Map();
  const model = await resolveBatchModel(OPENROUTER, body.model, models);
  if (!model) return badRequest("OpenRouter batches require a native author/model slug or an alias for one; model combos are not supported.");
  const seen = new Set();
  const serializedRows = [];
  let rowBytes = 0;
  for (const row of requests) {
    if (!uniqueCustomId(row, seen) || !isObject(row.body) || row.url !== undefined && row.url !== endpoint ||
        row.endpoint !== undefined && row.endpoint !== endpoint || row.method !== undefined && row.method !== "POST" ||
        !safeInferenceBody(row.body, OPENROUTER, endpoint)) {
      return badRequest("Every inline batch row requires a unique custom_id, the batch endpoint, and a non-streaming body without account-scoped references.");
    }
    if (row.body.model !== undefined) {
      if (await resolveBatchModel(OPENROUTER, row.body.model, models) !== model) return badRequest("Every inline batch row must target the batch model.");
      row.body.model = model;
    }
    const serialized = serializeRow({ custom_id: row.custom_id, body: row.body });
    if (serialized === null) return tooLarge();
    const size = Buffer.byteLength(serialized);
    rowBytes += size + 1;
    if (size > MAX_ROW_BYTES || rowBytes > MAX_BATCH_BYTES) return tooLarge();
    serializedRows.push(serialized);
  }
  const provider = body.provider === undefined ? undefined : providerPreferences(body.provider);
  if (provider === null) return badRequest("Invalid OpenRouter batch provider preferences.");
  // OpenRouter's streaming parser requires routing fields before requests.
  const routing = JSON.stringify({ endpoint, model, provider, completion_window });
  const prefix = `${routing.slice(0, -1)},"requests":[`;
  if (rowBytes + Buffer.byteLength(prefix) + 1 > MAX_BATCH_BYTES) return tooLarge();
  const connection = await selectAsyncConnection(auth, OPENROUTER, model);
  if (connection instanceof Response) return connection;
  const payload = `${prefix}${serializedRows.join(",")}]}`;
  return submitBatch(request, auth, connection, payload, undefined, { "Content-Type": "application/json" });
}

export async function handleBatchSubmit(request) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  if (auth.key.limit) return authorizeAsyncSubmission(auth, OPENAI);
  const parsed = await parseBounded(request, "json", MAX_BATCH_BYTES);
  if (parsed instanceof Response) return parsed;
  const body = parsed.value;
  if (!isObject(body) || (body.input_file_id === undefined) === (body.requests === undefined)) {
    return badRequest("Supply either an OpenAI input_file_id or OpenRouter inline requests.");
  }
  return body.input_file_id !== undefined ? submitOpenAi(request, auth, body) : submitOpenRouter(request, auth, body);
}

async function readResource(request, auth, kind, resource, action = "get", connection = null) {
  if (kind === "batch" && resource.provider === OPENAI && (action === "delete" || action === "results")) {
    return asyncError(405, action === "delete" ? "OpenAI batches do not support deletion." : "Retrieve OpenAI batch results via the output and error files.");
  }
  connection ??= await asyncResourceConnection(resource);
  if (connection instanceof Response) return connection;
  const base = `/${kind === "batch" ? "batches" : "files"}/${encodeURIComponent(resource.upstreamId)}`;
  let path = base;
  if (action === "results") {
    const params = query(request);
    const limit = boundedInt(params, "limit", 1000);
    const cursor = params.get("cursor");
    if (limit === null || cursor !== null && (!cursor.length || cursor.length > 128)) return badRequest("Invalid batch results pagination.");
    const upstream = new URLSearchParams();
    if (limit !== undefined) upstream.set("limit", String(limit));
    if (cursor !== null) upstream.set("cursor", cursor);
    path += `/results${upstream.size ? `?${upstream}` : ""}`;
  } else if (action === "content" || action === "cancel") {
    path += `/${action}`;
  }
  const method = action === "delete" ? "DELETE" : action === "cancel" ? "POST" : "GET";
  const response = await requestAsyncUpstream(request, connection, path, { method });
  if (!response.ok) return response;
  if (action === "content" || action === "results") {
    const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (action === "content") {
      headers["Content-Type"] = "application/octet-stream";
      headers["Content-Disposition"] = "attachment";
      headers["Access-Control-Expose-Headers"] = "Content-Disposition";
    } else {
      headers["Content-Type"] = "application/json";
    }
    return new Response(response.body, { status: response.status, headers });
  }
  if (action === "delete" && response.status === 204) {
    await deleteAsyncResource(auth, kind, resource.id);
    return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
  }
  const value = await upstreamObject(response, resource.upstreamId);
  if (value instanceof Response) return value;
  if (action === "delete" && (kind === "batch" || value.deleted === true)) await deleteAsyncResource(auth, kind, resource.id);
  if (kind === "batch" && action !== "delete") {
    const batch = await rewriteBatch(auth, connection, resource, value);
    if (batch instanceof Response) return batch;
    return { value: batch, status: response.status };
  }
  return { value: { ...value, id: resource.id }, status: response.status };
}

export async function handleBatchResource(request, id, action) {
  return handleResource(request, "batch", id, action);
}

export async function handleBatchFileResource(request, id, action) {
  return handleResource(request, "file", id, action);
}

async function handleResource(request, kind, id, action) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const resource = await loadAsyncResource(auth, kind, id);
  if (resource instanceof Response) return resource;
  const result = await readResource(request, auth, kind, resource, action);
  return result instanceof Response ? result : asyncJson(result.value, result.status);
}

function boundedInt(params, name, max) {
  if (!params.has(name)) return undefined;
  const value = params.get(name);
  return /^\d{1,10}$/.test(value) && Number(value) >= 1 && Number(value) <= max ? Number(value) : null;
}

function listTime(params, name) {
  if (!params.has(name)) return undefined;
  const value = params.get(name);
  const timestamp = /^\d+$/.test(value) ? Number(value) : Date.parse(value) / 1000;
  return Number.isFinite(timestamp) ? timestamp : null;
}

export async function handleBatchList(request, kind = "batch") {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const params = query(request);
  const files = kind === "file";
  const limit = boundedInt(params, "limit", files ? 10_000 : 100);
  const order = files ? params.get("order") || "desc" : "desc";
  const purpose = files ? params.get("purpose") : null;
  const provider = params.get("provider");
  const status = files ? [] : params.getAll("status");
  const since = files ? undefined : listTime(params, "created_after");
  const until = files ? undefined : listTime(params, "created_before");
  if (limit === null || since === null || until === null || status.some((value) => !BATCH_STATUSES.has(value)) ||
      (order !== "asc" && order !== "desc") || (provider !== null && provider !== OPENAI && (files || provider !== OPENROUTER))) {
    return badRequest("Invalid list filters or pagination.");
  }
  const rows = await listAsyncResources(auth, kind);
  if (order === "asc") rows.reverse();
  const after = params.get("after");
  const offset = after === null ? 0 : rows.findIndex((row) => row.id === after && (!provider || row.provider === provider)) + 1;
  if (after !== null && offset === 0) return badRequest("Invalid list cursor.");
  const data = [];
  const pageSize = limit ?? (files ? 10_000 : 20);
  let hasMore = false;
  for (let i = offset; i < rows.length; i++) {
    const row = rows[i];
    if (provider && row.provider !== provider) continue;
    if (purpose && (row.metadata.model ? "batch" : "batch_output") !== purpose) continue;
    const connection = await asyncResourceConnection(row);
    if (connection instanceof Response) continue;
    const result = await readResource(request, auth, kind, row, "get", connection);
    if (result instanceof Response) {
      if (result.status === 404 || result.status === 410) continue;
      return result;
    }
    const item = result.value;
    if ((since !== undefined && !(item.created_at > since)) || (until !== undefined && !(item.created_at < until)) ||
        (status.length && !status.includes(item.status))) continue;
    if (data.length === pageSize) {
      hasMore = true;
      break;
    }
    // OpenRouter's native list contains metadata only, unlike its batch GET.
    if (row.provider === OPENROUTER) item.results = null;
    data.push(item);
  }
  return asyncJson({ object: "list", data, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null, has_more: hasMore });
}
