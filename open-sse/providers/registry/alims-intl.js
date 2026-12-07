import { ALIBABA_STUDIO_DEFAULT_REGION, ALIBABA_STUDIO_PROVIDER, ALIBABA_STUDIO_REGIONS, getAlibabaStudioEndpoints, getAlibabaStudioKeyPage } from "../../config/alibabaStudio.js";

// Model Studio Intl — standard DashScope API keys (sk-...), NOT Coding Plan keys.
// Sibling of alicode-intl (Coding Plan). Two key types use two different hosts.
export default {
  id: ALIBABA_STUDIO_PROVIDER,
  priority: 11,
  alias: ALIBABA_STUDIO_PROVIDER,
  display: {
    name: "Alibaba Studio",
    icon: "cloud",
    color: "#FF6A00",
    textIcon: "ALi",
    website: "https://modelstudio.console.alibabacloud.com",
    notice: {
      text: "Use a Model Studio pay-as-you-go key from the selected region, not a Token Plan key. Browser onboarding is available for Singapore only.",
      apiKeyUrl: getAlibabaStudioKeyPage(ALIBABA_STUDIO_REGIONS[0]),
    },
  },
  category: "apikey",
  hasProviderSpecificData: true,
  regions: ALIBABA_STUDIO_REGIONS,
  defaultRegion: ALIBABA_STUDIO_DEFAULT_REGION,
  transport: {
    baseUrl: getAlibabaStudioEndpoints().chatUrl,
    headers: {},
    quirks: { preserveCacheControl: true },
  },
  models: [
    { id: "qwen4-max", name: "Qwen4 Max" },
    { id: "qwen3.8-max", name: "Qwen3.8 Max" },
    { id: "qwen3.8-flash", name: "Qwen3.8 Flash" },
    { id: "qwen3.5-plus", name: "Qwen3.5 Plus" },
    { id: "qwen4-max", name: "Qwen4 Max" },
    { id: "glm-5.4", name: "GLM 5.4" },
    { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
    { id: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214" },
    { id: "kimi-k2.5", name: "Kimi K2.5" },
    { id: "glm-5", name: "GLM 5" },
    { id: "MiniMax-M2.5", name: "MiniMax M2.5" },
    { id: "qwen3-coder-next", name: "Qwen3 Coder Next" },
    { id: "qwen3-coder-plus", name: "Qwen3 Coder Plus" },
    { id: "glm-4.7", name: "GLM 4.7" },
  ],
  features: { usage: true, usageApikey: true },
};
