import { getProviderNodeById } from "@/lib/db/repos/nodesRepo.js";
import { getSettings, updateSettings } from "@/lib/db/repos/settingsRepo.js";
import { canConfigureCompaction, getCompactionCapability } from "open-sse/providers/compaction.js";

function snapshot(settings) {
  return Response.json({ overrides: settings.compactionOverrides || {} }, { headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  return snapshot(await getSettings());
}

export async function PATCH(request) {
  const body = await request.json().catch(() => null);
  const { provider, model, enabled } = body || {};
  if (typeof provider !== "string" || !/^[\w.-]{1,200}$/.test(provider) ||
      typeof model !== "string" || !model || model !== model.trim() || model.length > 512 || /\p{Cc}/u.test(model) ||
      (enabled !== null && typeof enabled !== "boolean")) {
    return Response.json({ error: "Specify a provider, model and boolean or null enabled setting." }, { status: 400 });
  }
  if (enabled !== null) {
    const compatible = /^(?:openai|anthropic)-compatible-/.test(provider);
    const node = compatible && await getProviderNodeById(provider);
    const apiType = node?.apiType;
    if ((compatible && !node) || !canConfigureCompaction(provider, { apiType }) ||
        (enabled && !getCompactionCapability(provider, model, { apiType, override: true }).supported)) {
      return Response.json({ error: "This model has no compatible compaction transport." }, { status: 400 });
    }
  }
  const id = `${provider}/${model}`;
  const updated = await updateSettings(current => {
    const overrides = { ...current.compactionOverrides };
    if (enabled === null) delete overrides[id];
    else overrides[id] = enabled;
    return { compactionOverrides: overrides };
  });
  return snapshot(updated);
}
