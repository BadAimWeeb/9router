import { NextResponse } from "next/server";
import { getModelAliases, setModelAlias, getCustomModels, getModelDisplayNames } from "@/models";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { createDisabledModelCheck } from "@/shared/utils/disabledModels";
import { fetchOpencodeLiveModels, openCodeFreeLimits } from "@/app/api/providers/suggested-models/filters.js";
import openCode from "open-sse/providers/registry/opencode.js";
import { AI_MODELS, isNonChatModel } from "@/shared/constants/models";
import { getProviderAlias, ALIAS_TO_ID } from "@/shared/constants/providers";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { modelCompaction } from "open-sse/providers/compaction.js";
import { getSettings } from "@/lib/db/repos/settingsRepo.js";
import { getProviderNodes } from "@/lib/db/repos/nodesRepo.js";

// GET /api/models - Get models with aliases
export async function GET() {
  try {
    const modelAliases = await getModelAliases();
    const isDisabled = createDisabledModelCheck(await getDisabledModels());
    const displayNames = await getModelDisplayNames();
    const { compactionOverrides } = await getSettings();
    const nodes = new Map();
    for (const node of await getProviderNodes()) {
      nodes.set(node.id, node);
      if (node.prefix) nodes.set(node.prefix, node);
    }

    const freeAlias = getProviderAlias(openCode.id);
    const catalog = isDisabled(openCode.id, freeAlias, "*") ? null : await fetchOpencodeLiveModels();
    const live = new Map((catalog?.models || []).map((model) => [model.id, model]));
    const known = new Set(openCode.models.map((model) => model.id));
    const extra = [...live.values()].filter((model) => !known.has(model.id))
      .map(({ id, name }) => ({ provider: freeAlias, model: id, name, kind: "llm" }));
    const models = AI_MODELS.concat(extra)
      .filter((m) => {
        if (m.kind !== "llm") return false;
        const alias = getProviderAlias(m.provider) || m.provider;
        return !isDisabled(m.provider === openCode.alias ? openCode.id : m.provider, alias, m.model);
      })
      .map((m) => {
        const fullModel = `${m.provider}/${m.model}`;
        const providerAlias = getProviderAlias(m.provider) || m.provider;
        const routedModel = `${providerAlias}/${m.model}`;
        const isFree = m.provider === openCode.alias;
        const c = (isFree && live.get(m.model)?.capabilities) || getCapabilitiesForModel(isFree ? openCode.id : m.provider, m.model);
        const thinkingLevels = getThinkingLevels(m.provider, m.model);
        const displayName = displayNames[fullModel] || null;
        return {
          ...m,
          name: displayName || m.name,
          displayName,
          fullModel,
          routedModel,
          alias: modelAliases[fullModel] || m.model,
          // Same per-model set /v1/models already publishes, so CLI-tool cards can
          // seed thinking levels instead of guessing them (Pi, opencode).
          ...(Array.isArray(thinkingLevels) && thinkingLevels.length > 0 ? { thinking_levels: thinkingLevels } : {}),
          caps: {
            compaction: modelCompaction(ALIAS_TO_ID[m.provider] || m.provider, m.model, compactionOverrides),
            vision: c.vision,
            pdf: c.pdf,
            audioInput: c.audioInput,
            videoInput: c.videoInput,
            search: c.search,
            reasoning: c.reasoning,
            contextWindow: c.contextWindow,
            maxOutput: c.maxOutput,
          },
        };
      });

    // Custom models ride along; their stored caps override the name heuristic.
    // A custom row whose provider alias routes to an already-listed model is a
    // pure shadow: the real entry wins (and is listed first), but this row would
    // land later with the same routedModel key and the client's last-write-wins
    // map then serves its thinner caps (a pre-registry "add custom model" row
    // stores {vision, reasoning} only — no contextWindow). Drop the shadow and
    // resolve the survivors' provider id, not the UI alias: the capability
    // tables are keyed by provider id, and an alias like `ocg` misses the
    // provider-scoped entries and falls back to the generic patterns.
    const seenFull = new Set(models.map((m) => m.fullModel));
    const seenRouted = new Set(models.map((m) => m.routedModel));
    const customModels = (await getCustomModels()).filter((m) => {
      if (!m?.id || (m.kind || m.type || "llm") !== "llm") return false;
      const providerId = ALIAS_TO_ID[m.providerAlias] || m.providerAlias;
      if (isDisabled(providerId, getProviderAlias(providerId), m.id)) return false;
      if (providerId === openCode.id && seenRouted.has(`${freeAlias}/${m.id}`)) return false;
      if (NANO_GPT_PROVIDERS.includes(m.providerAlias)) return false;
      if (isNonChatModel(m.providerAlias, m.id)) return false;
      if (seenRouted.has(`${m.providerAlias}/${m.id}`)) return false;
      return !seenFull.has(`${m.providerAlias}/${m.id}`);
    });
    for (const m of customModels) {
      const fullModel = `${m.providerAlias}/${m.id}`;
      const node = nodes.get(m.providerAlias);
      const providerId = node?.id || ALIAS_TO_ID[m.providerAlias] || m.providerAlias;
      const c = getCapabilitiesForModel(providerId, m.id);
      const thinkingLevels = getThinkingLevels(providerId, m.id);
      models.push({
        provider: m.providerAlias,
        model: m.id,
        name: m.displayName || m.name || m.id,
        displayName: m.displayName || null,
        fullModel,
        routedModel: node?.prefix ? `${node.prefix}/${m.id}` : fullModel,
        alias: modelAliases[fullModel] || m.id,
        ...(Array.isArray(thinkingLevels) && thinkingLevels.length > 0 ? { thinking_levels: thinkingLevels } : {}),
        caps: {
          vision: c.vision,
          pdf: c.pdf,
          audioInput: c.audioInput,
          videoInput: c.videoInput,
          search: c.search,
          reasoning: c.reasoning,
          contextWindow: c.contextWindow,
          maxOutput: c.maxOutput,
          ...(m.caps || {}),
          ...(providerId === openCode.id && openCodeFreeLimits(m.id, live.get(m.id))),
          compaction: modelCompaction(providerId, m.id, compactionOverrides, node?.apiType),
        },
      });
    }

    return NextResponse.json({ models });
  } catch (error) {
    console.log("Error fetching models:", error);
    return NextResponse.json({ error: "Failed to fetch models" }, { status: 500 });
  }
}

// PUT /api/models - Update model alias
export async function PUT(request) {
  try {
    const body = await request.json();
    const { model, alias } = body;

    if (!model || !alias) {
      return NextResponse.json({ error: "Model and alias required" }, { status: 400 });
    }

    const modelAliases = await getModelAliases();

    // Check if alias already exists for different model
    const existingModel = Object.entries(modelAliases).find(
      ([key, val]) => val === alias && key !== model
    );

    if (existingModel) {
      return NextResponse.json({ error: "Alias already in use" }, { status: 400 });
    }

    // Update alias
    await setModelAlias(model, alias);

    return NextResponse.json({ success: true, model, alias });
  } catch (error) {
    console.log("Error updating alias:", error);
    return NextResponse.json({ error: "Failed to update alias" }, { status: 500 });
  }
}
