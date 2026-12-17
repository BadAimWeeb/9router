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
      text: "Use an active NanoGPT Pro subscription and set the API key’s Billing mode to Subscription only. Pro includes 60M input-token units per week, 100 images per day on 4 image models, and 12 decision models. Some models count double; paid models, embeddings, audio, video and batches are not supported.",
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
  // Pro includes images (daily allowance) and 12 decision models. Embeddings,
  // audio, video and batches are balance-only: use NanoGPT Pay-As-You-Go.
  serviceKinds: ["llm", "image", "systemone"],
  // The subscription base has no image or decision route (404
  // route_not_available). The general route bills by key policy, so dispatch
  // requires a Subscription-only key and a model from the subscription list.
  imageConfig: {
    baseUrl: "https://api.nano-gpt.com/api/v1/images/generations",
    modelsUrl: `${subscriptionBase}/image-models`,
  },
  systemoneConfig: {
    baseUrl: "https://api.nano-gpt.com/api/v1/decisions",
    modelsUrl: `${subscriptionBase}/models?detailed=true&output_modalities=decisions`,
  },
};
