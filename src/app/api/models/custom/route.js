import { NextResponse } from "next/server";
import { getCustomModels, addCustomModel, updateCustomModelDisplayName, deleteCustomModel } from "@/models";
import { CAPACITY_META, isNonChatModel, isSttTransport } from "@/shared/constants/models";
import { normalizeDisplayName } from "@/lib/displayName";
import { TTS_UPSTREAM_FORMATS } from "open-sse/config/ttsCodecs.js";
import { resolveOpenRouterCatalog } from "open-sse/services/openrouterCatalog.js";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";
import { getModelType } from "open-sse/config/providerModels.js";
import { deepRelayModelId } from "open-sse/config/connectionModelCatalog.js";

export const dynamic = "force-dynamic";

// Whitelist capability keys to boolean values, plus a numeric contextWindow
// (saved by "Import from /models" and manually editable; /v1/models announces
// this stored value instead of re-asking the node).
function sanitizeCaps(caps) {
  if (!caps || typeof caps !== "object") return null;
  const clean = {};
  for (const key of Object.keys(CAPACITY_META)) {
    if (typeof caps[key] === "boolean") clean[key] = caps[key];
  }
  const contextWindow = Number(caps.contextWindow);
  if (Number.isFinite(contextWindow) && contextWindow > 0) clean.contextWindow = Math.floor(contextWindow);
  if (caps.contextSource === "detected" || caps.contextSource === "manual") clean.contextSource = caps.contextSource;
  for (const key of ["tools", "visionWithTools"]) {
    if (typeof caps[key] === "boolean") clean[key] = caps[key];
  }
  return clean;
}

// Accepted STT transport markers live in the shared whitelist
// (src/shared/constants/models STT_TRANSPORT_META) — the dashboard transport
// select and this validator must agree on one set, so neither owns a copy.
// Unknown or mistyped values are silently dropped, the same policy
// sanitizeCaps applies to capability keys.
function sanitizeTransport(transport, type) {
  if (type !== "stt" || !isSttTransport(transport)) return null;
  return transport.trim();
}

function sanitizeUpstreamModelId(upstreamModelId) {
  if (typeof upstreamModelId !== "string" || /[\r\n\0]/.test(upstreamModelId)) return null;
  const trimmed = upstreamModelId.trim();
  if (!trimmed || trimmed.length > 256) return null;
  return trimmed;
}

// GET /api/models/custom - List all custom models
export async function GET(request) {
  try {
    const models = await getCustomModels();
    if (request && new URL(request.url).searchParams.get("provider") === "openrouter") {
      const unnamed = models.filter((model) => model.providerAlias === "openrouter" && !model.displayName && (!model.name || model.name === model.id));
      if (unnamed.length) {
        const catalog = await resolveOpenRouterCatalog().catch(() => []);
        const names = new Map(catalog.filter((model) => model?.id && model.name).map(({ id, name }) => [id, name]));
        for (const model of unnamed) {
          const name = names.get(model.upstreamModelId || model.id);
          if (name) model.name = name;
        }
      }
    }
    return NextResponse.json({ models });
  } catch (error) {
    console.log("Error fetching custom models:", error);
    return NextResponse.json({ error: "Failed to fetch custom models" }, { status: 500 });
  }
}

// POST /api/models/custom - Add custom model
export async function POST(request) {
  try {
    const body = await request.json();
    const { providerAlias: alias, id: rawId, type, name, caps, transport, upstreamModelId, upstreamFormat } = body;
    const deepRelay = ["deeprelay", "dr", "relay"].includes(alias);
    const providerAlias = deepRelay ? "dr" : alias;
    const id = deepRelay && typeof rawId === "string" ? deepRelayModelId(rawId.trim()) : rawId;
    if (!providerAlias || !id || (deepRelay && typeof id !== "string")) {
      return NextResponse.json({ error: "providerAlias and id required" }, { status: 400 });
    }
    if (NANO_GPT_PROVIDERS.includes(providerAlias)) {
      return NextResponse.json({ error: "NanoGPT models come only from the selected billing mode’s catalog." }, { status: 400 });
    }
    if ((type || "llm") === "llm" && isNonChatModel(providerAlias, id)) {
      return NextResponse.json({ error: "This model is not a chat model. Add it on its dedicated provider page." }, { status: 400 });
    }
    let displayName;
    if (Object.hasOwn(body, "displayName")) {
      const normalized = normalizeDisplayName(body.displayName);
      if (!normalized.ok) return NextResponse.json({ error: normalized.error }, { status: 400 });
      displayName = normalized.value;
    }
    let cleanName = name;
    if (name !== undefined) {
      const normalized = normalizeDisplayName(name);
      if (!normalized.ok) return NextResponse.json({ error: normalized.error }, { status: 400 });
      cleanName = normalized.value || undefined;
    }
    const cleanCaps = sanitizeCaps(caps);
    const cleanTransport = sanitizeTransport(transport, type || "llm");
    if (upstreamFormat !== undefined && (type !== "tts" || !["", ...TTS_UPSTREAM_FORMATS].includes(upstreamFormat))) {
      return NextResponse.json({ error: "Invalid TTS upstream format" }, { status: 400 });
    }
    const cleanUpstreamModelId = sanitizeUpstreamModelId(upstreamModelId);
    if (upstreamModelId !== undefined && !cleanUpstreamModelId) {
      return NextResponse.json({ error: "Invalid upstream model ID" }, { status: 400 });
    }
    if (providerAlias === "inference-net" && (type === "systemone" || type === "embedding")) {
      if (getModelType(providerAlias, id) === "llm" || (cleanUpstreamModelId && getModelType(providerAlias, cleanUpstreamModelId) === "llm")) {
        return NextResponse.json({ error: "Inference.net chat models cannot be used for embeddings or decisions." }, { status: 400 });
      }
    }
    const added = await addCustomModel({
      providerAlias,
      id,
      type: type || "llm",
      name: cleanName,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(cleanCaps ? { caps: cleanCaps } : {}),
      ...(cleanTransport ? { transport: cleanTransport } : {}),
      ...(cleanUpstreamModelId ? { upstreamModelId: cleanUpstreamModelId } : {}),
      ...(upstreamFormat !== undefined ? { upstreamFormat } : {}),
    });
    return NextResponse.json({ success: true, added });
  } catch (error) {
    console.log("Error adding custom model:", error);
    return NextResponse.json({ error: "Failed to add custom model" }, { status: 500 });
  }
}

// PUT /api/models/custom - Change only the custom model's display label.
// Send null (or an empty string) to restore its provider-supplied/default name.
export async function PUT(request) {
  try {
    const body = await request.json();
    const { providerAlias, id, type = "llm" } = body;
    if (!providerAlias || !id) {
      return NextResponse.json({ error: "providerAlias and id required" }, { status: 400 });
    }
    if (!Object.hasOwn(body, "displayName")) {
      return NextResponse.json({ error: "displayName is required; use null to reset" }, { status: 400 });
    }
    const normalized = normalizeDisplayName(body.displayName);
    if (!normalized.ok) {
      return NextResponse.json({ error: normalized.error }, { status: 400 });
    }
    const model = await updateCustomModelDisplayName({ providerAlias, id, type, displayName: normalized.value });
    if (!model) return NextResponse.json({ error: "Custom model not found" }, { status: 404 });
    return NextResponse.json({ success: true, model });
  } catch (error) {
    console.log("Error updating custom model display name:", error);
    return NextResponse.json({ error: "Failed to update custom model display name" }, { status: 500 });
  }
}

// DELETE /api/models/custom?providerAlias=xxx&id=yyy&type=zzz
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias");
    const id = searchParams.get("id");
    const type = searchParams.get("type") || "llm";
    if (!providerAlias || !id) {
      return NextResponse.json({ error: "providerAlias and id required" }, { status: 400 });
    }
    await deleteCustomModel({ providerAlias, id, type });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting custom model:", error);
    return NextResponse.json({ error: "Failed to delete custom model" }, { status: 500 });
  }
}
