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
    notice: { text: "Free anonymous MCP access. No Parallel account or API key required. Rate limits apply; 9Router never switches to a paid Parallel API." },
  },
  category: "freeTier",
  authType: "none",
  noAuth: true,
  serviceKinds: ["webSearch", "webFetch"],
  searchConfig: {
    ...mcp,
    searchTypes: ["web"],
    params: ["query", "search_type", "max_results", "offset"],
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
