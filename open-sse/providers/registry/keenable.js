const publicAccess = {
  method: "POST",
  authType: "none",
  authHeader: "none",
  costPerQuery: 0,
};

export default {
  id: "keenable",
  alias: "keenable",
  display: {
    name: "Keenable",
    icon: "travel_explore",
    color: "#2263E5",
    textIcon: "KE",
    website: "https://keenable.ai",
    notice: { text: "Free without an account. Search and fetch share a per-IP limit. Some sites require Keenable API access." },
  },
  category: "freeTier",
  authType: "none",
  noAuth: true,
  serviceKinds: ["webSearch", "webFetch"],
  searchConfig: {
    ...publicAccess,
    baseUrl: "https://api.keenable.ai/v1/search/public",
    searchTypes: ["web"],
    params: ["query", "search_type", "max_results", "offset"],
    defaultMaxResults: 5,
    maxMaxResults: 50,
    timeoutMs: 15000,
  },
  fetchConfig: {
    ...publicAccess,
    baseUrl: "https://api.keenable.ai/v1/fetch/public",
    formats: ["markdown"],
    maxCharacters: 50000,
    timeoutMs: 30000,
  },
};
