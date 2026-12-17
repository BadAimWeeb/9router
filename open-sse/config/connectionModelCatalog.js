// Model catalogs loaded through a saved API-key connection, not the public
// Suggested Models proxy. The registry supplies each provider's fixed URL.
export const CONNECTION_MODEL_CATALOG_PROVIDERS = [
  "agnes", "bai", "bazaarlink", "dahl", "deeprelay", "llm7", "opendesign-go",
  "perplexity-agent", "synthetic", "tokenharbor", "tokenrouter", "venice", "vercel-ai-gateway",
];

const DEEPRELAY_PREFIX = "deeprelay/";

export function deepRelayModelId(id) {
  return id.replace(/^(?:deeprelay|dr|relay)\//, "");
}

export function deepRelayUpstreamId(id) {
  return DEEPRELAY_PREFIX + deepRelayModelId(id);
}
