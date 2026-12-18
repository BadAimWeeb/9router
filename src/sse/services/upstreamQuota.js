// Shared by /api/quota and /api/v1/key. Filter before refreshing credentials
// or fetching usage, and apply the same identity policy to rows and errors.
import "open-sse/index.js";

import { getProviderConnections, getSettings } from "@/lib/localDb";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { parseResetTime } from "open-sse/services/usage/shared.js";
import { ALIBABA_CATALOG_PROVIDERS } from "open-sse/config/alibabaCatalog.js";
import { NANO_GPT_PROVIDERS } from "open-sse/config/nanogpt.js";
import { getAlibabaQuota } from "@/lib/alibabaQuota.js";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { USAGE_APIKEY_PROVIDERS, resolveProviderId } from "@/shared/constants/providers";
import { getAllowedQuotaProviders } from "./keyAccess.js";
import { getAntigravityModelFamily } from "./antigravityQuota.js";
import {
  normalizeQuotaAccess,
  QUOTA_ACCESS_NONE,
  QUOTA_ACCESS_FULL,
  QUOTA_ACCESS_AGGREGATE,
  anonymizeConnectionLabel,
} from "@/shared/utils/quotaAccess";

const providerId = (provider) => resolveProviderId(provider).toLowerCase();

const aggregateWindows = new Map([
  ["codex", [["session", "weekly"], ["review_session", "review_weekly"], ["spark_session", "spark_weekly"]]],
  ["claude", [["session (5h)", "weekly (7d)"]]],
  ["opencode-go", [["Rolling", "Weekly", "Monthly"], ["Weekly", "Monthly"]]],
  ["clinepass", [["Session (5h)", "Weekly (7d)", "Monthly"], ["Weekly (7d)", "Monthly"]]],
  ["commandcode", [["Session (5h)", "Weekly"], ["Weekly"]]],
]);

const isExhausted = (q) => q.exhausted ?? (q.total > 0 && q.used >= q.total);

function windowReplenishment(raw, quota, now) {
  const { resetAt, used, total } = quota;
  if (!resetAt || resetAt <= now || raw.unlimited || raw.isCreditBalance || raw.recurring === false || raw.neverExpires) return null;
  const depleted = quota.exhausted === true ? total : Math.min(used, total);
  const amount = raw.nextReplenishAmount === undefined ? depleted : Math.min(raw.nextReplenishAmount, depleted);
  return amount > 0 ? { at: resetAt, amount } : null;
}

function applyGate(quotas, key, constraints, now) {
  const quota = quotas[key];
  if (!quota) return;
  let blocked = false;
  let unlockAt = "";
  for (const q of constraints) {
    if (!q || !isExhausted(q) || (q.resetAt && q.resetAt <= now)) continue;
    blocked = true;
    if (!q.resetAt) { unlockAt = null; break; }
    if (q.resetAt > unlockAt) unlockAt = q.resetAt;
  }
  if (!blocked) return;

  // A short reset cannot restore capacity while a broader limit still blocks it.
  if (isExhausted(quota)) {
    if (!quota.nextReplenishment) unlockAt = null;
    else if (unlockAt && quota.nextReplenishment.at > unlockAt) unlockAt = quota.nextReplenishment.at;
  }
  const refill = quota.nextReplenishment;
  const remaining = isExhausted(quota) ? 0 : Math.max(0, quota.remaining);
  const amount = remaining + (unlockAt && refill && refill.at <= unlockAt ? refill.amount : 0);
  if (unlockAt && amount > 0) quota.nextReplenishment = { at: unlockAt, amount };
  else delete quota.nextReplenishment;
  Object.assign(quota, { used: quota.total, remaining: 0, remainingPercentage: 0, exhausted: true, resetAt: unlockAt });
}

function applyAggregateGates(provider, quotas, monthlyAllowance, now) {
  // Evaluate shorter windows before gating their longer blockers.
  for (const [target, ...blockers] of aggregateWindows.get(provider) || []) {
    const constraints = blockers.map(key => quotas[key]);
    if (provider === "commandcode" && monthlyAllowance) constraints.push(monthlyAllowance);
    applyGate(quotas, target, constraints, now);
  }
  if (provider !== "antigravity") return;

  for (const key of Object.keys(quotas)) {
    // Keep real weekly and per-model rows; never invent a missing 5h window.
    const family = key.endsWith("_session") ? key.slice(0, -8) : getAntigravityModelFamily(key);
    if (!family) continue;
    const weekly = quotas[`${family}_weekly`] ?? (family === "gemini_argon" && !quotas.gemini_argon_session ? quotas.gemini_weekly : null);
    applyGate(quotas, key, [weekly], now);
  }
}

/**
 * Aggregation for "anonymized-aggregate" mode. Connections sharing a provider
 * merge into one row per provider when every member carries numeric
 * used/total for all quota keys; unaggregatable groups (single member,
 * missing numbers) stay as labeled per-connection rows. Nothing
 * user-identifying escapes in either branch.
 */
function aggregateQuotas(rows) {
  const byProvider = new Map();
  for (const row of rows) {
    if (!byProvider.has(row.provider)) byProvider.set(row.provider, []);
    byProvider.get(row.provider).push(row);
  }
  const aggregates = [];
  const fallbacks = [];
  for (const [provider, members] of byProvider) {
    // Multiple API keys may share one console quota, member budget, or subscription.
    if (members.length < 2 || provider === "opencode-zen" || provider === "inference-net" || provider === "tokenharbor" || NANO_GPT_PROVIDERS.includes(provider) || ALIBABA_CATALOG_PROVIDERS.includes(provider)) { fallbacks.push(...members); continue; }
    // Every row in a group must carry numeric totals for "used"/"total" keys.
    const quotaKeys = new Set();
    for (const m of members) {
      for (const k of Object.keys(m.quotas || {})) quotaKeys.add(k);
    }
    if (quotaKeys.size === 0) { fallbacks.push(...members); continue; }

    const agg = {};
    let aggregatable = true;
    for (const k of quotaKeys) {
      const { unit, resetAt } = members[0].quotas[k] || {};
      let sharedReset = resetAt;
      let nextReplenishment;
      let used = 0, total = 0;
      for (const m of members) {
        const q = m.quotas?.[k];
        if (!q || q.unit !== unit || q.isCreditBalance) { aggregatable = false; break; }
        if (q.resetAt !== resetAt) sharedReset = null;
        used += q.used; total += q.total;
        const refill = q.nextReplenishment;
        if (refill && (!nextReplenishment || refill.at < nextReplenishment.at)) nextReplenishment = { ...refill };
        else if (refill && refill.at === nextReplenishment?.at) nextReplenishment.amount += refill.amount;
      }
      if (!aggregatable) break;
      agg[k] = { used, total, ...(unit ? { unit } : {}), ...(sharedReset ? { resetAt: sharedReset } : {}),
        ...(nextReplenishment ? { nextReplenishment } : {}) };
    }
    if (!aggregatable) { fallbacks.push(...members); continue; }

    aggregates.push({
      provider,
      label: `${provider} (${members.length})`,
      connections: members.length,
      quotas: agg,
      resetAt: null,
    });
  }
  return { aggregates, fallbacks };
}

function anonymizeConnection(connection, machineId) {
  const label = anonymizeConnectionLabel(connection, machineId);
  return {
    id: label,
    provider: connection.provider,
    name: label,
    email: null,
  };
}

function pct(used, total) {
  if (total === 0 || total === null || total === undefined) return null;
  return Math.round(((total - used) / total) * 100);
}

async function fetchConnectionQuota(connection, machineId, { anonymized, aggregate, force, signal }) {
  const isOAuth = connection.authType === "oauth";
  const isApikeyAuth = connection.authType === "apikey" || connection.authType === "api_key";
  const isApikeyEligible = isApikeyAuth && USAGE_APIKEY_PROVIDERS.includes(connection.provider);
  if (!isOAuth && !isApikeyEligible) return null;

  let proxyOptions = null;
  try {
    const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData);
    proxyOptions = {
      connectionProxyEnabled: proxyConfig.connectionProxyEnabled === true,
      connectionProxyUrl: proxyConfig.connectionProxyUrl || "",
      connectionNoProxy: proxyConfig.connectionNoProxy || "",
      vercelRelayUrl: proxyConfig.vercelRelayUrl || "",
      strictProxy: false,
    };
  } catch {}

  let conn = connection;
  try {
    if (isOAuth) {
      const result = await refreshAndUpdateCredentials(conn, false, proxyOptions);
      conn = result.connection;
      if (conn.provider !== connection.provider) return null;
    }
  } catch {
    console.warn(`[Quota API] credential refresh failed for ${connection.provider}`);
    return null;
  }

  if (signal?.aborted) return null;
  try {
    const usage = ALIBABA_CATALOG_PROVIDERS.includes(conn.provider)
      ? await getAlibabaQuota(conn, { force })
      : await getUsageForProvider(conn, proxyOptions, { force });
    if (!usage || typeof usage !== "object") return null;
    if (usage.message && !usage.quotas) return null; // provider not implemented / auth expired

    const quotas = Object.create(null);
    const now = new Date().toISOString();
    for (const [quotaName, q] of Object.entries(usage.quotas || {})) {
      if (Number.isFinite(q?.used) && Number.isFinite(q.total)) {
        quotas[quotaName] = {
          used: q.used,
          total: q.total,
          remaining: conn.provider === "nanogpt" && Number.isFinite(q.remaining) ? q.remaining : q.total - q.used,
          remainingPercentage: conn.provider === "nanogpt" && Number.isFinite(q.remainingPercentage)
            ? q.remainingPercentage : q.unit === "USD" && q.total === 0 ? 0 : pct(q.used, q.total),
          resetAt: parseResetTime(q.resetAt ?? q.resets_at ?? q.resetTime ?? q.window?.resetAt),
          ...(typeof q.unit === "string" ? { unit: q.unit } : {}),
          ...(typeof q.exhausted === "boolean" ? { exhausted: q.exhausted } : {}),
          ...(q.exhausted === true ? { remaining: 0, remainingPercentage: 0 } : {}),
          ...(q.isCreditBalance === true ? { isCreditBalance: true, remainingPercentage: null,
            ...(typeof q.currency === "string" ? { currency: q.currency } : {}) } : {}),
        };
        if (aggregate) {
          const refill = windowReplenishment(q, quotas[quotaName], now);
          if (refill) quotas[quotaName].nextReplenishment = refill;
        }
      }
    }
    if (aggregate) applyAggregateGates(conn.provider, quotas, usage.monthlyAllowance, now);

    const identity = anonymized ? anonymizeConnection(connection, machineId) : {
      id: connection.id,
      provider: connection.provider,
      name: connection.name || null,
      email: connection.email || null,
    };

    return {
      ...identity,
      authType: connection.authType,
      isActive: connection.isActive !== false,
      plan: !anonymized && typeof usage.plan === "string" ? usage.plan : null,
      message: null,
      downloadedAt: now,
      quotas,
      // Provider messages can contain account details or raw HTTP errors.
      rawMessage: null,
    };
  } catch {
    console.warn(`[Quota API] fetch failed for ${connection.provider}`);
    return null;
  }
}

export async function getUpstreamQuota({ quotaAccess, quotaProviders, access }, request, signal = request.signal) {
  const mode = normalizeQuotaAccess(quotaAccess);
  if (mode === QUOTA_ACCESS_NONE) return null;
  const force = new URL(request.url).searchParams.get("force") === "1";
  const anonymized = mode !== QUOTA_ACCESS_FULL;
  const allowed = quotaProviders == null
    ? await getAllowedQuotaProviders(access)
    : new Set(quotaProviders.map(providerId));
  if (allowed?.size === 0) {
    return { mode, aggregated: [], connections: [], errors: [], ...(anonymized ? {} : { quotaVisibility: {} }) };
  }
  const machineId = anonymized ? await getConsistentMachineId("9r-quota-anon") : null;
  const all = await getProviderConnections();
  const connections = allowed ? all.filter(c => allowed.has(providerId(c.provider))) : all;

  // Bound simultaneous provider requests without serializing every account.
  // Preserve connection order even when providers complete out of order.
  const results = [];
  const errors = [];
  const batchSize = 4;
  for (let i = 0; i < connections.length; i += batchSize) {
    signal?.throwIfAborted();
    const batch = connections.slice(i, i + batchSize);
    const rows = await Promise.all(batch.map(c => fetchConnectionQuota(c, machineId, {
      anonymized, aggregate: mode === QUOTA_ACCESS_AGGREGATE, force, signal,
    })));
    for (const [index, row] of rows.entries()) {
      if (row) results.push(row);
      else {
        const c = batch[index];
        errors.push({ provider: c.provider, connectionId: anonymized ? anonymizeConnectionLabel(c, machineId) : c.id, error: "unavailable" });
      }
    }
  }

  if (mode === QUOTA_ACCESS_AGGREGATE) {
    const { aggregates, fallbacks } = aggregateQuotas(results);
    return { mode, aggregated: aggregates, connections: fallbacks, errors };
  }
  const payload = { mode, aggregated: [], connections: results, errors };
  if (mode === QUOTA_ACCESS_FULL) {
    const visibility = (await getSettings())?.quotaVisibility || {};
    payload.quotaVisibility = allowed
      ? Object.fromEntries(Object.entries(visibility).filter(([provider]) => allowed.has(providerId(provider))))
      : visibility;
  }
  return payload;
}
