export default {
  id: "tokenharbor",
  priority: 120,
  alias: "tokenharbor",
  aliases: [
    "th",
    "thh",
  ],
  uiAlias: "tokenharbor",
  display: {
    name: "Token Harbor",
    icon: "anchor",
    color: "#0F766E",
    textIcon: "TH",
    website: "https://tokenharbor.ai",
    notice: {
      text: "Token Harbor supports Chat Completions, Anthropic Messages, and Responses. Models are fetched live using your key. Quota Tracker shows the weekly Pass and free-model allowances; wallet balance stays in the Token Harbor dashboard.",
      apiKeyUrl: "https://tokenharbor.ai/dashboard",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    // Chat Completions resolves thinking format from the model family.
    baseUrl: "https://tokenharbor.ai/v1/chat/completions",
    validateUrl: "https://tokenharbor.ai/v1/models",
    usage: { url: "https://tokenharbor.ai/api/cli/free-tier" },
    retry: {
      429: 2,
    },
  },
  transports: [
    { format: "openai", baseUrl: "https://tokenharbor.ai/v1/chat/completions", auth: { combined: true, header: "Authorization", scheme: "bearer" } },
    { format: "claude", baseUrl: "https://tokenharbor.ai/v1/messages", auth: { combined: true, header: "x-api-key", scheme: "raw", anthropicVersion: true } },
    { format: "openai-responses", baseUrl: "https://tokenharbor.ai/v1/responses", auth: { combined: true, header: "Authorization", scheme: "bearer" }, thinkingFormat: "openai-responses" },
  ],
  // The authenticated catalog rotates (especially the :free set). Keep only
  // a small offline fallback; passthrough still accepts other upstream IDs.
  models: [
    { id: "claude-opus-5.5", name: "Claude Opus 5.5" },
    { id: "claude-sonnet-5", name: "Claude Sonnet 5" },
    { id: "gpt-6-astra", name: "GPT-6 Astra" },
    { id: "gpt-6-sol", name: "GPT-6 Sol" },
    { id: "deepseek-v4.1-flash:free", name: "DeepSeek V4.1 Flash (Free)" },
    { id: "grok-4.7", name: "Grok 4.7" },
  ],
  passthroughModels: true,
  serviceKinds: ["llm", "image"],
  imageConfig: { baseUrl: "https://tokenharbor.ai/v1/images/generations" },
  features: { usage: true, usageApikey: true },
};
