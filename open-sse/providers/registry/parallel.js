// Anonymous MCP only. Supplying Parallel credentials changes the billing model.
const mcp = {
  baseUrl: "https://mcp.parallel.ai/mcp",
  method: "POST",
  mode: "MCP",
  authType: "none",
  authHeader: "none",
  costPerQuery: 0,
};

const parallel = {
  id: "parallel",
  alias: "parallel",
  display: {
    name: "Parallel",
    icon: "travel_explore",
    color: "#FF5B22",
    textIcon: "PA",
    website: "https://parallel.ai/mcp",
    kindNotice: { systemone: "Web-grounded decisions. State and questions go to Parallel and may inform web searches. Avoid private data. Use noul, choice or score questions." },
    notice: { text: "Free anonymous MCP access. No Parallel account or API key required. Rate limits apply; 9Router never switches to a paid Parallel API." },
  },
  category: "free",
  authType: "none",
  noAuth: true,
  serviceKinds: ["webSearch", "webFetch", "systemone"],
  models: [{ id: "web-decisions", name: "Parallel Web Decisions", kind: "systemone", payloadShape: "questions",
    capabilities: { search: true, citations: true, tools: false, contextWindow: 32000 },
    params: ["state", "questions", "advanced_settings"] }],
  systemoneConfig: { ...mcp, timeoutMs: 60000 },
  searchConfig: {
    ...mcp,
    searchTypes: ["web", "images", "verticals", "vertical"],
    modes: { web: ["fast"], images: ["fast"] },
    params: ["query", "search_type", "mode", "max_results", "offset", "vertical_id", "arguments"],
    defaultMaxResults: 5,
    maxMaxResults: 10,
    timeoutMs: 15000,
  },
  fetchConfig: {
    ...mcp,
    formats: ["markdown"],
    timeoutMs: 30000,
  },
};

export default parallel;
