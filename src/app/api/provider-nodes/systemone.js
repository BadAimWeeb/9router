import { getProviderNodes } from "@/models";
import { systemoneApiRoot } from "open-sse/config/customSystemone.js";
import { resolveProviderAlias } from "open-sse/services/model.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";

export async function validateSystemoneNode(prefix, baseUrl, id) {
  const root = systemoneApiRoot(baseUrl);
  if (!root) return { error: "Enter an HTTP(S) API root without credentials, query or fragment" };
  const alias = prefix.toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(alias)) return { error: "Use a provider prefix without slashes or spaces" };
  const reserved = AI_PROVIDERS[alias] || resolveProviderAlias(alias) !== alias || alias === "xmtp";
  if (reserved || (await getProviderNodes()).some(node => node.id !== id && (node.id === alias || node.prefix?.toLowerCase() === alias))) {
    return { error: "Provider prefix already in use" };
  }
  return { baseUrl: root };
}
