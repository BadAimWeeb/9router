import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { U, parseResetTime } from "./shared.js";

const PLAN = "OpenRouter";
const validAmount = (value) => Number.isFinite(value) && value >= 0;
const resetMessage = (interval) => interval ? `Resets ${interval}` : "Never resets";

export async function getOpenRouterUsage(apiKey, proxyOptions = null) {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "OpenRouter API key not available. Add a key to view usage." };
  }

  const { url, creditsUrl } = U("openrouter");
  const options = { headers: { Authorization: `Bearer ${apiKey.trim()}`, Accept: "application/json" } };
  let data;
  try {
    const response = await proxyAwareFetch(url, options, proxyOptions);
    if (response.status === 401 || response.status === 403) {
      return { plan: PLAN, message: `OpenRouter authentication failed (${response.status}). Check the API key.` };
    }
    if (!response.ok) return { plan: PLAN, message: `OpenRouter usage API error (${response.status}).` };
    data = (await response.json())?.data;
  } catch {
    return { plan: PLAN, message: "Unable to fetch OpenRouter usage right now." };
  }
  if (!data || typeof data !== "object") return { plan: PLAN, message: "OpenRouter usage response did not contain key data." };

  const quotas = {};
  // Account credits need a management key; denied access does not hide per-key quotas.
  const creditLabel = "Account credit balance";
  try {
    const response = await proxyAwareFetch(creditsUrl, options, proxyOptions);
    const credits = response.ok ? (await response.json())?.data : null;
    quotas[creditLabel] = validAmount(credits?.total_credits) && validAmount(credits?.total_usage)
      ? { used: 0, total: credits.total_credits - credits.total_usage, isCreditBalance: true, currency: "USD" }
      : { unavailable: true, emptyMessage: response.status === 403 ? "Requires management key" : "Unavailable" };
  } catch {
    quotas[creditLabel] = { unavailable: true, emptyMessage: "Unavailable" };
  }

  const validBudget = (budget) => validAmount(budget?.limit_usd) && validAmount(budget?.spend_usd);
  let budgets = Array.isArray(data.budgets) ? data.budgets.filter(validBudget) : [];
  if (!budgets.length && validBudget(data.effective_budget)) budgets = [data.effective_budget];
  for (const [index, budget] of budgets.entries()) {
    const resetAt = parseResetTime(budget.resets_at);
    quotas[`Budget ${index + 1} (${budget.scope || "unknown"})`] = {
      used: budget.spend_usd,
      total: budget.limit_usd,
      unit: "USD",
      resetAt,
      ...(!resetAt && { emptyMessage: resetMessage(budget.reset_interval) }),
    };
  }

  if (validAmount(data.limit) && Number.isFinite(data.limit_remaining) && !budgets.some((budget) => budget.scope === "key_limit")) {
    quotas["Key spending limit"] = {
      used: Math.max(0, data.limit - data.limit_remaining),
      total: data.limit,
      unit: "USD",
      emptyMessage: resetMessage(data.limit_reset),
    };
  }

  const daily = data.free_model_daily_requests;
  if (validAmount(daily?.used) && validAmount(daily?.limit)) {
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    quotas["Free models daily (tier policy)"] = {
      used: daily.used, total: daily.limit, unit: "requests", resetAt: midnight.toISOString(),
    };
  }
  return { plan: PLAN, quotas };
}
