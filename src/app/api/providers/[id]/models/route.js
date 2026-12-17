import { NextResponse } from "next/server";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { getProviderConnectionById } from "@/models";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { supportsLiveCatalog } from "@/shared/utils/selectableModels";
import { withModelCapabilities, discoverConnectionModels } from "@/lib/modelCatalog/discovery";
import { getProviderCatalog } from "@/lib/modelCatalog/sync";

/**
 * GET /api/providers/[id]/models - Get models list from provider
 */
async function listModels({ params }, forceRefresh) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);

    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    if (connection.isActive === false || (forceRefresh && !supportsLiveCatalog(connection))) {
      return NextResponse.json({ error: "No active catalog for this account" }, { status: 400 });
    }

    if (isOpenAICompatibleProvider(connection.provider)) {
      const baseUrl = connection.providerSpecificData?.baseUrl;
      if (!baseUrl) {
        return NextResponse.json({ error: "No base URL configured for OpenAI compatible provider" }, { status: 400 });
      }
      const url = `${baseUrl.replace(/\/$/, "")}/models`;
      const response = await fetch(url, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${connection.apiKey}`,
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.log(`Error fetching models from ${connection.provider}:`, errorText);
        return NextResponse.json(
          { error: `Failed to fetch models: ${response.status}` },
          { status: response.status }
        );
      }

      const data = await response.json();
      const models = data.data || data.models || [];

      return NextResponse.json({
        provider: connection.provider,
        connectionId: connection.id,
        models: withModelCapabilities(connection.provider, models)
      });
    }

    if (isAnthropicCompatibleProvider(connection.provider)) {
      let baseUrl = connection.providerSpecificData?.baseUrl;
      if (!baseUrl) {
        return NextResponse.json({ error: "No base URL configured for Anthropic compatible provider" }, { status: 400 });
      }

      baseUrl = baseUrl.replace(/\/$/, "");
      if (baseUrl.endsWith("/messages")) {
        baseUrl = baseUrl.slice(0, -9);
      }

      const url = `${baseUrl}/models`;
      const response = await fetch(url, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": connection.apiKey,
          "anthropic-version": "2023-06-01",
          "Authorization": `Bearer ${connection.apiKey}`
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.log(`Error fetching models from ${connection.provider}:`, errorText);
        return NextResponse.json(
          { error: `Failed to fetch models: ${response.status}` },
          { status: response.status }
        );
      }

      const data = await response.json();
      const models = data.data || data.models || [];

      return NextResponse.json({
        provider: connection.provider,
        connectionId: connection.id,
        models: withModelCapabilities(connection.provider, models)
      });
    }

    const result = supportsLiveCatalog(connection)
      ? await getProviderCatalog(connection.provider, forceRefresh)
      : await discoverConnectionModels(connection);
    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status || 502 });
    const { provider } = connection;
    const prefix = ["nous", "qoder", "qoder-cn"].includes(provider);
    return NextResponse.json({
      provider, connectionId: id,
      models: prefix ? result.models.map((model) => ({ ...model, id: `${provider}/${model.id}` })) : result.models,
      syncedAt: result.syncedAt,
      unsaved: result.unsaved,
      warning: result.warning,
    });
}

/**
 * GET /api/providers/[id]/models - Get models list from provider
 */
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);

    if (!connection && id === "pollinations") {
      return NextResponse.json({ provider: id, ...await resolvePollinationsModels() });
    }

    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    const requested = new URL(request.url).searchParams.get("kind");
    const kind = requested === "stt" || (requested === "rerank" && connection.provider === "openrouter") ||
      (connection.provider === "inference-net" && ["embedding", "systemone"].includes(requested)) ||
      (requested === "async" && connection.provider === "sail") ? requested : null;
    if (CONNECTION_MODEL_CATALOG_PROVIDERS.includes(connection.provider)) {
      const { models, error, status } = await resolveConnectionModelCatalog(connection, {
        forceRefresh: new URL(request.url).searchParams.get("refresh") === "1",
      });
      if (error) return NextResponse.json({ error }, { status });
      return NextResponse.json({ provider: connection.provider, connectionId: connection.id,
        models: withModelCapabilities(connection.provider, models) });
    }
    if (NANO_GPT_PROVIDERS.includes(connection.provider)) {
      const options = {
        forceRefresh: new URL(request.url).searchParams.get("refresh") === "1",
        proxyOptions: await resolveConnectionProxyConfig(connection.providerSpecificData || {}),
      };
      if (requested && requested !== "llm") {
        if (!nanoGptMediaKinds(connection.provider).includes(requested)) {
          return NextResponse.json({ provider: connection.provider, connectionId: connection.id, models: [] });
        }
        const { models } = await resolveNanoGptMediaModels(connection.provider, requested, options);
        return NextResponse.json({ provider: connection.provider, connectionId: connection.id,
          models: models.map(({ listedPricing, perImage, ...model }) => model) });
      }
      const catalog = await resolveNanoGptModels(connection.provider, options);
      return NextResponse.json({ provider: connection.provider, connectionId: connection.id,
        ...catalog, models: withModelCapabilities(connection.provider, catalog.models) });
    }
    if (ALIBABA_CATALOG_PROVIDERS.includes(connection.provider)) {
      const { models, warning } = await resolveAlibabaModels(connection, {
        forceRefresh: new URL(request.url).searchParams.get("refresh") === "1",
      });
      return NextResponse.json({ provider: connection.provider, connectionId: connection.id,
        models: withModelCapabilities(connection.provider, models), ...(warning ? { warning } : {}) });
    }
    return await cachedModelList(connection, () => fetchProviderModels(connection, kind), kind);
  } catch (error) {
    console.warn("Failed to fetch provider models", error.name);
    return NextResponse.json({ error: "Failed to fetch provider models" }, { status: 500 });
  }
}

export function GET(request, context) {
  return listModels(context, false);
}

export function POST(request, context) {
  return listModels(context, true);
}
