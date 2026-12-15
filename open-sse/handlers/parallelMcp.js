import parallel from "../providers/registry/parallel.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";

// Parallel advertises the stateless MCP revision via server/discover. One
// Streamable HTTP POST per tool, with no handshake or cross-request session.
const PROTOCOL_VERSION = "2026-07-28";
const REQUEST_ID = 1;
// Full pages may appear twice (structuredContent and its JSON text equivalent).
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const RATE_LIMIT = "Parallel anonymous rate limit reached. Wait before retrying.";

export function parallelToolRequest(name, args) {
  return {
    url: parallel.searchConfig.baseUrl,
    init: {
      method: "POST",
      redirect: "error",
      noReplay: true,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: REQUEST_ID, method: "tools/call",
        params: {
          name, arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientInfo": { name: "9router", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    },
  };
}

function parseEvent(event) {
  const data = event.split(/\r\n|\r|\n/).filter(line => line.startsWith("data:"))
    .map(line => line.slice(5).trimStart()).join("\n");
  if (!data || data === "[DONE]") return;
  const message = JSON.parse(data);
  if (message?.id === REQUEST_ID) return message;
}

// A POST can return JSON or notifications followed by the final SSE event.
// Stop at our response, even if the server keeps the connection open.
async function readResponse(response) {
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const sse = type === "text/event-stream";
  if (!response.body || (!sse && type !== "application/json")) {
    await response.body?.cancel();
    return null;
  }
  const decoder = new TextDecoder();
  const separator = /\r\n\r\n|\n\n|\r\r/g;
  let bytes = 0;
  let buffer = "";
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) throw new RangeError("Parallel response too large");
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
  return sse ? parseEvent(buffer) : JSON.parse(buffer);
}

function toolData(result) {
  if (result.structuredContent != null) return result.structuredContent;
  for (const block of result.content || []) {
    if (block.type !== "text" || typeof block.text !== "string") continue;
    try {
      const data = JSON.parse(block.text);
      if (Array.isArray(data?.results)) return data;
    } catch { /* A human-readable status block can precede the JSON block. */ }
  }
}

// Tool errors can contain page content, the original query or a login link.
// Only surface local diagnostics, never the raw error or proxy credentials.
function failure(status, error) {
  return { success: false, status, error };
}

export async function callParallelTool({ url, init }, { timeoutMs, signal, proxyOptions }) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  try {
    combined.throwIfAborted();
    const response = await proxyAwareFetch(url, { ...init, signal: combined }, proxyOptions);
    if (!response.ok) {
      await response.body?.cancel();
      const status = response.status >= 400 ? response.status : 502;
      const result = failure(status, status === 429 ? RATE_LIMIT : `Parallel MCP returned HTTP ${status}`);
      const retryAfter = response.headers.get("retry-after");
      if (retryAfter && (/^\d+$/.test(retryAfter) || Number.isFinite(Date.parse(retryAfter)))) result.retryAfter = retryAfter;
      return result;
    }
    const rpc = await readResponse(response);
    if (rpc?.jsonrpc !== "2.0" || rpc.id !== REQUEST_ID) return failure(502, "Invalid Parallel MCP response");
    if (rpc.error || rpc.result?.isError) {
      const code = rpc.error?.code;
      const message = rpc.error?.message || rpc.result?.content?.find(block => block.type === "text")?.text;
      if (code === 429 || /\b429\b|rate[ _-]?limit|too many requests|quota exceeded/i.test(message)) return failure(429, RATE_LIMIT);
      if (code === -32602) return failure(400, "Parallel rejected the tool arguments");
      return failure(502, "Parallel MCP tool failed");
    }
    const data = rpc.result && toolData(rpc.result);
    if (!Array.isArray(data?.results)) return failure(502, "Invalid Parallel tool response");
    return { success: true, data };
  } catch (err) {
    if (signal?.aborted) return failure(499, "Parallel request cancelled");
    if (deadline.signal.aborted) return failure(504, "Parallel request timed out");
    if (err instanceof RangeError) return failure(502, "Parallel MCP response too large");
    return failure(502, "Parallel MCP request failed or returned an invalid response");
  } finally {
    clearTimeout(timer);
  }
}
