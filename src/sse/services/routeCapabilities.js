import { getCustomModels } from "@/lib/localDb";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { getModelInfo } from "./model.js";

export async function resolveRouteCapabilities(provider, model) {
  const customModels = await getCustomModels();
  const custom = customModels.find((entry) =>
    entry.providerAlias === provider && entry.id === model && (entry.type || "llm") === "llm"
  );
  return getCapabilitiesForModel(provider, model, { capabilities: custom?.caps });
}

export async function resolveComboRouteCapabilities(models) {
  const entries = await Promise.all(models.map(async (modelString) => {
    const { provider, model } = await getModelInfo(modelString);
    return [modelString, provider ? await resolveRouteCapabilities(provider, model) : null];
  }));
  return new Map(entries.filter(([, capabilities]) => capabilities));
}
