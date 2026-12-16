import parallel from "../providers/registry/parallel.js";
import { requestWeb } from "./web/request.js";

// Parallel advertises the stateless MCP revision via server/discover. One
// Streamable HTTP POST per tool, with no handshake or cross-request session.
const PROTOCOL_VERSION = "2026-07-28";
const REQUEST_ID = 1;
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
  if (!result.success) return result.status === 429 ? { ...result, error: RATE_LIMIT } : result;
  const rpc = result.data;
  if (rpc.error || rpc.result?.isError) {
    const code = rpc.error?.code;
    const blocks = rpc.result?.content;
    const message = rpc.error?.message || (Array.isArray(blocks) && blocks.find(block => block?.type === "text")?.text);
    if (code === 429 || /\b429\b|rate[ _-]?limit|too many requests|quota exceeded/i.test(message)) return failure(429, RATE_LIMIT);
    if (code === -32602) return failure(400, "Parallel rejected the tool arguments");
    return failure(502, "Parallel MCP tool failed");
  }
  const data = rpc.result && toolData(rpc.result, accepts);
  if (!data) return failure(502, "Invalid Parallel tool response");
  return { success: true, data };
}
