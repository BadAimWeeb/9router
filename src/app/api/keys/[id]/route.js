import { NextResponse } from "next/server";
import { deleteApiKey, getApiKeyById, updateApiKey, validateCustomPromptOverride } from "@/lib/localDb";
import { validateKeyAccessInput } from "@/shared/utils/keyAccess.js";
import { validateKeyLimitInput } from "@/shared/utils/keyLimits.js";
import { requireDashboardApiAccess } from "@/dashboardGuard";
import { API_KEY_NAME_MAX_LENGTH, API_KEY_NOTE_MAX_LENGTH } from "@/shared/constants/apiKeys.js";
import { QUOTA_ACCESS_MODES, validateQuotaProviders } from "@/shared/utils/quotaAccess.js";
import { recordRetentionChange, maskKeyForDisplay } from "@/lib/promptRetention.js";

// GET /api/keys/[id] - Get single key
export async function GET(request, { params }) {
  const denied = await requireDashboardApiAccess(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }
    return NextResponse.json({ key });
  } catch (error) {
    console.log("Error fetching key:", error);
    return NextResponse.json({ error: "Failed to fetch key" }, { status: 500 });
  }
}

// PUT /api/keys/[id] - Update key
export async function PUT(request, { params }) {
  const denied = await requireDashboardApiAccess(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    const body = await request.json();
    const { isActive, access, note, quotaAccess, promptRetentionEnabled, announce1mVariants, tokenSaverOverride, customPromptOverride, name } = body;
    if (Object.hasOwn(body, "promptRetentionEnabled") && typeof promptRetentionEnabled !== "boolean") {
      return NextResponse.json({ error: "promptRetentionEnabled must be a boolean" }, { status: 400 });
    }
    if (Object.hasOwn(body, "announce1mVariants") && typeof announce1mVariants !== "boolean") {
      return NextResponse.json({ error: "announce1mVariants must be a boolean" }, { status: 400 });
    }
    if (Object.hasOwn(body, "tokenSaverOverride") && !["inherit", "off"].includes(tokenSaverOverride)) {
      return NextResponse.json({ error: "tokenSaverOverride must be \"inherit\" or \"off\"" }, { status: 400 });
    }
    if (Object.hasOwn(body, "customPromptOverride")) {
      try {
        validateCustomPromptOverride(customPromptOverride ?? null);
      } catch (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
    }

    const existing = await getApiKeyById(id);
    if (!existing) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    const updateData = {};
    if (Object.hasOwn(body, "quotaProviders")) {
      const checked = validateQuotaProviders(body.quotaProviders);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      updateData.quotaProviders = checked.value;
    }
    if (Object.hasOwn(body, "allowAsyncWithQuota")) {
      if (typeof body.allowAsyncWithQuota !== "boolean") {
        return NextResponse.json({ error: "allowAsyncWithQuota must be a boolean" }, { status: 400 });
      }
      updateData.allowAsyncWithQuota = body.allowAsyncWithQuota;
    }
    if (isActive !== undefined) updateData.isActive = isActive;
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim()) {
        return NextResponse.json({ error: "Name is required" }, { status: 400 });
      }
      const trimmed = name.trim();
      if (trimmed.length > API_KEY_NAME_MAX_LENGTH) {
        return NextResponse.json({ error: `Name must be ${API_KEY_NAME_MAX_LENGTH} characters or fewer` }, { status: 400 });
      }
      updateData.name = trimmed;
    }
    if (note !== undefined) {
      if (note !== null && typeof note !== "string") {
        return NextResponse.json({ error: "Note must be a string" }, { status: 400 });
      }
      const trimmed = (note || "").trim();
      if (trimmed.length > API_KEY_NOTE_MAX_LENGTH) {
        return NextResponse.json({ error: `Note must be ${API_KEY_NOTE_MAX_LENGTH} characters or fewer` }, { status: 400 });
      }
      updateData.note = trimmed || null;
    }
    if (promptRetentionEnabled !== undefined) updateData.promptRetentionEnabled = promptRetentionEnabled;
    if (announce1mVariants !== undefined) updateData.announce1mVariants = announce1mVariants;
    if (tokenSaverOverride !== undefined) updateData.tokenSaverOverride = tokenSaverOverride;
    if (Object.hasOwn(body, "customPromptOverride")) updateData.customPromptOverride = customPromptOverride ?? null;
    if (access !== undefined) {
      const checked = validateKeyAccessInput(access);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      updateData.access = checked.value;
    }
    const limits = validateKeyLimitInput(body);
    if (!limits.ok) return NextResponse.json({ error: limits.error }, { status: 400 });
    Object.assign(updateData, limits.value);
    if (quotaAccess !== undefined) {
      if (!QUOTA_ACCESS_MODES.includes(quotaAccess)) {
        return NextResponse.json({ error: "Invalid quotaAccess mode" }, { status: 400 });
      }
      updateData.quotaAccess = quotaAccess;
    }

    const updated = await updateApiKey(id, updateData);

    if (updated && Object.hasOwn(updateData, "promptRetentionEnabled")) {
      recordRetentionChange(id, updated.name, maskKeyForDisplay(updated.key), updated.promptRetentionEnabled === true, "dashboard");
    }
    // Pausing a key revokes its retained prompts — record the consent loss.
    if (updated && updateData.isActive === false && updated.promptRetentionEnabled === true) {
      recordRetentionChange(id, updated.name, maskKeyForDisplay(updated.key), false, "key-paused");
    }

    return NextResponse.json({ key: updated });
  } catch (error) {
    console.log("Error updating key:", error);
    return NextResponse.json({ error: "Failed to update key" }, { status: 500 });
  }
}

// DELETE /api/keys/[id] - Delete API key
export async function DELETE(request, { params }) {
  const denied = await requireDashboardApiAccess(request);
  if (denied) return denied;
  try {
    const { id } = await params;

    const existing = await getApiKeyById(id);
    const deleted = await deleteApiKey(id);
    if (!deleted) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    // Deleting a key revokes any retained prompts for it — record the consent loss.
    if (existing?.promptRetentionEnabled === true) {
      recordRetentionChange(id, existing.name, maskKeyForDisplay(existing.key), false, "key-deleted");
    }

    return NextResponse.json({ message: "Key deleted successfully" });
  } catch (error) {
    console.log("Error deleting key:", error);
    return NextResponse.json({ error: "Failed to delete key" }, { status: 500 });
  }
}
