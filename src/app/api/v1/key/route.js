import { createHash } from "node:crypto";
import { localQuotaResponse, quotaOptions } from "@/sse/handlers/localQuota.js";
import { maskKeyForDisplay } from "@/lib/promptRetention.js";
import { normalizeQuotaAccess, QUOTA_ACCESS_NONE } from "@/shared/utils/quotaAccess.js";

export const dynamic = "force-dynamic";
export const OPTIONS = quotaOptions;

async function currentKey(key, { base, quotas, usage }, effectiveStatus, request) {
  const budgets = [];
  const local_quotas = [];
  let effective = null;
  let keyLimit = null;
  for (const row of quotas) {
    const { name, weight, stopOnExhaustion, status } = row;
    const { limit, used, resetsAt, blocked } = status;
    const remaining = limit.value - used;
    const reset = limit.reset === "never" ? null : limit.reset;
    const scope = row === base ? "key_limit" : "api_key";
    // OpenRouter's budget amounts are always USD. Keep token units and tier
    // metadata in an extension, never convert tokens to a fictitious price.
    // Key-scoped identifiers survive template reordering and renames without
    // exposing internal template IDs or linking different keys to each other.
    const id = row === base ? "base" : createHash("sha256").update(`${key.id}:${row.setId}:${row.id}`).digest("hex").slice(0, 32);
    local_quotas.push({ id, name, scope, mode: row.mode, conditional: row.conditional,
      weight, stop_on_exhaustion: stopOnExhaustion, type: limit.type,
      total: limit.value, used, remaining: Math.max(0, remaining), blocked, reset_interval: reset, resets_at: resetsAt });
    if (limit.type !== "usd") continue;
    const budget = {
      scope, guardrail_id: null, budget_id: null, include_byok: false,
      limit_usd: limit.value, spend_usd: used, remaining_usd: remaining,
      reset_interval: reset, resets_at: resetsAt,
    };
    budgets.push(budget);
    if (row === base) keyLimit = budget;
    if (status === effectiveStatus) effective = budget;
  }
  const data = {
    label: maskKeyForDisplay(key.key), expires_at: key.expiresAt,
    limit: keyLimit?.limit_usd ?? null, limit_remaining: keyLimit?.remaining_usd ?? null,
    limit_reset: keyLimit?.reset_interval ?? null, include_byok_in_limit: false,
    ...usage, budgets, effective_budget: effective, local_quotas,
    byok_usage: 0, byok_usage_daily: 0, byok_usage_weekly: 0, byok_usage_monthly: 0,
    is_free_tier: false, is_management_key: false, is_provisioning_key: false,
    creator_user_id: null, organization_id: null, workspace_id: null, allowed_data_regions: ["global"],
    // No separate OpenRouter free-model request pool is enforced locally.
    free_model_daily_requests: { used: 0, limit: -1, remaining: -1 },
    rate_limit: { requests: -1, interval: "10s", note: "This field is deprecated and safe to ignore." },
  };
  if (normalizeQuotaAccess(key.quotaAccess) !== QUOTA_ACCESS_NONE) {
    // Don't load provider handlers for local-only keys. Keep local balances
    // available even when a provider hangs past the extension's request budget.
    const timeout = AbortSignal.timeout(8000);
    const signal = AbortSignal.any([request.signal, timeout]);
    try {
      const { getUpstreamQuota } = await import("@/sse/services/upstreamQuota.js");
      data.upstream_quotas = await Promise.race([
        getUpstreamQuota(key, request, signal),
        new Promise((_, reject) => {
          signal.throwIfAborted();
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
      ]);
    } catch {
      data.upstream_quotas = { mode: key.quotaAccess, error: "unavailable" };
    }
  }
  return { data };
}

export function GET(request) {
  return localQuotaResponse(request, currentKey);
}
