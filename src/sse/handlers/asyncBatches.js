import sail from "open-sse/providers/registry/sail.js";
import inferenceNet from "open-sse/providers/registry/inference-net.js";
import { deepRelayModelId, deepRelayUpstreamId } from "open-sse/config/connectionModelCatalog.js";
import { resolveConnectionModelCatalog } from "@/lib/connectionModelCatalog.js";
import { assertPublicUrl } from "@/shared/utils/ssrfGuard.js";
import { getProviderConnections } from "@/lib/db/index.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { resolveOpenRouterBatchCatalog } from "open-sse/services/openrouterCatalog.js";
import { resolveNanoGptMediaModels, resolveNanoGptModels } from "open-sse/services/nanogptModels.js";
import { validateNanoGptKey } from "open-sse/services/usage/nanogpt.js";
import { openAiBatchModels } from "../services/openAiBatchModels.js";
import { readBatchResults } from "./batchResults.js";
import {
  asyncError, asyncJson, asyncResourceConnection, authenticateAsync,
  authorizeAsyncSubmission, deleteAsyncResource, listAsyncResources, loadAsyncResource,
  requestAsyncUpstream, saveAsyncResource, selectAsyncConnection,
} from "../services/asyncProvider.js";

const OPENAI = "openai";
const OPENROUTER = "openrouter";
const SAIL = sail.id;
const INFERENCE = inferenceNet.id;
const NANOGPT_PAYG = "nanogpt-payg";
const DEEPRELAY = "deeprelay";
const PROVIDERS = [OPENAI, OPENROUTER, SAIL, INFERENCE, NANOGPT_PAYG, DEEPRELAY];
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
const MAX_ROW_BYTES = 32 * 1024 * 1024;
const MAX_ROWS = 50_000;
const RESPONSES = "/v1/responses";
const CHAT = "/v1/chat/completions";
const MESSAGES = "/v1/messages";
const COMPLETIONS = "/v1/completions";
const IMAGES = "/v1/images/generations";
const TRANSCRIPTIONS = "/v1/audio/transcriptions";
const EMBEDDINGS = "/v1/embeddings";
const TEXT_ENDPOINTS = [RESPONSES, CHAT];
const DEEPRELAY_ENDPOINTS = [...TEXT_ENDPOINTS, MESSAGES];
const FILE_BATCH_PROVIDERS = new Set([OPENAI, INFERENCE, NANOGPT_PAYG, DEEPRELAY]);
const ROUTER_ENDPOINTS = new Map([
  ["text", TEXT_ENDPOINTS],
  ["embeddings", [EMBEDDINGS]],
  ["image", [IMAGES]],
  ["transcription", [TRANSCRIPTIONS]],
]);
const BATCH_STATUSES = new Set(["validating", "in_progress", "finalizing", "completed", "failed", "expired", "cancelling", "cancelled"]);
const ROUTER_SLUG = /^[a-z0-9][a-z0-9_.-]{0,99}\/[a-z0-9][a-z0-9_.-]{0,199}$/i;
const RESOURCE_ID = /^[a-z0-9_-]{1,256}$/i;
const ACCOUNT_REFERENCES = new Set([
  "file_id", "file_ids", "vector_store_id", "vector_store_ids", "previous_response_id", "conversation",
  "conversation_id", "container_id", "skill_id", "connector_id", "item_id", "response_id",
]);
const BILLING_AND_PROVIDER_KEYS = [
  "provider", "providers", "provider_order", "providerOrder", "billing", "billing_mode", "billingMode",
  "billing_override", "billingOverride", "payment_source", "paymentSource",
];
const MEDIA_URLS = new Set(["image_url", "file_url", "audio_url", "video_url", "mask_url"]);
const EXTERNAL_TYPES = new Set(["mcp", "item_reference", "file_search", "skill_reference", "code_interpreter", "computer_use_preview"]);
const SCHEMA_KEYS = new Set(["metadata", "parameters", "schema", "input_schema", "json_schema"]);
const REQUEST_KEYS = new Set(["model", "requests"]);
const ROW_KEYS = new Set(["custom_id", "body"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validId = (id) => typeof id === "string" && RESOURCE_ID.test(id);
const badRequest = (message) => asyncError(400, message);
const tooLarge = () => asyncError(413, "Batch payload or request row exceeds the gateway size limit.");
const invalidUpstream = () => asyncError(502, "The upstream provider returned an invalid resource.");

async function routerModels() {
  const models = [];
  for (const entry of await resolveOpenRouterBatchCatalog()) {
    const id = entry.id.slice(0, -":batch".length);
    if (!ROUTER_SLUG.test(id) || !Array.isArray(entry.endpoints) || !entry.endpoints.includes("/api/v1/batches")) continue;
    const outputs = entry.architecture?.output_modalities;
    if (!Array.isArray(outputs)) continue;
    const endpoints = [...new Set(outputs.flatMap((output) => ROUTER_ENDPOINTS.get(output) ?? []))];
    if (endpoints.length) models.push({ id, name: typeof entry.name === "string" ? entry.name : id, endpoints });
  }
  return models;
}

function openAiTarget(id) {
  const model = openAiBatchModels.find((entry) => entry.id === id);
  return model && { ...model, endpoints: model.endpoints ?? TEXT_ENDPOINTS };
}

function hostedModels(provider) {
  if (provider === SAIL) return sail.models.filter(m => m.serviceTiers.includes("flex"))
    .map(({ id, name }) => ({ id, name, endpoints: [RESPONSES] }));
  return inferenceNet.models.filter(m => m.kind === "llm")
    .map(({ id, name }) => ({ id, name, endpoints: [CHAT, COMPLETIONS] }));
}

// NanoGPT PAYG batches are balance-only and file-backed. Eligibility comes
// from each catalog row's supported batch endpoints; Pro has no batch routes.
async function nanoGptBatchModels(proxyOptions) {
  const options = { proxyOptions };
  const [chat, embeddings] = await Promise.allSettled([
    resolveNanoGptModels(NANOGPT_PAYG, options),
    resolveNanoGptMediaModels(NANOGPT_PAYG, "embedding", options),
  ]);
  if (chat.status === "rejected" && embeddings.status === "rejected") throw chat.reason;
  const models = new Map();
  for (const model of chat.status === "fulfilled" ? chat.value?.models ?? [] : []) {
    const endpoints = (Array.isArray(model.batchEndpoints) ? model.batchEndpoints : [])
      .filter((endpoint) => endpoint === CHAT || endpoint === RESPONSES);
    if (!endpoints.length) continue;
    models.set(model.id, { id: model.id, name: model.name || model.id, endpoints });
  }
  for (const model of embeddings.status === "fulfilled" ? embeddings.value?.models ?? [] : []) {
    if (!(Array.isArray(model.batchEndpoints) && model.batchEndpoints.includes(EMBEDDINGS))) continue;
    if (models.has(model.id)) continue;
    models.set(model.id, {
      id: model.id, name: model.name || model.id, endpoints: [EMBEDDINGS],
      ...(model.listedPricing ? { listedPricing: model.listedPricing } : {}),
    });
  }
  return [...models.values()];
}

function nanoGptEmbeddingRate(target) {
  const price = target?.listedPricing;
  if (price?.currency !== "USD" || !Number.isFinite(price.per_million_tokens) || price.per_million_tokens < 0) return null;
  return price.per_million_tokens * 0.5;
}

async function deepRelayBatchModels(connection) {
  const { models, error } = await resolveConnectionModelCatalog(connection);
  if (error) throw new Error(error);
  return models.filter(model => model.batchEligible).map(model => ({ ...model, endpoints: DEEPRELAY_ENDPOINTS }));
}

async function loadCatalog(request, provider) {
  if (!PROVIDERS.includes(provider)) return null;
  const connection = (await getProviderConnections({ provider, isActive: true }))
    .find((entry) => entry.authType === "apikey" && entry.apiKey);
  if (!connection) return null;
  if (provider === OPENROUTER) return routerModels();
  if (provider === NANOGPT_PAYG) {
    return nanoGptBatchModels(await resolveConnectionProxyConfig(connection.providerSpecificData || {}));
  }
  if (provider === DEEPRELAY) return deepRelayBatchModels(connection);
  if (provider !== OPENAI) return hostedModels(provider);
  const response = await requestAsyncUpstream(request, connection, "/models");
  if (!response.ok) return null;
  const catalog = await response.json();
  if (!Array.isArray(catalog?.data)) return null;
  const visible = new Set(catalog.data.map((model) => model?.id));
  return openAiBatchModels.filter(({ id }) => visible.has(id));
}

function catalogEntry(provider, { id, name }) {
  return { id: `${provider}/${id}`, name, provider, ...(provider === DEEPRELAY && { endpoints: DEEPRELAY_ENDPOINTS }) };
}

export async function loadBatchModelCatalog(request, provider) {
  const models = await loadCatalog(request, provider);
  return models?.map((model) => {
    const endpoints = model.endpoints ?? TEXT_ENDPOINTS;
    const entry = { ...catalogEntry(provider, model), supportsTextInput: endpoints.includes(RESPONSES) };
    if (provider === NANOGPT_PAYG) {
      entry.supportsChatInput = endpoints.includes(CHAT);
      entry.supportsEmbeddingInput = endpoints.includes(EMBEDDINGS);
    } else if (provider === DEEPRELAY) {
      entry.supportsChatInput = true;
      entry.supportsMessagesInput = true;
    }
    return entry;
  }) ?? null;
}

export async function handleBatchModels(request) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const denied = await authorizeAsyncSubmission(auth, OPENAI);
  if (denied) return denied;
  const catalogs = await Promise.allSettled(PROVIDERS.map((provider) => loadCatalog(request, provider)));
  const data = [];
  const unavailable = [];
  for (const [index, catalog] of catalogs.entries()) {
    const provider = PROVIDERS[index];
    if (catalog.status !== "fulfilled" || !catalog.value) {
      unavailable.push(provider);
      continue;
    }
    for (const model of catalog.value) {
      if (!(await authorizeAsyncSubmission(auth, provider, model.id))) data.push(catalogEntry(provider, model));
    }
  }
  return asyncJson({ object: "list", data, unavailable });
}

async function parseBounded(request) {
  if (Number(request.headers.get("content-length")) > MAX_BATCH_BYTES) return tooLarge();
  let bytes = 0;
  const body = request.body?.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BATCH_BYTES) controller.error(new RangeError("Batch payload too large"));
      else controller.enqueue(chunk);
    },
  }));
  try {
    return await new Response(body).json();
  } catch {
    return bytes > MAX_BATCH_BYTES ? tooLarge() : badRequest("Invalid JSON batch request.");
  }
}

function safeMediaUrl(value, provider) {
  const url = typeof value === "string" ? value : value?.url;
  if (typeof url !== "string") return false;
  if (/^data:[^,]{1,100};base64,/i.test(url)) return true;
  if (provider === OPENAI) return false;
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return false;
    assertPublicUrl(parsed);
    return true;
  } catch {
    return false;
  }
}

// A Batch connection can be shared by multiple gateway keys. Only inline
// inference is permitted; references to the upstream account aren't portable.
function safeInferenceBody(body, provider, endpoint) {
  if (["model", "models", "route", "preset", "background", "background_options", "store", ...BILLING_AND_PROVIDER_KEYS].some((key) => body[key] != null) ||
      body.stream || (endpoint === RESPONSES && (body.prompt != null || body.reasoning?.experimental?.persistent !== undefined))) return false;
  if (endpoint === TRANSCRIPTIONS && !safeMediaUrl(body.input_audio?.url, provider)) return false;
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
      if (ACCOUNT_REFERENCES.has(name) || BILLING_AND_PROVIDER_KEYS.includes(name) || name === "server_url" || name === "callback_url") return false;
      if ((MEDIA_URLS.has(name) || (name === "source" && value.type === "url")) && !safeMediaUrl(value, provider)) return false;
      if (typeof value === "object") pending.push(value);
    }
  }
  return true;
}

function inferenceEndpoint(endpoints, body) {
  if (Array.isArray(body.messages)) return endpoints.includes(CHAT) ? CHAT : null;
  if (typeof body.prompt === "string" && endpoints.includes(COMPLETIONS)) return COMPLETIONS;
  if (typeof body.prompt === "string") return endpoints.includes(IMAGES) ? IMAGES : null;
  if (endpoints.includes(RESPONSES)) return RESPONSES;
  return endpoints.length === 1 ? endpoints[0] : null;
}

const EMBEDDING_ROW_KEYS = new Set(["input", "dimensions", "encoding_format", "user"]);
const positiveInt = (value) => Number.isInteger(value) && value > 0;

// NanoGPT rejects streaming, missing output caps and non-OpenAI embeddings
// inputs. Validate before upload so a bad row never consumes staged storage.
function nanoGptRowError(body, endpoint, modelId) {
  if (endpoint === CHAT) {
    if (!Array.isArray(body.messages) || !body.messages.length) return "Chat batch rows require a non-empty messages array.";
    for (const key of ["max_tokens", "max_completion_tokens"]) {
      if (body[key] != null && !positiveInt(body[key])) return "Chat batch rows require positive token limits.";
    }
    if (!positiveInt(body.max_tokens) && !positiveInt(body.max_completion_tokens)) {
      return "Chat batch rows require max_tokens or max_completion_tokens.";
    }
    return null;
  }
  if (endpoint === RESPONSES) {
    const input = body.input;
    const nonEmpty = (typeof input === "string" && input.length > 0) ||
      (Array.isArray(input) && input.length > 0);
    if (!nonEmpty) return "Responses batch rows require non-empty input.";
    if (!Number.isInteger(body.max_output_tokens) || body.max_output_tokens < 16) {
      return "Responses batch rows require an integer max_output_tokens of at least 16.";
    }
    return null;
  }
  if (endpoint === EMBEDDINGS) {
    if (Object.keys(body).some((key) => !EMBEDDING_ROW_KEYS.has(key))) {
      return "Embedding batch rows only accept input, dimensions, encoding_format and user.";
    }
    const input = body.input;
    if (!(typeof input === "string" || (Array.isArray(input) && input.length > 0 && input.length <= 2_048 &&
        input.every((value) => typeof value === "string")))) {
      return "Embedding batch rows require input as a string or an array of up to 2048 strings.";
    }
    if (body.dimensions != null && (!Number.isInteger(body.dimensions) || body.dimensions <= 0)) {
      return "Embedding batch rows require a positive integer dimensions value.";
    }
    if (body.dimensions != null && !/^text-embedding-3-(small|large)$/i.test(String(modelId).replace(/^openai\//i, ""))) {
      return "Embedding dimensions are only supported for text-embedding-3-small and text-embedding-3-large.";
    }
    if (body.encoding_format != null && !["float", "base64"].includes(body.encoding_format)) {
      return "Embedding batch rows support only the float or base64 encoding_format.";
    }
    if (body.user != null && typeof body.user !== "string") return "Embedding batch user must be a string.";
    return null;
  }
  return "NanoGPT batch rows support Chat Completions, Responses and Embeddings only.";
}

function encodeRows(requests, provider, target, requestedEndpoint) {
  const deepRelay = provider === DEEPRELAY;
  const maxRowBytes = deepRelay ? 8 * 1024 * 1024 : MAX_ROW_BYTES;
  const upstreamId = deepRelay ? deepRelayUpstreamId(target.id) : target.id;
  const seen = new Set();
  const lines = [];
  let bytes = 0;
  let endpoint;
  for (const row of requests) {
    if (!isObject(row) || Object.keys(row).some((key) => !ROW_KEYS.has(key)) ||
        typeof row.custom_id !== "string" || !row.custom_id.trim() || seen.has(row.custom_id) || !isObject(row.body)) {
      return badRequest("Every Batch row requires a unique custom_id and an inference body.");
    }
    const next = requestedEndpoint ?? inferenceEndpoint(target.endpoints, row.body);
    if (!next || (endpoint && endpoint !== next) || !safeInferenceBody(row.body, provider, next)) {
      return badRequest("Batch rows must use one supported inference format, without per-row routing or stored resources.");
    }
    if (deepRelay) {
      if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(row.custom_id)) return badRequest("Invalid DeepRelay Batch custom_id.");
      const { messages, input, tools } = row.body;
      if (next === RESPONSES ? input == null || messages != null : !Array.isArray(messages) || !messages.length || input != null) {
        return badRequest("DeepRelay Batch rows must match the selected endpoint.");
      }
      if (tools != null && (!Array.isArray(tools) || tools.some(tool => !isObject(tool) ||
          (next === MESSAGES ? tool.type != null && tool.type !== "custom" : tool.type !== "function")))) {
        return badRequest("DeepRelay Batch supports client-defined tools only.");
      }
    }
    if (provider === NANOGPT_PAYG) {
      const invalid = nanoGptRowError(row.body, next, target.id);
      if (invalid) return badRequest(invalid);
    }
    endpoint = next;
    seen.add(row.custom_id);
    if (provider === SAIL) {
      if (row.body.input == null || (row.body.service_tier != null && row.body.service_tier !== "flex") ||
          row.custom_id === "." || row.custom_id === "..") return badRequest("Sail Batch requires Responses input and the Flex tier.");
    }
    let body = endpoint === RESPONSES && provider !== SAIL ? { ...row.body, store: false } : row.body;
    if (provider === NANOGPT_PAYG) {
      if (Object.hasOwn(body, "stream")) {
        const { stream, ...clean } = body;
        body = clean;
      }
    }
    const native = provider === SAIL
      ? { custom_id: row.custom_id, params: { ...body, model: target.id } }
      : FILE_BATCH_PROVIDERS.has(provider)
      ? { custom_id: row.custom_id, method: "POST", url: endpoint, body: { ...body, model: upstreamId } }
      : { custom_id: row.custom_id, body };
    let line;
    try { line = JSON.stringify(native); } catch (error) {
      if (error instanceof RangeError) return tooLarge();
      throw error;
    }
    const size = Buffer.byteLength(line);
    bytes += size + 1;
    if (size > maxRowBytes || bytes > MAX_BATCH_BYTES) return tooLarge();
    lines.push(line);
  }
  return { endpoint, lines, bytes };
}

async function upstreamObject(response, expectedId) {
  if (!response.ok) return response;
  const value = await response.json().catch(() => null);
  return isObject(value) && validId(value.id) && (expectedId === undefined || value.id === expectedId) ? value : invalidUpstream();
}

function publicBatch(resource, value) {
  return {
    id: resource.id,
    object: "batch",
    model: resource.metadata.model ?? null,
    status: value.status,
    created_at: value.created_at ?? resource.createdAt,
    request_counts: value.request_counts ?? null,
    ...(resource.provider === DEEPRELAY && value.deeprelay && { deeprelay: {
      pause_reason: value.deeprelay.pause_reason,
      next_window_at: value.deeprelay.next_window_at,
      scheduled_for: value.deeprelay.scheduled_for,
      estimated_completion_at: value.deeprelay.estimated_completion_at,
      expires_at: value.deeprelay.expires_at,
      rate_tier: value.deeprelay.rate_tier,
      estimated_cost: value.deeprelay.estimated_cost,
      cost: value.deeprelay.cost,
      request_counts: value.deeprelay.request_counts,
    } }),
  };
}

async function createFileBatch(request, connection, { endpoint, lines, bytes }) {
  if (connection.provider === INFERENCE && bytes > 10_000_000) {
    return asyncError(413, "Split Inference.net submissions into JSONL files no larger than 10 MB.");
  }
  const upload = new FormData();
  upload.set("purpose", "batch");
  if (connection.provider === OPENAI) {
    upload.set("expires_after[anchor]", "created_at");
    upload.set("expires_after[seconds]", "604800");
  }
  upload.set("file", new Blob([lines.join("\n"), "\n"], { type: "application/jsonl" }), "batch.jsonl");
  const file = await upstreamObject(await requestAsyncUpstream(request, connection, "/files", { method: "POST", body: upload }));
  if (file instanceof Response) return file;
  return requestAsyncUpstream(request, connection, "/batches", { method: "POST", body: {
    input_file_id: file.id, endpoint, completion_window: "24h",
  } });
}

async function createInlineBatch(request, connection, model, { endpoint, lines, bytes }) {
  // OpenRouter's streaming parser requires routing fields before requests.
  const header = connection.provider === SAIL ? { endpoint } : { endpoint, model };
  const prefix = `${JSON.stringify(header).slice(0, -1)},"requests":[`;
  if (bytes + Buffer.byteLength(prefix) + 1 > MAX_BATCH_BYTES) return tooLarge();
  return requestAsyncUpstream(request, connection, "/batches", {
    method: "POST", body: `${prefix}${lines.join(",")}]}`, headers: { "Content-Type": "application/json" },
  });
}

export async function handleBatchSubmit(request) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const denied = await authorizeAsyncSubmission(auth, OPENAI);
  if (denied) return denied;
  const body = await parseBounded(request);
  if (body instanceof Response) return body;
  if (!isObject(body) || Object.keys(body).some((key) => key !== "endpoint" && !REQUEST_KEYS.has(key)) || typeof body.model !== "string" ||
      !Array.isArray(body.requests) || !body.requests.length) return badRequest("Supply a Batch model ID and a non-empty requests array.");
  if (body.requests.length > MAX_ROWS) return tooLarge();
  const split = body.model.indexOf("/");
  const prefix = body.model.slice(0, split);
  const provider = prefix === "dr" || prefix === "relay" ? DEEPRELAY : prefix;
  const modelId = body.model.slice(split + 1);
  const id = provider === DEEPRELAY ? deepRelayModelId(modelId) : modelId;
  if (split < 1 || !PROVIDERS.includes(provider) || !id) return badRequest("Use a provider-qualified model ID from /v1/batches/models.");
  if (Object.hasOwn(body, "endpoint") && (provider !== DEEPRELAY || !DEEPRELAY_ENDPOINTS.includes(body.endpoint))) {
    return badRequest("An explicit endpoint is only supported for DeepRelay Chat, Messages, and Responses batches.");
  }
  const access = await authorizeAsyncSubmission(auth, provider, id);
  if (access) return access;
  let connection;
  let proxyOptions;
  if (provider === NANOGPT_PAYG || provider === DEEPRELAY) {
    connection = await selectAsyncConnection(auth, provider, id);
    if (connection instanceof Response) return connection;
    if (provider === NANOGPT_PAYG) proxyOptions = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
  }
  let target;
  try {
    target = provider === OPENAI ? openAiTarget(id)
      : provider === NANOGPT_PAYG ? (await nanoGptBatchModels(proxyOptions)).find(model => model.id === id)
      : provider === DEEPRELAY ? (await deepRelayBatchModels(connection._connection ?? connection)).find(model => model.id === id)
      : (provider === OPENROUTER ? await routerModels() : hostedModels(provider)).find(model => model.id === id);
  } catch {
    return asyncError(503, "The upstream Batch model catalog is unavailable.");
  }
  if (!target) return badRequest("This model does not support Batch through the selected provider.");
  const rows = encodeRows(body.requests, provider, target, body.endpoint);
  if (rows instanceof Response) return rows;
  if (!connection) {
    connection = await selectAsyncConnection(auth, provider, id);
    if (connection instanceof Response) return connection;
  }
  if (provider === NANOGPT_PAYG) {
    try {
      await validateNanoGptKey(provider, connection.apiKey, proxyOptions, { signal: request.signal, model: id });
    } catch (error) {
      if (request.signal?.aborted) throw error;
      return asyncError(error.status || 503,
        error.status ? error.message : "Could not verify NanoGPT billing or model availability. No file upload was sent.");
    }
  }
  const response = FILE_BATCH_PROVIDERS.has(provider)
    ? await createFileBatch(request, connection, rows) : await createInlineBatch(request, connection, id, rows);
  const value = await upstreamObject(response);
  if (value instanceof Response) return value;
  const metadata = { model: provider === DEEPRELAY ? `${provider}/${id}` : body.model };
  if (provider === NANOGPT_PAYG) {
    metadata.endpoint = rows.endpoint;
    if (rows.endpoint === EMBEDDINGS) {
      const rate = nanoGptEmbeddingRate(target);
      if (rate !== null) metadata.embeddingRate = rate;
    }
  }
  const resource = await saveAsyncResource(auth, "batch", connection, value.id, metadata);
  return asyncJson(publicBatch(resource, value), 202);
}

async function getNativeBatch(request, connection, resource, action = "get") {
  const path = `/batches/${encodeURIComponent(resource.upstreamId)}`;
  const suffix = action === "cancel" ? "/cancel" : "";
  const method = action === "cancel" ? "POST" : action === "delete" ? "DELETE" : "GET";
  const response = await requestAsyncUpstream(request, connection, path + suffix, { method });
  return action === "delete" && response.status === 204 ? response : upstreamObject(response, resource.upstreamId);
}

export async function handleBatchResource(request, id, action = "get") {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const resource = await loadAsyncResource(auth, "batch", id);
  if (resource instanceof Response) return resource;
  const connection = await asyncResourceConnection(resource);
  if (connection instanceof Response) return connection;
  if (action === "delete" && resource.provider !== OPENROUTER && resource.provider !== NANOGPT_PAYG) {
    return asyncError(405, "This provider does not support deleting Batch jobs.");
  }
  if (action === "cancel" && resource.provider === SAIL) return asyncError(405, "Sail does not support cancelling batches.");
  if (action === "results" && resource.provider === OPENROUTER) return readBatchResults(request, connection, resource, null, auth.key);
  const value = await getNativeBatch(request, connection, resource, action);
  if (action === "delete" && (!(value instanceof Response) || value.status === 204)) {
    await deleteAsyncResource(auth, "batch", id);
    return asyncJson({ id, object: "batch.deleted", deleted: true });
  }
  if (value instanceof Response) return value;
  if (action === "results") return readBatchResults(request, connection, resource, value, auth.key);
  return asyncJson(publicBatch(resource, value));
}

function listTime(params, name) {
  if (!params.has(name)) return undefined;
  const value = params.get(name);
  const timestamp = /^\d+$/.test(value) ? Number(value) : Date.parse(value) / 1000;
  return Number.isFinite(timestamp) ? timestamp : null;
}

export async function handleBatchList(request) {
  const auth = await authenticateAsync(request);
  if (auth instanceof Response) return auth;
  const params = new URL(request.url).searchParams;
  const limit = params.get("limit") ?? "20";
  const status = params.getAll("status");
  const since = listTime(params, "created_after");
  const until = listTime(params, "created_before");
  if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100 || since === null || until === null ||
      status.some((value) => !BATCH_STATUSES.has(value))) return badRequest("Invalid Batch list filters or pagination.");
  const rows = await listAsyncResources(auth, "batch");
  const after = params.get("after");
  const offset = after === null ? 0 : rows.findIndex((row) => row.id === after) + 1;
  if (after !== null && offset === 0) return badRequest("Invalid list cursor.");
  const data = [];
  let hasMore = false;
  for (let i = offset; i < rows.length; i++) {
    const row = rows[i];
    const connection = await asyncResourceConnection(row);
    if (connection instanceof Response) continue;
    const result = await getNativeBatch(request, connection, row);
    if (result instanceof Response) {
      if (result.status === 404 || result.status === 410) continue;
      return result;
    }
    const item = publicBatch(row, result);
    if ((since !== undefined && !(item.created_at > since)) || (until !== undefined && !(item.created_at < until)) ||
        (status.length && !status.includes(item.status))) continue;
    if (data.length === Number(limit)) { hasMore = true; break; }
    data.push(item);
  }
  return asyncJson({ object: "list", data, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null, has_more: hasMore });
}
