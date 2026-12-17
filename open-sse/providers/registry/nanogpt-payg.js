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
      text: "Every request here uses your balance, including chat, images, embeddings, audio, video, decisions and batches, even for models included in Pro. Enable paid models on API in NanoGPT and use a Pay-as-you-go only or Subscription first key. For subscription quota instead, connect NanoGPT Pro separately.",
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
  serviceKinds: ["llm", "image", "embedding", "tts", "stt", "video", "systemone", "batch"],
  // Media always bills the balance. Pro's subscription base serves none of
  // these routes (404 route_not_available), apart from image and decision lists.
  // modelsUrl lists are public; each kind has its own catalog.
  imageConfig: {
    baseUrl: `${base}/images/generations`,
    modelsUrl: `${base}/image-models`,
  },
  embeddingConfig: {
    baseUrl: `${base}/embeddings`,
    modelsUrl: `${base}/embedding-models`,
  },
  ttsConfig: {
    baseUrl: `${base}/audio/speech`,
    modelsUrl: `${base}/audio-models?type=tts&detailed=true`,
  },
  sttConfig: {
    baseUrl: `${base}/audio/transcriptions`,
    statusUrl: "https://api.nano-gpt.com/api/transcribe/status",
    modelsUrl: `${base}/audio-models?type=stt&detailed=true`,
  },
  // Video lives on the unversioned /api base; /api/v1 video routes return 404.
  videoConfig: {
    baseUrl: "https://api.nano-gpt.com/api/generate-video",
    statusUrl: "https://api.nano-gpt.com/api/video/status",
    modelsUrl: `${base}/video-models?detailed=true`,
  },
  systemoneConfig: {
    baseUrl: `${base}/decisions`,
    modelsUrl: `${base}/decision-models?detailed=true`,
  },
};
