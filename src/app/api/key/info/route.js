import { localQuotaResponse, quotaOptions } from "@/sse/handlers/localQuota.js";

export const dynamic = "force-dynamic";
export const OPTIONS = quotaOptions;

const durations = { daily: "1d", weekly: "7d", monthly: "1mo" };

function keyInfo(key, snapshot, effective) {
  const { base, choice } = snapshot;
  // A scoped quota cannot be advertised as a key-wide ceiling. Prefer the
  // tightest global USD cap, then the legacy key budget if no cap exists.
  let budget = effective;
  if (!choice) {
    for (const row of snapshot.quotas) {
      if (row.mode !== "hard" || row.conditional || row.status.limit.type !== "usd") continue;
      if (!budget || row.status.limit.value - row.status.used < budget.limit.value - budget.used) budget = row.status;
    }
    if (!budget && base?.status.limit.type === "usd") budget = base.status;
  }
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
