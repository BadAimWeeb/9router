export const ALIBABA_STUDIO_PROVIDER = "alims-intl";
export const ALIBABA_STUDIO_DEFAULT_REGION = "ap-southeast-1";

// Dedicated domains are used where Alibaba documents a workspace-scoped model catalog.
// Keep the existing compatible-mode endpoints for Singapore connections.
// https://www.alibabacloud.com/help/en/model-studio/base-url
// https://www.alibabacloud.com/help/en/model-studio/list-models
export const ALIBABA_STUDIO_REGIONS = [
  { id: ALIBABA_STUDIO_DEFAULT_REGION, label: "Singapore", host: "dashscope-intl.aliyuncs.com", consoleLogin: true },
  { id: "cn-beijing", label: "China (Beijing)", workspaceRequired: true },
  { id: "cn-hongkong", label: "China (Hong Kong)", workspaceRequired: true },
  { id: "eu-central-1", label: "Germany (Frankfurt)", workspaceRequired: true },
  { id: "ap-northeast-1", label: "Japan (Tokyo)", workspaceRequired: true },
  { id: "us-east-1", label: "United States (Virginia)", host: "dashscope-us.aliyuncs.com" },
];

export function getAlibabaStudioRegion(region = ALIBABA_STUDIO_DEFAULT_REGION) {
  return ALIBABA_STUDIO_REGIONS.find((entry) => entry.id === region);
}

export function getAlibabaStudioKeyPage(region) {
  return `https://modelstudio.console.alibabacloud.com/${region.id}/settings/api-key`;
}

export function getAlibabaStudioEndpoints(data) {
  const region = getAlibabaStudioRegion(data?.region);
  if (!region) throw Object.assign(new Error("Select a supported Alibaba Studio region."), { status: 400 });
  const workspaceId = typeof data?.workspaceId === "string" ? data.workspaceId.trim() : "";
  // The only user-controlled part of the destination is a single DNS label.
  if (region.workspaceRequired && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(workspaceId)) {
    throw Object.assign(new Error("Enter the Workspace ID for this Alibaba Studio region (a single DNS label, e.g. llm-example)."), { status: 400 });
  }
  const origin = `https://${region.host || `${workspaceId}.${region.id}.maas.aliyuncs.com`}`;
  const compatibleBase = `${origin}/compatible-mode/v1`;
  const nativeCatalog = region.id !== ALIBABA_STUDIO_DEFAULT_REGION;
  return { chatUrl: `${compatibleBase}/chat/completions`, modelsUrl: `${nativeCatalog ? `${origin}/api/v1` : compatibleBase}/models`, nativeCatalog };
}

export function alibabaStudioEndpointChanged(previous, next) {
  const from = getAlibabaStudioRegion(previous?.region);
  const to = getAlibabaStudioRegion(next?.region);
  return from?.id !== to?.id || (to?.workspaceRequired === true && previous?.workspaceId?.trim?.() !== next?.workspaceId?.trim?.());
}

export function validateAlibabaStudioConnection(provider, data, apiKey) {
  if (provider === ALIBABA_STUDIO_PROVIDER) {
    if (typeof apiKey === "string" && apiKey.startsWith("sk-sp-")) return "Use a Model Studio pay-as-you-go key, not a subscription key.";
    try { getAlibabaStudioEndpoints(data); } catch (error) { return error.message; }
  } else if (provider === "alitp-intl" && typeof apiKey === "string" && apiKey.startsWith("sk-") && !apiKey.startsWith("sk-sp-")) {
    return "Use a Token Plan subscription key (sk-sp-), not a Model Studio pay-as-you-go key.";
  }
  return null;
}

export function formatAlibabaStudioModel(region, model) {
  return region === ALIBABA_STUDIO_DEFAULT_REGION ? model : `${region}/${model}`;
}
export function supportsAlibabaStudioConsole(data) {
  return getAlibabaStudioRegion(data?.region)?.consoleLogin === true;
}

// Non-default regional IDs are published as alims-intl/<region>/<model>.
export function splitAlibabaStudioModel(model) {
  if (typeof model !== "string") return { model };
  const slash = model.indexOf("/");
  if (slash < 0) return { model };
  const region = model.slice(0, slash);
  return /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region) ? { region, model: model.slice(slash + 1) } : { model };
}
