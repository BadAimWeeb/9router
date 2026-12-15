const subscriptionBase = "https://api.nano-gpt.com/api/subscription/v1";

export default {
  id: "nanogpt",
  alias: "nanogpt",
  category: "apikey",
  authType: "apikey",
  display: {
    name: "NanoGPT Pro",
    icon: "hub",
    color: "#078A90",
    textIcon: "NG",
    website: "https://nano-gpt.com/",
    notice: {
      text: "Use an active NanoGPT Pro subscription and set the API key’s Billing mode to Subscription only. Pro includes 60M input-token units per week. Some models count double; paid models and add-ons are not supported.",
      apiKeyUrl: "https://nano-gpt.com/api/keys",
    },
  },
  transport: {
    baseUrl: `${subscriptionBase}/chat/completions`,
    modelsUrl: `${subscriptionBase}/models?detailed=true`,
    validateUrl: "https://api.nano-gpt.com/api/v1/api-keys/current",
    usage: { url: `${subscriptionBase}/usage` },
  },
  // Only the subscription catalog can authorize a chat model. No static fallback.
  models: [],
  features: { usage: true, usageApikey: true },
};
