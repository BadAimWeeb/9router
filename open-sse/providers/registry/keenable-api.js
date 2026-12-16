import keenable from "./keenable.js";

const keyedAccess = {
  authType: "apikey",
  authHeader: "x-api-key",
  costPerQuery: 0.004,
  freeMonthlyQuota: 100000,
};

export default {
  id: "keenable-api",
  alias: "keenable-api",
  display: {
    ...keenable.display,
    name: "Keenable API",
    notice: {
      apiKeyUrl: "https://docs.keenable.ai/api-keys",
      text: "Search and fetch share up to 100,000 free requests per organization each month. Some accounts receive 1,000. Additional calls use prepaid credits.",
    },
  },
  category: "apikey",
  authType: "apikey",
  serviceKinds: keenable.serviceKinds,
  searchConfig: {
    ...keenable.searchConfig,
    ...keyedAccess,
    baseUrl: "https://api.keenable.ai/v1/search",
    validateUrl: "https://api.keenable.ai/v1/auth/user",
    validateMethod: "GET",
  },
  fetchConfig: {
    ...keenable.fetchConfig,
    ...keyedAccess,
    baseUrl: "https://api.keenable.ai/v1/fetch",
  },
};
