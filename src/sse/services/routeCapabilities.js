import { getCustomModels } from "@/lib/localDb";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import REGISTRY from "open-sse/providers/registry/index.js";
import { getModelInfo } from "./model.js";

export async function resolveRouteCapabilities(provider, model) {
  const customModels = await getCustomModels();
  const registryProvider = REGISTRY.find((entry) => entry.id === provider);
  const aliases = [...new Set([
    provider,
    registryProvider?.alias,
    ...(registryProvider?.aliases || []),
    PROVIDER_ID_TO_ALIAS[provider],
  ].filter(Boolean))];
  const custom = aliases
    .map((providerAlias) => customModels.find((entry) =>
      entry.providerAlias === providerAlias && entry.id === model && (entry.type || "llm") === "llm"
    ))
    .find(Boolean);
  return getCapabilitiesForModel(provider, model, { capabilities: custom?.caps });
}

export async function resolveComboRouteCapabilities(models) {
  const entries = await Promise.all(models.map(async (modelString) => {
    const { provider, model } = await getModelInfo(modelString);
    return [modelString, provider ? await resolveRouteCapabilities(provider, model) : null];
  }));
  return new Map(entries.filter(([, capabilities]) => capabilities));
}
