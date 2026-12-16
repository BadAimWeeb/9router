import { asyncError, asyncJson, requestAsyncUpstream } from "../services/asyncProvider.js";
import { debitBatchPage } from "../services/asyncUsage.js";

const MAX_PAGE_ROWS = 1000;
const DEFAULT_PAGE_ROWS = 100;
const MAX_OPENAI_ROWS = 50_000;
const MAX_LINE_BYTES = 32 * 1024 * 1024;
const MAX_PAGE_BYTES = 32 * 1024 * 1024;
const FILE_ID = /^[a-z0-9_-]{1,256}$/i;
const TERMINAL = new Set(["completed", "failed", "expired", "cancelled"]);
const INVALID_UPSTREAM = "The upstream provider returned invalid batch results.";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validOpaqueCursor = (value) => typeof value === "string" && value.length > 0 && value.length <= 128;
const invalidPagination = () => asyncError(400, "Invalid batch results pagination.");
const invalidUpstream = () => asyncError(502, INVALID_UPSTREAM);

function normalizeRow(row) {
  if (!isObject(row) || typeof row.custom_id !== "string" || !row.custom_id.length) return null;
  const { response, error } = row;
  if (response != null && (!isObject(response) || !Number.isInteger(response.status_code) ||
      response.status_code < 100 || response.status_code > 599 || !Object.hasOwn(response, "body"))) return null;
  if (error != null && !isObject(error)) return null;
  return {
    custom_id: row.custom_id,
    response: response == null ? null : { status_code: response.status_code, body: response.body },
    error: error ?? null,
  };
}

function resultPage(data, nextCursor = null, status = 200) {
  return asyncJson({ object: "list", data, next_cursor: nextCursor, has_more: nextCursor !== null }, status);
}

async function readOpenRouterResults(request, connection, resource, limit, cursor, key) {
  const params = new URLSearchParams();
  if (limit !== undefined) params.set("limit", String(limit));
  if (cursor !== null) params.set("cursor", cursor);
  const path = `/batches/${encodeURIComponent(resource.upstreamId)}/results${params.size ? `?${params}` : ""}`;
  const upstream = await requestAsyncUpstream(request, connection, path);
  if (!upstream.ok) return upstream;
  const value = await upstream.json().catch(() => null);
  if (!Array.isArray(value?.data) || value.data.length > (limit ?? MAX_PAGE_ROWS) ||
      typeof value.has_more !== "boolean" || (value.has_more ? !validOpaqueCursor(value.next_cursor) : value.next_cursor !== null)) {
    return invalidUpstream();
  }
  const data = [];
  for (const row of value.data) {
    const normalized = normalizeRow(row);
    if (!normalized) return invalidUpstream();
    data.push(normalized);
  }
  await debitBatchPage(key, resource, data);
  return resultPage(data, value.next_cursor, upstream.status);
}

// Both files share one row position. Skip prefixes as bytes, decoding only the
// requested page; stop as soon as the next row will not fit.
async function scanResultFile(body, signal, page) {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let exhausted = false;
  let line = "";
  let lineBytes = 0;

  function finishLine() {
    if (!lineBytes) throw new Error(INVALID_UPSTREAM);
    if (page.position >= page.offset) {
      const row = normalizeRow(JSON.parse(line));
      if (!row) throw new Error(INVALID_UPSTREAM);
      page.data.push(row);
      page.bytes += lineBytes;
      line = "";
    }
    page.position++;
    lineBytes = 0;
  }

  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        exhausted = true;
        if (lineBytes) {
          if (page.position >= page.offset) line += decoder.decode();
          finishLine();
        }
        return false;
      }
      for (let start = 0; start < value.length;) {
        if (page.position >= MAX_OPENAI_ROWS) throw new Error(INVALID_UPSTREAM);
        const include = page.position >= page.offset;
        if (include && page.data.length === page.limit) return true;
        const newline = value.indexOf(10, start);
        const end = newline === -1 ? value.length : newline;
        lineBytes += end - start;
        if (include && page.data.length && page.bytes + lineBytes > MAX_PAGE_BYTES) return true;
        if (lineBytes > MAX_LINE_BYTES) throw new Error(INVALID_UPSTREAM);
        if (include) line += decoder.decode(value.subarray(start, end), { stream: newline === -1 });
        if (newline !== -1) finishLine();
        start = end + 1;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!exhausted) cancel();
    reader.releaseLock();
  }
}

async function readOpenAiResults(request, connection, batch, limit, offset, resource, key) {
  const fileIds = [batch.output_file_id, batch.error_file_id].filter((id) => id != null);
  if (fileIds.some((id) => typeof id !== "string" || !FILE_ID.test(id))) return invalidUpstream();
  if (!fileIds.length && !TERMINAL.has(batch.status)) return asyncError(409, "Batch results are not ready yet.");

  const page = { offset, limit, data: [], position: 0, bytes: 0 };
  for (const id of fileIds) {
    const upstream = await requestAsyncUpstream(request, connection, `/files/${encodeURIComponent(id)}/content`);
    if (!upstream.ok) return upstream;
    if (!upstream.body) return invalidUpstream();
    let hasMore;
    try {
      hasMore = await scanResultFile(upstream.body, request.signal, page);
    } catch {
      return invalidUpstream();
    }
    if (hasMore) {
      await debitBatchPage(key, resource, page.data);
      return resultPage(page.data, String(page.position));
    }
  }
  await debitBatchPage(key, resource, page.data);
  return resultPage(page.data);
}

async function readSailResults(request, connection, resource, batch, limit, offset, key) {
  if (batch.status !== "completed") return asyncError(409, "Batch results are not ready yet.");
  const inline = Array.isArray(batch.results);
  if (!inline && !isObject(batch.request_status)) return invalidUpstream();
  // Sail omits inline responses for oversized batches. Use stable IDs across polls.
  const rows = inline ? batch.results : Object.keys(batch.request_status).sort();
  const data = [];
  let bytes = 0;
  for (let i = offset; i < rows.length && data.length < limit; i++) {
    let item = rows[i];
    if (!inline) {
      if (!item || item === "." || item === "..") return invalidUpstream();
      const status = batch.request_status[item]?.status;
      if (status === "COMPLETED") {
        const path = `/batches/${encodeURIComponent(resource.upstreamId)}/${encodeURIComponent(item)}`;
        const result = await requestAsyncUpstream(request, connection, path);
        if (!result.ok) return result;
        const body = await result.json().catch(() => null);
        if (!isObject(body)) return invalidUpstream();
        item = { custom_id: item, response: { status_code: 200, body } };
      } else {
        item = { custom_id: item, error: { message: status || "Request failed" } };
      }
    }
    const row = normalizeRow(item);
    if (!row) return invalidUpstream();
    bytes += Buffer.byteLength(JSON.stringify(row));
    if (bytes > MAX_PAGE_BYTES) {
      if (!data.length) return asyncError(413, "This result exceeds the page size limit.");
      break;
    }
    data.push(row);
  }
  await debitBatchPage(key, resource, data);
  const next = offset + data.length;
  return resultPage(data, next < rows.length ? String(next) : null);
}

export async function readBatchResults(request, connection, resource, batch, key) {
  const params = new URL(request.url).searchParams;
  const rawLimit = params.get("limit");
  const limit = rawLimit === null ? undefined : Number(rawLimit);
  if (rawLimit !== null && (!/^\d{1,10}$/.test(rawLimit) || limit < 1 || limit > MAX_PAGE_ROWS)) return invalidPagination();
  const cursor = params.get("cursor");
  if (resource.provider === "openrouter") {
    if (cursor !== null && !validOpaqueCursor(cursor)) return invalidPagination();
    return readOpenRouterResults(request, connection, resource, limit, cursor, key);
  }
  const offset = cursor === null ? 0 : Number(cursor);
  if (cursor !== null && (!/^\d{1,5}$/.test(cursor) || offset > MAX_OPENAI_ROWS)) return invalidPagination();
  if (resource.provider === "sail") return readSailResults(request, connection, resource, batch, limit ?? DEFAULT_PAGE_ROWS, offset, key);
  return readOpenAiResults(request, connection, batch, limit ?? DEFAULT_PAGE_ROWS, offset, resource, key);
}
