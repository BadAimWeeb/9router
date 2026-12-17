export default {
  id: "firecrawl",
  alias: "firecrawl",
  display: {
    name: "Firecrawl",
    icon: "local_fire_department",
    color: "#F59E0B",
    textIcon: "FC",
    website: "https://firecrawl.dev",
    notice: {
      text: "Free keys include 1,000 credits per month. Search uses two credits per ten results; scraping costs one credit per page.",
      apiKeyUrl: "https://www.firecrawl.dev/app/api-keys"
    }
  },
  category: "apikey",
  authType: "apikey",
  serviceKinds: [
    "webSearch",
    "webFetch",
    "parse"
  ],
  models: [{ id: "parse", name: "Firecrawl Parse", kind: "parse" }],
  parseConfig: { baseUrl: "https://api.firecrawl.dev/v2/parse", urlEndpoint: "https://api.firecrawl.dev/v2/scrape", authHeader: "bearer", timeoutMs: 120000 },
  searchConfig: {
    baseUrl: "https://api.firecrawl.dev/v2/search",
    method: "POST",
    validateUrl: "https://api.firecrawl.dev/v2/team/credit-usage",
    validateMethod: "GET",
    authType: "apikey",
    authHeader: "bearer",
    freeMonthlyQuota: 1000,
    searchTypes: ["web", "news"],
    params: ["query", "search_type", "max_results", "offset", "country"],
    defaultMaxResults: 5,
    maxMaxResults: 100,
    timeoutMs: 15000,
  },
  fetchConfig: {
    baseUrl: "https://api.firecrawl.dev/v2/scrape",
    method: "POST",
    authType: "apikey",
    authHeader: "bearer",
    costPerQuery: 0.002,
    freeMonthlyQuota: 1000,
    formats: [
      "markdown",
      "html"
    ],
    maxCharacters: 200000,
    timeoutMs: 30000
  }
};
