// Shared by the dashboard, CLI configuration writers and the standalone omp
// extension. Only derive URLs from the configured gateway, never model metadata.
function nativeApi(model) {
  const caps = model?.capabilities?.compaction;
  if (model?.owned_by === "combo" || caps?.supported !== true) return null;
  if (caps.protocol === "openai-responses" && caps.endpoint === "/v1/responses/compact") return caps.protocol;
  if (caps.protocol === "anthropic-messages" && caps.endpoint === "/v1/messages") return caps.protocol;
  return null;
}

export function ompModelOverride(model, baseUrl) {
  const api = nativeApi(model);
  if (!api) return { remoteCompaction: { enabled: false, v2StreamingEnabled: false } };
  const base = baseUrl.replace(/\/+$/, "");
  if (api === "anthropic-messages") {
    // Anthropic's client appends /v1/messages itself.
    return { api, baseUrl: base.replace(/\/v1$/, ""), compat: { supportsServerCompaction: true },
      remoteCompaction: { enabled: true, api, v2StreamingEnabled: false } };
  }
  const { streaming, trigger } = model.capabilities.compaction;
  return { api, remoteCompaction: { enabled: true, api, endpoint: `${base}/responses/compact`,
    v2StreamingEnabled: streaming === true && trigger === true } };
}

export function ompCompactionConfig(catalog, baseUrl) {
  const models = [];
  const modelOverrides = Object.create(null);
  for (const model of catalog) {
    if (!model?.id || !nativeApi(model)) continue;
    const override = ompModelOverride(model, baseUrl);
    if (override.baseUrl) {
      models.push({ id: model.id, ...override,
        ...(model.context_length > 0 && { contextWindow: model.context_length }),
        ...(model.max_completion_tokens > 0 && { maxTokens: model.max_completion_tokens }),
      });
    } else modelOverrides[model.id] = override;
  }
  return { ...(models.length && { models }), ...(Object.keys(modelOverrides).length && { modelOverrides }) };
}

// Pi understands per-model wire adapters but not omp's remoteCompaction fields.
export function piModelOverride(model) {
  return nativeApi(model) === "openai-responses" ? { api: "openai-responses" } : {};
}

// Refresh previously generated entries without discarding hand-written models,
// local compaction opt-outs or unrelated provider settings.
export function ompProviderConfig(catalog, baseUrl, apiKey, previous = {}) {
  const generated = ompCompactionConfig(catalog, baseUrl);
  const { models = [], modelOverrides = {}, ...rest } = previous;
  const overrides = new Map(Object.entries(generated.modelOverrides || {}));
  const entries = new Map((generated.models || []).map(model => [model.id, model]));
  for (const model of models) {
    const generatedClaude = model.api === "anthropic-messages" && model.compat?.supportsServerCompaction === true &&
      model.remoteCompaction?.api === model.api && model.remoteCompaction.enabled === true &&
      model.baseUrl === previous.baseUrl?.replace(/\/v1\/?$/, "");
    if (!generatedClaude) entries.set(model.id, model);
  }
  for (const [id, value] of Object.entries(modelOverrides)) {
    const { api, remoteCompaction, ...custom } = value;
    const managed = api === "openai-responses" && remoteCompaction?.enabled === true &&
      remoteCompaction.endpoint === `${previous.baseUrl}/responses/compact`;
    if (!managed || Object.keys(custom).length) overrides.set(id, { ...overrides.get(id), ...(managed ? custom : value) });
  }
  return {
    ...rest, baseUrl, apiKey, api: "openai-completions", authHeader: true, disableStrictTools: true,
    discovery: { ...rest.discovery, type: "openai-models-list" },
    ...(entries.size && { models: [...entries.values()] }),
    ...(overrides.size && { modelOverrides: Object.fromEntries(overrides) }),
  };
}
