import { getCustomModels } from "@/lib/localDb";
import REGISTRY from "open-sse/providers/registry/index.js";

export async function resolveDecisionSelector({ provider, model, providerAlias }) {
  if (provider === "parallel") return undefined;
  const entry = REGISTRY.find(r => r.id === provider || r.alias === provider);
  const aliases = [provider, providerAlias, entry?.id, entry?.alias, entry?.uiAlias, ...(entry?.aliases || [])];
  const custom = (await getCustomModels()).find(c => c?.type === "systemone" && c.id === model && aliases.includes(c.providerAlias));
  return custom?.upstreamModelId;
}
