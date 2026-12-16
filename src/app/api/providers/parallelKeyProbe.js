import { parallelListRequest } from "open-sse/handlers/parallelMcp.js";
import { requestWeb } from "open-sse/handlers/web/request.js";

export async function probeParallelApiKey(apiKey, proxyOptions) {
  if (typeof apiKey !== "string" || !apiKey.trim()) return { valid: false, error: "API key required" };
  const { url, init } = parallelListRequest(apiKey);
  const response = await requestWeb(url, init, { proxyOptions, timeoutMs: 8000 }, "mcp");
  if (!response.success) {
    const error = [401, 403].includes(response.status) ? "Invalid API key" : response.error;
    return { valid: false, error };
  }

  // Anonymous tools/list also succeeds. Check for an authenticated-only tool without invoking it.
  const tools = response.data.result?.tools;
  if (response.data.error || !Array.isArray(tools)) {
    return { valid: false, error: "Could not verify Parallel API key" };
  }
  const valid = tools.some(tool => tool?.name === "web_research");
  return { valid, error: valid ? null : "Parallel did not grant authenticated access" };
}
