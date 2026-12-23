import { NextResponse } from "next/server";
import { getProviderConnectionById } from "@/models";
import { supportsLiveCatalog, supportsSharedCatalog } from "@/shared/utils/selectableModels";
import { getAccountCatalog, discoverConnectionModels } from "@/lib/modelCatalog/discovery";
import { getProviderCatalog } from "@/lib/modelCatalog/sync";

async function listModels(request, { params }, refresh) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    if (!connection && id !== "pollinations") {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }
    if (connection && (connection.isActive === false || (refresh && !supportsLiveCatalog(connection)))) {
      return NextResponse.json({ error: "No active catalog for this account" }, { status: 400 });
    }

    const query = new URL(request.url).searchParams;
    const kind = query.get("kind");
    const forceRefresh = refresh || query.get("refresh") === "1";
    const provider = connection?.provider || id;
    const result = !connection
      ? await discoverConnectionModels({ provider }, { kind, forceRefresh })
      : supportsSharedCatalog(connection) && (forceRefresh || globalThis.__routerModelSync)
        ? await getProviderCatalog(provider, forceRefresh)
        : await getAccountCatalog(connection, { kind, forceRefresh });
    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status || 502 });

    const { models, syncedAt, unsaved, warning, suggestedModels } = result;
    const prefix = ["nous", "qoder", "qoder-cn"].includes(provider);
    return NextResponse.json({
      provider,
      connectionId: connection?.id,
      models: prefix ? models.map((model) => ({ ...model, id: `${provider}/${model.id}` })) : models,
      syncedAt,
      unsaved,
      warning,
      suggestedModels,
    });
  } catch (error) {
    console.warn("Failed to fetch provider models", error.name);
    return error.status >= 400 && error.status <= 599
      ? NextResponse.json({ error: error.message }, { status: error.status })
      : NextResponse.json({ error: "Failed to fetch provider models" }, { status: 500 });
  }
}

export function GET(request, context) {
  return listModels(request, context, false);
}

export function POST(request, context) {
  return listModels(request, context, true);
}
