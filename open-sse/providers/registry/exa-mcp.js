const mcp = {
  baseUrl: "https://mcp.exa.ai/mcp",
  method: "POST",
  mode: "MCP",
  authType: "none",
  authHeader: "none",
  costPerQuery: 0,
};

export default {
  id: "exa-mcp",
  alias: "exa-mcp",
  display: {
    name: "Exa MCP",
    icon: "manage_search",
    color: "#2563EB",
    textIcon: "EX",
    website: "https://exa.ai/docs/reference/exa-mcp",
    notice: { text: "Free, rate-limited search and page fetching without an Exa API key. Each fetch reads up to 40,000 bytes in one request." },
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
    maxCharacters: 40000,
    timeoutMs: 30000,
  },
};
