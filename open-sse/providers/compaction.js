// Keep these descriptors immutable: one may be shared by many catalog rows.
const NONE = Object.freeze({ supported: false, protocol: null, endpoint: null, streaming: false, trigger: false, automatic: false });
const STANDALONE = Object.freeze({ ...NONE, supported: true, protocol: "openai-responses", endpoint: "/v1/responses/compact" });
const CODEX = Object.freeze({ ...STANDALONE, streaming: true, trigger: true });
const OPENAI = Object.freeze({ ...CODEX, automatic: true });
const AZURE = Object.freeze({ ...STANDALONE, automatic: true });
const ROUTED = Object.freeze({ ...AZURE, endpoint: null });
const MESSAGES = Object.freeze({ ...NONE, supported: true, protocol: "anthropic-messages", endpoint: "/v1/messages", streaming: true, automatic: true });
const responsesProviders = new Set(["openai", "codex", "azure", "xai", "openrouter", "vercel-ai-gateway", "deeprelay", "nanogpt-payg"]);
const messagesProviders = new Set(["claude", "anthropic", "bedrock"]);

export function canConfigureCompaction(provider, { apiType } = {}) {
  if (typeof provider !== "string") return false;
  if (provider.startsWith("openai-compatible-")) return (apiType ?? (provider.includes("responses") ? "responses" : "chat")) === "responses";
  return responsesProviders.has(provider) || messagesProviders.has(provider) || provider.startsWith("anthropic-compatible-");
}

// An override can opt a deployment into its native protocol. It cannot add a
// missing route (e.g. OpenRouter standalone, Chat Completions or a combo).
export function getCompactionCapability(provider, model, { apiType, override } = {}) {
  if (override === false || !model || !canConfigureCompaction(provider, { apiType })) return NONE;
  if (/(?:^|[-/])(?:image|realtime|embedding|audio|tts|transcribe|live)(?:-|$)/i.test(model)) return NONE;
  const enabled = override === true;
  if (messagesProviders.has(provider) || provider.startsWith("anthropic-compatible-")) {
    const claude = /(?:^|\.)claude-(?:(?:opus|sonnet)-4[.-][6-9]|(?:opus|sonnet|fable|mythos)-5)(?:[.:-]|$)/i.test(model);
    return enabled || claude ? MESSAGES : NONE;
  }
  if (provider === "xai") return enabled || /^grok-4\.7(?:-|$)/.test(model) ? STANDALONE : NONE;
  // Generic gateways (e.g. Sail) often mirror /v1/responses without /responses/compact.
  if (provider.startsWith("openai-compatible-")) return enabled ? STANDALONE : NONE;
  const gpt = /^(?:openai\/)?gpt-(?:5\.[2-9]|6(?:\.\d+)?)(?:-|$)/.test(model);
  if (!gpt && !enabled) return NONE;
  switch (provider) {
    case "openai": return OPENAI;
    case "codex": return CODEX;
    case "azure": return AZURE;
    case "openrouter": return model.startsWith("openai/") ? ROUTED : NONE;
    case "vercel-ai-gateway": return model.startsWith("openai/") ? STANDALONE : NONE;
    // NanoGPT forwards context_management to native OpenAI models only and has no /responses/compact.
    case "nanogpt-payg": return model.startsWith("openai/") ? ROUTED : NONE;
    default: return STANDALONE;
  }
}

export function modelCompaction(provider, model, overrides, apiType) {
  return getCompactionCapability(provider, model, { apiType, override: overrides?.[`${provider}/${model}`] });
}
