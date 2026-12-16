import jina from "./jina-reader.js";

const reader = {
  id: "jina-reader-free",
  alias: "jina-reader-free",
  display: {
    ...jina.display,
    name: "Jina Reader (anonymous)",
    notice: { text: "Fetch public pages without a Jina key. Shared limit of 20 requests per minute per IP. Search requires a key on Jina Reader." },
  },
  category: "freeTier",
  authType: "none",
  noAuth: true,
  serviceKinds: ["webFetch"],
  fetchConfig: {
    ...jina.fetchConfig,
    baseUrl: "https://r.jina.ai/",
    authType: "none",
    authHeader: "none",
  },
};

export default reader;
