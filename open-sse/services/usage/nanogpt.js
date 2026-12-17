import { createHash } from "node:crypto";
import { PROVIDERS } from "../../providers/index.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime, toFiniteNumber } from "./shared.js";

const config = PROVIDERS.nanogpt;
const plan = "NanoGPT Pro";

function fail(message, status = 503) {
  throw Object.assign(new Error(message), { status });
}

async function readAccount(url, apiKey, proxyOptions, signal, method = "GET") {
  if (typeof apiKey !== "string" || !apiKey.trim()) fail("NanoGPT API key required.", 401);
  const timeout = AbortSignal.timeout(10000);
  const response = await proxyAwareFetch(url, {
    method,
    headers: { Authorization: `Bearer ${apiKey.trim()}`, Accept: "application/json" },
    cache: "no-store",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }, proxyOptions);
  if (response.status === 401 || response.status === 403) fail("NanoGPT rejected this API key.", response.status);
  if (!response.ok) fail(`NanoGPT account check failed (HTTP ${response.status}).`, response.status === 429 ? 429 : 503);
  return response.json();
}

function usageWindow(limit, window, unit) {
  if (!Number.isFinite(limit) || limit <= 0) return null;
  if (window?.degraded || !Number.isFinite(window?.used) || window.used < 0) return { degraded: true };
  const available = Math.max(0, limit - window.used);
  const remaining = Number.isFinite(window.remaining) ? Math.max(0, Math.min(available, window.remaining)) : available;
  return {
    used: window.used, total: limit, remaining,
    remainingPercentage: Math.round(remaining / limit * 100),
    resetAt: parseResetTime(window.resetAt),
    unit, unlimited: false,
  };
}

async function subscription(apiKey, proxyOptions, signal) {
  const data = await readAccount(config.usage.url, apiKey, proxyOptions, signal);
  if (data?.active !== true || data.state === "inactive") fail("An active NanoGPT subscription is required.", 403);
  return {
    routing: data.routing,
    images: usageWindow(data.limits?.dailyImages, data.dailyImages, "images"),
    quota: usageWindow(data.limits?.weeklyInputTokens, data.weeklyInputTokens, "input-token units"),
  };
}

// The subscription URL filters models but doesn't enforce billing. Verify the
// key's server-side billing restriction on each dispatch, including saved keys
// edited outside the dashboard. A routing recommendation alone isn't proof.
// `media: "image"` checks the daily image allowance instead of weekly tokens.
export async function validateNanoGptKey(provider, apiKey, proxyOptions = null, { signal, model, media, count = 1 } = {}) {
  const paid = provider === "nanogpt-payg";
  const [key, coverage] = await Promise.all([
    readAccount(PROVIDERS[provider].validateUrl, apiKey, proxyOptions, signal),
    paid ? null : subscription(apiKey, proxyOptions, signal),
  ]);
  if (key?.status?.toLowerCase() !== "active" || (key.expiresAt && Date.parse(key.expiresAt) <= Date.now())) {
    fail("NanoGPT API key is not active.", 401);
  }
  const billing = key.budget_diagnostics;
  if (paid) {
    if (billing?.effective_billing_mode === "subscription_only" || billing?.billing_mode === "subscription_only") {
      fail("Subscription only keys cannot spend a balance. Use NanoGPT Pro or a separate Pay-as-you-go only or Subscription first key.", 403);
    }
  } else if (billing?.effective_billing_mode !== "subscription_only") {
    fail("Set this NanoGPT API key’s Billing mode to Subscription only. For balance billing, use NanoGPT Pay-As-You-Go instead.", 403);
  }
  if (!paid && media !== "image") checkWeeklyUsage(coverage.quota);
  if (!model) return;
  if (key.allowedModelsMode === "custom" && key.allowedModels?.[model] !== true) {
    fail("This model is not enabled for the NanoGPT API key.", 403);
  }
  if (paid) return;
  const { quota, routing, images } = coverage;
  if (media === "image") {
    if (!images) fail("This NanoGPT Pro plan has no daily image allowance. Use NanoGPT Pay-As-You-Go for images.", 403);
    if (images.degraded) fail("NanoGPT daily image usage is temporarily unavailable.");
    if (images.remaining < count) fail("NanoGPT daily image allowance exhausted. Balance fallback is disabled.", 429);
    return;
  }
  if (!quota.remaining || routing?.subscriptionQuotaAvailable === false) {
    fail("NanoGPT subscription quota exhausted. Balance fallback is disabled.", 429);
  }
  if (routing?.recommendedMode && routing.recommendedMode !== "subscription") {
    fail("NanoGPT subscription routing is unavailable. Balance fallback is disabled.");
  }
}

function checkWeeklyUsage(quota) {
  if (!quota) fail("NanoGPT did not report a weekly input-token allowance.");
  if (quota.degraded) fail("NanoGPT weekly input-token usage is temporarily unavailable.");
}

export async function getNanoGptUsage(apiKey, proxyOptions) {
  try {
    const { quota, images } = await subscription(apiKey, proxyOptions);
    const quotas = {};
    if (quota && !quota.degraded) quotas.Weekly = quota;
    if (images && !images.degraded) quotas["Daily images"] = images;
    if (!Object.keys(quotas).length) checkWeeklyUsage(quota);
    return { plan, quotas };
  } catch (error) {
    return { plan, message: error.status ? error.message : "Unable to retrieve NanoGPT subscription usage." };
  }
}

const balanceCache = new Map();

// /check-balance is read-only but rate-limited per IP. Share simultaneous
// dashboard checks briefly, without retaining keys or wallet addresses.
export async function getNanoGptPaygUsage(apiKey, proxyOptions, force = false) {
  const plan = "NanoGPT Pay-As-You-Go";
  if (typeof apiKey !== "string" || !apiKey.trim()) return { plan, message: "NanoGPT API key required." };
  const key = createHash("sha256").update(apiKey).digest("hex");
  const now = Date.now();
  for (const [id, entry] of balanceCache) if (entry.expiresAt <= now) balanceCache.delete(id);
  if (!force && balanceCache.has(key)) return balanceCache.get(key).request;
  const request = readPaidUsage(apiKey, proxyOptions, plan);
  balanceCache.set(key, { request, expiresAt: now + 15_000 });
  return request;
}

async function readPaidUsage(apiKey, proxyOptions, plan) {
  const config = PROVIDERS["nanogpt-payg"];
  const [balance, current] = await Promise.allSettled([
    readAccount(config.usage.url, apiKey, proxyOptions, null, "POST"),
    readAccount(config.validateUrl, apiKey, proxyOptions),
  ]);
  const quotas = {};
  const wallet = balance.value;
  const spendable = toFiniteNumber(wallet?.usd_spendable_balance, null);
  const usd = spendable ?? toFiniteNumber(wallet?.usd_balance, null);
  const nano = toFiniteNumber(wallet?.nano_balance, null);
  function credit(name, total, currency) {
    if (total === null) return;
    quotas[name] = { total, used: 0, isCreditBalance: true, currency, unit: currency, resetAt: null };
  }
  credit(spendable === null ? "USD balance" : "Spendable USD", usd, "USD");
  credit("Nano balance", nano, "NANO");
  const budgets = current.value?.budget_diagnostics?.budgets;
  for (const budget of Array.isArray(budgets) ? budgets : []) {
    if (budget?.currency !== "USD" || !["available", "exhausted"].includes(budget.status)) continue;
    if (!Number.isFinite(budget.limit) || !Number.isFinite(budget.spent) || typeof budget.source !== "string") continue;
    const name = budget.source.replaceAll("_", " ").replace("api key", "API key");
    quotas[name] = { used: budget.spent, total: budget.limit, unit: "USD", resetAt: parseResetTime(budget.resets_at) };
  }
  if (Object.keys(quotas).length) return { plan, quotas };
  return { plan, message: balance.reason?.status ? balance.reason.message : "NanoGPT did not report a balance or spending limit." };
}
