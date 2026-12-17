const base = "https://api.nano-gpt.com/api/v1";

export default {
  id: "nanogpt-payg",
  alias: "nanogpt-payg",
  category: "apikey",
  authType: "apikey",
  display: {
    name: "NanoGPT Pay-As-You-Go",
    icon: "hub",
    color: "#078A90",
    textIcon: "NG",
    website: "https://nano-gpt.com/",
    notice: {
      text: "Every chat and model test here uses your balance, even for models included in Pro. Enable paid models on API in NanoGPT and use a Pay-as-you-go only or Subscription first key. For subscription quota instead, connect NanoGPT Pro separately.",
      apiKeyUrl: "https://nano-gpt.com/api/keys",
    },
  },
  transport: {
    baseUrl: `${base}/chat/completions`,
    // Responses is PAYG-only: /api/subscription/v1/responses returns 404.
    responsesUrl: `${base}/responses`,
    // /paid/v1/models excludes subscription models that can also be purchased.
    modelsUrl: `${base}/models?detailed=true`,
    validateUrl: `${base}/api-keys/current`,
    usage: { url: "https://api.nano-gpt.com/api/check-balance" },
  },
  models: [],
  features: { usage: true, usageApikey: true },
};
