import parallel from "../providers/registry/parallel.js";
import { requestWeb } from "./web/request.js";

// Parallel advertises the stateless MCP revision via server/discover. One
// Streamable HTTP POST per tool, with no handshake or cross-request session.
const PROTOCOL_VERSION = "2026-07-28";
const REQUEST_ID = 1;
const RATE_LIMIT = "Parallel anonymous rate limit reached. Wait before retrying.";
const PAID_RATE_LIMIT = "Parallel account rate limit reached. Wait before retrying.";

export function parallelListRequest(apiKey) {
  return parallelRequest("tools/list", {}, apiKey);
}

export function parallelToolRequest(name, args, apiKey, mode) {
  const request = parallelRequest("tools/call", { name, arguments: args }, apiKey);
  if (apiKey && name === "web_search" && mode) {
    request.init.headers["x-parallel-mcp-config"] = JSON.stringify({ web_search: { override: { mode } } });
  }
  return request;
}

function parallelRequest(method, params, apiKey) {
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
        "Mcp-Method": method,
        ...(params.name && { "Mcp-Name": params.name }),
        ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: REQUEST_ID, method,
        params: {
          ...params,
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

function toolData(result, accepts) {
  if (result.structuredContent != null) return accepts(result.structuredContent) ? result.structuredContent : null;
  if (!Array.isArray(result.content)) return null;
  for (const block of result.content || []) {
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    try {
      const data = JSON.parse(block.text);
      if (accepts(data)) return data;
    } catch { /* A human-readable status block can precede the JSON block. */ }
  }
}

// Tool errors can contain page content, the original query or a login link.
// Only surface local diagnostics, never the raw error or proxy credentials.
function failure(status, error) {
  return { success: false, status, error };
}

export async function callParallelTool({ url, init }, options, accepts = data => Array.isArray(data?.results)) {
  const result = await requestWeb(url, init, options, "mcp");
  const rateLimit = init.headers.Authorization ? PAID_RATE_LIMIT : RATE_LIMIT;
  if (!result.success) return result.status === 429 ? { ...result, error: rateLimit } : result;
  const rpc = result.data;
  if (rpc.error || rpc.result?.isError) {
    const code = rpc.error?.code;
    const blocks = rpc.result?.content;
    const message = rpc.error?.message || (Array.isArray(blocks) && blocks.find(block => block?.type === "text")?.text);
    if (code === 429 || /\b429\b|rate[ _-]?limit|too many requests|quota exceeded/i.test(message)) return failure(429, rateLimit);
    if (/needs a Parallel account/i.test(message)) return failure(400, "This option requires an authenticated Parallel API connection");
    if (/Unknown vertical/i.test(message)) return failure(400, "Unknown vertical. Use search_type 'verticals' to discover available IDs");
    if (code === -32602 || /Invalid arguments|validation error/i.test(message)) return failure(400, "Parallel rejected the tool arguments. Check the input schema");
    return failure(502, "Parallel MCP tool failed");
  }
  const data = rpc.result && toolData(rpc.result, accepts);
  if (!data) return failure(502, "Invalid Parallel tool response");
  return { success: true, data, usage: rpc.result._meta?.["parallel/usage"] };
}
