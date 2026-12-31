import { keyVersion } from "@/shared/utils/apiKey";
import { getAdapter } from "../driver.js";
import { keyLimitStatus, limitPeriodBounds } from "@/shared/utils/keyLimits.js";
import { readAssignedQuotaSets } from "./quotaSetsRepo.js";
import { getKeyModelGroups } from "./keyModelGroupsRepo.js";
import { limitFromColumns, readApiKeyPeriodUsage } from "./apiKeysRepo.js";

// Match resolved models (including combo members), never client-supplied labels.
// Resolve each distinct selector once per invocation, even across rates and quotas.
async function matchingRules(sets, provider, model, includeRates, capsOnly = false) {
  const { getModelInfo, getComboModels } = await import("@/sse/services/model.js");
  const target = `${provider}/${model}`.toLowerCase();
  let groups;
  const memo = new Map();
  async function matches(entry, parents) {
    if (parents?.has(entry)) return false;
    if (memo.has(entry)) return memo.get(entry);
    let members;
    if (entry.toLowerCase().startsWith("@group/")) {
      groups ??= await getKeyModelGroups();
      members = groups.find(g => g.id.toLowerCase() === entry.slice(7).toLowerCase())?.allow || [];
    } else if (!entry.includes("/")) {
      members = await getComboModels(entry);
    }
    let match = false;
    if (members) {
      const path = new Set(parents).add(entry);
      for (const member of members) {
        if (await matches(member, path)) { match = true; break; }
      }
    } else {
      const info = await getModelInfo(entry);
      match = info?.model === "*" ? info.provider?.toLowerCase() === provider?.toLowerCase()
        : `${info?.provider}/${info?.model}`.toLowerCase() === target;
    }
    memo.set(entry, match);
    return match;
  }
  async function inScope(scope) {
    if (!scope.length) return true;
    for (const entry of scope) if (await matches(entry)) return true;
    return false;
  }
  const quotas = [];
  let rate;
  for (const set of sets) {
    for (const quota of set.quotas) {
      if (capsOnly && quota.mode !== "hard") continue;
      if (await inScope(quota.scope)) quotas.push({ ...quota, setId: set.id });
    }
    if (!includeRates || rate) continue;
    for (const rule of set.rates) {
      if (await inScope(rule.scope)) { rate = rule; break; }
    }
  }
  return { quotas, rate };
}

function quotaStatus(db, keyId, setId, quota, now) {
  const { type, value, reset } = quota;
  const { start, end } = limitPeriodBounds(reset, now);
  const usage = db.get(`SELECT SUM(cost) AS cost, SUM(tokens) AS tokens FROM quotaUsage
    WHERE keyId = ? AND setId = ? AND quotaId = ?${start ? " AND day >= ? AND day < ?" : ""}`,
    start ? [keyId, setId, quota.id, start.toISOString(), end.toISOString()] : [keyId, setId, quota.id]);
  return keyLimitStatus({ limit: { type, value, reset } }, usage, now);
}

export async function getQuotaSummary(key, now = new Date()) {
  const db = await getAdapter();
  return summarizeQuotas(db, key, readAssignedQuotaSets(db, key), now);
}

function summarizeQuotas(db, key, sets, now) {
  const quotaSetNames = [];
  const quotaStatuses = [];
  for (const set of sets) {
    if (set !== key.personalQuotaSet) quotaSetNames.push(set.name);
    for (const q of set.quotas) {
      quotaStatuses.push({
        setId: set.id, setName: set.name, id: q.id, name: q.name,
        mode: q.mode ?? "weighted", conditional: q.scope.length > 0,
        weight: q.weight, stopOnExhaustion: q.stopOnExhaustion,
        status: quotaStatus(db, key.id, set.id, q, now),
      });
    }
  }
  quotaStatuses.sort((a, b) => b.weight - a.weight);
  return { quotaSetNames, baseWeight: sets[0]?.baseWeight ?? 0, quotaStatuses };
}

// Admission and settlement must agree on which balances share a charge. Never
// partially debit a tier, even when only one of its members is exhausted.
function selectBalances(db, key, quotas, baseWeight, now, settling = false) {
  return chooseTier(key.limit, quotas, baseWeight, settling,
    q => quotaStatus(db, key.id, q.setId, q, now),
    () => baseStatus(db, key, now));
}

function baseStatus(db, key, now) {
  return keyLimitStatus(key, readApiKeyPeriodUsage(db, key.key, key.limit.reset, now, key.limit.mode, key.id), now);
}

// Caps constrain every matching tier but never create a fallback tier of their own.
// On settlement always record a returned result, even if another request hit a cap first.
function chooseTier(limit, quotas, baseWeight, settling, getStatus, getBaseStatus) {
  const tiers = new Map();
  const hardBase = limit?.mode === "hard";
  if (hardBase && !settling) {
    const status = getBaseStatus();
    if (status.blocked) return { blocked: status };
  }
  if (limit && !hardBase) tiers.set(baseWeight, []);
  let caps;
  for (const quota of quotas) {
    if (quota.mode === "hard") {
      if (!settling) {
        const status = getStatus(quota);
        if (status.blocked) return { blocked: status };
      }
      (caps ??= []).push(quota);
      continue;
    }
    if (!tiers.has(quota.weight)) tiers.set(quota.weight, []);
    tiers.get(quota.weight).push(quota);
  }
  if (!tiers.size) return { base: true, quotas: caps ?? [] };

  function selected(base, tier, blocked) {
    return { base: hardBase || base, quotas: caps ? tier.concat(caps) : tier, blocked };
  }

  const weights = [...tiers.keys()].sort((a, b) => b - a);
  for (const weight of weights) {
    const tier = tiers.get(weight);
    const base = !hardBase && weight === baseWeight;
    const last = weight === weights.at(-1);
    // Returned jobs may exceed the last eligible tier. Charge it rather than
    // dropping the result or recording spend against an unrelated balance.
    if (last && settling) return selected(base, tier);
    let blocked = null;
    for (const quota of tier) {
      const status = getStatus(quota);
      if (!status.blocked) continue;
      if (quota.stopOnExhaustion) return selected(base, tier, status);
      blocked ??= status;
    }
    if (!blocked && base && limit) {
      const status = getBaseStatus();
      if (status.blocked) blocked = status;
    }
    if (!blocked || last) return selected(base, tier, blocked);
  }
}

// Current-key clients need one charge per invocation, not the sum of all
// overlapping budgets. OpenRouter's usage windows are UTC; enforced limits
// retain the server-local reset boundaries used for request admission.
function usageTotals(db, key, now) {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const week = day - ((now.getUTCDay() + 6) % 7) * 86400000;
  const month = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  return db.get(`SELECT TOTAL(amount) AS usage,
      TOTAL(amount) FILTER (WHERE timestamp >= ?) AS usage_daily,
      TOTAL(amount) FILTER (WHERE timestamp >= ?) AS usage_weekly,
      TOTAL(amount) FILTER (WHERE timestamp >= ?) AS usage_monthly
    FROM (SELECT timestamp, COALESCE(billedCost, baseCost, cost) AS amount FROM usageHistory WHERE apiKey IN (?, ?))`,
    [new Date(day).toISOString(), new Date(week).toISOString(), new Date(month).toISOString(), key.key, `id:${key.id}`]);
}

export async function getLocalQuotaSnapshot(key, now) {
  const db = await getAdapter();
  const sets = readAssignedQuotaSets(db, key);
  const { quotaStatuses: quotas, baseWeight } = summarizeQuotas(db, key, sets, now);
  const base = key.limit ? {
    mode: key.limit.mode ?? "weighted", conditional: false, weight: key.limit.mode === "hard" ? 0 : baseWeight,
    name: key.limit.mode === "hard" ? "Key cap" : "Base budget", stopOnExhaustion: key.limit.mode === "hard",
    status: baseStatus(db, key, now),
  } : null;
  // There is no single effective budget when different models use different tiers.
  const choice = quotas.some(q => q.conditional) ? null
    : chooseTier(key.limit, quotas, baseWeight, false, q => q.status, () => base.status);
  if (base) {
    const index = quotas.findIndex(q => q.weight < base.weight);
    quotas.splice(index < 0 ? quotas.length : index, 0, base);
  }
  // Only the current-key and uncapped LiteLLM views need lifetime history.
  return { base, quotas, choice, get usage() { return usageTotals(db, key, now); } };
}

export async function checkModelBudget(key, provider, model, now = new Date(), capsOnly = false) {
  const db = await getAdapter();
  const sets = readAssignedQuotaSets(db, key);
  const { quotas } = await matchingRules(sets, provider, model, false, capsOnly);
  const limit = capsOnly && key.limit?.mode !== "hard" ? null : key.limit;
  return selectBalances(db, limit === key.limit ? key : { ...key, limit }, quotas, sets[0]?.baseWeight ?? 0, now);
}

async function billableCost(entry, rate, synthetic, input, output) {
  if (rate?.mode === "fixed") return rate.value;
  const perMillion = price => (input * price.input + output * price.output) / 1_000_000;
  if (rate?.mode === "perMillion") return perMillion(rate);
  let cost = entry.cost;
  // An explicit upstream zero and a known free model are both real prices.
  if (!cost && entry.costSource === "estimate" && (input || output)) {
    const { getPricingForModel } = await import("./pricingRepo.js");
    const pricing = await getPricingForModel(entry.provider, entry.model);
    if (!pricing || !Number.isFinite(pricing.input) || !Number.isFinite(pricing.output)) cost = perMillion(synthetic);
  }
  return cost * (rate?.value ?? 1);
}

export async function prepareQuotaCharge(db, entry, input, output) {
  if (!entry.apiKey) return { usageKey: null, charge: null };
  const fields = `SELECT id, key, quotaSetIds, personalQuotaSet, limitType, limitValue, limitReset, limitMode FROM apiKeys`;
  // Only accounting may resolve retired credentials, never request admission.
  const row = db.get(`${fields} WHERE key = ?`, [entry.apiKey]) ??
    db.get(`${fields} WHERE id = (SELECT keyId FROM retiredApiKeys WHERE digest = ?)`, [keyVersion(entry.apiKey)]);
  if (!row) return { usageKey: entry.apiKey, charge: null };
  const usageKey = `id:${row.id}`;
  if (row.quotaSetIds === "[]" && row.personalQuotaSet === null) return { usageKey, charge: null };
  const sets = readAssignedQuotaSets(db, {
    quotaSetIds: JSON.parse(row.quotaSetIds), personalQuotaSet: JSON.parse(row.personalQuotaSet),
  });
  const { quotas, rate } = await matchingRules(sets, entry.provider, entry.model, true);
  const success = !entry.status || entry.status === "ok" || entry.status === "success" || /^2\d\d$/.test(entry.status);
  const cost = success ? await billableCost(entry, rate, sets[0].synthetic, input, output) : 0;
  const key = { id: row.id, key: row.key, limit: limitFromColumns(row) };
  return { usageKey, charge: { key, baseWeight: sets[0].baseWeight, quotas, cost, tokens: success ? input + output : 0 } };
}

// Called after deduplication, inside the usage history transaction. Keep the
// provider's actual spend intact; baseCost/baseTokens are key accounting only.
export function settleQuotaCharge(db, charge, timestamp) {
  const { key, quotas, cost, tokens } = charge;
  if (!cost && !tokens) return { baseCost: 0, baseTokens: 0 };
  const now = new Date(timestamp);
  const choice = selectBalances(db, key, quotas, charge.baseWeight, now, true);
  const day = limitPeriodBounds("daily", now).start.toISOString();
  for (const q of choice.quotas) {
    db.run(`INSERT INTO quotaUsage(keyId, setId, quotaId, day, cost, tokens) VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(keyId, setId, quotaId, day) DO UPDATE SET cost = cost + excluded.cost, tokens = tokens + excluded.tokens`,
      [key.id, q.setId, q.id, day, cost, tokens]);
  }
  return { baseCost: choice.base ? cost : 0, baseTokens: choice.base ? tokens : 0 };
}
