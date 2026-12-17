// Embeddings provider adapter registry
import createOpenAIEmbeddingAdapter from "./openai.js";
import { deepRelayUpstreamId } from "../../config/connectionModelCatalog.js";
import gemini from "./gemini.js";
import github from "./github.js";
import openaiCompatNode from "./openaiCompatNode.js";
import selfhostedEmbedding from "./selfhostedEmbedding.js";
import ollamaLocal from "./ollamaLocal.js";
import voyage from "./voyage.js";
import cohere from "./cohere.js";
import pollinations from "./pollinations.js";
import inferenceNet from "./inferenceNet.js";
import createNanoGptEmbeddingAdapter from "./nanogpt.js";

const OPENAI_COMPAT_PROVIDERS = [
  "openai", "openrouter", "mistral", "fireworks",
  "together", "nebius", "nvidia", "jina-ai",
  "vercel-ai-gateway", "opencode-go", "opencode-zen",
];

const deepRelay = createOpenAIEmbeddingAdapter("deeprelay");

const ADAPTERS = {
  deeprelay: {
    ...deepRelay,
    buildBody: (model, options) => deepRelay.buildBody(deepRelayUpstreamId(model), options),
  },
  cohere,
  "inference-net": inferenceNet,
  pollinations,
  ...Object.fromEntries(OPENAI_COMPAT_PROVIDERS.map((id) => [id, createOpenAIEmbeddingAdapter(id)])),
  gemini,
  google_ai_studio: gemini,
  nanogpt: createNanoGptEmbeddingAdapter("nanogpt"),
  "nanogpt-payg": createNanoGptEmbeddingAdapter("nanogpt-payg"),
  github,
  // Self-hosted reads creds.providerSpecificData.baseUrl (one provider, many
  // servers) — but via its OWN adapter, not openaiCompatNode: that one falls back
  // to api.openai.com when no baseUrl is set, which under a provider called
  // "Self-hosted Embedding" means silently shipping the input and API key to
  // OpenAI. selfhostedEmbedding refuses instead.
  "selfhosted-embedding": selfhostedEmbedding,
  "ollama-local": ollamaLocal,
  "voyage-ai": voyage,
};

export function getEmbeddingAdapter(provider) {
  if (ADAPTERS[provider]) return ADAPTERS[provider];
  if (provider?.startsWith?.("openai-compatible-") || provider?.startsWith?.("custom-embedding-")) {
    return openaiCompatNode;
  }
  return null;
}
