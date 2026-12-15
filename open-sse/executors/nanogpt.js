import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../providers/index.js";
import { resolveNanoGptModels } from "../services/nanogptModels.js";
import { validateNanoGptKey } from "../services/usage/nanogpt.js";
import { stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";

// Allow only ordinary Chat Completions fields. NanoGPT also accepts paid
// extensions in the body (billing mode, provider selection, fallback models,
// search, memory, scraping, etc.) and in headers, even on /subscription/v1.
const chatFields = [
  "messages", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "top_k",
  "stop", "seed", "frequency_penalty", "presence_penalty", "logit_bias", "logprobs", "top_logprobs",
  "response_format", "tools", "tool_choice", "parallel_tool_calls", "functions", "function_call",
  "reasoning", "reasoning_effort", "thinking", "n", "user",
];

// Some clients add explicit prompt caching automatically. It forces PAYG;
// remove markers on message, content-block and tool objects, not JSON schemas.
function withoutCache(item) {
  if (!item || typeof item !== "object") return item;
  if (item.cache_control !== undefined || item.cacheControl !== undefined) {
    const { cache_control, cacheControl, ...clean } = item;
    return clean;
  }
  return item;
}

function stripMarkers(items) {
  if (!Array.isArray(items)) return items;
  let result = items;
  for (let i = 0; i < items.length; i++) {
    let clean = withoutCache(items[i]);
    if (Array.isArray(clean?.content)) {
      const content = stripMarkers(clean.content);
      if (content !== clean.content) clean = { ...clean, content };
    }
    if (clean === items[i]) continue;
    if (result === items) result = items.slice();
    result[i] = clean;
  }
  return result;
}

export class NanoGptExecutor extends BaseExecutor {
  constructor(provider) {
    super(provider, PROVIDERS[provider]);
  }

  transformRequest(model, body, stream) {
    const request = { model: stripThinkingSuffix(model), stream };
    for (const field of chatFields) {
      if (body[field] !== undefined) request[field] = body[field];
    }
    if (!stream) delete request.stream_options;
    // The general endpoint can otherwise draw on the subscription first.
    if (this.provider === "nanogpt-payg") request.billing_mode = "paygo";
    request.messages = stripMarkers(request.messages);
    if (request.tools) request.tools = stripMarkers(request.tools);
    return request;
  }

  async execute(args) {
    const { body, credentials, proxyOptions, signal } = args;
    const model = stripThinkingSuffix(args.model);
    const reject = (status, message) => ({
      response: Response.json({ error: { message } }, { status }),
      url: this.config.baseUrl, headers: {}, transformedBody: null,
    });
    if (body.tools != null && (!Array.isArray(body.tools) || body.tools.some((tool) => tool?.type !== "function"))) {
      return reject(400, "NanoGPT supports client function tools only, not hosted add-ons.");
    }
    try {
      const { models } = await resolveNanoGptModels(this.provider, { proxyOptions });
      if (!models.some((entry) => entry.id === model)) {
        const catalog = this.provider === "nanogpt" ? "Pro subscription" : "Pay-As-You-Go";
        return reject(400, `Model is not in the NanoGPT ${catalog} catalog. Refresh models to check for changes.`);
      }
      await validateNanoGptKey(this.provider, credentials.apiKey, proxyOptions, { signal, model });
    } catch (error) {
      if (signal?.aborted) throw error;
      return reject(error.status || 503, error.status ? error.message : "Could not verify NanoGPT billing or model availability. No inference request was sent.");
    }
    // Use exactly the credential just verified. Never forward client or custom
    // provider headers (including X-Provider, X-Team-ID and X-Billing-Mode).
    return super.execute({ ...args, credentials: { apiKey: credentials.apiKey.trim() }, providerOverrides: null });
  }
}
