import { fetchWithTimeout, parseResetTime, U } from "./shared.js";

// https://inference.net/docs/api-keys/#plan-keys - prepaid keys have no plan meter.
export async function getInferenceNetUsage(apiKey, proxyOptions) {
  if (!apiKey?.trim()) return { message: "Add an Inference.net API key to view usage." };
  const response = await fetchWithTimeout(U("inference-net").url, {
    headers: { Authorization: `Bearer ${apiKey.trim()}` },
  }, 10000, proxyOptions);
  if (response.status === 404) {
    return { message: "No active Inference Pass for this key. Check prepaid credits at https://inference.net/dashboard/billing/." };
  }
  if (!response.ok) return { message: `Inference.net usage API error (${response.status}).` };

  const data = await response.json();
  const quotas = {};
  for (const allowance of Array.isArray(data?.allowances) ? data.allowances : []) {
    if (!Number.isFinite(allowance?.used_percent)) continue;
    const name = allowance.id === "usage" ? "Allowance" : allowance.id;
    quotas[`${name} (${allowance.window})`] = {
      used: allowance.used_percent, total: 100, unit: "%",
      resetAt: parseResetTime(allowance.resets_at),
    };
  }

  const overage = data?.overage;
  const details = [];
  if (Number.isFinite(overage?.spent_usd) && Number.isFinite(overage.cap_usd)) {
    const now = new Date();
    quotas["Monthly overage"] = {
      used: overage.spent_usd, total: overage.cap_usd, unit: "USD",
      resetAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
    };
    if (!overage.enabled) details.push(overage.paused ? "Overage paused." : "Overage disabled.");
  }
  if (!Object.keys(quotas).length) return { message: "Inference.net returned no plan usage data." };
  if (data.enforcement_warning) details.push("This plan has a usage policy warning.");
  if (Number.isFinite(data.in_flight?.limit)) details.push(`Full-speed concurrency limit: ${data.in_flight.limit}.`);
  if (data.lane) details.push(`Hosted lane: ${data.lane.replaceAll("_", " ")}.`);
  return {
    plan: data.plan?.plan ? `Inference Pass (${data.plan.plan})` : "Inference Pass",
    quotas,
    message: details.join(" ") || null,
  };
}
