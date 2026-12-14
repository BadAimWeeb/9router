import { localQuotaResponse, quotaOptions } from "@/sse/handlers/localQuota.js";

export const dynamic = "force-dynamic";
export const OPTIONS = quotaOptions;

function kimiUsage(_key, snapshot) {
  // Kimi clients treat `usage` as a weekly balance. Keep every actual limit
  // in `limits` instead, including the base budget and non-resetting quotas.
  const limits = snapshot.quotas.map(({ name, status, mode, conditional }) => {
    const { limit, used, resetsAt } = status;
    const unit = limit.type === "usd" ? "USD" : "tokens";
    return {
      name: `${name}${mode === "hard" ? (conditional ? " · conditional cap" : " · global cap") : ""} (${unit})`,
      detail: { limit: limit.value, used, remaining: Math.max(0, limit.value - used), resetTime: resetsAt },
    };
  });
  if (!limits.length) return { totalQuota: { name: "Spend (USD)", used: snapshot.usage.usage } };
  return { limits };
}

export function GET(request) {
  return localQuotaResponse(request, kimiUsage);
}
