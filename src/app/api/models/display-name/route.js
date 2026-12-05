import { NextResponse } from "next/server";
import { getModelDisplayNames, setModelDisplayName } from "@/models";
import { AI_MODELS } from "@/shared/constants/config";
import { normalizeDisplayName } from "@/lib/displayName";

export const dynamic = "force-dynamic";

// Names are display-only. The provider/model identity is never changed.
export async function GET() {
  try {
    const names = await getModelDisplayNames();
    return NextResponse.json({ names });
  } catch (error) {
    console.log("Error fetching model display names:", error);
    return NextResponse.json({ error: "Failed to fetch model display names" }, { status: 500 });
  }
}

export async function PUT(request) {
  try {
    const body = await request.json();
    const { providerAlias, id } = body;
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
    const builtIn = AI_MODELS.find((model) => model.provider === providerAlias && model.model === id);
    if (!builtIn) {
      return NextResponse.json({ error: "Built-in model not found" }, { status: 404 });
    }

    await setModelDisplayName(providerAlias, id, normalized.value);
    return NextResponse.json({ success: true, providerAlias, id, displayName: normalized.value });
  } catch (error) {
    console.log("Error updating model display name:", error);
    return NextResponse.json({ error: "Failed to update model display name" }, { status: 500 });
  }
}
