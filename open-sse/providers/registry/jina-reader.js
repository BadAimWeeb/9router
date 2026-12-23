export default {
  id: "jina-reader",
  alias: "jina-reader",
  display: {
    name: "Jina Reader",
    icon: "menu_book",
    color: "#000000",
    textIcon: "JR",
    website: "https://jina.ai/reader",
    notice: {
      text: "New Jina keys receive a one-time token grant, shared between Reader and Search. Search costs at least 10,000 tokens per request.",
      apiKeyUrl: "https://jina.ai/?sui=apikey"
    }
  },
  category: "apikey",
  authType: "apikey",
  serviceKinds: [
    "webFetch",
    "webSearch"
  ],
  searchConfig: {
    baseUrl: "https://s.jina.ai/",
    method: "POST",
    validateUrl: "https://api.jina.ai/v1/batches?limit=1",
    validateMethod: "GET",
    authType: "apikey",
    authHeader: "bearer",
    searchTypes: [
      "web",
      "news"
    ],
    params: ["query", "search_type", "max_results", "offset", "country", "language", "domain_filter"],
    defaultMaxResults: 5,
    maxMaxResults: 20,
    timeoutMs: 20000,
    cacheTTLMs: 300000
  },
  fetchConfig: {
    baseUrl: "https://r.jina.ai",
    method: "GET",
    authType: "apikey",
    authHeader: "bearer",
    costPerQuery: 0,
    formats: [
      "markdown",
      "text",
      "html"
    ],
    maxCharacters: 200000,
    timeoutMs: 30000
  }
};
