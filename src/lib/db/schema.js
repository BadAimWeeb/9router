// ⚠️ AGENT/DEV: Bump this by +1 EVERY TIME you change the schema below
// (add/remove/alter a table, column, or index in TABLES). It drives the
// pre-change safety backup in migrate.js: when the stored version is lower,
// one lightweight DB backup is taken before applying schema changes. Forgetting
// to bump only skips that backup — it does NOT break the additive auto-sync.
export const SCHEMA_VERSION = 16;

export const PRAGMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 30000000;
PRAGMA cache_size = -64000;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

// Declarative current schema. Used by syncSchemaFromTables() to
// auto-add missing tables/columns/indexes after versioned migrations.
// For destructive changes (drop/rename/type-change), write a migration file.
export const TABLES = {
  _meta: {
    columns: {
      key: "TEXT PRIMARY KEY",
      value: "TEXT NOT NULL",
    },
  },
  settings: {
    columns: {
      id: "INTEGER PRIMARY KEY CHECK (id = 1)",
      data: "TEXT NOT NULL",
    },
  },
  providerConnections: {
    columns: {
      id: "TEXT PRIMARY KEY",
      provider: "TEXT NOT NULL",
      authType: "TEXT NOT NULL",
      name: "TEXT",
      email: "TEXT",
      priority: "INTEGER",
      isActive: "INTEGER DEFAULT 1",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pc_provider ON providerConnections(provider)",
      "CREATE INDEX IF NOT EXISTS idx_pc_provider_active ON providerConnections(provider, isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pc_priority ON providerConnections(provider, priority)",
    ],
  },
  alibabaQuotaSessions: {
    columns: {
      connectionId: "TEXT PRIMARY KEY REFERENCES providerConnections(id) ON DELETE CASCADE",
      provider: "TEXT NOT NULL",
      sealed: "TEXT NOT NULL",
    },
  },
  alibabaBillingCredentials: {
    columns: {
      connectionId: "TEXT PRIMARY KEY REFERENCES providerConnections(id) ON DELETE CASCADE",
      sealed: "TEXT NOT NULL",
    },
  },
  providerNodes: {
    columns: {
      id: "TEXT PRIMARY KEY",
      type: "TEXT",
      name: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_pn_type ON providerNodes(type)"],
  },
  proxyPools: {
    columns: {
      id: "TEXT PRIMARY KEY",
      isActive: "INTEGER DEFAULT 1",
      testStatus: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pp_active ON proxyPools(isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pp_status ON proxyPools(testStatus)",
    ],
  },
  asyncUsageReceipts: {
    columns: { id: "TEXT PRIMARY KEY" },
  },
  quotaSets: {
    columns: { id: "TEXT PRIMARY KEY", name: "TEXT NOT NULL", data: "TEXT NOT NULL" },
  },
  quotaUsage: {
    columns: {
      keyId: "TEXT NOT NULL",
      setId: "TEXT NOT NULL",
      quotaId: "TEXT NOT NULL",
      day: "TEXT NOT NULL",
      cost: "REAL NOT NULL",
      tokens: "INTEGER NOT NULL",
    },
    primaryKey: "PRIMARY KEY (keyId, setId, quotaId, day)",
  },
  apiKeys: {
    columns: {
      id: "TEXT PRIMARY KEY",
      key: "TEXT UNIQUE NOT NULL",
      name: "TEXT",
      machineId: "TEXT",
      isActive: "INTEGER DEFAULT 1",
      promptRetentionEnabled: "INTEGER NOT NULL DEFAULT 0 CHECK (promptRetentionEnabled IN (0, 1))",
      createdAt: "TEXT NOT NULL",
      // Per-key access control. Additive columns, picked up by
      // syncSchemaFromTables() on boot; existing rows read as unrestricted (0).
      accessRestricted: "INTEGER DEFAULT 0",
      accessAllow: "TEXT",
      note: "TEXT",
      // Per-key usage limit (USD or tokens per reset period) + expiry; null = none.
      limitType: "TEXT",
      limitValue: "REAL",
      limitReset: "TEXT",
      limitMode: "TEXT NOT NULL DEFAULT 'weighted' CHECK (limitMode IN ('weighted', 'hard'))",
      expiresAt: "TEXT",
      quotaSetIds: "TEXT NOT NULL DEFAULT '[]'",
      personalQuotaSet: "TEXT",
      allowAsyncWithQuota: "INTEGER NOT NULL DEFAULT 0 CHECK (allowAsyncWithQuota IN (0, 1))",
      // Upstream visibility on /api/quota and /api/v1/key: "none" (default),
      // "full", "anonymized-account" or "anonymized-aggregate".
      // Additive column, synced on boot; legacy/empty rows read as "none".
      quotaAccess: "TEXT",
      // NULL follows inference access. An explicit JSON list is quota-only.
      quotaProviders: "TEXT",
      // Announce Codex extended-context variants as `[1m]` (Claude Code marker)
      // instead of `-1m` on /v1/models; `[1m]`-suffixed requests are normalized
      // to the `-1m` catalog id either way. Additive column, synced on boot.
      announce1mVariants: "INTEGER NOT NULL DEFAULT 0 CHECK (announce1mVariants IN (0, 1))",
      // Per-key token-saver control: "inherit" (global settings + client header)
      // or "off" (RTK/headroom/caveman/ponytail stay off for this key even when
      // globally enabled). Additive column, synced on boot.
      tokenSaverOverride: "TEXT NOT NULL DEFAULT 'inherit'",
      // Per-key custom system prompt override: JSON { enabled, prompt } or NULL
      // to follow the global customPromptEnabled/customPrompt settings.
      // Additive column, synced on boot.
      customPromptOverride: "TEXT",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ak_key ON apiKeys(key)"],
  },
  // Accounting only: requests admitted before rotation can finish afterwards.
  retiredApiKeys: {
    columns: {
      digest: "TEXT PRIMARY KEY",
      keyId: "TEXT NOT NULL REFERENCES apiKeys(id) ON DELETE CASCADE",
    },
  },
  asyncResources: {
    columns: {
      id: "TEXT PRIMARY KEY",
      keyId: "TEXT NOT NULL REFERENCES apiKeys(id) ON DELETE CASCADE",
      kind: "TEXT NOT NULL",
      provider: "TEXT NOT NULL",
      connectionId: "TEXT NOT NULL REFERENCES providerConnections(id) ON DELETE CASCADE",
      credentialDigest: "TEXT NOT NULL",
      upstreamId: "TEXT NOT NULL",
      metadata: "TEXT NOT NULL",
      createdAt: "INTEGER NOT NULL",
    },
    indexes: [
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_async_upstream ON asyncResources(keyId, kind, connectionId, credentialDigest, upstreamId)",
      "CREATE INDEX IF NOT EXISTS idx_async_list ON asyncResources(keyId, kind, createdAt DESC, id DESC)",
    ],
  },
  combos: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT UNIQUE NOT NULL",
      displayName: "TEXT",
      kind: "TEXT",
      models: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_combo_name ON combos(name)"],
  },
  kv: {
    columns: {
      scope: "TEXT NOT NULL",
      key: "TEXT NOT NULL",
      value: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (scope, key)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_kv_scope ON kv(scope)"],
  },
  thinkingCache: {
    columns: {
      key: "TEXT PRIMARY KEY",
      kind: "TEXT NOT NULL",
      expiresAt: "INTEGER NOT NULL",
      sizeBytes: "INTEGER NOT NULL",
      payload: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_thinking_expiry ON thinkingCache(expiresAt, sizeBytes)"],
  },
  usageHistory: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      apiKey: "TEXT",
      endpoint: "TEXT",
      promptTokens: "INTEGER DEFAULT 0",
      completionTokens: "INTEGER DEFAULT 0",
      cost: "REAL DEFAULT 0",
      // Local price once per request, independent of the number of balances debited.
      billedCost: "REAL",
      // NULL preserves original pricing/counts on rows without a quota set.
      baseCost: "REAL",
      baseTokens: "INTEGER",
      status: "TEXT",
      tokens: "TEXT",
      meta: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_uh_ts ON usageHistory(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_provider ON usageHistory(provider)",
      "CREATE INDEX IF NOT EXISTS idx_uh_model ON usageHistory(model)",
      "CREATE INDEX IF NOT EXISTS idx_uh_conn ON usageHistory(connectionId)",
      "CREATE INDEX IF NOT EXISTS idx_uh_key_ts ON usageHistory(apiKey, timestamp)",
    ],
  },
  usageDaily: {
    columns: {
      dateKey: "TEXT PRIMARY KEY",
      data: "TEXT NOT NULL",
    },
  },
  requestDetails: {
    columns: {
      id: "TEXT PRIMARY KEY",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      status: "TEXT",
      data: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_rd_ts ON requestDetails(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rd_provider ON requestDetails(provider)",
      "CREATE INDEX IF NOT EXISTS idx_rd_model ON requestDetails(model)",
      "CREATE INDEX IF NOT EXISTS idx_rd_conn ON requestDetails(connectionId)",
    ],
  },
};

export function buildCreateTableSql(name, def) {
  const cols = Object.entries(def.columns).map(([k, v]) => `${k} ${v}`);
  if (def.primaryKey) cols.push(def.primaryKey);
  return `CREATE TABLE IF NOT EXISTS ${name} (${cols.join(", ")})`;
}
