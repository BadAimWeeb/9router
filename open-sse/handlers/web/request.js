import { proxyAwareFetch } from "../../utils/proxyFetch.js";

const REQUEST_ID = 1;
// Full pages may appear twice (structuredContent and its JSON text equivalent).
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

function parseEvent(event) {
  const data = event.split(/\r\n|\r|\n/).filter(line => line.startsWith("data:"))
    .map(line => line.slice(5).trimStart()).join("\n");
  if (!data || data === "[DONE]") return;
  const message = JSON.parse(data);
  if (message?.id === REQUEST_ID) return message;
}

// A POST can return JSON or notifications followed by the final SSE event.
// Stop at our response, even if the server keeps the connection open.
async function readResponse(response, format) {
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const sse = format === "mcp" && type === "text/event-stream";
  if (!response.body || (!sse && format !== "text" && type !== "application/json" && !type?.endsWith("+json"))) {
    await response.body?.cancel();
    return null;
  }
  const decoder = new TextDecoder();
  const separator = /\r\n\r\n|\n\n|\r\r/g;
  let bytes = 0;
  let buffer = "";
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) throw new RangeError("Web response too large");
    // A delimiter can straddle chunks; don't rescan a long page from the start.
    separator.lastIndex = Math.max(0, buffer.length - 3);
    buffer += decoder.decode(chunk, { stream: true });
    if (!sse) continue;
    let match;
    while ((match = separator.exec(buffer))) {
      const message = parseEvent(buffer.slice(0, match.index));
      if (message) return message;
      buffer = buffer.slice(separator.lastIndex);
      separator.lastIndex = 0;
    }
  }
  buffer += decoder.decode();
  if (format === "text") return buffer;
  return sse ? parseEvent(buffer) : JSON.parse(buffer);
}

function failure(status, error) {
  return { success: false, status, error };
}

// Never replay requests or include upstream bodies (which can contain secrets) in errors.
export async function requestWeb(url, init, { timeoutMs = 15000, signal, proxyOptions }, format = "json") {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  try {
    combined.throwIfAborted();
    const response = await proxyAwareFetch(url, { ...init, signal: combined, redirect: "error", noReplay: true }, proxyOptions);
    if (!response.ok) {
      await response.body?.cancel();
      const status = response.status >= 400 ? response.status : 502;
      const result = failure(status, `Web provider returned HTTP ${status}`);
      const retryAfter = response.headers.get("retry-after");
      if (retryAfter && (/^\d+$/.test(retryAfter) || Number.isFinite(Date.parse(retryAfter)))) result.retryAfter = retryAfter;
      return result;
    }
    const data = await readResponse(response, format);
    if (data == null || (format === "mcp" && (data.jsonrpc !== "2.0" || data.id !== REQUEST_ID))) {
      return failure(502, "Invalid web provider response");
    }
    return { success: true, data };
  } catch (err) {
    if (signal?.aborted) return failure(499, "Web request cancelled");
    if (deadline.signal.aborted) return failure(504, "Web request timed out");
    if (err instanceof RangeError) return failure(502, "Web provider response too large");
    return failure(502, "Web provider request failed or returned an invalid response");
  } finally {
    clearTimeout(timer);
  }
}
