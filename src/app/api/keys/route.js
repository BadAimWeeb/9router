import { NextResponse } from "next/server";
import { getApiKeys, createApiKey, updateApiKey } from "@/lib/localDb";
import { getApiKeyPeriodUsage } from "@/lib/db/index.js";
import { getQuotaSummary } from "@/lib/db/repos/quotaUsageRepo.js";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { requireDashboardApiAccess } from "@/dashboardGuard";
import { hasQuotaRules, keyLimitStatus, validateKeyLimitInput } from "@/shared/utils/keyLimits.js";
import { recordRetentionChange, maskKeyForDisplay } from "@/lib/promptRetention.js";
import { QUOTA_ACCESS_MODES, validateQuotaProviders } from "@/shared/utils/quotaAccess.js";

export const dynamic = "force-dynamic";

// GET /api/keys - List API keys. `?retentionEvents=1` appends the recent
// prompt-retention consent change log (newest first, capped ring).
export async function GET(request) {
  const denied = await requireDashboardApiAccess(request);
  if (denied) return denied;
  try {
    const keys = await getApiKeys();
    // Current-period usage for the dashboard meter; only keys with a limit/expiry.
    const now = new Date();
    for (const k of keys) {
      const usage = k.limit ? await getApiKeyPeriodUsage(k.key, k.limit.reset, now, k.limit.mode) : null;
      k.limitStatus = keyLimitStatus(k, usage, now);
      if (hasQuotaRules(k)) Object.assign(k, await getQuotaSummary(k, now));
      else {
        k.quotaSetNames = [];
        k.quotaStatuses = [];
      }
    }
    if (new URL(request?.url || "http://localhost").searchParams.get("retentionEvents") === "1") {
      const { getRetentionEvents } = await import("@/lib/promptRetention.js");
      return NextResponse.json({ keys, retentionEvents: getRetentionEvents({ limit: 50 }) });
    }
    return NextResponse.json({ keys });
  } catch (error) {
    console.log("Error fetching keys:", error);
    return NextResponse.json({ error: "Failed to fetch keys" }, { status: 500 });
  }
}

// POST /api/keys - Create new API key
export async function POST(request) {
  const denied = await requireDashboardApiAccess(request);
  if (denied) return denied;
  try {
    const body = await request.json();
    const { name, promptRetentionEnabled } = body;
    if (Object.hasOwn(body, "promptRetentionEnabled") && typeof promptRetentionEnabled !== "boolean") {
      return NextResponse.json({ error: "promptRetentionEnabled must be a boolean" }, { status: 400 });
    }

    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    const limits = validateKeyLimitInput(body);
    if (!limits.ok) return NextResponse.json({ error: limits.error }, { status: 400 });
    if (body.quotaAccess !== undefined && !QUOTA_ACCESS_MODES.includes(body.quotaAccess)) {
      return NextResponse.json({ error: "Invalid quotaAccess mode" }, { status: 400 });
    }
    const providers = validateQuotaProviders(body.quotaProviders ?? null);
    if (!providers.ok) return NextResponse.json({ error: providers.error }, { status: 400 });

    // Always get machineId from server
    const machineId = await getConsistentMachineId();
    let apiKey = await createApiKey(name, machineId, {
      ...limits.value, quotaAccess: body.quotaAccess, quotaProviders: providers.value,
    });
    if (promptRetentionEnabled === true) {
      apiKey = await updateApiKey(apiKey.id, { promptRetentionEnabled });
      recordRetentionChange(apiKey.id, apiKey.name, maskKeyForDisplay(apiKey.key), true, "key-created");
    }

    return NextResponse.json({
      key: apiKey.key,
      name: apiKey.name,
      id: apiKey.id,
      machineId: apiKey.machineId,
      promptRetentionEnabled: apiKey.promptRetentionEnabled,
      quotaAccess: apiKey.quotaAccess,
      quotaProviders: apiKey.quotaProviders,
    }, { status: 201 });
  } catch (error) {
    console.log("Error creating key:", error);
    return NextResponse.json({ error: "Failed to create key" }, { status: 500 });
  }
}
