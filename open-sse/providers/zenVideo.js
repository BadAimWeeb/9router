// OpenCode Console publishes its own short model IDs, not the underlying
// providers' canonical IDs. See anomalyco/opencode: services/site/src/docs/content/console/api/videos.mdx
const params = ["image", "duration", "aspect_ratio", "resolution"];
const catalog = [
  ["grok-imagine-video-1.5", "Grok Imagine Video 1.5", "xai"],
  ["grok-imagine-video-1.5-lite", "Grok Imagine Video 1.5 Lite", "xai"],
  ["seedance-2.5", "Seedance 2.5", "openrouter"],
  ["seedance-2.5-flash", "Seedance 2.5 Flash", "openrouter"],
  ["veo-3.1", "Veo 3.1", "openrouter"],
  ["veo-3.1-fast", "Veo 3.1 Fast", "openrouter"],
  ["gemini-omni-1.2-flash", "Gemini Omni 1.2 Flash", "google"],
];

export const videoModels = catalog.map(([id, name]) => ({ id, name, kind: "video", params }));
export const videoConfig = {
  baseUrl: "https://opencode.ai/inference",
  paths: {
    xai: "/xai/v1/videos",
    openrouter: "/openrouter/api/v1/videos",
    google: "/google/v1beta/interactions",
  },
  families: Object.fromEntries(catalog.map(([id, , family]) => [id, family])),
};
