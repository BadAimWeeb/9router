import { fetchWithTimeout, parseResetTime, U } from "./shared.js";

const ALLOWANCE_URL = U("tokenharbor").url;
const INACTIVE_WINDOW = "The 7-day window starts with the first request.";

function allowance(name, used, exhausted, resetAt, windowStart) {
  return { name, used, total: 100, unit: "%", exhausted, resetAt, windowStart };
}

function unmeasured(name, emptyMessage) {
  return { name, unavailable: true, emptyMessage, resetAt: null };
}

function isMeasured(used, exhausted) {
  return Number.isInteger(used) && used >= 0 && used <= 100 && typeof exhausted === "boolean";
}

export async function getTokenHarborUsage(apiKey, proxyOptions = null) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key) return { message: "Add a Token Harbor API key to check allowances." };

  try {
    const response = await fetchWithTimeout(ALLOWANCE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "error",
    }, undefined, proxyOptions);

    if (response.status === 401) return { message: "Token Harbor rejected the API key. Check whether it is correct and still active." };
    if (response.status === 403) {
      const body = await response.json().catch(() => null);
      if (body?.error === "email_verification_required") {
        return { message: "Verify your email address in Token Harbor before checking allowances." };
      }
    }
    if (!response.ok) return { message: `Token Harbor allowance lookup failed (HTTP ${response.status}).` };

    const data = await response.json().catch(() => null);
    if (typeof data?.on_plan !== "boolean" || typeof data.activated !== "boolean" || typeof data.models_enabled !== "boolean") {
      return { message: "Token Harbor returned an invalid allowance response." };
    }
    const { activated, on_plan: onPlan } = data;
    const freeUnavailable = data.free_unavailable === true;
    const freeEnabled = data.models_enabled;
    if (activated && (
      (onPlan && !isMeasured(data.plan_used_pct, data.plan_exhausted)) ||
      (freeEnabled && !freeUnavailable && !isMeasured(data.used_pct, data.exhausted))
    )) {
      return { message: "Token Harbor returned an invalid allowance response." };
    }

    const planName = typeof data.plan_name === "string" ? data.plan_name.trim() : "";
    const plan = onPlan ? planName || "Pass allowance" : null;
    const windowStart = activated ? parseResetTime(data.period_started_at) : null;
    const resetAt = activated ? parseResetTime(data.reset_at ?? data.period_ends_at) : null;
    const quotas = {};
    if (onPlan) {
      quotas.pass = activated
        ? allowance(plan, data.plan_used_pct, data.plan_exhausted, resetAt, windowStart)
        : unmeasured(plan, INACTIVE_WINDOW);
    }
    let freeStatus = "";
    if (freeUnavailable) {
      const note = typeof data.free_unavailable_note === "string" ? data.free_unavailable_note.trim() : "";
      freeStatus = note || "Free allowance is unavailable for this account.";
    }
    if (!freeEnabled) {
      if (freeStatus) freeStatus += " ";
      freeStatus += "Free models are disabled in Token Harbor's Data & privacy settings.";
    }
    if (!activated) freeStatus ||= INACTIVE_WINDOW;
    quotas.free = freeStatus
      ? unmeasured("Free allowance", freeStatus)
      : allowance("Free allowance", data.used_pct, data.exhausted, resetAt, windowStart);

    return { plan, quotas, ...(onPlan ? {} : { message: "No active Token Harbor Pass." }) };
  } catch {
    return { message: "Could not reach Token Harbor to check allowances." };
  }
}
