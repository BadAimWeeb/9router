// Video provider adapters.
//
// Default (no adapter) = xAI shape: raw body forwarded to {baseUrl}/{action},
// polled at {baseUrl}/{id}, upstream JSON passed through verbatim.
// A provider only needs an adapter when its wire format differs from that.
import openrouter from "./openrouter.js";
import vertex from "./vertex.js";
import pollinations from "./pollinations.js";
import zen from "./opencode-zen.js";
import nanogpt from "./nanogpt.js";
import deeprelay from "./deeprelay.js";

const ADAPTERS = { openrouter, vertex, pollinations, deeprelay, "opencode-zen": zen, "nanogpt-payg": nanogpt };

export function getVideoAdapter(provider) {
  return ADAPTERS[provider] || null;
}
