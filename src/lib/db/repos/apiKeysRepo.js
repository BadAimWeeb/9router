import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { keyAccessFromColumns, keyAccessToColumns } from "@/shared/utils/keyAccess.js";
import { normalizeQuotaAccess, validateQuotaProviders } from "@/shared/utils/quotaAccess.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { purgeRetainedPrompts } from "@/lib/promptRetention.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { isKeyExpired, limitPeriodBounds, validateKeyLimitInput } from "@/shared/utils/keyLimits.js";

export function limitFromColumns(row) {
  if (!row.limitType || !(row.limitValue > 0)) return null;
  const limit = { type: row.limitType, value: row.limitValue, reset: row.limitReset || "never" };
  if (row.limitMode === "hard") limit.mode = row.limitMode;
  return limit;
}

export function limitToColumns(limit) {
  return [limit?.type ?? null, limit?.value ?? null, limit?.reset ?? null, limit?.mode ?? "weighted"];
}

function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    note: row.note || null,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    promptRetentionEnabled: row.promptRetentionEnabled === 1 || row.promptRetentionEnabled === true,
    announce1mVariants: row.announce1mVariants === 1 || row.announce1mVariants === true,
    tokenSaverOverride: row.tokenSaverOverride === "off" ? "off" : "inherit",
    customPromptOverride: parseJson(row.customPromptOverride, null),
    createdAt: row.createdAt,
    access: keyAccessFromColumns(row.accessRestricted, row.accessAllow),
    limit: limitFromColumns(row),
    quotaSetIds: JSON.parse(row.quotaSetIds),
    personalQuotaSet: row.personalQuotaSet === null ? null : JSON.parse(row.personalQuotaSet),
    allowAsyncWithQuota: !!row.allowAsyncWithQuota,
    expiresAt: row.expiresAt || null,
    quotaAccess: normalizeQuotaAccess(row.quotaAccess),
    // Only SQL NULL inherits. Corrupt stored filters must never broaden scope.
    quotaProviders: row.quotaProviders == null ? null : validateQuotaProviders(parseJson(row.quotaProviders, [])).value ?? [],
  };
}

// Validate the per-key custom prompt override payload: null (follow global
// settings) or { enabled: boolean, prompt: string }. Throws on malformed input.
export function validateCustomPromptOverride(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("customPromptOverride must be null or { enabled, prompt }");
  }
  if (typeof value.enabled !== "boolean" || typeof value.prompt !== "string") {
    throw new Error("customPromptOverride must be { enabled: boolean, prompt: string }");
  }
  if (value.prompt.length > 20000) {
    throw new Error("customPromptOverride.prompt must be at most 20000 characters");
  }
  return { enabled: value.enabled, prompt: value.prompt };
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

// Used by the /v1 handlers to read the presented key's access settings.
export async function getApiKeyByKey(key) {
  if (!key) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE key = ?`, [key]);
  return rowToKey(row);
}

export async function createApiKey(name, machineId, limits = {}) {
  if (!machineId) throw new Error("machineId is required");
  const checked = validateKeyLimitInput(limits);
  if (!checked.ok) throw new Error(checked.error);
  const providers = validateQuotaProviders(limits.quotaProviders ?? null);
  if (!providers.ok) throw new Error(providers.error);
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  const result = generateApiKeyWithMachine(machineId);
  const apiKey = {
    id: uuidv4(),
    name,
    note: null,
    key: result.key,
    machineId,
    isActive: true,
    promptRetentionEnabled: false,
    announce1mVariants: false,
    tokenSaverOverride: "inherit",
    customPromptOverride: null,
    createdAt: new Date().toISOString(),
    access: { restricted: false, allow: [] },
    limit: checked.value.limit ?? null,
    quotaSetIds: [],
    personalQuotaSet: null,
    allowAsyncWithQuota: false,
    expiresAt: checked.value.expiresAt ?? null,
    quotaAccess: normalizeQuotaAccess(limits.quotaAccess),
    quotaProviders: providers.value,
  };
  const cols = keyAccessToColumns(KEY_ACCESS_UNRESTRICTED);
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow, note, limitType, limitValue, limitReset, limitMode, expiresAt, quotaAccess, quotaProviders) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [apiKey.id, apiKey.key, apiKey.name, apiKey.machineId, 1, apiKey.createdAt, cols.accessRestricted, cols.accessAllow, apiKey.note,
      ...limitToColumns(apiKey.limit), apiKey.expiresAt, apiKey.quotaAccess, providers.value && stringifyJson(providers.value)]
  );
  return apiKey;
}

export async function rotateApiKey(id, version) {
  const db = await getAdapter();
  const { generateApiKeyWithMachine, keyVersion } = await import("@/shared/utils/apiKey");
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT key, machineId FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    if (keyVersion(row.key) !== version) {
      result = { conflict: true };
      return;
    }
    const { key } = generateApiKeyWithMachine(row.machineId);
    db.run(`UPDATE apiKeys SET key = ? WHERE id = ?`, [key, id]);
    db.run(`INSERT OR REPLACE INTO retiredApiKeys(digest, keyId) VALUES(?, ?)`, [version, id]);
    // Older history used the bearer secret. Never copy a replacement into logs.
    db.run(`UPDATE usageHistory SET apiKey = ? WHERE apiKey = ?`, [`id:${id}`, row.key]);
    result = { id, key, version: keyVersion(key) };
  });
  return result;
}

export async function updateApiKey(id, data) {
  if (data.limit !== undefined) {
    const checked = validateKeyLimitInput(data);
    if (!checked.ok) throw new Error(checked.error);
    data = { ...data, ...checked.value };
  }
  if (Object.hasOwn(data, "allowAsyncWithQuota") && typeof data.allowAsyncWithQuota !== "boolean") {
    throw new Error("allowAsyncWithQuota must be a boolean");
  }
  if (Object.hasOwn(data, "promptRetentionEnabled") && typeof data.promptRetentionEnabled !== "boolean") {
    throw new Error("promptRetentionEnabled must be a boolean");
  }
  if (Object.hasOwn(data, "announce1mVariants") && typeof data.announce1mVariants !== "boolean") {
    throw new Error("announce1mVariants must be a boolean");
  }
  if (Object.hasOwn(data, "tokenSaverOverride") && !["inherit", "off"].includes(data.tokenSaverOverride)) {
    throw new Error("tokenSaverOverride must be \"inherit\" or \"off\"");
  }
  if (Object.hasOwn(data, "customPromptOverride")) {
    validateCustomPromptOverride(data.customPromptOverride);
    if (data.customPromptOverride === undefined) data = { ...data, customPromptOverride: null };
  }
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToKey(row), ...data };
    const cols = keyAccessToColumns(merged.access);
    const quotaAccess = normalizeQuotaAccess(data.quotaAccess !== undefined ? data.quotaAccess : row.quotaAccess);
    const providers = validateQuotaProviders(merged.quotaProviders);
    if (!providers.ok) throw new Error(providers.error);
    db.run(
      `UPDATE apiKeys SET key = ?, name = ?, machineId = ?, isActive = ?, accessRestricted = ?, accessAllow = ?, note = ?, limitType = ?, limitValue = ?, limitReset = ?, limitMode = ?, expiresAt = ?, quotaAccess = ?, quotaProviders = ?, promptRetentionEnabled = ?, announce1mVariants = ?, tokenSaverOverride = ?, customPromptOverride = ?, allowAsyncWithQuota = ? WHERE id = ?`,
      [
        merged.key, merged.name, merged.machineId, merged.isActive ? 1 : 0,
        cols.accessRestricted, cols.accessAllow, merged.note || null, ...limitToColumns(merged.limit), merged.expiresAt || null, quotaAccess,
        providers.value && stringifyJson(providers.value),
        merged.promptRetentionEnabled === true ? 1 : 0,
        merged.announce1mVariants === true ? 1 : 0,
        merged.tokenSaverOverride === "off" ? "off" : "inherit",
        merged.customPromptOverride ? stringifyJson(merged.customPromptOverride) : null,
        merged.allowAsyncWithQuota ? 1 : 0,
        id,
      ]
    );
    result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
  });
  if (result && (!result.isActive || !result.promptRetentionEnabled)) purgeRetainedPrompts(id);
  return result;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  const res = db.run(`DELETE FROM apiKeys WHERE id = ?`, [id]);
  purgeRetainedPrompts(id);
  return (res?.changes ?? 0) > 0;
}

export async function validateApiKey(key) {
  const db = await getAdapter();
  const row = db.get(`SELECT isActive, expiresAt FROM apiKeys WHERE key = ?`, [key]);
  if (!row || isKeyExpired(row)) return false;
  return row.isActive === 1 || row.isActive === true;
}

/** Spend of `key` in its limit's current reset period: { cost, tokens }. */
export async function getApiKeyPeriodUsage(key, reset, now = new Date(), mode) {
  return readApiKeyPeriodUsage(await getAdapter(), key, reset, now, mode);
}

// Also used synchronously inside the quota settlement transaction.
export function readApiKeyPeriodUsage(db, key, reset, now, mode, keyId) {
  const { start, end } = limitPeriodBounds(reset, now);
  const id = keyId ?? db.get(`SELECT id FROM apiKeys WHERE key = ?`, [key])?.id;
  const identity = id ? `id:${id}` : key;
  if (mode === "hard") {
    // Count each successful request once, even if another tier paid for it.
    // Older history predates billedCost; match the local spend fallback.
    return db.get(
      `SELECT TOTAL(COALESCE(billedCost, baseCost, cost)) AS cost,
              TOTAL(COALESCE(promptTokens, 0) + COALESCE(completionTokens, 0)) AS tokens
       FROM usageHistory WHERE apiKey IN (?, ?)${start ? " AND timestamp >= ? AND timestamp < ?" : ""}
         AND (status IS NULL OR status IN ('', 'ok', 'success') OR status GLOB '2[0-9][0-9]')`,
      start ? [key, identity, start.toISOString(), end.toISOString()] : [key, identity]
    );
  }
  const row = db.get(
    `SELECT COALESCE(SUM(COALESCE(baseCost, cost)), 0) AS cost,
            COALESCE(SUM(COALESCE(baseTokens, promptTokens + completionTokens)), 0) AS tokens
     FROM usageHistory WHERE apiKey IN (?, ?)${start ? " AND timestamp >= ?" : ""}`,
    start ? [key, identity, start.toISOString()] : [key, identity]
  );
  return { cost: row?.cost || 0, tokens: row?.tokens || 0 };
}
