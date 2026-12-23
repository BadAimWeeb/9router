// Public API barrel — all DB functions
import { getAdapter } from "./driver.js";
import { retainLegacyOidcIssuer, rotateRestoredPasswordSessions, withoutPasswordInputs } from "./repos/settingsRepo.js";
import { stringifyJson, parseJson } from "./helpers/jsonCol.js";
import { keyAccessToColumns, validateKeyAccessInput } from "@/shared/utils/keyAccess.js";
import { getApiKeys, limitToColumns } from "./repos/apiKeysRepo.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { normalizeQuotaAccess, validateQuotaProviders } from "@/shared/utils/quotaAccess.js";
import { validateKeyLimitInput } from "@/shared/utils/keyLimits.js";
import { validQuotaSetIds, validateQuotaSet } from "./repos/quotaSetsRepo.js";
import { upgradeQuotaSet } from "./migrations/003-quota-weights.js";
import { purgeRetainedPrompts, recordRetentionChange } from "@/lib/promptRetention.js";
import { normalizeDisplayName } from "@/lib/displayName";

// Settings
export {
  getSettings, updateSettings, isCloudEnabled, getCloudUrl, exportSettings,
} from "./repos/settingsRepo.js";

// Provider connections
export {
  getProviderConnections, getProviderConnectionById,
  createProviderConnection, updateProviderConnection,
  deleteProviderConnection, deleteProviderConnectionsByProvider,
  reorderProviderConnections, cleanupProviderConnections,
} from "./repos/connectionsRepo.js";

// Provider nodes
export {
  getProviderNodes, getProviderNodeById,
  createProviderNode, updateProviderNode, deleteProviderNode,
} from "./repos/nodesRepo.js";

// Proxy pools
export {
  getProxyPools, getProxyPoolById,
  createProxyPool, updateProxyPool, deleteProxyPool,
} from "./repos/proxyPoolsRepo.js";

// API keys
export {
  getApiKeys, getApiKeyById, getApiKeyByKey, createApiKey, updateApiKey, deleteApiKey, validateApiKey, getApiKeyPeriodUsage, validateCustomPromptOverride,
} from "./repos/apiKeysRepo.js";

// Combos
export {
  getCombos, getComboById, getComboByName,
  createCombo, updateCombo, deleteCombo,
} from "./repos/combosRepo.js";

// Aliases (model + custom + mitm)
export {
  getModelAliases, setModelAlias, deleteModelAlias,
  getCustomModels, addCustomModel, updateCustomModelDisplayName, deleteCustomModel,
  getModelDisplayNames, setModelDisplayName,
  getMitmAlias, setMitmAliasAll,
} from "./repos/aliasRepo.js";

// Pricing
export {
  getPricing, getPricingForModel, updatePricing, resetPricing, resetAllPricing,
} from "./repos/pricingRepo.js";

// Disabled models
export {
  getDisabledModels, getDisabledByProvider, disableModels, enableModels,
} from "./repos/disabledModelsRepo.js";

// Usage
export {
  statsEmitter, trackPendingRequest, getActiveRequests, getActiveProviders,
  saveRequestUsage, resolveRequestCost, getUsageHistory, getUsageStats, getKeyUsage, getChartData,
  appendRequestLog, getRecentLogs,
} from "./repos/usageRepo.js";

// Request details
export {
  saveRequestDetail, getRequestDetails, getRequestDetailById, getDistinctProviders,
} from "./repos/requestDetailsRepo.js";

// Export/import full DB
export async function exportDb() {
  const db = await getAdapter();
  const { exportSettings } = await import("./repos/settingsRepo.js");

  const out = {
    settings: await exportSettings(),
    providerConnections: db.all(`SELECT * FROM providerConnections`).map((r) => ({ ...parseJson(r.data, {}), id: r.id, provider: r.provider, authType: r.authType, name: r.name, email: r.email, priority: r.priority, isActive: r.isActive === 1, createdAt: r.createdAt, updatedAt: r.updatedAt })),
    providerNodes: db.all(`SELECT * FROM providerNodes`).map((r) => ({ ...parseJson(r.data, {}), id: r.id, type: r.type, name: r.name, createdAt: r.createdAt, updatedAt: r.updatedAt })),
    proxyPools: db.all(`SELECT * FROM proxyPools`).map((r) => ({ ...parseJson(r.data, {}), id: r.id, isActive: r.isActive === 1, testStatus: r.testStatus, createdAt: r.createdAt, updatedAt: r.updatedAt })),
    apiKeys: await getApiKeys(),
    quotaSets: db.all(`SELECT data FROM quotaSets`).map((r) => JSON.parse(r.data)),
    combos: db.all(`SELECT * FROM combos`).map((r) => ({ id: r.id, name: r.name, displayName: r.displayName || null, kind: r.kind, models: parseJson(r.models, []), createdAt: r.createdAt, updatedAt: r.updatedAt })),
    modelAliases: {},
    modelDisplayNames: [],
    customModels: [],
    mitmAlias: {},
    pricing: {},
  };

  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'modelAliases'`)) out.modelAliases[r.key] = parseJson(r.value);
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'modelDisplayNames'`)) {
    try {
      const [providerAlias, id] = JSON.parse(r.key);
      if (providerAlias && id) out.modelDisplayNames.push({ providerAlias, id, displayName: parseJson(r.value) });
    } catch { /* ignore malformed legacy/manual KV entries */ }
  }
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'customModels'`)) out.customModels.push(parseJson(r.value));
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'mitmAlias'`)) out.mitmAlias[r.key] = parseJson(r.value);
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'pricing'`)) out.pricing[r.key] = parseJson(r.value);

  return out;
}

export async function importDb(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Invalid database payload");
  }
  const db = await getAdapter();

  const passwordChanged = db.transaction(() => {
    const changed = rotateRestoredPasswordSessions(db, payload.settings);
    retainLegacyOidcIssuer(db, payload.settings?.oidcIssuerUrl);
    // Wipe all tables (keep _meta)
    db.run(`DELETE FROM settings`);
    db.run(`DELETE FROM alibabaQuotaSessions`);
    db.run(`DELETE FROM alibabaBillingCredentials`);
    db.run(`DELETE FROM providerConnections`);
    db.run(`DELETE FROM providerNodes`);
    db.run(`DELETE FROM proxyPools`);
    db.run(`DELETE FROM apiKeys`);
    db.run(`DELETE FROM quotaSets`);
    db.run(`DELETE FROM combos`);
    db.run(`DELETE FROM kv WHERE scope IN ('modelAliases', 'modelDisplayNames', 'customModels', 'mitmAlias', 'pricing', 'providerModels')`);

    // Settings
    if (payload.settings) {
      db.run(`INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, [stringifyJson(withoutPasswordInputs(payload.settings))]);
    }

    for (const c of payload.providerConnections || []) {
      const { id, provider, authType, name, email, priority, isActive, createdAt, updatedAt, ...rest } = c;
      db.run(
        `INSERT OR REPLACE INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, provider, authType || "oauth", name || null, email || null, priority || null, isActive === false ? 0 : 1, stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
      );
    }
    for (const n of payload.providerNodes || []) {
      const { id, type, name, createdAt, updatedAt, ...rest } = n;
      db.run(
        `INSERT OR REPLACE INTO providerNodes(id, type, name, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
        [id, type || null, name || null, stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
      );
    }
    for (const p of payload.proxyPools || []) {
      const { id, isActive, testStatus, createdAt, updatedAt, ...rest } = p;
      db.run(
        `INSERT OR REPLACE INTO proxyPools(id, isActive, testStatus, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
        [id, isActive === false ? 0 : 1, testStatus || "unknown", stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
      );
    }
    const groups = payload.settings?.keyModelGroups || [];
    const templateIds = new Set();
    const allSetIds = new Set();
    for (const input of payload.quotaSets || []) {
      const checked = validateQuotaSet(upgradeQuotaSet(input), { groups });
      if (!checked.ok) throw new Error(`quotaSets: ${checked.error}`);
      const set = checked.value;
      if (allSetIds.has(set.id.toLowerCase())) throw new Error("quotaSets: duplicate quota set id");
      db.run(`INSERT INTO quotaSets(id, name, data) VALUES(?, ?, ?)`, [set.id, set.name, stringifyJson(set)]);
      templateIds.add(set.id);
      allSetIds.add(set.id.toLowerCase());
    }
    for (const k of payload.apiKeys || []) {
      const limits = validateKeyLimitInput(k);
      if (!limits.ok) throw new Error(`apiKeys ${k.id}: ${limits.error}`);
      const { limit, expiresAt } = limits.value;
      const quotaSetIds = Object.hasOwn(k, "quotaSetIds") ? k.quotaSetIds : k.quotaSetId == null ? [] : [k.quotaSetId];
      if (!validQuotaSetIds(quotaSetIds)) {
        throw new Error(`apiKeys ${k.id}: invalid quotaSetIds`);
      }
      if (quotaSetIds.some(id => !templateIds.has(id))) throw new Error(`apiKeys ${k.id}: unknown quota set`);
      let personalQuotaSet = null;
      if (k.personalQuotaSet != null) {
        const checked = validateQuotaSet(k.personalQuotaSet, { groups });
        if (!checked.ok) throw new Error(`apiKeys ${k.id}: personalQuotaSet: ${checked.error}`);
        personalQuotaSet = checked.value;
        const id = personalQuotaSet.id.toLowerCase();
        if (allSetIds.has(id)) throw new Error(`apiKeys ${k.id}: duplicate personalQuotaSet id`);
        allSetIds.add(id);
      }
      if (Object.hasOwn(k, "allowAsyncWithQuota") && typeof k.allowAsyncWithQuota !== "boolean") {
        throw new Error(`apiKeys ${k.id}: allowAsyncWithQuota must be a boolean`);
      }
      if (Object.hasOwn(k, "promptRetentionEnabled") && typeof k.promptRetentionEnabled !== "boolean") {
        throw new Error(`apiKeys ${k.id}: promptRetentionEnabled must be a boolean`);
      }
      if (Object.hasOwn(k, "announce1mVariants") && typeof k.announce1mVariants !== "boolean") {
        throw new Error(`apiKeys ${k.id}: announce1mVariants must be a boolean`);
      }
      if (Object.hasOwn(k, "tokenSaverOverride") && !["inherit", "off"].includes(k.tokenSaverOverride)) {
        throw new Error(`apiKeys ${k.id}: tokenSaverOverride must be "inherit" or "off"`);
      }
      if (Object.hasOwn(k, "customPromptOverride") && k.customPromptOverride !== null) {
        if (typeof k.customPromptOverride !== "object" || Array.isArray(k.customPromptOverride)
          || typeof k.customPromptOverride.enabled !== "boolean" || typeof k.customPromptOverride.prompt !== "string") {
          throw new Error(`apiKeys ${k.id}: customPromptOverride must be null or { enabled, prompt }`);
        }
      }
      // Per-key access: a backup without `access` (older version) restores
      // unrestricted, exactly as before; a malformed `access` is refused.
      let access = KEY_ACCESS_UNRESTRICTED;
      if (k.access !== undefined) {
        const checked = validateKeyAccessInput(k.access);
        if (!checked.ok) throw new Error(`apiKeys ${k.id}: ${checked.error}`);
        access = checked.value;
      }
      const cols = keyAccessToColumns(access);
      const providers = validateQuotaProviders(k.quotaProviders ?? null);
      if (!providers.ok) throw new Error(`apiKeys ${k.id}: ${providers.error}`);
      db.run(
        `INSERT OR REPLACE INTO apiKeys(id, key, name, note, machineId, isActive, createdAt, accessRestricted, accessAllow, quotaAccess, promptRetentionEnabled, announce1mVariants, tokenSaverOverride, customPromptOverride, limitType, limitValue, limitReset, limitMode, expiresAt, quotaSetIds, personalQuotaSet, allowAsyncWithQuota, quotaProviders) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [k.id, k.key, k.name || null, k.note || null, k.machineId || null, k.isActive === false ? 0 : 1, k.createdAt || new Date().toISOString(), cols.accessRestricted, cols.accessAllow, normalizeQuotaAccess(k.quotaAccess), k.promptRetentionEnabled === true ? 1 : 0, k.announce1mVariants === true ? 1 : 0, k.tokenSaverOverride === "off" ? "off" : "inherit", k.customPromptOverride ? stringifyJson(k.customPromptOverride) : null,
          ...limitToColumns(limit), expiresAt ?? null,
          stringifyJson(quotaSetIds), personalQuotaSet ? stringifyJson(personalQuotaSet) : null, k.allowAsyncWithQuota ? 1 : 0,
          providers.value && stringifyJson(providers.value)]
      );
    }
    for (const c of payload.combos || []) {
      const normalized = normalizeDisplayName(c.displayName ?? null);
      if (!normalized.ok) throw new Error(`combos ${c.id}: ${normalized.error}`);
      db.run(
        `INSERT OR REPLACE INTO combos(id, name, displayName, kind, models, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?, ?)`,
        [c.id, c.name, normalized.value, c.kind || null, stringifyJson(c.models || []), c.createdAt || new Date().toISOString(), c.updatedAt || new Date().toISOString()]
      );
    }
    for (const [a, m] of Object.entries(payload.modelAliases || {})) {
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('modelAliases', ?, ?)`, [a, stringifyJson(m)]);
    }
    for (const entry of payload.modelDisplayNames || []) {
      if (!entry?.providerAlias || !entry?.id) throw new Error("modelDisplayNames entries require providerAlias and id");
      const normalized = normalizeDisplayName(entry.displayName);
      if (!normalized.ok || normalized.value === null) throw new Error(`modelDisplayNames ${entry.providerAlias}/${entry.id}: invalid display name`);
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('modelDisplayNames', ?, ?)`, [JSON.stringify([entry.providerAlias, entry.id]), stringifyJson(normalized.value)]);
    }
    for (const m of payload.customModels || []) {
      const k = `${m.providerAlias}|${m.id}|${m.type || "llm"}`;
      const model = { ...m };
      if (Object.hasOwn(model, "displayName")) {
        const normalized = normalizeDisplayName(model.displayName);
        if (!normalized.ok) throw new Error(`customModels ${k}: ${normalized.error}`);
        if (normalized.value) model.displayName = normalized.value;
        else delete model.displayName;
      }
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('customModels', ?, ?)`, [k, stringifyJson(model)]);
    }
    for (const [tool, mappings] of Object.entries(payload.mitmAlias || {})) {
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('mitmAlias', ?, ?)`, [tool, stringifyJson(mappings || {})]);
    }
    for (const [provider, models] of Object.entries(payload.pricing || {})) {
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('pricing', ?, ?)`, [provider, stringifyJson(models || {})]);
    }
    return changed;
  });
  if (passwordChanged) db.flushSync?.();
  purgeRetainedPrompts();
  // Import replaces the whole database — all retained prompts are gone. Record it
  // once (attribution to specific keys is lost with the DB, hence null key fields).
  recordRetentionChange(null, null, null, false, "db-import");

  return await exportDb();
}

// Eager init helper (optional)
export async function initDb() {
  await getAdapter();
}
