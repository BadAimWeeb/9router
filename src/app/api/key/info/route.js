import { localQuotaResponse, quotaOptions } from "@/sse/handlers/localQuota.js";

export const dynamic = "force-dynamic";
export const OPTIONS = quotaOptions;

const durations = { daily: "1d", weekly: "7d", monthly: "1mo" };

function keyInfo(key, snapshot, effective) {
  const { base, choice } = snapshot;
  // When availability depends on the model, report only the key-wide USD
  // budget. Token-only and uncapped keys have spend but no USD ceiling.
  const budget = effective ?? (!choice && base?.status.limit.type === "usd" ? base.status : null);
  return { info: {
    spend: budget?.used ?? snapshot.usage.usage,
    max_budget: budget?.limit.value ?? null,
    budget_duration: durations[budget?.limit.reset] ?? null,
    budget_reset_at: budget?.resetsAt ?? null,
    expires: key.expiresAt,
  } };
}

export function GET(request) {
  return localQuotaResponse(request, keyInfo);
}
