import parallel from "./parallel.js";

export default {
  id: "parallel-api",
  alias: "parallel-api",
  display: {
    name: "Parallel API",
    icon: parallel.display.icon,
    color: parallel.display.color,
    textIcon: "PA",
    website: parallel.display.website,
    notice: {
      apiKeyUrl: "https://platform.parallel.ai",
      text: "Uses your Parallel account. Web and image searches default to fast. Other modes and vertical searches may cost more. Choose Parallel instead for anonymous access.",
    },
  },
  category: "apikey",
  authType: "apikey",
  serviceKinds: ["webSearch"],
  searchConfig: {
    ...parallel.searchConfig,
    authType: "apikey",
    authHeader: "Authorization",
    costPerQuery: null,
    modes: { web: ["turbo", "fast", "basic", "advanced"], images: ["fast", "advanced"] },
  },
};
