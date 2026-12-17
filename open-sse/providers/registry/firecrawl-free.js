import firecrawl from "./firecrawl.js";

const anonymous = { authType: "none", authHeader: "none", costPerQuery: 0 };
const free = {
  id: "firecrawl-free",
  alias: "firecrawl-free",
  display: {
    ...firecrawl.display,
    name: "Firecrawl (anonymous)",
    notice: { text: "No account required. Daily per-IP request and credit limits vary. This option never uses a connected Firecrawl key." },
  },
  category: "freeTier",
  authType: "none",
  noAuth: true,
  serviceKinds: ["webSearch", "webFetch"],
  searchConfig: {
    ...anonymous,
    baseUrl: firecrawl.searchConfig.baseUrl,
    method: "POST",
    searchTypes: firecrawl.searchConfig.searchTypes,
    params: firecrawl.searchConfig.params,
    defaultMaxResults: 5,
    maxMaxResults: 100,
    timeoutMs: 15000,
  },
  fetchConfig: {
    ...anonymous,
    baseUrl: firecrawl.fetchConfig.baseUrl,
    method: "POST",
    formats: firecrawl.fetchConfig.formats,
    maxCharacters: firecrawl.fetchConfig.maxCharacters,
    timeoutMs: 30000,
  },
};

export default free;
