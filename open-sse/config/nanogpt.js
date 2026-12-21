// Separate provider IDs keep credentials, model lists and quota pools isolated.
export const NANO_GPT_PAYG_PROVIDER = "nanogpt-payg";
export const NANO_GPT_PROVIDERS = ["nanogpt", NANO_GPT_PAYG_PROVIDER];

export const NANO_GPT_PROVIDER_DISCOVERY_URL = "https://api.nano-gpt.com/api/models";

export function isNanoGptUpstreamProvider(value) {
  return typeof value === "string" && value.length <= 256 && /^[a-z0-9-]+$/.test(value);
}
