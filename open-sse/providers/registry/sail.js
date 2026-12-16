// https://docs.sailresearch.com/models and https://docs.sailresearch.com/service-tiers
const coreTiers = ["asap", "balanced", "flex"];
const chat = (id, name, contextLength, { vision = true, thinkingCanDisable = true, flexOnly = false } = {}) => ({
  id, name, kind: flexOnly ? "async" : "llm", contextLength,
  capabilities: { contextWindow: contextLength, tools: true, vision, reasoning: true, thinkingCanDisable },
  serviceTiers: flexOnly ? ["flex"] : coreTiers,
  // Flex requires a background Responses request or a batch, never foreground chat.
  ...(flexOnly && { supportedFormats: ["openai-responses"] }),
});

export default {
  id: "sail",
  alias: "sail",
  aliases: ["sailresearch"],
  category: "apikey",
  authType: "apikey",
  display: {
    name: "Sail Research",
    icon: "cloud",
    color: "#087C86",
    textIcon: "SR",
    website: "https://sailresearch.com",
    notice: {
      apiKeyUrl: "https://app.sailresearch.com",
      text: "Use service_tier asap or balanced for foreground requests. For Flex, send background: true to /v1/responses. List background models at /v1/models/async.",
    },
  },
  transport: {
    baseUrl: "https://api.sailresearch.com/v1/chat/completions",
    validateUrl: "https://api.sailresearch.com/v1/models",
    // Balanced requests can queue for up to five minutes before generation.
    timeoutMs: 360000,
    stallTimeoutMs: 360000,
    modelsFetcher: { url: "https://api.sailresearch.com/v1/models", type: "openai" },
    usage: { url: "https://api.sailresearch.com/v2/usage/summary?range=30d" },
    format: "openai",
    thinkingFormat: "openai",
  },
  transports: [
    { format: "openai", baseUrl: "https://api.sailresearch.com/v1/chat/completions", auth: { combined: true, header: "Authorization", scheme: "bearer" }, thinkingFormat: "openai" },
    { format: "claude", baseUrl: "https://api.sailresearch.com/v1/messages", auth: { combined: true, header: "x-api-key", scheme: "raw", anthropicVersion: true }, thinkingFormat: "claude-adaptive" },
    { format: "openai-responses", baseUrl: "https://api.sailresearch.com/v1/responses", auth: { combined: true, header: "Authorization", scheme: "bearer" }, thinkingFormat: "openai-responses" },
  ],
  models: [
    chat("moonshotai/Kimi-K3.1-Pro", "Kimi K3.1 Pro", 1000000),
    chat("moonshotai/Kimi-K3", "Kimi K3", 1000000),
    chat("zai-org/GLM-5.3", "GLM-5.3", 1000000, { vision: false, thinkingCanDisable: false }),
    chat("zai-org/GLM-5.3-Flash", "GLM-5.3-Flash", 1000000),
    chat("deepseek-ai/DeepSeek-V4.1-Flash-1214", "DeepSeek V4.1 Flash 1214", 1000000),
    chat("deepseek-ai/DeepSeek-V4.1-Flash-1017", "DeepSeek V4.1 Flash 1017", 1000000),
    chat("deepseek-ai/DeepSeek-V4-Flash-0731", "DeepSeek V4 Flash 0731", 1000000, { vision: false }),
    chat("google/gemma-4-31B-it", "Gemma 4 31B IT", 256000),
    chat("nvidia/Gemma-4-31B-IT-NVFP4", "Gemma 4 31B IT (NVFP4)", 262000),
    chat("thinkingmachines/Inkling-2-Mini", "Inkling 2 Mini", 1000000, { thinkingCanDisable: false }),
    chat("Amazon-FMR/Ergo", "Amazon Ergo", 1000000, { vision: false, thinkingCanDisable: false }),
    chat("Qwen/Qwen3.6-35B-A3B", "Qwen3.6 35B A3B", 262000, { flexOnly: true }),
  ],
  serviceKinds: ["llm", "batch"],
  features: { usage: true, usageApikey: true },
};
