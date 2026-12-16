// https://sofya.co/docs — snippets and single-page fetches each cost one credit.
const access = {
  method: "POST",
  authType: "apikey",
  authHeader: "bearer",
  costPerQuery: 0.0025,
  freeMonthlyQuota: 2000,
};

export default {
  id: "sofya",
  alias: "sofya",
  display: {
    name: "Sofya",
    icon: "travel_explore",
    color: "#3A4A7A",
    textIcon: "SO",
    website: "https://sofya.co",
    notice: {
      apiKeyUrl: "https://sofya.co/dashboard",
      text: "Sign up with a GitHub account at least one year old for 2,000 free credits every 30 days. Email signup and linking GitHub later do not qualify. Search and fetch share this allowance, then use purchased credits.",
    },
  },
  category: "apikey",
  authType: "apikey",
  serviceKinds: ["webSearch", "webFetch"],
  searchConfig: {
    ...access,
    baseUrl: "https://sofya.co/v1/search",
    validateUrl: "https://sofya.co/v1/billing/balance",
    validateMethod: "GET",
    searchTypes: ["web", "news"],
    params: ["query", "search_type", "max_results", "offset"],
    defaultMaxResults: 10,
    maxMaxResults: 20,
    timeoutMs: 15000,
  },
  fetchConfig: {
    ...access,
    baseUrl: "https://sofya.co/v1/fetch",
    formats: ["markdown"],
    maxCharacters: 100000,
    timeoutMs: 60000,
  },
};
